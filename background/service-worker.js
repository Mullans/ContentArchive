/**
 * background/service-worker.js
 * MV3 Service Worker — handles:
 *   - Message routing (popup ↔ content script coordination)
 *   - chrome.downloads orchestration (images + Markdown blob)
 *   - Visited URL tracking (dedup)
 *   - Auto-mode navigation detection
 *   - Badge notifications for pending payloads
 *
 * HTML→Markdown conversion happens in the popup (full DOM guaranteed).
 * The service worker receives a pre-converted markdownBody string.
 */

'use strict';

importScripts(
  '/shared/rules.js',
  '/shared/fflate.js',
);

// ---------------------------------------------------------------------------
// DOM-free markdown helpers (no Turndown / DOMParser dependency)
// ---------------------------------------------------------------------------

function guessExtension(src) {
  if (src.startsWith('data:')) {
    const mime = src.split(';')[0].split(':')[1] || '';
    return mime.split('/')[1] || 'png';
  }
  const path = src.split('?')[0];
  const ext = path.split('.').pop()?.toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp'].includes(ext)) {
    return ext === 'jpeg' ? 'jpg' : ext;
  }
  return 'jpg';
}

function assignImageFilenames(images) {
  const count = images.length;
  const padLen = count > 99 ? 3 : 2;
  return images.map((img, i) => String(i + 1).padStart(padLen, '0') + '.' + guessExtension(img.src));
}

