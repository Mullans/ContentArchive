# Plan: `design/issues.md` Implementation (2026-02-18)

This plan is the working source of truth for implementing every open item in `design/issues.md`.

## Scope

Implement all listed TODO/FEAT/BUG items:

1. Skip first/last N comic images.
2. Within-site auto-mode allow/deny path matching.
3. Lazy-load scrolling toggle.
4. Auto-mode auto-download toggle.
5. Move zip default toggle to Options.
6. Add auto-mode toggle to Popup.
7. Queue item actions: Download + Download Zip; Download All as one monolith zip.
8. Ensure auto-mode archives appear in Archive History.

## Design Decisions

- Add explicit extension settings in `chrome.storage.local`:
  - `autoMode` (existing)
  - `autoDownloadEnabled` (new, default `false`)
  - `lazyScrollEnabled` (new, default `true`)
  - `zipByDefault` (new, default `false`)
  - `skipFirstImages` (new, default `0`)
  - `skipLastImages` (new, default `0`)
- Preserve `visitedUrls` for dedupe behavior only.
- Add dedicated archive history list key:
  - `archiveHistory` (append-only records per successful archive)
- Extend rule schema with optional auto-mode path filters:
  - `autoIncludePatterns: string[]`
  - `autoExcludePatterns: string[]`
  - Match target is URL pathname+search by default.
  - If pattern contains `://`, treat it as full-URL glob.
  - Exclude wins over include.

## File Changes

### 1) `shared/rules.js`

- Add default `autoIncludePatterns` / `autoExcludePatterns` to built-in rules.

### 2) `manifest.json`

- Add `shared/turndown.js` and `shared/markdown.js` to content script load order so content script can optionally return `markdownBody` for auto-download flow.

### 3) `content/content.js`

- Add setting-aware lazy-scroll gating (`lazyScrollEnabled`).
- Support extraction option `includeMarkdown` in `EXTRACT` message.
- When requested, convert `textHtml` to `markdownBody` in content script and drop `textHtml`.

### 4) `background/service-worker.js`

- Add setting constants and helpers:
  - `getImageSkipConfig()`
  - `applyImageSkips(images, cfg)`
  - `isAutoDownloadEnabled()`
  - `shouldAutoArchiveUrl(url, rule)`
  - `recordArchiveHistory(entry)`
- In `archivePayload()`:
  - apply first/last image skip before naming/downloading.
  - append successful archives to `archiveHistory`.
- In auto-mode flow (`checkAutoArchive()`):
  - enforce rule-level include/exclude filters.
  - if auto-download enabled: extract with `includeMarkdown: true` and archive immediately.
  - on auto-download failure: queue payload fallback.
- Add queue monolith zip message path:
  - new message type to archive all queue items as one zip.
  - each item gets folder content in zip.
  - record history + visited markers for successful queued items.

### 5) `options/options.html`

- Expand Auto Mode section with toggles:
  - `autoMode`
  - `autoDownloadEnabled`
  - `lazyScrollEnabled`
- Add Archive Behavior section:
  - `zipByDefault`
  - `skipFirstImages`
  - `skipLastImages`
- Update queue row actions and labels for new download modes.
- Add simple path filter editors to each rule row (include/exclude patterns).

### 6) `options/options.js`

- Load/save new global settings.
- Update queue rendering:
  - per-item `Download` + `Download Zip` + `Dismiss`.
  - `Download All` uses monolith zip message.
- Update rule rendering and persistence for include/exclude arrays.
- Update history rendering to read `archiveHistory` (with compatibility fallback).

### 7) `popup/popup.html` + `popup/popup.js`

- Add auto-mode toggle control in popup header/body.
- Remove popup zip toggle UI.
- Read `zipByDefault` from storage and apply in archive action.

## Implementation Order

1. Shared schema + content extraction capability (`rules.js`, `manifest.json`, `content.js`).
2. Background pipeline changes (settings, skips, auto-download, history, monolith zip).
3. Options UI/logic changes (new settings, rule editors, queue actions, history source).
4. Popup UI/logic updates (auto-mode toggle, zip-from-options).
5. Validation passes (`node --check` on edited JS files).

## Acceptance Checks

- Skip N/M images works for manual, queue single, queue zip, and auto-download.
- Path allow/deny works inside same site and blocks homepage while allowing chapter URLs.
- Lazy scroll toggle OFF stops programmatic scroll.
- Auto-download ON archives immediately; failures queue for retry.
- Zip default set in Options controls manual popup archive behavior.
- Popup can toggle auto-mode directly.
- Queue item supports Download and Download Zip.
- Download All emits one monolith zip and clears queue on success.
- Auto-mode archived pages appear in Options Archive History.

## Working Rule

For future steps in this session, refer back to this file:

- `design/issues_fix_plan_2026-02-18.md`
