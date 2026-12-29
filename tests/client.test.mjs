import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientSource = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');

let room = 0;

function makeDom() {
  class FakeElement {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.shadowRoot = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.cssText = '';
      this.style = {
        cssText: '',
        setProperty(name, value) {
          this[name] = value;
        },
      };
      this.className = '';
      this.type = '';
      this.tabIndex = -1;
      this._textContent = '';
    }

    get textContent() {
      return this._textContent;
    }

    set textContent(value) {
      this._textContent = String(value);
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index !== -1) this.children.splice(index, 1);
      child.parentNode = null;
      return child;
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    contains(node) {
      return node === this || this.children.some((child) => child.contains(node));
    }

    attachShadow() {
      this.shadowRoot = new FakeElement('shadow-root');
      return this.shadowRoot;
    }

    get firstElementChild() {
      return this.children[0] || null;
    }

    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }

    removeEventListener(type, listener) {
      const listeners = this.listeners.get(type);
      if (listeners) listeners.delete(listener);
    }

    dispatch(type, event = {}) {
      const payload = {
        type,
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        stopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopped = true;
        },
        ...event,
      };
      for (const listener of [...(this.listeners.get(type) || [])]) listener(payload);
      return payload;
    }
  }

  const documentObject = {
    head: new FakeElement('head'),
    body: new FakeElement('body'),
    documentElement: new FakeElement('html'),
    visibilityState: 'visible',
    hasFocus() {
      return true;
    },
    createElement(tag) {
      return new FakeElement(tag);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return { documentObject, FakeElement };
}

function makeAudio(log) {
  return class FakeAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 0;
      this.destination = {};
      log.push('context');
    }

    resume() {
      log.push('resume');
      return Promise.resolve();
    }

    createOscillator() {
      return {
        type: '',
        frequency: { value: 0 },
        connect() {},
        start() {
          log.push('start');
        },
        stop() {},
      };
    }

    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      };
    }

    close() {
      log.push('close');
      return Promise.resolve();
    }
  };
}

function loadPlugin(options = {}) {
  const storage = new Map();
  let definition = null;
  const audioLog = [];
  let dom = null;
  const react = {
    createElement() {
      return null;
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}];
    },
    useEffect() {},
  };
  const windowObject = {
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      },
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    __ModuleLoader__: {
      load(next) {
        definition = next;
      },
    },
  };
  if (options.dom) {
    dom = makeDom();
    windowObject.document = dom.documentObject;
  }
  if (options.audio) windowObject.AudioContext = makeAudio(audioLog);
  const sandbox = {
    window: windowObject,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Map,
    Set,
    Promise,
    JSON,
    Math,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Symbol,
  };
  if (dom) sandbox.document = dom.documentObject;
  vm.runInNewContext(clientSource, sandbox, { filename: 'lib/client.js' });
  if (!definition) throw new Error('client did not register with __ModuleLoader__');
  const module = definition.factory((name) => {
    if (name === 'react') return react;
    throw new Error('unexpected require: ' + name);
  });
  return {
    module,
    storage,
    windowObject,
    storageKey: module.__test.STORAGE_KEY,
    documentObject: dom ? dom.documentObject : null,
    audioLog,
  };
}

function fresh(options) {
  room += 1;
  const loaded = loadPlugin(options);
  loaded.module.__test.resetSettings();
  return loaded;
}

/** vm returns objects from another realm; compare their JSON form with host literals. */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('module exports the DSH client contract', () => {
  const { module } = fresh();
  assert.equal(module.name, 'dsh-notice');
  assert.deepEqual([...module.inject].sort(), ['locale', 'sessions', 'slots']);
  assert.equal('desktop' in module.__test.DEFAULTS, false);
  assert.equal(module.__test.DEFAULTS.sound, 'chime');
  assert.equal(typeof module.apply, 'function');
});