function buildFrontMatter({ url, title, capturedAt, type, images, ruleId }) {
  const lines = [
    '---',
    `url: ${url}`,
    `title: ${title.replace(/:/g, '&#58;')}`,
    `captured_at: ${capturedAt}`,
    `type: ${type}`,
    `rule_id: ${ruleId}`,
  ];
  if (images && images.length > 0) {
    lines.push('images:');
    for (const img of images) lines.push(`  - ${img}`);
  }
  lines.push('---');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BASE_DIR = 'ContentArchive';
const VISITED_KEY = 'visitedUrls';
const RULES_KEY = 'rules';
const PENDING_MAP_KEY = 'pendingByTab'; // session storage: map of tabId → payload
const AUTO_MODE_KEY = 'autoMode';

// ---------------------------------------------------------------------------
// Utility: get merged rules from storage
// ---------------------------------------------------------------------------

async function getRules() {
  const data = await chrome.storage.local.get(RULES_KEY);
  return mergeRules(data[RULES_KEY] || []);
}

// ---------------------------------------------------------------------------
// Visited URL tracking
// ---------------------------------------------------------------------------

async function isVisited(url) {
  const data = await chrome.storage.local.get(VISITED_KEY);
  const set = data[VISITED_KEY] || [];
  return set.includes(url);
}

async function markVisited(url) {
  const data = await chrome.storage.local.get(VISITED_KEY);
  const set = new Set(data[VISITED_KEY] || []);
  set.add(url);
  await chrome.storage.local.set({ [VISITED_KEY]: Array.from(set) });
}

// ---------------------------------------------------------------------------
// File path helpers
// ---------------------------------------------------------------------------

/**
 * Build the download path for an image.
 * e.g. ContentArchive/arenascan.com/my-dad-225/01.jpg
 */
function imagePath(domain, slug, filename) {
  return `${BASE_DIR}/${domain}/${slug}/${filename}`;
}

/**
 * Build the download path for index.md (with optional version suffix).
 */
function indexPath(domain, slug, version) {
  const name = version > 1 ? `index_v${version}.md` : 'index.md';
  return `${BASE_DIR}/${domain}/${slug}/${name}`;
}

// ---------------------------------------------------------------------------
// Version detection (content hash comparison)
// ---------------------------------------------------------------------------

async function sha256(text) {
  const enc = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function getStoredHash(domain, slug) {
  const key = `hash:${domain}:${slug}`;
  const data = await chrome.storage.local.get(key);
  return data[key] || null;
}

async function setStoredHash(domain, slug, hash) {
  const key = `hash:${domain}:${slug}`;
  await chrome.storage.local.set({ [key]: hash });
}

async function getNextVersion(domain, slug) {
  const key = `ver:${domain}:${slug}`;
  const data = await chrome.storage.local.get(key);
  return (data[key] || 1) + 1;
}

async function bumpVersion(domain, slug) {
  const key = `ver:${domain}:${slug}`;
  const v = await getNextVersion(domain, slug) - 1 + 1; // current → next
  await chrome.storage.local.set({ [key]: v });
  return v;
}

// ---------------------------------------------------------------------------
// Zip archive helper
// ---------------------------------------------------------------------------

/**
 * Bundle index.md + images into a single .zip and return a data URL for download.
 * Uses fflate (UMD, loaded via importScripts), level 0 (store) for images.
 */
async function archiveAsZip(images, filenames, indexContent, slug) {
  const zipFiles = {};

  // Add index.md
  zipFiles[`${slug}/index.md`] = new TextEncoder().encode(indexContent);

  // Fetch and add each image
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const filename = filenames[i];
    try {
      let bytes;
      if (img.src.startsWith('data:')) {
        const b64 = img.src.split(',')[1];
        bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      } else {
        const resp = await fetch(img.src);
        if (!resp.ok) continue;
        bytes = new Uint8Array(await resp.arrayBuffer());
      }
      zipFiles[`${slug}/${filename}`] = bytes;
    } catch {
      continue; // skip individual failures, don't abort
    }
  }

  // Build zip synchronously (level 0 = store, no compression for binary images)
  const zipped = fflate.zipSync(zipFiles, { level: 0 });

  // Convert to base64 data URL (URL.createObjectURL unavailable in MV3 service workers)
  let binary = '';
  zipped.forEach(b => binary += String.fromCharCode(b));
  return 'data:application/zip;base64,' + btoa(binary);
}

// ---------------------------------------------------------------------------
// Archive execution
// ---------------------------------------------------------------------------

/**
 * Main archive function: build files and trigger downloads.
 * @param {object} payload - from content script
 * @param {object} opts - { forceRearchive: bool }
 */
async function archivePayload(payload, opts) {
  opts = opts || {};
  const { url, title, type, ruleId, images, markdownBody, slug } = payload;

  const rules = await getRules();
  const rule = rules.find(r => r.id === ruleId) || {};
  const domain = rule.domain || new URL(url).hostname;
  const capturedAt = new Date().toISOString();

  // Dedup check — skip if already visited, unless versionOnChange is enabled
  if (!opts.forceRearchive && rule.trackVisits && !rule.versionOnChange && await isVisited(url)) {
    return { skipped: true, reason: 'already-archived' };
  }

  // Assign image filenames
  const filenames = assignImageFilenames(images || []);

  // Build index.md content
  const frontMatter = buildFrontMatter({
    url, title: title || 'Untitled', capturedAt, type, images: filenames, ruleId,
  });
  const indexContent = markdownBody
    ? frontMatter + '\n\n' + markdownBody
    : frontMatter;

  // Version check (if versionOnChange)
  let version = 1;
  if (rule.versionOnChange) {
    const currentHash = await sha256(indexContent);
    const prevHash = await getStoredHash(domain, slug);
    if (prevHash && prevHash !== currentHash) {
      version = await bumpVersion(domain, slug);
    }
    await setStoredHash(domain, slug, currentHash);
  }

  // Download — zip bundle or individual files
  let fileCount;
  if (payload.useZip && typeof fflate !== 'undefined') {
    const zipUrl = await archiveAsZip(images || [], filenames, indexContent, slug);
    await new Promise((resolve, reject) => {
      chrome.downloads.download({
        url: zipUrl,
        filename: `${BASE_DIR}/${domain}/${slug}.zip`,
        conflictAction: 'overwrite',
      }, id => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(id);
      });
    });
    fileCount = 1; // single zip
  } else {
    const downloads = [];

    // Download images
    for (let i = 0; i < (images || []).length; i++) {
      const img = images[i];
      const filename = filenames[i];
      const path = imagePath(domain, slug, filename);

      if (img.src.startsWith('data:')) {
        downloads.push(downloadDataUrl(img.src, path));
      } else {
        downloads.push(new Promise((resolve, reject) => {
          chrome.downloads.download({ url: img.src, filename: path, conflictAction: 'overwrite' }, id => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(id);
          });
        }));
      }
    }

    // Download index.md
    // URL.createObjectURL is unavailable in MV3 service workers; use a base64 data URL instead.
    const mdBytes = new TextEncoder().encode(indexContent);
    let mdBinary = '';
    mdBytes.forEach(b => mdBinary += String.fromCharCode(b));
    const mdUrl = 'data:text/markdown;base64,' + btoa(mdBinary);
    const mdPath = indexPath(domain, slug, version);

    downloads.push(new Promise((resolve, reject) => {
      chrome.downloads.download({ url: mdUrl, filename: mdPath, conflictAction: 'overwrite' }, id => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(id);
      });
    }));

    await Promise.all(downloads);
    fileCount = downloads.length;
  }

  // Mark as visited
  if (rule.trackVisits) await markVisited(url);

  // Clear badge if set
  await clearBadge();

  return { ok: true, fileCount, isZip: !!payload.useZip };
}

