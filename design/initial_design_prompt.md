You are a senior Chrome Extension engineer and technical planner.

Task: design and plan the implementation of a Chrome extension that archives my own web comics and text posts from pages I visit on my site.

Hard constraints

- Front-end only extension. Assume ZERO access to the website server, database, or private APIs.
- Must archive from the live, rendered page (DOM + already-loaded resources). Do not “re-scrape” by fetching the page HTML again.
- Must be able to capture multiple images and/or multiple text blocks from a single page.
- Must wait until content is ready before capturing (handle SPA/async loading/infinite scroll if relevant).
- Must support two modes:
  1) Manual: user clicks the extension to archive the current page.
  2) Auto: when enabled, automatically archives each new page as the user navigates (including SPA route changes).

What “archive” means

- Produce a local export the user can keep.
- Include: page URL, canonical/derived title, capture timestamp, and the extracted content.
- For images: include the image files (or a package containing them).
- For text: preserve formatting as faithfully as possible: bold, italics, headings, lists, blockquotes, footnotes, and on-page links.
- Prefer deterministic outputs (repeatable structure and filenames).

Extraction requirements

- Use pattern matching to decide what to capture. The extension should support configurable selectors/rules (e.g., CSS selectors, allow/deny lists, heuristics).
- Title detection: usually document title, but not always. Provide a robust strategy (og:title, h1, breadcrumb, first heading, etc.), plus user override and per-site rules.

Operational requirements

- Provide a review step before saving in Auto mode:
  - Show detected images/text blocks, allow the user to deselect items, and confirm the final title.
- Track visited pages to avoid duplicates by default:
  - Default: skip already-archived URLs.
  - Optional: “re-check” revisits and create a new version if content changed (diff/compare strategy).

Deliverables

1) Architecture plan: components (service worker, content script, UI/popup/options page), data flow, permissions, and storage strategy.
2) A “rule system” design for pattern matching and title extraction (data model + examples).
3) Detailed workflow specs for Manual and Auto mode, including how you detect navigation events (SPA + full reload).
4) Export format proposal:
   - Recommend a structure such as:
     - a folder per post containing images + a markdown/html file for text
     - or a single ZIP per page
   - Include a filename convention and versioning scheme.
5) Edge cases and solutions:
   - lazy-loaded images, blob/data URLs, canvas-based images, shadow DOM, iframes, CORS limitations, CSP restrictions
   - pages that render content after load; MutationObserver strategy; fallback timeouts
6) Security/privacy notes:
   - minimize permissions; no exfiltration; avoid unsafe eval; handle untrusted DOM content safely
7) Implementation plan broken into milestones:
   - MVP scope
   - Next iteration improvements
   - Test plan (unit tests for rule engine, deterministic fixtures for extraction, manual QA checklist)

Output format

- Start with a short “decision summary” (key tech choices).
- Then provide the full plan with headings, bullet points, and pseudocode where helpful.
- If you propose alternatives, include tradeoffs and a recommendation.
- If there are further considerations or decisions that need to be made, you MUST ask the questions as a numbered list BEFORE continuing with the plan design. DO NOT CONTINUE until all decisions and clarifications have been made.
