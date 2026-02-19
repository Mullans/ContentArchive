const test = require('node:test');
const assert = require('node:assert/strict');

const {
  mergeRules,
  matchRule,
  extractTitle,
  extractNumbering,
} = require('../shared/rules.js');

test('mergeRules seeds defaults only when rules key is missing', () => {
  const seeded = mergeRules(undefined);
  assert.ok(Array.isArray(seeded));
  assert.ok(seeded.length >= 1);
  assert.ok(seeded[0].imageStrategy);

  const empty = mergeRules([]);
  assert.equal(Array.isArray(empty), true);
  assert.equal(empty.length, 0);
});

test('mergeRules handles legacy override-only stored rules', () => {
  const merged = mergeRules([
    {
      id: 'arenascan-comic',
      enabled: false,
      autoIncludePatterns: ['/chapter/*'],
    },
  ]);

  assert.ok(merged.length >= 2);
  const arenascan = merged.find(r => r.id === 'arenascan-comic');
  const scribblehub = merged.find(r => r.id === 'scribblehub-chapter');
  assert.equal(arenascan.enabled, false);
  assert.deepEqual(arenascan.autoIncludePatterns, ['/chapter/*']);
  assert.equal(arenascan.domain, 'arenascan.com');
  assert.ok(scribblehub);
});

test('matchRule uses first enabled match by list order', () => {
  const rules = mergeRules([
    {
      id: 'first',
      label: 'First',
      enabled: true,
      domain: 'example.com',
      urlPattern: '*://example.com/*',
      type: 'comic',
      imageStrategy: { includeSelectors: ['.a img'], excludeSelectors: [], excludeDomains: [] },
      textStrategy: { includeSelectors: [], excludeSelectors: [] },
      titleStrategy: { preferred: { source: 'documentTitle', selector: '' }, fallbacks: [] },
      numberingStrategy: { enabled: false, source: 'none', selector: '', regex: '(\\d+)', captureGroup: 1 },
    },
    {
      id: 'second',
      label: 'Second',
      enabled: true,
      domain: 'example.com',
      urlPattern: '*://example.com/*',
      type: 'comic',
      imageStrategy: { includeSelectors: ['.b img'], excludeSelectors: [], excludeDomains: [] },
      textStrategy: { includeSelectors: [], excludeSelectors: [] },
      titleStrategy: { preferred: { source: 'documentTitle', selector: '' }, fallbacks: [] },
      numberingStrategy: { enabled: false, source: 'none', selector: '', regex: '(\\d+)', captureGroup: 1 },
    },
  ]);

  const matched = matchRule('https://example.com/chapter/1', rules);
  assert.equal(matched.id, 'first');
});

test('extractTitle uses preferred source then fallbacks', () => {
  const doc = {
    title: 'Chapter 123 - Example',
    querySelector(selector) {
      if (selector === 'meta[property="og:title"]') return { content: 'OG Title 123' };
      if (selector === 'h1') return { innerText: 'Heading Title 123' };
      return null;
    },
    querySelectorAll() { return []; },
  };

  const rule = mergeRules([
    {
      id: 'title-test',
      label: 'Title Test',
      enabled: true,
      domain: 'example.com',
      urlPattern: '*://example.com/*',
      type: 'text',
      imageStrategy: { includeSelectors: [], excludeSelectors: [], excludeDomains: [] },
      textStrategy: { includeSelectors: ['#content'], excludeSelectors: [] },
      titleStrategy: {
        preferred: { source: 'selector', selector: '.missing' },
        fallbacks: [{ source: 'ogTitle', selector: '' }, { source: 'documentTitle', selector: '' }],
      },
      numberingStrategy: { enabled: false, source: 'none', selector: '', regex: '(\\d+)', captureGroup: 1 },
    },
  ])[0];

  const title = extractTitle(rule, doc);
  assert.equal(title, 'OG Title 123');
});

test('extractNumbering supports title and selector regex capture', () => {
  const doc = {
    querySelector(selector) {
      if (selector === '.chapter-meta') return { textContent: 'Chapter No. 045 - The Return' };
      return null;
    },
  };

  const byTitle = extractNumbering(
    {
      numberingStrategy: {
        enabled: true,
        source: 'title',
        selector: '',
        regex: 'Chapter\\s+(\\d+)',
        captureGroup: 1,
      },
    },
    { title: 'Chapter 321 - Something', url: 'https://example.com/chapter-321', doc }
  );
  assert.equal(byTitle, '321');

  const bySelector = extractNumbering(
    {
      numberingStrategy: {
        enabled: true,
        source: 'selector',
        selector: '.chapter-meta',
        regex: 'No\\.\\s*(\\d+)',
        captureGroup: 1,
      },
    },
    { title: '', url: 'https://example.com/chapter-1', doc }
  );
  assert.equal(bySelector, '045');
});
