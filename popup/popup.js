/**
 * popup/popup.js
 * Manual trigger + review UI.
 *
 * Flow:
 *  1. On open, check for a pending auto-mode payload (badge flow).
 *  2. If none, send EXTRACT message to the active tab's content script.
 *  3. Show review UI: editable title, image thumbs with checkboxes, text preview.
 *  4. On "Archive" confirm, send ARCHIVE message to service worker.
 */

'use strict';

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------

const statusBar   = document.getElementById('status-bar');
const reviewPanel = document.getElementById('review-panel');
const titleInput  = document.getElementById('title-input');
const imageGrid   = document.getElementById('image-grid');
const imageSection = document.getElementById('image-section');
const imgCount    = document.getElementById('img-count');
const textSection = document.getElementById('text-section');
const textPreview = document.getElementById('text-preview');
const dupWarning  = document.getElementById('dup-warning');
const metaRow     = document.getElementById('meta-row');
const btnArchive  = document.getElementById('btn-archive');
const btnCancel   = document.getElementById('btn-cancel');
const btnForce    = document.getElementById('btn-force');
const optionsLink = document.getElementById('options-link');
const idleActions = document.getElementById('idle-actions');
const btnScan     = document.getElementById('btn-scan');
const btnCreateRule = document.getElementById('btn-create-rule');
const autoToggle  = document.getElementById('auto-toggle');

const AUTO_MODE_KEY = 'autoMode';
const ZIP_DEFAULT_KEY = 'zipByDefault';
const RULES_KEY = 'rules';
const RULES_SCHEMA_VERSION_KEY = 'rulesSchemaVersion';
const RULES_SCHEMA_VERSION = 2;
const RULES_FOCUS_REQUEST_KEY = 'rulesFocusRequest';
const INJECT_FILES = [
  '/shared/rules.js',
  '/shared/extractor.js',
  '/shared/turndown.js',
  '/shared/markdown.js',
  '/content/content.js',
];

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let currentPayload = null;
let selectedImages = new Set(); // indices of selected images
let activeTabId = null;
let zipByDefault = false;

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', init);

async function init() {
  optionsLink.addEventListener('click', e => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  btnCancel.addEventListener('click', () => window.close());
  btnArchive.addEventListener('click', () => doArchive(false));
  btnForce.addEventListener('click', () => doArchive(true));
  btnScan.addEventListener('click', extractCurrentPage);
  btnCreateRule.addEventListener('click', createRuleFromCurrentSite);
  autoToggle.addEventListener('change', onAutoModeChange);

  const settings = await chrome.storage.local.get([AUTO_MODE_KEY, ZIP_DEFAULT_KEY]);
  autoToggle.checked = settings[AUTO_MODE_KEY] === true;
  zipByDefault = settings[ZIP_DEFAULT_KEY] === true;

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[AUTO_MODE_KEY]) autoToggle.checked = changes[AUTO_MODE_KEY].newValue === true;
    if (changes[ZIP_DEFAULT_KEY]) zipByDefault = changes[ZIP_DEFAULT_KEY].newValue === true;
  });

  // Get active tab first (needed for tab-scoped pending lookup and manual extract)
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (err) {
    return setStatus(`Error: ${err.message}`, 'error');
  }
  if (!tab?.id) return setStatus('No active tab found.', 'error');
  activeTabId = tab.id;

  // Check for pending auto-mode payload for this tab
  const pendingResp = await chrome.runtime.sendMessage({ type: 'GET_PENDING', tabId: tab.id });
  if (pendingResp?.payload) {
    await chrome.runtime.sendMessage({ type: 'CLEAR_PENDING', tabId: tab.id });
    await showReview(pendingResp.payload);
    return;
  }

  setStatus('Ready. Click "Scan Current Page" to extract.');
}

async function onAutoModeChange(e) {
  await chrome.storage.local.set({ [AUTO_MODE_KEY]: e.target.checked });
}

function ensureUniqueRuleId(rules, baseId) {
  const taken = new Set((rules || []).map((r) => String(r?.id || '')));
  const fallback = String(baseId || 'rule').trim() || 'rule';
  if (!taken.has(fallback)) return fallback;
  let i = 2;
  while (taken.has(`${fallback}-${i}`)) i += 1;
  return `${fallback}-${i}`;
}

