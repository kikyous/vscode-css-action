const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const extensionPath = resolve(__dirname, '../src/extension.ts');
const source = ts.transpileModule(readFileSync(extensionPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
}).outputText;

function setup(initial, files = {}) {
  const config = {
    variablesFile: initial, rootFontSize: 16,
    pxReplaceOptions: ['<%= _VAR_NAME_ %>', '<%= _REM_RESULT_ %>', 'px2rem(<%= _MATCHED_TEXT_ %>)'],
    colorReplaceOptions: ['<%= _VAR_NAME_ %>']
  };
  const state = { reads: [], watchers: [], providers: [], selectors: [], logs: [], commands: 0, picks: [] };
  const disposable = () => ({ dispose() {} });
  class Disposable { constructor(dispose) { this.dispose = dispose; } }
  class Position { constructor(line = 0, character = 0) { Object.assign(this, { line, character }); } translate(line, character) { return new Position(this.line + line, this.character + character); } }
  class Range { constructor(start, end) { Object.assign(this, { start, end }); } }
  const workspace = {
    workspaceFolders: [{ uri: { fsPath: '/project' } }],
    getConfiguration: () => ({ get: key => config[key] }),
    onDidChangeConfiguration: callback => { state.changeConfig = callback; return disposable(); },
    onDidChangeWorkspaceFolders: callback => { state.changeFolders = callback; return disposable(); },
    createFileSystemWatcher: pattern => {
      const watcher = {
        pattern, disposed: false,
        onDidCreate(callback) { this.create = callback; return disposable(); },
        onDidChange(callback) { this.change = callback; return disposable(); },
        onDidDelete(callback) { this.delete = callback; return disposable(); },
        dispose() { this.disposed = true; }
      };
      state.watchers.push(watcher);
      return watcher;
    }
  };
  const vscode = {
    workspace, Disposable, Range,
    RelativePattern: class { constructor(base, pattern) { Object.assign(this, { base, pattern }); } },
    CodeActionKind: { QuickFix: 'quickfix' },
    CodeAction: class { constructor(title) { this.title = title; } },
    WorkspaceEdit: class { replace(uri, range, text) { this.text = text; } },
    languages: { registerCodeActionsProvider: (selectors, provider) => { state.providers.push(provider); state.selectors.push(selectors); return disposable(); } },
    commands: { registerCommand: () => { state.commands++; return disposable(); } },
    window: {
      createOutputChannel: () => ({ appendLine: message => state.logs.push(message), dispose() {} }),
      createQuickPick: () => {
        const pick = { onDidHide: disposable, onDidChangeSelection: disposable, show() {}, dispose() {} };
        state.picks.push(pick);
        return pick;
      }
    }
  };
  const fakeFs = { promises: { readFile: async path => {
    state.reads.push(path);
    const result = files[path];
    if (typeof result === 'function') return result();
    if (result === undefined) throw new Error('ENOENT');
    return result;
  } } };
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require: name => name === 'vscode' ? vscode : name === 'fs' ? fakeFs : require(name)
  }, { filename: extensionPath });
  const context = { subscriptions: [] };
  const ready = exports.activate(context);
  return {
    state, config, files, workspace, context, ready,
    async items() { await exports.showQuickPick(); return state.picks.at(-1).items; },
    async labels() { return (await this.items()).map(item => item.label); },
    change(key) { state.changeConfig({ affectsConfiguration: section => section === key || key.startsWith(section + '.') }); },
    async actions(index, text) {
      return state.providers[index].provideCodeActions({ uri: 'file:///test.scss', lineAt: () => ({ text, range: new Range(new Position(), new Position(0, text.length)) }) }, { start: new Position() });
    }
  };
}

test('multiple files merge same-value candidates and reuse memory for all operations', async () => {
  const h = setup(['color.scss', 'size.scss', 'color.scss'], {
    '/project/color.scss': '$primary: #20bec8;\n$another: #20bec8;',
    '/project/size.scss': '$body: px2rem(16px);\n--space: 16px;'
  });
  await h.ready;
  assert.equal(h.state.reads.length, 2);
  assert.deepEqual(Array.from(await h.labels()).sort(), ['$another', '$body', '$primary', 'var(--space)'].sort());
  assert.equal((await h.actions(0, 'color: #20bec8;')).length, 2);
  const sizes = await h.actions(1, 'font-size: 16px;');
  assert.deepEqual(Array.from(sizes, action => action.edit.text), ['$body', 'var(--space)', '1rem', 'px2rem(16px)']);
  await h.labels();
  h.change('editor.fontSize');
  h.config.rootFontSize = 8;
  h.change('cssAction.rootFontSize');
  assert.ok((await h.actions(1, 'font-size: 16px;')).some(action => action.edit.text === '2rem'));
  assert.equal(h.state.reads.length, 2);
  assert.equal(h.state.commands, 1);
  assert.equal(h.state.providers.length, 2);
});