test('a first snapshot and a brand new session are silent', () => {
  const { module } = fresh();
  const { buildView, diffSnapshots } = module.__test;
  const view = buildView({ byId: { s1: { running: false, displayTitle: 'Old' } } }, null);
  assert.deepEqual(plain(diffSnapshots(null, view)), []);
  const prev = buildView({ byId: {} }, null);
  const next = buildView({ byId: { s1: { running: false, displayTitle: 'Old' } } }, null);
  assert.deepEqual(plain(diffSnapshots(prev, next)), []);
});

test('running to settled emits one turn with its session title', () => {
  const { module } = fresh();
  const { buildView, diffSnapshots } = module.__test;
  const prev = buildView({ byId: { s1: { running: true, displayTitle: 'Refactor parser' } } }, null);
  const next = buildView({ byId: { s1: { running: false, displayTitle: 'Refactor parser' } } }, null);
  assert.deepEqual(plain(diffSnapshots(prev, next)), [
    { kind: 'turn', sessionId: 's1', title: 'Refactor parser' },
  ]);
});

test('backed jobs emit only when a known job crosses a settled state', () => {
  const { module } = fresh();
  const { buildView, diffSnapshots } = module.__test;
  const list = { byId: {} };
  const job = (statusValue) => ({
    rows: {
      s1: [{ id: 'job-1', kind: 'bash', label: 'build', status: statusValue }],
    },
  });
  const first = buildView(list, job('running'));
  const completed = buildView(list, job('completed'));
  assert.deepEqual(plain(diffSnapshots(first, completed)), [
    {
      kind: 'job',
      sessionId: 's1',
      job: { id: 'job-1', kind: 'bash', label: 'build', status: 'completed' },
    },
  ]);
  const second = buildView(list, job('running'));
  const failed = buildView(list, job('failed'));
  assert.equal(diffSnapshots(second, failed)[0].job.status, 'failed');
  const settledAgain = buildView(list, job('completed'));
  assert.deepEqual(plain(diffSnapshots(completed, settledAgain)), []);
  assert.deepEqual(plain(diffSnapshots(buildView(list, { rows: {} }), first)), []);
});

test('quiet hours handle same-day and across-midnight ranges', () => {
  const { module } = fresh();
  const { inQuietHours } = module.__test;
  const quiet = {
    quietEnabled: true,
    quietFrom: '23:00',
    quietTo: '07:00',
  };
  assert.equal(inQuietHours(quiet, new Date(2026, 0, 2, 23, 30)), true);
  assert.equal(inQuietHours(quiet, new Date(2026, 0, 2, 6, 59)), true);
  assert.equal(inQuietHours(quiet, new Date(2026, 0, 2, 7, 0)), false);
  assert.equal(inQuietHours(quiet, new Date(2026, 0, 2, 12, 0)), false);
  assert.equal(inQuietHours({ ...quiet, quietEnabled: false }, new Date(2026, 0, 2, 23, 30)), false);
  assert.equal(inQuietHours({ ...quiet, quietFrom: '08:00', quietTo: '12:00' }, new Date(2026, 0, 2, 9, 0)), true);
  assert.equal(inQuietHours({ ...quiet, quietFrom: '08:00', quietTo: '08:00' }, new Date(2026, 0, 2, 8, 0)), false);
  assert.equal(inQuietHours({ ...quiet, quietFrom: '', quietTo: '' }, new Date(2026, 0, 2, 8, 0)), false);
});

