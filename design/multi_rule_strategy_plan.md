## Multi-Rule Strategy Plan

Date: 2026-02-18

### Goals

- Allow users to define and persist multiple site rule items.
- Each rule supports `id`, `label`, `enabled`, `domain`, `urlPattern`, `type`.
- Support strategy-based extraction for images, text, title, and numbering.
- Support any domain with least-privilege host access via optional permissions.
- Preserve rule order and match first enabled rule by user-visible order.

### Non-Goals (This Iteration)

- Numbering is metadata only (not part of slug/path naming).
- No dedicated selector test runner in options UI (scan preview remains validation path).
- No advanced rule conflict solver beyond first-match ordering.

### Rule Model (v2)

Each persisted rule is a full, editable item:

```js
{
  id: "example-comic",
  label: "Example - Comic",
  enabled: true,
  domain: "example.com",
  urlPattern: "*://example.com/*",
  type: "comic", // comic | text | mixed

  imageStrategy: {
    includeSelectors: ["#reader img.page"],
    excludeSelectors: [".ad img"],
    excludeDomains: []
  },

  textStrategy: {
    includeSelectors: ["#chapter"],
    excludeSelectors: [".sponsor", ".comments"]
  },

  titleStrategy: {
    preferred: { source: "documentTitle", selector: "" },
    fallbacks: [
      { source: "ogTitle", selector: "" },
      { source: "selector", selector: "h1" }
    ]
  },

  numberingStrategy: {
    enabled: false,
    source: "none", // none | url | title | selector
    selector: "",
    regex: "(\\d+)",
    captureGroup: 1
  },

  trackVisits: true,
  versionOnChange: false,
  autoIncludePatterns: [],
  autoExcludePatterns: []
}
```

### Backward Compatibility

- Existing rule fields (`imageSelector`, `contentSelector`, legacy title array) are normalized into v2.
- If storage has no `rules` key, default seeded rules are used.
- If storage has `rules: []`, this is treated as intentional empty config.

### Matching and Order

- Rule list order is authoritative.
- Matching returns first enabled rule whose `urlPattern` matches URL.
- Options UI shows index numbers and exposes move up/down controls.

### Strategy Semantics

- Image and text include selectors are OR/union.
- Exclude selectors remove matching nodes from included results.
- Results preserve DOM order and dedupe duplicates.
- Title strategy runs preferred first, then fallbacks.
- Numbering extracts from selected source and applies regex capture.

### Any-Domain Support

- Add `optional_host_permissions: ["*://*/*"]`.
- Use least-privilege runtime requests per rule domain when saving from options.
- Manual scan: inject content scripts via `chrome.scripting.executeScript` when needed.
- Auto mode: only run on domains where permission is already granted.

### UI Changes (Options)

- Replace override-only rule view with full CRUD editor:
  - add rule
  - edit all fields
  - reorder
  - delete
  - enable/disable
- Show order numbers next to each rule.
- Add sensible default generation for new rule items.

### TDD Plan

1. Add schema normalization tests.
2. Add strategy extraction tests (image/text include-exclude).
3. Add title and numbering strategy tests.
4. Add integration tests for content extraction payload with new fields.
5. Add service worker tests for permission-aware injection and auto behavior.
6. Implement code until all tests pass.

### Risks and Mitigations

- Permission UX friction: request per-domain only at save action.
- Injection race conditions: ping-check and retry message after script injection.
- Migration drift: normalization tests for legacy and v2 inputs.

### Acceptance Criteria

- Users can create/edit/delete/reorder persisted rules.
- First-match-by-order behavior is visible and deterministic.
- Image/text/title/numbering strategies execute as configured.
- Numbering appears in extracted payload/front matter metadata.
- Any-domain manual scan works via injection.
- Auto mode works for user-defined domains with granted host permission.
