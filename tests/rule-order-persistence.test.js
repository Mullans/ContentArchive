const test = require('node:test');
const assert = require('node:assert/strict');

const { mergeRules } = require('../shared/rules.js');

function makeRule(id, label) {
  return {
    id,
    label,
    enabled: true,
    domain: 'example.com',
    urlPattern: '*://example.com/*',
    type: 'comic',
    imageStrategy: { includeSelectors: ['.reader img'], excludeSelectors: [], excludeDomains: [] },
    textStrategy: { includeSelectors: [], excludeSelectors: [] },
    titleStrategy: { preferred: { source: 'documentTitle', selector: '' }, fallbacks: [] },
    numberingStrategy: { enabled: false, source: 'none', selector: '', regex: '(\\d+)', captureGroup: 1 },
    autoIncludePatterns: [],
    autoExcludePatterns: [],
  };
}

test('rule order is preserved through normalize and reload cycle', () => {
  const reordered = [
    makeRule('rule-3', 'Rule Three'),
    makeRule('rule-1', 'Rule One'),
    makeRule('rule-2', 'Rule Two'),
  ];

  const firstLoad = mergeRules(reordered);
  assert.deepEqual(firstLoad.map(r => r.id), ['rule-3', 'rule-1', 'rule-2']);

  // Simulate save + reload from storage.
  const persisted = JSON.parse(JSON.stringify(firstLoad));
  const secondLoad = mergeRules(persisted);
  assert.deepEqual(secondLoad.map(r => r.id), ['rule-3', 'rule-1', 'rule-2']);
});
