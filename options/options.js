/**
 * options/options.js
 * Options page: auto-mode toggle, rule enable/disable, archive history.
 */

'use strict';

const AUTO_MODE_KEY = 'autoMode';
const AUTO_DOWNLOAD_KEY = 'autoDownloadEnabled';
const LAZY_SCROLL_KEY = 'lazyScrollEnabled';
const ZIP_DEFAULT_KEY = 'zipByDefault';
const SKIP_FIRST_IMAGES_KEY = 'skipFirstImages';
const SKIP_LAST_IMAGES_KEY = 'skipLastImages';
const RULES_KEY = 'rules';
const VISITED_KEY = 'visitedUrls';
const ARCHIVE_HISTORY_KEY = 'archiveHistory';
const ARCHIVE_QUEUE_KEY = 'archiveQueue';

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', async () => {
  await loadSettings();
  await loadQueue();
  await loadRules();
  await loadHistory();

  document.getElementById('auto-mode-toggle').addEventListener('change', onAutoModeChange);
  document.getElementById('auto-download-toggle').addEventListener('change', onAutoDownloadChange);
  document.getElementById('lazy-scroll-toggle').addEventListener('change', onLazyScrollChange);
  document.getElementById('zip-default-toggle').addEventListener('change', onZipDefaultChange);
  document.getElementById('skip-first-images').addEventListener('change', onSkipConfigChange);
  document.getElementById('skip-last-images').addEventListener('change', onSkipConfigChange);
  document.getElementById('btn-download-all').addEventListener('click', downloadAll);
  document.getElementById('btn-save').addEventListener('click', saveSettings);
  document.getElementById('btn-clear-history').addEventListener('click', clearHistory);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[ARCHIVE_QUEUE_KEY]) {
      renderQueue(changes[ARCHIVE_QUEUE_KEY].newValue || []);
    }
  });
});

// ---------------------------------------------------------------------------
// Auto mode
// ---------------------------------------------------------------------------

async function loadSettings() {
  const data = await chrome.storage.local.get([
    AUTO_MODE_KEY,
    AUTO_DOWNLOAD_KEY,
    LAZY_SCROLL_KEY,
    ZIP_DEFAULT_KEY,
    SKIP_FIRST_IMAGES_KEY,
    SKIP_LAST_IMAGES_KEY,
  ]);

  document.getElementById('auto-mode-toggle').checked = data[AUTO_MODE_KEY] === true;
  document.getElementById('auto-download-toggle').checked = data[AUTO_DOWNLOAD_KEY] === true;
  document.getElementById('lazy-scroll-toggle').checked = data[LAZY_SCROLL_KEY] !== false;
  document.getElementById('zip-default-toggle').checked = data[ZIP_DEFAULT_KEY] === true;
  document.getElementById('skip-first-images').value = sanitizeNonNegativeInt(data[SKIP_FIRST_IMAGES_KEY]);
  document.getElementById('skip-last-images').value = sanitizeNonNegativeInt(data[SKIP_LAST_IMAGES_KEY]);
}

async function onAutoModeChange(e) {
  await chrome.storage.local.set({ [AUTO_MODE_KEY]: e.target.checked });
}

async function onAutoDownloadChange(e) {
  await chrome.storage.local.set({ [AUTO_DOWNLOAD_KEY]: e.target.checked });
}

async function onLazyScrollChange(e) {
  await chrome.storage.local.set({ [LAZY_SCROLL_KEY]: e.target.checked });
}

async function onZipDefaultChange(e) {
  await chrome.storage.local.set({ [ZIP_DEFAULT_KEY]: e.target.checked });
}

