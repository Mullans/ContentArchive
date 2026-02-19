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

function buildFrontMatter({ url, title, capturedAt, type, images, ruleId, numbering }) {
  const lines = [
    '---',
    `url: ${url}`,
    `title: ${title.replace(/:/g, '&#58;')}`,
    `captured_at: ${capturedAt}`,
    `type: ${type}`,
    `rule_id: ${ruleId}`,
  ];
  if (numbering) {
    lines.push(`numbering: ${String(numbering).replace(/:/g, '&#58;')}`);
  }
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
const RULES_SCHEMA_VERSION_KEY = 'rulesSchemaVersion';
const RULES_SCHEMA_VERSION = 2;
const PENDING_MAP_KEY = 'pendingByTab'; // session storage: map of tabId → payload
const AUTO_MODE_KEY = 'autoMode';
const ARCHIVE_QUEUE_KEY = 'archiveQueue';
const AUTO_DOWNLOAD_KEY = 'autoDownloadEnabled';
const LAZY_SCROLL_KEY = 'lazyScrollEnabled';
const SKIP_FIRST_IMAGES_KEY = 'skipFirstImages';
const SKIP_LAST_IMAGES_KEY = 'skipLastImages';
const ARCHIVE_HISTORY_KEY = 'archiveHistory';
const DEBUG_AUTO_CAPTURE = false;
const INJECT_FILES = [
  '/shared/rules.js',
  '/shared/extractor.js',
  '/shared/turndown.js',
  '/shared/markdown.js',
  '/content/content.js',
];
const ASSET_DB_NAME = 'contentArchiveAssets';
const ASSET_STORE_NAME = 'queueImageAssets';

let assetDbPromise = null;
const inMemoryAssetStore = new Map();

let POLL_INTERVAL_MS = 3000;
let MAX_MONITOR_MS = 90000;
let MAX_ATTEMPTS = 30;
let REQUIRED_STABLE_HITS = 2;
let AUTO_IMAGE_READY_MAX_WAIT_MS = 12000;
let AUTO_IMAGE_READY_SETTLE_MS = 1200;

const autoCaptureMonitors = new Map();

// ---------------------------------------------------------------------------
// Utility: get merged rules from storage
// ---------------------------------------------------------------------------

async function getRules() {
  const data = await chrome.storage.local.get([RULES_KEY, RULES_SCHEMA_VERSION_KEY]);
  const schemaVersion = Number(data[RULES_SCHEMA_VERSION_KEY] || 0);
  const rules = data[RULES_KEY];
  if (Array.isArray(rules) && rules.length === 0 && schemaVersion < RULES_SCHEMA_VERSION) {
    return mergeRules(undefined);
  }
  return mergeRules(rules);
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

async function recordArchiveHistory(entry) {
  const data = await chrome.storage.local.get(ARCHIVE_HISTORY_KEY);
  const history = data[ARCHIVE_HISTORY_KEY] || [];
  history.push(entry);
  if (history.length > 1000) {
    history.splice(0, history.length - 1000);
  }
  await chrome.storage.local.set({ [ARCHIVE_HISTORY_KEY]: history });
}

async function getImageSkipConfig() {
  const data = await chrome.storage.local.get([SKIP_FIRST_IMAGES_KEY, SKIP_LAST_IMAGES_KEY]);
  const rawFirst = Number(data[SKIP_FIRST_IMAGES_KEY]);
  const rawLast = Number(data[SKIP_LAST_IMAGES_KEY]);
  return {
    skipFirst: Number.isFinite(rawFirst) ? Math.max(0, Math.floor(rawFirst)) : 0,
    skipLast: Number.isFinite(rawLast) ? Math.max(0, Math.floor(rawLast)) : 0,
  };
}

function applyImageSkips(images, cfg) {
  const list = Array.isArray(images) ? images : [];
  const skipFirst = cfg?.skipFirst || 0;
  const skipLast = cfg?.skipLast || 0;
  const start = Math.min(skipFirst, list.length);
  const end = Math.max(start, list.length - skipLast);
  return list.slice(start, end);
}

async function updateQueueBadge() {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const queue = data[ARCHIVE_QUEUE_KEY] || [];
  const text = queue.length > 0 ? String(queue.length) : '';
  await chrome.action.setBadgeText({ text });
  if (queue.length > 0) {
    await chrome.action.setBadgeBackgroundColor({ color: '#e44' });
  }
}

async function addToArchiveQueue(payload, tabId) {
  const item = {
    id: crypto.randomUUID(),
    queuedAt: new Date().toISOString(),
    domain: new URL(payload.url).hostname,
    title: payload.title || 'Untitled',
    url: payload.url,
    slug: payload.slug,
    ruleId: payload.ruleId,
    payload,
  };
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const queue = data[ARCHIVE_QUEUE_KEY] || [];
  queue.push(item);
  await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: queue });
  await updateQueueBadge();
  await captureQueueImageAssets(tabId, item.id, payload.images).catch(() => {});
}

