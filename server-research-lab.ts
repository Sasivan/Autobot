import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import normalizeUrl from 'normalize-url';
import robotsParser from 'robots-parser';
import { parse as parseDomain } from 'tldts';
import { z } from 'zod';
import {
  cleanText,
  extractDomain,
  parseGithubRepoUrl,
  sanitizeAndNormalizeUrl,
  validatePublicTargetUrl,
} from './server-resource-enrichment.ts';

export const RESEARCH_CACHE_TTL_S = 24 * 60 * 60; // 24 hours
const ROBOTS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const FETCH_TIMEOUT_MS = 9000;
const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 1_200_000; // 1.2 MB
const MAX_API_BYTES = 512 * 1024; // 512 KB
const MAX_ROBOTS_BYTES = 128 * 1024; // 128 KB
const USER_AGENT = 'HikidashiResearchBot/1.0 (+local-knowledge-vault; respectful-single-page)';

export type ResearchErrorKind =
  | 'ssrf_blocked'
  | 'invalid_url'
  | 'dns_failed'
  | 'timeout'
  | 'http_error'
  | 'non_html'
  | 'rate_limited'
  | 'empty_metadata'
  | 'network_error'
  | 'no_url';

export interface RedirectHop {
  url: string;
  status: number;
  location: string;
  elapsed_ms: number;
}

export interface ResearchDependencyInfo {
  name: string;
  version: string;
  license: string;
  repository: string;
  offline_capable: boolean;
  stage: '3A' | '3B' | '3A & 3B';
  purpose: string;
}

export const ADOPTED_RESEARCH_DEPENDENCIES: ResearchDependencyInfo[] = [
  {
    name: 'linkedom',
    version: '0.18.15',
    license: 'ISC',
    repository: 'https://github.com/WebReflection/linkedom',
    offline_capable: true,
    stage: '3A & 3B',
    purpose: 'Fast, lightweight W3C DOM parser (built on htmlparser2 + css-select) for safe server-side HTML analysis without browser automation or parse5 advisory exposure.',
  },
  {
    name: '@mozilla/readability',
    version: '0.6.0',
    license: 'Apache-2.0',
    repository: 'https://github.com/mozilla/readability',
    offline_capable: true,
    stage: '3B',
    purpose: 'Mozilla Firefox Reader View article extractor for structured main content, byline, excerpt, word count, and reading time.',
  },
  {
    name: 'robots-parser',
    version: '3.1.2',
    license: 'MIT',
    repository: 'https://github.com/samclarke/robots-parser',
    offline_capable: true,
    stage: '3B',
    purpose: 'RFC 9309 compliant robots.txt parser reporting crawl allowance, crawl-delay directives, and declared sitemap URLs.',
  },
  {
    name: 'zod',
    version: '4.6.7',
    license: 'MIT',
    repository: 'https://github.com/colinhacks/zod',
    offline_capable: true,
    stage: '3A & 3B',
    purpose: 'Strict runtime validation for inspection requests, batch caps, and opt-in field application payloads.',
  },
  {
    name: 'normalize-url',
    version: '10.0.0',
    license: 'MIT',
    repository: 'https://github.com/sindresorhus/normalize-url',
    offline_capable: true,
    stage: '3A & 3B',
    purpose: 'Deterministic cache-key URL normalization and tracking parameter removal.',
  },
  {
    name: 'tldts',
    version: '7.6.10',
    license: 'MIT',
    repository: 'https://github.com/remusao/tldts',
    offline_capable: true,
    stage: '3A & 3B',
    purpose: 'Accurate public-suffix domain parsing for internal vs external link classification.',
  },
];

export const EnrichSingleSchema = z.object({
  force: z.boolean().optional().default(false),
});

export const EnrichBatchSchema = z.object({
  ids: z.array(z.number().int().positive()).max(15).optional(),
  only_pending: z.boolean().optional().default(true),
  limit: z.number().int().min(1).max(15).optional().default(5),
  force: z.boolean().optional().default(false),
});

export const ApplyEnrichmentSchema = z.object({
  apply_fields: z
    .array(z.enum(['canonical_name', 'canonical_url', 'curator_notes', 'user_tags']))
    .min(1, 'Select at least one field to apply.'),
});

export const InspectWebsiteSchema = z
  .object({
    registry_id: z.number().int().positive().optional().nullable(),
    url: z.string().trim().max(2048).optional().nullable(),
    force: z.boolean().optional().default(false),
    check_robots: z.boolean().optional().default(true),
  })
  .refine((d) => Boolean(d.registry_id || (d.url && d.url.trim())), {
    message: 'Provide a public http(s) URL or select a canonical resource.',
  });

export const InspectBatchSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(10),
  force: z.boolean().optional().default(false),
  check_robots: z.boolean().optional().default(true),
});

export function stripLoneSurrogates(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1];
        i++;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += input[i];
  }
  return out;
}

export function normalizeCacheKeyUrl(raw: string | null | undefined): string | null {
  const sanitized = sanitizeAndNormalizeUrl(raw);
  if (!sanitized) return null;
  try {
    return normalizeUrl(sanitized, {
      stripHash: true,
      stripWWW: false,
      removeTrailingSlash: true,
      sortQueryParameters: true,
      removeQueryParameters: [/^utm_/i, 'fbclid', 'gclid', 'igshid', 'igsh', 'ref', 'ref_src', 'si', 'spm'],
    });
  } catch {
    return sanitized;
  }
}

function classifyReason(reason: string): ResearchErrorKind {
  const r = reason.toLowerCase();
  if (r.includes('blocked') || r.includes('private') || r.includes('loopback') || r.includes('local')) {
    return 'ssrf_blocked';
  }
  if (r.includes('dns')) return 'dns_failed';
  if (r.includes('unsupported url scheme') || r.includes('invalid url') || r.includes('missing a hostname')) {
    return 'invalid_url';
  }
  return 'network_error';
}

function safeHref(raw: string | null | undefined, base: string): string | null {
  if (!raw) return null;
  return sanitizeAndNormalizeUrl(raw, base);
}

async function readBodyCappedBytes(resp: Response, maxBytes: number): Promise<{ text: string; bytes: number; truncated: boolean }> {
  if (!resp.body) return { text: '', bytes: 0, truncated: false };
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(value.slice(0, remaining));
          total += remaining;
        }
        truncated = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
  return { text: stripLoneSurrogates(decoded), bytes: total, truncated };
}

export interface SafeFetchTraceResult {
  ok: boolean;
  status: number | null;
  finalUrl: string;
  contentType: string;
  contentEncoding: string | null;
  body: string;
  contentBytes: number;
  truncated: boolean;
  responseTimeMs: number;
  redirectChain: RedirectHop[];
  headers: Record<string, string>;
  error: string | null;
  errorKind: ResearchErrorKind | null;
}

export async function safeFetchWithTrace(
  startUrl: string,
  opts: {
    accept: string;
    maxBytes?: number;
    timeoutMs?: number;
  }
): Promise<SafeFetchTraceResult> {
  const maxBytes = opts.maxBytes ?? MAX_HTML_BYTES;
  const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
  const tStart = Date.now();
  const redirectChain: RedirectHop[] = [];
  let currentUrl = startUrl;

  const initialSanitized = sanitizeAndNormalizeUrl(startUrl);
  if (!initialSanitized) {
    return {
      ok: false,
      status: null,
      finalUrl: startUrl,
      contentType: '',
      contentEncoding: null,
      body: '',
      contentBytes: 0,
      truncated: false,
      responseTimeMs: Date.now() - tStart,
      redirectChain,
      headers: {},
      error: 'URL must be a valid public http:// or https:// address.',
      errorKind: 'invalid_url',
    };
  }
  currentUrl = initialSanitized;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const hopStart = Date.now();
    const check = await validatePublicTargetUrl(currentUrl);
    if (!check.ok) {
      return {
        ok: false,
        status: null,
        finalUrl: currentUrl,
        contentType: '',
        contentEncoding: null,
        body: '',
        contentBytes: 0,
        truncated: false,
        responseTimeMs: Date.now() - tStart,
        redirectChain,
        headers: {},
        error: check.reason,
        errorKind: classifyReason(check.reason),
      };
    }

    let resp: Response;
    try {
      resp = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'User-Agent': USER_AGENT,
          Accept: opts.accept,
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = name === 'TimeoutError' || name === 'AbortError';
      return {
        ok: false,
        status: null,
        finalUrl: currentUrl,
        contentType: '',
        contentEncoding: null,
        body: '',
        contentBytes: 0,
        truncated: false,
        responseTimeMs: Date.now() - tStart,
        redirectChain,
        headers: {},
        error: isTimeout
          ? `Request timed out after ${Math.round(timeoutMs / 1000)}s.`
          : `Network request failed: ${msg.slice(0, 140)}`,
        errorKind: isTimeout ? 'timeout' : 'network_error',
      };
    }

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) {
        return {
          ok: false,
          status: resp.status,
          finalUrl: currentUrl,
          contentType: '',
          contentEncoding: null,
          body: '',
          contentBytes: 0,
          truncated: false,
          responseTimeMs: Date.now() - tStart,
          redirectChain,
          headers: {},
          error: `Redirect (${resp.status}) missing Location header.`,
          errorKind: 'http_error',
        };
      }
      const nextUrl = sanitizeAndNormalizeUrl(loc, currentUrl);
      if (!nextUrl) {
        return {
          ok: false,
          status: resp.status,
          finalUrl: currentUrl,
          contentType: '',
          contentEncoding: null,
          body: '',
          contentBytes: 0,
          truncated: false,
          responseTimeMs: Date.now() - tStart,
          redirectChain,
          headers: {},
          error: 'Redirect pointed to an unsupported or invalid URL scheme.',
          errorKind: 'ssrf_blocked',
        };
      }
      redirectChain.push({
        url: currentUrl,
        status: resp.status,
        location: nextUrl,
        elapsed_ms: Date.now() - hopStart,
      });
      currentUrl = nextUrl;
      continue;
    }

    const headerMap: Record<string, string> = {};
    resp.headers.forEach((v, k) => {
      headerMap[k.toLowerCase()] = v;
    });
    const contentType = (headerMap['content-type'] || '').toLowerCase();
    const contentEncoding = headerMap['content-encoding'] || null;
    const finalUrl = sanitizeAndNormalizeUrl(currentUrl) || currentUrl;

    if (!resp.ok) {
      const kind: ResearchErrorKind = resp.status === 429 ? 'rate_limited' : 'http_error';
      return {
        ok: false,
        status: resp.status,
        finalUrl,
        contentType,
        contentEncoding,
        body: '',
        contentBytes: 0,
        truncated: false,
        responseTimeMs: Date.now() - tStart,
        redirectChain,
        headers: headerMap,
        error: `HTTP ${resp.status} ${resp.statusText || 'Error'}`.trim(),
        errorKind: kind,
      };
    }

    const read = await readBodyCappedBytes(resp, maxBytes);
    return {
      ok: true,
      status: resp.status,
      finalUrl,
      contentType,
      contentEncoding,
      body: read.text,
      contentBytes: read.bytes,
      truncated: read.truncated,
      responseTimeMs: Date.now() - tStart,
      redirectChain,
      headers: headerMap,
      error: null,
      errorKind: null,
    };
  }

  return {
    ok: false,
    status: null,
    finalUrl: currentUrl,
    contentType: '',
    contentEncoding: null,
    body: '',
    contentBytes: 0,
    truncated: false,
    responseTimeMs: Date.now() - tStart,
    redirectChain,
    headers: {},
    error: `Too many redirects (exceeded ${MAX_REDIRECTS}).`,
    errorKind: 'http_error',
  };
}

