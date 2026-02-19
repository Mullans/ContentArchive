/**
 * shared/extractor.js
 * Content extraction logic: images, text, lazy-load resolution, shadow DOM,
 * blob/canvas handling, and content-ready waiting.
 * Runs in the content script context (has access to the live DOM).
 */

'use strict';

// ---------------------------------------------------------------------------
// Image source resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the best available image URL from an <img> element.
 * Checks data-* attributes BEFORE img.src so that lazy-load stubs don't
 * shadow the real URL stored in data-src / data-lazy / etc.
 * Returns null for placeholder data: URIs, empty sources, and page-URL echoes.
 */
function resolveImageSrc(img) {
  const PLACEHOLDER_PATTERNS = [
    // 1×1 transparent PNG (the canonical lazy-load placeholder)
    /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAE/,
    // 1×1 transparent GIF
    /^data:image\/gif;base64,R0lGODlhAQABAIAAAAAAAP\/\/\/yH5BAEAAAAALAAAAAABAAEAAAIBRAA7/,
    // Any data URL whose base64 payload is suspiciously tiny (< 200 chars ≈ < 150 bytes)
    // Real images are never this small; blank SVG spinners often are.
    /^data:[^,]+,(?:[A-Za-z0-9+/]{0,200}={0,2})$/,
  ];

  function isPlaceholder(src) {
    if (!src) return true;
    return PLACEHOLDER_PATTERNS.some(re => re.test(src));
  }

  // Note: img.getAttribute('src') is used instead of img.src (the property) to
  // avoid the browser quirk where an empty src="" attribute makes img.src echo
  // the current page URL — which would pass the placeholder check and be returned
  // as a false image URL.
  const candidates = [
    // Data attributes first: lazy loaders store the real URL here from the start,
    // even before the element scrolls into view.
    img.dataset?.src,
    img.dataset?.lazySrc,
    img.dataset?.lazy,
    img.dataset?.img,
    img.dataset?.original,
    img.dataset?.srcset?.split(',')[0]?.trim()?.split(' ')[0],
    // Generic fallback: first data-* attribute whose value is an http URL
    Object.values(img.dataset || {}).find(v => v?.startsWith('http')),
    // Browser-resolved sources last (only populated after the lazy loader fires).
    // Use img.src (property) rather than getAttribute to get the absolute URL,
    // but guard against the browser quirk where src="" echoes the page URL.
    img.currentSrc || null,
    (img.src && img.src !== (typeof location !== 'undefined' ? location.href : '')) ? img.src : null,
  ];

  for (const src of candidates) {
    if (src && !isPlaceholder(src)) return src;
  }
  return null;
}

/**
 * Return true if `src` belongs to an excluded domain.
 * Only HTTP/HTTPS URLs are checked; data: URLs pass through unconditionally.
 */
function isDomainExcluded(src, excludeList) {
  if (!excludeList?.length) return false;
  try {
    const { hostname } = new URL(src);
    return excludeList.some(d => hostname === d || hostname.endsWith('.' + d));
  } catch {
    return false; // data: URLs or malformed srcs are never excluded here
  }
}

function getImageIncludeSelectors(rule) {
  const fromStrategy = Array.isArray(rule?.imageStrategy?.includeSelectors)
    ? rule.imageStrategy.includeSelectors
    : [];
  const fromLegacy = rule?.imageSelector ? [rule.imageSelector] : [];
  return (fromStrategy.length ? fromStrategy : fromLegacy)
    .map(s => String(s || '').trim())
    .filter(Boolean);
}

function getImageExcludeSelectors(rule) {
  return (Array.isArray(rule?.imageStrategy?.excludeSelectors) ? rule.imageStrategy.excludeSelectors : [])
    .map(s => String(s || '').trim())
    .filter(Boolean);
}

function getImageExcludeDomains(rule) {
  const fromStrategy = Array.isArray(rule?.imageStrategy?.excludeDomains)
    ? rule.imageStrategy.excludeDomains
    : [];
  const fromLegacy = Array.isArray(rule?.excludeImageDomains) ? rule.excludeImageDomains : [];
  return (fromStrategy.length ? fromStrategy : fromLegacy)
    .map(s => String(s || '').trim())
    .filter(Boolean);
}