async function startDownload(opts) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(opts, (id) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!id) {
        reject(new Error('Download did not start.'));
        return;
      }
      resolve(id);
    });
  });
}

async function waitForDownloadTerminalState(downloadId, timeoutMs) {
  const maxWaitMs = Number.isFinite(timeoutMs) ? Math.max(1000, Math.floor(timeoutMs)) : 120000;

  if (!chrome.downloads?.onChanged?.addListener) {
    return { ok: true };
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const done = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (chrome.downloads?.onChanged?.removeListener) {
        chrome.downloads.onChanged.removeListener(onChanged);
      }
      resolve(result);
    };

    const onChanged = (delta) => {
      if (!delta || delta.id !== downloadId) return;
      if (delta.state?.current === 'complete') {
        done({ ok: true });
        return;
      }
      if (delta.state?.current === 'interrupted') {
        done({
          ok: false,
          reason: delta.error?.current || 'download-interrupted',
        });
      }
    };

    chrome.downloads.onChanged.addListener(onChanged);
    timer = setTimeout(() => {
      done({ ok: false, reason: 'download-timeout' });
    }, maxWaitMs);
  });
}

async function ensureDownloadsCompleted(downloadIds) {
  for (const id of downloadIds) {
    const result = await waitForDownloadTerminalState(id);
    if (!result.ok) {
      const reason = String(result.reason || 'download-failed');
      if (reason.toLowerCase().includes('cancel')) {
        throw new Error('Download cancelled by user. Queue item was kept.');
      }
      throw new Error(`Download failed: ${reason}. Queue item was kept.`);
    }
  }
}

function bytesToBase64(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let binary = '';
  data.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
}

