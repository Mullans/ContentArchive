# Fix: Move HTML→Markdown Conversion out of the Service Worker

## Context

`background/service-worker.js` currently imports `turndown.js` and `markdown.js` via
`importScripts` and calls `buildIndexMd(payload, filenames, capturedAt)` inside
`archivePayload()`. `buildIndexMd` calls `htmlToMarkdown()`, which instantiates
`TurndownService` and calls `DOMParser` internally to parse the raw HTML string.

`DOMParser` is not part of the original Service Worker API. Chrome added it to service
worker scope in Chrome 113 (April 2023); on older versions the call throws, silently
breaking every archive attempt for text pages. Even on modern Chrome, relying on it is
fragile and undocumented behaviour for MV3 extensions.

The popup already loads `turndown.js`, `rules.js`, and `markdown.js` as plain `<script>`
tags and already calls `htmlToMarkdown(payload.textHtml)` in `showReview()` to render the
text preview. The fix moves the conversion one function earlier — into `doArchive()` —
before the `ARCHIVE` message is dispatched, so the service worker receives a plain
Markdown string and never touches Turndown or `DOMParser`.

---

## Changes

### 1. `popup/popup.js` — `doArchive()` (lines ~192–205)

After applying user edits and before `sendMessage`, convert `textHtml` to Markdown and
replace it on the payload. Deleting `textHtml` avoids sending a large HTML string across
the message boundary unnecessarily.

```js
// Convert HTML → Markdown in the popup (full DOM available here).
// The service worker has no guaranteed DOMParser access.
if (payload.textHtml) {
  payload.markdownBody = htmlToMarkdown(payload.textHtml);
  delete payload.textHtml;
}
```

Insert this block immediately after the image-filter block and before the
`chrome.runtime.sendMessage` call. `htmlToMarkdown` is already in scope because
`popup.html` loads `shared/markdown.js` before `popup.js`.

---

### 2. `background/service-worker.js`

#### 2a. `importScripts` block — remove Turndown and markdown imports

Change:
```js
importScripts(
  '/shared/turndown.js',
  '/shared/rules.js',
  '/shared/markdown.js',
);
```
To:
```js
importScripts(
  '/shared/rules.js',
);
```

`rules.js` is still needed for `mergeRules` and `matchRule`. The service worker no longer
needs any Turndown functionality.

#### 2b. Add DOM-free helper functions

Add these three functions directly in `service-worker.js` (they are copied verbatim from
`shared/markdown.js` and contain no DOM or Turndown dependency):

```js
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

function buildFrontMatter({ url, title, capturedAt, type, images, ruleId }) {
  const lines = [
    '---',
    `url: ${url}`,
    `title: ${title.replace(/:/g, '&#58;')}`,
    `captured_at: ${capturedAt}`,
    `type: ${type}`,
    `rule_id: ${ruleId}`,
  ];
  if (images && images.length > 0) {
    lines.push('images:');
    for (const img of images) lines.push(`  - ${img}`);
  }
  lines.push('---');
  return lines.join('\n');
}
```

#### 2c. Replace `buildIndexMd` call in `archivePayload()`

Change the destructuring line from:
```js
const { url, title, type, ruleId, images, textHtml, slug } = payload;
```
To:
```js
const { url, title, type, ruleId, images, markdownBody, slug } = payload;
```

Replace the single `buildIndexMd` call:
```js
const indexContent = buildIndexMd(payload, filenames, capturedAt);
```
With the equivalent inline assembly (no Turndown involved):
```js
const frontMatter = buildFrontMatter({
  url, title: title || 'Untitled', capturedAt, type, images: filenames, ruleId,
});
const indexContent = markdownBody
  ? frontMatter + '\n\n' + markdownBody
  : frontMatter;
```

---

## Files Changed

| File | Nature of change |
|---|---|
| `popup/popup.js` | Add 3-line conversion block in `doArchive()` |
| `background/service-worker.js` | Remove 2 `importScripts` entries; add 3 inline helpers; update `archivePayload()` destructuring and index assembly |

`shared/markdown.js`, `shared/turndown.js`, `popup/popup.html`, and all other files are
**unchanged**.

---

## Verification

1. Load the extension in Chrome (`chrome://extensions` → Load unpacked → repo root).
2. Confirm the service worker starts without errors (Extensions page → "Inspect views: service worker").
3. Open a ScribbleHub chapter. Click the extension icon. Confirm the popup shows a text preview (Markdown conversion works in popup).
4. Click Archive. Confirm `ContentArchive/scribblehub.com/<slug>/index.md` appears in the downloads folder with correct YAML front matter and Markdown body.
5. Open an ArenaScan chapter. Repeat — confirm images download and `index.md` contains only front matter (no body).
6. In both cases confirm the service worker console shows no errors related to `DOMParser` or `TurndownService`.