function buildRuleFocusRequest(ruleId) {
  return {
    ruleId: String(ruleId || '').trim(),
    requestedAt: Date.now(),
  };
}

async function createRuleFromCurrentSite() {
  if (!activeTabId) {
    return setStatus('No active tab found.', 'error');
  }

  btnCreateRule.disabled = true;
  btnScan.disabled = true;
  setStatus('Creating rule from current site…');

  try {
    const tab = await chrome.tabs.get(activeTabId);
    const data = await chrome.storage.local.get([RULES_KEY, RULES_SCHEMA_VERSION_KEY]);
    const storedRules = data[RULES_KEY];
    const schemaVersion = Number(data[RULES_SCHEMA_VERSION_KEY] || 0);

    let rules;
    if (Array.isArray(storedRules) && storedRules.length === 0 && schemaVersion < RULES_SCHEMA_VERSION) {
      rules = mergeRules(undefined);
    } else {
      rules = mergeRules(storedRules);
    }

    const newRule = createDefaultRule(tab?.url || '', 'comic');
    newRule.id = ensureUniqueRuleId(rules, newRule.id);
    rules.push(newRule);

    await chrome.storage.local.set({
      [RULES_KEY]: rules,
      [RULES_SCHEMA_VERSION_KEY]: RULES_SCHEMA_VERSION,
      [RULES_FOCUS_REQUEST_KEY]: buildRuleFocusRequest(newRule.id),
    });

    await chrome.runtime.openOptionsPage();
    window.close();
  } catch (err) {
    setStatus(`Could not create rule: ${err?.message || 'Unknown error'}`, 'error');
    btnCreateRule.disabled = false;
    btnScan.disabled = false;
  }
}

async function extractCurrentPage() {
  if (!activeTabId) {
    return setStatus('No active tab found.', 'error');
  }

  btnScan.disabled = true;
  setStatus('Extracting…');

  let response;
  try {
    response = await chrome.tabs.sendMessage(activeTabId, {
      type: 'EXTRACT',
      autoScrollIfNeeded: true,
    });
  } catch {
    const injected = await ensureContentScriptReady(activeTabId);
    if (!injected) {
      btnScan.disabled = false;
      return setStatus('Cannot access this page. Grant site access and try again.', 'error');
    }
    try {
      response = await chrome.tabs.sendMessage(activeTabId, {
        type: 'EXTRACT',
        autoScrollIfNeeded: true,
      });
    } catch {
      btnScan.disabled = false;
      return setStatus('Content script not ready. Reload the page and try again.', 'error');
    }
  }

  if (!response) {
    btnScan.disabled = false;
    return setStatus('No response from content script.', 'error');
  }
  if (response.error) {
    btnScan.disabled = false;
    return setStatus(`Error: ${response.error}`, 'error');
  }
  if (!response.payload) {
    btnScan.disabled = false;
    return setStatus('Nothing to archive on this page.', 'error');
  }

  await showReview(response.payload);
}

async function ensureContentScriptReady(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return false;
  }
  const url = tab?.url || '';
  if (!isInjectableUrl(url)) return false;

  if (await pingContentScript(tabId)) return true;

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: INJECT_FILES,
    });
    return await pingContentScript(tabId);
  } catch {
    const granted = await requestHostPermission(url);
    if (!granted) return false;
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: INJECT_FILES,
      });
      return await pingContentScript(tabId);
    } catch {
      return false;
    }
  }
}

function isInjectableUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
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