// ---------- robots.txt cache + parser (RFC 9309) ----------
const robotsCache = new Map<string, { fetchedAt: number; text: string | null; status: number | null; error: string | null }>();

export interface RobotsCheckResult {
  checked: boolean;
  robots_url: string | null;
  status: number | null;
  allowed: boolean | null;
  crawl_delay: number | null;
  sitemaps: string[];
  error: string | null;
}

export async function checkRobotsTxt(targetUrl: string): Promise<RobotsCheckResult> {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { checked: false, robots_url: null, status: null, allowed: null, crawl_delay: null, sitemaps: [], error: 'Invalid URL.' };
  }
  const origin = parsed.origin;
  const robotsUrl = `${origin}/robots.txt`;

  let cached = robotsCache.get(origin);
  if (!cached || Date.now() - cached.fetchedAt > ROBOTS_CACHE_TTL_MS) {
    const res = await safeFetchWithTrace(robotsUrl, {
      accept: 'text/plain,*/*;q=0.5',
      maxBytes: MAX_ROBOTS_BYTES,
      timeoutMs: 5000,
    });
    if (res.ok && (!res.contentType || res.contentType.includes('text/plain') || res.contentType.includes('text/'))) {
      cached = { fetchedAt: Date.now(), text: res.body, status: res.status, error: null };
    } else if (res.status === 404 || res.status === 410) {
      cached = { fetchedAt: Date.now(), text: '', status: res.status, error: null };
    } else {
      cached = { fetchedAt: Date.now(), text: null, status: res.status, error: res.error || 'Could not retrieve robots.txt' };
    }
    robotsCache.set(origin, cached);
  }

  if (cached.text === null) {
    return {
      checked: true,
      robots_url: robotsUrl,
      status: cached.status,
      allowed: null,
      crawl_delay: null,
      sitemaps: [],
      error: cached.error,
    };
  }

  const parsedRobots = robotsParser(robotsUrl, cached.text);
  const allowed = parsedRobots.isAllowed(targetUrl, USER_AGENT);
  const crawlDelay = parsedRobots.getCrawlDelay(USER_AGENT) ?? parsedRobots.getCrawlDelay('*') ?? null;
  const sitemaps = parsedRobots
    .getSitemaps()
    .map((u) => sanitizeAndNormalizeUrl(u, origin))
    .filter((u): u is string => Boolean(u))
    .slice(0, 12);

  return {
    checked: true,
    robots_url: robotsUrl,
    status: cached.status,
    allowed: allowed === undefined ? true : Boolean(allowed),
    crawl_delay: typeof crawlDelay === 'number' && Number.isFinite(crawlDelay) ? crawlDelay : null,
    sitemaps,
    error: null,
  };
}

// ---------- Structured DOM Parser (linkedom + Readability) ----------
export interface ParsedWebsiteStructure {
  metadata: {
    title: string | null;
    og_title: string | null;
    twitter_title: string | null;
    description: string | null;
    og_description: string | null;
    site_name: string | null;
    canonical_url: string | null;
    author: string | null;
    published_at: string | null;
    language: string | null;
    charset: string | null;
    viewport: string | null;
    generator: string | null;
    robots_meta: string | null;
    theme_color: string | null;
    preview_image: string | null;
    favicon_url: string | null;
    manifest_url: string | null;
    feeds: { title: string | null; type: string; url: string }[];
    og_tag_count: number;
    twitter_tag_count: number;
  };
  structured_data: {
    json_ld_count: number;
    json_ld_types: string[];
    json_ld_errors: number;
    json_ld_samples: Record<string, unknown>[];
    microdata_item_count: number;
    has_opengraph: boolean;
    has_twitter_card: boolean;
  };
  content: {
    readability_used: boolean;
    article_title: string | null;
    byline: string | null;
    excerpt: string | null;
    word_count: number;
    reading_time_min: number;
    headings: { level: number; text: string }[];
    paragraph_count: number;
    list_item_count: number;
    code_block_count: number;
    table_count: number;
    link_counts: {
      total: number;
      internal: number;
      external: number;
      social: number;
      repo: number;
    };
    sample_links: { text: string; url: string; kind: string }[];
  };
  accessibility: {
    checks_passed: number;
    checks_total: number;
    has_lang: boolean;
    has_title: boolean;
    viewport_allows_zoom: boolean;
    h1_count: number;
    heading_level_skips: number;
    images_total: number;
    images_missing_alt: number;
    inputs_total: number;
    inputs_missing_label: number;
    empty_links: number;
    empty_buttons: number;
    landmark_count: number;
    has_skip_link: boolean;
    issues: { severity: 'high' | 'medium' | 'low'; rule: string; detail: string }[];
  };
  performance: {
    html_bytes: number;
    inline_script_count: number;
    inline_script_bytes: number;
    external_script_count: number;
    render_blocking_scripts: number;
    inline_style_bytes: number;
    stylesheet_count: number;
    image_count: number;
    lazy_image_count: number;
    preload_or_preconnect_count: number;
    content_encoding: string | null;
    response_time_ms: number;
    truncated: boolean;
  };
  provenance: Record<string, string>;
}

const SOCIAL_HOSTS = new Set([
  'x.com', 'twitter.com', 'reddit.com', 'instagram.com', 'linkedin.com',
  'facebook.com', 'threads.net', 'threads.com', 'tiktok.com', 'bsky.app', 'youtube.com', 'youtu.be',
]);

function baseRegistrableDomain(urlStr: string): string | null {
  try {
    const parsed = parseDomain(urlStr);
    return parsed.domain || parsed.hostname || null;
  } catch {
    return extractDomain(urlStr);
  }
}

