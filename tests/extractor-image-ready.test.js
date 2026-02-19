const test = require('node:test');
const assert = require('node:assert/strict');

const {
  resolveImageSrc,
  isImgElementLoaded,
  countReadyComicImages,
  summarizeComicImageReadiness,
  waitForComicImagesReady,
} = require('../shared/extractor.js');

function createFakeImage({ src, complete = false, naturalWidth = 0, dataset = {}, alt = '' }) {
  const listeners = new Map();
  return {
    tagName: 'IMG',
    src,
    currentSrc: src,
    complete,
    naturalWidth,
    dataset,
    alt,
    addEventListener(type, handler) {
      const list = listeners.get(type) || [];
      list.push(handler);
      listeners.set(type, list);
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((fn) => fn !== handler));
    },
    dispatch(type) {
      const list = listeners.get(type) || [];
      for (const fn of list) fn();
    },
  };
}

test('isImgElementLoaded handles complete and data URLs', () => {
  const loadedHttp = createFakeImage({ src: 'https://cdn.example.com/1.jpg', complete: true, naturalWidth: 1200 });
  const unloadedHttp = createFakeImage({ src: 'https://cdn.example.com/2.jpg', complete: true, naturalWidth: 0 });
  const loadedData = createFakeImage({ src: 'data:image/png;base64,AAAA', complete: true, naturalWidth: 0 });

  assert.equal(isImgElementLoaded(loadedHttp), true);
  assert.equal(isImgElementLoaded(unloadedHttp), false);
  assert.equal(isImgElementLoaded(loadedData), true);
});

test('countReadyComicImages excludes placeholders and unloaded images', () => {
  const placeholder = createFakeImage({
    src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAA',
    complete: true,
    naturalWidth: 100,
  });
  const notLoaded = createFakeImage({ src: 'https://img.example.com/2.jpg', complete: false, naturalWidth: 0 });
  const loaded = createFakeImage({ src: 'https://img.example.com/3.jpg', complete: true, naturalWidth: 800 });

  const root = {
    querySelectorAll(selector) {
      if (selector === '.comic img') return [placeholder, notLoaded, loaded];
      return [];
    },
  };

  const rule = { imageSelector: '.comic img' };
  assert.equal(resolveImageSrc(placeholder), null);
  assert.equal(countReadyComicImages(rule, root), 1);
});

test('summarizeComicImageReadiness reports total ready and pending counts', () => {
  const placeholder = createFakeImage({
    src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAA',
    complete: true,
    naturalWidth: 100,
  });
  const notLoaded = createFakeImage({ src: 'https://img.example.com/2.jpg', complete: false, naturalWidth: 0 });
  const loaded = createFakeImage({ src: 'https://img.example.com/3.jpg', complete: true, naturalWidth: 800 });

  const root = {
    querySelectorAll(selector) {
      if (selector === '.comic img') return [placeholder, notLoaded, loaded];
      return [];
    },
  };

  const summary = summarizeComicImageReadiness({ imageSelector: '.comic img' }, root);
  assert.equal(summary.totalCount, 3);
  assert.equal(summary.readyCount, 1);
  assert.equal(summary.pendingCount, 2);
});

test('waitForComicImagesReady settles after image count stabilizes', async () => {
  const first = createFakeImage({ src: 'https://img.example.com/1.jpg', complete: true, naturalWidth: 800 });
  const second = createFakeImage({ src: 'https://img.example.com/2.jpg', complete: false, naturalWidth: 0 });
  const allImages = [first, second];

  class FakeMutationObserver {
    static instances = [];
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      FakeMutationObserver.instances.push(this);
    }
    observe() {}
    disconnect() { this.disconnected = true; }
    emit() { this.callback([]); }
  }

  const previousDocument = global.document;
  const previousObserver = global.MutationObserver;

  global.document = {
    body: {},
    querySelectorAll(selector) {
      if (selector === '.comic img') return allImages;
      return [];
    },
  };
  global.MutationObserver = FakeMutationObserver;

  try {
    const waitPromise = waitForComicImagesReady(
      { imageSelector: '.comic img' },
      { maxWaitMs: 300, settleMs: 40, minReadyCount: 1 }
    );

    setTimeout(() => {
      second.complete = true;
      second.naturalWidth = 1200;
      second.dispatch('load');
      for (const observer of FakeMutationObserver.instances) observer.emit();
    }, 20);

    const result = await waitPromise;
    assert.equal(result.timedOut, false);
    assert.equal(result.readyCount, 2);
    assert.ok(result.elapsedMs >= 40);
  } finally {
    global.document = previousDocument;
    global.MutationObserver = previousObserver;
  }
});

test('waitForComicImagesReady times out gracefully', async () => {
  class FakeMutationObserver {
    constructor() {}
    observe() {}
    disconnect() {}
  }

  const previousDocument = global.document;
  const previousObserver = global.MutationObserver;

  global.document = {
    body: {},
    querySelectorAll() {
      return [];
    },
  };
  global.MutationObserver = FakeMutationObserver;

  try {
    const result = await waitForComicImagesReady(
      { imageSelector: '.comic img' },
      { maxWaitMs: 60, settleMs: 20, minReadyCount: 1 }
    );

    assert.equal(result.timedOut, true);
    assert.equal(result.readyCount, 0);
    assert.ok(result.elapsedMs >= 50);
  } finally {
    global.document = previousDocument;
    global.MutationObserver = previousObserver;
  }
});
