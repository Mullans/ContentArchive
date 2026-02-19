const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createPortMock() {
  const messageListeners = [];
  const disconnectListeners = [];
  let disconnected = false;

  return {
    onMessage: {
      addListener(fn) {
        messageListeners.push(fn);
      },
    },
    onDisconnect: {
      addListener(fn) {
        disconnectListeners.push(fn);
      },
    },
    postMessage() {},
    disconnect() {
      if (disconnected) return;
      disconnected = true;
      for (const fn of disconnectListeners) fn();
    },
    emitMessage(msg) {
      for (const fn of messageListeners) fn(msg);
    },
  };
}

function loadOptions(state) {
  const scriptPath = path.join(__dirname, '..', 'options', 'options.js');
  const source = fs.readFileSync(scriptPath, 'utf8');

  const elements = {
    'btn-download-all': {
      disabled: false,
      textContent: 'Download All (One Zip)',
      style: {},
      addEventListener() {},
    },
    'download-progress': {
      max: 1,
      value: 0,
      style: { display: 'none' },
    },
  };

  const port = createPortMock();

  const context = {
    module: { exports: {} },
    exports: {},
    document: {
      addEventListener() {},
      getElementById(id) {
        if (elements[id]) return elements[id];
        return {
          addEventListener() {},
          style: {},
          classList: { add() {}, remove() {} },
          value: '',
          checked: false,
          textContent: '',
          innerHTML: '',
        };
      },
      createElement() {
        return {
          appendChild() {},
          addEventListener() {},
          className: '',
          value: '',
          textContent: '',
          placeholder: '',
          style: {},
          disabled: false,
        };
      },
    },
    chrome: {
      storage: {
        local: {
          async get(key) {
            if (key === 'archiveQueue') {
              return { archiveQueue: state.queueReads.shift() || [] };
            }
            return {};
          },
          async set(values) {
            state.storageSets.push(values);
          },
          async remove() {},
        },
        onChanged: { addListener() {} },
      },
      tabs: { query: async () => [] },
      permissions: { request: async () => true },
      action: {
        async setBadgeText(payload) {
          state.badgeCalls.push(payload);
        },
      },
      runtime: {
        sendMessage: async () => ({}),
        connect() {
          return port;
        },
      },
    },
    mergeRules: (rules) => rules || [],
    createDefaultRule: () => ({ id: 'new-rule', label: 'New Rule' }),
    htmlToMarkdown: (s) => s,
    setTimeout,
    clearTimeout,
    confirm: () => true,
    alert(msg) {
      state.alerts.push(msg);
    },
    window: {},
    console,
  };

  vm.runInNewContext(
    `${source}\nmodule.exports = { downloadAll };`,
    context,
    { filename: 'options.js' }
  );

  return {
    downloadAll: context.module.exports.downloadAll,
    port,
    elements,
  };
}

test('downloadAll removes only processed ids from queue on DONE', async () => {
  const state = {
    queueReads: [
      [
        { id: 'a', payload: { url: 'https://reader.example/a', slug: 'a', title: 'A' }, domain: 'reader.example' },
        { id: 'b', payload: { url: 'https://reader.example/b', slug: 'b', title: 'B' }, domain: 'reader.example' },
        { id: 'c', payload: { url: 'https://reader.example/c', slug: 'c', title: 'C' }, domain: 'reader.example' },
      ],
      [
        { id: 'a', payload: {}, domain: 'reader.example' },
        { id: 'b', payload: {}, domain: 'reader.example' },
        { id: 'c', payload: {}, domain: 'reader.example' },
      ],
    ],
    storageSets: [],
    badgeCalls: [],
    alerts: [],
  };

  const { downloadAll, port, elements } = loadOptions(state);
  await downloadAll();

  port.emitMessage({ type: 'DONE', ok: true, processedIds: ['a', 'c'] });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(elements['btn-download-all'].disabled, false);
  assert.equal(elements['btn-download-all'].textContent, 'Download All (One Zip)');
  assert.equal(elements['download-progress'].style.display, 'none');
  assert.deepEqual(state.alerts, []);

  const setCall = state.storageSets.find((entry) => Array.isArray(entry.archiveQueue));
  assert.deepEqual(setCall.archiveQueue.map((item) => item.id), ['b']);
});