export function analyzeHtmlWithLinkedom(
  rawHtml: string,
  baseUrl: string,
  netInfo: { htmlBytes: number; contentEncoding: string | null; responseTimeMs: number; truncated: boolean }
): ParsedWebsiteStructure {
  const html = stripLoneSurrogates(rawHtml);
  const { document } = parseHTML(html);

  const provenance: Record<string, string> = {
    dom_parser: 'linkedom 0.18.15 (ISC)',
    content_extractor: '@mozilla/readability 0.6.0 (Apache-2.0)',
  };

  // Meta tags
  const metaMap = new Map<string, string>();
  let ogTagCount = 0;
  let twitterTagCount = 0;
  for (const el of Array.from(document.querySelectorAll('meta'))) {
    const prop = (el.getAttribute('property') || '').trim().toLowerCase();
    const name = (el.getAttribute('name') || '').trim().toLowerCase();
    const key = prop || name;
    const content = (el.getAttribute('content') || '').trim();
    if (prop.startsWith('og:')) ogTagCount++;
    if (name.startsWith('twitter:') || prop.startsWith('twitter:')) twitterTagCount++;
    if (key && content && !metaMap.has(key)) {
      metaMap.set(key, content);
    }
  }

  const charsetEl = document.querySelector('meta[charset]');
  const charset = charsetEl?.getAttribute('charset')?.trim() || null;
  const htmlLang = document.documentElement?.getAttribute('lang')?.trim() || null;
  const titleTag = cleanText(document.querySelector('title')?.textContent, 240);
  const ogTitle = cleanText(metaMap.get('og:title'), 240);
  const twitterTitle = cleanText(metaMap.get('twitter:title'), 240);
  const ogDesc = cleanText(metaMap.get('og:description'), 500);
  const metaDesc = cleanText(metaMap.get('description'), 500) || cleanText(metaMap.get('twitter:description'), 500);
  const siteName = cleanText(metaMap.get('og:site_name'), 120);
  const authorMeta = cleanText(metaMap.get('author') || metaMap.get('article:author'), 160);
  const publishedMeta =
    cleanText(
      metaMap.get('article:published_time') || metaMap.get('date') || metaMap.get('pubdate') || metaMap.get('dc.date.issued'),
      80
    ) || null;
  const viewport = cleanText(metaMap.get('viewport'), 180);
  const generator = cleanText(metaMap.get('generator'), 120);
  const robotsMeta = cleanText(metaMap.get('robots'), 120);
  const themeColor = cleanText(metaMap.get('theme-color'), 40);

  let canonicalUrl: string | null = null;
  let faviconUrl: string | null = null;
  let manifestUrl: string | null = null;
  let preloadOrPreconnectCount = 0;
  let stylesheetCount = 0;
  const feeds: { title: string | null; type: string; url: string }[] = [];

  for (const el of Array.from(document.querySelectorAll('link'))) {
    const rels = (el.getAttribute('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
    const href = el.getAttribute('href');
    if (!href) continue;
    if (!canonicalUrl && rels.includes('canonical')) canonicalUrl = safeHref(href, baseUrl);
    if (!faviconUrl && (rels.includes('icon') || rels.includes('apple-touch-icon'))) faviconUrl = safeHref(href, baseUrl);
    if (!manifestUrl && rels.includes('manifest')) manifestUrl = safeHref(href, baseUrl);
    if (rels.includes('stylesheet')) stylesheetCount++;
    if (rels.includes('preload') || rels.includes('preconnect') || rels.includes('dns-prefetch')) {
      preloadOrPreconnectCount++;
    }
    if (rels.includes('alternate')) {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (type.includes('rss') || type.includes('atom') || type.includes('feed+json')) {
        const feedUrl = safeHref(href, baseUrl);
        if (feedUrl && feeds.length < 8) {
          feeds.push({ title: cleanText(el.getAttribute('title'), 120), type, url: feedUrl });
        }
      }
    }
  }
  if (!canonicalUrl) {
    canonicalUrl = safeHref(metaMap.get('og:url'), baseUrl);
  }
  const previewImage = safeHref(metaMap.get('og:image') || metaMap.get('twitter:image'), baseUrl);

  if (ogTitle) provenance.title = 'og:title';
  else if (twitterTitle) provenance.title = 'twitter:title';
  else if (titleTag) provenance.title = 'html:<title>';

  if (ogDesc) provenance.description = 'og:description';
  else if (metaMap.get('description')) provenance.description = 'meta:description';
  else if (metaMap.get('twitter:description')) provenance.description = 'twitter:description';

  // JSON-LD structured data
  const jsonLdScripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
  const jsonLdTypes = new Set<string>();
  const jsonLdSamples: Record<string, unknown>[] = [];
  let jsonLdErrors = 0;

  const collectLdTypes = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(collectLdTypes);
      return;
    }
    const obj = node as Record<string, unknown>;
    const t = obj['@type'];
    if (typeof t === 'string') jsonLdTypes.add(t);
    else if (Array.isArray(t)) {
      t.forEach((x) => {
        if (typeof x === 'string') jsonLdTypes.add(x);
      });
    }
    if (Array.isArray(obj['@graph'])) collectLdTypes(obj['@graph']);
  };

  for (const s of jsonLdScripts.slice(0, 10)) {
    const raw = (s.textContent || '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      collectLdTypes(parsed);
      if (jsonLdSamples.length < 3 && parsed && typeof parsed === 'object') {
        const sampleObj = Array.isArray(parsed) ? (parsed[0] as Record<string, unknown>) : (parsed as Record<string, unknown>);
        if (sampleObj && typeof sampleObj === 'object') {
          const compact: Record<string, unknown> = {};
          for (const k of ['@context', '@type', 'name', 'headline', 'description', 'url', 'author', 'datePublished', 'license', 'programmingLanguage']) {
            if (k in sampleObj && sampleObj[k] !== undefined) {
              const val = sampleObj[k];
              compact[k] = typeof val === 'string' ? val.slice(0, 220) : val;
            }
          }
          if (Object.keys(compact).length > 0) jsonLdSamples.push(compact);
        }
      }
    } catch {
      jsonLdErrors++;
    }
  }
  if (jsonLdScripts.length > 0) provenance.structured_data = 'script[type="application/ld+json"]';
  const microdataCount = document.querySelectorAll('[itemscope]').length;

  // Heading outline & content stats
  const headingEls = Array.from(document.querySelectorAll('h1, h2, h3, h4'));
  const headings: { level: number; text: string }[] = [];
  let h1Count = 0;
  let headingSkips = 0;
  let prevHeadingLevel = 0;
  for (const h of headingEls) {
    const lvl = Number(h.tagName.slice(1));
    if (lvl === 1) h1Count++;
    if (prevHeadingLevel > 0 && lvl > prevHeadingLevel + 1) headingSkips++;
    prevHeadingLevel = lvl;
    const text = cleanText(h.textContent, 160);
    if (text && headings.length < 40) {
      headings.push({ level: lvl, text });
    }
  }

  // Links classification
  const baseDom = baseRegistrableDomain(baseUrl);
  const allLinks = Array.from(document.querySelectorAll('a[href]'));
  const linkCounts = { total: allLinks.length, internal: 0, external: 0, social: 0, repo: 0 };
  const sampleLinks: { text: string; url: string; kind: string }[] = [];
  const seenUrls = new Set<string>();
  let emptyLinks = 0;

  for (const a of allLinks) {
    const text = cleanText(a.textContent, 90);
    const aria = cleanText(a.getAttribute('aria-label') || a.getAttribute('title'), 90);
    const hasImgAlt = Boolean(a.querySelector('img[alt]')?.getAttribute('alt')?.trim());
    if (!text && !aria && !hasImgAlt) emptyLinks++;

    const href = safeHref(a.getAttribute('href'), baseUrl);
    if (!href) continue;
    let kind = 'external';
    if (parseGithubRepoUrl(href)) {
      kind = 'repo';
      linkCounts.repo++;
    } else {
      const ld = baseRegistrableDomain(href);
      if (ld && baseDom && ld === baseDom) {
        kind = 'internal';
        linkCounts.internal++;
      } else if (ld && SOCIAL_HOSTS.has(ld)) {
        kind = 'social';
        linkCounts.social++;
      } else {
        linkCounts.external++;
      }
    }
    if (!seenUrls.has(href) && sampleLinks.length < 24) {
      seenUrls.add(href);
      sampleLinks.push({ text: text || aria || href.slice(0, 60), url: href, kind });
    }
  }

  // Accessibility structural checks (deterministic, honest heuristic)
  const imgs = Array.from(document.querySelectorAll('img'));
  let imagesMissingAlt = 0;
  let lazyImages = 0;
  for (const img of imgs) {
    if (!img.hasAttribute('alt')) imagesMissingAlt++;
    if ((img.getAttribute('loading') || '').toLowerCase() === 'lazy') lazyImages++;
  }

  const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), select, textarea'));
  let inputsMissingLabel = 0;
  for (const inp of inputs) {
    const id = inp.getAttribute('id');
    const hasForLabel = id ? Boolean(document.querySelector(`label[for="${id.replace(/"/g, '\\"')}"]`)) : false;
    const hasAria = Boolean(inp.getAttribute('aria-label')?.trim() || inp.getAttribute('aria-labelledby')?.trim() || inp.getAttribute('title')?.trim());
    const wrappedInLabel = Boolean(inp.closest('label'));
    if (!hasForLabel && !hasAria && !wrappedInLabel) inputsMissingLabel++;
  }

  const buttons = Array.from(document.querySelectorAll('button'));
  let emptyButtons = 0;
  for (const btn of buttons) {
    const text = cleanText(btn.textContent, 80);
    const aria = cleanText(btn.getAttribute('aria-label') || btn.getAttribute('title'), 80);
    if (!text && !aria) emptyButtons++;
  }

  const landmarkCount = document.querySelectorAll('main, nav, header, footer, aside, [role="main"], [role="navigation"]').length;
  const hasSkipLink = Boolean(
    Array.from(document.querySelectorAll('a[href^="#"]')).some((a) =>
      /skip\s+to\s+(main|content)/i.test(a.textContent || '')
    )
  );
  const viewportAllowsZoom = !(viewport && (/user-scalable\s*=\s*(no|0)/i.test(viewport) || /maximum-scale\s*=\s*1(\.0)?(\D|$)/i.test(viewport)));

  const a11yIssues: { severity: 'high' | 'medium' | 'low'; rule: string; detail: string }[] = [];
  const a11yChecks = [
    { ok: Boolean(htmlLang), sev: 'medium' as const, rule: 'html-lang', detail: htmlLang ? 'OK' : 'Missing lang attribute on <html> element.' },
    { ok: Boolean(titleTag), sev: 'high' as const, rule: 'document-title', detail: titleTag ? 'OK' : 'Missing non-empty <title> element.' },
    { ok: viewportAllowsZoom, sev: 'medium' as const, rule: 'viewport-zoom', detail: viewportAllowsZoom ? 'OK' : 'Viewport meta disables or restricts user pinch-zoom.' },
    { ok: h1Count === 1, sev: 'low' as const, rule: 'single-h1', detail: h1Count === 0 ? 'No <h1> heading detected.' : h1Count > 1 ? `Found ${h1Count} <h1> elements.` : 'OK' },
    { ok: headingSkips === 0, sev: 'low' as const, rule: 'heading-order', detail: headingSkips > 0 ? `Detected ${headingSkips} skipped heading level(s).` : 'OK' },
    { ok: imagesMissingAlt === 0, sev: 'high' as const, rule: 'img-alt', detail: imagesMissingAlt > 0 ? `${imagesMissingAlt} of ${imgs.length} image(s) missing alt attribute.` : 'OK' },
    { ok: inputsMissingLabel === 0, sev: 'high' as const, rule: 'form-label', detail: inputsMissingLabel > 0 ? `${inputsMissingLabel} of ${inputs.length} form control(s) missing accessible label.` : 'OK' },
    { ok: emptyLinks === 0, sev: 'medium' as const, rule: 'link-name', detail: emptyLinks > 0 ? `${emptyLinks} link(s) appear to have no accessible text.` : 'OK' },
    { ok: emptyButtons === 0, sev: 'medium' as const, rule: 'button-name', detail: emptyButtons > 0 ? `${emptyButtons} button(s) appear to have no accessible text.` : 'OK' },
    { ok: landmarkCount > 0, sev: 'low' as const, rule: 'landmarks', detail: landmarkCount === 0 ? 'No semantic HTML landmarks (<main>, <nav>, <header>, <footer>) detected.' : 'OK' },
  ];
  let checksPassed = 0;
  for (const c of a11yChecks) {
    if (c.ok) checksPassed++;
    else a11yIssues.push({ severity: c.sev, rule: c.rule, detail: c.detail });
  }

  // Performance signals (static HTML structural metrics)
  let inlineScriptCount = 0;
  let inlineScriptBytes = 0;
  let externalScriptCount = 0;
  let renderBlockingScripts = 0;
  for (const s of Array.from(document.querySelectorAll('script'))) {
    const type = (s.getAttribute('type') || '').toLowerCase();
    if (type === 'application/ld+json' || type === 'application/json') continue;
    const src = s.getAttribute('src');
    if (src) {
      externalScriptCount++;
      const inHead = Boolean(s.closest('head'));
      const asyncOrDefer = s.hasAttribute('async') || s.hasAttribute('defer') || type === 'module';
      if (inHead && !asyncOrDefer) renderBlockingScripts++;
    } else {
      inlineScriptCount++;
      inlineScriptBytes += Buffer.byteLength(s.textContent || '', 'utf8');
    }
  }
  let inlineStyleBytes = 0;
  for (const st of Array.from(document.querySelectorAll('style'))) {
    inlineStyleBytes += Buffer.byteLength(st.textContent || '', 'utf8');
  }

  // Paragraph / list / code / table counts
  const paragraphCount = document.querySelectorAll('p').length;
  const listItemCount = document.querySelectorAll('li').length;
  const codeBlockCount = document.querySelectorAll('pre').length;
  const tableCount = document.querySelectorAll('table').length;

  // Readability extraction on a cloned DOM (must run after inspecting raw scripts/styles)
  let readabilityUsed = false;
  let articleTitle: string | null = null;
  let byline: string | null = null;
  let excerpt: string | null = null;
  let wordCount = 0;

  try {
    const parsedForRead = parseHTML(html);
    const reader = new Readability(parsedForRead.document as unknown as Document);
    const article = reader.parse();
    if (article && (article.textContent || '').trim().length > 40) {
      readabilityUsed = true;
      articleTitle = cleanText(article.title, 240);
      byline = cleanText(article.byline, 160);
      excerpt = cleanText(article.excerpt, 320);
      wordCount = (article.textContent || '').trim().split(/\s+/).filter(Boolean).length;
    }
  } catch {
    readabilityUsed = false;
  }

  if (!readabilityUsed) {
    const bodyText = cleanText(document.body?.textContent || '', 30000) || '';
    wordCount = bodyText ? bodyText.split(/\s+/).filter(Boolean).length : 0;
    excerpt = bodyText ? bodyText.slice(0, 280) : null;
    provenance.content_extractor = 'linkedom textContent fallback';
  }
  const readingTimeMin = wordCount > 0 ? Math.max(1, Math.round(wordCount / 220)) : 0;

  return {
    metadata: {
      title: ogTitle || twitterTitle || titleTag,
      og_title: ogTitle,
      twitter_title: twitterTitle,
      description: ogDesc || metaDesc,
      og_description: ogDesc,
      site_name: siteName,
      canonical_url: canonicalUrl,
      author: authorMeta || byline,
      published_at: publishedMeta,
      language: htmlLang,
      charset,
      viewport,
      generator,
      robots_meta: robotsMeta,
      theme_color: themeColor,
      preview_image: previewImage,
      favicon_url: faviconUrl,
      manifest_url: manifestUrl,
      feeds,
      og_tag_count: ogTagCount,
      twitter_tag_count: twitterTagCount,
    },
    structured_data: {
      json_ld_count: jsonLdScripts.length,
      json_ld_types: Array.from(jsonLdTypes).slice(0, 20),
      json_ld_errors: jsonLdErrors,
      json_ld_samples: jsonLdSamples,
      microdata_item_count: microdataCount,
      has_opengraph: ogTagCount > 0,
      has_twitter_card: twitterTagCount > 0,
    },
    content: {
      readability_used: readabilityUsed,
      article_title: articleTitle || ogTitle || titleTag,
      byline,
      excerpt,
      word_count: wordCount,
      reading_time_min: readingTimeMin,
      headings,
      paragraph_count: paragraphCount,
      list_item_count: listItemCount,
      code_block_count: codeBlockCount,
      table_count: tableCount,
      link_counts: linkCounts,
      sample_links: sampleLinks,
    },
    accessibility: {
      checks_passed: checksPassed,
      checks_total: a11yChecks.length,
      has_lang: Boolean(htmlLang),
      has_title: Boolean(titleTag),
      viewport_allows_zoom: viewportAllowsZoom,
      h1_count: h1Count,
      heading_level_skips: headingSkips,
      images_total: imgs.length,
      images_missing_alt: imagesMissingAlt,
      inputs_total: inputs.length,
      inputs_missing_label: inputsMissingLabel,
      empty_links: emptyLinks,
      empty_buttons: emptyButtons,
      landmark_count: landmarkCount,
      has_skip_link: hasSkipLink,
      issues: a11yIssues,
    },
    performance: {
      html_bytes: netInfo.htmlBytes,
      inline_script_count: inlineScriptCount,
      inline_script_bytes: inlineScriptBytes,
      external_script_count: externalScriptCount,
      render_blocking_scripts: renderBlockingScripts,
      inline_style_bytes: inlineStyleBytes,
      stylesheet_count: stylesheetCount,
      image_count: imgs.length,
      lazy_image_count: lazyImages,
      preload_or_preconnect_count: preloadOrPreconnectCount,
      content_encoding: netInfo.contentEncoding,
      response_time_ms: netInfo.responseTimeMs,
      truncated: netInfo.truncated,
    },
    provenance,
  };
}

