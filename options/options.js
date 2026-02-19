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
const RULES_SCHEMA_VERSION_KEY = 'rulesSchemaVersion';
const RULES_SCHEMA_VERSION = 2;
const RULES_FOCUS_REQUEST_KEY = 'rulesFocusRequest';
const VISITED_KEY = 'visitedUrls';
const ARCHIVE_HISTORY_KEY = 'archiveHistory';
const ARCHIVE_QUEUE_KEY = 'archiveQueue';

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

function updateThemeButton() {
  const btn = document.getElementById('btn-theme-toggle');
  if (!btn) return;
  const isLight = document.documentElement.dataset.theme === 'light';
  btn.title = isLight ? 'Switch to dark mode' : 'Switch to light mode';
}

document.addEventListener('DOMContentLoaded', async () => {
  // Theme — theme-init.js already applied the saved theme to <html>; here we
  // just sync the button state and wire the toggle.
  updateThemeButton();
  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('caTheme', next);
    updateThemeButton();
  });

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
    if (area !== 'local') return;

    if (changes[ARCHIVE_QUEUE_KEY]) renderQueue(changes[ARCHIVE_QUEUE_KEY].newValue || []);
    if (changes[RULES_FOCUS_REQUEST_KEY]?.newValue) {
      void handleRulesFocusRequest(changes[RULES_FOCUS_REQUEST_KEY].newValue, true);
    }
  });

  await consumePendingRulesFocusRequest();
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
  const progressEl = document.getElementById('download-progress');
  if (progressEl) progressEl.style.display = 'none';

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

  const resp = await chrome.runtime.sendMessage({
    type: 'ARCHIVE',
    payload,
    opts: { queueItemId: id },
  });
  if (resp?.error) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = asZip ? 'Download Zip' : 'Download';
    }
    alert(`Download failed: ${resp.error}`);
    return;
  }

  const latest = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const updated = removeQueueItemsById(latest[ARCHIVE_QUEUE_KEY] || [], [id]);
  await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: updated });
  await chrome.action.setBadgeText({ text: updated.length > 0 ? String(updated.length) : '' });
}

async function dismissQueueItem(id) {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const updated = (data[ARCHIVE_QUEUE_KEY] || []).filter(i => i.id !== id);
  await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: updated });
  await chrome.action.setBadgeText({ text: updated.length > 0 ? String(updated.length) : '' });
  chrome.runtime.sendMessage({ type: 'DELETE_QUEUE_ASSETS', itemId: id }).catch(() => {});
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
  const progressEl = document.getElementById('download-progress');
  btn.disabled = true;
  btn.textContent = `Processing 0 / ${items.length}…`;
  progressEl.max = items.length;
  progressEl.value = 0;
  progressEl.style.display = 'block';

  const port = chrome.runtime.connect({ name: 'queue-download' });
  let settled = false;

  const resetUI = () => {
    btn.disabled = false;
    btn.textContent = 'Download All (One Zip)';
    progressEl.style.display = 'none';
  };

  port.onMessage.addListener(async (msg) => {
    if (msg.type === 'PROGRESS') {
      progressEl.value = msg.current;
      btn.textContent = `Processing ${msg.current} / ${msg.total}…`;
    } else if (msg.type === 'COMPRESSING') {
      btn.textContent = 'Compressing…';
    } else if (msg.type === 'DOWNLOADING') {
      btn.textContent = 'Downloading…';
    } else if (msg.type === 'DONE') {
      settled = true;
      if (!msg.ok) {
        resetUI();
        alert('No queue items could be downloaded.');
        port.disconnect();
        return;
      }
      const processedIds = Array.isArray(msg.processedIds)
        ? msg.processedIds.map((id) => String(id)).filter(Boolean)
        : items.map((item) => String(item.id)).filter(Boolean);
      const latest = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
      const updated = removeQueueItemsById(latest[ARCHIVE_QUEUE_KEY] || [], processedIds);
      await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: updated });
      await chrome.action.setBadgeText({ text: updated.length > 0 ? String(updated.length) : '' });
      resetUI();
      port.disconnect();
    } else if (msg.type === 'ERROR') {
      settled = true;
      resetUI();
      alert(`Download failed: ${msg.error}`);
      port.disconnect();
    }
  });

  port.onDisconnect.addListener(() => {
    if (btn.disabled) {
      resetUI();
      if (!settled) {
        alert('Download failed: Connection to background worker was interrupted.');
      }
    }
  });

  port.postMessage({ type: 'ARCHIVE_QUEUE_MONOLITH_ZIP', items });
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

