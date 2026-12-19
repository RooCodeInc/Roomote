import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const requireWeb = createRequire(
  new URL('../apps/web/package.json', import.meta.url),
);
const requireWebpack = createRequire(requireWeb.resolve('webpack'));
const requirePlugin = createRequire(
  requireWebpack.resolve('terser-webpack-plugin'),
);
const { minify } = requirePlugin('terser');
const source = 'globalThis.archiveResult = 6 * 7;';
const inputMap = {
  version: 3,
  sources: ['original.ts'],
  sourcesContent: [source],
  names: [],
  mappings: 'AAAA',
};

test('Terser does not carry input sourcesContent into output without explicit opt-in', async () => {
  for (const includeSources of [undefined, false, true]) {
    const result = await minify(
      { 'compiled.js': source },
      {
        sourceMap: {
          content: inputMap,
          ...(includeSources === undefined ? {} : { includeSources }),
        },
      },
    );
    const map = JSON.parse(result.map);
    assert.deepEqual(map.sources, ['original.ts']);
    assert.equal(Boolean(map.sourcesContent?.length), includeSources === true);
    if (includeSources) assert.deepEqual(map.sourcesContent, [source]);
    const target = {};
    new Function('globalThis', result.code)(target);
    assert.equal(target.archiveResult, 42);
  }
});

test('Vite production build works with its installed Terser and source maps', async () => {
  const { build } = await import(pathToFileURL(requireWeb.resolve('vite')));
  const result = await build({
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'archive-build-fixture',
        resolveId: (id) =>
          id === 'archive-fixture' ? '\0archive-fixture' : undefined,
        load: (id) => (id === '\0archive-fixture' ? source : undefined),
      },
    ],
    build: {
      write: false,
      minify: 'terser',
      sourcemap: true,
      rollupOptions: { input: 'archive-fixture' },
    },
  });
  const chunk = result.output.find((entry) => entry.type === 'chunk');
  assert.ok(chunk?.map);
  const target = {};
  new Function('globalThis', chunk.code)(target);
  assert.equal(target.archiveResult, 42);
});