// ---------- Stage 3A: Resource Enrichment ----------
export interface CentralResourceForEnrich {
  id: number;
  canonical_name: string;
  canonical_url: string | null;
  domain: string | null;
  resource_type: string;
  category: string;
  subcategory: string;
  curator_notes: string | null;
  user_tags: string[];
}

export interface Stage3AEnrichmentRecord {
  status: 'enriched' | 'partial' | 'failed' | 'unavailable';
  enrichment_source: 'github_api' | 'npm_registry' | 'pypi_json' | 'crossref_api' | 'html_meta' | 'json_ld' | 'none';
  target_url: string | null;
  final_url: string | null;
  canonical_url: string | null;
  domain: string | null;
  http_status: number | null;
  official_title: string | null;
  site_name: string | null;
  description: string | null;
  author: string | null;
  language: string | null;
  license: string | null;
  published_at: string | null;
  preview_image: string | null;
  favicon_url: string | null;
  tags: string[];
  provider_meta: Record<string, unknown>;
  provenance: Record<string, string>;
  conflicts: { field: string; current: string | null; enriched: string; source: string }[];
  redirect_chain: RedirectHop[];
  cache_expires_at: number | null;
  last_checked_at: number;
  last_success_at: number | null;
  last_error: string | null;
  error_kind: ResearchErrorKind | null;
  preserved_previous: boolean;
  response_time_ms: number | null;
  content_bytes: number | null;
}

function parseNpmPackage(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'npmjs.com') return null;
    const m = /^\/package\/(@[^/]+\/[^/]+|[^/]+)/.exec(u.pathname);
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

function parsePyPiPackage(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'pypi.org') return null;
    const m = /^\/project\/([^/]+)/.exec(u.pathname);
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

function parseDoi(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'doi.org' || host === 'dx.doi.org') {
      const doi = u.pathname.replace(/^\/+/, '');
      return /^10\.\d{4,9}\/.+/.test(doi) ? doi : null;
    }
    return null;
  } catch {
    return null;
  }
}

