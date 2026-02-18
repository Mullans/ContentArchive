/**
 * options/options.js
 * Options page: auto-mode toggle, rule enable/disable, archive history.
 */

'use strict';

const AUTO_MODE_KEY = 'autoMode';
const RULES_KEY = 'rules';
const VISITED_KEY = 'visitedUrls';

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', async () => {
  await loadAutoMode();
  await loadRules();
  await loadHistory();

  document.getElementById('auto-mode-toggle').addEventListener('change', onAutoModeChange);
  document.getElementById('btn-save').addEventListener('click', saveSettings);
  document.getElementById('btn-clear-history').addEventListener('click', clearHistory);
});

// ---------------------------------------------------------------------------
// Auto mode
// ---------------------------------------------------------------------------

async function loadAutoMode() {
  const data = await chrome.storage.local.get(AUTO_MODE_KEY);
  document.getElementById('auto-mode-toggle').checked = data[AUTO_MODE_KEY] === true;
}

async function onAutoModeChange(e) {
  await chrome.storage.local.set({ [AUTO_MODE_KEY]: e.target.checked });
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

// In-memory overrides: { [ruleId]: { enabled: bool, titleOverride: string|null } }
let ruleOverrides = {};

async function loadRules() {
  const data = await chrome.storage.local.get(RULES_KEY);
  const storedRules = data[RULES_KEY] || [];
  const merged = mergeRules(storedRules);

  // Rebuild overrides map from stored values
  for (const r of storedRules) {
    ruleOverrides[r.id] = { enabled: r.enabled, titleOverride: r.titleOverride ?? null };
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
    info.innerHTML = `
      <div class="rule-label">${escHtml(rule.label)}</div>
      <div class="rule-meta">${escHtml(rule.domain)} · ${rule.type} · ${escHtml(rule.urlPattern)}</div>
    `;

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
  const data = await chrome.storage.local.get(VISITED_KEY);
  const urls = (data[VISITED_KEY] || []).slice().reverse(); // newest first
  const container = document.getElementById('history-list');

  if (urls.length === 0) {
    container.innerHTML = '<div class="empty-state">No pages archived yet.</div>';
    return;
  }

  container.innerHTML = '';
  for (const url of urls) {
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
  const data = await chrome.storage.local.get(VISITED_KEY);
  const urls = (data[VISITED_KEY] || []).filter(u => u !== url);
  await chrome.storage.local.set({ [VISITED_KEY]: urls });
  rowEl.remove();

  const container = document.getElementById('history-list');
  if (container.children.length === 0) {
    container.innerHTML = '<div class="empty-state">No pages archived yet.</div>';
  }
}

async function clearHistory() {
  if (!confirm('Clear all archive history? (This does not delete files from disk.)')) return;
  await chrome.storage.local.set({ [VISITED_KEY]: [] });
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
    return { id: rule.id, enabled: ov.enabled ?? rule.enabled, titleOverride: ov.titleOverride ?? null };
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

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
