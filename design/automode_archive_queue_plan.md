# Plan: Auto-Mode Archive Queue + Options Page Download Panel

## Context

Auto-mode currently detects matched pages, stores a payload in session storage per-tab, and shows a badge so the user can open the popup to review and trigger a download — one page at a time. This is cumbersome for batch browsing: the user must open the popup after every navigation.

The new behavior: auto-mode silently captures pages into a **persistent archive queue** (`chrome.storage.local`). The user browses freely, then opens the **Options page** to review all accumulated items and download them individually or in bulk. The per-tab badge/popup flow for auto-mode is replaced by a global count badge reflecting queue depth.

---

## Files to Change

| File | Change |
|------|--------|
| `background/service-worker.js` | Add queue storage helpers, modify `checkAutoArchive`, remove per-tab badge from auto-mode, remove `clearBadge()` from `archivePayload` |
| `options/options.html` | Add "Archive Queue" section + styles + Turndown/markdown.js imports |
| `options/options.js` | Add queue load/render/download/dismiss logic + storage change listener |

No changes to `popup.js`, `popup.html`, `manifest.json`, or content scripts.

---

## Storage Schema Addition

```
chrome.storage.local['archiveQueue'] = [
  {
    id: string,            // crypto.randomUUID()
    queuedAt: ISO string,
    domain: string,        // new URL(url).hostname — for display only
    title: string,         // payload.title || 'Untitled'
    url: string,
    slug: string,
    ruleId: string,
    payload: {             // raw content-script payload (textHtml, not markdownBody)
      url, title, type, ruleId, images, textHtml, slug
    }
  },
  ...
]
```

---

## 1. `background/service-worker.js`

### 1a. New constant

```js
const ARCHIVE_QUEUE_KEY = 'archiveQueue';
```

### 1b. New helpers

```js
async function updateQueueBadge() {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const queue = data[ARCHIVE_QUEUE_KEY] || [];
  const text = queue.length > 0 ? String(queue.length) : '';
  await chrome.action.setBadgeText({ text });
  if (queue.length > 0) {
    await chrome.action.setBadgeBackgroundColor({ color: '#e44' });
  }
}

async function addToArchiveQueue(payload) {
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
}
```

### 1c. Modify `checkAutoArchive`

Replace the existing block that wrote to `pendingByTab` and called `setBadge(tabId)`:

```js
// OLD:
const data = await chrome.storage.session.get(PENDING_MAP_KEY);
const map = data[PENDING_MAP_KEY] || {};
map[tabId] = response.payload;
await chrome.storage.session.set({ [PENDING_MAP_KEY]: map });
await setBadge(tabId);

// NEW:
await addToArchiveQueue(response.payload);
```

### 1d. Remove `clearBadge()` from `archivePayload`

The badge now shows queue depth, not per-tab state. Remove the `await clearBadge()` call near the bottom of `archivePayload`. (The `clearBadge` function body can stay.)

---

## 2. `options/options.html`

### 2a. Add script imports (before existing scripts)

```html
<script src="/shared/turndown.js"></script>
<script src="/shared/markdown.js"></script>
```

### 2b. New "Archive Queue" section — insert **above** the Rules section

```html
<section id="queue-section">
  <h2>Archive Queue <span id="queue-count" style="font-weight:400; color:#666;"></span></h2>
  <div id="queue-list"></div>
  <div id="queue-empty" class="empty-state">No items queued. Enable auto mode and browse matched pages.</div>
  <button class="btn-primary" id="btn-download-all" style="display:none; margin-top:12px;">Download All</button>
</section>
```

### 2c. New CSS for queue items

```css
.queue-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 0;
  border-bottom: 1px solid #0a1628;
  gap: 8px;
}
.queue-item:last-child { border-bottom: none; }
.queue-item-info { flex: 1; overflow: hidden; }
.queue-domain { font-size: 11px; color: #666; }
.queue-title { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.queue-time { font-size: 11px; color: #555; }
.queue-item-actions { display: flex; gap: 6px; flex-shrink: 0; }
.btn-download { background: #e94560; color: white; }
.btn-download:hover { opacity: 0.85; }
.btn-download:disabled { opacity: 0.4; cursor: default; }
```

### 2d. Update auto-mode description text

Change `"matched pages trigger a review badge automatically"` to `"matched pages are added to the Archive Queue automatically"`.

---

## 3. `options/options.js`

### 3a. New constant

```js
const ARCHIVE_QUEUE_KEY = 'archiveQueue';
```

### 3b. Wire up on DOMContentLoaded

```js
await loadQueue();
document.getElementById('btn-download-all').addEventListener('click', downloadAll);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[ARCHIVE_QUEUE_KEY]) {
    renderQueue(changes[ARCHIVE_QUEUE_KEY].newValue || []);
  }
});
```

### 3c. `loadQueue()` + `renderQueue(items)`

Use DOM methods (textContent) for all user-controlled data to avoid XSS:

