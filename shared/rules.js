/**
 * shared/rules.js
 * Rule engine: defaults, normalization, URL matching, title and numbering extraction.
 */

'use strict';

const DEFAULT_TITLE_STRATEGY = {
  preferred: { source: 'documentTitle', selector: '' },
  fallbacks: [{ source: 'ogTitle', selector: '' }, { source: 'selector', selector: 'h1' }],
};

const DEFAULT_NUMBERING_STRATEGY = {
  enabled: false,
  source: 'none',
  selector: '',
  regex: '(\\d+)',
  captureGroup: 1,
};

const BUILTIN_RULES = [
  {
    id: 'arenascan-comic',
    label: 'ArenaScan - Manga',
    enabled: true,
    domain: 'arenascan.com',
    urlPattern: '*://arenascan.com/*',
    type: 'comic',
    imageStrategy: {
      includeSelectors: ['#readerarea img.ts-main-image'],
      excludeSelectors: [],
      excludeDomains: [
        'doubleclick.net',
        'googlesyndication.com',
        'google-analytics.com',
        'amazon-adsystem.com',
        'moatads.com',
        'adsrvr.org',
      ],
    },
    textStrategy: {
      includeSelectors: [],
      excludeSelectors: [],
    },
    titleStrategy: {
      preferred: { source: 'selector', selector: 'h1' },
      fallbacks: [{ source: 'ogTitle', selector: '' }, { source: 'documentTitle', selector: '' }],
    },
    numberingStrategy: { ...DEFAULT_NUMBERING_STRATEGY },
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
    imageStrategy: {
      includeSelectors: [],
      excludeSelectors: [],
      excludeDomains: [],
    },
    textStrategy: {
      includeSelectors: ['#chp_raw'],
      excludeSelectors: ['.hidden', '[data-type="ads"]'],
    },
    titleStrategy: {
      preferred: { source: 'ogTitle', selector: '' },
      fallbacks: [{ source: 'selector', selector: 'h1' }, { source: 'documentTitle', selector: '' }],
    },
    numberingStrategy: { ...DEFAULT_NUMBERING_STRATEGY },
    slugPattern: '/read/\\d+-([^/]+)/chapter/(\\d+)/',
    trackVisits: true,
    versionOnChange: false,
    autoIncludePatterns: [],
    autoExcludePatterns: [],
  },
];

function asArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map(v => String(v || '').trim()).filter(Boolean);
}

function normalizeTitleStrategy(input) {
  if (Array.isArray(input)) {
    const mapped = input.map(mapLegacyTitleSource).filter(Boolean);
    return {
      preferred: mapped[0] || { ...DEFAULT_TITLE_STRATEGY.preferred },
      fallbacks: mapped.slice(1),
    };
  }

  const preferred = normalizeTitleStep(input?.preferred) || { ...DEFAULT_TITLE_STRATEGY.preferred };
  const fallbacks = asArray(input?.fallbacks)
    .map(step => normalizeTitleStep(step))
    .filter(Boolean);

  if (Array.isArray(input?.fallbacks)) {
    const normalizedFallbacks = input.fallbacks.map(step => normalizeTitleStep(step)).filter(Boolean);
    return { preferred, fallbacks: normalizedFallbacks };
  }

  return { preferred, fallbacks: DEFAULT_TITLE_STRATEGY.fallbacks.map(s => ({ ...s })) };
}

function mapLegacyTitleSource(source) {
  if (source === 'document.title') return { source: 'documentTitle', selector: '' };
  if (source === 'og:title') return { source: 'ogTitle', selector: '' };
  if (source === 'h1') return { source: 'selector', selector: 'h1' };
  if (source === 'breadcrumb') return { source: 'selector', selector: 'ol.breadcrumb > li:last-child' };
  if (source === 'first-heading') return { source: 'selector', selector: 'h1, h2, h3' };
  return null;
}

function normalizeTitleStep(step) {
  if (!step) return null;
  if (typeof step === 'string') {
    if (step === 'documentTitle' || step === 'ogTitle') return { source: step, selector: '' };
    if (step.startsWith('selector:')) return { source: 'selector', selector: step.slice('selector:'.length).trim() };
    return mapLegacyTitleSource(step);
  }

  const source = step.source === 'document.title' ? 'documentTitle'
    : step.source === 'og:title' ? 'ogTitle'
      : step.source;
  if (source !== 'documentTitle' && source !== 'ogTitle' && source !== 'selector') return null;
  return {
    source,
    selector: source === 'selector' ? String(step.selector || '').trim() : '',
  };
}

