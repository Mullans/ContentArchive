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
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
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
    `${source}\nmodule.exports = { createExpandedRuleIds, getRuleUiKey, toggleRuleExpanded, buildRuleViewModels, applyFocusRequestToExpandedSet, buildDuplicateRuleId, duplicateRuleInList, normalizeDomain, defaultUrlPatternForDomain, maybeUpdateUrlPatternOnDomainEdit, removeQueueItemsById };`,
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

test('applyFocusRequestToExpandedSet expands requested rule id', () => {
  const { createExpandedRuleIds, buildRuleViewModels, applyFocusRequestToExpandedSet } = loadOptionsHelpers();
  const rules = [{ id: 'first' }, { id: 'target' }, { id: 'third' }];
  const expanded = createExpandedRuleIds();

  const handled = applyFocusRequestToExpandedSet(rules, expanded, { ruleId: 'target' });
  const view = buildRuleViewModels(rules, expanded);

  assert.equal(handled, true);
  assert.deepEqual(view.map(v => v.advancedVisible), [false, true, false]);
});

test('applyFocusRequestToExpandedSet is a no-op for unknown rule ids', () => {
  const { createExpandedRuleIds, buildRuleViewModels, applyFocusRequestToExpandedSet } = loadOptionsHelpers();
  const rules = [{ id: 'first' }, { id: 'second' }];
  const expanded = createExpandedRuleIds();

  const handled = applyFocusRequestToExpandedSet(rules, expanded, { ruleId: 'missing' });
  const view = buildRuleViewModels(rules, expanded);

  assert.equal(handled, false);
  assert.deepEqual(view.map(v => v.advancedVisible), [false, false]);
});

test('buildDuplicateRuleId adds copy suffix and increments on collisions', () => {
  const { buildDuplicateRuleId } = loadOptionsHelpers();
  const rules = [
    { id: 'alpha' },
    { id: 'alpha-copy' },
    { id: 'alpha-copy-2' },
  ];

  assert.equal(buildDuplicateRuleId(rules, 'alpha'), 'alpha-copy-3');
});

test('duplicateRuleInList inserts duplicate immediately after source', () => {
  const { duplicateRuleInList } = loadOptionsHelpers();
  const rules = [
    { id: 'first', label: 'First' },
    { id: 'second', label: 'Second' },
    { id: 'third', label: 'Third' },
  ];

  const duplicated = duplicateRuleInList(rules, 1);

  assert.deepEqual(duplicated.map((r) => r.id), ['first', 'second', 'second-copy', 'third']);
  assert.equal(duplicated[2].label, 'Second (Copy)');
});

test('duplicateRuleInList deep-copies nested settings', () => {
  const { duplicateRuleInList } = loadOptionsHelpers();
  const rules = [
    {
      id: 'comic-rule',
      label: 'Comic Rule',
      imageStrategy: {
        includeSelectors: ['#reader img'],
        excludeSelectors: ['.ad img'],
      },
      numberingStrategy: {
        enabled: true,
        source: 'title',
        regex: '(\\d+)',
      },
    },
  ];

  const duplicated = duplicateRuleInList(rules, 0);
  duplicated[1].imageStrategy.includeSelectors.push('.extra');
  duplicated[1].numberingStrategy.regex = 'No\\.\\s*(\\d+)';

  assert.deepEqual(rules[0].imageStrategy.includeSelectors, ['#reader img']);
  assert.equal(rules[0].numberingStrategy.regex, '(\\d+)');
});

test('maybeUpdateUrlPatternOnDomainEdit syncs generated default pattern', () => {
  const { maybeUpdateUrlPatternOnDomainEdit } = loadOptionsHelpers();
  const rule = {
    domain: 'old.example',
    urlPattern: '*://old.example/*',
  };

  maybeUpdateUrlPatternOnDomainEdit(rule, rule.domain, ' New.Example ');

  assert.equal(rule.domain, 'new.example');
  assert.equal(rule.urlPattern, '*://new.example/*');
});

test('maybeUpdateUrlPatternOnDomainEdit preserves custom pattern', () => {
  const { maybeUpdateUrlPatternOnDomainEdit } = loadOptionsHelpers();
  const rule = {
    domain: 'old.example',
    urlPattern: '*://old.example/chapter/*',
  };

  maybeUpdateUrlPatternOnDomainEdit(rule, rule.domain, 'new.example');

  assert.equal(rule.domain, 'new.example');
  assert.equal(rule.urlPattern, '*://old.example/chapter/*');
});

test('removeQueueItemsById removes only processed ids', () => {
  const { removeQueueItemsById } = loadOptionsHelpers();
  const queue = [
    { id: 'a', title: 'A' },
    { id: 'b', title: 'B' },
    { id: 'c', title: 'C' },
  ];

  const updated = removeQueueItemsById(queue, ['a', 'c']);
  assert.deepEqual(updated.map((item) => item.id), ['b']);
});

test('removeQueueItemsById preserves newly added unrelated items', () => {
  const { removeQueueItemsById } = loadOptionsHelpers();
  const latestQueue = [
    { id: 'old-1' },
    { id: 'new-1' },
    { id: 'old-2' },
    { id: 'new-2' },
  ];

  const updated = removeQueueItemsById(latestQueue, ['old-1', 'old-2']);
  assert.deepEqual(updated.map((item) => item.id), ['new-1', 'new-2']);
});