```js
async function loadQueue() {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  renderQueue(data[ARCHIVE_QUEUE_KEY] || []);
}

function renderQueue(items) {
  const list = document.getElementById('queue-list');
  const empty = document.getElementById('queue-empty');
  const dlAll = document.getElementById('btn-download-all');
  const count = document.getElementById('queue-count');

  list.textContent = '';  // safe clear
  count.textContent = items.length ? `(${items.length})` : '';
  empty.style.display = items.length ? 'none' : 'block';
  dlAll.style.display = items.length ? 'block' : 'none';

  for (const item of items) {
    // Build row via DOM API — no innerHTML for user data
    const row = document.createElement('div');
    row.className = 'queue-item';

    const info = document.createElement('div');
    info.className = 'queue-item-info';

    const domainEl = document.createElement('span');
    domainEl.className = 'queue-domain';
    domainEl.textContent = item.domain;

    const titleEl = document.createElement('span');
    titleEl.className = 'queue-title';
    titleEl.textContent = item.title;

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
    dlBtn.addEventListener('click', () => downloadQueueItem(item.id, dlBtn));

    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'btn-small';
    dismissBtn.textContent = '✕';
    dismissBtn.title = 'Dismiss without downloading';
    dismissBtn.addEventListener('click', () => dismissQueueItem(item.id));

    actions.appendChild(dlBtn);
    actions.appendChild(dismissBtn);

    row.appendChild(info);
    row.appendChild(actions);
    list.appendChild(row);
  }
}
```

### 3d. `downloadQueueItem(id, btn)`

```js
async function downloadQueueItem(id, btn) {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const queue = data[ARCHIVE_QUEUE_KEY] || [];
  const item = queue.find(i => i.id === id);
  if (!item) return;

  if (btn) { btn.disabled = true; btn.textContent = '…'; }

  // Convert textHtml → markdownBody (htmlToMarkdown from shared/markdown.js)
  const payload = { ...item.payload };
  if (payload.textHtml) {
    payload.markdownBody = htmlToMarkdown(payload.textHtml);
    delete payload.textHtml;
  }

  const resp = await chrome.runtime.sendMessage({ type: 'ARCHIVE', payload, opts: {} });

  if (resp?.error) {
    if (btn) { btn.disabled = false; btn.textContent = 'Download'; }
    alert(`Download failed: ${resp.error}`);
    return;
  }

  // Remove from queue and sync badge
  const updated = queue.filter(i => i.id !== id);
  await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: updated });
  chrome.action.setBadgeText({ text: updated.length > 0 ? String(updated.length) : '' });
}
```

### 3e. `dismissQueueItem(id)`

```js
async function dismissQueueItem(id) {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const updated = (data[ARCHIVE_QUEUE_KEY] || []).filter(i => i.id !== id);
  await chrome.storage.local.set({ [ARCHIVE_QUEUE_KEY]: updated });
  chrome.action.setBadgeText({ text: updated.length > 0 ? String(updated.length) : '' });
}
```

### 3f. `downloadAll()`

Download sequentially (not parallel) to avoid overwhelming the downloads API:

```js
async function downloadAll() {
  const data = await chrome.storage.local.get(ARCHIVE_QUEUE_KEY);
  const ids = (data[ARCHIVE_QUEUE_KEY] || []).map(i => i.id);
  const btn = document.getElementById('btn-download-all');
  btn.disabled = true;

  for (let i = 0; i < ids.length; i++) {
    btn.textContent = `Downloading ${i + 1} / ${ids.length}…`;
    await downloadQueueItem(ids[i], null);
  }

  btn.disabled = false;
  btn.textContent = 'Download All';
}
```

### 3g. `formatAge(isoString)` helper

```js
function formatAge(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}
```

---

## Behaviour After This Change

| Scenario | Before | After |
|----------|--------|-------|
| Auto-mode detects page | Stores to `pendingByTab` (session), sets per-tab `!` badge | Stores to `archiveQueue` (local), sets global count badge |
| User opens popup on auto-detected page | Shows review panel for that tab | Falls through to manual extraction (auto-mode capture is in the queue) |
| User opens options page | No queue panel | "Archive Queue" shows all queued items with Download / Dismiss |
| Badge | Per-tab `!` when a page was detected | Global count `N` of pending queue items |
| Manual popup archive | Unchanged | Unchanged |

---

## Verification

1. **Queue accumulates**: Enable auto mode, open 3 ArenaScan chapters → extension badge shows `3` → options page shows all 3 with domain + title.
2. **Download single**: Click Download for one item → download dialog → item removed from list → badge shows `2`.
3. **Download All**: Click "Download All" → items download sequentially, button shows progress, list empties.
4. **Dismiss**: Click ✕ on an item → removed without download, badge decrements.
5. **Badge persists**: Queue count persists across browser restarts (local storage vs session storage).
6. **Manual mode unaffected**: Open popup on a non-queued page → extracts and archives normally.
7. **Duplicate guard**: Revisiting an already-visited URL with `trackVisits=true` does not re-add to queue (existing `isVisited` check in `checkAutoArchive`).