function computeEnrichmentConflicts(
  res: CentralResourceForEnrich,
  fields: {
    official_title: string | null;
    canonical_url: string | null;
    description: string | null;
    tags: string[];
  },
  source: string
): { field: string; current: string | null; enriched: string; source: string }[] {
  const conflicts: { field: string; current: string | null; enriched: string; source: string }[] = [];
  if (fields.official_title && fields.official_title.toLowerCase() !== res.canonical_name.toLowerCase()) {
    conflicts.push({
      field: 'canonical_name',
      current: res.canonical_name,
      enriched: fields.official_title,
      source,
    });
  }
  if (fields.canonical_url && res.canonical_url) {
    const curN = normalizeCacheKeyUrl(res.canonical_url);
    const enrN = normalizeCacheKeyUrl(fields.canonical_url);
    if (curN && enrN && curN !== enrN) {
      conflicts.push({
        field: 'canonical_url',
        current: res.canonical_url,
        enriched: fields.canonical_url,
        source,
      });
    }
  }
  if (fields.description && (!res.curator_notes || res.curator_notes.trim() !== fields.description.trim())) {
    conflicts.push({
      field: 'curator_notes',
      current: res.curator_notes,
      enriched: fields.description,
      source,
    });
  }
  const existingTags = new Set(res.user_tags.map((t) => t.toLowerCase()));
  const newTags = fields.tags.filter((t) => !existingTags.has(t.toLowerCase()));
  if (newTags.length > 0) {
    conflicts.push({
      field: 'user_tags',
      current: res.user_tags.join(', ') || null,
      enriched: newTags.join(', '),
      source,
    });
  }
  return conflicts;
}

function preservePrevEnrichment(
  prev: Partial<Stage3AEnrichmentRecord> | null | undefined,
  targetUrl: string | null,
  nowS: number,
  error: string,
  errorKind: ResearchErrorKind,
  status: 'failed' | 'unavailable',
  httpStatus: number | null = null,
  finalUrl: string | null = null,
  redirectChain: RedirectHop[] = [],
  responseTimeMs: number | null = null
): Stage3AEnrichmentRecord {
  const hasPrev = Boolean(prev && (prev.official_title || prev.description || prev.site_name || prev.preview_image));
  return {
    status,
    enrichment_source: hasPrev && prev?.enrichment_source ? prev.enrichment_source : 'none',
    target_url: targetUrl,
    final_url: finalUrl ?? (hasPrev ? prev!.final_url ?? null : null),
    canonical_url: hasPrev ? prev!.canonical_url ?? null : targetUrl,
    domain: hasPrev ? prev!.domain ?? null : extractDomain(targetUrl),
    http_status: httpStatus ?? (hasPrev ? prev!.http_status ?? null : null),
    official_title: hasPrev ? prev!.official_title ?? null : null,
    site_name: hasPrev ? prev!.site_name ?? null : null,
    description: hasPrev ? prev!.description ?? null : null,
    author: hasPrev ? prev!.author ?? null : null,
    language: hasPrev ? prev!.language ?? null : null,
    license: hasPrev ? prev!.license ?? null : null,
    published_at: hasPrev ? prev!.published_at ?? null : null,
    preview_image: hasPrev ? prev!.preview_image ?? null : null,
    favicon_url: hasPrev ? prev!.favicon_url ?? null : null,
    tags: hasPrev && Array.isArray(prev!.tags) ? prev!.tags : [],
    provider_meta: hasPrev && prev!.provider_meta ? prev!.provider_meta : {},
    provenance: hasPrev && prev!.provenance ? prev!.provenance : {},
    conflicts: hasPrev && Array.isArray(prev!.conflicts) ? prev!.conflicts : [],
    redirect_chain: redirectChain,
    cache_expires_at: nowS + 15 * 60, // short negative cache (15 min)
    last_checked_at: nowS,
    last_success_at: prev?.last_success_at ?? null,
    last_error: error.slice(0, 280),
    error_kind: errorKind,
    preserved_previous: hasPrev,
    response_time_ms: responseTimeMs,
    content_bytes: null,
  };
}

