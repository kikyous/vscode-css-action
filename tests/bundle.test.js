const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const { test } = require('node:test');
const { parse } = require('acorn');
const webpack = require('webpack');
const config = require('../webpack.config');

test('production bundle contains no syntax newer than ES2019', async (t) => {
  const output = mkdtempSync(join(tmpdir(), 'css-action-bundle-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const compiler = webpack({
    ...config,
    context: resolve(__dirname, '..'),
    mode: 'production',
    output: { ...config.output, path: output }
  });
  const stats = await new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      compiler.close((closeError) => {
        if (error || closeError) reject(error || closeError);
        else resolve(stats);
      });
    });
  });
  assert.ok(!stats.hasErrors(), stats.toString({ all: false, errors: true }));
  const bundle = readFileSync(join(output, config.output.filename), 'utf8');
  // Check the actual shipped bundle, including dependency and minifier output.
  // This guards syntax compatibility; it does not emulate an old VS Code host.
  assert.doesNotThrow(() => parse(bundle, { ecmaVersion: 2019, sourceType: 'script' }));
});
