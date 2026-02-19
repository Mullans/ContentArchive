# Plan: Download All — Progress Bar

## Context

"Download All (One Zip)" currently disables the button and shows "Downloading…" with no
further feedback while the service worker fetches images for every queued item, assembles
a zip, and triggers a browser download. For queues with many items or large images this
can take many seconds with no indication of progress.

The goal is a progress bar beneath the button that fills as each queue item is assembled
into the zip, with the button label updating to show "Processing N / M…" → "Compressing…"
→ "Downloading…".

---

## Why progress is possible

The bottleneck is per-item image fetching inside `archiveQueueAsMonolithZip()` (one
`await imageToBytes()` call per image per item). Each item completion is a natural
progress tick. The final `fflate.zipSync()` call is synchronous and fast (level 0 = store
mode, no actual compression), so no sub-zip granularity is needed.

---

## Messaging approach: `chrome.runtime.connect()` port

`chrome.runtime.sendMessage` is request/response only — it cannot deliver intermediate
messages. A **persistent port** (`chrome.runtime.connect`) supports bidirectional
messaging on a live channel:

- `options.js` opens a named port (`'queue-download'`) before starting the operation.
- The service worker receives it via `chrome.runtime.onConnect`.
- As each item is assembled, the service worker posts a `PROGRESS` message through the port.
- `options.js` updates the progress bar and button label on each message.
- The service worker posts `DONE` or `ERROR` when finished; the port is then disconnected.

The existing `chrome.runtime.onMessage` handler for `ARCHIVE_QUEUE_MONOLITH_ZIP` is
**kept intact** (used by tests and any future programmatic callers).

---

## Progress message protocol (service worker → options page)

| `type`         | Fields                          | When sent                          |
|----------------|---------------------------------|------------------------------------|
| `PROGRESS`     | `current`, `total`              | After each item is fully assembled |
| `COMPRESSING`  | —                               | Before `fflate.zipSync()`          |
| `DOWNLOADING`  | —                               | Before `startDownload()`           |
| `DONE`         | `ok`, `archivedCount`, `isZip`, `fileCount` | On success          |
| `ERROR`        | `error` (string)                | On any thrown error or skipped     |

---

## Changes required

### 1. `options/options.html`

Add a `<progress>` element after `#btn-download-all`, inside `#queue-section`:

```html
<progress id="download-progress"
  style="display:none; width:100%; margin-top:8px;"
  value="0" max="1"></progress>
```

Shown when the operation starts, hidden on completion or error.

### 2. `options/options.js` — `downloadAll()` (lines 235–284)

Replace the `chrome.runtime.sendMessage` call with a port-based flow:

```
- Open port: chrome.runtime.connect({ name: 'queue-download' })
- Show progress bar, set max = items.length, value = 0
- Send items via port.postMessage({ type: 'ARCHIVE_QUEUE_MONOLITH_ZIP', items })
- In port.onMessage handler:
    PROGRESS  → update progressEl.value = msg.current;
                 btn.textContent = `Processing ${msg.current} / ${msg.total}…`
    COMPRESSING → btn.textContent = 'Compressing…'
    DOWNLOADING → btn.textContent = 'Downloading…'
    DONE      → run existing queue-cleanup logic (remove processed IDs, update badge)
                 reset button text + hide progress bar
    ERROR     → show alert, reset button, hide progress bar
- Handle port.onDisconnect (unexpected disconnect = treat as error)
```

`renderQueue()` already controls `progressEl.style.display` alongside the button at
line 140 — add a matching reset there so the bar is always hidden when the queue
is re-rendered.

### 3. `background/service-worker.js`

**a) Modify `archiveQueueAsMonolithZip(items)` signature** (line 366):

```javascript
async function archiveQueueAsMonolithZip(items, port = null)
```

Add three `port?.postMessage()` calls:

- After `archivedCount += 1` (line 424):
  `port?.postMessage({ type: 'PROGRESS', current: archivedCount, total: validTotal })`
  where `validTotal` = items pre-filtered for `payload.url && payload.slug` count.
- Before `fflate.zipSync()` (line 431):
  `port?.postMessage({ type: 'COMPRESSING' })`
- Before `startDownload()` (line 437):
  `port?.postMessage({ type: 'DOWNLOADING' })`

The function still returns its result object — the existing `onMessage` path is unaffected.

**b) Add `chrome.runtime.onConnect` listener** (after the existing `onMessage` block):

```javascript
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
```

`port.postMessage()` calls inside `archiveQueueAsMonolithZip` are wrapped in
`port?.postMessage(...)` so they silently no-op if the port disconnects mid-operation
(e.g. options page closed).

---

## Files changed

| File | Change |
|------|--------|
| `options/options.html` | Add `<progress id="download-progress">` after download-all button |
| `options/options.js` | Replace `sendMessage` with port in `downloadAll()`; add progress/bar wiring |
| `background/service-worker.js` | Add `port` param to `archiveQueueAsMonolithZip`; add `onConnect` listener |

---

## Verification

1. Queue 3+ items via auto-mode. Click "Download All (One Zip)".
2. Progress bar should appear and step forward once per item.
3. Button label should read "Processing 1 / 3…", "Processing 2 / 3…", then
   "Compressing…", "Downloading…", then reset to "Download All (One Zip)".
4. Progress bar should disappear after completion.
5. Queue should be cleared after successful download.
6. Run existing tests: `node --test tests/service-worker-download-completion.test.js` —
   must still pass (uses `onMessage` path, not the new port path).
