const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createChromeMock(state) {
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
      download(_opts, cb) {
        cb(1);
      },
    },
    webNavigation: {
      onHistoryStateUpdated: { addListener() {} },
    },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      async get(tabId) {
        return { id: tabId, url: state.activeTabUrl };
      },
      async sendMessage(_tabId, msg) {
        if (msg?.type === 'CAPTURE_IMAGE_BYTES') {
          return { ok: true, assets: [] };
        }
        if (msg?.type === 'PING') {
          return { ok: true };
        }
        const next = state.extractResponses.shift();
        return next || null;
      },
      async query() {
        return [];
      },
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
    mergeRules: (rules) => rules,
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
    setTimeout,
    clearTimeout,
    Date,
    console,
  };

  const scriptPath = path.join(__dirname, '..', 'background', 'service-worker.js');
  const source = fs.readFileSync(scriptPath, 'utf8');
  vm.runInNewContext(
    `${source}\nmodule.exports = { checkAutoArchive, __setAutoCaptureMonitorConfig, __getAutoCaptureMonitors, __clearAutoCaptureMonitorForTab };`,
    context,
    { filename: 'service-worker.js' }
  );

  return context.module.exports;
}

test('checkAutoArchive requests image waiting on initial extract', async () => {
  const state = {
    activeTabUrl: 'https://reader.example/ch/1',
    storage: {
      autoMode: true,
      autoDownloadEnabled: false,
      rules: [],
      lazyScrollEnabled: false,
      archiveQueue: [],
    },
    rule: {
      id: 'comic-rule',
      enabled: true,
      type: 'comic',
      trackVisits: false,
      versionOnChange: false,
      autoIncludePatterns: [],
      autoExcludePatterns: [],
    },
    extractResponses: [{ ok: true, payload: { type: 'comic', images: [{ src: 'https://img/1.jpg' }], textHtml: '', url: 'https://reader.example/ch/1', slug: 'ch-1', ruleId: 'comic-rule', title: 'Chapter 1' } }],
  };

  const sw = loadServiceWorker(state);
  await sw.checkAutoArchive('https://reader.example/ch/1', 12);

  assert.equal(state.storage.archiveQueue.length, 1);
  assert.equal(sw.__getAutoCaptureMonitors().size, 0);
});

test('monitor dedupes and archives only once after stable image counts', async () => {
  const state = {
    activeTabUrl: 'https://reader.example/ch/2',
    storage: {
      autoMode: true,
      autoDownloadEnabled: false,
      rules: [],
      lazyScrollEnabled: false,
      archiveQueue: [],
    },
    rule: {
      id: 'comic-rule',
      enabled: true,
      type: 'comic',
      trackVisits: false,
      versionOnChange: false,
      autoIncludePatterns: [],
      autoExcludePatterns: [],
    },
    extractResponses: [
      { ok: true, payload: { type: 'comic', images: [], textHtml: '', url: 'https://reader.example/ch/2', slug: 'ch-2', ruleId: 'comic-rule', title: 'Chapter 2' } },
      { ok: true, payload: { type: 'comic', images: [{ src: 'https://img/1.jpg' }], textHtml: '', url: 'https://reader.example/ch/2', slug: 'ch-2', ruleId: 'comic-rule', title: 'Chapter 2' } },
      { ok: true, payload: { type: 'comic', images: [{ src: 'https://img/1.jpg' }], textHtml: '', url: 'https://reader.example/ch/2', slug: 'ch-2', ruleId: 'comic-rule', title: 'Chapter 2' } },
      { ok: true, payload: { type: 'comic', images: [{ src: 'https://img/1.jpg' }], textHtml: '', url: 'https://reader.example/ch/2', slug: 'ch-2', ruleId: 'comic-rule', title: 'Chapter 2' } },
    ],
  };

  const sw = loadServiceWorker(state);
  sw.__setAutoCaptureMonitorConfig({
    pollIntervalMs: 20,
    maxMonitorMs: 300,
    maxAttempts: 10,
    requiredStableHits: 2,
    imageReadyMaxWaitMs: 40,
    imageReadySettleMs: 10,
  });

  await sw.checkAutoArchive('https://reader.example/ch/2', 13);
  await sw.checkAutoArchive('https://reader.example/ch/2', 13);

  await new Promise((resolve) => setTimeout(resolve, 160));

  assert.equal(state.storage.archiveQueue.length, 1);
  assert.equal(sw.__getAutoCaptureMonitors().size, 0);
});