export async function enrichCentralResource(
  resource: CentralResourceForEnrich,
  previous: Partial<Stage3AEnrichmentRecord> | null,
  opts: { force?: boolean } = {}
): Promise<{ cached: boolean; record: Stage3AEnrichmentRecord }> {
  const nowS = Math.floor(Date.now() / 1000);

  if (
    !opts.force &&
    previous &&
    (previous.status === 'enriched' || previous.status === 'partial') &&
    previous.cache_expires_at &&
    previous.cache_expires_at > nowS
  ) {
    return { cached: true, record: previous as Stage3AEnrichmentRecord };
  }

  const targetUrl = sanitizeAndNormalizeUrl(resource.canonical_url);
  if (!targetUrl) {
    return {
      cached: false,
      record: preservePrevEnrichment(
        previous,
        resource.canonical_url,
        nowS,
        resource.canonical_url
          ? 'Resource URL is not a valid public HTTP/HTTPS URL.'
          : 'This canonical resource has no associated public URL.',
        resource.canonical_url ? 'invalid_url' : 'no_url',
        'unavailable'
      ),
    };
  }

  // 1) GitHub repository public API (unauthenticated)
  const ghRepo = parseGithubRepoUrl(targetUrl);
  if (ghRepo) {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(ghRepo.owner)}/${encodeURIComponent(ghRepo.repo)}`;
    const res = await safeFetchWithTrace(apiUrl, { accept: 'application/vnd.github+json', maxBytes: MAX_API_BYTES });
    if (res.ok) {
      try {
        const d = JSON.parse(res.body) as Record<string, any>;
        const license = typeof d.license?.spdx_id === 'string' ? d.license.spdx_id : typeof d.license?.name === 'string' ? d.license.name : null;
        const topics = Array.isArray(d.topics) ? d.topics.filter((t: unknown): t is string => typeof t === 'string').slice(0, 12) : [];
        const officialTitle = cleanText(d.full_name || `${ghRepo.owner}/${ghRepo.repo}`, 200);
        const description = cleanText(d.description, 500);
        const canonicalUrl = sanitizeAndNormalizeUrl(d.html_url || targetUrl) || targetUrl;
        const author = cleanText(d.owner?.login || ghRepo.owner, 120);
        const language = cleanText(d.language, 60);
        const previewImage = sanitizeAndNormalizeUrl(d.owner?.avatar_url);
        const status: 'enriched' | 'partial' = officialTitle && description ? 'enriched' : 'partial';
        const record: Stage3AEnrichmentRecord = {
          status,
          enrichment_source: 'github_api',
          target_url: targetUrl,
          final_url: canonicalUrl,
          canonical_url: canonicalUrl,
          domain: 'github.com',
          http_status: res.status,
          official_title: officialTitle,
          site_name: 'GitHub',
          description,
          author,
          language,
          license,
          published_at: typeof d.pushed_at === 'string' ? d.pushed_at : null,
          preview_image: previewImage,
          favicon_url: 'https://github.com/favicon.ico',
          tags: topics,
          provider_meta: {
            stars: typeof d.stargazers_count === 'number' ? d.stargazers_count : null,
            forks: typeof d.forks_count === 'number' ? d.forks_count : null,
            open_issues: typeof d.open_issues_count === 'number' ? d.open_issues_count : null,
            default_branch: typeof d.default_branch === 'string' ? d.default_branch : null,
            archived: Boolean(d.archived),
            homepage: sanitizeAndNormalizeUrl(d.homepage),
          },
          provenance: {
            official_title: 'github_api:full_name',
            description: 'github_api:description',
            license: 'github_api:license.spdx_id',
            language: 'github_api:language',
            tags: 'github_api:topics',
          },
          conflicts: computeEnrichmentConflicts(resource, { official_title: officialTitle, canonical_url: canonicalUrl, description, tags: topics }, 'github_api'),
          redirect_chain: res.redirectChain,
          cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
          last_checked_at: nowS,
          last_success_at: nowS,
          last_error: null,
          error_kind: null,
          preserved_previous: false,
          response_time_ms: res.responseTimeMs,
          content_bytes: res.contentBytes,
        };
        return { cached: false, record };
      } catch {
        // fall through to honest failure
      }
    }
    if (res.status !== 403 && res.status !== 429) {
      return {
        cached: false,
        record: preservePrevEnrichment(previous, targetUrl, nowS, res.error || 'GitHub API response invalid.', res.errorKind || 'http_error', 'failed', res.status, res.finalUrl, res.redirectChain, res.responseTimeMs),
      };
    }
    // Rate-limited (403/429) -> fall through to public HTML metadata
  }

  // 2) npm Registry public JSON
  const npmPkg = parseNpmPackage(targetUrl);
  if (npmPkg) {
    const apiUrl = `https://registry.npmjs.org/${encodeURIComponent(npmPkg)}`;
    const res = await safeFetchWithTrace(apiUrl, { accept: 'application/json', maxBytes: MAX_API_BYTES });
    if (res.ok) {
      try {
        const d = JSON.parse(res.body) as Record<string, any>;
        const latestVer = typeof d['dist-tags']?.latest === 'string' ? d['dist-tags'].latest : null;
        const verObj = (latestVer && d.versions?.[latestVer]) || d;
        const officialTitle = cleanText(d.name || npmPkg, 180);
        const description = cleanText(d.description || verObj.description, 500);
        const license = typeof d.license === 'string' ? d.license : typeof verObj.license === 'string' ? verObj.license : null;
        const keywords = Array.isArray(d.keywords) ? d.keywords.filter((t: unknown): t is string => typeof t === 'string').slice(0, 12) : [];
        const homepage = sanitizeAndNormalizeUrl(d.homepage || verObj.homepage) || targetUrl;
        const record: Stage3AEnrichmentRecord = {
          status: officialTitle && description ? 'enriched' : 'partial',
          enrichment_source: 'npm_registry',
          target_url: targetUrl,
          final_url: targetUrl,
          canonical_url: homepage,
          domain: extractDomain(homepage) || 'npmjs.com',
          http_status: res.status,
          official_title: officialTitle,
          site_name: 'npm',
          description,
          author: cleanText(typeof d.author === 'object' ? d.author?.name : d.author, 120),
          language: 'JavaScript / TypeScript',
          license,
          published_at: latestVer && typeof d.time?.[latestVer] === 'string' ? d.time[latestVer] : null,
          preview_image: null,
          favicon_url: 'https://www.npmjs.com/favicon.ico',
          tags: keywords,
          provider_meta: { latest_version: latestVer, homepage },
          provenance: {
            official_title: 'npm_registry:name',
            description: 'npm_registry:description',
            license: 'npm_registry:license',
            tags: 'npm_registry:keywords',
          },
          conflicts: computeEnrichmentConflicts(resource, { official_title: officialTitle, canonical_url: homepage, description, tags: keywords }, 'npm_registry'),
          redirect_chain: res.redirectChain,
          cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
          last_checked_at: nowS,
          last_success_at: nowS,
          last_error: null,
          error_kind: null,
          preserved_previous: false,
          response_time_ms: res.responseTimeMs,
          content_bytes: res.contentBytes,
        };
        return { cached: false, record };
      } catch {
        // fall through
      }
    }
  }

  // 3) PyPI public JSON
  const pypiPkg = parsePyPiPackage(targetUrl);
  if (pypiPkg) {
    const apiUrl = `https://pypi.org/pypi/${encodeURIComponent(pypiPkg)}/json`;
    const res = await safeFetchWithTrace(apiUrl, { accept: 'application/json', maxBytes: MAX_API_BYTES });
    if (res.ok) {
      try {
        const d = JSON.parse(res.body) as Record<string, any>;
        const info = (d.info && typeof d.info === 'object' ? d.info : {}) as Record<string, any>;
        const officialTitle = cleanText(info.name || pypiPkg, 180);
        const description = cleanText(info.summary, 500);
        const keywords = typeof info.keywords === 'string'
          ? info.keywords.split(/[,\s]+/).map((k: string) => k.trim()).filter(Boolean).slice(0, 12)
          : [];
        const canonicalUrl = sanitizeAndNormalizeUrl(info.home_page || info.project_url || targetUrl) || targetUrl;
        const record: Stage3AEnrichmentRecord = {
          status: officialTitle && description ? 'enriched' : 'partial',
          enrichment_source: 'pypi_json',
          target_url: targetUrl,
          final_url: targetUrl,
          canonical_url: canonicalUrl,
          domain: extractDomain(canonicalUrl) || 'pypi.org',
          http_status: res.status,
          official_title: officialTitle,
          site_name: 'PyPI',
          description,
          author: cleanText(info.author || info.maintainer, 120),
          language: 'Python',
          license: cleanText(info.license, 80),
          published_at: null,
          preview_image: null,
          favicon_url: 'https://pypi.org/static/images/favicon.ico',
          tags: keywords,
          provider_meta: { version: typeof info.version === 'string' ? info.version : null, requires_python: info.requires_python || null },
          provenance: {
            official_title: 'pypi_json:info.name',
            description: 'pypi_json:info.summary',
            license: 'pypi_json:info.license',
          },
          conflicts: computeEnrichmentConflicts(resource, { official_title: officialTitle, canonical_url: canonicalUrl, description, tags: keywords }, 'pypi_json'),
          redirect_chain: res.redirectChain,
          cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
          last_checked_at: nowS,
          last_success_at: nowS,
          last_error: null,
          error_kind: null,
          preserved_previous: false,
          response_time_ms: res.responseTimeMs,
          content_bytes: res.contentBytes,
        };
        return { cached: false, record };
      } catch {
        // fall through
      }
    }
  }

  // 4) Crossref DOI public metadata API
  const doi = parseDoi(targetUrl);
  if (doi) {
    const apiUrl = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
    const res = await safeFetchWithTrace(apiUrl, { accept: 'application/json', maxBytes: MAX_API_BYTES });
    if (res.ok) {
      try {
        const d = JSON.parse(res.body) as Record<string, any>;
        const msg = (d.message && typeof d.message === 'object' ? d.message : {}) as Record<string, any>;
        const officialTitle = cleanText(Array.isArray(msg.title) ? msg.title[0] : msg.title, 240);
        const description = cleanText(msg.abstract, 500);
        const authors = Array.isArray(msg.author)
          ? msg.author.slice(0, 4).map((a: any) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean).join(', ')
          : null;
        const subjects = Array.isArray(msg.subject) ? msg.subject.filter((s: unknown): s is string => typeof s === 'string').slice(0, 10) : [];
        const canonicalUrl = sanitizeAndNormalizeUrl(msg.URL || targetUrl) || targetUrl;
        const record: Stage3AEnrichmentRecord = {
          status: officialTitle ? (description ? 'enriched' : 'partial') : 'partial',
          enrichment_source: 'crossref_api',
          target_url: targetUrl,
          final_url: canonicalUrl,
          canonical_url: canonicalUrl,
          domain: extractDomain(canonicalUrl) || 'doi.org',
          http_status: res.status,
          official_title: officialTitle,
          site_name: cleanText(Array.isArray(msg['container-title']) ? msg['container-title'][0] : null, 120) || 'Crossref',
          description,
          author: cleanText(authors, 160),
          language: cleanText(msg.language, 40),
          license: cleanText(Array.isArray(msg.license) ? msg.license[0]?.URL : null, 120),
          published_at: typeof msg.created?.['date-time'] === 'string' ? msg.created['date-time'] : null,
          preview_image: null,
          favicon_url: null,
          tags: subjects,
          provider_meta: { doi, type: msg.type || null, citations: typeof msg['is-referenced-by-count'] === 'number' ? msg['is-referenced-by-count'] : null },
          provenance: {
            official_title: 'crossref_api:title',
            description: 'crossref_api:abstract',
            author: 'crossref_api:author',
          },
          conflicts: computeEnrichmentConflicts(resource, { official_title: officialTitle, canonical_url: canonicalUrl, description, tags: subjects }, 'crossref_api'),
          redirect_chain: res.redirectChain,
          cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
          last_checked_at: nowS,
          last_success_at: nowS,
          last_error: null,
          error_kind: null,
          preserved_previous: false,
          response_time_ms: res.responseTimeMs,
          content_bytes: res.contentBytes,
        };
        return { cached: false, record };
      } catch {
        // fall through
      }
    }
  }

  // 5) Fallback: Safe HTML + JSON-LD extraction using linkedom
  const res = await safeFetchWithTrace(targetUrl, {
    accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
    maxBytes: MAX_HTML_BYTES,
  });

  if (!res.ok) {
    return {
      cached: false,
      record: preservePrevEnrichment(
        previous,
        targetUrl,
        nowS,
        res.error || 'Could not fetch resource URL.',
        res.errorKind || 'network_error',
        'failed',
        res.status,
        res.finalUrl,
        res.redirectChain,
        res.responseTimeMs
      ),
    };
  }

  const isHtml = !res.contentType || res.contentType.includes('text/html') || res.contentType.includes('application/xhtml');
  if (!isHtml) {
    return {
      cached: false,
      record: preservePrevEnrichment(
        previous,
        targetUrl,
        nowS,
        `Target returned non-HTML content (${res.contentType.split(';')[0] || 'unknown'}).`,
        'non_html',
        'unavailable',
        res.status,
        res.finalUrl,
        res.redirectChain,
        res.responseTimeMs
      ),
    };
  }

  const parsed = analyzeHtmlWithLinkedom(res.body, res.finalUrl, {
    htmlBytes: res.contentBytes,
    contentEncoding: res.contentEncoding,
    responseTimeMs: res.responseTimeMs,
    truncated: res.truncated,
  });

  const m = parsed.metadata;
  const ldSample = parsed.structured_data.json_ld_samples[0];
  const officialTitle = m.title || (typeof ldSample?.headline === 'string' ? cleanText(ldSample.headline, 240) : typeof ldSample?.name === 'string' ? cleanText(ldSample.name, 240) : null);
  const description = m.description || (typeof ldSample?.description === 'string' ? cleanText(ldSample.description, 500) : null) || parsed.content.excerpt;
  const canonicalUrl = m.canonical_url || res.finalUrl;
  const domain = extractDomain(canonicalUrl) || extractDomain(res.finalUrl) || resource.domain;

  if (!officialTitle && !description && !m.preview_image) {
    return {
      cached: false,
      record: preservePrevEnrichment(
        previous,
        targetUrl,
        nowS,
        'Page responded successfully, but exposed no extractable title, description, or preview metadata.',
        'empty_metadata',
        'unavailable',
        res.status,
        res.finalUrl,
        res.redirectChain,
        res.responseTimeMs
      ),
    };
  }

  const usedJsonLd = Boolean(parsed.structured_data.json_ld_count > 0 && (!m.title || !m.description));
  const source = usedJsonLd ? 'json_ld' : 'html_meta';
  const tags = parsed.structured_data.json_ld_types.slice(0, 8);
  const status: 'enriched' | 'partial' = officialTitle && description ? 'enriched' : 'partial';

  const record: Stage3AEnrichmentRecord = {
    status,
    enrichment_source: source,
    target_url: targetUrl,
    final_url: res.finalUrl,
    canonical_url: canonicalUrl,
    domain,
    http_status: res.status,
    official_title: officialTitle,
    site_name: m.site_name || domain,
    description,
    author: m.author,
    language: m.language,
    license: typeof ldSample?.license === 'string' ? cleanText(ldSample.license, 120) : null,
    published_at: m.published_at,
    preview_image: m.preview_image,
    favicon_url: m.favicon_url,
    tags,
    provider_meta: {
      json_ld_types: parsed.structured_data.json_ld_types,
      og_tags: m.og_tag_count,
      twitter_tags: m.twitter_tag_count,
      feeds: m.feeds.length,
    },
    provenance: parsed.provenance,
    conflicts: computeEnrichmentConflicts(resource, { official_title: officialTitle, canonical_url: canonicalUrl, description, tags }, source),
    redirect_chain: res.redirectChain,
    cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
    last_checked_at: nowS,
    last_success_at: nowS,
    last_error: null,
    error_kind: null,
    preserved_previous: false,
    response_time_ms: res.responseTimeMs,
    content_bytes: res.contentBytes,
  };
  return { cached: false, record };
}

