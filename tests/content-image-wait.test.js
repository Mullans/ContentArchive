const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadContentScript({ lazyScrollEnabled, numberingValue = null }) {
  const calls = {
    waitForContent: 0,
    triggerLazyLoad: 0,
    waitForComicImagesReady: 0,
    waitForComicImagesReadyOpts: null,
    summarizeComicImageReadiness: 0,
    summarizeComicImageReadinessValue: { totalCount: 0, readyCount: 0, pendingCount: 0 },
  };

  const rule = {
    id: 'comic-rule',
    type: 'comic',
    imageSelector: '.reader img',
    enabled: true,
  };

  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
    },
    storage: {
      local: {
        async get(key) {
          if (key === 'rules') return { rules: [rule] };
          if (key === 'lazyScrollEnabled') return { lazyScrollEnabled };
          return {};
        },
      },
      onChanged: { addListener() {} },
    },
  };

  const context = {
    module: { exports: {} },
    exports: {},
    chrome,
    location: { href: 'https://example.com/chapter/1' },
    mergeRules: (rules) => rules,
    matchRule: () => rule,
    waitForContent: async () => { calls.waitForContent += 1; },
    triggerLazyLoad: async () => { calls.triggerLazyLoad += 1; },
    waitForComicImagesReady: async (_rule, opts) => {
      calls.waitForComicImagesReady += 1;
      calls.waitForComicImagesReadyOpts = opts;
      return { readyCount: 1, timedOut: false, elapsedMs: 50 };
    },
    summarizeComicImageReadiness: () => {
      calls.summarizeComicImageReadiness += 1;
      return calls.summarizeComicImageReadinessValue;
    },
    extractTitle: () => 'Chapter 1',
    extractNumbering: () => numberingValue,
    extractContent: async (_rule, { title }) => ({ title, images: [{ src: 'https://img/1.jpg' }], textHtml: '' }),
    urlToSlug: () => 'chapter-1',
    htmlToMarkdown: () => 'md',
    console,
    setTimeout,
    clearTimeout,
  };

  const scriptPath = path.join(__dirname, '..', 'content', 'content.js');
  const source = fs.readFileSync(scriptPath, 'utf8');
  vm.runInNewContext(`${source}\nmodule.exports = { handleExtract };`, context, { filename: 'content.js' });

  return { handleExtract: context.module.exports.handleExtract, calls };
}

test('handleExtract includes numbering metadata when strategy returns one', async () => {
  const { handleExtract } = loadContentScript({ lazyScrollEnabled: true, numberingValue: '225' });

  const response = await handleExtract({ type: 'EXTRACT', includeMarkdown: false });
  assert.equal(response.ok, true);
  assert.equal(response.payload.numbering, '225');
});

test('handleExtract keeps lazy scroll flow unchanged when enabled', async () => {
  const { handleExtract, calls } = loadContentScript({ lazyScrollEnabled: true });

  const response = await handleExtract({ type: 'EXTRACT', includeMarkdown: false, waitForImages: true });

  assert.equal(response.ok, true);
  assert.equal(calls.waitForContent, 1);
  assert.equal(calls.triggerLazyLoad, 1);
  assert.equal(calls.waitForComicImagesReady, 0);
  assert.equal(calls.summarizeComicImageReadiness, 0);
});

test('handleExtract auto-detect skips scroll when all images already ready', async () => {
  const { handleExtract, calls } = loadContentScript({ lazyScrollEnabled: true });
  calls.summarizeComicImageReadinessValue = { totalCount: 5, readyCount: 5, pendingCount: 0 };

  const response = await handleExtract({
    type: 'EXTRACT',
    includeMarkdown: false,
    autoScrollIfNeeded: true,
  });

  assert.equal(response.ok, true);
  assert.equal(calls.summarizeComicImageReadiness, 1);
  assert.equal(calls.triggerLazyLoad, 0);
});

test('handleExtract auto-detect scrolls when pending images exist', async () => {
  const { handleExtract, calls } = loadContentScript({ lazyScrollEnabled: true });
  calls.summarizeComicImageReadinessValue = { totalCount: 5, readyCount: 2, pendingCount: 3 };

  const response = await handleExtract({
    type: 'EXTRACT',
    includeMarkdown: false,
    autoScrollIfNeeded: true,
  });

  assert.equal(response.ok, true);
  assert.equal(calls.summarizeComicImageReadiness, 1);
  assert.equal(calls.triggerLazyLoad, 1);
});

test('handleExtract waits for image readiness when lazy scroll is disabled', async () => {
  const { handleExtract, calls } = loadContentScript({ lazyScrollEnabled: false });

  const response = await handleExtract({
    type: 'EXTRACT',
    includeMarkdown: false,
    waitForImages: true,
    imageReadyMaxWaitMs: 4321,
    imageReadySettleMs: 456,
  });

  assert.equal(response.ok, true);
  assert.equal(calls.waitForContent, 1);
  assert.equal(calls.triggerLazyLoad, 0);
  assert.equal(calls.waitForComicImagesReady, 1);
  assert.equal(calls.waitForComicImagesReadyOpts.maxWaitMs, 4321);
  assert.equal(calls.waitForComicImagesReadyOpts.settleMs, 456);
});
