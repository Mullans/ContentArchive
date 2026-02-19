const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadOptionsHelpers() {
  const scriptPath = path.join(__dirname, '..', 'options', 'options.js');
  const source = fs.readFileSync(scriptPath, 'utf8');

  const context = {
    module: { exports: {} },
    exports: {},
    document: {
      addEventListener() {},
      getElementById() {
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
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener() {} },
      },
      tabs: { query: async () => [] },
      permissions: { request: async () => true },
      action: { setBadgeText: async () => {} },
      runtime: { sendMessage: async () => ({}) },
    },
    mergeRules: (rules) => rules || [],
    createDefaultRule: () => ({ id: 'new-rule', label: 'New Rule' }),
    htmlToMarkdown: (s) => s,
    setTimeout,
    clearTimeout,
    confirm: () => true,
    alert() {},
    window: {},
    console,
  };

  vm.runInNewContext(
    `${source}\nmodule.exports = { createExpandedRuleIds, getRuleUiKey, toggleRuleExpanded, buildRuleViewModels };`,
    context,
    { filename: 'options.js' }
  );

  return context.module.exports;
}

test('all rules are collapsed by default in a fresh session', () => {
  const { createExpandedRuleIds, buildRuleViewModels } = loadOptionsHelpers();
  const rules = [{ id: 'a' }, { id: 'b' }];

  const expanded = createExpandedRuleIds();
  const viewModels = buildRuleViewModels(rules, expanded);

  assert.deepEqual(viewModels.map(v => v.advancedVisible), [false, false]);
});

test('toggleRuleExpanded expands and collapses a specific rule', () => {
  const { createExpandedRuleIds, toggleRuleExpanded, getRuleUiKey } = loadOptionsHelpers();
  const rule = { id: 'abc' };
  const expanded = createExpandedRuleIds();

  toggleRuleExpanded(expanded, rule, 0);
  assert.equal(expanded.has(getRuleUiKey(rule, 0)), true);

  toggleRuleExpanded(expanded, rule, 0);
  assert.equal(expanded.has(getRuleUiKey(rule, 0)), false);
});

test('expanded state stays with rule id after reorder', () => {
  const { createExpandedRuleIds, toggleRuleExpanded, buildRuleViewModels } = loadOptionsHelpers();
  const rules = [{ id: 'first' }, { id: 'second' }, { id: 'third' }];
  const expanded = createExpandedRuleIds();

  toggleRuleExpanded(expanded, rules[1], 1);

  const reordered = [rules[2], rules[1], rules[0]];
  const viewModels = buildRuleViewModels(reordered, expanded);

  assert.equal(viewModels[1].id, 'second');
  assert.equal(viewModels[1].advancedVisible, true);
  assert.equal(viewModels[0].advancedVisible, false);
  assert.equal(viewModels[2].advancedVisible, false);
});

test('session-only expansion resets with fresh expansion state', () => {
  const { createExpandedRuleIds, toggleRuleExpanded, buildRuleViewModels } = loadOptionsHelpers();
  const rules = [{ id: 'one' }];

  const sessionA = createExpandedRuleIds();
  toggleRuleExpanded(sessionA, rules[0], 0);
  assert.equal(buildRuleViewModels(rules, sessionA)[0].advancedVisible, true);

  const sessionB = createExpandedRuleIds();
  assert.equal(buildRuleViewModels(rules, sessionB)[0].advancedVisible, false);
});