test('legacy string, file change/delete/create, and missing-file recovery', async () => {
  const h = setup('color.scss', { '/project/color.scss': '$old: red;' });
  assert.deepEqual(Array.from(await h.labels()), ['$old']);
  h.files['/project/color.scss'] = '$new: blue;';
  h.state.watchers[0].change();
  assert.deepEqual(Array.from(await h.labels()), ['$new']);
  delete h.files['/project/color.scss'];
  h.state.watchers[0].delete();
  assert.equal((await h.labels()).length, 0);
  assert.equal(h.state.logs.length, 1);
  h.files['/project/color.scss'] = '$restored: green;';
  h.state.watchers[0].create();
  assert.deepEqual(Array.from(await h.labels()), ['$restored']);
  h.config.variablesFile = ['color.scss', 'missing.scss'];
  h.change('cssAction.variablesFile');
  assert.deepEqual(Array.from(await h.labels()), ['$restored']);
  assert.ok(h.state.watchers[0].disposed);
  h.config.variablesFile = [];
  h.change('cssAction.variablesFile');
  assert.equal((await h.labels()).length, 0);
  h.context.subscriptions.forEach(item => item.dispose());
  assert.ok(h.state.watchers.every(watcher => watcher.disposed));
});

test('an older asynchronous read cannot overwrite a newer configuration', async () => {
  let finishOld;
  const h = setup('old.scss', {
    '/project/old.scss': () => new Promise(resolve => { finishOld = resolve; }),
    '/project/new.scss': '$latest: blue;'
  });
  const pendingPick = h.labels();
  h.config.variablesFile = 'new.scss';
  h.change('cssAction.variablesFile');
  assert.deepEqual(Array.from(await h.labels()), ['$latest']);
  finishOld('$stale: red;');
  await h.ready;
  assert.deepEqual(Array.from(await pendingPick), ['$latest']);
  assert.deepEqual(Array.from(await h.labels()), ['$latest']);
});

test('no workspace does not attempt relative reads', async () => {
  const h = setup(undefined);
  await h.ready;
  h.workspace.workspaceFolders = undefined;
  h.config.variablesFile = 'color.scss';
  h.state.changeFolders();
  assert.equal((await h.labels()).length, 0);
  assert.equal(h.state.reads.length, 0);
});


test('registered languages have matching activation events and command activation', () => {
  const manifest = require('../package.json');
  const events = manifest.activationEvents;
  assert.ok(events.includes('onCommand:cssAction.pickVariable'));
  const h = setup(undefined);
  for (const selectors of h.state.selectors) {
    for (const { language } of selectors) {
      assert.ok(events.includes(`onLanguage:${language}`), `Missing activation: ${language}`);
    }
    assert.ok(selectors.some(item => item.language === 'javascriptreact'));
    assert.ok(selectors.some(item => item.language === 'typescriptreact'));
  }
  h.context.subscriptions.forEach(item => item.dispose());
});


test('leading-slash file paths retain legacy workspace-relative behavior', async () => {
  for (const setting of ['/src/style/variables.scss', ['/src/style/variables.scss', 'src/style/variables.scss']]) {
    const h = setup(setting, { '/project/src/style/variables.scss': '$legacy: red;' });
    assert.deepEqual(Array.from(await h.labels()), ['$legacy']);
    assert.deepEqual(h.state.reads, ['/project/src/style/variables.scss']);
    assert.equal(h.state.watchers[0].pattern.base, '/project/src/style');
    h.context.subscriptions.forEach(item => item.dispose());
  }
});


test('non-string and non-array variablesFile values are safely ignored', async () => {
  for (const invalid of [{}, 123, true, null]) {
    const h = setup(invalid, { '/project/color.scss': '$primary: red;' });
    await h.ready;
    assert.equal((await h.labels()).length, 0);
    assert.equal(h.state.reads.length, 0);
    assert.equal(h.state.watchers.length, 0);
    h.config.variablesFile = 'color.scss';
    h.change('cssAction.variablesFile');
    assert.deepEqual(Array.from(await h.labels()), ['$primary']);
    h.config.variablesFile = invalid;
    h.change('cssAction.variablesFile');
    assert.equal((await h.labels()).length, 0);
    h.context.subscriptions.forEach(item => item.dispose());
  }
});