async function onSkipConfigChange() {
  const skipFirst = sanitizeNonNegativeInt(document.getElementById('skip-first-images').value);
  const skipLast = sanitizeNonNegativeInt(document.getElementById('skip-last-images').value);

  document.getElementById('skip-first-images').value = skipFirst;
  document.getElementById('skip-last-images').value = skipLast;

  await chrome.storage.local.set({
    [SKIP_FIRST_IMAGES_KEY]: skipFirst,
    [SKIP_LAST_IMAGES_KEY]: skipLast,
  });
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

async function loadQueue() {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  renderQueue(data[ARCHIVE_QUEUE_KEY] || []);
}

function renderQueue(items) {
  const list = document.getElementById('queue-list');
  const empty = document.getElementById('queue-empty');
  const dlAll = document.getElementById('btn-download-all');
  const count = document.getElementById('queue-count');

  list.textContent = '';
  count.textContent = items.length ? `(${items.length})` : '';
  empty.style.display = items.length ? 'none' : 'block';
  dlAll.style.display = items.length ? 'block' : 'none';

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'queue-item';

    const info = document.createElement('div');
    info.className = 'queue-item-info';

    const domainEl = document.createElement('span');
    domainEl.className = 'queue-domain';
    domainEl.textContent = item.domain || '';

    const titleEl = document.createElement('span');
    titleEl.className = 'queue-title';
    titleEl.textContent = item.title || 'Untitled';

    const timeEl = document.createElement('span');
    timeEl.className = 'queue-time';
    timeEl.textContent = formatAge(item.queuedAt);

    info.appendChild(domainEl);
    info.appendChild(titleEl);
    info.appendChild(timeEl);

    const actions = document.createElement('div');
    actions.className = 'queue-item-actions';

    const dlBtn = document.createElement('button');
    dlBtn.className = 'btn-small btn-download';
    dlBtn.textContent = 'Download';
    dlBtn.addEventListener('click', () => downloadQueueItem(item.id, false, dlBtn));

    const zipBtn = document.createElement('button');
    zipBtn.className = 'btn-small btn-download';
    zipBtn.textContent = 'Download Zip';
    zipBtn.addEventListener('click', () => downloadQueueItem(item.id, true, zipBtn));

    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'btn-small';
    dismissBtn.textContent = '✕';
    dismissBtn.title = 'Dismiss without downloading';
    dismissBtn.addEventListener('click', () => dismissQueueItem(item.id));

    actions.appendChild(dlBtn);
    actions.appendChild(zipBtn);
    actions.appendChild(dismissBtn);

    row.appendChild(info);
    row.appendChild(actions);
    list.appendChild(row);
  }
}

async function downloadQueueItem(id, asZip, btn) {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const queue = data[ARCHIVE_QUEUE_KEY] || [];
  const item = queue.find(i => i.id === id);
  if (!item) return;

  if (btn) {
    btn.disabled = true;
    btn.textContent = '…';
  }

  const payload = { ...item.payload };
  if (payload.textHtml) {
    payload.markdownBody = htmlToMarkdown(payload.textHtml);
    delete payload.textHtml;
  }
  payload.useZip = !!asZip;

  const resp = await chrome.runtime.sendMessage({ type: 'ARCHIVE', payload, opts: {} });
  if (resp?.error) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = asZip ? 'Download Zip' : 'Download';
    }
    alert(`Download failed: ${resp.error}`);
    return;
  }

  const updated = queue.filter(i => i.id !== id);
  await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: updated });
  await chrome.action.setBadgeText({ text: updated.length > 0 ? String(updated.length) : '' });
}

async function dismissQueueItem(id) {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const updated = (data[ARCHIVE_QUEUE_KEY] || []).filter(i => i.id !== id);
  await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: updated });
  await chrome.action.setBadgeText({ text: updated.length > 0 ? String(updated.length) : '' });
}

async function downloadAll() {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const queue = data[ARCHIVE_QUEUE_KEY] || [];
  if (queue.length === 0) return;

  const items = queue.map(item => {
    const payload = { ...item.payload };
    if (payload.textHtml) {
      payload.markdownBody = htmlToMarkdown(payload.textHtml);
      delete payload.textHtml;
    }
    return {
      id: item.id,
      domain: item.domain,
      payload,
    };
  });

  const btn = document.getElementById('btn-download-all');
  btn.disabled = true;
  btn.textContent = 'Downloading…';

  const resp = await chrome.runtime.sendMessage({
    type: 'ARCHIVE_QUEUE_MONOLITH_ZIP',
    items,
  });

  if (resp?.error) {
    btn.disabled = false;
    btn.textContent = 'Download All (One Zip)';
    alert(`Download failed: ${resp.error}`);
    return;
  }

  if (!resp?.ok) {
    btn.disabled = false;
    btn.textContent = 'Download All (One Zip)';
    alert('No queue items could be downloaded.');
    return;
  }

  await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: [] });
  await chrome.action.setBadgeText({ text: '' });

  btn.disabled = false;
  btn.textContent = 'Download All (One Zip)';
}