async function requestHostPermission(url) {
  if (!chrome.permissions?.request) return false;
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  try {
    return await chrome.permissions.request({
      origins: [`http://${host}/*`, `https://${host}/*`],
    });
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Review UI
// ---------------------------------------------------------------------------

async function showReview(payload) {
  currentPayload = payload;
  if (idleActions) idleActions.style.display = 'none';

  // Check for duplicate
  const visitedResp = await chrome.runtime.sendMessage({ type: 'IS_VISITED', url: payload.url });
  if (visitedResp?.visited) {
    dupWarning.style.display = 'block';
    btnForce.style.display = 'block';
  }

  // Title
  titleInput.value = payload.title || '';

  // Meta row — always show image count so 0 is visible as a diagnostic signal
  const parts = [];
  const imageCount = payload.images?.length ?? 0;
  parts.push(`${imageCount} image${imageCount !== 1 ? 's' : ''}`);
  if (payload.textHtml) {
    const wordCount = payload.textHtml.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
    parts.push(`${wordCount.toLocaleString()} words`);
  }
  parts.push(payload.ruleId || '');
  metaRow.innerHTML = parts.map(p => `<span>${p}</span>`).join(' · ');

  // Images
  if (payload.images?.length) {
    imageSection.style.display = 'block';
    imgCount.textContent = `(${payload.images.length})`;
    renderImageGrid(payload.images);
  } else {
    imageSection.style.display = 'none';
  }

  // Text preview
  if (payload.textHtml) {
    textSection.style.display = 'block';
    const md = htmlToMarkdown(payload.textHtml);
    textPreview.textContent = md.slice(0, 400) + (md.length > 400 ? '…' : '');
  } else {
    textSection.style.display = 'none';
  }

  statusBar.style.display = 'none';
  reviewPanel.style.display = 'block';
}

function renderImageGrid(images) {
  imageGrid.innerHTML = '';
  selectedImages = new Set(images.map((_, i) => i)); // all selected by default

  images.forEach((img, i) => {
    const thumb = document.createElement('div');
    thumb.className = 'img-thumb';
    thumb.dataset.idx = i;

    const imgEl = document.createElement('img');
    // Use a small thumbnail src — avoid loading large images in popup
    imgEl.src = img.src;
    imgEl.alt = img.alt || '';
    imgEl.loading = 'lazy';
    imgEl.onerror = () => { imgEl.style.display = 'none'; };

    const check = document.createElement('div');
    check.className = 'check-overlay';
    check.textContent = '✓';

    thumb.appendChild(imgEl);
    thumb.appendChild(check);
    imageGrid.appendChild(thumb);

    thumb.addEventListener('click', () => {
      if (selectedImages.has(i)) {
        selectedImages.delete(i);
        thumb.classList.add('deselected');
      } else {
        selectedImages.add(i);
        thumb.classList.remove('deselected');
      }
      updateArchiveButton();
    });
  });

  updateArchiveButton();
}

function updateArchiveButton() {
  const hasContent = selectedImages.size > 0 || (currentPayload?.textHtml);
  btnArchive.disabled = !hasContent;
}

// ---------------------------------------------------------------------------
// Archive action
// ---------------------------------------------------------------------------

async function doArchive(force) {
  if (!currentPayload) return;

  btnArchive.disabled = true;
  btnForce.disabled = true;
  setStatus('Archiving…');
  reviewPanel.style.display = 'none';
  statusBar.style.display = 'flex';

  // Apply user edits
  const payload = { ...currentPayload };
  payload.title = titleInput.value.trim() || payload.title;
  payload.useZip = zipByDefault;

  // Filter images to only selected
  if (payload.images) {
    payload.images = payload.images.filter((_, i) => selectedImages.has(i));
  }

  // Convert HTML → Markdown in the popup (full DOM available here).
  // The service worker has no guaranteed DOMParser access.
  if (payload.textHtml) {
    payload.markdownBody = htmlToMarkdown(payload.textHtml);
    delete payload.textHtml;
  }

  const response = await chrome.runtime.sendMessage({
    type: 'ARCHIVE',
    payload,
    opts: { forceRearchive: force },
  });

  if (response?.error) {
    return setStatus(`Archive failed: ${response.error}`, 'error');
  }

  if (response?.skipped) {
    return setStatus('Already archived. Use "Re-archive" to overwrite.', 'error');
  }

  const msg = response?.isZip
    ? 'Archived! (1 zip file)'
    : `Archived! (${response?.fileCount ?? '?'} files)`;
  setStatus(msg, 'success');
  setTimeout(() => window.close(), 1800);
}

// ---------------------------------------------------------------------------
// Status helper
// ---------------------------------------------------------------------------

function setStatus(msg, cls) {
  statusBar.textContent = msg;
  statusBar.className = cls || '';
  statusBar.style.display = 'flex';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ensureUniqueRuleId,
    buildRuleFocusRequest,
  };
}
