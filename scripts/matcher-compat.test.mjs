import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

// Resolve through real consumers, so a stale or split pnpm graph cannot make
// these checks accidentally exercise a separately installed matcher.
const sdk = createRequire(
  path.resolve(
    import.meta.dirname,
    '../packages/compute-providers/package.json',
  ),
);
const e2b = createRequire(sdk.resolve('e2b'));
const globEntry = e2b.resolve('glob');
const globRequire = createRequire(globEntry);
const minimatchEntry = globRequire.resolve('minimatch');
const root = createRequire(
  path.resolve(import.meta.dirname, '../package.json'),
);
const rimraf = createRequire(root.resolve('rimraf'));

test('SDK and cleanup consumers resolve the patched matcher bundle', () => {
  assert.equal(rimraf.resolve('glob'), globEntry);
  assert.equal(globRequire('glob/package.json').version, '14.0.9');
  assert.equal(globRequire('minimatch/package.json').version, '11.0.25');
});

for (const format of ['commonjs', 'esm']) {
  const load = (entry) => {
    const target = entry.replace(/\/(?:commonjs|esm)\//, `/${format}/`);
    return format === 'commonjs'
      ? Promise.resolve(root(target))
      : import(pathToFileURL(target));
  };

  test(`${format}: braces, extglobs, Unicode and inherited options remain compatible`, async () => {
    const { minimatch, Minimatch, filter } = await load(minimatchEntry);
    assert.equal(minimatch('src/日本語.ts', 'src/*.{js,ts}'), true);
    assert.equal(minimatch('src/日本語.ts', 'src/@(日本語|other).ts'), true);
    assert.equal(
      minimatch('cafe\u0301.txt', 'café.txt', { normalize: true }),
      true,
    );
    // Cached calls must retain inherited options without contaminating the
    // otherwise-identical own-properties-only call that follows.
    const inherited = Object.create({ nocase: true });
    assert.equal(minimatch('HELLO.TS', '*.ts', inherited), true);
    assert.equal(minimatch('HELLO.TS', '*.ts', {}), false);
    assert.equal(filter('*.ts', inherited)('HELLO.TS'), true);
    assert.equal(new Minimatch('*.ts', inherited).match('HELLO.TS'), true);
  });

  test(`${format}: real glob walks honor brace/Windows-style absolute ignores under a POSIX backslash root`, async (t) => {
    const { glob, globSync } = await load(globEntry);
    const parent = await mkdtemp(path.join(tmpdir(), 'matcher-'));
    t.after(() => rm(parent, { recursive: true, force: true }));
    const cwd = path.join(parent, 'root\\literal');
    for (const file of [
      'src/日本語.ts',
      'src/other.js',
      'secret/hidden.ts',
      'private/hidden.ts',
    ]) {
      await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
      await writeFile(path.join(cwd, file), 'fixture\n');
    }
    for (const windowsPathsNoEscape of [false, true]) {
      const options = {
        cwd,
        root: cwd,
        nodir: true,
        windowsPathsNoEscape,
        ignore: [
          windowsPathsNoEscape
            ? '\\{secret,private}\\**'
            : '/{secret,private}/**',
        ],
      };
      const expected = ['src/other.js', 'src/日本語.ts'];
      assert.deepEqual((await glob('**/*.{js,ts}', options)).sort(), expected);
      assert.deepEqual(globSync('**/*.{js,ts}', options).sort(), expected);
    }
  });
}
