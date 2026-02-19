/**
 * content/content.js
 * Content script injected into matched pages.
 * Listens for messages from the popup and service worker,
 * orchestrates extraction, and returns payloads.
 *
 * Dependencies (loaded before this file by content_scripts order):
 *   shared/rules.js   → matchRule, extractTitle, urlToSlug, mergeRules
 *   shared/extractor.js → waitForContent, waitForComicImagesReady,
 *                          summarizeComicImageReadiness,
 *                          extractContent, fetchAsBuffer
 */

'use strict';

// ---------------------------------------------------------------------------
// Initialisation
// ---------------------------------------------------------------------------

let _cachedRules = null;
const LAZY_SCROLL_KEY = 'lazyScrollEnabled';
const RULES_SCHEMA_VERSION_KEY = 'rulesSchemaVersion';
const RULES_SCHEMA_VERSION = 2;

/**
 * Load merged rule list from storage on first access.
 * Falls back to built-ins if storage is unavailable.
 */
async function getRules() {
  if (_cachedRules) return _cachedRules;
  try {
    const data = await chrome.storage.local.get(['rules', RULES_SCHEMA_VERSION_KEY]);
    const schemaVersion = Number(data[RULES_SCHEMA_VERSION_KEY] || 0);
    const rules = data.rules;
    if (Array.isArray(rules) && rules.length === 0 && schemaVersion < RULES_SCHEMA_VERSION) {
      _cachedRules = mergeRules(undefined);
    } else {
      _cachedRules = mergeRules(rules);
    }
  } catch {
    _cachedRules = mergeRules(undefined);
  }
  return _cachedRules;
}

function getPrimaryImageSelector(rule) {
  if (rule?.imageStrategy?.includeSelectors?.length) {
    return rule.imageStrategy.includeSelectors[0] || null;
  }
  return rule?.imageSelector || null;
}

async function isLazyScrollEnabled() {
  try {
    const data = await chrome.storage.local.get(LAZY_SCROLL_KEY);
    return data[LAZY_SCROLL_KEY] !== false;
  } catch {
    return true;
  }
}

function dataUrlToByteArray(dataUrl) {
  const value = String(dataUrl || '');
  const idx = value.indexOf(',');
  if (idx < 0) return null;
  try {
    return Array.from(Uint8Array.from(atob(value.slice(idx + 1)), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

function getImageCandidateSources(img) {
  const values = [
    resolveImageSrc(img),
    img?.currentSrc || '',
    img?.src || '',
  ];
  return values
    .map((value) => String(value || '').trim())
    .filter(Boolean);
}

function captureRenderedImageBytes(src) {
  const targetSrc = String(src || '').trim();
  if (!targetSrc) return null;

  if (targetSrc.startsWith('data:')) {
    const bytes = dataUrlToByteArray(targetSrc);
    if (!bytes || bytes.length === 0) return null;
    const mime = targetSrc.split(',')[0].split(';')[0].slice(5) || 'application/octet-stream';
    return {
      bytes,
      mimeType: mime,
      source: 'data-url',
    };
  }

  const images = typeof document !== 'undefined' && document.querySelectorAll
    ? document.querySelectorAll('img')
    : [];

  for (const img of images) {
    const candidates = getImageCandidateSources(img);
    if (!candidates.includes(targetSrc)) continue;
    if (!img.complete || Number(img.naturalWidth) <= 0 || Number(img.naturalHeight) <= 0) continue;

    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      ctx.drawImage(img, 0, 0);
      const pngDataUrl = canvas.toDataURL('image/png');
      const bytes = dataUrlToByteArray(pngDataUrl);
      if (!bytes || bytes.length === 0) continue;
      return {
        bytes,
        mimeType: 'image/png',
        source: 'canvas',
      };
    } catch {
      continue;
    }
  }

  return null;
}

function captureImageBytesBatch(images) {
  const list = Array.isArray(images) ? images : [];
  const assets = [];
  for (const entry of list) {
    const index = Number(entry?.index);
    if (!Number.isFinite(index) || index < 0) continue;
    const captured = captureRenderedImageBytes(entry?.src);
    if (!captured) continue;
    assets.push({
      index,
      bytes: captured.bytes,
      mimeType: captured.mimeType,
      source: captured.source,
    });
  }
  return { ok: true, assets };
}

// ---------------------------------------------------------------------------
// Message handler
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'EXTRACT') {
    handleExtract(msg).then(sendResponse).catch(err => {
      sendResponse({ error: err.message || String(err) });
    });
    return true; // keep message channel open for async response
  }

  if (msg.type === 'PING') {
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'FETCH_BLOB') {
    // Service worker asks content script to fetch a cookie-gated image
    fetchAsBuffer(msg.url).then(result => {
      if (!result) { sendResponse({ error: 'fetch failed' }); return; }
      // ArrayBuffer can't cross the message boundary directly — send as Array
      sendResponse({
        bytes: Array.from(new Uint8Array(result.buffer)),
        mimeType: result.mimeType,
      });
    });
    return true;
  }

  if (msg.type === 'CAPTURE_IMAGE_BYTES') {
    try {
      sendResponse(captureImageBytesBatch(msg.images));
    } catch {
      sendResponse({ ok: true, assets: [] });
    }
    return true;
  }
});

// ---------------------------------------------------------------------------
// Extraction handler
// ---------------------------------------------------------------------------

async function handleExtract(msg) {
  const rules = await getRules();
  const url = location.href;

  // Find matching rule
  const rule = matchRule(url, rules);
  if (!rule) {
    return { error: `No rule matches URL: ${url}` };
  }

  // Wait for the content element to appear (lazy/SPA pages)
  await waitForContent(rule, msg.timeoutMs || 5000);

  // For comic pages, scroll top-to-bottom so IntersectionObserver / scroll-based
  // lazy loaders fire for every image before we read img.src.
  // Pass the imageSelector so triggerLazyLoad can also scroll any custom
  // scrollable container the reader uses (not all readers scroll via window).
  if (rule.type === 'comic') {
    const lazyScrollEnabled = await isLazyScrollEnabled();
    const primaryImageSelector = getPrimaryImageSelector(rule);
    if (lazyScrollEnabled) {
      if (msg.autoScrollIfNeeded === true) {
        const readiness = summarizeComicImageReadiness(rule);
        if (readiness.pendingCount > 0) {
          await triggerLazyLoad(primaryImageSelector);
        }
      } else {
        await triggerLazyLoad(primaryImageSelector);
      }
    } else if (msg.waitForImages === true) {
      await waitForComicImagesReady(rule, {
        maxWaitMs: msg.imageReadyMaxWaitMs,
        settleMs: msg.imageReadySettleMs,
      });
    }
  }

  // Extract title
  const title = extractTitle(rule);

  // Extract content
  const payload = await extractContent(rule, { title });
  payload.numbering = extractNumbering(rule, {
    title,
    url,
    doc: typeof document !== 'undefined' ? document : null,
  });

  if (msg.includeMarkdown && payload.textHtml) {
    payload.markdownBody = htmlToMarkdown(payload.textHtml);
    delete payload.textHtml;
  }

  // Derive folder slug
  payload.slug = urlToSlug(url, rule);

  return { ok: true, payload };
}

// ---------------------------------------------------------------------------
// Storage change listener (invalidate rule cache when options page saves)
// ---------------------------------------------------------------------------

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rules) {
    _cachedRules = null;
  }
});