let editableRules = [];
let expandedRuleIds = createExpandedRuleIds();

function createExpandedRuleIds() {
  return new Set();
}

function getRuleUiKey(rule, index) {
  if (rule?.id) return String(rule.id);
  return `idx:${index}`;
}

function toggleRuleExpanded(expandedSet, rule, index) {
  const key = getRuleUiKey(rule, index);
  if (expandedSet.has(key)) expandedSet.delete(key);
  else expandedSet.add(key);
}

function buildRuleViewModels(rules, expandedSet) {
  return (rules || []).map((rule, index) => ({
    id: rule?.id || `idx:${index}`,
    index,
    advancedVisible: expandedSet.has(getRuleUiKey(rule, index)),
  }));
}

async function loadRules() {
  const data = await chrome.storage.local.get([RULES_KEY, RULES_SCHEMA_VERSION_KEY]);
  const storedRules = data[RULES_KEY];
  const schemaVersion = Number(data[RULES_SCHEMA_VERSION_KEY] || 0);

  if (Array.isArray(storedRules) && storedRules.length === 0 && schemaVersion < RULES_SCHEMA_VERSION) {
    editableRules = mergeRules(undefined);
  } else {
    editableRules = mergeRules(storedRules);
  }

  renderRules(editableRules);

  const addBtn = document.getElementById('btn-add-rule');
  if (addBtn && !addBtn.dataset.bound) {
    addBtn.dataset.bound = '1';
    addBtn.addEventListener('click', addRuleFromActiveTab);
  }
}

