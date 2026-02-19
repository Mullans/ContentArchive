# Rule Duplicate Button Plan

## Goal

Add a `Duplicate` button to each rule row in options that duplicates the selected rule and all of its settings.

## Requirements

1. Duplicate button appears between the down-arrow and delete buttons.
2. Clicking duplicate creates a full copy of the selected rule.
3. Duplicate is inserted immediately after the original rule in order.
4. Duplicate has a unique rule id.
5. Duplicate includes all nested settings (image/text/title/numbering/auto patterns).
6. Editing duplicate must not mutate the original rule (deep copy semantics).

## UX Details

- Button label: `Duplicate`.
- Placement: action row order is `↑`, `↓`, `Duplicate`, `Delete`, `Advanced Options`, toggle.
- Duplicated label: append ` (Copy)` to improve visual distinction.
- Duplicated id strategy: `<original-id>-copy`, then `-copy-2`, `-copy-3`, etc. when needed.

## Implementation

### options/options.js

- Add `duplicateRule(index)` handler.
- Add pure helper `duplicateRuleInList(rules, index)` for deterministic behavior and testability.
- Add helper `buildDuplicateRuleId(rules, sourceId)` to ensure id uniqueness.
- In `renderRules`, create and wire a duplicate button and append it between down and delete actions.

### Testing

Update `tests/options-rules-view.test.js` with focused unit tests for helper logic:

1. duplicate inserts copy directly after original.
2. duplicate id uniqueness with collisions (`-copy`, `-copy-2`, etc.).
3. duplicate is deep-copied (nested arrays/objects are independent).
4. duplicate label receives ` (Copy)` suffix.

## Acceptance Criteria

- Duplicate button is visible in rule row action controls between down and delete.
- Clicking duplicate creates a full rule copy and inserts it immediately after source.
- Duplicate receives a unique id and ` (Copy)` label suffix.
- Updating duplicate does not alter original nested settings.
- Full test suite passes.
