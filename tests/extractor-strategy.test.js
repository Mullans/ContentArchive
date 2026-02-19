const test = require('node:test');
const assert = require('node:assert/strict');

const { extractImages, extractText } = require('../shared/extractor.js');

function makeImg(src, classes = '') {
  return {
    tagName: 'IMG',
    src,
    currentSrc: src,
    complete: true,
    naturalWidth: 100,
    dataset: {},
    alt: '',
    className: classes,
    matches(selector) {
      if (selector === '.ad img') return classes.includes('ad');
      return false;
    },
    closest(selector) {
      if (selector === '.ad') return classes.includes('ad') ? {} : null;
      return null;
    },
  };
}

test('extractImages unions include selectors and applies exclude selectors', () => {
  const img1 = makeImg('https://img.example/1.jpg');
  const img2 = makeImg('https://img.example/2.jpg', 'ad');
  const img3 = makeImg('https://img.example/3.jpg');

  const root = {
    querySelectorAll(selector) {
      if (selector === '.reader img') return [img1, img2];
      if (selector === '.gallery img') return [img2, img3];
      if (selector === '.ad img') return [img2];
      if (selector === '*') return [];
      return [];
    },
  };

  const images = extractImages({
    imageStrategy: {
      includeSelectors: ['.reader img', '.gallery img'],
      excludeSelectors: ['.ad img'],
      excludeDomains: [],
    },
  }, root);

  assert.deepEqual(images.map(i => i.src), ['https://img.example/1.jpg', 'https://img.example/3.jpg']);
});

test('extractText supports include and exclude selector strategy', () => {
  const main = {
    innerHTML: '<p>Keep</p><div class="ads">Drop</div>',
    cloneNode() {
      return {
        innerHTML: '<p>Keep</p><div class="ads">Drop</div>',
        querySelectorAll(selector) {
          if (selector === '.ads') {
            return [{ remove() { this.removed = true; }, removed: false }];
          }
          return [];
        },
      };
    },
  };

  const doc = {
    querySelectorAll(selector) {
      if (selector === '#chapter') return [main];
      return [];
    },
    querySelector(selector) {
      if (selector === '#chapter') return main;
      return null;
    },
  };

  const html = extractText({
    textStrategy: {
      includeSelectors: ['#chapter'],
      excludeSelectors: ['.ads'],
    },
  }, doc);

  assert.equal(typeof html, 'string');
  assert.ok(html.includes('Keep'));
});