function formatAge(iso) {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return 'unknown';
  const diff = Date.now() - time;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

// In-memory overrides: { [ruleId]: { enabled: bool, titleOverride: string|null, autoIncludePatterns: string[], autoExcludePatterns: string[] } }
let ruleOverrides = {};

async function loadRules() {
  const data = await chrome.storage.local.get(RULES_KEY);
  const storedRules = data[RULES_KEY] || [];
  const merged = mergeRules(storedRules);

  // Rebuild overrides map from stored values
  for (const r of storedRules) {
    ruleOverrides[r.id] = {
      enabled: r.enabled,
      titleOverride: r.titleOverride ?? null,
      autoIncludePatterns: Array.isArray(r.autoIncludePatterns) ? r.autoIncludePatterns.slice() : [],
      autoExcludePatterns: Array.isArray(r.autoExcludePatterns) ? r.autoExcludePatterns.slice() : [],
    };
  }

  renderRules(merged);
}

function renderRules(rules) {
  const list = document.getElementById('rules-list');
  list.innerHTML = '';

  for (const rule of rules) {
    const li = document.createElement('li');

    const info = document.createElement('div');
    info.className = 'rule-info';

    const ruleLabel = document.createElement('div');
    ruleLabel.className = 'rule-label';
    ruleLabel.textContent = rule.label;

    const ruleMeta = document.createElement('div');
    ruleMeta.className = 'rule-meta';
    ruleMeta.textContent = `${rule.domain} - ${rule.type} - ${rule.urlPattern}`;

    info.appendChild(ruleLabel);
    info.appendChild(ruleMeta);

    const filters = document.createElement('div');
    filters.className = 'rule-filters';

    const includeWrap = document.createElement('div');
    includeWrap.className = 'rule-filter';
    const includeTitle = document.createElement('div');
    includeTitle.className = 'rule-filter-title';
    includeTitle.textContent = 'Auto include patterns';
    const includeInput = document.createElement('textarea');
    includeInput.placeholder = '/chapter/*';
    includeInput.value = (rule.autoIncludePatterns || []).join('\n');
    includeInput.addEventListener('change', () => {
      ruleOverrides[rule.id] = ruleOverrides[rule.id] || {};
      ruleOverrides[rule.id].autoIncludePatterns = parsePatternLines(includeInput.value);
    });
    includeWrap.appendChild(includeTitle);
    includeWrap.appendChild(includeInput);

    const excludeWrap = document.createElement('div');
    excludeWrap.className = 'rule-filter';
    const excludeTitle = document.createElement('div');
    excludeTitle.className = 'rule-filter-title';
    excludeTitle.textContent = 'Auto exclude patterns';
    const excludeInput = document.createElement('textarea');
    excludeInput.placeholder = '/home*';
    excludeInput.value = (rule.autoExcludePatterns || []).join('\n');
    excludeInput.addEventListener('change', () => {
      ruleOverrides[rule.id] = ruleOverrides[rule.id] || {};
      ruleOverrides[rule.id].autoExcludePatterns = parsePatternLines(excludeInput.value);
    });
    excludeWrap.appendChild(excludeTitle);
    excludeWrap.appendChild(excludeInput);

    filters.appendChild(includeWrap);
    filters.appendChild(excludeWrap);
    info.appendChild(filters);

    // Enable/disable toggle
    const label = document.createElement('label');
    label.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = rule.enabled !== false;
    cb.dataset.ruleId = rule.id;
    cb.addEventListener('change', e => {
      ruleOverrides[rule.id] = ruleOverrides[rule.id] || {};
      ruleOverrides[rule.id].enabled = e.target.checked;
    });
    const track = document.createElement('div');
    track.className = 'switch-track';
    const thumb = document.createElement('div');
    thumb.className = 'switch-thumb';
    label.appendChild(cb);
    label.appendChild(track);
    label.appendChild(thumb);

    li.appendChild(info);
    li.appendChild(label);
    list.appendChild(li);
  }
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

async function loadHistory() {
  const data = await chrome.storage.local.get([ARCHIVE_HISTORY_KEY, VISITED_KEY]);
  const entries = (data[ARCHIVE_HISTORY_KEY] || []).slice().reverse(); // newest first
  const legacyUrls = (data[VISITED_KEY] || []).slice().reverse();
  const rows = entries.length > 0
    ? entries
    : legacyUrls.map(url => ({ url, archivedAt: null }));

  const container = document.getElementById('history-list');

  if (rows.length === 0) {
    container.innerHTML = '<div class="empty-state">No pages archived yet.</div>';
    return;
  }

  container.innerHTML = '';
  for (const entry of rows) {
    const url = typeof entry === 'string' ? entry : entry.url;
    const row = document.createElement('div');
    row.className = 'history-item';

    const link = document.createElement('a');
    link.className = 'history-url';
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = url;

    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn-small';
    removeBtn.textContent = '✕';
    removeBtn.title = 'Remove from history';
    removeBtn.addEventListener('click', () => removeFromHistory(url, row));

    row.appendChild(link);
    row.appendChild(removeBtn);
    container.appendChild(row);
  }
}

async function removeFromHistory(url, rowEl) {
  const data = await chrome.storage.local.get([ARCHIVE_HISTORY_KEY, VISITED_KEY]);
  const history = (data[ARCHIVE_HISTORY_KEY] || []).filter(entry => entry.url !== url);
  const urls = (data[VISITED_KEY] || []).filter(u => u !== url);
  await chrome.storage.local.set({
    [ARCHIVE_HISTORY_KEY]: history,
    [VISITED_KEY]: urls,
  });
  rowEl.remove();

  const container = document.getElementById('history-list');
  if (container.children.length === 0) {
    container.innerHTML = '<div class="empty-state">No pages archived yet.</div>';
  }
}

async function clearHistory() {
  if (!confirm('Clear all archive history? (This does not delete files from disk.)')) return;
  await chrome.storage.local.set({
    [ARCHIVE_HISTORY_KEY]: [],
    [VISITED_KEY]: [],
  });
  await loadHistory();
}

// ---------------------------------------------------------------------------
// Save settings
// ---------------------------------------------------------------------------

async function saveSettings() {
  // Merge overrides into the stored rules array
  const data = await chrome.storage.local.get(RULES_KEY);
  const stored = data[RULES_KEY] || [];

  // Apply ruleOverrides to stored rules (upsert by id)
  const updated = mergeRules(stored).map(rule => {
    const ov = ruleOverrides[rule.id];
    if (!ov) return null; // no override, don't persist (keep relying on builtin)
    return {
      id: rule.id,
      enabled: ov.enabled ?? rule.enabled,
      titleOverride: ov.titleOverride ?? null,
      autoIncludePatterns: Array.isArray(ov.autoIncludePatterns)
        ? ov.autoIncludePatterns
        : (rule.autoIncludePatterns || []),
      autoExcludePatterns: Array.isArray(ov.autoExcludePatterns)
        ? ov.autoExcludePatterns
        : (rule.autoExcludePatterns || []),
    };
  }).filter(Boolean);

  await chrome.storage.local.set({ [RULES_KEY]: updated });

  // Flash "Saved!" message
  const status = document.getElementById('save-status');
  status.classList.add('visible');
  setTimeout(() => status.classList.remove('visible'), 2000);
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

function sanitizeNonNegativeInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function parsePatternLines(raw) {
  return String(raw || '')
    .split(/[\n,]/)
    .map(s => s.trim())
    .filter(Boolean);
}