// ---------- Stage 3B: Structured Website Inspection ----------
export interface WebsiteInspectionRecord {
  registry_id: number | null;
  input_url: string;
  normalized_url: string;
  final_url: string | null;
  domain: string | null;
  status: 'inspected' | 'partial' | 'blocked' | 'failed' | 'unavailable';
  http_status: number | null;
  content_type: string | null;
  content_bytes: number | null;
  response_time_ms: number | null;
  redirect_chain: RedirectHop[];
  security_headers: Record<string, string | boolean | null>;
  robots: RobotsCheckResult;
  metadata: Record<string, unknown>;
  structured_data: Record<string, unknown>;
  content: Record<string, unknown>;
  accessibility: Record<string, unknown>;
  performance: Record<string, unknown>;
  provenance: Record<string, string>;
  error_message: string | null;
  error_kind: ResearchErrorKind | null;
  cache_expires_at: number | null;
  inspected_at: number | null;
  last_checked_at: number;
  preserved_previous: boolean;
}

function buildSecurityHeadersSummary(finalUrl: string, headers: Record<string, string>) {
  return {
    https: finalUrl.startsWith('https://'),
    strict_transport_security: headers['strict-transport-security'] || null,
    content_security_policy: headers['content-security-policy'] ? `${headers['content-security-policy'].slice(0, 180)}${headers['content-security-policy'].length > 180 ? '…' : ''}` : null,
    x_content_type_options: headers['x-content-type-options'] || null,
    x_frame_options: headers['x-frame-options'] || null,
    referrer_policy: headers['referrer-policy'] || null,
    permissions_policy: headers['permissions-policy'] ? `${headers['permissions-policy'].slice(0, 140)}…` : null,
  };
}

export async function inspectWebsite(
  rawUrl: string,
  previous: Partial<WebsiteInspectionRecord> | null,
  opts: { registryId?: number | null; force?: boolean; checkRobots?: boolean } = {}
): Promise<{ cached: boolean; record: WebsiteInspectionRecord }> {
  const nowS = Math.floor(Date.now() / 1000);
  const normUrl = normalizeCacheKeyUrl(rawUrl);

  if (!normUrl) {
    return {
      cached: false,
      record: {
        registry_id: opts.registryId ?? null,
        input_url: rawUrl,
        normalized_url: rawUrl.trim().slice(0, 500) || 'invalid-url',
        final_url: null,
        domain: null,
        status: 'blocked',
        http_status: null,
        content_type: null,
        content_bytes: null,
        response_time_ms: 0,
        redirect_chain: [],
        security_headers: {},
        robots: { checked: false, robots_url: null, status: null, allowed: null, crawl_delay: null, sitemaps: [], error: null },
        metadata: {},
        structured_data: {},
        content: {},
        accessibility: {},
        performance: {},
        provenance: { url_guard: 'validatePublicTargetUrl (native URL + DNS guard)' },
        error_message: 'Invalid URL. Only public http:// and https:// URLs are allowed.',
        error_kind: 'invalid_url',
        cache_expires_at: null,
        inspected_at: null,
        last_checked_at: nowS,
        preserved_previous: false,
      },
    };
  }

  if (
    !opts.force &&
    previous &&
    (previous.status === 'inspected' || previous.status === 'partial') &&
    previous.cache_expires_at &&
    previous.cache_expires_at > nowS
  ) {
    return { cached: true, record: previous as WebsiteInspectionRecord };
  }

  const preserveFail = (
    status: 'blocked' | 'failed' | 'unavailable',
    errMsg: string,
    errKind: ResearchErrorKind,
    httpStatus: number | null,
    finalUrl: string | null,
    redirectChain: RedirectHop[],
    responseTimeMs: number,
    robotsRes: RobotsCheckResult
  ): WebsiteInspectionRecord => {
    const hasPrev = Boolean(previous && previous.inspected_at);
    return {
      registry_id: opts.registryId ?? previous?.registry_id ?? null,
      input_url: rawUrl,
      normalized_url: normUrl,
      final_url: finalUrl ?? previous?.final_url ?? null,
      domain: extractDomain(finalUrl || normUrl),
      status,
      http_status: httpStatus ?? (hasPrev ? previous!.http_status ?? null : null),
      content_type: hasPrev ? previous!.content_type ?? null : null,
      content_bytes: hasPrev ? previous!.content_bytes ?? null : null,
      response_time_ms: responseTimeMs,
      redirect_chain: redirectChain,
      security_headers: hasPrev && previous!.security_headers ? previous!.security_headers : {},
      robots: robotsRes.checked ? robotsRes : (hasPrev && previous!.robots ? previous!.robots : robotsRes),
      metadata: hasPrev && previous!.metadata ? previous!.metadata : {},
      structured_data: hasPrev && previous!.structured_data ? previous!.structured_data : {},
      content: hasPrev && previous!.content ? previous!.content : {},
      accessibility: hasPrev && previous!.accessibility ? previous!.accessibility : {},
      performance: hasPrev && previous!.performance ? previous!.performance : {},
      provenance: hasPrev && previous!.provenance ? previous!.provenance : { url_guard: 'validatePublicTargetUrl' },
      error_message: errMsg.slice(0, 300),
      error_kind: errKind,
      cache_expires_at: nowS + 15 * 60,
      inspected_at: hasPrev ? previous!.inspected_at ?? null : null,
      last_checked_at: nowS,
      preserved_previous: hasPrev,
    };
  };

  // Pre-check SSRF before touching robots.txt
  const guardCheck = await validatePublicTargetUrl(normUrl);
  if (!guardCheck.ok) {
    return {
      cached: false,
      record: preserveFail(
        'blocked',
        guardCheck.reason,
        classifyReason(guardCheck.reason),
        null,
        normUrl,
        [],
        0,
        { checked: false, robots_url: null, status: null, allowed: null, crawl_delay: null, sitemaps: [], error: 'Skipped due to unsafe target URL.' }
      ),
    };
  }

  let robotsRes: RobotsCheckResult = {
    checked: false,
    robots_url: null,
    status: null,
    allowed: null,
    crawl_delay: null,
    sitemaps: [],
    error: null,
  };
  if (opts.checkRobots !== false) {
    robotsRes = await checkRobotsTxt(normUrl);
  }

  const res = await safeFetchWithTrace(normUrl, {
    accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
    maxBytes: MAX_HTML_BYTES,
  });

  if (!res.ok) {
    const status = res.errorKind === 'ssrf_blocked' ? 'blocked' : 'failed';
    return {
      cached: false,
      record: preserveFail(status, res.error || 'Website request failed.', res.errorKind || 'network_error', res.status, res.finalUrl, res.redirectChain, res.responseTimeMs, robotsRes),
    };
  }

  const isHtml = !res.contentType || res.contentType.includes('text/html') || res.contentType.includes('application/xhtml');
  if (!isHtml) {
    return {
      cached: false,
      record: preserveFail(
        'unavailable',
        `Response is non-HTML content (${res.contentType.split(';')[0] || 'unknown'}).`,
        'non_html',
        res.status,
        res.finalUrl,
        res.redirectChain,
        res.responseTimeMs,
        robotsRes
      ),
    };
  }

  const parsed = analyzeHtmlWithLinkedom(res.body, res.finalUrl, {
    htmlBytes: res.contentBytes,
    contentEncoding: res.contentEncoding,
    responseTimeMs: res.responseTimeMs,
    truncated: res.truncated,
  });
  parsed.provenance.robots = robotsRes.checked ? 'robots-parser 3.1.2 (MIT)' : 'skipped';
  parsed.provenance.http_fetch = 'native fetch + manual SSRF hop guard';

  const status: 'inspected' | 'partial' =
    parsed.metadata.title || parsed.content.word_count > 10 ? 'inspected' : 'partial';

  return {
    cached: false,
    record: {
      registry_id: opts.registryId ?? null,
      input_url: rawUrl,
      normalized_url: normUrl,
      final_url: res.finalUrl,
      domain: extractDomain(res.finalUrl) || extractDomain(normUrl),
      status,
      http_status: res.status,
      content_type: res.contentType.split(';')[0] || 'text/html',
      content_bytes: res.contentBytes,
      response_time_ms: res.responseTimeMs,
      redirect_chain: res.redirectChain,
      security_headers: buildSecurityHeadersSummary(res.finalUrl, res.headers),
      robots: robotsRes,
      metadata: parsed.metadata as unknown as Record<string, unknown>,
      structured_data: parsed.structured_data as unknown as Record<string, unknown>,
      content: parsed.content as unknown as Record<string, unknown>,
      accessibility: parsed.accessibility as unknown as Record<string, unknown>,
      performance: parsed.performance as unknown as Record<string, unknown>,
      provenance: parsed.provenance,
      error_message: res.truncated ? 'HTML body exceeded 1.2 MB inspection cap; metrics reflect the first 1.2 MB.' : null,
      error_kind: null,
      cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
      inspected_at: nowS,
      last_checked_at: nowS,
      preserved_previous: false,
    },
  };
}

