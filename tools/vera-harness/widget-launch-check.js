'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ts = process.env.VERA_TYPESCRIPT_PATH ? require(process.env.VERA_TYPESCRIPT_PATH) : require('typescript');
const { loadSource, loadVera, sourceRoot } = require('./source-loader');
function syntaxErrors(compiled) {
  return (compiled.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error)
    .map(d => ({ code: d.code, start: d.start, message: ts.flattenDiagnosticMessageText(d.messageText, '\n') }));
}
const navigation = loadVera('AppNavigation');
const file = path.join(sourceRoot, 'entryability/EntryAbility.ets');
const source = fs.readFileSync(file, 'utf8');
const compiled = ts.transpileModule(source, {
  fileName: 'EntryAbility.ts',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  reportDiagnostics: true
});
assert.deepEqual(syntaxErrors(compiled), [],
  'EntryAbility must transpile without syntax errors');

const callLaunch = { launchReason: 10 };
const uiLaunch = { launchReason: 0 };
const project = { id: 'project-1' };
const runnable = { id: 'version-2', vbc2: 'fixture-bytecode' };
const pause = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function params(values = {}) {
  return { projectId: '', versionId: '', vbc2: '', shortcutMode: '', launchError: '',
    baseVersionId: '', chatId: '', prompt: '', run: '', fromList: '', makeWidget: '', widgetFresh: '', formId: '', ...values };
}
const library = () => ({ name: 'library', param: params() });
const projectPath = (id = project.id) => ({ name: 'project', param: params({ projectId: id }) });
const runnerPath = (id = project.id, version = runnable) => ({ name: 'runner',
  param: params({ projectId: id, versionId: version.id, vbc2: version.vbc2 }) });
const isolatedPath = (values = {}) => ({ name: 'isolatedRunner', param: params({ shortcutMode: 'true', ...values }) });
const snapshot = value => JSON.parse(JSON.stringify(value));

