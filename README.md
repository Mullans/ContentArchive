# ContentArchive

A Chrome extension for saving web comics and web novel chapters to your local machine. It works from the live page — no server access or account required.

---

## What it does

ContentArchive extracts content from a web page and downloads it as a tidy folder of files to your `Downloads` directory:

- **Comics** → a folder of numbered images (`01.jpg`, `02.jpg`, …) plus an `index.md` metadata file
- **Text chapters** → an `index.md` file with the full chapter content converted to Markdown, preserving bold, italic, headings, lists, and links

Files are saved to `Downloads/ContentArchive/<domain>/<page-name>/`.

---

## Modes

### Manual

Click the extension icon on any page, then click **Scan Current Page**. The popup shows you a preview of what was found — images with checkboxes to include or exclude, a text preview, and an editable title. Click **Archive** to download.

### Auto

Enable **Auto mode** from the popup or Settings page. As you browse, pages matching your configured site rules are silently captured in the background. A number badge on the extension icon shows how many pages are waiting.

Open **Settings → Archive Queue** at any time to review everything that was collected. From there you can download items individually, download all of them as a single zip file, or dismiss any you don't want.

---

## Archive Queue

The queue accumulates pages across your entire browsing session and persists across browser restarts. You don't need to deal with it after every page — just browse, then batch-process when you're ready.

Each queued item shows the site domain, page title, and how long ago it was captured. Actions:

| Button | What it does |
|--------|-------------|
| **Download** | Saves the item as individual files |
| **Download Zip** | Saves the item as a single `.zip` archive |
| **✕** | Removes it from the queue without downloading |
| **Download All (One Zip)** | Packages the entire queue into one combined zip |

---

## Output format

### Folder download

```
Downloads/
  ContentArchive/
    arenascan.com/
      my-series-chapter-12/
        index.md        ← metadata + image list (for comics) or chapter text
        01.jpg
        02.jpg
        03.jpg
```

### Zip download

A single `.zip` is saved to your Downloads folder containing the same files.

### index.md

Every archive includes an `index.md` with a YAML front matter block:

```yaml
---
url: https://example.com/series/chapter-12/
title: Chapter 12 - The Confrontation
captured_at: 2026-02-18T14:30:00.000Z
type: comic
rule_id: arenascan-comic
images:
  - 01.jpg
  - 02.jpg
---
```

Text chapters have the chapter body in Markdown below the front matter block.

### Versioning

If **Version on change** is enabled for a rule and you re-archive a page whose content has changed since the last capture, the new file is saved as `index_v2.md` alongside the original rather than overwriting it.

---

## Site Rules

Rules tell the extension which pages to capture and how to extract content from them. Two rules are built in:

| Rule | Site | Type |
|------|------|------|
| ArenaScan – Manga | arenascan.com | Comic |
| ScribbleHub – Chapter | scribblehub.com | Text |

You can add rules for other sites from **Settings → Site Rules → Add Rule From Active Tab**, which pre-fills the domain from whatever page you currently have open.

### What a rule controls

- **URL pattern** — which pages the rule applies to (e.g. `*://example.com/read/*`)
- **Content type** — Comic (images), Text, or Mixed
- **Image selectors** — CSS selectors that identify the comic panels to capture; exclude selectors and ad-network domains to filter out
- **Text selectors** — CSS selectors for the chapter body; exclude selectors to strip ads or navigation
- **Title strategy** — where to read the title from: document title, Open Graph `og:title`, or a CSS selector; multiple fallbacks in order of preference
- **Numbering** — optionally extract a chapter or issue number from the URL, page title, or a CSS element using a regex
- **Auto-include / auto-exclude patterns** — URL glob patterns that further refine when auto-mode captures a page within the domain (e.g. only capture `/read/*` paths, never `/forum/*`)
- **Track visits** — skip pages you've already archived (on by default)
- **Version on change** — save a new version when re-archiving a page whose content has changed

Rules can be individually enabled or disabled from the rule list without deleting them.

---

## Settings

Open **Settings** via the link in the popup or from `chrome://extensions`.

### Auto Mode

| Setting | Description |
|---------|-------------|
| Automatically archive pages as you browse | Master toggle for auto mode |
| Auto-download matched pages | Download immediately instead of adding to the queue; failures fall back to the queue |
| Programmatic lazy-load scrolling | Scroll the page automatically to trigger lazy-loaded images before capturing; turn off if you always scroll manually before archiving |

### Archive Behavior

| Setting | Description |
|---------|-------------|
| Zip by default | Manual archives (from the popup) download as a zip by default |
| Skip first N comic images | Ignore the first N images on every comic page — useful for skipping cover thumbnails or chapter headers |
| Skip last N comic images | Ignore the last N images — useful for skipping author notes or ad pages |

### Archive Queue

Live view of all auto-captured pages waiting to be downloaded. Updates in real time as you browse.

### Site Rules

Add, reorder, enable/disable, and configure rules. Changes take effect after clicking **Save Settings**.

### Archive History

A log of every URL you've archived. Can be cleared if needed.

---

## Duplicate detection

ContentArchive tracks every URL it archives. If you scan a page you've already saved, the popup shows a warning banner. You can still save it again using the **Re-archive** button.

In auto mode, already-visited pages are skipped automatically (when **Track visits** is enabled on the rule).

---

## Tips

- **Selective images** — In the manual review panel, click any image thumbnail to deselect it before archiving. Deselected images appear dimmed and won't be downloaded.
- **Edit the title** — The title field in the review panel is editable. Changes affect the `title` field in `index.md` and the folder slug.
- **Mixed content** — Set a rule's type to *Mixed* to capture both images and text body from the same page.
- **Batch browsing** — Turn on auto mode, open a run of chapters in tabs or navigate through them normally, then open Settings and download the whole queue at once when you're done.