function normalizeNumberingStrategy(input) {
  const strategy = input || {};
  const source = ['none', 'url', 'title', 'selector'].includes(strategy.source) ? strategy.source : 'none';
  const captureGroup = Number.isFinite(Number(strategy.captureGroup))
    ? Math.max(0, Math.floor(Number(strategy.captureGroup)))
    : 1;
  return {
    enabled: strategy.enabled === true,
    source,
    selector: String(strategy.selector || '').trim(),
    regex: String(strategy.regex || DEFAULT_NUMBERING_STRATEGY.regex),
    captureGroup,
  };
}

function normalizeRule(raw, index) {
  const rule = raw || {};
  const imageStrategy = {
    includeSelectors: asArray(rule.imageStrategy?.includeSelectors?.length ? rule.imageStrategy.includeSelectors : (rule.imageSelector ? [rule.imageSelector] : [])),
    excludeSelectors: asArray(rule.imageStrategy?.excludeSelectors),
    excludeDomains: asArray(rule.imageStrategy?.excludeDomains?.length ? rule.imageStrategy.excludeDomains : rule.excludeImageDomains),
  };
  const textStrategy = {
    includeSelectors: asArray(rule.textStrategy?.includeSelectors?.length ? rule.textStrategy.includeSelectors : (rule.contentSelector ? [rule.contentSelector] : [])),
    excludeSelectors: asArray(rule.textStrategy?.excludeSelectors?.length ? rule.textStrategy.excludeSelectors : rule.excludeSelectors),
  };

  const domain = String(rule.domain || '').trim().toLowerCase();
  const id = String(rule.id || `${domain || 'rule'}-${index + 1}`)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  const urlPattern = String(rule.urlPattern || (domain ? `*://${domain}/*` : '*://*/*')).trim();
  const type = ['comic', 'text', 'mixed'].includes(rule.type) ? rule.type : 'comic';
  const titleStrategy = normalizeTitleStrategy(rule.titleStrategy);
  const numberingStrategy = normalizeNumberingStrategy(rule.numberingStrategy);

  return {
    id,
    label: String(rule.label || id || `Rule ${index + 1}`),
    enabled: rule.enabled !== false,
    domain,
    urlPattern,
    type,
    imageStrategy,
    textStrategy,
    titleStrategy,
    numberingStrategy,

    // Legacy compatibility fields used by existing extraction code paths.
    imageSelector: imageStrategy.includeSelectors[0] || null,
    contentSelector: textStrategy.includeSelectors[0] || null,
    excludeSelectors: textStrategy.excludeSelectors.slice(),
    excludeImageDomains: imageStrategy.excludeDomains.slice(),

    titleOverride: String(rule.titleOverride || '').trim() || null,
    slugPattern: rule.slugPattern || null,
    trackVisits: rule.trackVisits !== false,
    versionOnChange: rule.versionOnChange === true,
    autoIncludePatterns: asArray(rule.autoIncludePatterns),
    autoExcludePatterns: asArray(rule.autoExcludePatterns),
  };
}

function isLikelyLegacyOverrideRule(rule) {
  if (!rule || typeof rule !== 'object') return false;
  if (!rule.id) return false;

  const hasNewShape = (
    rule.domain
    || rule.urlPattern
    || rule.type
    || rule.imageStrategy
    || rule.textStrategy
    || rule.numberingStrategy
  );
  if (hasNewShape) return false;

  const hasLegacyOverrideFields = (
    Object.prototype.hasOwnProperty.call(rule, 'enabled')
    || Object.prototype.hasOwnProperty.call(rule, 'titleOverride')
    || Object.prototype.hasOwnProperty.call(rule, 'autoIncludePatterns')
    || Object.prototype.hasOwnProperty.call(rule, 'autoExcludePatterns')
  );

  return hasLegacyOverrideFields;
}

function mergeLegacyOverrideRules(userRules) {
  const merged = BUILTIN_RULES.map((builtin) => {
    const override = (userRules || []).find((r) => r.id === builtin.id);
    return override ? { ...builtin, ...override } : { ...builtin };
  });

  const builtinIds = new Set(BUILTIN_RULES.map(r => r.id));
  for (const ur of (userRules || [])) {
    if (!builtinIds.has(ur.id)) merged.push({ ...ur });
  }

  return merged;
}

function createDefaultRule(url, type) {
  const safeType = ['comic', 'text', 'mixed'].includes(type) ? type : 'comic';

  let host = 'example.com';
  try {
    if (url) host = new URL(url).hostname || host;
  } catch {
    host = String(url || host).replace(/^https?:\/\//i, '').split('/')[0] || host;
  }

  const base = host.replace(/^www\./, '');
  const id = `${base}-${safeType}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  const label = `${base} - ${safeType[0].toUpperCase()}${safeType.slice(1)}`;

  return normalizeRule({
    id,
    label,
    enabled: true,
    domain: base,
    urlPattern: `*://${base}/*`,
    type: safeType,
    imageStrategy: {
      includeSelectors: safeType === 'comic' ? ['img'] : [],
      excludeSelectors: [],
      excludeDomains: [],
    },
    textStrategy: {
      includeSelectors: safeType === 'text' ? ['article, main'] : [],
      excludeSelectors: [],
    },
    titleStrategy: { ...DEFAULT_TITLE_STRATEGY },
    numberingStrategy: { ...DEFAULT_NUMBERING_STRATEGY },
  }, 0);
}

