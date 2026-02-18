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
 * Priority: currentSrc → src → dataset.src → dataset.lazySrc → dataset.original
 * Returns null for placeholder data: URIs and SVG blanks.
 */
function resolveImageSrc(img) {
  const PLACEHOLDER_PATTERNS = [
    /^data:image\/(?:png|svg\+xml|gif)/i, // common blank/spinner placeholders
    /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAE/, // 1×1 transparent PNG
  ];

  function isPlaceholder(src) {
    if (!src) return true;
    return PLACEHOLDER_PATTERNS.some(re => re.test(src));
  }

  const candidates = [
    img.currentSrc,
    img.src,
    img.dataset?.src,
    img.dataset?.lazySrc,
    img.dataset?.original,
    img.dataset?.srcset?.split(',')[0]?.trim()?.split(' ')[0],
  ];

  for (const src of candidates) {
    if (src && !isPlaceholder(src)) return src;
  }
  return null;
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
  if (!root || !rule.imageSelector) return [];

  const results = [];
  const seen = new Set();

  function collectFrom(context) {
    const candidates = context.querySelectorAll(rule.imageSelector);
    for (const el of candidates) {
      let src = null;

      if (el.tagName === 'CANVAS') {
        // canvas: export as data URL (PNG)
        try { src = el.toDataURL('image/png'); } catch { /* tainted canvas, skip */ }
      } else if (el.tagName === 'IMG') {
        src = resolveImageSrc(el);
      }

      if (src && !seen.has(src)) {
        seen.add(src);
        results.push({ src, alt: el.alt || '' });
      }
    }

    // Check shadow roots one level deep (common in web components)
    const allElements = context.querySelectorAll('*');
    for (const el of allElements) {
      if (el.shadowRoot) {
        const shadowCandidates = el.shadowRoot.querySelectorAll(rule.imageSelector);
        for (const img of shadowCandidates) {
          const src = img.tagName === 'IMG' ? resolveImageSrc(img) : null;
          if (src && !seen.has(src)) {
            seen.add(src);
            results.push({ src, alt: img.alt || '' });
          }
        }
      }
    }
  }

  collectFrom(root);
  return results;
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
  if (!doc || !rule.contentSelector) return '';

  const original = doc.querySelector(rule.contentSelector);
  if (!original) return '';

  // Clone to avoid mutating the live DOM
  const container = original.cloneNode(true);

  // Strip excluded elements
  for (const sel of (rule.excludeSelectors || [])) {
    for (const el of container.querySelectorAll(sel)) {
      el.remove();
    }
  }

  return container.innerHTML;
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

  const selector = rule.imageSelector || rule.contentSelector;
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
    extractImages,
    extractText,
    waitForContent,
    fetchAsBuffer,
    extractContent,
  };
}