function dataUrlFromBytes(bytes, mimeType) {
  const mime = String(mimeType || 'application/octet-stream');
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

function dataUrlToBytes(dataUrl) {
  const value = String(dataUrl || '');
  const idx = value.indexOf(',');
  if (idx < 0) return null;
  try {
    return Uint8Array.from(atob(value.slice(idx + 1)), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function detectMimeTypeFromSrc(src) {
  const value = String(src || '');
  if (value.startsWith('data:')) {
    const mime = value.split(',')[0].split(';')[0].slice(5);
    return mime || 'application/octet-stream';
  }
  const lower = value.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.jpeg') || lower.endsWith('.jpg')) return 'image/jpeg';
  return 'application/octet-stream';
}

function supportsIndexedDb() {
  return typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.open === 'function';
}

function makeQueueAssetKey(queueItemId, imageIndex) {
  return `${String(queueItemId || '').trim()}::${Number(imageIndex)}`;
}

async function openAssetDb() {
  if (!supportsIndexedDb()) return null;
  if (assetDbPromise) return assetDbPromise;

  assetDbPromise = new Promise((resolve) => {
    let request;
    try {
      request = indexedDB.open(ASSET_DB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }

    request.onupgradeneeded = () => {
      try {
        const db = request.result;
        if (!db.objectStoreNames.contains(ASSET_STORE_NAME)) {
          const store = db.createObjectStore(ASSET_STORE_NAME, { keyPath: 'key' });
          store.createIndex('queueItemId', 'queueItemId', { unique: false });
        }
      } catch {
        // Ignore upgrade failures; caller will fall back to memory cache.
      }
    };
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });

  return assetDbPromise;
}

function idbRequestResult(request) {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

function normalizeAssetBytes(bytes) {
  if (!bytes) return null;
  if (bytes instanceof Uint8Array) return bytes;
  if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset || 0, bytes.byteLength || 0);
  }
  if (Array.isArray(bytes)) return new Uint8Array(bytes);
  if (typeof ArrayBuffer !== 'undefined' && bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (bytes.buffer && typeof bytes.byteLength === 'number') {
    try {
      return new Uint8Array(bytes.buffer, bytes.byteOffset || 0, bytes.byteLength);
    } catch {
      // Ignore unsupported buffer shapes.
    }
  }
  return null;
}

async function putQueueImageAsset(queueItemId, imageIndex, bytes, mimeType, source) {
  const id = String(queueItemId || '').trim();
  const idx = Number(imageIndex);
  const normalized = normalizeAssetBytes(bytes);
  if (!id || !Number.isFinite(idx) || idx < 0 || !normalized || normalized.length === 0) return false;

  const record = {
    key: makeQueueAssetKey(id, idx),
    queueItemId: id,
    imageIndex: idx,
    bytes: normalized,
    mimeType: String(mimeType || 'application/octet-stream'),
    source: String(source || 'captured'),
    capturedAt: Date.now(),
  };

  const db = await openAssetDb();
  if (!db) {
    inMemoryAssetStore.set(record.key, record);
    return true;
  }

  try {
    const tx = db.transaction(ASSET_STORE_NAME, 'readwrite');
    tx.objectStore(ASSET_STORE_NAME).put(record);
    await new Promise((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    return true;
  } catch {
    inMemoryAssetStore.set(record.key, record);
    return true;
  }
}

async function getQueueImageAsset(queueItemId, imageIndex) {
  const key = makeQueueAssetKey(queueItemId, imageIndex);
  if (inMemoryAssetStore.has(key)) {
    const hit = inMemoryAssetStore.get(key);
    return {
      ...hit,
      bytes: normalizeAssetBytes(hit?.bytes),
    };
  }

  const db = await openAssetDb();
  if (!db) return null;
  try {
    const tx = db.transaction(ASSET_STORE_NAME, 'readonly');
    const record = await idbRequestResult(tx.objectStore(ASSET_STORE_NAME).get(key));
    if (!record) return null;
    return {
      ...record,
      bytes: normalizeAssetBytes(record.bytes),
    };
  } catch {
    return null;
  }
}

async function deleteQueueImageAssets(queueItemId) {
  const id = String(queueItemId || '').trim();
  if (!id) return;

  const prefix = `${id}::`;
  for (const key of inMemoryAssetStore.keys()) {
    if (key.startsWith(prefix)) inMemoryAssetStore.delete(key);
  }

  const db = await openAssetDb();
  if (!db || typeof IDBKeyRange === 'undefined') return;
  try {
    const tx = db.transaction(ASSET_STORE_NAME, 'readwrite');
    const store = tx.objectStore(ASSET_STORE_NAME);
    const index = store.index('queueItemId');
    await new Promise((resolve) => {
      const request = index.openCursor(IDBKeyRange.only(id));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        store.delete(cursor.primaryKey);
        cursor.continue();
      };
      request.onerror = () => resolve();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore delete failures.
  }
}

async function deleteQueueImageAssetsByIds(ids) {
  for (const id of (Array.isArray(ids) ? ids : [])) {
    await deleteQueueImageAssets(String(id));
  }
}

async function captureQueueImageAssets(tabId, queueItemId, images) {
  if (!tabId || !queueItemId || !Array.isArray(images) || images.length === 0) return;
  if (!chrome.tabs?.sendMessage) return;

  const requestImages = images
    .map((img, index) => ({ index, src: String(img?.src || '') }))
    .filter((entry) => entry.src);
  if (!requestImages.length) return;

  let response;
  try {
    response = await chrome.tabs.sendMessage(tabId, {
      type: 'CAPTURE_IMAGE_BYTES',
      images: requestImages,
    });
  } catch {
    return;
  }

  const assets = Array.isArray(response?.assets) ? response.assets : [];
  for (const asset of assets) {
    const index = Number(asset?.index);
    const bytes = normalizeAssetBytes(asset?.bytes);
    if (!Number.isFinite(index) || index < 0 || !bytes || bytes.length === 0) continue;
    const fallbackSrc = requestImages[index]?.src || '';
    await putQueueImageAsset(
      queueItemId,
      index,
      bytes,
      asset?.mimeType || detectMimeTypeFromSrc(fallbackSrc),
      asset?.source || 'captured'
    );
  }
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
  const v = await getNextVersion(domain, slug);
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
async function resolveZipImageBytes(img, imageIndex, queueItemId) {
  const cached = queueItemId
    ? await getQueueImageAsset(queueItemId, imageIndex)
    : null;
  if (cached?.bytes?.length) {
    return {
      bytes: cached.bytes,
      mimeType: cached.mimeType || detectMimeTypeFromSrc(img?.src),
    };
  }

  const src = String(img?.src || '');
  if (!src) return null;
  if (src.startsWith('data:')) {
    const bytes = dataUrlToBytes(src);
    if (!bytes) return null;
    return { bytes, mimeType: detectMimeTypeFromSrc(src) };
  }

  const resp = await fetch(src);
  if (!resp.ok) return null;
  return {
    bytes: new Uint8Array(await resp.arrayBuffer()),
    mimeType: resp.headers?.get('content-type') || detectMimeTypeFromSrc(src),
  };
}

async function archiveAsZip(images, filenames, indexContent, slug, opts) {
  opts = opts || {};
  const queueItemId = opts.queueItemId ? String(opts.queueItemId) : '';
  const zipFiles = {};

  // Add index.md
  zipFiles[`${slug}/index.md`] = new TextEncoder().encode(indexContent);

  // Fetch and add each image
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const filename = filenames[i];
    try {
      const resolved = await resolveZipImageBytes(img, i, queueItemId);
      if (!resolved?.bytes) continue;
      zipFiles[`${slug}/${filename}`] = resolved.bytes;
    } catch {
      continue; // skip individual failures, don't abort
    }
  }

  // Build zip synchronously (level 0 = store, no compression for binary images)
  const zipped = fflate.zipSync(zipFiles, { level: 0 });

  // Convert to base64 data URL (URL.createObjectURL unavailable in MV3 service workers)
  return dataUrlFromBytes(zipped, 'application/zip');
}

async function archiveQueueAsMonolithZip(items, port = null) {
  const postPortMessage = (message) => {
    if (!port || typeof port.postMessage !== 'function') return;
    try {
      port.postMessage(message);
    } catch {
      // Port disconnected; ignore progress updates.
    }
  };

  const zipFiles = {};
  const rules = await getRules();
  const skipCfg = await getImageSkipConfig();
  const now = new Date().toISOString();
  const folderUseCount = new Map();
  const processedIds = [];

  let archivedCount = 0;
  const validTotal = (items || []).filter(item => item?.payload?.url && item?.payload?.slug).length;

  for (const item of (items || [])) {
    const payload = { ...(item?.payload || {}) };
    if (!payload.url || !payload.slug) continue;

    const rule = rules.find(r => r.id === payload.ruleId) || {};
    const domain = item?.domain || rule.domain || new URL(payload.url).hostname;

    const keptImages = applyImageSkips(payload.images || [], skipCfg);
    if (keptImages.length === 0 && !payload.markdownBody) continue;

    const filenames = assignImageFilenames(keptImages);
    const frontMatter = buildFrontMatter({
      url: payload.url,
      title: payload.title || 'Untitled',
      capturedAt: now,
      type: payload.type,
      images: filenames,
      ruleId: payload.ruleId,
      numbering: payload.numbering,
    });
    const indexContent = payload.markdownBody
      ? frontMatter + '\n\n' + payload.markdownBody
      : frontMatter;

    const baseFolder = `${domain}/${payload.slug}`;
    const seen = folderUseCount.get(baseFolder) || 0;
    folderUseCount.set(baseFolder, seen + 1);
    const folder = seen === 0 ? baseFolder : `${baseFolder}__${seen + 1}`;

    zipFiles[`${folder}/index.md`] = new TextEncoder().encode(indexContent);

    for (let i = 0; i < keptImages.length; i++) {
      const resolved = await resolveZipImageBytes(
        keptImages[i],
        i,
        item?.id ? String(item.id) : ''
      ).catch(() => null);
      if (!resolved?.bytes) continue;
      zipFiles[`${folder}/${filenames[i]}`] = resolved.bytes;
    }

    if (rule.trackVisits) await markVisited(payload.url);
    await recordArchiveHistory({
      archivedAt: now,
      mode: 'queue-batch',
      url: payload.url,
      title: payload.title || 'Untitled',
      domain,
      slug: payload.slug,
      ruleId: payload.ruleId,
      isZip: true,
      fileCount: 1,
    });
    archivedCount += 1;
    if (item?.id) processedIds.push(String(item.id));
    postPortMessage({ type: 'PROGRESS', current: archivedCount, total: validTotal });
  }

  if (archivedCount === 0) {
    return { skipped: true, reason: 'no-queue-items-archived' };
  }

  postPortMessage({ type: 'COMPRESSING' });
  const zipped = fflate.zipSync(zipFiles, { level: 0 });
  const zipUrl = dataUrlFromBytes(zipped, 'application/zip');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  postPortMessage({ type: 'DOWNLOADING' });
  const batchDownloadId = await startDownload({
    url: zipUrl,
    filename: `${BASE_DIR}/ContentArchive_batch_${stamp}.zip`,
    conflictAction: 'overwrite',
  });
  await ensureDownloadsCompleted([batchDownloadId]);
  await deleteQueueImageAssetsByIds(processedIds);

  return { ok: true, archivedCount, isZip: true, fileCount: 1, processedIds };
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

  // Apply image skip settings, then assign image filenames
  const skipCfg = await getImageSkipConfig();
  const keptImages = applyImageSkips(images || [], skipCfg);

  if (keptImages.length === 0 && !markdownBody) {
    return {
      skipped: true,
      reason: 'no-content-after-skip',
    };
  }

  const filenames = assignImageFilenames(keptImages);

  // Build index.md content
  const frontMatter = buildFrontMatter({
      url, title: title || 'Untitled', capturedAt, type, images: filenames, ruleId, numbering: payload.numbering,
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
    const zipUrl = await archiveAsZip(keptImages, filenames, indexContent, slug, {
      queueItemId: opts.queueItemId,
    });
    const downloadId = await startDownload({
      url: zipUrl,
      filename: `${BASE_DIR}/${domain}/${slug}.zip`,
      conflictAction: 'overwrite',
    });
    await ensureDownloadsCompleted([downloadId]);
    fileCount = 1; // single zip
  } else {
    const downloadIds = [];

    // Download images
    for (let i = 0; i < keptImages.length; i++) {
      const img = keptImages[i];
      const filename = filenames[i];
      const path = imagePath(domain, slug, filename);
      const cached = opts.queueItemId
        ? await getQueueImageAsset(opts.queueItemId, i)
        : null;

      if (cached?.bytes?.length) {
        const mime = cached.mimeType || detectMimeTypeFromSrc(img?.src);
        downloadIds.push(await downloadDataUrl(dataUrlFromBytes(cached.bytes, mime), path));
      } else if (img.src.startsWith('data:')) {
        downloadIds.push(await downloadDataUrl(img.src, path));
      } else {
        downloadIds.push(await startDownload({ url: img.src, filename: path, conflictAction: 'overwrite' }));
      }
    }

    // Download index.md
    // URL.createObjectURL is unavailable in MV3 service workers; use a base64 data URL instead.
    const mdBytes = new TextEncoder().encode(indexContent);
    let mdBinary = '';
    mdBytes.forEach(b => mdBinary += String.fromCharCode(b));
    const mdUrl = 'data:text/markdown;base64,' + btoa(mdBinary);
    const mdPath = indexPath(domain, slug, version);

    downloadIds.push(await startDownload({ url: mdUrl, filename: mdPath, conflictAction: 'overwrite' }));

    await ensureDownloadsCompleted(downloadIds);
    fileCount = downloadIds.length;
  }

  // Mark as visited
  if (rule.trackVisits) await markVisited(url);

  await recordArchiveHistory({
    archivedAt: capturedAt,
    mode: opts.source || 'manual',
    url,
    title: title || 'Untitled',
    domain,
    slug,
    ruleId,
    isZip: !!payload.useZip,
    fileCount,
  });

  if (opts.queueItemId) {
    await deleteQueueImageAssets(opts.queueItemId);
  }

  return { ok: true, fileCount, isZip: !!payload.useZip };
}

// ---------------------------------------------------------------------------
// data: URL download helper
// ---------------------------------------------------------------------------

async function downloadDataUrl(dataUrl, filename) {
  return startDownload({ url: dataUrl, filename, conflictAction: 'overwrite' });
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

async function isAutoDownloadEnabled() {
  const data = await chrome.storage.local.get(AUTO_DOWNLOAD_KEY);
  return data[AUTO_DOWNLOAD_KEY] === true;
}

async function isLazyScrollEnabled() {
  const data = await chrome.storage.local.get(LAZY_SCROLL_KEY);
  return data[LAZY_SCROLL_KEY] !== false;
}

function shouldAutoArchiveUrl(url, rule) {
  const includes = Array.isArray(rule?.autoIncludePatterns) ? rule.autoIncludePatterns.filter(Boolean) : [];
  const excludes = Array.isArray(rule?.autoExcludePatterns) ? rule.autoExcludePatterns.filter(Boolean) : [];

  let pathTarget = '';
  try {
    const u = new URL(url);
    pathTarget = u.pathname + u.search;
  } catch {
    pathTarget = url;
  }

  const matchesPattern = (pattern) => {
    const target = pattern.includes('://') ? url : pathTarget;
    try {
      return globToRegExp(pattern).test(target);
    } catch {
      return false;
    }
  };

  if (excludes.some(matchesPattern)) return false;
  if (includes.length === 0) return true;
  return includes.some(matchesPattern);
}

function isInjectableUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function originPatternsForUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname;
    return [`http://${host}/*`, `https://${host}/*`];
  } catch {
    return [];
  }
}

async function hasHostPermissionForUrl(url) {
  if (!isInjectableUrl(url)) return false;
  if (!chrome.permissions?.contains) return true;
  try {
    return await chrome.permissions.contains({ origins: originPatternsForUrl(url) });
  } catch {
    return false;
  }
}

async function pingContentScript(tabId) {
  try {
    const resp = await chrome.tabs.sendMessage(tabId, { type: 'PING' });
    return !!resp?.ok;
  } catch {
    return false;
  }
}

async function ensureExtractionReady(tabId, url) {
  if (!isInjectableUrl(url)) return false;
  if (await pingContentScript(tabId)) return true;

  if (!await hasHostPermissionForUrl(url)) return false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: INJECT_FILES,
    });
  } catch {
    return false;
  }

  return pingContentScript(tabId);
}

/**
 * Retry wrapper for content-script messaging.
 * Retries once after 1500 ms to handle the document_idle race condition
 * where tabs.onUpdated fires at 'complete' before the content script is ready.
 */
async function tryExtract(tabId, opts) {
  opts = opts || {};
  const msg = {
    type: 'EXTRACT',
    includeMarkdown: !!opts.includeMarkdown,
    waitForImages: !!opts.waitForImages,
    imageReadyMaxWaitMs: opts.imageReadyMaxWaitMs,
    imageReadySettleMs: opts.imageReadySettleMs,
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await chrome.tabs.sendMessage(tabId, msg);
      if (resp) return resp;
    } catch {
      if (attempt === 0) {
        const ready = await ensureExtractionReady(tabId, opts.url || '');
        if (!ready) return null;
        await new Promise(r => setTimeout(r, 200));
      }
    }
  }
  return null;
}

function getPayloadImageCount(payload) {
  return Array.isArray(payload?.images) ? payload.images.length : 0;
}

function payloadHasMeaningfulContent(payload) {
  if (!payload) return false;
  if (getPayloadImageCount(payload) > 0) return true;
  return Boolean(payload.textHtml || payload.markdownBody);
}

function logAutoCapture(...args) {
  if (!DEBUG_AUTO_CAPTURE) return;
  console.debug('[auto-capture]', ...args);
}

async function archiveOrQueueAutoPayload(payload, autoDownload, tabId) {
  if (!payload) return;
  if (autoDownload) {
    try {
      const archived = await archivePayload(payload, { source: 'auto' });
      if (archived?.ok || archived?.skipped) return;
    } catch {
      // Fall through to queue so user can retry.
    }
  }

  await addToArchiveQueue(payload, tabId);
}

function clearAutoCaptureMonitorForTab(tabId, reason) {
  const monitor = autoCaptureMonitors.get(tabId);
  if (!monitor) return;
  if (monitor.timerId) clearTimeout(monitor.timerId);
  autoCaptureMonitors.delete(tabId);
  logAutoCapture('monitor-stop', { tabId, url: monitor.url, reason });
}

async function completeAutoCaptureMonitor(tabId, payload, reason) {
  const monitor = autoCaptureMonitors.get(tabId);
  if (!monitor || monitor.completed) return;

  monitor.completed = true;
  if (monitor.timerId) clearTimeout(monitor.timerId);
  autoCaptureMonitors.delete(tabId);
  logAutoCapture('monitor-complete', {
    tabId,
    url: monitor.url,
    reason,
    attempts: monitor.attempts,
    imageCount: getPayloadImageCount(payload),
  });

  await archiveOrQueueAutoPayload(payload, monitor.autoDownload, tabId);
}

async function runAutoCaptureMonitorTick(tabId) {
  const monitor = autoCaptureMonitors.get(tabId);
  if (!monitor || monitor.completed) return;

  const elapsedMs = Date.now() - monitor.startedAt;
  if (monitor.attempts >= MAX_ATTEMPTS || elapsedMs >= MAX_MONITOR_MS) {
    if (payloadHasMeaningfulContent(monitor.lastPayload)) {
      await completeAutoCaptureMonitor(tabId, monitor.lastPayload, 'monitor-window-expired');
    } else {
      clearAutoCaptureMonitorForTab(tabId, 'monitor-window-expired-empty');
    }
    return;
  }

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    clearAutoCaptureMonitorForTab(tabId, 'tab-closed');
    return;
  }

  if (!tab || tab.url !== monitor.url) {
    clearAutoCaptureMonitorForTab(tabId, 'url-changed');
    return;
  }

  monitor.attempts += 1;

  const response = await tryExtract(tabId, {
    url: monitor.url,
    includeMarkdown: monitor.autoDownload,
    waitForImages: true,
    imageReadyMaxWaitMs: AUTO_IMAGE_READY_MAX_WAIT_MS,
    imageReadySettleMs: AUTO_IMAGE_READY_SETTLE_MS,
  });

  if (response?.payload) {
    monitor.lastPayload = response.payload;
    const count = getPayloadImageCount(response.payload);
    if (count > 0 && count === monitor.lastImageCount) {
      monitor.stableHits += 1;
    } else {
      monitor.stableHits = 0;
    }
    monitor.lastImageCount = count;

    logAutoCapture('monitor-tick', {
      tabId,
      count,
      attempts: monitor.attempts,
      stableHits: monitor.stableHits,
    });

    if (monitor.stableHits >= REQUIRED_STABLE_HITS) {
      await completeAutoCaptureMonitor(tabId, response.payload, 'stable-image-count');
      return;
    }
  }

  const latest = autoCaptureMonitors.get(tabId);
  if (!latest || latest.completed) return;
  latest.timerId = setTimeout(() => {
    runAutoCaptureMonitorTick(tabId).catch(() => {
      clearAutoCaptureMonitorForTab(tabId, 'tick-error');
    });
  }, POLL_INTERVAL_MS);
}

function startAutoCaptureMonitor(tabId, url, initialPayload, autoDownload) {
  const existing = autoCaptureMonitors.get(tabId);
  if (existing && existing.url === url) return;
  if (existing && existing.url !== url) clearAutoCaptureMonitorForTab(tabId, 'navigation-replaced');

  const initialCount = getPayloadImageCount(initialPayload);
  const monitor = {
    url,
    attempts: 0,
    lastImageCount: initialCount,
    stableHits: 0,
    startedAt: Date.now(),
    timerId: null,
    completed: false,
    autoDownload: !!autoDownload,
    lastPayload: initialPayload || null,
  };
  autoCaptureMonitors.set(tabId, monitor);
  logAutoCapture('monitor-start', { tabId, url, initialCount });

  monitor.timerId = setTimeout(() => {
    runAutoCaptureMonitorTick(tabId).catch(() => {
      clearAutoCaptureMonitorForTab(tabId, 'tick-error');
    });
  }, POLL_INTERVAL_MS);
}

function __setAutoCaptureMonitorConfig(config) {
  if (!config) return;
  if (Number.isFinite(config.pollIntervalMs)) POLL_INTERVAL_MS = Math.max(1, config.pollIntervalMs);
  if (Number.isFinite(config.maxMonitorMs)) MAX_MONITOR_MS = Math.max(1, config.maxMonitorMs);
  if (Number.isFinite(config.maxAttempts)) MAX_ATTEMPTS = Math.max(1, Math.floor(config.maxAttempts));
  if (Number.isFinite(config.requiredStableHits)) {
    REQUIRED_STABLE_HITS = Math.max(1, Math.floor(config.requiredStableHits));
  }
  if (Number.isFinite(config.imageReadyMaxWaitMs)) {
    AUTO_IMAGE_READY_MAX_WAIT_MS = Math.max(0, Math.floor(config.imageReadyMaxWaitMs));
  }
  if (Number.isFinite(config.imageReadySettleMs)) {
    AUTO_IMAGE_READY_SETTLE_MS = Math.max(0, Math.floor(config.imageReadySettleMs));
  }
}

function __getAutoCaptureMonitors() {
  return autoCaptureMonitors;
}

function __clearAutoCaptureMonitorForTab(tabId) {
  clearAutoCaptureMonitorForTab(tabId, 'test-clear');
}

async function checkAutoArchive(url, tabId) {
  const existing = autoCaptureMonitors.get(tabId);
  if (existing && existing.url !== url) {
    clearAutoCaptureMonitorForTab(tabId, 'url-changed-before-check');
  }
  if (existing && existing.url === url) {
    return;
  }

  if (!await isAutoModeEnabled()) return;

  const rules = await getRules();
  const rule = matchRule(url, rules);
  if (!rule || !rule.enabled) return;
  if (!shouldAutoArchiveUrl(url, rule)) return;

  // Skip if already visited (and not versionOnChange)
  if (rule.trackVisits && !rule.versionOnChange && await isVisited(url)) return;

  const autoDownload = await isAutoDownloadEnabled();
  const lazyScrollEnabled = await isLazyScrollEnabled();

  // Ask the content script to extract (with retry for race condition)
  const response = await tryExtract(tabId, {
    url,
    includeMarkdown: autoDownload,
    waitForImages: true,
    imageReadyMaxWaitMs: AUTO_IMAGE_READY_MAX_WAIT_MS,
    imageReadySettleMs: AUTO_IMAGE_READY_SETTLE_MS,
  });
  if (!response || response.error || !response.payload) return;

  const imageCount = getPayloadImageCount(response.payload);
  const shouldMonitor = (
    rule.type === 'comic' &&
    !lazyScrollEnabled &&
    imageCount === 0
  );

  if (shouldMonitor) {
    startAutoCaptureMonitor(tabId, url, response.payload, autoDownload);
    return;
  }

  await archiveOrQueueAutoPayload(response.payload, autoDownload, tabId);
}

chrome.runtime.onStartup.addListener(() => {
  updateQueueBadge().catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  updateQueueBadge().catch(() => {});
});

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
  clearAutoCaptureMonitorForTab(tabId, 'tab-removed');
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

  if (msg.type === 'ARCHIVE_QUEUE_MONOLITH_ZIP') {
    archiveQueueAsMonolithZip(msg.items || [])
      .then(sendResponse)
      .catch(err => sendResponse({ error: err.message || String(err) }));
    return true;
  }

  if (msg.type === 'DELETE_QUEUE_ASSETS') {
    deleteQueueImageAssets(msg.itemId)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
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
    chrome.storage.local.get([ARCHIVE_HISTORY_KEY, VISITED_KEY]).then(data => {
      const history = data[ARCHIVE_HISTORY_KEY] || [];
      if (history.length > 0) {
        sendResponse({ entries: history });
        return;
      }

      // Backward compatibility with older installations.
      const urls = data[VISITED_KEY] || [];
      const fallback = urls.map(url => ({ url, archivedAt: null }));
      sendResponse({ entries: fallback });
    });
    return true;
  }
});

if (chrome.runtime?.onConnect?.addListener) {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'queue-download') return;
    port.onMessage.addListener(async (msg) => {
      if (msg.type !== 'ARCHIVE_QUEUE_MONOLITH_ZIP') return;
      try {
        const result = await archiveQueueAsMonolithZip(msg.items || [], port);
        port.postMessage(
          result.skipped
            ? { type: 'ERROR', error: 'No queue items could be archived.' }
            : { type: 'DONE', ...result }
        );
      } catch (err) {
        try { port.postMessage({ type: 'ERROR', error: err.message || String(err) }); }
        catch { /* port already disconnected */ }
      }
    });
  });
}