/**
 * Convert a URL glob (using * as wildcard) to a RegExp.
 */
function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp('^' + escaped + '$', 'i');
}

function matchRule(url, rules) {
  const normalized = Array.isArray(rules) ? rules : [];
  for (const rule of normalized) {
    if (!rule.enabled) continue;
    try {
      if (globToRegExp(rule.urlPattern).test(url)) return rule;
    } catch {
      continue;
    }
  }
  return null;
}

function cleanDocumentTitle(raw, domain) {
  const base = String(domain || '').split('.')[0];
  if (!base) return String(raw || '').trim();
  const re = new RegExp(`\\s*[\\-|]\\s*${base}[^\\-|]*$`, 'i');
  return String(raw || '').replace(re, '').trim();
}

function readTitleSource(step, rule, doc) {
  if (!step) return '';
  if (step.source === 'documentTitle') return cleanDocumentTitle(doc.title || '', rule.domain);
  if (step.source === 'ogTitle') {
    return doc.querySelector('meta[property="og:title"]')?.content?.trim() || '';
  }
  if (step.source === 'selector' && step.selector) {
    const el = doc.querySelector(step.selector);
    return el?.innerText?.trim() || el?.textContent?.trim() || '';
  }
  return '';
}

function extractTitle(rule, doc) {
  doc = doc || (typeof document !== 'undefined' ? document : null);
  if (!doc) return '';

  if (rule.titleOverride) return rule.titleOverride.trim();

  const strategy = normalizeTitleStrategy(rule.titleStrategy);
  const steps = [strategy.preferred, ...strategy.fallbacks];
  for (const step of steps) {
    const value = readTitleSource(step, rule, doc);
    if (value) return value;
  }

  const parts = (typeof location !== 'undefined' ? location.pathname : '').split('/').filter(Boolean);
  return parts[parts.length - 1] || 'untitled';
}

function extractNumbering(rule, opts) {
  opts = opts || {};
  const strategy = normalizeNumberingStrategy(rule?.numberingStrategy);
  if (!strategy.enabled || strategy.source === 'none') return null;

  const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
  let sourceText = '';

  if (strategy.source === 'url') sourceText = String(opts.url || (typeof location !== 'undefined' ? location.href : ''));
  if (strategy.source === 'title') sourceText = String(opts.title || '');
  if (strategy.source === 'selector') {
    if (!doc || !strategy.selector) return null;
    const el = doc.querySelector(strategy.selector);
    sourceText = el?.innerText?.trim() || el?.textContent?.trim() || '';
  }

  if (!sourceText) return null;

  let re;
  try {
    re = new RegExp(strategy.regex);
  } catch {
    return null;
  }

  const m = sourceText.match(re);
  if (!m) return null;
  const group = strategy.captureGroup || 1;
  return String(m[group] || m[0] || '').trim() || null;
}

function urlToSlug(url, rule) {
  let slug;

  if (rule.slugPattern) {
    const re = new RegExp(rule.slugPattern);
    const m = url.match(re);
    if (m) slug = m.slice(1).filter(Boolean).join('--');
  }

  if (!slug) {
    try {
      const u = new URL(url);
      slug = u.pathname.split('/').filter(Boolean).join('--');
    } catch {
      slug = String(url || '').replace(/[^a-z0-9]+/gi, '-');
    }
  }

  return slug.toLowerCase().replace(/[^a-z0-9\-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

/**
 * If userRules is undefined/null, return defaults.
 * If userRules is an array (including empty), normalize as-is.
 */
function mergeRules(userRules) {
  let source = Array.isArray(userRules) ? userRules : BUILTIN_RULES;

  if (Array.isArray(userRules) && userRules.length > 0 && userRules.every(isLikelyLegacyOverrideRule)) {
    source = mergeLegacyOverrideRules(userRules);
  }

  return source.map((rule, index) => normalizeRule(rule, index));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    BUILTIN_RULES,
    DEFAULT_TITLE_STRATEGY,
    DEFAULT_NUMBERING_STRATEGY,
    normalizeRule,
    createDefaultRule,
    globToRegExp,
    matchRule,
    extractTitle,
    extractNumbering,
    urlToSlug,
    mergeRules,
    cleanDocumentTitle,
  };
}
