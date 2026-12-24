const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { listCodexModels } = require('./codexModels');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'song-model-refresh-'));
process.env.LOG_DIR = path.join(root, 'logs');

function selectElement() {
  return { options: [], _value: '', disabled: false,
    set innerHTML(text) { this.options = [{ value: '', textContent: text }]; this._value = ''; },
    get value() { return this._value; }, set value(value) { this._value = this.options.some(o => o.value === value) ? value : ''; },
    appendChild(option) { this.options.push(option); } };
}
function makeUi(kind) {
  const select = selectElement(); const saved = []; const statuses = [];
  const workspace = { id: 'one', provider: 'codex', model: 'keep', activeModelSlotId: 'second',
    modelSlots: [{ id: 'first', provider: 'codex', model: 'stale' }, { id: 'second', provider: 'codex', model: 'keep' }] };
  const context = vm.createContext({ console: { log() {}, warn() {}, error() {} }, currentWorkspaceId: 'one', currentProvider: 'codex',
    workspaces: [workspace], shellCurrentWorkspace: workspace, shellModelSelectorEl: select, shellProviders: [],
    shellProviderSelectorEl: { value: 'codex', options: [{ text: 'Codex SDK' }], selectedIndex: 0 },
    document: { getElementById: id => id === 'model-select' ? select : null, createElement: () => ({}), addEventListener() {} },
    createElement: (_tag, attrs, text) => ({ ...attrs, textContent: text }),
    appendSystemMessage: (...args) => statuses.push(args), showStatus: (...args) => statuses.push(args), formatUserError: error => error.message,
    window: { songApi: { listModels: async () => ({ success: true, models: ['keep', 'new'] }),
      updateWorkspace: async (_id, changes) => { saved.push(changes);return { success: true, workspace: { ...workspace, ...changes } }; } } }
  });
  const file = kind === 'shell' ? '../renderer/workspace/modelSelector.js' : '../renderer/config/modelsTab.js';
  vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), context);
  if (kind === 'shell') {
    vm.runInContext("shellSelectorWorkspaceId = 'one';", context);
    context.restoreShellGenSettings = async () => {};
  } else {
    context.clearModelTestStatus = () => {};
    context.renderModelSlots = () => {};
    context.updateModelSummary = () => {};
    context.persistModelSlots = async current => saved.push(JSON.parse(JSON.stringify(current)));
  }
  return { context, select, workspace, saved, statuses,
    load: () => kind === 'shell' ? context.loadShellModels(context.currentProvider, workspace.model, workspace) : context.loadModels(context.currentProvider) };
}

