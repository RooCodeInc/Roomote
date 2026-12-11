/* eslint-disable @typescript-eslint/no-require-imports -- E2B 2.31's caller-path detection requires a CommonJS callsite. */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
  lstat,
  readlink,
} = require('node:fs/promises');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { buffer } = require('node:stream/consumers');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');

// Load the installed SDKs, including pnpm patches, rather than mocking tar or
// reproducing SDK implementation details. Both published module formats matter.
const requireSdk = createRequire(
  path.resolve(__dirname, '../packages/compute-providers/package.json'),
);
const daytonaRoot = path.dirname(
  requireSdk.resolve('@daytonaio/sdk/package.json'),
);
const e2bRoot = path.dirname(requireSdk.resolve('e2b/package.json'));

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-archive-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'context', 'nested'), { recursive: true });
  await writeFile(
    path.join(root, 'context', 'hello.txt'),
    'archive round-trip\n',
  );
  await writeFile(
    path.join(root, 'context', 'nested', 'keep.txt'),
    'nested content\n',
  );
  await writeFile(
    path.join(root, 'context', 'nested', 'ignored.txt'),
    'ignored content\n',
  );
  await writeFile(
    path.join(root, 'context', '.dockerignore'),
    'nested/ignored.txt\n',
  );
  await symlink('hello.txt', path.join(root, 'context', 'link.txt'));
  return root;
}

