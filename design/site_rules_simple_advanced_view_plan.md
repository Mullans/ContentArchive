## Site Rules Simple/Advanced View Plan

Date: 2026-02-18

### Goal

Introduce a two-level rule editor UI so users can quickly scan configured site rules and expand a rule only when they need detailed edits.

### UX Requirements

- Each rule item has a **Simple view** (default):
  - order number
  - rule name
  - up/down controls
  - delete button
  - `Advanced Options` button
- Clicking `Advanced Options` expands that rule item to show all editable configuration fields.
- Clicking `Hide Advanced` collapses the item back to simple view.
- Expanded/collapsed state is **session-only** and not persisted.
- On options page load, **all rules are collapsed by default**.

### Data/State Model

- Keep rule storage schema unchanged (`rules` in `chrome.storage.local`).
- Add UI-only in-memory expansion state in options page script:
  - `expandedRuleIds: Set<string>`
- Expansion key is rule identity (`rule.id`) with index fallback for safety.

### Rendering Model

- Rule card is split into:
  - `simple row` (always rendered)
  - `advanced panel` (rendered/collapsed based on expansion state)
- Simple row actions are always available, regardless of expansion state.
- Existing advanced field controls are moved into advanced panel, preserving all edit handlers.

### Behavior Rules

- `Advanced Options` toggles only the selected rule.
- Reordering rules preserves expansion state by rule id.
- Deleting a rule removes its expansion state entry.
- Reloading options page resets all expansions (session-only behavior).

### TDD Plan

1. Add tests for expansion-state helpers and view model behavior:
   - collapsed by default
   - toggle per-rule
   - reorder stability by id
   - reset behavior with fresh expansion state
2. Implement helper functions in `options/options.js`.
3. Refactor rule rendering to consume helper state.
4. Run full test suite and verify no regressions.

### Acceptance Criteria

- Rules list initially renders all items collapsed.
- Users can expand any individual rule to modify advanced fields.
- Users can still reorder/delete from simple row without expanding.
- Expansion state is not written to storage and resets on page reload.
- All automated tests pass.
