const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeElementStub() {
  return {
    addEventListener() {},
    style: {},
    classList: { add() {}, remove() {} },
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
  };
}

function loadPopupHelpers() {
  const scriptPath = path.join(__dirname, '..', 'popup', 'popup.js');
  const source = fs.readFileSync(scriptPath, 'utf8');

  const context = {
    module: { exports: {} },
    exports: {},
    document: {
      addEventListener() {},
      getElementById() {
        return makeElementStub();
      },
      createElement() {
        return makeElementStub();
      },
    },
    chrome: {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener() {} },
      },
      tabs: { query: async () => [], sendMessage: async () => ({}), get: async () => ({}) },
      runtime: { sendMessage: async () => ({}), openOptionsPage: async () => {} },
      permissions: { request: async () => true },
      scripting: { executeScript: async () => {} },
    },
    mergeRules: (rules) => rules || [],
    createDefaultRule: () => ({ id: 'example-comic' }),
    htmlToMarkdown: (s) => s,
    window: { close() {} },
    URL,
    setTimeout,
    clearTimeout,
    console,
    Date,
  };

  vm.runInNewContext(
    `${source}\nmodule.exports = { ensureUniqueRuleId, buildRuleFocusRequest };`,
    context,
    { filename: 'popup.js' }
  );

  return context.module.exports;
}

test('ensureUniqueRuleId returns base id when unused', () => {
  const { ensureUniqueRuleId } = loadPopupHelpers();
  const rules = [{ id: 'existing-rule' }];

  assert.equal(ensureUniqueRuleId(rules, 'new-rule'), 'new-rule');
});

test('ensureUniqueRuleId appends numeric suffix when base id exists', () => {
  const { ensureUniqueRuleId } = loadPopupHelpers();
  const rules = [{ id: 'site-comic' }, { id: 'site-comic-2' }];

  assert.equal(ensureUniqueRuleId(rules, 'site-comic'), 'site-comic-3');
});

test('buildRuleFocusRequest creates one-shot focus payload', () => {
  const { buildRuleFocusRequest } = loadPopupHelpers();
  const request = buildRuleFocusRequest('site-comic');

  assert.equal(request.ruleId, 'site-comic');
  assert.equal(typeof request.requestedAt, 'number');
  assert.equal(Number.isFinite(request.requestedAt), true);
});