test('settings are sanitized, persisted and reset', () => {
  const loaded = fresh();
  const { module, storage, storageKey } = loaded;
  const { sanitizeSettings, getSettings, writeSetting, resetSettings } = module.__test;
  const bad = sanitizeSettings({
    enabled: 'yes',
    turnMode: 'later',
    job: 1,
    volume: 99,
    toastSeconds: 1000,
    quietFrom: '25:99',
    sound: 'airhorn',
  });
  assert.equal(bad.enabled, true);
  assert.equal(bad.turnMode, 'unfocused');
  assert.equal(bad.job, true);
  assert.equal(bad.volume, 1);
  assert.equal(bad.toastSeconds, 15);
  assert.equal(bad.quietFrom, '23:00');
  assert.equal(bad.sound, 'chime');
  assert.equal('review' in bad, false);

  writeSetting('enabled', false);
  writeSetting('turnMode', 'always');
  writeSetting('volume', 0.25);
  assert.equal(getSettings().enabled, false);
  assert.equal(getSettings().turnMode, 'always');
  assert.equal(getSettings().volume, 0.25);
  const stored = JSON.parse(storage.get(storageKey));
  assert.equal(stored.enabled, false);
  assert.equal(stored.turnMode, 'always');

  resetSettings();
  assert.equal(getSettings().enabled, true);
  assert.equal(getSettings().turnMode, 'unfocused');
  assert.equal(getSettings().volume, 0.7);
});

test('snippet normalizes and truncates reminder text', () => {
  const { module } = fresh();
  const { snippet } = module.__test;
  assert.equal(snippet('  hello   world ', 50), 'hello world');
  assert.equal(snippet('a'.repeat(200), 20).length, 20);
  assert.equal(snippet('a'.repeat(200), 20).endsWith('…'), true);
});

test('event copy carries the session, job and failure details', () => {
  const { module } = fresh();
  const { describeEvent, zh } = module.__test;
  const t = (key) => zh[key] || key;
  const turn = describeEvent({ kind: 'turn', sessionId: 's1', title: 'Fix tests', completed: true }, t);
  assert.equal(turn.title, '任务已完成');
  assert.deepEqual([...turn.lines], ['Fix tests']);
  assert.equal(turn.preview, '');

  const generic = describeEvent({ kind: 'turn', sessionId: 's1', title: 'Fix tests' }, t);
  assert.equal(generic.title, '任务已结束');
  assert.deepEqual([...generic.lines], ['Fix tests']);

  const job = describeEvent({
    kind: 'job',
    sessionId: 's1',
    job: { id: 'job-1', kind: 'bash', label: 'npm test', status: 'completed' },
  }, t);
  assert.equal(job.title, '后台任务已完成');
  assert.deepEqual([...job.lines], ['bash · npm test']);

  const failed = describeEvent({ kind: 'failure', sessionId: 's1', title: 'Fix tests', message: 'boom' }, t);
  assert.equal(failed.title, '任务失败');
  assert.deepEqual([...failed.lines], ['Fix tests', 'boom']);
});

test('turn/end records keep only completed and error outcomes reportable', () => {
  const { module } = fresh();
  const { turnEndRecord, readTurnEnds, errorText, eventKey } = module.__test;
  assert.equal(turnEndRecord({ event: { type: 'turn/start' } }), null);
  assert.deepEqual(
    plain(turnEndRecord({ event: { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } } })),
    { kind: 'completed', turn: 3, message: '' },
  );
  assert.deepEqual(
    plain(turnEndRecord({
      event: {
        type: 'turn/end',
        seq: 42,
        data: { turn: 4, reason: { kind: 'error', error: { code: 'x', error: { message: '  provider   exploded ' } } } },
      },
    })),
    { kind: 'error', turn: 4, message: 'provider exploded', seq: 42 },
  );
  for (const kind of ['aborted', 'blocked', 'interrupted', 'forked', 'max-tokens']) {
    const record = plain(turnEndRecord({ event: { type: 'turn/end', data: { reason: { kind } } } }));
    assert.equal(record.kind, kind);
    assert.equal(record.message, '');
  }
  assert.equal(errorText({ message: ' ', error: { message: 'inner' } }), 'inner');
  assert.equal(errorText({ cause: 'caused' }), 'caused');
  assert.equal(errorText({ code: 'E_ONLY' }), 'E_ONLY');
  assert.equal(errorText('  plain  '), 'plain');
  assert.equal(errorText(null), '');

  const old = [{ event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } }];
  assert.deepEqual(plain(readTurnEnds({ change: { kind: 'replace', entries: old } })), []);
  assert.deepEqual(plain(readTurnEnds({ change: { kind: 'prepend', entries: old } })), []);
  assert.deepEqual(plain(readTurnEnds(null)), []);
  const live = readTurnEnds({
    change: {
      kind: 'append',
      entries: [
        { event: { type: 'turn/start' } },
        { event: { type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } } },
      ],
    },
  });
  assert.equal(live.length, 1);
  assert.equal(live[0].turn, 5);
  assert.equal(eventKey({ kind: 'turn', sessionId: 's1', turn: 5 }), 'turn:s1:5');
  assert.equal(eventKey({ kind: 'turn', sessionId: 's1' }), 'turn:s1');
});