// ---------- Deterministic Self-Verification Checks for Stages 3A & 3B ----------
export interface VerificationCheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

export async function runStage3AVerificationChecks(dbStats: {
  ok: boolean;
  integrity?: string;
  enrich_total?: number;
  enrich_ok?: number;
}): Promise<VerificationCheckItem[]> {
  const checks: VerificationCheckItem[] = [];

  // 1. URL sanitizer strips tracking params & rejects javascript:
  const cleaned = normalizeCacheKeyUrl('https://example.com/docs?utm_source=ig&fbclid=123&a=1#frag');
  const blockedJs = sanitizeAndNormalizeUrl('javascript:alert(1)');
  checks.push({
    name: 'URL normalization & scheme safety',
    ok: cleaned === 'https://example.com/docs?a=1' && blockedJs === null,
    detail: `cleaned=${String(cleaned)}, javascript_blocked=${blockedJs === null}`,
  });

  // 2. Private/loopback/metadata IP guard
  const localCheck = await validatePublicTargetUrl('http://127.0.0.1:3000/');
  const metaCheck = await validatePublicTargetUrl('http://169.254.169.254/latest/meta-data/');
  checks.push({
    name: 'Blocks loopback & cloud metadata targets',
    ok: !localCheck.ok && !metaCheck.ok,
    detail: `loopback_blocked=${!localCheck.ok}, metadata_blocked=${!metaCheck.ok}`,
  });

  // 3. GitHub / npm / PyPI / DOI parser accuracy
  const gh = parseGithubRepoUrl('https://github.com/WebReflection/linkedom');
  const npm = parseNpmPackage('https://www.npmjs.com/package/@mozilla/readability');
  const pypi = parsePyPiPackage('https://pypi.org/project/faster-whisper/');
  const doi = parseDoi('https://doi.org/10.1038/s41586-023-06221-2');
  checks.push({
    name: 'Public API source adapters detect repo, package & DOI URLs',
    ok: gh?.owner === 'WebReflection' && npm === '@mozilla/readability' && pypi === 'faster-whisper' && Boolean(doi),
    detail: `gh=${gh ? `${gh.owner}/${gh.repo}` : 'null'}, npm=${npm}, pypi=${pypi}, doi=${doi}`,
  });

  // 4. HTML metadata extraction + provenance via linkedom
  const sampleHtml = `<!doctype html><html lang="en"><head>
    <title>Fixture Tool</title>
    <meta property="og:title" content="Fixture Tool Docs" />
    <meta name="description" content="Offline enrichment parser fixture." />
    <link rel="canonical" href="https://example.org/docs" />
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareSourceCode","name":"Fixture Tool"}</script>
  </head><body><h1>Fixture Tool</h1><p>Structured extraction check.</p></body></html>`;
  const parsed = analyzeHtmlWithLinkedom(sampleHtml, 'https://example.org/docs', {
    htmlBytes: Buffer.byteLength(sampleHtml, 'utf8'),
    contentEncoding: null,
    responseTimeMs: 2,
    truncated: false,
  });
  checks.push({
    name: 'HTML metadata, JSON-LD & provenance extraction (linkedom)',
    ok:
      parsed.metadata.title === 'Fixture Tool Docs' &&
      parsed.metadata.description === 'Offline enrichment parser fixture.' &&
      parsed.structured_data.json_ld_types.includes('SoftwareSourceCode') &&
      parsed.provenance.title === 'og:title',
    detail: `title=${parsed.metadata.title}, json_ld=${parsed.structured_data.json_ld_types.join(',')}, prov=${parsed.provenance.title}`,
  });

  // 5. SQLite resource_enrichments table & integrity
  checks.push({
    name: 'SQLite Stage 3A persistence & integrity',
    ok: Boolean(dbStats.ok && dbStats.integrity === 'ok'),
    detail: `integrity=${dbStats.integrity}, enriched_rows=${dbStats.enrich_total ?? 0} (${dbStats.enrich_ok ?? 0} enriched/partial)`,
  });

  return checks;
}

export async function runStage3BVerificationChecks(dbStats: {
  ok: boolean;
  integrity?: string;
  insp_total?: number;
  insp_ok?: number;
}): Promise<VerificationCheckItem[]> {
  const checks: VerificationCheckItem[] = [];

  // 1. Readability + accessibility + performance extraction on synthetic HTML
  const fixture = `<!doctype html><html><head>
    <title>Sample Research Article</title>
    <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no" />
    <script src="https://cdn.example.org/blocking.js"></script>
    <link rel="alternate" type="application/rss+xml" title="Feed" href="/feed.xml" />
    <script type="application/ld+json">{ invalid json</script>
  </head><body>
    <main><article>
      <h1>Understanding Local Knowledge Systems</h1>
      <h3>Skipped heading</h3>
      <p>Local-first knowledge systems preserve transcripts, entities, evidence maps, and structured web snapshots without relying on mandatory cloud inference. Building deterministic checks alongside open-source libraries guarantees reproducibility, privacy, and zero ongoing inference costs across desktop and mobile environments.</p>
      <p>This second paragraph gives Mozilla Readability sufficient prose to identify the article body cleanly, extract a readable excerpt, compute word count and reading time, and report accurate document structure metrics.</p>
      <img src="/diagram.png" />
      <a href="/about">About</a>
      <a href="https://github.com/WebReflection/linkedom">linkedom</a>
      <input type="text" name="q" />
    </article></main>
  </body></html>`;
  const insp = analyzeHtmlWithLinkedom(fixture, 'https://example.org/article', {
    htmlBytes: Buffer.byteLength(fixture, 'utf8'),
    contentEncoding: 'gzip',
    responseTimeMs: 4,
    truncated: false,
  });

  checks.push({
    name: 'Readability article extraction (@mozilla/readability + linkedom)',
    ok: insp.content.readability_used && insp.content.word_count >= 50 && insp.content.link_counts.repo === 1,
    detail: `readability=${insp.content.readability_used}, words=${insp.content.word_count}, repo_links=${insp.content.link_counts.repo}`,
  });

  checks.push({
    name: 'Accessibility structural audit catches real issues',
    ok:
      !insp.accessibility.has_lang &&
      !insp.accessibility.viewport_allows_zoom &&
      insp.accessibility.heading_level_skips === 1 &&
      insp.accessibility.images_missing_alt === 1 &&
      insp.accessibility.inputs_missing_label === 1,
    detail: `missing_lang=${!insp.accessibility.has_lang}, zoom_locked=${!insp.accessibility.viewport_allows_zoom}, heading_skips=${insp.accessibility.heading_level_skips}, missing_alt=${insp.accessibility.images_missing_alt}, unlabeled_inputs=${insp.accessibility.inputs_missing_label}`,
  });

  checks.push({
    name: 'Performance & malformed JSON-LD diagnostics',
    ok:
      insp.performance.render_blocking_scripts === 1 &&
      insp.structured_data.json_ld_errors === 1 &&
      insp.metadata.feeds.length === 1,
    detail: `render_blocking=${insp.performance.render_blocking_scripts}, json_ld_errors=${insp.structured_data.json_ld_errors}, feeds=${insp.metadata.feeds.length}`,
  });

  // 2. robots-parser RFC 9309 check
  const rp = robotsParser(
    'https://example.org/robots.txt',
    'User-agent: *\nDisallow: /private/\nCrawl-delay: 2\nSitemap: https://example.org/sitemap.xml\n'
  );
  checks.push({
    name: 'robots.txt RFC 9309 parser (robots-parser)',
    ok:
      rp.isAllowed('https://example.org/public', USER_AGENT) === true &&
      rp.isAllowed('https://example.org/private/secret', USER_AGENT) === false &&
      rp.getCrawlDelay(USER_AGENT) === 2 &&
      rp.getSitemaps().includes('https://example.org/sitemap.xml'),
    detail: `public=allow, private=disallow, delay=${rp.getCrawlDelay(USER_AGENT)}, sitemaps=${rp.getSitemaps().length}`,
  });

  // 3. Unpaired surrogate sanitization safety
  const sanitizedStr = stripLoneSurrogates('hi\uD800world\uDC00ok');
  checks.push({
    name: 'Malformed UTF-16 surrogate sanitization guard',
    ok: sanitizedStr === 'hiworldok',
    detail: `output=${sanitizedStr}`,
  });

  // 4. Safe URL guard blocks private RFC1918 & localhost
  const privCheck = await validatePublicTargetUrl('http://10.0.0.5/internal');
  const localhostCheck = await validatePublicTargetUrl('http://localhost:8080/');
  checks.push({
    name: 'SSRF guard blocks RFC1918 & localhost inspection targets',
    ok: !privCheck.ok && !localhostCheck.ok,
    detail: `rfc1918_blocked=${!privCheck.ok}, localhost_blocked=${!localhostCheck.ok}`,
  });

  // 5. SQLite website_inspections table & integrity
  checks.push({
    name: 'SQLite Stage 3B persistence & integrity',
    ok: Boolean(dbStats.ok && dbStats.integrity === 'ok'),
    detail: `integrity=${dbStats.integrity}, inspection_rows=${dbStats.insp_total ?? 0} (${dbStats.insp_ok ?? 0} inspected/partial)`,
  });

  return checks;
}