// ---------------------------------------------------------------------------
// data: URL download helper
// ---------------------------------------------------------------------------

async function downloadDataUrl(dataUrl, filename) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url: dataUrl, filename, conflictAction: 'overwrite' }, id => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(id);
    });
  });
}

// ---------------------------------------------------------------------------
// Badge management
// ---------------------------------------------------------------------------

async function setBadge(tabId) {
  await chrome.action.setBadgeText({ text: '!', tabId });
  await chrome.action.setBadgeBackgroundColor({ color: '#e44', tabId });
}

async function clearBadge(tabId) {
  try {
    if (tabId) {
      await chrome.action.setBadgeText({ text: '', tabId });
    } else {
      // Clear all tabs (best effort)
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        chrome.action.setBadgeText({ text: '', tabId: tab.id }).catch(() => {});
      }
    }
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Auto-mode: navigation detection
// ---------------------------------------------------------------------------

async function isAutoModeEnabled() {
  const data = await chrome.storage.local.get(AUTO_MODE_KEY);
  return data[AUTO_MODE_KEY] === true;
}

/**
 * Retry wrapper for content-script messaging.
 * Retries once after 1500 ms to handle the document_idle race condition
 * where tabs.onUpdated fires at 'complete' before the content script is ready.
 */
async function tryExtract(tabId) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT' });
      if (resp) return resp;
    } catch {
      if (attempt === 0) await new Promise(r => setTimeout(r, 1500));
    }
  }
  return null;
}

async function checkAutoArchive(url, tabId) {
  if (!await isAutoModeEnabled()) return;

  const rules = await getRules();
  const rule = matchRule(url, rules);
  if (!rule || !rule.enabled) return;

  // Skip if already visited (and not versionOnChange)
  if (rule.trackVisits && !rule.versionOnChange && await isVisited(url)) return;

  // Ask the content script to extract (with retry for race condition)
  const response = await tryExtract(tabId);
  if (!response || response.error || !response.payload) return;

  // Store pending payload in tab-scoped session storage; set badge
  const data = await chrome.storage.session.get(PENDING_MAP_KEY);
  const map = data[PENDING_MAP_KEY] || {};
  map[tabId] = response.payload;
  await chrome.storage.session.set({ [PENDING_MAP_KEY]: map });
  await setBadge(tabId);
}

// Full page loads
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete' && tab.url) {
    checkAutoArchive(tab.url, tabId).catch(() => {});
  }
});

// SPA pushState / replaceState navigation
chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.url) {
    checkAutoArchive(details.url, details.tabId).catch(() => {});
  }
});

// Clean up session storage when a tab closes
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const data = await chrome.storage.session.get(PENDING_MAP_KEY);
  const map = data[PENDING_MAP_KEY] || {};
  if (map[tabId]) {
    delete map[tabId];
    await chrome.storage.session.set({ [PENDING_MAP_KEY]: map });
  }
});

// ---------------------------------------------------------------------------
// Message routing
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'ARCHIVE') {
    archivePayload(msg.payload, msg.opts || {})
      .then(sendResponse)
      .catch(err => sendResponse({ error: err.message || String(err) }));
    return true;
  }

  if (msg.type === 'GET_PENDING') {
    // Popup asks for its tab's pending auto-mode payload
    chrome.storage.session.get(PENDING_MAP_KEY).then(data => {
      const map = data[PENDING_MAP_KEY] || {};
      const payload = msg.tabId ? (map[msg.tabId] ?? null)
                                : (Object.values(map)[0] ?? null);
      sendResponse({ payload });
    });
    return true;
  }

  if (msg.type === 'CLEAR_PENDING') {
    chrome.storage.session.get(PENDING_MAP_KEY).then(async data => {
      const map = data[PENDING_MAP_KEY] || {};
      if (msg.tabId) delete map[msg.tabId];
      await chrome.storage.session.set({ [PENDING_MAP_KEY]: map });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'IS_VISITED') {
    isVisited(msg.url).then(visited => sendResponse({ visited }));
    return true;
  }

  if (msg.type === 'GET_HISTORY') {
    chrome.storage.local.get(VISITED_KEY).then(data => {
      sendResponse({ urls: data[VISITED_KEY] || [] });
    });
    return true;
  }
});
