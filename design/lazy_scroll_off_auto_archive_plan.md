# Design: Auto-Mode Reliability When Lazy Scroll Is Disabled

Date: 2026-02-18

## Problem Statement

When `autoMode` is enabled and `lazyScrollEnabled` is disabled, comic pages can be auto-archived before images are actually loaded. The current extraction runs at navigation-complete and reads image sources immediately. On many readers, image elements exist but still carry placeholders until the user scrolls naturally.

Result: auto-mode may queue/archive incomplete image sets (often zero images or partial pages).

## Goal

Ensure auto-mode still produces complete archives with `lazyScrollEnabled = false` by waiting for image readiness and dynamically retrying extraction as images load, without programmatic scrolling.

## Non-Goals

- Do not re-enable forced scrolling when the user turned it off.
- Do not change manual popup extraction UX.
- Do not require new permissions.

## Existing Relevant Flow

- `background/service-worker.js`
  - `checkAutoArchive(url, tabId)` triggers on navigation events.
  - Calls `tryExtract(tabId, ...)` once.
- `content/content.js`
  - `handleExtract(msg)` calls `waitForContent()`, optional `triggerLazyLoad()`, then `extractContent()`.
  - If lazy scroll is disabled, extraction currently proceeds immediately after `waitForContent()`.
- `shared/extractor.js`
  - `resolveImageSrc(img)` already rejects common placeholders.
  - `extractImages(rule)` collects images from selector and shadow roots.

## Proposed Solution (Hybrid)

Implement two complementary mechanisms:

1. In-content "image settle" wait before extraction when lazy scroll is off.
2. Background deferred re-poll loop for auto-mode to catch late image loads while user reads.

This combination handles both:

- pages where images load quickly after DOM readiness, and
- pages where images only load progressively as the user scrolls.

## Detailed Design

### A) `shared/extractor.js`: image readiness primitives

Add helper functions:

1. `isImgElementLoaded(img)`
   - Returns `true` when the image is likely fetch-complete:
     - `img.complete === true`
     - and (`img.naturalWidth > 0` or src is `data:`)
2. `countReadyComicImages(rule, root?)`
   - Query `rule.imageSelector`
   - For each `IMG`, call `resolveImageSrc(img)` and ensure non-placeholder
   - Count only those passing readiness checks
3. `waitForComicImagesReady(rule, opts?)`
   - Inputs:
     - `maxWaitMs` default `12000`
     - `settleMs` default `1200`
     - `minReadyCount` default `1`
   - Behavior:
     - Observe DOM mutations under `document.body`.
     - Attach `load` and `error` listeners to matching images (new + existing).
     - Recompute `readyCount` on mutations/load/error.
     - Resolve early when `readyCount >= minReadyCount` and count remains unchanged for `settleMs`.
     - Resolve at `maxWaitMs` with best-effort (no throw).
   - Return metadata object:
     - `{ readyCount, timedOut, elapsedMs }`

Implementation notes:

- Avoid heavy per-node work; debounce recomputation (e.g., 80-120ms).
- Keep zero side effects on page content.
- Ensure observer/listeners always cleaned up.

### B) `content/content.js`: conditional readiness wait

In `handleExtract(msg)` for comic rules:

- If lazy scroll is enabled: keep existing `triggerLazyLoad(rule.imageSelector)`.
- If lazy scroll is disabled:
  - If `msg.waitForImages === true`, call `waitForComicImagesReady(rule, {...})`.
  - Forward optional tunables from message:
    - `msg.imageReadyMaxWaitMs`
    - `msg.imageReadySettleMs`
  - Continue extraction regardless of timeout (best effort).

Message contract extension for `EXTRACT`:

```js
{
  type: 'EXTRACT',
  includeMarkdown?: boolean,
  waitForImages?: boolean,
  imageReadyMaxWaitMs?: number,
  imageReadySettleMs?: number,
}
```

### C) `background/service-worker.js`: deferred auto capture monitor

Add in-memory monitor map:

```js
const autoCaptureMonitors = new Map();
// key: tabId
// value: {
//   url,
//   attempts,
//   lastImageCount,
//   stableHits,
//   startedAt,
//   timerId,
// }
```

Defaults:

- `POLL_INTERVAL_MS = 3000`
- `MAX_MONITOR_MS = 90000`
- `MAX_ATTEMPTS = 30`
- `REQUIRED_STABLE_HITS = 2`

Flow in `checkAutoArchive(url, tabId)`:

1. Keep existing rule checks (auto-mode enabled, rule match, include/exclude filters, visited dedupe).
2. Perform initial extraction with waiting enabled:

```js
tryExtract(tabId, {
  includeMarkdown: autoDownload,
  waitForImages: true,
  imageReadyMaxWaitMs: 12000,
  imageReadySettleMs: 1200,
})
```

3. If non-comic or image count looks sufficient, proceed with current archive/queue behavior.
4. If comic + lazy scroll off + image count is low/unstable, start monitor loop.

Monitor loop behavior:

- Re-run extraction every `POLL_INTERVAL_MS`.
- Cancel conditions:
  - tab closed,
  - active URL changed from monitored URL,
  - max monitor time/attempts reached,
  - archive/queue succeeded.
- Stability heuristic:
  - compute `count = payload.images?.length || 0`
  - if `count > 0` and `count === lastImageCount`, increment `stableHits`; else reset to 0
  - when `stableHits >= REQUIRED_STABLE_HITS`, treat as ready and archive/queue.

Dedup safety:

- Ensure only one archive/queue action per monitor lifecycle.
- On success, clear monitor entry.
- Prevent concurrent monitor creation for same `tabId + url`.

Lifecycle hooks:

- On `tabs.onRemoved`, clear monitor.
- On new navigation for same tab with different URL, clear old monitor before starting new.

## Fallback Behavior

- If readiness wait times out and no images are ready:
  - Keep monitoring while within window.
- If monitor window expires:
  - archive/queue best current payload only if it contains meaningful content (images > 0 or text exists).
  - otherwise skip silently (or log debug-only reason).

## Data/Storage Changes

- No required storage schema changes for core fix.
- Optional future settings (not required now):
  - `autoImageWatchWindowSec`
  - `autoImagePollIntervalMs`

## Telemetry / Debugging (Optional)

Add guarded console logs in service worker (behind a local `DEBUG_AUTO_CAPTURE` constant) for:

- monitor start/stop reason,
- attempts,
- image counts,
- final archive decision.

## Edge Cases

1. Infinite-scroll readers that keep adding pages
   - Stable-count heuristic ensures we eventually settle when growth pauses.
2. Placeholder-only image attributes
   - `resolveImageSrc` already filters common placeholders.
3. Data URI images
   - treated as loaded if resolvable.
4. SPA route changes in same tab
   - monitor canceled/restarted on URL mismatch.
5. Duplicate nav events (`tabs.onUpdated` + `webNavigation`)
   - monitor map deduplicates per tab/url.

## Testing Plan

### Manual tests

1. Auto ON, lazy scroll ON (control)
   - behavior unchanged; auto capture works.
2. Auto ON, lazy scroll OFF, user scrolls naturally
   - archive includes full/near-full image set.
3. Auto ON, lazy scroll OFF, no user scroll
   - no premature placeholder-only archive.
4. URL change mid-monitor
   - old monitor stops; new page monitor starts.
5. Tab close mid-monitor
   - monitor cleaned up, no errors.

### Regression checks

- Manual popup scan/archive unaffected.
- Queue + auto-download paths still function.

## Implementation Checklist

1. Add readiness helpers in `shared/extractor.js`.
2. Wire message options and readiness wait in `content/content.js`.
3. Extend `tryExtract` payload options in `background/service-worker.js` (if needed).
4. Add monitor map + scheduling helpers in `background/service-worker.js`.
5. Integrate monitor start/cancel in `checkAutoArchive` and navigation handlers.
6. Add cleanup in tab removal handler.
7. Run syntax checks:
   - `node --check shared/extractor.js`
   - `node --check content/content.js`
   - `node --check background/service-worker.js`

## Acceptance Criteria

- With `autoMode=true` and `lazyScrollEnabled=false`, comic pages are still auto-archived with loaded images once available.
- Auto-mode no longer archives too early at navigation-complete when images are placeholders.
- No duplicate archives for the same tab/page capture cycle.
- Existing behavior with `lazyScrollEnabled=true` remains unchanged.