function renderRules(rules) {
  const list = document.getElementById('rules-list');
  list.innerHTML = '';

  if (!rules.length) {
    const li = document.createElement('li');
    li.className = 'empty-state';
    li.textContent = 'No rules configured. Add one.';
    list.appendChild(li);
    return;
  }

  const viewModels = buildRuleViewModels(rules, expandedRuleIds);

  for (let index = 0; index < rules.length; index++) {
    const rule = rules[index];
    const view = viewModels[index];
    const li = document.createElement('li');
    li.className = rule.enabled !== false ? 'rule-card' : 'rule-card rule-card--disabled';
    li.dataset.ruleId = rule.id;

    const simpleRow = document.createElement('div');
    simpleRow.className = 'rule-simple-row';

    const order = document.createElement('span');
    order.className = 'rule-order';
    order.textContent = String(index + 1);
    simpleRow.appendChild(order);

    const simpleLabel = document.createElement('div');
    simpleLabel.className = 'rule-simple-label';
    simpleLabel.textContent = rule.label || rule.id || `Rule ${index + 1}`;
    simpleRow.appendChild(simpleLabel);

    const actions = document.createElement('div');
    actions.className = 'rule-actions';
    const upBtn = document.createElement('button');
    upBtn.className = 'btn-small';
    upBtn.textContent = '↑';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', () => moveRule(index, -1));
    const downBtn = document.createElement('button');
    downBtn.className = 'btn-small';
    downBtn.textContent = '↓';
    downBtn.disabled = index === rules.length - 1;
    downBtn.addEventListener('click', () => moveRule(index, 1));
    const dupBtn = document.createElement('button');
    dupBtn.className = 'btn-small';
    dupBtn.textContent = 'Duplicate';
    dupBtn.addEventListener('click', () => duplicateRule(index));
    const delBtn = document.createElement('button');
    delBtn.className = 'btn-small';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => removeRule(index));
    const advBtn = document.createElement('button');
    advBtn.className = 'btn-small';
    advBtn.textContent = view.advancedVisible ? 'Hide Advanced' : 'Advanced Options';
    advBtn.addEventListener('click', () => {
      toggleRuleExpanded(expandedRuleIds, rule, index);
      renderRules(editableRules);
    });
    const enableLabel = document.createElement('label');
    enableLabel.className = 'switch switch-sm';
    enableLabel.title = rule.enabled !== false ? 'Disable rule' : 'Enable rule';
    const enableInput = document.createElement('input');
    enableInput.type = 'checkbox';
    enableInput.checked = rule.enabled !== false;
    enableInput.addEventListener('change', () => {
      editableRules[index].enabled = enableInput.checked;
      li.classList.toggle('rule-card--disabled', !enableInput.checked);
      enableLabel.title = enableInput.checked ? 'Disable rule' : 'Enable rule';
    });
    const enableTrack = document.createElement('div');
    enableTrack.className = 'switch-track';
    const enableThumb = document.createElement('div');
    enableThumb.className = 'switch-thumb';
    enableLabel.appendChild(enableInput);
    enableLabel.appendChild(enableTrack);
    enableLabel.appendChild(enableThumb);

    actions.appendChild(upBtn);
    actions.appendChild(downBtn);
    actions.appendChild(dupBtn);
    actions.appendChild(delBtn);
    actions.appendChild(advBtn);
    actions.appendChild(enableLabel);
    simpleRow.appendChild(actions);

    const advanced = document.createElement('div');
    advanced.className = 'rule-advanced-panel';
    advanced.style.display = view.advancedVisible ? 'block' : 'none';

    const ruleMeta = document.createElement('div');
    ruleMeta.className = 'rule-meta';
    ruleMeta.textContent = `ID: ${rule.id}`;
    advanced.appendChild(ruleMeta);

    const fields = document.createElement('div');
    fields.className = 'rule-fields';

    fields.appendChild(makeField('Label', makeTextInput(rule.label || '', (v) => {
      editableRules[index].label = v;
      renderRules(editableRules);
    })));
    fields.appendChild(makeField('Domain', makeTextInput(rule.domain, (v) => {
      const prevDomain = editableRules[index].domain;
      maybeUpdateUrlPatternOnDomainEdit(editableRules[index], prevDomain, v);
    })));
    fields.appendChild(makeField('ID', makeTextInput(rule.id, (v) => {
      editableRules[index].id = v;
    })));
    fields.appendChild(makeField('URL Pattern', makeTextInput(rule.urlPattern, (v) => {
      editableRules[index].urlPattern = v;
    })));
    fields.appendChild(makeField('Type', makeSelect(['comic', 'text', 'mixed'], rule.type, (v) => {
      editableRules[index].type = v;
    })));
    fields.appendChild(makeField('Enabled', makeCheckbox(rule.enabled !== false, (v) => {
      editableRules[index].enabled = v;
    })));

    const imageInclude = makeTextarea((rule.imageStrategy?.includeSelectors || []).join('\n'), (v) => {
      editableRules[index].imageStrategy = editableRules[index].imageStrategy || {};
      editableRules[index].imageStrategy.includeSelectors = parsePatternLines(v);
    }, '#reader img');
    const imageExclude = makeTextarea((rule.imageStrategy?.excludeSelectors || []).join('\n'), (v) => {
      editableRules[index].imageStrategy = editableRules[index].imageStrategy || {};
      editableRules[index].imageStrategy.excludeSelectors = parsePatternLines(v);
    }, '.ad img');
    const textInclude = makeTextarea((rule.textStrategy?.includeSelectors || []).join('\n'), (v) => {
      editableRules[index].textStrategy = editableRules[index].textStrategy || {};
      editableRules[index].textStrategy.includeSelectors = parsePatternLines(v);
    }, '#chapter');
    const textExclude = makeTextarea((rule.textStrategy?.excludeSelectors || []).join('\n'), (v) => {
      editableRules[index].textStrategy = editableRules[index].textStrategy || {};
      editableRules[index].textStrategy.excludeSelectors = parsePatternLines(v);
    }, '.ads');

    const titlePreferred = makeSelect(['documentTitle', 'ogTitle', 'selector'], rule.titleStrategy?.preferred?.source || 'documentTitle', (v) => {
      editableRules[index].titleStrategy = editableRules[index].titleStrategy || {};
      editableRules[index].titleStrategy.preferred = editableRules[index].titleStrategy.preferred || {};
      editableRules[index].titleStrategy.preferred.source = v;
      if (v !== 'selector') editableRules[index].titleStrategy.preferred.selector = '';
    });
    const titlePreferredSelector = makeTextInput(rule.titleStrategy?.preferred?.selector || '', (v) => {
      editableRules[index].titleStrategy = editableRules[index].titleStrategy || {};
      editableRules[index].titleStrategy.preferred = editableRules[index].titleStrategy.preferred || {};
      editableRules[index].titleStrategy.preferred.selector = v;
    });
    const titleFallbacks = makeTextarea(formatTitleFallbacks(rule.titleStrategy?.fallbacks || []), (v) => {
      editableRules[index].titleStrategy = editableRules[index].titleStrategy || {};
      editableRules[index].titleStrategy.fallbacks = parseTitleFallbacks(v);
    }, 'ogTitle\nselector:h1');

    const numberingSource = makeSelect(['none', 'url', 'title', 'selector'], rule.numberingStrategy?.source || 'none', (v) => {
      editableRules[index].numberingStrategy = editableRules[index].numberingStrategy || {};
      editableRules[index].numberingStrategy.source = v;
      editableRules[index].numberingStrategy.enabled = v !== 'none';
    });
    const numberingSelector = makeTextInput(rule.numberingStrategy?.selector || '', (v) => {
      editableRules[index].numberingStrategy = editableRules[index].numberingStrategy || {};
      editableRules[index].numberingStrategy.selector = v;
    });
    const numberingRegex = makeTextInput(rule.numberingStrategy?.regex || '(\\d+)', (v) => {
      editableRules[index].numberingStrategy = editableRules[index].numberingStrategy || {};
      editableRules[index].numberingStrategy.regex = v;
    });
    const numberingCapture = makeNumberInput(rule.numberingStrategy?.captureGroup ?? 1, (v) => {
      editableRules[index].numberingStrategy = editableRules[index].numberingStrategy || {};
      editableRules[index].numberingStrategy.captureGroup = v;
    });

    const autoInclude = makeTextarea((rule.autoIncludePatterns || []).join('\n'), (v) => {
      editableRules[index].autoIncludePatterns = parsePatternLines(v);
    }, '/chapter/*');
    const autoExclude = makeTextarea((rule.autoExcludePatterns || []).join('\n'), (v) => {
      editableRules[index].autoExcludePatterns = parsePatternLines(v);
    }, '/home*');

    fields.appendChild(makeField('Image include selectors', imageInclude));
    fields.appendChild(makeField('Image exclude selectors', imageExclude));
    fields.appendChild(makeField('Text include selectors', textInclude));
    fields.appendChild(makeField('Text exclude selectors', textExclude));
    fields.appendChild(makeField('Title preferred source', titlePreferred));
    fields.appendChild(makeField('Title preferred selector', titlePreferredSelector));
    fields.appendChild(makeField('Title fallbacks', titleFallbacks));
    fields.appendChild(makeField('Numbering source', numberingSource));
    fields.appendChild(makeField('Numbering selector', numberingSelector));
    fields.appendChild(makeField('Numbering regex', numberingRegex));
    fields.appendChild(makeField('Numbering capture group', numberingCapture));
    fields.appendChild(makeField('Auto include patterns', autoInclude));
    fields.appendChild(makeField('Auto exclude patterns', autoExclude));
    advanced.appendChild(fields);

    li.appendChild(simpleRow);
    li.appendChild(advanced);
    list.appendChild(li);
  }
}

