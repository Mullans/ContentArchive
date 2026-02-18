/**
 * shared/markdown.js
 * Turndown wrapper with custom rules for web novel content.
 * Runs in the service worker context (Turndown is imported as a plain script).
 *
 * NOTE: shared/turndown.js must be loaded/imported before this file.
 */

'use strict';

// ---------------------------------------------------------------------------
// Turndown service factory
// ---------------------------------------------------------------------------

/**
 * Create a configured TurndownService instance.
 * @returns {TurndownService}
 */
function createTurndownService() {
  const td = new TurndownService({
    headingStyle: 'atx',       // # H1, ## H2, etc.
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '_',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  });

  // Keep links with their href
  td.addRule('preserveLinks', {
    filter: 'a',
    replacement(content, node) {
      const href = node.getAttribute('href') || '';
      const title = node.title ? ` "${node.title}"` : '';
      if (!href || href.startsWith('javascript:')) return content;
      return `[${content}](${href}${title})`;
    },
  });

  // Preserve ruby annotations (common in manga readers)
  td.addRule('ruby', {
    filter: 'ruby',
    replacement(content, node) {
      // Collect base text (rt tags excluded)
      const base = Array.from(node.childNodes)
        .filter(n => n.nodeName !== 'RT' && n.nodeName !== 'RP')
        .map(n => n.textContent || '')
        .join('');
      const rt = node.querySelector('rt');
      return rt ? `${base}(${rt.textContent.trim()})` : base;
    },
  });

  // Strip scripts, styles, and ads
  td.remove(['script', 'style', 'noscript', 'iframe']);

  // Convert <br> to newline (Turndown sometimes collapses these)
  td.addRule('lineBreak', {
    filter: 'br',
    replacement: () => '\n',
  });

  // Blockquotes
  td.addRule('blockquote', {
    filter: 'blockquote',
    replacement(content) {
      return content.split('\n').map(line => `> ${line}`).join('\n') + '\n\n';
    },
  });

  return td;
}

// ---------------------------------------------------------------------------
// HTML → Markdown conversion
// ---------------------------------------------------------------------------

let _td = null;

/**
 * Convert an HTML string to Markdown.
 * Lazily initialises the TurndownService.
 * @param {string} html
 * @returns {string}
 */
function htmlToMarkdown(html) {
  if (!html) return '';
  if (!_td) _td = createTurndownService();
  return _td.turndown(html);
}

// ---------------------------------------------------------------------------
// YAML front matter builder
// ---------------------------------------------------------------------------

/**
 * Build a YAML front-matter block for the index.md file.
 * @param {object} opts
 * @param {string} opts.url
 * @param {string} opts.title
 * @param {string} opts.capturedAt - ISO 8601 string
 * @param {string} opts.type - "comic"|"text"|"mixed"
 * @param {string[]} opts.images - list of filenames (for comic/mixed)
 * @param {string} opts.ruleId
 * @returns {string}
 */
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
    for (const img of images) {
      lines.push(`  - ${img}`);
    }
  }

  lines.push('---');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Full index.md builder
// ---------------------------------------------------------------------------

/**
 * Build the complete index.md content for an archived page.
 * @param {object} payload - from content script: { url, title, type, ruleId, images, textHtml }
 * @param {string[]} imageFilenames - ordered list of assigned filenames (e.g. ["01.jpg", "02.jpg"])
 * @param {string} capturedAt - ISO 8601 timestamp
 * @returns {string}
 */
function buildIndexMd(payload, imageFilenames, capturedAt) {
  const frontMatter = buildFrontMatter({
    url: payload.url,
    title: payload.title || 'Untitled',
    capturedAt: capturedAt || new Date().toISOString(),
    type: payload.type,
    images: imageFilenames || [],
    ruleId: payload.ruleId,
  });

  const parts = [frontMatter];

  if (payload.textHtml) {
    const md = htmlToMarkdown(payload.textHtml);
    parts.push('', md);
  }

  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Image filename assignment
// ---------------------------------------------------------------------------

/**
 * Assign zero-padded filenames to an array of image objects.
 * e.g. 12 images → "01.jpg" … "12.jpg"; 100+ → "001.jpg" …
 * @param {Array<{src: string, alt: string}>} images
 * @returns {{ images: Array, filenames: string[] }}
 */
function assignImageFilenames(images) {
  const count = images.length;
  const padLen = count > 99 ? 3 : 2;
  const filenames = [];

  images.forEach((img, i) => {
    const ext = guessExtension(img.src);
    const name = String(i + 1).padStart(padLen, '0') + '.' + ext;
    filenames.push(name);
  });

  return filenames;
}

/**
 * Guess file extension from a URL or data URI.
 */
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

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createTurndownService,
    htmlToMarkdown,
    buildFrontMatter,
    buildIndexMd,
    assignImageFilenames,
    guessExtension,
  };
}