async function sink(t, handler) {
  const server = createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((error) => res.destroy(error));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${server.address().port}`;
}

async function extract(root, archive, gzip) {
  assert.equal(archive[0] === 0x1f && archive[1] === 0x8b, gzip);
  const destination = await mkdtemp(path.join(root, 'extracted-'));
  // Independent reader: proves what the remote build service would receive.
  execFileSync('tar', [gzip ? '-xzf' : '-xf', '-', '-C', destination], {
    input: archive,
  });
  return destination;
}

(async () => {
  for (const format of ['esm', 'cjs']) {
    const { ObjectStorage } = await import(
      pathToFileURL(path.join(daytonaRoot, format, 'ObjectStorage.js'))
    );

    test(
      `Daytona ${format}: real S3 upload and uncompressed archive round-trip`,
      { timeout: 15000 },
      async (t) => {
        const root = await fixture(t);
        let archive;
        const endpointUrl = await sink(t, async (req, res) => {
          assert.equal(req.method, 'PUT');
          archive = await buffer(req);
          res.setHeader('ETag', '"local-fixture"');
          res.end();
        });
        const storage = new ObjectStorage({
          endpointUrl,
          accessKeyId: 'fixture',
          secretAccessKey: 'fixture',
        });
        t.after(() => storage.s3Client.destroy());
        await storage.uploadAsTar(
          'context.tar',
          path.join(root, 'context'),
          'context',
        );
        const out = await extract(root, archive, false);
        assert.equal(
          await readFile(path.join(out, 'context', 'hello.txt'), 'utf8'),
          'archive round-trip\n',
        );
        assert.equal(
          await readFile(
            path.join(out, 'context', 'nested', 'keep.txt'),
            'utf8',
          ),
          'nested content\n',
        );
        assert.equal(
          await readlink(path.join(out, 'context', 'link.txt')),
          'hello.txt',
        );
      },
    );

    test(
      `Daytona ${format}: missing sources reject instead of uploading incomplete archives`,
      { timeout: 15000 },
      async (t) => {
        const root = await fixture(t);
        let uploads = 0;
        const endpointUrl = await sink(t, async (req, res) => {
          uploads++;
          await buffer(req);
          res.end();
        });
        const storage = new ObjectStorage({
          endpointUrl,
          accessKeyId: 'fixture',
          secretAccessKey: 'fixture',
        });
        t.after(() => storage.s3Client.destroy());
        await assert.rejects(
          storage.uploadAsTar(
            'missing.tar',
            path.join(root, 'missing'),
            'missing',
          ),
          /ENOENT|TAR_ENTRY_ERROR/,
        );
        assert.equal(uploads, 0);
      },
    );

    test(
      `Daytona ${format}: failed upload rejects without hanging`,
      { timeout: 15000 },
      async (t) => {
        const root = await fixture(t);
        const endpointUrl = await sink(t, async (req, res) => {
          await buffer(req);
          res.writeHead(400, { 'content-type': 'application/xml' });
          res.end(
            '<Error><Code>InvalidRequest</Code><Message>fixture rejection</Message></Error>',
          );
        });
        const storage = new ObjectStorage({
          endpointUrl,
          accessKeyId: 'fixture',
          secretAccessKey: 'fixture',
        });
        t.after(() => storage.s3Client.destroy());
        await assert.rejects(
          storage.uploadAsTar(
            'context.tar',
            path.join(root, 'context'),
            'context',
          ),
          /fixture rejection|InvalidRequest/,
        );
      },
    );
  }

  for (const format of ['index.mjs', 'index.js']) {
    const { Template } = await import(
      pathToFileURL(path.join(e2bRoot, 'dist', format))
    );
    for (const resolveSymlinks of [false, true]) {
      test(
        `E2B ${format}: Template.build uploads gzip with ignores, symlinks=${resolveSymlinks}`,
        { timeout: 15000 },
        async (t) => {
          const root = await fixture(t);
          let archive;
          let builds = 0;
          const apiUrl = await sink(t, async (req, res) => {
            res.setHeader('content-type', 'application/json');
            if (req.url === '/v3/templates') {
              await buffer(req);
              res.end(
                JSON.stringify({
                  templateID: 'fixture',
                  buildID: 'build',
                  tags: [],
                }),
              );
            } else if (req.url.startsWith('/templates/fixture/files/')) {
              res.end(
                JSON.stringify({ present: false, url: `${apiUrl}/upload` }),
              );
            } else if (req.url === '/upload') {
              assert.equal(req.method, 'PUT');
              archive = await buffer(req);
              res.end('{}');
            } else if (req.url === '/v2/templates/fixture/builds/build') {
              builds++;
              await buffer(req);
              res.end('{}');
            } else if (
              req.url.startsWith('/templates/fixture/builds/build/status')
            ) {
              res.end(
                JSON.stringify({
                  templateID: 'fixture',
                  buildID: 'build',
                  status: 'ready',
                  logEntries: [],
                }),
              );
            } else {
              res.writeHead(404);
              res.end('{}');
            }
          });
          const template = Template({
            fileContextPath: path.join(root, 'context'),
          })
            .fromImage('ubuntu:24.04')
            .copy('.', '/app', { resolveSymlinks });
          await Template.build(template, 'archive-fixture', {
            apiUrl,
            apiKey: `e2b_${'0'.repeat(40)}`,
            requestTimeoutMs: 5000,
          });
          assert.equal(builds, 1);
          const out = await extract(root, archive, true);
          assert.equal(
            await readFile(path.join(out, 'hello.txt'), 'utf8'),
            'archive round-trip\n',
          );
          assert.equal(
            await readFile(path.join(out, 'nested', 'keep.txt'), 'utf8'),
            'nested content\n',
          );
          await assert.rejects(lstat(path.join(out, 'nested', 'ignored.txt')), {
            code: 'ENOENT',
          });
          assert.equal(
            (await lstat(path.join(out, 'link.txt'))).isSymbolicLink(),
            !resolveSymlinks,
          );
          assert.equal(
            await readFile(path.join(out, 'link.txt'), 'utf8'),
            'archive round-trip\n',
          );
        },
      );
    }

    test(
      `E2B ${format}: files disappearing after hashing fail before upload/build`,
      { timeout: 15000 },
      async (t) => {
        const root = await fixture(t);
        let uploads = 0;
        const apiUrl = await sink(t, async (req, res) => {
          res.setHeader('content-type', 'application/json');
          if (req.url === '/v3/templates') {
            await buffer(req);
            res.end(
              JSON.stringify({
                templateID: 'fixture',
                buildID: 'build',
                tags: [],
              }),
            );
          } else if (req.url.startsWith('/templates/fixture/files/')) {
            // Leave a dangling symlink that glob includes but tar cannot follow.
            await rm(path.join(root, 'context', 'hello.txt'));
            res.end(
              JSON.stringify({ present: false, url: `${apiUrl}/upload` }),
            );
          } else {
            uploads++;
            await buffer(req);
            res.end('{}');
          }
        });
        const template = Template({
          fileContextPath: path.join(root, 'context'),
        })
          .fromImage('ubuntu:24.04')
          .copy('.', '/app', { resolveSymlinks: true });
        await assert.rejects(
          Template.build(template, 'archive-fixture', {
            apiUrl,
            apiKey: `e2b_${'0'.repeat(40)}`,
            requestTimeoutMs: 5000,
          }),
          /ENOENT|TAR_ENTRY_ERROR/,
        );
        assert.equal(uploads, 0);
      },
    );
  }
})();