function applyFocusRequestToExpandedSet(rules, expandedSet, request) {
  const ruleId = String(request?.ruleId || '').trim();
  if (!ruleId) return false;

  const index = (rules || []).findIndex((rule) => String(rule?.id || '') === ruleId);
  if (index < 0) return false;

  expandedSet.add(getRuleUiKey(rules[index], index));
  return true;
}

function scrollRuleIntoView(ruleId) {
  const list = document.getElementById('rules-list');
  if (!list || !list.children) return;

  for (const child of list.children) {
    if (child?.dataset?.ruleId === ruleId && typeof child.scrollIntoView === 'function') {
      child.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
  }
}

async function handleRulesFocusRequest(request, removeAfterHandle) {
  const handled = applyFocusRequestToExpandedSet(editableRules, expandedRuleIds, request);
  if (!handled) return false;

  renderRules(editableRules);
  scrollRuleIntoView(String(request.ruleId));

  if (removeAfterHandle) {
    try {
      await chrome.storage.local.remove(RULES_FOCUS_REQUEST_KEY);
    } catch {
      // Ignore remove failures.
    }
  }

  return true;
}

async function consumePendingRulesFocusRequest() {
  let request = null;
  try {
    const data = await chrome.storage.local.get(RULES_FOCUS_REQUEST_KEY);
    request = data[RULES_FOCUS_REQUEST_KEY] || null;
  } catch {
    request = null;
  }

  if (!request) return false;
  return handleRulesFocusRequest(request, true);
}

function makeField(labelText, control) {
  const wrap = document.createElement('label');
  wrap.className = 'setting-field';
  const title = document.createElement('span');
  title.textContent = labelText;
  wrap.appendChild(title);
  wrap.appendChild(control);
  return wrap;
}

function makeTextInput(value, onInput) {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = value || '';
  input.addEventListener('input', () => onInput(input.value.trim()));
  return input;
}

function makeNumberInput(value, onInput) {
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '0';
  input.step = '1';
  input.value = Number.isFinite(Number(value)) ? String(Math.max(0, Math.floor(Number(value)))) : '1';
  input.addEventListener('input', () => {
    const n = Number(input.value);
    onInput(Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 1);
  });
  return input;
}

function makeSelect(options, value, onInput) {
  const select = document.createElement('select');
  for (const option of options) {
    const el = document.createElement('option');
    el.value = option;
    el.textContent = option;
    if (option === value) el.selected = true;
    select.appendChild(el);
  }
  select.addEventListener('change', () => onInput(select.value));
  return select;
}

function makeCheckbox(value, onInput) {
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = !!value;
  input.addEventListener('change', () => onInput(input.checked));
  return input;
}

function makeTextarea(value, onInput, placeholder) {
  const input = document.createElement('textarea');
  input.value = value || '';
  input.placeholder = placeholder || '';
  input.addEventListener('input', () => onInput(input.value));
  return input;
}

function formatTitleFallbacks(fallbacks) {
  return (Array.isArray(fallbacks) ? fallbacks : []).map((step) => {
    if (step?.source === 'selector') return `selector:${step.selector || ''}`;
    if (step?.source) return step.source;
    return '';
  }).filter(Boolean).join('\n');
}

function parseTitleFallbacks(raw) {
  return String(raw || '')
    .split(/\n/)
    .map(s => s.trim())
    .filter(Boolean)
    .map((line) => {
      if (line.startsWith('selector:')) return { source: 'selector', selector: line.slice('selector:'.length).trim() };
      if (line === 'documentTitle' || line === 'ogTitle') return { source: line, selector: '' };
      return null;
    })
    .filter(Boolean);
}

function moveRule(index, delta) {
  const target = index + delta;
  if (target < 0 || target >= editableRules.length) return;
  const next = editableRules.slice();
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  editableRules = next;
  renderRules(editableRules);
}

function normalizeDomain(value) {
  return String(value || '').trim().toLowerCase();
}

function defaultUrlPatternForDomain(domain) {
  const host = normalizeDomain(domain);
  return host ? `*://${host}/*` : '';
}

function maybeUpdateUrlPatternOnDomainEdit(rule, previousDomain, nextDomain) {
  const prevHost = normalizeDomain(previousDomain);
  const nextHost = normalizeDomain(nextDomain);

  rule.domain = nextHost;

  const currentPattern = String(rule.urlPattern || '').trim();
  const previousDefault = defaultUrlPatternForDomain(prevHost);
  const shouldAutoUpdate = !currentPattern || currentPattern === previousDefault;
  if (shouldAutoUpdate) {
    rule.urlPattern = defaultUrlPatternForDomain(nextHost);
  }
}

function removeQueueItemsById(queue, ids) {
  const list = Array.isArray(queue) ? queue : [];
  const idSet = new Set((Array.isArray(ids) ? ids : []).map((id) => String(id)));
  if (idSet.size === 0) return list.slice();
  return list.filter((item) => !idSet.has(String(item?.id || '')));
}

function buildDuplicateRuleId(rules, sourceId) {
  const taken = new Set((rules || []).map((rule) => String(rule?.id || '')));
  const base = String(sourceId || 'rule').trim() || 'rule';
  const first = `${base}-copy`;
  if (!taken.has(first)) return first;

  let n = 2;
  while (taken.has(`${first}-${n}`)) n += 1;
  return `${first}-${n}`;
}

function duplicateRuleInList(rules, index) {
  const list = Array.isArray(rules) ? rules.slice() : [];
  if (index < 0 || index >= list.length) return list;

  const source = list[index] || {};
  const copy = JSON.parse(JSON.stringify(source));
  copy.id = buildDuplicateRuleId(list, source.id);

  const sourceLabel = String(source.label || source.id || `Rule ${index + 1}`).trim() || `Rule ${index + 1}`;
  copy.label = `${sourceLabel} (Copy)`;

  list.splice(index + 1, 0, copy);
  return list;
}

function duplicateRule(index) {
  editableRules = duplicateRuleInList(editableRules, index);
  renderRules(editableRules);
}

function removeRule(index) {
  const key = getRuleUiKey(editableRules[index], index);
  expandedRuleIds.delete(key);
  editableRules = editableRules.filter((_, i) => i !== index);
  renderRules(editableRules);
}

async function addRuleFromActiveTab() {
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }
  const inferredUrl = tab?.url || '';
  editableRules.push(createDefaultRule(inferredUrl, 'comic'));
  renderRules(editableRules);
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
  const normalized = mergeRules(editableRules);
  await requestPermissionsForRules(normalized);
  await chrome.storage.local.set({
    [RULES_KEY]: normalized,
    [RULES_SCHEMA_VERSION_KEY]: RULES_SCHEMA_VERSION,
  });

  // Flash "Saved!" message
  const status = document.getElementById('save-status');
  status.classList.add('visible');
  setTimeout(() => status.classList.remove('visible'), 2000);
}

async function requestPermissionsForRules(rules) {
  if (!chrome.permissions?.request) return;
  const origins = [];
  const seen = new Set();
  for (const rule of rules) {
    if (!rule?.enabled || !rule?.domain) continue;
    const host = String(rule.domain).trim();
    if (!host) continue;
    const http = `http://${host}/*`;
    const https = `https://${host}/*`;
    if (!seen.has(http)) {
      seen.add(http);
      origins.push(http);
    }
    if (!seen.has(https)) {
      seen.add(https);
      origins.push(https);
    }
  }
  if (!origins.length) return;
  try {
    await chrome.permissions.request({ origins });
  } catch {
    // Ignore denial; manual scan can still work on active tab.
  }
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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createExpandedRuleIds,
    getRuleUiKey,
    toggleRuleExpanded,
    buildRuleViewModels,
    applyFocusRequestToExpandedSet,
    buildDuplicateRuleId,
    duplicateRuleInList,
    normalizeDomain,
    defaultUrlPatternForDomain,
    maybeUpdateUrlPatternOnDomainEdit,
    removeQueueItemsById,
  };
}
