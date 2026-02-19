# Popup Create Rule Plan

## Goal

Add a `Create Rule` action to the extension popup that:

1. Creates a new site rule based on the currently active tab.
2. Persists it immediately.
3. Opens the options page.
4. Expands and scrolls to the newly created rule automatically.

## User Flow

1. User opens popup on a page.
2. User clicks `Create Rule`.
3. Popup reads current rules from local storage and normalizes with schema compatibility behavior.
4. Popup creates a default rule from current tab URL using shared rule helpers.
5. Popup ensures the rule id is unique among persisted rules.
6. Popup stores:
   - updated `rules`
   - `rulesSchemaVersion`
   - one-shot focus request (`rulesFocusRequest`) with new `ruleId`
7. Popup opens options page and closes.
8. Options consumes focus request, expands matching rule, scrolls it into view, and clears the request key.

## Data Contract

- Storage key: `rulesFocusRequest`
- Shape:

```json
{
  "ruleId": "example-comic",
  "requestedAt": 1771464000000
}
```

The request is one-shot and removed after options handles it.

## Implementation Notes

### Popup

- Add `Create Rule` button in `popup/popup.html` idle actions row.
- Add click handler in `popup/popup.js`.
- Reuse existing schema fallback behavior used in options:
  - if stored rules array is empty and schema version is old, seed via `mergeRules(undefined)`.
- Create new rule with `createDefaultRule(activeTabUrl, 'comic')`.
- Ensure unique id with suffix strategy (`-2`, `-3`, ...).
- Persist updated rules and focus request, then call `chrome.runtime.openOptionsPage()`.

### Options

- Add `rulesFocusRequest` key constant.
- Set each rendered rule row `data-rule-id` for lookup.
- Add helper to apply focus requests to the expanded-rule set.
- On page load, after rules are loaded, consume pending focus request.
- Also handle live `chrome.storage.onChanged` updates for the key, so already-open options pages react immediately.
- After handling, remove focus key from storage.

## Acceptance Criteria

1. Popup shows a `Create Rule` button.
2. Clicking `Create Rule` creates and persists a rule inferred from active tab URL.
3. New rule id does not collide with existing rules.
4. Options page opens and newly created rule is expanded.
5. Newly created rule is scrolled into view.
6. Focus request is one-shot (consumed/cleared after use).
7. Existing session-only expansion behavior for other rules remains unchanged.

## Tests

- `tests/popup-create-rule.test.js`
  - unique id generation for new rules
  - suffix behavior on collisions
  - focus request payload shape
- `tests/options-rules-view.test.js`
  - focus request expands target rule id
  - unknown focus request is no-op
  - existing default-collapsed and expansion semantics remain intact
