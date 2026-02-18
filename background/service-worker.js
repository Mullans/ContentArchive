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
const PENDING_KEY = 'pendingPayload'; // stored in session for badge flow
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

  // Dedup check
  if (!opts.forceRearchive && rule.trackVisits && await isVisited(url)) {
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

  const downloads = [];

  // Download images
  for (let i = 0; i < (images || []).length; i++) {
    const img = images[i];
    const filename = filenames[i];
    const path = imagePath(domain, slug, filename);

    if (img.src.startsWith('data:')) {
      // data: URL — convert to blob and download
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

  // Mark as visited
  if (rule.trackVisits) await markVisited(url);

  // Clear badge if set
  await clearBadge();

  return { ok: true, fileCount: downloads.length };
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

async function checkAutoArchive(url, tabId) {
  if (!await isAutoModeEnabled()) return;

  const rules = await getRules();
  const rule = matchRule(url, rules);
  if (!rule || !rule.enabled) return;

  // Skip if already visited (and not versionOnChange)
  if (rule.trackVisits && !rule.versionOnChange && await isVisited(url)) return;

  // Ask the content script to extract
  let response;
  try {
    response = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT' });
  } catch {
    return; // content script not ready (e.g. non-matched tab)
  }

  if (!response || response.error || !response.payload) return;

  // Store pending payload in session storage; set badge
  await chrome.storage.session.set({ [PENDING_KEY]: response.payload });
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
    // Popup asks for any pending auto-mode payload
    chrome.storage.session.get(PENDING_KEY).then(data => {
      sendResponse({ payload: data[PENDING_KEY] || null });
    });
    return true;
  }

  if (msg.type === 'CLEAR_PENDING') {
    chrome.storage.session.remove(PENDING_KEY).then(() => sendResponse({ ok: true }));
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