async function run() {
  const { CODEX_RUNTIME_VERSION } = require('./codexRuntime');
  const sdkMetadata = require.resolve.paths('@openai/codex-sdk')
    .map(directory => path.join(directory, '@openai/codex-sdk/package.json')).find(file => fs.existsSync(file));
  assert.ok(sdkMetadata, 'The Codex SDK package metadata must be installed');
  assert.equal(CODEX_RUNTIME_VERSION, JSON.parse(fs.readFileSync(sdkMetadata, 'utf8')).version,
    'The packaged runtime must match the SDK version; old runtimes can silently return obsolete model catalogs.');
  const fixture = path.join(root, 'codex-fixture.js');
  fs.writeFileSync(fixture, `
    const rl=require('readline').createInterface({input:process.stdin});
    rl.on('line',line=>{
      const m=JSON.parse(line);const mode=process.env.SONG_MODEL_FIXTURE;
      if(m.method==='initialized')return;
      if(!['initialize','model/list'].includes(m.method))process.exit(19);
      if(m.method==='model/list'&&mode==='hang')return;
      if(m.method==='model/list'&&mode==='error'){console.log(JSON.stringify({id:m.id,error:{code:-32600,message:'Sign in required'}}));return;}
      if(m.method==='model/list'&&mode==='exit')process.exit(7);
      if(m.method==='model/list'&&mode==='malformed'){console.log(JSON.stringify({id:m.id,result:{}}));return;}
      let result={};
      if(m.method==='model/list') {
        result=mode==='changed'?{data:[{model:'new'}]}:m.params.cursor?{data:[{model:'keep'},{model:'last'}]}:
          {data:[{id:'alias',model:'keep'},{model:'hidden',hidden:true}],nextCursor:'page2'};
      }
      const reply=JSON.stringify({id:m.id,result});process.stdout.write(reply.slice(0,8));setImmediate(()=>process.stdout.write(reply.slice(8)+'\\n'));
    });
  `);
  const query = mode => listCodexModels({ executable: process.execPath, argsPrefix: [fixture], cwd: root,
    env: { ...process.env, SONG_MODEL_FIXTURE: mode }, timeoutMs: 1000 });
  assert.deepEqual(await query('normal'), ['keep', 'last']);
  assert.deepEqual(await query('changed'), ['new']);
  await assert.rejects(query('error'), /Sign in required/);
  await assert.rejects(query('malformed'), /invalid model catalog/);
  await assert.rejects(query('exit'), /exited before returning/);
  await assert.rejects(query('hang'), /timed out/);

  const adapter = require('./codexAdapter'); const original = adapter.listAvailableModels;
  const providers = require('./providers'); let discoveryCalls = 0;
  try {
    adapter.listAvailableModels = async () => ++discoveryCalls === 1 ? ['first'] : ['second'];
    assert.deepEqual(await providers.listModels('codex'), ['first']);
    assert.deepEqual(await providers.listModels('codex'), ['second']);
    assert.deepEqual(providers.getProvider('codex').models, ['second']);
    adapter.listAvailableModels = async () => { throw new Error('Catalog offline'); };
    await assert.rejects(providers.listModels('codex'), /Catalog offline/);
  } finally { adapter.listAvailableModels = original; }
  const discovery = require('./codexModels'); const originalDiscovery = discovery.listCodexModels;
  try {
    discovery.listCodexModels = async options => {
      assert.equal(options.executable, '/fixture/codex');
      assert.equal(options.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE, process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE || 'codex_sdk_ts');
      return ['identity-matched'];
    };
    assert.deepEqual(await adapter.listAvailableModels({ codexPathOverride: '/fixture/codex' }), ['identity-matched']);
  } finally { discovery.listCodexModels = originalDiscovery; }

  for (const kind of ['shell', 'configuration']) {
    const { context: ui, select, workspace, saved, load } = makeUi(kind);
    await load(); assert.equal(select.value, 'keep', kind);
    assert.ok(!select.options.some(o => o.value === 'stale'), kind);
    assert.equal(saved.length, 0, 'A valid selection must not be rewritten');
    ui.window.songApi.listModels = async () => ({ success: true, models: ['new'] });
    await load(); assert.equal(select.value, '', kind); assert.equal(workspace.model, '', kind);
    assert.equal(workspace.modelSlots.find(s => s.id === 'second').model, '', kind);
    if (kind === 'shell') { ui.normalizeShellModelSlots(workspace); assert.equal(workspace.model, ''); }
    workspace.model = 'keep';workspace.modelSlots.find(s => s.id === 'second').model = 'keep';
    ui.window.songApi.listModels = async () => ({ success: false, error: { message: 'Offline' } });
    await load();assert.equal(select.value, 'keep', kind);assert.equal(workspace.model, 'keep', kind);
    let resolveFirst;
    ui.window.songApi.listModels = async id => id === 'codex' ? new Promise(resolve => { resolveFirst=resolve; }) : { success: true, models: ['ollama-new'] };
    const old = load();
    workspace.provider = 'ollama';workspace.model = 'ollama-new';workspace.modelSlots.find(s => s.id === 'second').provider = 'ollama';workspace.modelSlots.find(s => s.id === 'second').model = 'ollama-new';
    ui.currentProvider = 'ollama';
    ui.shellProviderSelectorEl.value = 'ollama';
    await load();resolveFirst({ success: true, models: ['codex-late'] });await old;
    assert.equal(select.value, 'ollama-new', kind);assert.ok(!select.options.some(o => o.value === 'codex-late'), kind);
  }
  const { context: ui, select } = makeUi('shell');
  let called = 0;ui.window.songApi.listModels = async () => { called++;return {success:true,models:['keep','stale']}; };
  await ui.handleShellProviderChange();assert.equal(called,1);assert.equal(select.value,'keep');
  ui.shellCurrentWorkspace.modelSlots.push({id:'old-ollama',provider:'ollama',model:'previous-ollama'});
  ui.shellProviderSelectorEl.value = 'ollama';
  ui.window.songApi.listModels = async () => ({success:true,models:['keep','previous-ollama']});
  await ui.handleShellProviderChange();assert.equal(select.value,'keep');
  console.log('Codex live discovery protocol, pagination, changed catalogs, errors/timeouts, automatic provider refresh, selection preservation/removal and stale-response guards passed.');
}
run().catch(error => { console.error(error);process.exitCode=1; }).finally(() => fs.rmSync(root,{recursive:true,force:true}));
