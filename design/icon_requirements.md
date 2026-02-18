# ContentArchive — Icon Requirements

## Overview

The ContentArchive extension needs a set of PNG icons at specific sizes for different Chrome UI surfaces. All icon files live under `icons/` at the repository root and are declared in `manifest.json`.

---

## Required Files

| File | Canvas size | Usage |
|---|---|---|
| `icons/icon16.png` | 16 × 16 px | Toolbar button (standard DPI); favicon on extension pages |
| `icons/icon32.png` | 32 × 32 px | Toolbar button on Windows HiDPI; context menus |
| `icons/icon48.png` | 48 × 48 px | Extensions management page (`chrome://extensions`) |
| `icons/icon128.png` | 128 × 128 px | Chrome Web Store listing; installation dialog |

> **Note:** The current `manifest.json` declares 16, 48, and 128. The 32 px file should be added and declared as `"32": "icons/icon32.png"` to ensure crisp rendering on Windows HiDPI screens.

---

## Where Each Icon Appears

### 16 × 16 — Toolbar button (primary interactive icon)

This is the icon the user sees and clicks every session. It appears in the Chrome toolbar to the right of the address bar (pinned) or inside the Extensions puzzle-piece menu (unpinned). It is also used as the favicon in the tab when the user has the popup or options page open.

At this size only a silhouette or bold geometric shape is legible. Fine detail is lost.

### 32 × 32 — Windows HiDPI toolbar / context menus

Chrome on Windows uses 32 px at 1× DPI scaling, or scales the 16 px icon up (with blurring) if 32 px is absent. It also appears in the right-click context menu if the extension registers context menu items in the future. Should be pixel-perfect at this size rather than a scaled-up copy of the 16 px version.

### 48 × 48 — Extensions management page

Shown in the card for the extension on `chrome://extensions`. The user sees this when enabling/disabling the extension or accessing its options. At this size a small amount of interior detail is legible alongside the silhouette.

### 128 × 128 — Web Store / installation dialog

Shown prominently in the Chrome Web Store listing tile and in the "Add to Chrome?" dialog that appears during installation. This is the highest-fidelity version; full detail and color rendering are appropriate.

---

## Badge Overlay (programmatic, not a separate file)

The service worker calls `chrome.action.setBadgeText({ text: "!" })` and `chrome.action.setBadgeBackgroundColor({ color: "#e44" })` to signal that an auto-mode payload is pending review. Chrome renders the badge as a pill overlaid on the **bottom-right corner** of the 16 × 16 toolbar icon.

The badge covers roughly a 10 × 10 px area of the 16 × 16 icon. The icon design should keep the bottom-right quadrant visually clear (no critical detail there) so the red "!" badge is unambiguous.

---

## Visual Design Direction

The icon should communicate **archiving / saving** and be immediately distinguishable from generic bookmark or download icons.

**Concept:** A downward arrow entering a box (archive-into-folder), or a stylised open box with a document inside. Either reads clearly as a silhouette at 16 px.

**Color palette** (matches the extension's dark UI theme):

| Role | Value |
|---|---|
| Primary accent | `#e94560` (red-pink) |
| Background / body | `#16213e` (deep navy) |
| Secondary | `#0f3460` (mid navy) |
| Icon stroke/fill on dark bg | White or `#e0e0e0` |

**Style:** Flat/outlined. No drop shadows or gradients at 16 or 32 px — they disappear. A subtle gradient is acceptable at 48 and 128 px.

**Contrast:** Chrome renders the toolbar at both light and dark system themes. The icon must be legible on both a light grey toolbar and a dark charcoal toolbar. A white or near-white icon body on a solid coloured background (e.g. the navy `#16213e`) achieves this — the background square/circle anchors the shape regardless of toolbar colour.

---

## manifest.json Declaration (target state)

```json
"icons": {
  "16":  "icons/icon16.png",
  "32":  "icons/icon32.png",
  "48":  "icons/icon48.png",
  "128": "icons/icon128.png"
},
"action": {
  "default_popup": "popup/popup.html",
  "default_title": "ContentArchive",
  "default_icon": {
    "16":  "icons/icon16.png",
    "32":  "icons/icon32.png",
    "48":  "icons/icon48.png",
    "128": "icons/icon128.png"
  }
}
```

The `action.default_icon` key tells Chrome which icons to use specifically for the toolbar button. Without it Chrome falls back to the top-level `icons` map, which works but is less explicit.

---

## Production of Files

Each size should be exported individually as a **24-bit PNG with alpha** (transparency). Do not use JPEG — the compression artefacts degrade small icon edges noticeably. The source artwork should be created at 128 × 128 px minimum and downscaled with pixel-snapping for the 16 and 32 px versions, rather than relying on automated downscaling alone.