function getTextIncludeSelectors(rule) {
  const fromStrategy = Array.isArray(rule?.textStrategy?.includeSelectors)
    ? rule.textStrategy.includeSelectors
    : [];
  const fromLegacy = rule?.contentSelector ? [rule.contentSelector] : [];
  return (fromStrategy.length ? fromStrategy : fromLegacy)
    .map(s => String(s || '').trim())
    .filter(Boolean);
}

function getTextExcludeSelectors(rule) {
  const fromStrategy = Array.isArray(rule?.textStrategy?.excludeSelectors)
    ? rule.textStrategy.excludeSelectors
    : [];
  const fromLegacy = Array.isArray(rule?.excludeSelectors) ? rule.excludeSelectors : [];
  return (fromStrategy.length ? fromStrategy : fromLegacy)
    .map(s => String(s || '').trim())
    .filter(Boolean);
}

function isElementExcluded(el, excludeSelectors, context) {
  if (!el || !excludeSelectors.length) return false;
  for (const selector of excludeSelectors) {
    try {
      for (const node of context.querySelectorAll(selector)) {
        if (node === el) return true;
      }
      if (typeof el.closest === 'function' && el.closest(selector)) return true;
      if (typeof el.matches === 'function' && el.matches(selector)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

/**
 * Collect image data from all elements matching imageSelector.
 * Also searches shadow DOM one level deep.
 * @param {object} rule
 * @param {Document|Element} [root] - defaults to document
 * @returns {Array<{src: string, alt: string}>}
 */
function extractImages(rule, root) {
  root = root || (typeof document !== 'undefined' ? document : null);
  const includeSelectors = getImageIncludeSelectors(rule);
  if (!root || includeSelectors.length === 0) return [];

  const excludeSelectors = getImageExcludeSelectors(rule);
  const excludeDomains = getImageExcludeDomains(rule);

  const results = [];
  const seen = new Set();

  function collectCandidate(el, context) {
    if (isElementExcluded(el, excludeSelectors, context)) return;

    let src = null;

    if (el.tagName === 'CANVAS') {
      try { src = el.toDataURL('image/png'); } catch { /* tainted canvas, skip */ }
    } else if (el.tagName === 'IMG') {
      src = resolveImageSrc(el);
    }

    if (src && !seen.has(src) && !isDomainExcluded(src, excludeDomains)) {
      seen.add(src);
      results.push({ src, alt: el.alt || '' });
    }
  }

  function collectFrom(context) {
    for (const selector of includeSelectors) {
      const candidates = context.querySelectorAll(selector);
      for (const el of candidates) {
        collectCandidate(el, context);
      }
    }

    // Check shadow roots one level deep (common in web components)
    const allElements = context.querySelectorAll('*');
    for (const el of allElements) {
      if (el.shadowRoot) {
        for (const selector of includeSelectors) {
          const shadowCandidates = el.shadowRoot.querySelectorAll(selector);
          for (const img of shadowCandidates) {
            collectCandidate(img, el.shadowRoot);
          }
        }
      }
    }
  }

  collectFrom(root);
  return results;
}

/**
 * Return true when an IMG element appears to be loaded enough for extraction.
 * @param {HTMLImageElement} img
 * @returns {boolean}
 */
function isImgElementLoaded(img) {
  if (!img || img.tagName !== 'IMG') return false;
  if (!img.complete) return false;

  const src = resolveImageSrc(img) || img.currentSrc || img.src || '';
  if (src.startsWith('data:')) return true;

  return Number(img.naturalWidth) > 0;
}

/**
 * Query matching image elements from a root, including one-level shadow DOM.
 * @param {object} rule
 * @param {Document|Element} root
 * @returns {Array<Element>}
 */
function queryComicImageElements(rule, root) {
  const includeSelectors = getImageIncludeSelectors(rule);
  if (!root || includeSelectors.length === 0 || typeof root.querySelectorAll !== 'function') return [];

  const excludeSelectors = getImageExcludeSelectors(rule);

  const images = [];
  for (const selector of includeSelectors) {
    for (const el of root.querySelectorAll(selector)) {
      if (el?.tagName === 'IMG' && !isElementExcluded(el, excludeSelectors, root)) images.push(el);
    }
  }

  if (typeof root.querySelectorAll === 'function') {
    const allElements = root.querySelectorAll('*');
    for (const el of allElements) {
      if (!el?.shadowRoot || typeof el.shadowRoot.querySelectorAll !== 'function') continue;
      for (const selector of includeSelectors) {
        for (const shadowEl of el.shadowRoot.querySelectorAll(selector)) {
          if (shadowEl?.tagName === 'IMG' && !isElementExcluded(shadowEl, excludeSelectors, el.shadowRoot)) {
            images.push(shadowEl);
          }
        }
      }
    }
  }

  return images;
}

/**
 * Count images that are both non-placeholder and loaded.
 * @param {object} rule
 * @param {Document|Element} [root]
 * @returns {number}
 */
function countReadyComicImages(rule, root) {
  root = root || (typeof document !== 'undefined' ? document : null);
  if (!root) return 0;

  let count = 0;
  const seen = new Set();
  const images = queryComicImageElements(rule, root);
  for (const img of images) {
    const src = resolveImageSrc(img);
    if (!src) continue;
    if (seen.has(src)) continue;
    if (!isImgElementLoaded(img)) continue;
    seen.add(src);
    count += 1;
  }
  return count;
}

/**
 * Summarize current comic image readiness state for scroll decisions.
 * @param {object} rule
 * @param {Document|Element} [root]
 * @returns {{totalCount: number, readyCount: number, pendingCount: number}}
 */
function summarizeComicImageReadiness(rule, root) {
  root = root || (typeof document !== 'undefined' ? document : null);
  if (!root) {
    return { totalCount: 0, readyCount: 0, pendingCount: 0 };
  }

  const allImages = queryComicImageElements(rule, root);
  const readyCount = countReadyComicImages(rule, root);
  const totalCount = allImages.length;
  const pendingCount = Math.max(0, totalCount - readyCount);
  return { totalCount, readyCount, pendingCount };
}

/**
 * Wait for comic images to become ready and settle without scrolling.
 * @param {object} rule
 * @param {object} [opts]
 * @returns {Promise<{readyCount: number, timedOut: boolean, elapsedMs: number}>}
 */
function waitForComicImagesReady(rule, opts) {
  opts = opts || {};
  const maxWaitMs = Number.isFinite(opts.maxWaitMs) ? Math.max(0, opts.maxWaitMs) : 12000;
  const settleMs = Number.isFinite(opts.settleMs) ? Math.max(0, opts.settleMs) : 1200;
  const minReadyCount = Number.isFinite(opts.minReadyCount) ? Math.max(0, opts.minReadyCount) : 1;
  const doc = opts.doc || (typeof document !== 'undefined' ? document : null);

  if (!doc || getImageIncludeSelectors(rule).length === 0) {
    return Promise.resolve({ readyCount: 0, timedOut: false, elapsedMs: 0 });
  }

  const startedAt = Date.now();

  return new Promise((resolve) => {
    let done = false;
    let settleTimer = null;
    let recomputeTimer = null;
    let maxTimer = null;
    let lastReadyCount = -1;
    const watched = new Set();

    const cleanup = () => {
      if (observer) observer.disconnect();
      if (settleTimer) clearTimeout(settleTimer);
      if (recomputeTimer) clearTimeout(recomputeTimer);
      if (maxTimer) clearTimeout(maxTimer);
      for (const img of watched) {
        img.removeEventListener('load', onImgEvent);
        img.removeEventListener('error', onImgEvent);
      }
      watched.clear();
    };

    const finish = (timedOut, readyCount) => {
      if (done) return;
      done = true;
      cleanup();
      resolve({
        readyCount,
        timedOut,
        elapsedMs: Date.now() - startedAt,
      });
    };

    const attachListeners = () => {
      const imgs = queryComicImageElements(rule, doc);
      for (const img of imgs) {
        if (watched.has(img)) continue;
        watched.add(img);
        img.addEventListener('load', onImgEvent);
        img.addEventListener('error', onImgEvent);
      }
    };

    const evaluate = () => {
      attachListeners();
      const readyCount = countReadyComicImages(rule, doc);

      if (readyCount !== lastReadyCount) {
        lastReadyCount = readyCount;
        if (settleTimer) {
          clearTimeout(settleTimer);
          settleTimer = null;
        }
      }

      if (readyCount >= minReadyCount && !settleTimer) {
        settleTimer = setTimeout(() => {
          const stableReadyCount = countReadyComicImages(rule, doc);
          if (stableReadyCount === lastReadyCount && stableReadyCount >= minReadyCount) {
            finish(false, stableReadyCount);
          } else {
            lastReadyCount = stableReadyCount;
            settleTimer = null;
            scheduleEvaluate();
          }
        }, settleMs);
      }
    };

    const scheduleEvaluate = () => {
      if (done) return;
      if (recomputeTimer) clearTimeout(recomputeTimer);
      recomputeTimer = setTimeout(() => {
        recomputeTimer = null;
        evaluate();
      }, 100);
    };

    const onImgEvent = () => {
      scheduleEvaluate();
    };

    const ObserverCtor = opts.MutationObserverCtor || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
    const observer = ObserverCtor
      ? new ObserverCtor(() => {
          scheduleEvaluate();
        })
      : null;

    if (observer) {
      const target = doc.body || doc.documentElement;
      if (target) observer.observe(target, { childList: true, subtree: true });
    }

    maxTimer = setTimeout(() => {
      const readyCount = countReadyComicImages(rule, doc);
      finish(true, readyCount);
    }, maxWaitMs);

    evaluate();
  });
}

// ---------------------------------------------------------------------------
// Text extraction
// ---------------------------------------------------------------------------

/**
 * Extract the innerHTML of the content container after removing excluded elements.
 * Returns the cleaned HTML string for later Markdown conversion.
 * @param {object} rule
 * @param {Document} [doc] - defaults to document
 * @returns {string} innerHTML or empty string
 */
function extractText(rule, doc) {
  doc = doc || (typeof document !== 'undefined' ? document : null);
  const includeSelectors = getTextIncludeSelectors(rule);
  if (!doc || includeSelectors.length === 0) return '';

  const excludeSelectors = getTextExcludeSelectors(rule);
  const nodes = [];
  const seen = new Set();

  for (const selector of includeSelectors) {
    for (const node of doc.querySelectorAll(selector)) {
      if (seen.has(node)) continue;
      seen.add(node);
      nodes.push(node);
    }
  }

  const chunks = [];
  for (const original of nodes) {
    const container = original.cloneNode(true);
    for (const sel of excludeSelectors) {
      for (const el of container.querySelectorAll(sel)) {
        if (typeof el.remove === 'function') el.remove();
      }
    }
    chunks.push((container.innerHTML || '').trim());
  }

  return chunks.filter(Boolean).join('\n');
}

// ---------------------------------------------------------------------------
// Waiting for content to appear
// ---------------------------------------------------------------------------

/**
 * Wait until the primary content element is present in the DOM.
 * Uses MutationObserver with a timeout fallback.
 * @param {object} rule
 * @param {number} [timeoutMs=5000]
 * @param {Document} [doc]
 * @returns {Promise<void>} resolves when ready (or on timeout — best effort)
 */
function waitForContent(rule, timeoutMs, doc) {
  timeoutMs = timeoutMs || 5000;
  doc = doc || (typeof document !== 'undefined' ? document : null);

  const selector = getImageIncludeSelectors(rule)[0]
    || getTextIncludeSelectors(rule)[0]
    || rule.imageSelector
    || rule.contentSelector;
  if (!doc || !selector) return Promise.resolve();

  return new Promise((resolve) => {
    // Immediate check — already present
    if (doc.querySelector(selector)) {
      resolve();
      return;
    }

    // MutationObserver fallback
    const observer = new MutationObserver(() => {
      if (doc.querySelector(selector)) {
        observer.disconnect();
        clearTimeout(timer);
        resolve();
      }
    });

    observer.observe(doc.body || doc.documentElement, { childList: true, subtree: true });

    const timer = setTimeout(() => {
      observer.disconnect();
      resolve(); // best-effort: proceed even if content never arrived
    }, timeoutMs);
  });
}

// ---------------------------------------------------------------------------
// Lazy-load trigger
// ---------------------------------------------------------------------------

/**
 * Find the nearest scrollable ancestor of an element (excluding body/html).
 * Returns null if no intermediate scrollable container is found.
 * @param {Element} el
 * @returns {Element|null}
 */
function findScrollableContainer(el) {
  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const oy = getComputedStyle(parent).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && parent.scrollHeight > parent.clientHeight) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

/**
 * Scroll from top to bottom of the page — and of any custom scrollable
 * container holding the target images — in viewport-height steps so that
 * IntersectionObserver and scroll-event lazy loaders fire for every image.
 * Restores original scroll positions when done.
 *
 * Many comic readers use a custom-scroll container (overflow-y: scroll on a
 * <div>) rather than the window.  window.scrollTo() has no effect on those
 * loaders, so passing imageSelector lets this function find and scroll the
 * right container as well.
 *
 * @param {string} [imageSelector]  CSS selector for the images being extracted
 * @param {number} [stepDelay=120]  ms pause between each scroll step
 * @returns {Promise<void>}
 */
async function triggerLazyLoad(imageSelector, stepDelay) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  stepDelay = stepDelay == null ? 120 : stepDelay;

  // Detect a custom scrollable container
  let container = null;
  if (imageSelector) {
    const firstImg = document.querySelector(imageSelector);
    if (firstImg) container = findScrollableContainer(firstImg);
  }

  const viewH = window.innerHeight || 800;

  // --- Scroll window ---
  const savedWindowY = window.scrollY;
  const windowTotalH = Math.max(
    document.documentElement.scrollHeight,
    document.body ? document.body.scrollHeight : 0
  );

  for (let y = 0; y <= windowTotalH; y += viewH) {
    window.scrollTo(0, y);
    await new Promise(r => setTimeout(r, stepDelay));
  }
  window.scrollTo(0, windowTotalH);
  await new Promise(r => setTimeout(r, stepDelay));

  // --- Scroll custom container independently (covers fixed-height readers) ---
  if (container) {
    container.scrollTop = 0;
    await new Promise(r => setTimeout(r, stepDelay));
    const containerH = container.clientHeight || viewH;
    for (let y = 0; y <= container.scrollHeight; y += containerH) {
      container.scrollTop = y;
      await new Promise(r => setTimeout(r, stepDelay));
    }
    container.scrollTop = container.scrollHeight;
    await new Promise(r => setTimeout(r, stepDelay));
    container.scrollTop = 0;
    await new Promise(r => setTimeout(r, stepDelay));
  }

  // --- Restore window position ---
  window.scrollTo(0, savedWindowY);
  await new Promise(r => setTimeout(r, stepDelay));
}

// ---------------------------------------------------------------------------
// Blob/ArrayBuffer transfer helper (for auth-gated images)
// ---------------------------------------------------------------------------

/**
 * Fetch a URL as an ArrayBuffer in the content script context (carries page
 * cookies, bypassing CORS on same-origin images or cookie-gated resources).
 * Returns { buffer: ArrayBuffer, mimeType: string } or null on failure.
 */
async function fetchAsBuffer(url) {
  try {
    const resp = await fetch(url, { credentials: 'include' });
    if (!resp.ok) return null;
    const mimeType = resp.headers.get('content-type') || 'application/octet-stream';
    const buffer = await resp.arrayBuffer();
    return { buffer, mimeType };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Full extraction orchestration (called by content.js)
// ---------------------------------------------------------------------------

/**
 * Extract all content for a given rule from the current page.
 * @param {object} rule
 * @param {object} opts - { title: string } already extracted
 * @returns {Promise<{title, images, textHtml, url}>}
 */
async function extractContent(rule, opts) {
  opts = opts || {};
  const url = typeof location !== 'undefined' ? location.href : '';

  const images = extractImages(rule);
  const textHtml = extractText(rule);

  return {
    url,
    title: opts.title || '',
    type: rule.type,
    ruleId: rule.id,
    images,   // Array<{src, alt}>
    textHtml, // raw HTML string
  };
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    resolveImageSrc,
    isImgElementLoaded,
    countReadyComicImages,
    summarizeComicImageReadiness,
    waitForComicImagesReady,
    extractImages,
    extractText,
    waitForContent,
    triggerLazyLoad,
    fetchAsBuffer,
    extractContent,
  };
}
