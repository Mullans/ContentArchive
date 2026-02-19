const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createChromeMock(state) {
  const onChangedListeners = new Set();
  let nextId = 100;

  return {
    runtime: {
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      onMessage: { addListener() {} },
      onConnect: { addListener() {} },
      lastError: null,
    },
    action: {
      async setBadgeText() {},
      async setBadgeBackgroundColor() {},
    },
    downloads: {
      onChanged: {
        addListener(fn) { onChangedListeners.add(fn); },
        removeListener(fn) { onChangedListeners.delete(fn); },
      },
      download(_opts, cb) {
        state.downloadCalls.push(_opts);
        const id = nextId++;
        cb(id);

        const terminal = state.downloadTerminalStates.shift() || { state: 'complete' };
        setTimeout(() => {
          const delta = { id, state: { current: terminal.state } };
          if (terminal.state === 'interrupted') {
            delta.error = { current: terminal.error || 'USER_CANCELED' };
          }
          for (const fn of onChangedListeners) fn(delta);
        }, 5);
      },
    },
    webNavigation: {
      onHistoryStateUpdated: { addListener() {} },
    },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      async get() { return null; },
      async sendMessage() { return null; },
      async query() { return []; },
    },
    storage: {
      local: {
        async get(key) {
          if (Array.isArray(key)) {
            const result = {};
            for (const k of key) result[k] = state.storage[k];
            return result;
          }
          if (typeof key === 'string') return { [key]: state.storage[key] };
          return state.storage;
        },
        async set(values) {
          Object.assign(state.storage, values);
        },
      },
      session: {
        async get() { return {}; },
        async set() {},
      },
    },
  };
}

function loadServiceWorker(state) {
  const context = {
    module: { exports: {} },
    exports: {},
    importScripts() {},
    chrome: createChromeMock(state),
    mergeRules: (rules) => Array.isArray(rules) ? rules : [],
    matchRule: () => state.rule,
    globToRegExp: (pattern) => new RegExp(pattern.replace(/\*/g, '.*')),
    crypto: {
      randomUUID: () => 'uuid-1',
      subtle: {
        async digest() {
          return new Uint8Array([1, 2, 3]).buffer;
        },
      },
    },
    URL,
    TextEncoder,
    atob,
    btoa,
    fetch: async () => ({ ok: false }),
    fflate: {
      zipSync() {
        return new Uint8Array([80, 75]);
      },
    },
    setTimeout,
    clearTimeout,
    Date,
    console,
  };

  const scriptPath = path.join(__dirname, '..', 'background', 'service-worker.js');
  const source = fs.readFileSync(scriptPath, 'utf8');
  vm.runInNewContext(
    `${source}\nmodule.exports = { archivePayload, archiveQueueAsMonolithZip, putQueueImageAsset, getQueueImageAsset };`,
    context,
    { filename: 'service-worker.js' }
  );

  return context.module.exports;
}

function createState() {
  return {
    storage: {
      rules: [],
      archiveHistory: [],
      visitedUrls: [],
      skipFirstImages: 0,
      skipLastImages: 0,
    },
    rule: {
      id: 'comic-rule',
      domain: 'reader.example',
      enabled: true,
      type: 'comic',
      trackVisits: false,
      versionOnChange: false,
      autoIncludePatterns: [],
      autoExcludePatterns: [],
    },
    downloadTerminalStates: [],
    downloadCalls: [],
  };
}

test('archivePayload succeeds only after download reaches complete', async () => {
  const state = createState();
  state.downloadTerminalStates.push({ state: 'complete' });

  const sw = loadServiceWorker(state);
  const result = await sw.archivePayload({
    url: 'https://reader.example/ch/1',
    title: 'Chapter 1',
    type: 'text',
    ruleId: 'comic-rule',
    images: [],
    markdownBody: 'hello',
    slug: 'chapter-1',
    useZip: false,
  }, {});

  assert.equal(result.ok, true);
});

test('archivePayload fails when download is interrupted/cancelled', async () => {
  const state = createState();
  state.downloadTerminalStates.push({ state: 'interrupted', error: 'USER_CANCELED' });

  const sw = loadServiceWorker(state);

  await assert.rejects(
    () => sw.archivePayload({
      url: 'https://reader.example/ch/2',
      title: 'Chapter 2',
      type: 'text',
      ruleId: 'comic-rule',
      images: [],
      markdownBody: 'hello',
      slug: 'chapter-2',
      useZip: false,
    }, {}),
    /cancelled/i
  );
});

test('archivePayload uses cached queue image bytes when available', async () => {
  const state = createState();
  state.downloadTerminalStates.push({ state: 'complete' }, { state: 'complete' });

  const sw = loadServiceWorker(state);
  await sw.putQueueImageAsset('q-1', 0, new Uint8Array([1, 2, 3]), 'image/png', 'canvas');

  const result = await sw.archivePayload({
    url: 'https://reader.example/ch/6',
    title: 'Chapter 6',
    type: 'comic',
    ruleId: 'comic-rule',
    images: [{ src: 'https://cdn.example/image-6.jpg' }],
    markdownBody: 'hello',
    slug: 'chapter-6',
    useZip: false,
  }, { queueItemId: 'q-1' });

  assert.equal(result.ok, true);
  const firstUrl = String(state.downloadCalls[0]?.url || '');
  assert.equal(firstUrl.startsWith('data:'), true);
  assert.equal(firstUrl.includes('https://cdn.example/image-6.jpg'), false);

  const remaining = await sw.getQueueImageAsset('q-1', 0);
  assert.equal(remaining, null);
});

test('archiveQueueAsMonolithZip returns processedIds for successfully archived items', async () => {
  const state = createState();
  state.downloadTerminalStates.push({ state: 'complete' });

  const sw = loadServiceWorker(state);
  const result = await sw.archiveQueueAsMonolithZip([
    {
      id: 'ok-1',
      domain: 'reader.example',
      payload: {
        url: 'https://reader.example/ch/3',
        slug: 'chapter-3',
        title: 'Chapter 3',
        type: 'text',
        markdownBody: 'hello',
        images: [],
      },
    },
    {
      id: 'skip-1',
      domain: 'reader.example',
      payload: {
        url: 'https://reader.example/ch/4',
        slug: 'chapter-4',
        title: 'Chapter 4',
        type: 'comic',
        images: [],
      },
    },
    {
      id: 'invalid-1',
      domain: 'reader.example',
      payload: {
        url: 'https://reader.example/ch/5',
        title: 'Chapter 5',
      },
    },
  ]);

  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.processedIds || []), ['ok-1']);
});