test('apply wires locale, the settings page and the session watcher', () => {
  const { module, windowObject } = fresh();
  let listSnapshot = {
    ids: ['s1'],
    byId: { s1: { running: true, displayTitle: 'Demo task' } },
  };
  const listeners = new Set();
  const disposers = [];
  let localeRegistered = false;
  let slotDefinition = null;
  const ctx = {
    sessions: {
      list: {
        getSnapshot() {
          return listSnapshot;
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      binding() {
        return undefined;
      },
    },
    locale: {
      register() {
        localeRegistered = true;
        return () => {};
      },
      bind() {
        return (key) => module.__test.zh[key] || key;
      },
    },
    slots: {
      inject(name, callback) {
        assert.equal(name, 'settings.section');
        return callback();
      },
      register(definition) {
        slotDefinition = definition;
        return () => {};
      },
    },
    effect(callback) {
      const dispose = callback();
      if (typeof dispose === 'function') disposers.push(dispose);
      return () => {};
    },
    get() {
      return undefined;
    },
  };
  Object.defineProperty(ctx, 'jobs', {
    get() {
      throw new Error('ctx.jobs must not be read without inject');
    },
  });

  module.apply(ctx);
  assert.equal(localeRegistered, true);
  assert.equal(slotDefinition.name, 'settings.section');
  assert.equal(slotDefinition.id, 'dsh-notice');
  assert.equal(slotDefinition.order, 46);
  const injected = slotDefinition.inject();
  assert.equal(injected.caps.jobs, false);
  assert.equal(injected.caps.workspace, false);
  assert.equal(typeof injected.t, 'function');
  assert.equal(listeners.size, 1);

  listSnapshot = {
    ids: ['s1'],
    byId: { s1: { running: false, displayTitle: 'Demo task' } },
  };
  for (const listener of listeners) listener();

  for (const dispose of disposers) dispose();
  assert.equal(listeners.size, 0);
  assert.equal(windowObject.localStorage.getItem(module.__test.STORAGE_KEY), null);
});

function applyHarness(loaded, options = {}) {
  const { module } = loaded;
  const opened = [];
  const listListeners = new Set();
  const sourceListeners = new Set();
  const source = {
    getSnapshot() {
      return sourceSnapshot;
    },
    subscribe(listener) {
      sourceListeners.add(listener);
      return () => sourceListeners.delete(listener);
    },
  };
  let sourceSnapshot = { change: { kind: 'replace', entries: [] }, entries: [] };
  let listSnapshot = options.list || {
    ids: ['s1'],
    byId: { s1: { running: true, displayTitle: '修复登录' } },
  };
  const binding = options.retained
    ? {
      eventSource: source,
      session: {
        getSnapshot() {
          return { lastAgentError: null };
        },
        subscribe() {
          return () => {};
        },
      },
    }
    : undefined;
  const disposers = [];
  const slotDefinitions = [];
  const ctx = {
    sessions: {
      list: {
        getSnapshot() {
          return listSnapshot;
        },
        subscribe(listener) {
          listListeners.add(listener);
          return () => listListeners.delete(listener);
        },
      },
      binding(id) {
        return id === 's1' ? binding : undefined;
      },
    },
    locale: {
      register() {
        return () => {};
      },
      bind() {
        return (key) => module.__test.zh[key] || key;
      },
    },
    slots: {
      inject(_name, callback) {
        return callback();
      },
      register(definition) {
        slotDefinitions.push(definition);
        return () => {};
      },
    },
    effect(callback) {
      const dispose = callback();
      if (typeof dispose === 'function') disposers.push(dispose);
      return () => {};
    },
    get(name) {
      if (name === 'jobs') return options.jobs || undefined;
      if (name === 'uiWorkspace' && options.workspace !== false) {
        return {
          openSession(id) {
            opened.push(id);
          },
        };
      }
      return undefined;
    },
  };

  module.apply(ctx);
  return {
    ctx,
    opened,
    sourceListeners,
    listListeners,
    slotDefinitions,
    setList(next) {
      listSnapshot = next;
      for (const listener of [...listListeners]) listener();
    },
    appendTurnEnd(data) {
      const entry = { event: { type: 'turn/end', data } };
      sourceSnapshot = { change: { kind: 'append', entries: [entry] }, entries: [entry] };
      for (const listener of [...sourceListeners]) listener();
    },
    dispose() {
      for (const dispose of disposers) dispose();
    },
  };
}

test('retained turn/end events drive compact in-window reminders and keep sound', async () => {
  const loaded = fresh({ dom: true, audio: true });
  const { module, documentObject, audioLog } = loaded;
  const { writeSetting } = module.__test;
  writeSetting('turnMode', 'always');
  const harness = applyHarness(loaded, { retained: true });

  assert.equal(sourceListenersSize(harness), 1);
  assert.equal(documentObject.body.children.length, 0);

  harness.appendTurnEnd({ turn: 1, reason: { kind: 'aborted', reason: 'user' } });
  assert.equal(documentObject.body.children.length, 0);
  assert.equal(audioLog.length, 0);

  harness.appendTurnEnd({ turn: 2, reason: { kind: 'error', error: { message: 'provider exploded' } } });
  await new Promise((resolve) => setImmediate(resolve));
  const host = documentObject.body.children[0];
  const stack = host.shadowRoot.children[1];
  assert.equal(host.shadowRoot.children[0].tagName, 'STYLE');
  assert.equal(stack.getAttribute('aria-label'), '任务提醒');
  assert.equal(stack.children.length, 1);
  const card = stack.children[0];
  assert.equal(card.getAttribute('role'), 'button');
  assert.equal(card.tabIndex, 0);
  assert.equal(card.children.length, 3);
  const head = card.children[0];
  assert.equal(head.children[0].textContent, '任务失败');
  assert.equal(head.children[1].getAttribute('aria-label'), '关闭提醒');
  assert.equal(card.children[1].textContent, '修复登录');
  assert.equal(card.children[2].textContent, 'provider exploded');
  assert.equal(card.children.some((child) => child.className === 'preview'), false);
  assert.equal(audioLog.filter((entry) => entry === 'start').length, 2);
  assert.equal(audioLog.includes('resume'), true);

  card.dispatch('click');
  assert.deepEqual(harness.opened, ['s1']);
  assert.equal(stack.children.length, 0);

  harness.setList({ ids: ['s1'], byId: { s1: { running: false, displayTitle: '修复登录' } } });
  assert.equal(stack.children.length, 0, 'the list fallback must not add a second reminder for a retained session');

  harness.setList({ ids: ['s1'], byId: { s1: { running: true, displayTitle: '修复登录' } } });
  harness.appendTurnEnd({ turn: 3, reason: { kind: 'completed' } });
  assert.equal(stack.children.length, 1);
  assert.equal(stack.children[0].children[0].children[0].textContent, '任务已完成');
  assert.equal(stack.children[0].children.length, 2);

  harness.dispose();
  assert.equal(sourceListenersSize(harness), 0);
  assert.equal(documentObject.body.contains(host), false);
  assert.equal(audioLog.includes('close'), true);
});

test('non-retained sessions keep a generic end reminder without job service', () => {
  const loaded = fresh({ dom: true });
  const { module, documentObject } = loaded;
  const { writeSetting } = module.__test;
  writeSetting('turnMode', 'always');
  const harness = applyHarness(loaded, { retained: false });
  const injected = harness.slotDefinitions[0].inject();
  assert.equal(injected.caps.jobs, false);
  assert.equal(injected.caps.workspace, true);

  harness.setList({ ids: ['s1'], byId: { s1: { running: false, displayTitle: '修复登录' } } });
  const stack = documentObject.body.children[0].shadowRoot.children[1];
  assert.equal(stack.children.length, 1);
  const card = stack.children[0];
  assert.equal(card.children[0].children[0].textContent, '任务已结束');
  assert.equal(card.children[1].textContent, '修复登录');

  card.children[0].children[1].dispatch('click');
  assert.equal(stack.children.length, 0);
  harness.dispose();
  assert.equal(documentObject.body.children.length, 0);
});

function sourceListenersSize(harness) {
  return harness.sourceListeners.size;
}

test('optional jobs service is watched while needed and released after settlement', () => {
  const loaded = fresh({ dom: true });
  const { module, documentObject } = loaded;
  module.__test.writeSetting('turnMode', 'always');
  const jobListeners = new Set();
  const rows = {};
  const calls = [];
  const releases = [];
  const jobs = {
    watchRows(id) {
      calls.push(id);
      if (!rows[id]) rows[id] = [{ id: 'j1', kind: 'bash', label: 'build', status: 'running' }];
      for (const listener of [...jobListeners]) listener();
      return () => {
        releases.push(id);
      };
    },
    state: {
      getSnapshot() {
        return { rows: { ...rows } };
      },
      subscribe(listener) {
        jobListeners.add(listener);
        return () => jobListeners.delete(listener);
      },
    },
  };
  const harness = applyHarness(loaded, { retained: false, jobs });
  assert.equal(harness.slotDefinitions[0].inject().caps.jobs, true);
  assert.deepEqual(calls, ['s1']);
  assert.equal(jobListeners.size, 1);
  assert.equal(documentObject.body.children.length, 0);

  harness.setList({ ids: ['s1'], byId: { s1: { running: false, displayTitle: '构建' } } });
  assert.deepEqual(releases, []);
  assert.equal(calls.length, 1);
  const stack = documentObject.body.children[0].shadowRoot.children[1];
  assert.equal(stack.children.length, 1);
  assert.equal(stack.children[0].children[0].children[0].textContent, '任务已结束');

  rows.s1 = [{ id: 'j1', kind: 'bash', label: 'build', status: 'completed' }];
  for (const listener of [...jobListeners]) listener();
  assert.deepEqual(releases, ['s1']);
  assert.equal(calls.length, 1);
  const titles = stack.children.map((card) => card.children[0].children[0].textContent);
  assert.equal(titles.filter((title) => title === '后台任务已完成').length, 1);

  rows.s1 = [];
  harness.setList({ ids: ['s1'], byId: { s1: { running: true, displayTitle: '构建' } } });
  assert.deepEqual(calls, ['s1', 's1']);
  harness.dispose();
  assert.deepEqual(releases, ['s1', 's1']);
  assert.equal(jobListeners.size, 0);
  assert.equal(documentObject.body.children.length, 0);
});

test('every static locale key used by the client exists in both dictionaries', () => {
  const { module } = fresh();
  const { zh, en } = module.__test;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  const used = new Set();
  for (const match of clientSource.matchAll(/\b(?:t|activeT|translate)\('([^']+)'\)/g)) {
    used.add(match[1]);
  }
  assert.ok(used.size > 20);
  for (const key of used) {
    assert.equal(Object.prototype.hasOwnProperty.call(zh, key), true, `zh is missing ${key}`);
    assert.equal(Object.prototype.hasOwnProperty.call(en, key), true, `en is missing ${key}`);
  }
});
