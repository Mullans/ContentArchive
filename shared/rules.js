/**
 * shared/rules.js
 * Rule engine: built-in site rules, URL pattern matching, title extraction.
 * Loaded in both content scripts and (via import) the service worker.
 */

'use strict';

// ---------------------------------------------------------------------------
// Built-in rules
// ---------------------------------------------------------------------------

const BUILTIN_RULES = [
  {
    id: 'arenascan-comic',
    label: 'ArenaScan - Manga',
    enabled: true,
    domain: 'arenascan.com',
    // Glob matched against the full URL (see matchesGlob)
    urlPattern: '*://arenascan.com/*',
    type: 'comic',

    imageSelector: '#readerarea img.ts-main-image',
    contentSelector: null,
    excludeSelectors: [],
    excludeImageDomains: [
      'doubleclick.net',
      'googlesyndication.com',
      'google-analytics.com',
      'amazon-adsystem.com',
      'moatads.com',
      'adsrvr.org',
    ],

    titleStrategy: ['h1', 'og:title', 'document.title'],
    titleOverride: null,

    // Regex applied to the URL path to produce the folder slug.
    // Capture group 1 is used when present, else full match.
    // null = use full path-derived slug.
    slugPattern: null,

    trackVisits: true,
    versionOnChange: false,
    autoIncludePatterns: [],
    autoExcludePatterns: [],
  },
  {
    id: 'scribblehub-chapter',
    label: 'ScribbleHub - Chapter',
    enabled: true,
    domain: 'scribblehub.com',
    urlPattern: '*://*.scribblehub.com/read/*/chapter/*/',
    type: 'text',

    imageSelector: null,
    contentSelector: '#chp_raw',
    excludeSelectors: ['.hidden', '[data-type="ads"]'],

    titleStrategy: ['og:title', 'h1', 'document.title'],
    titleOverride: null,

    // Extract the novel slug + chapter id from ScribbleHub URLs:
    // /read/968530-creating-heavenly-laws/chapter/2088555/
    // → "creating-heavenly-laws--chapter--2088555"
    slugPattern: '/read/\\d+-([^/]+)/chapter/(\\d+)/',

    trackVisits: true,
    versionOnChange: false,
    autoIncludePatterns: [],
    autoExcludePatterns: [],
  },
];

// ---------------------------------------------------------------------------
// Pattern matching
// ---------------------------------------------------------------------------

/**
 * Convert a URL glob (using * as wildcard) to a RegExp.
 * Supports patterns like "*://arenascan.com/*" and "*.scribblehub.com/*".
 */
function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&') // escape regex specials except *
    .replace(/\*/g, '.*'); // * → .*
  return new RegExp('^' + escaped + '$', 'i');
}

/**
 * Return the first enabled rule whose urlPattern matches `url`, or null.
 * Accepts the merged rule list (built-ins + user overrides).
 */
function matchRule(url, rules) {
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (globToRegExp(rule.urlPattern).test(url)) return rule;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Title extraction
// ---------------------------------------------------------------------------

/**
 * Strip common site-name suffixes from document.title.
 * e.g. "Chapter 225 - ArenaScan" → "Chapter 225"
 */
function cleanDocumentTitle(raw, domain) {
  // Strip trailing " - SiteName" or " | SiteName" where SiteName roughly
  // matches the registered domain (e.g. "arenascan", "scribblehub").
  const base = domain.split('.')[0]; // "arenascan"
  const re = new RegExp(`\\s*[\\-|]\\s*${base}[^\\-|]*$`, 'i');
  return raw.replace(re, '').trim();
}

/**
 * Extract the page title according to rule.titleStrategy.
 * @param {object} rule
 * @param {Document} [doc] - defaults to window.document (allows testing with mocks)
 * @returns {string}
 */
function extractTitle(rule, doc) {
  doc = doc || (typeof document !== 'undefined' ? document : null);
  if (!doc) return '';

  if (rule.titleOverride) return rule.titleOverride.trim();

  const strategies = rule.titleStrategy || ['document.title'];

  for (const strategy of strategies) {
    let value = '';

    if (strategy === 'h1') {
      value = doc.querySelector('h1')?.innerText?.trim() || '';
    } else if (strategy === 'og:title') {
      value = doc.querySelector('meta[property="og:title"]')?.content?.trim() || '';
    } else if (strategy === 'document.title') {
      value = cleanDocumentTitle(doc.title || '', rule.domain);
    } else if (strategy === 'breadcrumb') {
      const items = doc.querySelectorAll('ol.breadcrumb > li');
      value = items.length ? items[items.length - 1].innerText?.trim() || '' : '';
    } else if (strategy === 'first-heading') {
      const container = rule.contentSelector ? doc.querySelector(rule.contentSelector) : null;
      if (container) {
        value = container.querySelector('h1, h2, h3')?.innerText?.trim() || '';
      }
    }

    if (value) return value;
  }

  // Fallback: last non-empty segment of the URL path
  const parts = (typeof location !== 'undefined' ? location.pathname : '').split('/').filter(Boolean);
  return parts[parts.length - 1] || 'untitled';
}

// ---------------------------------------------------------------------------
// Slug generation
// ---------------------------------------------------------------------------

/**
 * Derive a filesystem-safe folder slug from the page URL and rule.
 * @param {string} url - full URL string
 * @param {object} rule
 * @returns {string}
 */
function urlToSlug(url, rule) {
  let slug;

  if (rule.slugPattern) {
    const re = new RegExp(rule.slugPattern);
    const m = url.match(re);
    if (m) {
      // Join all capture groups with '--'
      slug = m.slice(1).filter(Boolean).join('--');
    }
  }

  if (!slug) {
    // Generic: join all path segments with '--'
    try {
      const u = new URL(url);
      slug = u.pathname.split('/').filter(Boolean).join('--');
    } catch {
      slug = url.replace(/[^a-z0-9]+/gi, '-');
    }
  }

  return slug.toLowerCase().replace(/[^a-z0-9\-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

// ---------------------------------------------------------------------------
// Rule list management (merges built-ins with stored user overrides)
// ---------------------------------------------------------------------------

/**
 * Merge built-in rules with user-stored rules.
 * User rules with matching ids override built-in fields.
 * User-only rules (no matching built-in id) are appended.
 * @param {Array} userRules - from chrome.storage.local "rules" key
 * @returns {Array}
 */
function mergeRules(userRules) {
  const merged = BUILTIN_RULES.map(builtin => {
    const override = (userRules || []).find(r => r.id === builtin.id);
    return override ? { ...builtin, ...override } : { ...builtin };
  });

  // Append any user-defined rules that are not built-ins
  const builtinIds = new Set(BUILTIN_RULES.map(r => r.id));
  for (const ur of (userRules || [])) {
    if (!builtinIds.has(ur.id)) merged.push({ ...ur });
  }

  return merged;
}

// ---------------------------------------------------------------------------
// Exports (works as a plain script in content context and via import in tests)
// ---------------------------------------------------------------------------

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { BUILTIN_RULES, globToRegExp, matchRule, extractTitle, urlToSlug, mergeRules, cleanDocumentTitle };
}