function fixture(options = {}) {
  const errors = [], reads = [], events = [], stages = [], initialization = [];
  let committedReader, refreshCoverage, runtimeHost;
  const store = {
    init(dir) { reads.push(['init', dir]); initialization.push('store'); },
    setWidgetStateRemovedListener(listener) { assert.equal(typeof listener, 'function'); initialization.push('removeListener'); },
    setLiveVersionChanged(listener) { assert.equal(typeof listener, 'function'); initialization.push('liveListener'); },
    getProject(id) { reads.push(['project', id]); return options.missingProject ? null : { ...project, id }; },
    getLatestRunnableVersion(id) { reads.push(['version', id]); return options.noBytecode ? null : runnable; }
  };
  class LocalStorage {
    constructor() { this.values = new Map(); }
    setOrCreate(key, value) { this.values.set(key, value); }
    get(key) { return this.values.get(key); }
  }
  const dependencies = {
    '@kit.AbilityKit': { UIAbility: class {}, AbilityConstant: { LaunchReason: { CALL: callLaunch.launchReason } },
      contextConstant: { Scenarios: { SCENARIO_MOVE_MISSION_TO_FRONT: 1, SCENARIO_SHOW_ABILITY: 2,
        SCENARIO_BACK_TO_CALLER_ABILITY_WITH_RESULT: 4 } } },
    '@kit.ArkTS': { util: {
      Base64Helper: class { decodeSync(value) { return Buffer.from(value, 'base64'); } },
      TextDecoder: { create: () => ({ decodeToString: value => value.toString('utf8') }) }
    } },
    '../runtime/WidgetBackground': { widgetBackground: options.widgetBackground || {
      checkpoint: work => work(options.checkpointGrant || null)
    } },
    '../runtime/InProcessHost': { InProcessHost: { get() {
      assert.equal(dependencies['../vera/VeraPermissions'].AbilityContext.value, ability.context);
      assert(initialization.includes('store') && initialization.includes('bindings'));
      initialization.push('host');
      runtimeHost = {
        committedState: appId => appId,
        async whenAppRefreshSettled(id) { options.onAppBarrier?.(id); },
        configureAppRefreshCoverage(coverage) { refreshCoverage = coverage; initialization.push('coverage'); },
        postAppRefresh(id, resolveTarget, current) { options.onAppRefresh?.({ id, resolveTarget, current }); },
        async checkpointBackground() {
          if (options.checkpointError) throw Error('checkpoint failed');
        }
      };
      return runtimeHost;
    } } },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {}, error(...args) { errors.push(args); } } },
    '../components/LaunchTrust': loadSource(path.join(sourceRoot, 'components/LaunchTrust.ets')),
    '../runtime/trace/StageTrace': options.trace || loadSource(path.join(sourceRoot, 'runtime/trace/StageTrace.ets')),
    '../vera/RecordBench': { setRecordBench() {} },
    '../vera/AppNavigation': navigation,
    '../vera/ProjectStore': { store },
    '../vera/SettingsStore': { settings: {
      init() { initialization.push('settings'); },
      useLocalSelector: () => Boolean(options.localSelector),
      useLocalModel() { initialization.push('modelCheck'); return false; }
    } },
    '../vera/harness/model/decision/LocalJev': { localJev: { prepare() { initialization.push('selector'); } } },
    '../vera/FormBindings': { formBindings: { init() { initialization.push('bindings'); } },
      async refreshFormBindings() { initialization.push('refreshBindings'); } },
    '../vera/FormUpdater': {
       configureCardRefreshCommittedReader(reader) { committedReader = reader; initialization.push('reader'); },
       configureCardRefreshAppBarrier(reader) { options.barrier = reader; initialization.push('barrier'); },
       removeWidgetState() {},
       async sweepWidgetSnapshots() { initialization.push('sweep'); },
       async refreshForms() { initialization.push('reconcile'); options.onReconcile?.(options.barrier); },
       async appRefreshCovers(id) { return options.appRefreshCovers?.(id) ?? false; },
       resolveAppRefreshTarget(id, current) { return options.resolveAppRefreshTarget?.(id, current); },
      BACKGROUND_FLUSH_MS: 3000,
      async flushCardRefreshes(budget) { if (options.flush) options.flush(budget); }
    },
    '../vera/WidgetActionCall': { registerWidgetActionCall(callee, context, host) {
      assert.equal(callee, ability.callee);
      assert.equal(context, ability.context);
      assert.equal(host, runtimeHost);
      initialization.push('callee');
      return () => initialization.push('calleeCleanup');
    } },
    '../vera/VeraCatalogFile': { loadCatalogFile() { initialization.push('catalog'); } },
    '../vera/harness/model/local/LocalModelConfig': { localModelConfig: { load() { initialization.push('modelConfig'); } } },
    '../vera/harness/model/local/LocalModel': { localModelRuntime: { init() { initialization.push('model'); }, release() {} } },
    '../vera/PowerKeyProbe': { startPowerKeyProbe() { initialization.push('powerProbe'); } },
    '../vera/VeraCompiler': { compileVeraSource() {
      assert(initialization.includes('catalog'), 'catalog must load before proof compilation');
      initialization.push('compile');
      return { vbc2: 'proof-bytecode' };
    } },
    '../vera/VeraPermissions': {
      AbilityContext: { value: null },
      requestCalendarPermissions: async () => { initialization.push('calendar'); },
      requestMicrophonePermission: async () => { initialization.push('microphone'); }
    }
  };
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', 'LocalStorage', 'AppStorage', compiled.outputText)(name => {
    if (Object.hasOwn(dependencies, name)) { return dependencies[name]; }
    if (name === '@kit.ArkUI' || name.startsWith('../vera/')) { return {}; }
    throw Error('Unexpected ability dependency: ' + name);
  }, mod, mod.exports, LocalStorage, { setOrCreate() {} });
  const ability = new mod.exports.default();
  ability.context = { filesDir: '/fixture/files', async setOnNewWantSkipScenarios() {} };
  ability.callee = {};

  function createStage(normalFullScreen = false) {
    const calls = [], windowCalls = [], toasts = [], gates = {};
    const stack = {
      paths: [],
      size() { return this.paths.length; },
      getAllPathName() { return this.paths.map(info => info.name); },
      getParamByIndex(index) { return this.paths[index]?.param; },
      popToIndex(index, animated = true) {
        if (index < 0 || index >= this.paths.length) { return; }
        this.paths.splice(index + 1);
        const call = { paths: snapshot(this.paths), animated };
        calls.push(call);
        events.push(['paths', stages.indexOf(stage), call]);
      },
      popToName(name, animated = true) {
        const index = this.paths.findIndex(info => info.name === name);
        if (index < 0) { return -1; }
        this.popToIndex(index, animated);
        return index;
      },
      setPathStack() {
        assert.fail('Fresh destinations must use pushPath to initialise native indices');
      },
      clear(animated) {
        this.paths = [];
        const call = { paths: [], animated };
        calls.push(call);
        events.push(['paths', stages.indexOf(stage), call]);
      },
      pushPath(info, animated) {
        let call = calls[calls.length - 1];
        assert.equal(animated, false, 'external launches must not animate');
        if (!call) {
          call = { paths: snapshot(this.paths), animated };
          calls.push(call);
          events.push(['paths', stages.indexOf(stage), call]);
        }
        assert.equal(call.animated, false);
        info.index = -1;
        const { index, ...route } = info;
        assert.equal(index, -1);
        this.paths.push(snapshot(route));
        call.paths = snapshot(this.paths);
      }
    };
    async function apply(type, value) {
      windowCalls.push([type, snapshot(value)]);
      events.push([type, stages.indexOf(stage), snapshot(value)]);
      const gate = gates[type];
      delete gates[type];
      if (gate) { await gate.promise; }
      if (type === 'layout') { mainWindow.fullScreen = value; }
      else { mainWindow.bars = value.slice(); }
    }
    const mainWindow = {
      fullScreen: normalFullScreen,
      bars: ['status', 'navigation'],
      getWindowProperties: () => ({ isLayoutFullScreen: mainWindow.fullScreen }),
      getUIContext: () => ({ getPromptAction: () => ({ showToast(value) {
        toasts.push(value);
        events.push(['toast', stages.indexOf(stage), value]);
      } }) }),
      setWindowLayoutFullScreen: value => apply('layout', value),
      setWindowSystemBarEnable: value => apply('bars', value)
    };
    const stage = {
      calls, windowCalls, toasts, stack, mainWindow,
      getMainWindowSync: () => mainWindow,
      loadContent(page, storage, callback) {
        assert.equal(page, 'pages/AppShell');
        this.session = storage.get('navigationSession');
        assert(this.session instanceof navigation.AppNavigationSession);
        this.loaded = callback;
      },
      holdNext(type) { assert.equal(gates[type], undefined); return (gates[type] = deferred()); }
    };
    stages.push(stage);
    ability.onWindowStageCreate(stage);
    return stage;
  }
  async function idle() {
    for (let i = 0; i < 30; i++) {
      await pause();
      assert.deepEqual(errors, [], 'ability must not log errors');
      if (ability.routeDrainGeneration === -1) { return; }
    }
    assert.fail('route drain did not become idle');
  }
  async function launch(want) {
    const previous = ability.lastDestination;
    const queued = [];
    const queueRoute = ability.queueRoute;
    ability.queueRoute = function(...args) {
      queueRoute.apply(this, args);
      queued.push(this.pendingRoute);
    };
    try { ability.onNewWant(want, {}); }
    finally { ability.queueRoute = queueRoute; }
    assert.equal(queued.length, 1, 'launch must queue exactly one route, even if it commits synchronously');
    const request = queued[0];
    assert(request, 'launch must queue a route');
    await idle();
    assert.equal(ability.pendingRoute, null, 'the current route must be cleared');
    if (request.kind !== 'shortcut' && request.kind !== 'home' && options.missingProject) {
      assert.equal(ability.lastDestination, previous, 'a deleted project must not replace the committed route');
    } else {
      assert.equal(ability.lastDestination, request, 'the committed destination must be the current request');
    }
    return request;
  }
  return { ability, createStage, idle, launch, reads, errors, events, stages, initialization,
    readCommitted: appId => committedReader(appId), appRefreshCovers: appId => refreshCoverage(appId) };
}
async function ready(options = {}) {
  const f = fixture(options);
  f.stage = f.createStage(options.normalFullScreen || false);
  f.stage.loaded({});
  f.stage.session.attach(f.stage.stack);
  await f.idle();
  assert.deepEqual(f.stage.calls, [{ paths: [library()], animated: false }]);
  f.stage.calls.length = 0;
  f.stage.windowCalls.length = 0;
  f.events.length = 0;
  return f;
}
function assertCommit(f, stage, paths, isolated, normalFullScreen = false) {
  assert.deepEqual(stage.calls, [{ paths, animated: false }]);
  assert.deepEqual(stage.stack.paths, paths, 'the complete committed stack must match the launch route');
  assert.deepEqual(stage.windowCalls, [
    ['layout', isolated || normalFullScreen], ['bars', isolated ? [] : ['status', 'navigation']]
  ]);
  assert.equal(stage.mainWindow.fullScreen, isolated || normalFullScreen);
  assert.deepEqual(stage.mainWindow.bars, isolated ? [] : ['status', 'navigation']);
  assert.equal(f.ability.pendingRoute, null);
  assert.deepEqual(f.errors, []);
}
function captureCardLaunch(card, handler, state, expectedParams, scope = {}) {
  // Transpile just the launch handler; TypeScript does not understand ArkUI's build syntax.
  const source = fs.readFileSync(path.join(sourceRoot, 'widget/pages', card + '.ets'), 'utf8');
  const match = source.match(handler);
  assert(match, card + ' launch handler must exist');
  const compiled = ts.transpileModule('function launch() ' + match[1], {
    compilerOptions: { target: ts.ScriptTarget.ES2020 }, reportDiagnostics: true
  });
  assert.deepEqual(syntaxErrors(compiled), []);
  const actions = [];
  function postCardAction(owner, action) {
    assert.equal(owner, state);
    actions.push(action);
  }
  new Function('postCardAction', ...Object.keys(scope), compiled.outputText + '\nreturn launch;')
    (postCardAction, ...Object.values(scope)).call(state);
  assert.deepEqual(actions, [{ action: 'router', abilityName: 'EntryAbility', params: expectedParams }], card);
  return actions[0].params;
}
const liveCardOpen = /^  (?:private )?openApp\(\)[^{]*(\{[\s\S]*?^  \})/m;
const widgetRowClick = /^ {10}\.onClick\(\(\) => (\{[\s\S]*?^ {10}\})\)/m;

let passed = 0;
async function test(name, run) {
  if (process.env.VERA_CHECK_FILTER && !new RegExp(process.env.VERA_CHECK_FILTER).test(name)) { return; }
  await run();
  passed++;
  console.log('PASS ' + name);
}

(async () => {
  await test('initial headless CALL background preserves normal foreground departure checkpoints', async () => {
    const events = [];
    const f = fixture({ widgetBackground: { checkpoint(work) {
      events.push('checkpoint');
      return work(null);
    } }, flush: budget => events.push(budget) });
    f.ability.onCreate({}, callLaunch);
    f.ability.onBackground();
    await pause();
    assert.deepEqual(events, []);
    assert(!f.initialization.includes('sweep') && !f.initialization.includes('reconcile'));
    f.ability.onForeground();
    assert.deepEqual(f.initialization.slice(-2), ['sweep', 'reconcile']);
    f.ability.onBackground();
    await pause();
    assert.deepEqual(events, ['checkpoint', 3000]);

    const normalBudgets = [];
    const normal = fixture({ flush: budget => normalBudgets.push(budget) });
    normal.ability.onCreate({}, uiLaunch);
    normal.ability.onBackground();
    await pause();
    assert.deepEqual(normalBudgets, [3000]);

    const promotedBudgets = [];
    const promoted = fixture({ flush: budget => promotedBudgets.push(budget) });
    promoted.ability.onCreate({}, callLaunch);
    promoted.ability.onForeground();
    promoted.ability.onBackground();
    await pause();
    assert.deepEqual(promotedBudgets, [3000]);

    const uiWantBudgets = [];
    const uiWant = fixture({ flush: budget => uiWantBudgets.push(budget) });
    uiWant.ability.onCreate({}, callLaunch);
    uiWant.ability.onNewWant({}, uiLaunch);
    uiWant.ability.onBackground();
    await pause();
    assert.deepEqual(uiWantBudgets, [3000]);
  });
  await test('background widget flush uses remaining coordinated grant even when checkpoint fails', async () => {
    for (const remaining of [null, 0, 250, 5000]) {
      for (const checkpointError of [false, true]) {
        const budgets = [];
        const f = fixture({ checkpointError, flush: budget => budgets.push(budget),
          checkpointGrant: remaining === null ? null : { remainingMs: () => remaining } });
        f.ability.onCreate({}, callLaunch);
        await f.ability.checkpointBackground();
        assert.deepEqual(budgets, [remaining === null ? 3000 : Math.min(3000, remaining)]);
      }
    }
  });
  await test('background lifecycle forwards grant diagnostics and expiration under one operation', async () => {
    const events = [];
    const trace = loadSource(path.join(sourceRoot, 'runtime/trace/StageTrace.ets'));
    const f = fixture({ trace: { ...trace, StateLifecycleDiag: {
      operation: () => 42, now: () => 100, elapsed: () => 25,
      emit: (...args) => events.push(args)
    } }, widgetBackground: { async checkpoint(work, diagnostic) {
      diagnostic('BG_BEGIN', 'NONE');
      diagnostic('BG_GRANT', 'GRANTED', false);
      f.ability.diagnosticForegroundCount++;
      diagnostic('BG_EXPIRED', 'CALLBACK', true);
      diagnostic('BG_CANCEL', 'CANCELLED', true);
      await work({ remainingMs: () => 0 });
      diagnostic('BG_SETTLED', 'HOST_RESOLVED', true);
    } } });
    f.ability.onCreate({}, callLaunch);
    events.length = 0;
    await f.ability.checkpointBackground();
    assert.deepEqual(events, [
      ['MAIN', 'BG_BEGIN', 42],
      ['MAIN', 'BG_GRANT', 42, 'GRANTED', 25, false, undefined, false],
      ['MAIN', 'BG_EXPIRED', 42, 'CALLBACK', 25, true, undefined, true],
      ['MAIN', 'BG_CANCEL', 42, 'CANCELLED', 25, true, undefined, true],
      ['MAIN', 'BG_SETTLED', 42, 'HOST_RESOLVED', 25, true, undefined, true]
    ]);
  });
  await test('CALL cold start is runtime-only and the first UI Want bootstraps once before proof compilation', async () => {
    const covered = `${project.id}/${runnable.id}`;
    const f = fixture({ localSelector: true, appRefreshCovers: id => id === covered });
    const callWant = { parameters: { projectId: project.id, launchMode: 'runLatest',
      veraVmSafetyBenchmark: 'call-must-not-run', proofSource: 'ignored', cloudKey: 'ignored' } };
    const guards = ['vmSafetyLaunchRequested', 'extractProjectId', 'extractDevParameters', 'navigateToProject'];
    const saved = guards.map(name => f.ability[name]);
    for (const name of guards) { f.ability[name] = () => assert.fail('CALL must skip ' + name); }
    f.ability.onCreate(callWant, callLaunch);
    f.ability.onNewWant(callWant, callLaunch);
    const runtimeInitialization = ['settings', 'store', 'bindings', 'host', 'reader', 'barrier', 'coverage', 'callee',
      'removeListener', 'liveListener'];
    assert.deepEqual(f.initialization, runtimeInitialization);
    assert.equal(f.readCommitted('project/version'), 'project/version');
    assert.equal(await f.appRefreshCovers(covered), true);
    assert.equal(await f.appRefreshCovers(`${project.id}/older-version`), false);
    assert.equal(f.ability.vmSafetyLaunchMode, 'normal');
    assert.equal(f.ability.pendingRoute, null);
    guards.forEach((name, index) => { f.ability[name] = saved[index]; });
    f.ability.onNewWant({ parameters: { proofSource: Buffer.from('proof').toString('base64') } }, uiLaunch);
    assert.equal(f.ability.pendingRoute.kind, 'proof');
    assert.deepEqual(f.initialization.slice(runtimeInitialization.length), ['sweep', 'catalog', 'modelConfig', 'model', 'powerProbe', 'compile',
      'selector', 'settings', 'modelCheck']);
    const stage = f.createStage();
    stage.loaded({});
    stage.session.attach(stage.stack);
    await f.idle();
    assertCommit(f, stage, [library(), { name: 'runner', param: params({ vbc2: 'proof-bytecode' }) }], false);
    const revision = f.ability.launchRevision;
    const initialization = f.initialization.slice();
    f.ability.onNewWant(callWant, callLaunch);
    assert.equal(f.ability.launchRevision, revision);
    assert.deepEqual(f.initialization, initialization);
    await f.launch({ parameters: { projectId: project.id } });
    f.ability.onWindowStageDestroy();
    const replacement = f.createStage();
    replacement.loaded({});
    replacement.session.attach(replacement.stack);
    await f.idle();
    for (const name of ['host', 'callee', 'sweep', 'catalog', 'modelConfig', 'model', 'powerProbe', 'selector', 'modelCheck']) {
      assert.equal(f.initialization.filter(event => event === name).length, 1, name + ' must initialize once');
    }
    assert.equal(f.initialization.filter(event => event === 'calendar').length, 2);
    assert.equal(f.initialization.filter(event => event === 'microphone').length, 2);
    f.ability.onDestroy();
    assert.equal(f.initialization.at(-1), 'calleeCleanup');
  });
  await test('A first window stage after CALL bootstraps UI without replaying the CALL Want', async () => {
    const f = fixture();
    f.ability.onCreate({ parameters: { projectId: project.id, proofSource: 'ignored' } }, callLaunch);
    const stage = f.createStage();
    stage.loaded({});
    stage.session.attach(stage.stack);
    await f.idle();
    assertCommit(f, stage, [library()], false);
    await f.launch({ parameters: { projectId: project.id, veraRun: '1' } });
    assert.equal(f.initialization.filter(event => event === 'catalog').length, 1);
    assert(!f.initialization.includes('compile'));
    assert.deepEqual(stage.stack.paths, [library(), projectPath(), runnerPath()]);
  });
  await test('Normal onCreate preserves UI routing and the isolated VM-safety launch path', async () => {
    const f = fixture();
    f.ability.onCreate({ parameters: { proofSource: Buffer.from('proof').toString('base64') } }, uiLaunch);
    assert.equal(f.ability.pendingRoute.kind, 'proof');
    assert(f.initialization.indexOf('catalog') < f.initialization.indexOf('compile'));
    const stage = f.createStage();
    stage.loaded({});
    stage.session.attach(stage.stack);
    await f.idle();
    assertCommit(f, stage, [library(), { name: 'runner', param: params({ vbc2: 'proof-bytecode' }) }], false);
    assert.equal(f.initialization.filter(event => event === 'catalog').length, 1);
    const benchmark = fixture();
    benchmark.ability.scheduleVmSafetyBenchmark = runId => assert.equal(runId, 'native-benchmark');
    benchmark.ability.onCreate({ parameters: { veraVmSafetyBenchmark: 'native-benchmark' } }, uiLaunch);
    assert.equal(benchmark.ability.vmSafetyLaunchMode, 'benchmark');
    assert.deepEqual(benchmark.initialization, []);
  });
  await test('Returning to a missing library uses pushPath for the fresh root', async () => {
    const operations = [];
    const stack = {
      getAllPathName: () => ['project'],
      size: () => 1,
      setPathStack() { assert.fail('Fresh library must not use setPathStack'); },
      clear(animated) { operations.push(['clear', animated]); },
      pushPath(info, animated) { operations.push(['push', snapshot(info), animated]); }
    };
    navigation.returnToLibrary(stack);
    assert.deepEqual(operations, [['clear', false], ['push', library(), false]]);
  });
  await test('Returning to an existing library pops to its first entry without replacing params', async () => {
    const f = await ready();
    const root = f.stage.stack.paths[0];
    f.stage.stack.paths.push(projectPath(), library(), runnerPath());
    const names = f.stage.stack.getAllPathName();
    names.length = 0;
    assert.equal(f.stage.stack.size(), 4, 'path names must be a snapshot, not the stack storage');
    assert.equal(f.stage.stack.popToName('absent'), -1);
    assert.equal(f.stage.stack.size(), 4, 'an unknown name must leave the stack intact');
    navigation.returnToLibrary(f.stage.stack);
    assert.deepEqual(f.stage.stack.paths, [library()]);
    assert.equal(f.stage.stack.paths[0], root, 'popping must preserve the native root entry and its params');
    assert.deepEqual(f.stage.calls, [{ paths: [library()], animated: true }]);
    f.stage.stack.paths = [];
    f.stage.calls.length = 0;
    navigation.returnToLibrary(f.stage.stack);
    assert.deepEqual(f.stage.calls, [], 'returning on an empty stack must not create a destination');
    assert.equal(f.stage.stack.size(), 0);
  });
  await test('Home clears a stale stack before pushing a fresh library root', async () => {
    const f = fixture();
    const stage = f.createStage();
    stage.stack.paths.push({ name: 'previous', param: { stale: true } });
    stage.loaded({});
    stage.session.attach(stage.stack);
    await f.idle();
    assertCommit(f, stage, [library()], false);
    assert.equal(f.ability.lastDestination.kind, 'home');
  });
  await test('A widget launch appends to the existing navigation stack without replacing its root', async () => {
    const f = await ready();
    const root = f.stage.stack.paths[0];
    const existing = { name: 'apps', param: params({ prompt: 'Kept draft' }) };
    f.stage.stack.paths.push(existing);
    await f.launch({ parameters: { projectId: project.id, veraRun: '1' } });
    assertCommit(f, f.stage, [library(), existing, projectPath(), runnerPath()], false);
    assert.equal(f.stage.stack.paths[0], root);
    assert.equal(f.stage.stack.paths[1], existing, 'existing destinations and their params must survive');
  });
  for (const [card, capture] of [
    ['LiveCard', () => captureCardLaunch('LiveCard', liveCardOpen, { projectId: project.id, formId: 'form-7' },
      { projectId: project.id, launchMode: 'runLatest', veraFormId: '' })],
    ['WidgetCard', () => captureCardLaunch('WidgetCard', widgetRowClick, {},
      { projectId: project.id, launchMode: 'runLatest' }, { project })]
  ]) {
    await test(card + ' opens its latest runnable version in immersive shortcut mode', async () => {
      const parameters = capture();
      const f = await ready();
      f.stage.stack.paths.push(projectPath(), runnerPath());
      const request = await f.launch({ parameters });
      assert.equal(request.kind, 'shortcut');
      assertCommit(f, f.stage,
        [isolatedPath({ projectId: project.id, versionId: runnable.id, vbc2: runnable.vbc2 })], true);
    });
  }
  await test('An unbound LiveCard opens the page that binds it, over the library', async () => {
    const parameters = captureCardLaunch('LiveCard', liveCardOpen, { projectId: '', formId: 'form-7' },
      { projectId: '', launchMode: 'runLatest', veraFormId: 'form-7' });
    const f = await ready();
    const request = await f.launch({ parameters });
    assert.equal(request.kind, 'form');
    assertCommit(f, f.stage, [library(), { name: 'widgetBind', param: params({ formId: 'form-7' }) }], false);
  });
  const cases = [
    ['A widget row with a runnable version opens the runner over its project', {},
      { projectId: ' project-1 ', veraRun: '1' }, 'run', [library(), projectPath(), runnerPath()], false],
    ['A widget row with no runnable version opens the project', { noBytecode: true },
      { projectId: project.id, veraRun: '1' }, 'run', [library(), projectPath()], false],
    ['A widget row for a deleted project preserves home and says so', { missingProject: true },
      { projectId: project.id, veraRun: '1' }, 'run', [library()], false],
    ['An ordinary project launch does not run', {},
      { projectId: project.id }, 'project', [library(), projectPath()], false],
    ['A home-screen shortcut runs on its own', {},
      { projectId: project.id, launchMode: 'runLatest', veraRun: '1' }, 'shortcut',
      [isolatedPath({ projectId: project.id, versionId: runnable.id, vbc2: runnable.vbc2 })], true],
    ['An isolated shortcut for a deleted project shows its launch error without a toast', { missingProject: true },
      { projectId: project.id, launchMode: 'runLatest' }, 'shortcut',
      [isolatedPath({ launchError: 'Mini-app no longer exists.' })], true],
    ['An isolated shortcut without bytecode shows its launch error without a toast', { noBytecode: true },
      { projectId: project.id, launchMode: 'runLatest' }, 'shortcut',
      [isolatedPath({ projectId: project.id, launchError: 'Run is unavailable: no version has compiled code.' })], true]
  ];
  for (const [name, options, parameters, kind, paths, isolated] of cases) {
    await test(name, async () => {
      const f = await ready(options);
      const request = await f.launch({ parameters });
      assert.equal(request.kind, kind);
      assert.equal(request.projectId, project.id);
      assert.equal(request.revision, f.ability.launchRevision);
      if (options.missingProject && !isolated) {
        assert.deepEqual(f.stage.calls, [], 'a missing project must not change the existing stack');
        assert.deepEqual(f.stage.stack.paths, paths);
        assert.deepEqual(f.stage.windowCalls, [], 'a missing project must not change the window mode');
        assert.equal(f.stage.mainWindow.fullScreen, false);
        assert.deepEqual(f.stage.mainWindow.bars, ['status', 'navigation']);
      } else {
        assertCommit(f, f.stage, paths, isolated);
      }
      assert.deepEqual(f.reads, [
        ['init', '/fixture/files'], ['project', project.id],
        ...(!options.missingProject && kind !== 'project' ? [['version', project.id]] : [])
      ]);
      assert.deepEqual(f.stage.toasts, options.missingProject && !isolated ? [{ message: 'Mini-app no longer exists.' }] : []);
      assert.deepEqual(f.events.map(event => event[0]), options.missingProject && !isolated ?
        ['toast'] : ['layout', 'bars', 'paths']);
    });
  }

  for (const normalFullScreen of [false, true]) {
    await test('Home replaces the isolated stack and restores normal fullscreen=' + normalFullScreen + ' and bars', async () => {
      const f = await ready({ normalFullScreen });
      await f.launch({ parameters: { projectId: project.id, launchMode: 'runLatest' } });
      assert.equal(f.stage.mainWindow.fullScreen, true);
      assert.deepEqual(f.stage.mainWindow.bars, []);
      const wants = [{ action: 'action.system.home' }, { entities: ['entity.system.home'] }, {}];
      for (const want of wants) {
        f.stage.calls.length = 0;
        f.stage.windowCalls.length = 0;
        f.reads.length = 0;
        const request = await f.launch(want);
        assert.equal(request.kind, 'home');
        assert.equal(request.projectId, '');
        assertCommit(f, f.stage, [library()], false, normalFullScreen);
        assert.deepEqual(f.stage.toasts, []);
        assert.deepEqual(f.reads, []);
      }
    });
  }

  for (const phase of ['layout', 'bars']) {
    await test('Latest launch wins while async window ' + phase + ' is pending', async () => {
      const f = await ready();
      const gate = f.stage.holdNext(phase);
      f.ability.onNewWant({ parameters: { projectId: project.id, launchMode: 'runLatest' } }, {});
      const stale = f.ability.pendingRoute;
      await pause();
      assert.deepEqual(f.stage.windowCalls, [['layout', true], ...(phase === 'bars' ? [['bars', []]] : [])]);
      assert.equal(f.ability.routeDrainGeneration, f.ability.windowStageGeneration);
      assert.deepEqual(f.stage.calls, []);
      f.ability.onNewWant({ parameters: { projectId: 'project-2', veraRun: '1' } }, {});
      const latest = f.ability.pendingRoute;
      assert(latest.revision > stale.revision);
      assert.equal(f.ability.routeIsCurrent(f.ability.windowStageGeneration, stale.revision), false);
      assert.equal(f.ability.lastDestination.kind, 'home');
      assert.deepEqual(f.stage.calls, []);
      gate.resolve();
      await f.idle();
      const paths = [library(), projectPath('project-2'), runnerPath('project-2')];
      assert.deepEqual(f.stage.calls, [{ paths, animated: false }]);
      assert.deepEqual(f.stage.stack.paths, paths);
      assert.deepEqual(f.stage.windowCalls, [
        ['layout', true], ...(phase === 'bars' ? [['bars', []]] : []),
        ['layout', false], ['bars', ['status', 'navigation']]
      ]);
      assert.equal(f.stage.mainWindow.fullScreen, false);
      assert.deepEqual(f.stage.mainWindow.bars, ['status', 'navigation']);
      assert.equal(f.ability.pendingRoute, null);
      assert.equal(f.ability.lastDestination, latest);
      assert.deepEqual(f.stage.toasts, []);
    });
  }

  for (const first of ['content', 'stack']) {
    await test('Launch waits for both content and NavPathStack readiness (' + first + ' first)', async () => {
      const f = fixture();
      f.ability.onNewWant({ parameters: { projectId: project.id, veraRun: '1' } }, {});
      const request = f.ability.pendingRoute;
      assert.equal(f.ability.routeDrainGeneration, -1);
      const stage = f.createStage();
      const generation = f.ability.windowStageGeneration;
      assert.equal(f.ability.routeIsCurrent(generation, request.revision), false);
      if (first === 'content') { stage.loaded({}); }
      else { stage.session.attach(stage.stack); }
      await f.idle();
      assert.deepEqual(stage.calls, []);
      assert.deepEqual(stage.windowCalls, []);
      assert.equal(f.ability.pendingRoute, request);
      if (first === 'content') { stage.session.attach(stage.stack); }
      else { stage.loaded({}); }
      await f.idle();
      assertCommit(f, stage, [library(), projectPath(), runnerPath()], false);
      assert.equal(f.ability.lastDestination, request);
      assert.equal(f.ability.routeIsCurrent(generation, request.revision), true);
      stage.session.detach(stage.stack);
      assert.equal(f.ability.routeIsCurrent(generation, request.revision), false);
    });
  }

  await test('Stage invalidation rejects stale readiness and an old async drain cannot clear the replacement drain', async () => {
    const f = await ready();
    const old = f.stage;
    const oldGeneration = f.ability.windowStageGeneration;
    const oldReady = old.session.onReady;
    const oldGate = old.holdNext('layout');
    f.ability.onNewWant({ parameters: { projectId: project.id, launchMode: 'runLatest' } }, {});
    const request = f.ability.pendingRoute;
    f.ability.onWindowStageDestroy();
    assert.equal(f.ability.windowStageGeneration, oldGeneration + 1);
    assert.equal(f.ability.contentReady, false);
    assert.equal(f.ability.activeWindowStage, null);
    assert.equal(f.ability.navigationSession, null);
    assert.equal(old.session.pathStack, null);
    assert.equal(f.ability.routeDrainGeneration, -1);
    assert.equal(f.ability.pendingRoute, request);
    assert.equal(f.ability.routeIsCurrent(oldGeneration, request.revision), false);
    old.loaded({});
    oldReady();
    old.session.attach(old.stack);
    assert.equal(old.session.pathStack, null);
    assert.equal(f.ability.contentReady, false);
    const replacement = f.createStage();
    const newGate = replacement.holdNext('layout');
    old.loaded({});
    oldReady();
    assert.equal(f.ability.contentReady, false);
    replacement.loaded({});
    replacement.session.attach(replacement.stack);
    await Promise.resolve();
    const generation = f.ability.windowStageGeneration;
    assert.equal(f.ability.routeDrainGeneration, generation);
    oldGate.resolve();
    await pause();
    assert.equal(f.ability.routeDrainGeneration, generation);
    assert.equal(f.ability.pendingRoute, request);
    assert.deepEqual(old.calls, []);
    assert.deepEqual(old.windowCalls, [['layout', true]]);
    assert.deepEqual(replacement.calls, []);
    newGate.resolve();
    await f.idle();
    assertCommit(f, replacement,
      [isolatedPath({ projectId: project.id, versionId: runnable.id, vbc2: runnable.vbc2 })], true);
    assert.equal(f.ability.lastDestination, request);
    assert.deepEqual(old.calls, []);
  });

  await test('A recreated stage requeues the last committed destination with a fresh revision', async () => {
    const f = await ready();
    const committed = await f.launch({ parameters: { projectId: project.id, veraRun: '1' } });
    const old = f.stage;
    f.ability.onWindowStageDestroy();
    const replay = f.ability.pendingRoute;
    assert.notEqual(replay, committed);
    assert.equal(replay.kind, committed.kind);
    assert.equal(replay.projectId, committed.projectId);
    assert.equal(replay.revision, committed.revision + 1);
    const replacement = f.createStage(true);
    replacement.session.attach(replacement.stack);
    assert.deepEqual(replacement.calls, []);
    replacement.loaded({});
    await f.idle();
    assertCommit(f, replacement, [library(), projectPath(), runnerPath()], false, true);
    assert.equal(f.ability.lastDestination, replay);
    assert.equal(old.calls.length, 1);
    assert.equal(old.session.pathStack, null);
  });

  await test('Unrelated Wants preserve both a pending launch and the committed route', async () => {
    const f = await ready();
    const gate = f.stage.holdNext('layout');
    f.ability.onNewWant({ parameters: { projectId: project.id, veraRun: '1' } }, {});
    const request = f.ability.pendingRoute;
    const revision = f.ability.launchRevision;
    f.ability.onNewWant({ parameters: { unrelated: 'value' } }, {});
    assert.equal(f.ability.pendingRoute, request);
    assert.equal(f.ability.launchRevision, revision);
    gate.resolve();
    await f.idle();
    assertCommit(f, f.stage, [library(), projectPath(), runnerPath()], false);
    const paths = f.stage.stack.paths;
    for (const want of [{ action: 'custom.action' }, { entities: ['custom.entity'] }, { parameters: { unrelated: 'value' } }]) {
      f.ability.onNewWant(want, {});
      await f.idle();
      assert.equal(f.ability.pendingRoute, null);
      assert.equal(f.ability.launchRevision, revision);
      assert.equal(f.ability.lastDestination, request);
      assert.equal(f.stage.stack.paths, paths);
      assert.equal(f.stage.calls.length, 1);
      assert.equal(f.stage.windowCalls.length, 2);
    }
  });

  await test('Ability destruction clears pending and committed routes and invalidates its session', async () => {
    const f = await ready();
    const gate = f.stage.holdNext('layout');
    f.ability.onNewWant({ parameters: { projectId: project.id, launchMode: 'runLatest' } }, {});
    const revision = f.ability.launchRevision;
    f.ability.onDestroy();
    assert.equal(f.ability.pendingRoute, null);
    assert.equal(f.ability.lastDestination, null);
    assert.equal(f.ability.launchRevision, revision + 1);
    assert.equal(f.ability.contentReady, false);
    assert.equal(f.ability.activeWindowStage, null);
    assert.equal(f.ability.navigationSession, null);
    f.stage.loaded({});
    f.stage.session.attach(f.stage.stack);
    gate.resolve();
    await f.idle();
    assert.equal(f.stage.session.pathStack, null);
    assert.deepEqual(f.stage.calls, []);
    assert.deepEqual(f.stage.windowCalls, [['layout', true]]);
    assert.equal(f.ability.pendingRoute, null);
    assert.equal(f.ability.lastDestination, null);
  });
  console.log('PASS ' + passed + ' widget launch checks');
})().catch(error => { console.error(error); process.exitCode = 1; });
