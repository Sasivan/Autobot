import fs from 'node:fs';
import path from 'node:path';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import {
  cleanText,
  extractDomain,
  sanitizeAndNormalizeUrl,
  validatePublicTargetUrl,
} from './server-resource-enrichment.ts';
import {
  buildMediaManifestFromUrls,
  createEmptyMediaManifest,
  type DiscoveredMediaManifest,
} from './server-media-manifest.ts';

export type CloudFallbackProviderName =
  | 'scrapingant'
  | 'apify'
  | 'zenrows'
  | 'brightdata'
  | 'cloudflare'
  | 'firecrawl';

export interface CloudFallbackUsageLedger {
  month: string; // UTC YYYY-MM
  providers: {
    scrapingant: { calls: number; credits: number };
    apify: { calls: number };
    zenrows: { calls: number; credits: number };
    brightdata: { calls: number };
    cloudflare: { calls: number };
    firecrawl: { calls: number };
  };
}

export interface CloudFallbackAttempt {
  provider: string;
  ok: boolean;
  reason?: string;
  creditsEstimated?: number;
}

export interface ParsedUniversalProduct {
  name?: string | null;
  brand?: string | null;
  description?: string | null;
  price?: string | null;
  currency?: string | null;
  availability?: string | null;
  sku?: string | null;
  images: string[];
}

export interface ParsedUniversalHtmlPayload {
  title: string | null;
  description: string | null;
  author: string | null;
  siteName: string | null;
  canonicalUrl: string | null;
  publishedAt: string | null;
  language: string | null;
  text: string;
  wordCount: number;
  imageUrls: string[];
  videoUrls: string[];
  audioUrls?: string[];
  hlsUrl?: string | null;
  dashUrl?: string | null;
  thumbnailUrl?: string | null;
  durationSeconds?: number | null;
  product: ParsedUniversalProduct | null;
  rawMetadata: Record<string, unknown>;
}

export interface CloudFallbackProviderResult {
  ok: boolean;
  provider: CloudFallbackProviderName;
  title: string | null;
  description: string | null;
  author: string | null;
  siteName: string | null;
  canonicalUrl: string | null;
  publishedAt: string | null;
  language: string | null;
  text: string;
  wordCount: number;
  imageUrls: string[];
  videoUrls: string[];
  audioUrls?: string[];
  hlsUrl?: string | null;
  dashUrl?: string | null;
  thumbnailUrl?: string | null;
  durationSeconds?: number | null;
  product: ParsedUniversalProduct | null;
  rawMetadata: Record<string, unknown>;
  creditsEstimated: number;
  error?: string;
  skipped?: boolean;
  escalatedBrowser?: boolean;
}

export type CloudFallbackProviderResultName =
  | CloudFallbackProviderName
  | 'reddit_rss'
  | 'reddit_arctic_shift'
  | 'web_index_fallback';

export interface CloudFallbackChainResult {
  ok: boolean;
  status?: 'extracted' | 'partial' | 'failed';
  provider: CloudFallbackProviderResultName | null;
  title: string | null;
  description: string | null;
  author: string | null;
  siteName: string | null;
  canonicalUrl: string | null;
  publishedAt: string | null;
  language: string | null;
  text: string;
  wordCount: number;
  imageUrls: string[];
  videoUrls: string[];
  audioUrls?: string[];
  hlsUrl?: string | null;
  dashUrl?: string | null;
  thumbnailUrl?: string | null;
  durationSeconds?: number | null;
  product: ParsedUniversalProduct | null;
  rawMetadata: Record<string, unknown>;
  creditsEstimated: number;
  attempts: CloudFallbackAttempt[];
  mediaManifest?: DiscoveredMediaManifest;
}

export interface CloudFallbackCallOptions {
  fetchImpl?: typeof fetch;
  usageFilePath?: string;
  timeoutMs?: number;
  deadlineAt?: number;
  env?: NodeJS.ProcessEnv;
  skipUrlValidation?: boolean;
  now?: Date;
  signal?: AbortSignal;
  forceJsRender?: boolean;
  /** Optional override for ScrapingAnt browser=true vs browser=false (default false in direct helper unless forced). */
  scrapingAntBrowser?: boolean;
  /** Optional Apify website-content-crawler crawlerType override (e.g. 'playwright:adaptive' on Akamai). */
  apifyCrawlerType?: 'cheerio' | 'playwright:adaptive';
}

export interface CloudFallbackChainContext extends CloudFallbackCallOptions {
  platform?: string;
  tier1Status?: string | null;
  tier1Error?: string | null;
  skipCache?: boolean;
}

const DEFAULT_SCRAPINGANT_CREDIT_CAP = 9500;
const DEFAULT_ZENROWS_CREDIT_CAP = 4500;
const DEFAULT_BRIGHTDATA_CALL_CAP = 4500;
const DEFAULT_FIRECRAWL_CALL_CAP = 950;
const PROVIDER_REST_TIMEOUT_MS = 28_000;
const PROVIDER_FIRECRAWL_TIMEOUT_MS = 28_000;
const PROVIDER_SCRAPINGANT_REST_TIMEOUT_MS = 30_000;
const PROVIDER_SCRAPINGANT_BROWSER_TIMEOUT_MS = 45_000;
const PROVIDER_ZENROWS_TIMEOUT_MS = 75_000;
const PROVIDER_APIFY_TIMEOUT_MS = 50_000;
const PROVIDER_CF_TIMEOUT_MS = 30_000;
const ZERO_KEY_FALLBACK_TIMEOUT_MS = 8_000;
const FALLBACK_CHAIN_MAX_MS = 120_000;
const FALLBACK_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = PROVIDER_REST_TIMEOUT_MS;

const DEFAULT_SCRAPINGANT_RESTRICTED_DOMAINS = ['meesho.com'];
const scrapingAntRestrictedDomains = new Set<string>(DEFAULT_SCRAPINGANT_RESTRICTED_DOMAINS);

function normalizeHostForCache(targetUrl: string): string {
  try {
    return new URL(targetUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function isScrapingAntRestrictedDomain(targetUrl: string): boolean {
  const host = normalizeHostForCache(targetUrl);
  if (!host) return false;
  if (scrapingAntRestrictedDomains.has(host)) return true;
  for (const d of scrapingAntRestrictedDomains) {
    if (host.endsWith(`.${d}`)) return true;
  }
  return false;
}

export function clearScrapingAntRestrictedDomains(includeDefaults = false): void {
  scrapingAntRestrictedDomains.clear();
  if (!includeDefaults) {
    for (const d of DEFAULT_SCRAPINGANT_RESTRICTED_DOMAINS) {
      scrapingAntRestrictedDomains.add(d);
    }
  }
}

export function getScrapingAntRestrictedDomains(): string[] {
  return Array.from(scrapingAntRestrictedDomains);
}

const fallbackChainCache = new Map<string, { expiresAt: number; result: CloudFallbackChainResult }>();
const fallbackAttemptedAt = new Map<string, number>();
const disabledProviders = new Map<string, string>();

export function clearDisabledProviders(): void {
  disabledProviders.clear();
}

export function getDisabledProviders(): Record<string, string> {
  return Object.fromEntries(disabledProviders.entries());
}

function getProviderDisabledReason(provider: string): string | null {
  return disabledProviders.get(provider) || null;
}

function maybeTripProviderCircuitBreaker(provider: CloudFallbackProviderName, status: number): boolean {
  if (status === 401 || status === 402) {
    disabledProviders.set(provider, `disabled after ${status}`);
    return true;
  }
  return false;
}

export function getFallbackCacheKey(targetUrl: string): string {
  const normalized = sanitizeAndNormalizeUrl(targetUrl) || targetUrl.trim();
  try {
    const parsed = new URL(normalized);
    parsed.hash = '';
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    }
    return parsed.toString();
  } catch {
    return normalized;
  }
}

export function clearCloudFallbackCache(): void {
  fallbackChainCache.clear();
  fallbackAttemptedAt.clear();
}

export function didCloudFallbackRunRecently(targetUrl: string, windowMs: number = FALLBACK_CACHE_TTL_MS): boolean {
  const key = getFallbackCacheKey(targetUrl);
  const ts = fallbackAttemptedAt.get(key);
  if (!ts) return false;
  return Date.now() - ts <= windowMs;
}

function pruneMapIfLarge(nowMs: number): void {
  if (fallbackChainCache.size > 200) {
    for (const [k, v] of fallbackChainCache) {
      if (v.expiresAt <= nowMs) fallbackChainCache.delete(k);
    }
  }
  if (fallbackAttemptedAt.size > 400) {
    const cutoff = nowMs - FALLBACK_CACHE_TTL_MS;
    for (const [k, ts] of fallbackAttemptedAt) {
      if (ts < cutoff) fallbackAttemptedAt.delete(k);
    }
  }
}

export function isRedditUrl(targetUrl: string): boolean {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    return host === 'reddit.com' || host.endsWith('.reddit.com') || host === 'redd.it';
  } catch {
    return false;
  }
}

export function extractRedditPostId(targetUrl: string): string | null {
  try {
    const parsed = new URL(targetUrl);
    const m = /\/comments\/([a-z0-9]+)/i.exec(parsed.pathname);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function toOldRedditUrl(targetUrl: string): string {
  try {
    const parsed = new URL(targetUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'reddit.com' || host === 'www.reddit.com' || host === 'new.reddit.com' || host === 'sh.reddit.com') {
      parsed.hostname = 'old.reddit.com';
    }
    return parsed.toString();
  } catch {
    return targetUrl;
  }
}

export function toRedditRssUrl(targetUrl: string): string | null {
  try {
    const parsed = new URL(targetUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\.json$/i, '');
    if (cleanPath.endsWith('/.rss') || cleanPath.endsWith('.rss')) {
      return `https://old.reddit.com${cleanPath}`;
    }
    return `https://old.reddit.com${cleanPath || ''}/.rss`;
  } catch {
    return null;
  }
}

export function toRedditJsonUrl(targetUrl: string): string | null {
  try {
    const parsed = new URL(targetUrl);
    if (!isRedditUrl(targetUrl)) return null;
    parsed.search = '';
    parsed.hash = '';
    const host = parsed.hostname.toLowerCase();
    if (host === 'reddit.com' || host === 'old.reddit.com' || host === 'new.reddit.com' || host === 'sh.reddit.com') {
      parsed.hostname = 'www.reddit.com';
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '/') {
      const postId = extractRedditPostId(targetUrl);
      if (postId) return `https://www.reddit.com/comments/${postId}.json?raw_json=1`;
    }
    parsed.pathname = cleanPath.endsWith('.json') ? cleanPath : `${cleanPath || ''}.json`;
    parsed.search = '?raw_json=1';
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isRedditShareUrl(targetUrl: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'reddit.com' && !host.endsWith('.reddit.com')) return false;
    return /\/(?:r\/[^/]+\/)?s\/[a-z0-9]+/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function stripRedditBoilerplateForWordCount(text: string): string {
  return text
    .replace(/skip to main content/gi, ' ')
    .replace(/log in or sign up to personalize your feed/gi, ' ')
    .replace(/open menu|open navigation|go to reddit home|get the reddit app|get app|log in|sign up|expand user menu/gi, ' ')
    .replace(/reddit rules|privacy policy|user agreement|accessibility|reddit, inc\.\s*©?\s*\d{0,4}|all rights reserved/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isBlockedOrShellContent(
  htmlOrText: string,
  title?: string,
  url?: string,
  extraOpts?: {
    ogTitle?: string | null;
    ogDescription?: string | null;
    mediaCount?: number;
  }
): { blocked: boolean; reason?: string } {
  const raw = typeof htmlOrText === 'string' ? htmlOrText : '';
  const looksLikeHtml = /<(?:html|head|body|div|p|title|meta|script|h1|main|article|shreddit)/i.test(raw);

  let htmlTitle = '';
  let ogTitle = extraOpts?.ogTitle || '';
  let ogDescription = extraOpts?.ogDescription || '';
  let visibleText = raw;
  let inferredMedia = extraOpts?.mediaCount ?? 0;

  if (looksLikeHtml) {
    const titleM = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
    if (titleM) htmlTitle = titleM[1].replace(/\s+/g, ' ').trim();
    if (!ogTitle) {
      const ogTM = /<meta[^>]+(?:property|name)=["'](?:og:title|twitter:title)["'][^>]+content=["']([^"']+)["']/i.exec(raw)
        || /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:title|twitter:title)["']/i.exec(raw);
      if (ogTM) ogTitle = ogTM[1].trim();
    }
    if (!ogDescription) {
      const ogDM = /<meta[^>]+(?:property|name)=["'](?:og:description|twitter:description|description)["'][^>]+content=["']([^"']+)["']/i.exec(raw)
        || /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:description|twitter:description|description)["']/i.exec(raw);
      if (ogDM) ogDescription = ogDM[1].trim();
    }
    if (extraOpts?.mediaCount === undefined) {
      const ogMedia = /<meta[^>]+property=["'](?:og:image|og:video)[^"']*["'][^>]+content=["']https?:\/\//i.test(raw);
      const vidTag = /<(?:video|source)\b[^>]+src=["']https?:\/\//i.test(raw);
      const contentImgs = (raw.match(/<img\b[^>]+src=["']https?:\/\/[^"']+["']/gi) || []).filter(
        (tag) => !/favicon|1x1|pixel|spacer|sprite|\.svg|avatar|logo|icon/i.test(tag)
      );
      inferredMedia = (ogMedia ? 1 : 0) + (vidTag ? 1 : 0) + contentImgs.length;
    }
    visibleText = raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const resolvedTitle = (title || htmlTitle || ogTitle || '').trim();
  const visibleWords = visibleText ? visibleText.split(/\s+/).filter(Boolean).length : 0;
  const nonBoilerWords = (() => {
    const cleaned = stripRedditBoilerplateForWordCount(visibleText);
    return cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
  })();
  const sample = `${resolvedTitle}\n${visibleText.slice(0, 4000)}\n${raw.slice(0, 8000)}`;

  // Rule 1: Reddit shell
  if (/^(?:welcome to reddit|reddit\s*[-–—]\s*(?:dive into anything|the heart of the internet))[!.\s]*$/i.test(resolvedTitle)) {
    return { blocked: true, reason: `Reddit soft login wall (title: "${resolvedTitle}")` };
  }
  if (/log in or sign up to personalize your feed/i.test(sample)) {
    return { blocked: true, reason: 'Reddit soft login wall ("Log in or sign up to personalize your feed")' };
  }
  if (/skip to main content/i.test(sample) && nonBoilerWords < 25 && inferredMedia === 0) {
    return { blocked: true, reason: `Reddit navigation-only shell (${nonBoilerWords} non-boilerplate words)` };
  }
  if ((url && isRedditUrl(url)) || /welcome to reddit/i.test(resolvedTitle)) {
    if (visibleWords < 40 && /welcome to reddit|log in or sign up/i.test(sample)) {
      return { blocked: true, reason: 'Reddit login shell (< 40 words)' };
    }
  }

  // Rule 2: Anti-bot / challenge pages
  const lowerSample = sample.toLowerCase();
  const strictAntiBotMatch =
    /attention required!\s*\|\s*cloudflare/i.exec(sample)?.[0] ||
    /reference #18\./i.exec(sample)?.[0] ||
    /perimeterx|px-captcha/i.exec(sample)?.[0] ||
    /cf-browser-verification|cf_chl_opt|challenge-platform/i.exec(sample)?.[0] ||
    /checking your browser/i.exec(sample)?.[0] ||
    /please verify you are a human|verify you are human/i.exec(sample)?.[0] ||
    (/just a moment\.\.\./i.test(sample) && (visibleWords < 300 || /just a moment/i.test(resolvedTitle))
      ? 'Just a moment...'
      : null) ||
    (/access denied/i.test(sample) &&
    (visibleWords < 250 ||
      /access denied/i.test(resolvedTitle) ||
      /edgesuite|akamai|reference #|permission to access/i.test(lowerSample))
      ? 'Access Denied'
      : null) ||
    (/\bcaptcha\b/i.test(sample) &&
    (visibleWords < 200 || /captcha/i.test(resolvedTitle) || /g-recaptcha|hcaptcha|captcha-delivery/i.test(lowerSample))
      ? 'captcha'
      : null);

  if (strictAntiBotMatch) {
    return { blocked: true, reason: `Anti-bot / challenge page detected (${strictAntiBotMatch})` };
  }

  // Rule 3: Empty JS shell (< 20 words AND no OpenGraph title/description AND no extracted media URLs)
  const hasOgTitleOrDesc = Boolean(ogTitle.trim() || ogDescription.trim());
  if (visibleWords < 20 && !hasOgTitleOrDesc && inferredMedia === 0) {
    return { blocked: true, reason: `Empty JS shell (${visibleWords} words, no OG metadata, no media)` };
  }

  return { blocked: false };
}

export function isRedditSoftLoginWall(htmlOrText: string, wordCount: number, title?: string | null): boolean {
  const check = isBlockedOrShellContent(htmlOrText, title || undefined, undefined, {
    ogTitle: null,
    ogDescription: null,
    mediaCount: wordCount >= 40 ? 1 : 0,
  });
  if (check.blocked && /reddit/i.test(check.reason || '')) return true;
  if (wordCount >= 40) return false;
  return /welcome to reddit|log in or sign up(?:\s+to\s+personalize\s+your\s+feed)?/i.test(
    `${title || ''}\n${htmlOrText || ''}`
  );
}

function isRedditLoginWallPayload(
  payload: Pick<ParsedUniversalHtmlPayload, 'title' | 'text' | 'wordCount' | 'rawMetadata'>
): boolean {
  if (payload.rawMetadata?.reddit_login_wall === true) return true;
  const check = isBlockedOrShellContent(`${payload.title || ''}\n${payload.text || ''}`, payload.title || undefined, undefined, {
    ogTitle: typeof payload.rawMetadata?.og_title === 'string' ? payload.rawMetadata.og_title : null,
    ogDescription: typeof payload.rawMetadata?.og_description === 'string' ? payload.rawMetadata.og_description : null,
    mediaCount: 0,
  });
  return check.blocked && /reddit/i.test(check.reason || '');
}

const SOCIAL_DOMAINS = new Set([
  'instagram.com',
  'tiktok.com',
  'facebook.com',
  'threads.net',
  'threads.com',
  'linkedin.com',
]);

const INDIA_GEO_DOMAINS = new Set([
  'blinkit.com',
  'zepto.com',
  'zeptonow.com',
  'swiggy.com',
  'zomato.com',
  'flipkart.com',
  'myntra.com',
  'nykaa.com',
  'amazon.in',
  'meesho.com',
  'ajio.com',
  'jiomart.com',
  'bigbasket.com',
  'tatacliq.com',
  'croma.com',
  'reliancedigital.in',
]);

const AKAMAI_HARDENED_DOMAINS = new Set([
  'meesho.com',
  'flipkart.com',
  'blinkit.com',
  'myntra.com',
  'ajio.com',
  'nykaa.com',
  'zepto.com',
  'zeptonow.com',
  'jiomart.com',
  'bigbasket.com',
  'tatacliq.com',
  'croma.com',
  'reliancedigital.in',
  'walmart.com',
  'target.com',
  'bestbuy.com',
  'nike.com',
]);

const DEFAULT_APIFY_ACTORS: Record<string, string> = {
  reddit: 'scrape-lads~reddit-scraper',
  instagram: 'apify~instagram-scraper',
  tiktok: 'clockworks~tiktok-scraper',
  facebook: 'apify~facebook-posts-scraper',
  linkedin: 'harvestapi~linkedin-profile-posts',
  general: 'apify~website-content-crawler',
};

const SAFE_ACTOR_ID_RE = /^[a-zA-Z0-9._~-]+$/;
const SAFE_CF_ACCOUNT_RE = /^[a-zA-Z0-9_-]+$/;

function getEnv(opts?: { env?: NodeJS.ProcessEnv }): NodeJS.ProcessEnv {
  return opts?.env || process.env;
}

function parsePositiveIntEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export function getUtcMonthKey(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function createEmptyUsageLedger(month: string = getUtcMonthKey()): CloudFallbackUsageLedger {
  return {
    month,
    providers: {
      scrapingant: { calls: 0, credits: 0 },
      apify: { calls: 0 },
      zenrows: { calls: 0, credits: 0 },
      brightdata: { calls: 0 },
      cloudflare: { calls: 0 },
      firecrawl: { calls: 0 },
    },
  };
}

export function resolveCloudFallbackUsagePath(opts?: { usageFilePath?: string; env?: NodeJS.ProcessEnv }): string {
  if (opts?.usageFilePath) return path.resolve(opts.usageFilePath);
  const env = getEnv(opts);
  const configured = env.CLOUD_FALLBACK_USAGE_FILE?.trim();
  return path.resolve(configured || path.join(process.cwd(), 'data', 'cloud_fallback_usage.json'));
}

export function loadCloudFallbackUsage(opts?: {
  usageFilePath?: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): CloudFallbackUsageLedger {
  const filePath = resolveCloudFallbackUsagePath(opts);
  const month = getUtcMonthKey(opts?.now);
  try {
    if (!fs.existsSync(filePath)) return createEmptyUsageLedger(month);
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<CloudFallbackUsageLedger>;
    if (!raw || raw.month !== month || !raw.providers) {
      return createEmptyUsageLedger(month);
    }
    const base = createEmptyUsageLedger(month);
    return {
      month,
      providers: {
        scrapingant: {
          calls: Math.max(0, Number(raw.providers.scrapingant?.calls || 0)),
          credits: Math.max(0, Number(raw.providers.scrapingant?.credits || 0)),
        },
        apify: {
          calls: Math.max(0, Number(raw.providers.apify?.calls || 0)),
        },
        zenrows: {
          calls: Math.max(0, Number(raw.providers.zenrows?.calls || 0)),
          credits: Math.max(0, Number(raw.providers.zenrows?.credits || 0)),
        },
        brightdata: {
          calls: Math.max(0, Number(raw.providers.brightdata?.calls || 0)),
        },
        cloudflare: {
          calls: Math.max(0, Number(raw.providers.cloudflare?.calls || 0)),
        },
        firecrawl: {
          calls: Math.max(0, Number(raw.providers.firecrawl?.calls || 0)),
        },
      },
    };
  } catch {
    return createEmptyUsageLedger(month);
  }
}

export function saveCloudFallbackUsage(
  ledger: CloudFallbackUsageLedger,
  opts?: { usageFilePath?: string; env?: NodeJS.ProcessEnv }
): void {
  const filePath = resolveCloudFallbackUsagePath(opts);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function recordUsage(
  provider: CloudFallbackProviderName,
  delta: { calls?: number; credits?: number },
  opts?: CloudFallbackCallOptions
): CloudFallbackUsageLedger {
  const ledger = loadCloudFallbackUsage(opts);
  const calls = Math.max(0, delta.calls ?? 1);
  const credits = Math.max(0, delta.credits ?? 0);
  if (provider === 'scrapingant') {
    ledger.providers.scrapingant.calls += calls;
    ledger.providers.scrapingant.credits += credits;
  } else if (provider === 'zenrows') {
    ledger.providers.zenrows.calls += calls;
    ledger.providers.zenrows.credits += credits;
  } else {
    ledger.providers[provider].calls += calls;
  }
  saveCloudFallbackUsage(ledger, opts);
  return ledger;
}

export function isIndianDomain(targetUrl: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (INDIA_GEO_DOMAINS.has(host) || host.endsWith('.in')) return true;
    for (const d of INDIA_GEO_DOMAINS) {
      if (host.endsWith(`.${d}`)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isAkamaiHardenedDomain(targetUrl: string): boolean {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (AKAMAI_HARDENED_DOMAINS.has(host)) return true;
    for (const d of AKAMAI_HARDENED_DOMAINS) {
      if (host.endsWith(`.${d}`)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function detectGeoCountryForUrl(targetUrl: string): 'IN' | null {
  return isIndianDomain(targetUrl) ? 'IN' : null;
}

export function isSocialPriorityDomain(targetUrl: string, platform?: string): boolean {
  const p = (platform || '').toLowerCase();
  if (p === 'instagram' || p === 'tiktok' || p === 'facebook' || p === 'linkedin') {
    return true;
  }
  try {
    const host = new URL(targetUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (SOCIAL_DOMAINS.has(host) && !host.includes('threads.')) return true;
    for (const d of SOCIAL_DOMAINS) {
      if (!d.includes('threads.') && host.endsWith(`.${d}`)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function getConfiguredCloudFallbackProviders(
  env: NodeJS.ProcessEnv = process.env
): CloudFallbackProviderName[] {
  const providers: CloudFallbackProviderName[] = [];
  if (env.SCRAPINGANT_API_KEY?.trim()) providers.push('scrapingant');
  if (env.ZENROWS_API_KEY?.trim()) providers.push('zenrows');
  if (env.BRIGHTDATA_API_KEY?.trim()) providers.push('brightdata');
  if (env.APIFY_TOKEN?.trim()) providers.push('apify');
  if (env.CF_ACCOUNT_ID?.trim() && env.CF_API_TOKEN?.trim()) providers.push('cloudflare');
  if (env.FIRECRAWL_API_KEY?.trim()) providers.push('firecrawl');
  return providers;
}

function collectConfiguredSecrets(env: NodeJS.ProcessEnv = process.env): Array<string | undefined> {
  return [
    env.SCRAPINGANT_API_KEY,
    env.ZENROWS_API_KEY,
    env.BRIGHTDATA_API_KEY,
    env.APIFY_TOKEN,
    env.CF_ACCOUNT_ID,
    env.CF_API_TOKEN,
    env.FIRECRAWL_API_KEY,
  ];
}

export function isCloudFallbackConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return getConfiguredCloudFallbackProviders(env).length > 0;
}

export function getCloudFallbackStatus(opts?: {
  usageFilePath?: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}) {
  const env = getEnv(opts);
  const usage = loadCloudFallbackUsage(opts);
  const configuredProviders = getConfiguredCloudFallbackProviders(env);
  return {
    configured: configuredProviders.length > 0,
    configuredProviders,
    month: usage.month,
    usage: {
      month: usage.month,
      providers: usage.providers,
    },
    providers: {
      scrapingant: {
        configured: Boolean(env.SCRAPINGANT_API_KEY?.trim()),
        calls: usage.providers.scrapingant.calls,
        credits: usage.providers.scrapingant.credits,
        monthlyCreditCap: parsePositiveIntEnv(env, 'SCRAPINGANT_MONTHLY_CREDIT_CAP', DEFAULT_SCRAPINGANT_CREDIT_CAP),
      },
      apify: {
        configured: Boolean(env.APIFY_TOKEN?.trim()),
        calls: usage.providers.apify.calls,
      },
      zenrows: {
        configured: Boolean(env.ZENROWS_API_KEY?.trim()),
        calls: usage.providers.zenrows.calls,
        credits: usage.providers.zenrows.credits,
        monthlyCreditCap: parsePositiveIntEnv(env, 'ZENROWS_MONTHLY_CREDIT_CAP', DEFAULT_ZENROWS_CREDIT_CAP),
      },
      brightdata: {
        configured: Boolean(env.BRIGHTDATA_API_KEY?.trim()),
        calls: usage.providers.brightdata.calls,
        monthlyCallCap: parsePositiveIntEnv(env, 'BRIGHTDATA_MONTHLY_CAP', DEFAULT_BRIGHTDATA_CALL_CAP),
      },
      cloudflare: {
        configured: Boolean(env.CF_ACCOUNT_ID?.trim() && env.CF_API_TOKEN?.trim()),
        calls: usage.providers.cloudflare.calls,
      },
      firecrawl: {
        configured: Boolean(env.FIRECRAWL_API_KEY?.trim()),
        calls: usage.providers.firecrawl.calls,
        monthlyCallCap: parsePositiveIntEnv(env, 'FIRECRAWL_MONTHLY_CAP', DEFAULT_FIRECRAWL_CALL_CAP),
      },
    },
  };
}

function sanitizeErrorMessage(err: unknown, secrets: Array<string | undefined>): string {
  let msg = err instanceof Error ? err.message : String(err);
  msg = msg.replace(/([?&](?:token|apikey|api_key|key)=)[^&\s)\]]+/gi, '$1[REDACTED]');
  for (const s of secrets) {
    const trimmed = s?.trim();
    if (trimmed && trimmed.length >= 6) {
      msg = msg.split(trimmed).join('[REDACTED]');
    }
  }
  return msg.slice(0, 240);
}

async function readSafeErrorSnippet(
  resp: Response,
  secrets: Array<string | undefined>
): Promise<string | null> {
  try {
    const raw = (await resp.text()).slice(0, 600);
    if (!raw.trim()) return null;
    let extracted = raw;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const candidate =
        (typeof parsed.detail === 'string' && parsed.detail) ||
        (typeof parsed.message === 'string' && parsed.message) ||
        (typeof parsed.error === 'string' && parsed.error) ||
        (typeof parsed.title === 'string' && parsed.title) ||
        null;
      if (candidate) extracted = candidate;
    } catch {
      extracted = raw.replace(/<[^>]+>/g, ' ');
    }
    const compact = extracted.replace(/\s+/g, ' ').trim();
    if (!compact) return null;
    return sanitizeErrorMessage(compact, secrets).slice(0, 120);
  } catch {
    return null;
  }
}

export function formatCloudFallbackDiagnostics(
  attempts: CloudFallbackAttempt[] | undefined,
  env: NodeJS.ProcessEnv = process.env
): string {
  const configured = getConfiguredCloudFallbackProviders(env);
  const secrets = collectConfiguredSecrets(env);
  const keysPart =
    configured.length > 0
      ? `fallback keys loaded: [${configured.join(', ')}]`
      : 'fallback keys loaded: none';

  const list = Array.isArray(attempts) ? attempts : [];
  if (list.length === 0) return keysPart;

  const formatted = list.slice(0, 8).map((a) => {
    const rawReason = a.reason ? sanitizeErrorMessage(a.reason, secrets).replace(/\s+/g, ' ').trim() : '';
    const shortReason = rawReason.length > 100 ? `${rawReason.slice(0, 97)}...` : rawReason;
    if (a.ok) {
      return shortReason ? `${a.provider}: ok (${shortReason})` : `${a.provider}: ok`;
    }
    const codeMatch = /\bHTTP\s+(\d{3})\b/i.exec(shortReason);
    if (codeMatch) {
      const detail = shortReason.replace(/\bHTTP\s+\d{3}\b[:\s-]*/i, '').trim();
      return detail ? `${a.provider}: ${codeMatch[1]} (${detail})` : `${a.provider}: ${codeMatch[1]}`;
    }
    return shortReason ? `${a.provider}: err (${shortReason})` : `${a.provider}: err`;
  });

  return `${keysPart} | ${formatted.join(', ')}`;
}

function isLikelyUiNoiseImageUrl(url: string, alt?: string, width?: number | null, height?: number | null): boolean {
  const low = url.toLowerCase();
  if (/favicon|spacer|1x1|analytics|tracking|grey-pixel|blank\.gif|transparent\.png|pixel\.gif|sprite/i.test(low)) {
    return true;
  }
  if (/\.svg(?:[?#]|$)/i.test(low)) return true;
  if (low.startsWith('data:') || low.startsWith('javascript:') || low.startsWith('blob:')) return true;
  if (width && height && width <= 48 && height <= 48) return true;
  if (alt && /^(?:logo|icon|badge|arrow|chevron|spinner|loader)$/i.test(alt.trim())) return true;
  return false;
}

function normalizeHttpMediaUrl(raw: unknown, baseUrl: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /^(?:data|javascript|vbscript|blob|file):/i.test(trimmed)) return null;
  const normalized = sanitizeAndNormalizeUrl(trimmed, baseUrl);
  if (!normalized || !/^https?:\/\//i.test(normalized)) return null;
  return normalized;
}

function parseSrcsetBestUrl(srcset: string, baseUrl: string): string | null {
  const candidates = srcset
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const tokens = part.split(/\s+/);
      const url = tokens[0] || '';
      const descriptor = tokens[1] || '';
      let score = 1;
      const wMatch = /^(\d+)w$/i.exec(descriptor);
      const xMatch = /^([\d.]+)x$/i.exec(descriptor);
      if (wMatch) score = Number(wMatch[1]);
      else if (xMatch) score = Number(xMatch[1]) * 1000;
      return { url, score };
    })
    .filter((c) => Boolean(c.url))
    .sort((a, b) => b.score - a.score);
  return candidates.length > 0 ? normalizeHttpMediaUrl(candidates[0].url, baseUrl) : null;
}

function collectJsonLdNodes(value: unknown, out: Record<string, unknown>[]): void {
  if (!value) return;
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdNodes(item, out);
    return;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj['@graph'])) {
      collectJsonLdNodes(obj['@graph'], out);
    }
    out.push(obj);
  }
}

function extractImageStrings(val: unknown, baseUrl: string, out: string[]): void {
  if (!val) return;
  if (typeof val === 'string') {
    const u = normalizeHttpMediaUrl(val, baseUrl);
    if (u) out.push(u);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) extractImageStrings(item, baseUrl, out);
    return;
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.url === 'string') extractImageStrings(obj.url, baseUrl, out);
    if (typeof obj.contentUrl === 'string') extractImageStrings(obj.contentUrl, baseUrl, out);
    if (typeof obj.thumbnailUrl === 'string') extractImageStrings(obj.thumbnailUrl, baseUrl, out);
  }
}

function hasType(node: Record<string, unknown>, target: string): boolean {
  const t = node['@type'];
  if (typeof t === 'string') return t.toLowerCase() === target.toLowerCase();
  if (Array.isArray(t)) return t.some((v) => typeof v === 'string' && v.toLowerCase() === target.toLowerCase());
  return false;
}

function dedupeUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of urls) {
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function isJsShellPayload(payload: ParsedUniversalHtmlPayload): boolean {
  if (payload.rawMetadata?.reddit_login_wall === true) return true;
  const check = isBlockedOrShellContent(
    `${payload.title || ''}\n${payload.text || ''}`,
    payload.title || undefined,
    payload.canonicalUrl || undefined,
    {
      ogTitle: typeof payload.rawMetadata?.og_title === 'string' ? payload.rawMetadata.og_title : null,
      ogDescription: typeof payload.rawMetadata?.og_description === 'string' ? payload.rawMetadata.og_description : null,
      mediaCount: payload.imageUrls.length + payload.videoUrls.length + (payload.audioUrls?.length || 0),
    }
  );
  if (check.blocked) return true;
  const totalMedia = payload.imageUrls.length + payload.videoUrls.length + (payload.audioUrls?.length || 0);
  return payload.wordCount < 20 && !payload.rawMetadata?.og_title && !payload.rawMetadata?.og_description && totalMedia === 0;
}

export function isAkamaiOrCloudflareShell(html: string, parsed: ParsedUniversalHtmlPayload): boolean {
  const check = isBlockedOrShellContent(html || `${parsed.title || ''}\n${parsed.text || ''}`, parsed.title || undefined, parsed.canonicalUrl || undefined, {
    ogTitle: typeof parsed.rawMetadata?.og_title === 'string' ? parsed.rawMetadata.og_title : null,
    ogDescription: typeof parsed.rawMetadata?.og_description === 'string' ? parsed.rawMetadata.og_description : null,
    mediaCount: parsed.imageUrls.length + parsed.videoUrls.length + (parsed.audioUrls?.length || 0),
  });
  if (check.blocked) return true;
  return isJsShellPayload(parsed);
}

export function parseHtmlToUniversalPayload(html: string, targetUrl: string): ParsedUniversalHtmlPayload {
  const safeHtml = typeof html === 'string' ? html : '';
  const trimmedSafe = safeHtml.trim();
  if (!trimmedSafe || ((trimmedSafe.startsWith('{') || trimmedSafe.startsWith('[')) && !trimmedSafe.includes('<'))) {
    return {
      title: null,
      description: null,
      author: null,
      siteName: extractDomain(targetUrl) || null,
      canonicalUrl: null,
      publishedAt: null,
      language: null,
      text: '',
      wordCount: 0,
      imageUrls: [],
      videoUrls: [],
      audioUrls: [],
      thumbnailUrl: null,
      product: null,
      rawMetadata: {},
    };
  }
  const { document } = parseHTML(safeHtml);

  const meta = (selector: string): string | null => {
    const el = document.querySelector(selector);
    const val = el?.getAttribute('content') || el?.getAttribute('href') || '';
    const cleaned = cleanText(val, 600);
    return cleaned || null;
  };

  const ogTitle = meta('meta[property="og:title"]') || meta('meta[name="twitter:title"]');
  let title = ogTitle;
  if (!title) {
    const tEl = document.querySelector('title');
    if (tEl?.textContent) title = cleanText(tEl.textContent, 260) || null;
  }

  const ogDescription = meta('meta[property="og:description"]') || meta('meta[name="twitter:description"]');
  let description = ogDescription || meta('meta[name="description"]');
  let author = meta('meta[name="author"]') || meta('meta[property="article:author"]');
  let siteName = meta('meta[property="og:site_name"]');
  const canonicalRaw = meta('link[rel="canonical"]') || meta('meta[property="og:url"]');
  const canonicalUrl = canonicalRaw ? normalizeHttpMediaUrl(canonicalRaw, targetUrl) : null;
  let publishedAt = meta('meta[property="article:published_time"]') || meta('meta[name="pubdate"]');
  const language = cleanText(document.documentElement?.getAttribute('lang') || '', 24) || null;

  const jsonLdImages: string[] = [];
  const metaImages: string[] = [];
  const domImages: string[] = [];
  const videoUrls: string[] = [];
  let product: ParsedUniversalProduct | null = null;
  const readProduct = (): ParsedUniversalProduct | null => product;
  const rawMetadata: Record<string, unknown> = {
    ...(ogTitle ? { og_title: ogTitle } : {}),
    ...(ogDescription ? { og_description: ogDescription } : {}),
  };

  // 1. OpenGraph / Twitter media meta tags
  for (const el of Array.from(document.querySelectorAll('meta[property], meta[name]'))) {
    const prop = (el.getAttribute('property') || el.getAttribute('name') || '').toLowerCase();
    const content = el.getAttribute('content') || '';
    if (!content) continue;
    if (
      prop === 'og:image' ||
      prop === 'og:image:secure_url' ||
      prop === 'og:image:url' ||
      prop === 'twitter:image' ||
      prop === 'twitter:image:src'
    ) {
      const u = normalizeHttpMediaUrl(content, targetUrl);
      if (u && !isLikelyUiNoiseImageUrl(u)) metaImages.push(u);
    } else if (
      prop === 'og:video' ||
      prop === 'og:video:secure_url' ||
      prop === 'og:video:url' ||
      prop === 'twitter:player:stream'
    ) {
      const u = normalizeHttpMediaUrl(content, targetUrl);
      if (u) videoUrls.push(u);
    }
  }

  // 2. JSON-LD structured data (Product, Article, VideoObject)
  const jsonLdNodes: Record<string, unknown>[] = [];
  for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    const rawJson = script.textContent?.trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      collectJsonLdNodes(parsed, jsonLdNodes);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  for (const node of jsonLdNodes) {
    if (hasType(node, 'Product')) {
      const prodImages: string[] = [];
      extractImageStrings(node.image, targetUrl, prodImages);
      jsonLdImages.push(...prodImages);

      const offersRaw = Array.isArray(node.offers) ? node.offers[0] : node.offers;
      const offer = offersRaw && typeof offersRaw === 'object' ? (offersRaw as Record<string, unknown>) : null;
      const brandObj = node.brand && typeof node.brand === 'object' ? (node.brand as Record<string, unknown>) : null;
      const brandName =
        typeof node.brand === 'string'
          ? cleanText(node.brand, 120)
          : brandObj && typeof brandObj.name === 'string'
            ? cleanText(brandObj.name, 120)
            : null;
      const prodName = typeof node.name === 'string' ? cleanText(node.name, 260) : null;
      const prodDesc = typeof node.description === 'string' ? cleanText(node.description, 2000) : null;
      const priceVal =
        offer?.price !== undefined && offer?.price !== null
          ? String(offer.price)
          : offer?.lowPrice !== undefined && offer?.lowPrice !== null
            ? String(offer.lowPrice)
            : null;
      const currency = typeof offer?.priceCurrency === 'string' ? offer.priceCurrency.trim() : null;
      const availability = typeof offer?.availability === 'string' ? offer.availability.split('/').pop() || offer.availability : null;
      const sku = typeof node.sku === 'string' ? cleanText(node.sku, 80) : null;

      const prevProduct = readProduct();
      product = {
        name: prodName || prevProduct?.name || null,
        brand: brandName || prevProduct?.brand || null,
        description: prodDesc || prevProduct?.description || null,
        price: priceVal || prevProduct?.price || null,
        currency: currency || prevProduct?.currency || null,
        availability: availability || prevProduct?.availability || null,
        sku: sku || prevProduct?.sku || null,
        images: dedupeUrls([...(prevProduct?.images || []), ...prodImages]),
      };
      if (prodName && !title) title = prodName;
      if (prodDesc && !description) description = cleanText(prodDesc, 600);
      if (brandName && !author) author = brandName;
      rawMetadata.json_ld_product = {
        name: product.name,
        brand: product.brand,
        price: product.price,
        currency: product.currency,
        availability: product.availability,
        sku: product.sku,
        image_count: product.images.length,
      };
    } else if (
      hasType(node, 'Article') ||
      hasType(node, 'NewsArticle') ||
      hasType(node, 'BlogPosting')
    ) {
      if (typeof node.headline === 'string' && !title) title = cleanText(node.headline, 260);
      if (typeof node.description === 'string' && !description) description = cleanText(node.description, 600);
      if (typeof node.datePublished === 'string' && !publishedAt) publishedAt = node.datePublished.trim();
      const authObj = Array.isArray(node.author) ? node.author[0] : node.author;
      if (typeof authObj === 'string' && !author) author = cleanText(authObj, 120);
      else if (authObj && typeof authObj === 'object' && typeof (authObj as Record<string, unknown>).name === 'string' && !author) {
        author = cleanText(String((authObj as Record<string, unknown>).name), 120);
      }
      extractImageStrings(node.image, targetUrl, jsonLdImages);
    } else if (hasType(node, 'VideoObject')) {
      if (typeof node.name === 'string' && !title) title = cleanText(node.name, 260);
      if (typeof node.description === 'string' && !description) description = cleanText(node.description, 600);
      if (typeof node.uploadDate === 'string' && !publishedAt) publishedAt = node.uploadDate.trim();
      extractImageStrings(node.thumbnailUrl, targetUrl, jsonLdImages);
      if (typeof node.contentUrl === 'string') {
        const u = normalizeHttpMediaUrl(node.contentUrl, targetUrl);
        if (u) videoUrls.push(u);
      }
    }
  }

  // 3. DOM high-res images & video elements
  for (const img of Array.from(document.querySelectorAll('img'))) {
    const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
    const candidate =
      (srcset ? parseSrcsetBestUrl(srcset, targetUrl) : null) ||
      normalizeHttpMediaUrl(img.getAttribute('data-src') || '', targetUrl) ||
      normalizeHttpMediaUrl(img.getAttribute('src') || '', targetUrl);
    if (!candidate) continue;
    const alt = img.getAttribute('alt') || '';
    const wAttr = Number(img.getAttribute('width') || '0');
    const hAttr = Number(img.getAttribute('height') || '0');
    const w = Number.isFinite(wAttr) && wAttr > 0 ? wAttr : null;
    const h = Number.isFinite(hAttr) && hAttr > 0 ? hAttr : null;
    if (isLikelyUiNoiseImageUrl(candidate, alt, w, h)) continue;
    domImages.push(candidate);
  }

  for (const video of Array.from(document.querySelectorAll('video'))) {
    const src = normalizeHttpMediaUrl(video.getAttribute('src') || '', targetUrl);
    if (src) videoUrls.push(src);
    const poster = normalizeHttpMediaUrl(video.getAttribute('poster') || '', targetUrl);
    if (poster && !isLikelyUiNoiseImageUrl(poster)) domImages.push(poster);
  }
  for (const source of Array.from(document.querySelectorAll('video source[src]'))) {
    const src = normalizeHttpMediaUrl(source.getAttribute('src') || '', targetUrl);
    if (src) videoUrls.push(src);
  }

  // 4. Readability clean text extraction (fallback to body text / product summary)
  let cleanBody = '';
  try {
    const readerDoc = parseHTML(safeHtml).document;
    const reader = new Readability(readerDoc as unknown as Document);
    const article = reader.parse();
    if (article?.title && !title) title = cleanText(article.title, 260);
    if (article?.byline && !author) author = cleanText(article.byline, 120);
    if (article?.siteName && !siteName) siteName = cleanText(article.siteName, 120);
    if (article?.excerpt && !description) description = cleanText(article.excerpt, 600);
    if (article?.textContent) {
      cleanBody = article.textContent.replace(/\s+/g, ' ').trim();
    }
  } catch {
    // Fallback below
  }

  if (!cleanBody || countWords(cleanBody) < 15) {
    // Remove script/style/noscript before fallback body text
    const bodyClone = parseHTML(safeHtml).document;
    for (const bad of Array.from(bodyClone.querySelectorAll('script, style, noscript, svg, template'))) {
      bad.remove();
    }
    const rawBody = (bodyClone.body?.textContent || '').replace(/\s+/g, ' ').trim();
    if (countWords(rawBody) > countWords(cleanBody)) cleanBody = rawBody;
  }

  const productLines: string[] = [];
  if (product) {
    if (product.name) productLines.push(product.name);
    if (product.brand) productLines.push(`Brand: ${product.brand}`);
    if (product.price) {
      productLines.push(`Price: ${product.currency ? `${product.currency} ` : ''}${product.price}`);
    }
    if (product.availability) productLines.push(`Availability: ${product.availability}`);
    if (product.description) productLines.push(product.description);
  }
  if (productLines.length > 0 && countWords(cleanBody) < 30) {
    cleanBody = productLines.join('\n').trim();
  }
  if (!cleanBody && description) {
    cleanBody = description;
  }

  const imageUrls = dedupeUrls([...jsonLdImages, ...metaImages, ...domImages]);
  const dedupedVideos = dedupeUrls(videoUrls);
  const finalBodyText = cleanBody.slice(0, 24_000);
  const wordCount = countWords(cleanBody);
  const blockCheck = isBlockedOrShellContent(safeHtml, title || undefined, targetUrl, {
    ogTitle,
    ogDescription,
    mediaCount: imageUrls.length + dedupedVideos.length,
  });
  if (blockCheck.blocked) {
    if (/reddit/i.test(blockCheck.reason || '')) rawMetadata.reddit_login_wall = true;
    rawMetadata.blocked_shell_reason = blockCheck.reason;
  }

  return {
    title,
    description,
    author,
    siteName: siteName || extractDomain(targetUrl) || null,
    canonicalUrl,
    publishedAt,
    language,
    text: finalBodyText,
    wordCount,
    imageUrls,
    videoUrls: dedupedVideos,
    audioUrls: [],
    thumbnailUrl: imageUrls[0] || product?.images?.[0] || null,
    product,
    rawMetadata,
  };
}

function emptyProviderFailure(
  provider: CloudFallbackProviderName,
  error: string,
  skipped = false
): CloudFallbackProviderResult {
  return {
    ok: false,
    provider,
    title: null,
    description: null,
    author: null,
    siteName: null,
    canonicalUrl: null,
    publishedAt: null,
    language: null,
    text: '',
    wordCount: 0,
    imageUrls: [],
    videoUrls: [],
    product: null,
    rawMetadata: {},
    creditsEstimated: 0,
    error,
    skipped,
  };
}

function toProviderSuccess(
  provider: CloudFallbackProviderName,
  parsed: ParsedUniversalHtmlPayload,
  creditsEstimated: number,
  extraMeta?: Record<string, unknown>,
  escalatedBrowser?: boolean
): CloudFallbackProviderResult {
  return {
    ok: true,
    provider,
    ...parsed,
    rawMetadata: { ...parsed.rawMetadata, ...(extraMeta || {}) },
    creditsEstimated,
    escalatedBrowser,
  };
}

async function ensureSafeTargetUrl(targetUrl: string, opts?: CloudFallbackCallOptions): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!/^https?:\/\//i.test(targetUrl)) {
    return { ok: false, reason: 'Only http/https target URLs are permitted for cloud fallback.' };
  }
  if (opts?.skipUrlValidation) return { ok: true };
  const check = await validatePublicTargetUrl(targetUrl);
  if (!check.ok) return { ok: false, reason: check.reason };
  return { ok: true };
}

function computeEffectiveTimeout(requestedMs: number, deadlineAt?: number): number {
  if (!deadlineAt) return Math.max(100, requestedMs);
  return Math.max(100, Math.min(requestedMs, deadlineAt - Date.now()));
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  deadlineAt?: number
): Promise<Response> {
  const effectiveMs = computeEffectiveTimeout(timeoutMs, deadlineAt);
  const timeoutSignal = AbortSignal.timeout(effectiveMs);
  const signal =
    init.signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
  return await fetchImpl(url, { ...init, signal });
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractXmlTagText(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  if (!m) return null;
  const raw = m[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim();
  return raw ? decodeXmlEntities(raw) : null;
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanResolvedRedditUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/^(?:share_id|utm_|ref|ref_src|rdt|context)/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function extractCanonicalRedditUrlFromText(body: string, baseUrl: string = 'https://www.reddit.com'): string | null {
  const raw = typeof body === 'string' ? body : '';
  if (!raw) return null;
  const patterns: RegExp[] = [
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i,
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i,
    /<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:url["']/i,
    /<shreddit-post[^>]+permalink=["']([^"']+)["']/i,
    /https?:\/\/(?:www\.|old\.|new\.|sh\.)?reddit\.com\/r\/[^"'\s<>]+\/comments\/[a-z0-9]+(?:\/[^"'\s<>]*)?/i,
    /(\/r\/[a-z0-9_]+\/comments\/[a-z0-9]+(?:\/[^"'\s<>]*)?)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(raw);
    if (!m) continue;
    const rawMatch = decodeXmlEntities((m[1] || m[0] || '').trim());
    if (!rawMatch) continue;
    try {
      const candidate = new URL(rawMatch, baseUrl).toString();
      if (/\/comments\/[a-z0-9]+/i.test(candidate) && isRedditUrl(candidate)) {
        return cleanResolvedRedditUrl(candidate);
      }
    } catch {
      // continue trying next pattern
    }
  }
  return null;
}

export function deriveRedditAudioUrls(videoUrl: string | null | undefined, hasAudio: boolean = true): string[] {
  if (!hasAudio || typeof videoUrl !== 'string') return [];
  const m = /https?:\/\/v\.redd\.it\/([a-z0-9_-]+)/i.exec(videoUrl);
  if (!m) return [];
  const vidId = m[1];
  return [
    `https://v.redd.it/${vidId}/DASH_AUDIO_128.mp4`,
    `https://v.redd.it/${vidId}/DASH_audio.mp4`,
  ];
}

export async function resolveRedditShareUrl(
  targetUrl: string,
  opts: CloudFallbackCallOptions = {}
): Promise<{ ok: boolean; url: string; reason?: string; hops: number }> {
  const fetchImpl = opts.fetchImpl || fetch;
  const perHopTimeoutMs = Math.min(opts.timeoutMs ?? 8_000, 8_000);
  let current = targetUrl;

  for (let hop = 0; hop < 5; hop++) {
    const safe = await ensureSafeTargetUrl(current, opts);
    if (!safe.ok) return { ok: false, url: targetUrl, reason: safe.reason, hops: hop };

    try {
      const resp = await fetchWithTimeout(
        fetchImpl,
        current,
        {
          method: 'GET',
          redirect: 'manual',
          signal: opts.signal,
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'User-Agent':
              'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
          },
        },
        perHopTimeoutMs,
        opts.deadlineAt
      );

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        await resp.body?.cancel().catch(() => {});
        if (!location) {
          return { ok: false, url: current, reason: `HTTP ${resp.status} without Location header`, hops: hop + 1 };
        }
        const nextUrl = new URL(location, current).toString();
        const nextSafe = await ensureSafeTargetUrl(nextUrl, opts);
        if (!nextSafe.ok) return { ok: false, url: targetUrl, reason: nextSafe.reason, hops: hop + 1 };
        current = nextUrl;
        if (/\/comments\/[a-z0-9]+/i.test(current)) {
          return { ok: true, url: cleanResolvedRedditUrl(current), hops: hop + 1 };
        }
        continue;
      }

      if (resp.ok) {
        const finalUrl = resp.url && /^https?:\/\//i.test(resp.url) ? resp.url : current;
        if (/\/comments\/[a-z0-9]+/i.test(finalUrl)) {
          await resp.body?.cancel().catch(() => {});
          return { ok: true, url: cleanResolvedRedditUrl(finalUrl), hops: hop + 1 };
        }
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('html') || ct === '') {
          const html = await resp.text();
          const candidate = extractCanonicalRedditUrlFromText(html, finalUrl);
          if (candidate) {
            const candSafe = await ensureSafeTargetUrl(candidate, opts);
            if (candSafe.ok) {
              return { ok: true, url: candidate, hops: hop + 1 };
            }
          }
        } else {
          await resp.body?.cancel().catch(() => {});
        }
        return { ok: false, url: current, reason: 'Reddit share link did not redirect to /comments/ URL', hops: hop + 1 };
      }

      await resp.body?.cancel().catch(() => {});
      return { ok: false, url: current, reason: `HTTP ${resp.status}`, hops: hop + 1 };
    } catch (err) {
      return { ok: false, url: current, reason: sanitizeErrorMessage(err, []), hops: hop + 1 };
    }
  }

  return { ok: false, url: current, reason: 'Too many redirects resolving Reddit share URL', hops: 5 };
}

async function tryRedditRssFeed(
  targetUrl: string,
  opts: CloudFallbackCallOptions
): Promise<{ ok: boolean; payload?: ParsedUniversalHtmlPayload; reason?: string }> {
  const rssUrl = toRedditRssUrl(targetUrl);
  if (!rssUrl) return { ok: false, reason: 'Invalid Reddit URL for RSS' };
  const safe = await ensureSafeTargetUrl(rssUrl, opts);
  if (!safe.ok) return { ok: false, reason: safe.reason };

  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? PROVIDER_REST_TIMEOUT_MS;
  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      rssUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9',
          'User-Agent': 'Hikidashi/1.0 (local research archiver)',
        },
      },
      timeoutMs,
      opts.deadlineAt
    );
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      return { ok: false, reason: `HTTP ${resp.status}` };
    }
    const xml = await resp.text();
    const feedTitle = extractXmlTagText(xml, 'title');
    const entryMatches = xml.match(/<(?:entry|item)(?:\s[^>]*)?>[\s\S]*?<\/(?:entry|item)>/gi) || [];
    if (entryMatches.length === 0) {
      return { ok: false, reason: 'Reddit RSS returned no entries' };
    }

    const lines: string[] = [];
    const imageUrls: string[] = [];
    let firstTitle: string | null = null;
    let firstAuthor: string | null = null;
    let firstPublished: string | null = null;
    let firstDescription: string | null = null;

    for (const entry of entryMatches.slice(0, 15)) {
      const eTitle = extractXmlTagText(entry, 'title');
      const eAuthorBlock = extractXmlTagText(entry, 'author');
      const eAuthor = (eAuthorBlock && extractXmlTagText(eAuthorBlock, 'name')) || eAuthorBlock;
      const ePublished = extractXmlTagText(entry, 'published') || extractXmlTagText(entry, 'updated') || extractXmlTagText(entry, 'pubDate');
      const eContentHtml = extractXmlTagText(entry, 'content') || extractXmlTagText(entry, 'description') || '';
      const eText = stripHtmlTags(eContentHtml);

      if (!firstTitle && eTitle) firstTitle = cleanText(eTitle, 260);
      if (!firstAuthor && eAuthor) firstAuthor = cleanText(eAuthor, 120);
      if (!firstPublished && ePublished) firstPublished = ePublished.trim();
      if (!firstDescription && eText) firstDescription = cleanText(eText, 500);

      for (const imgMatch of eContentHtml.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) {
        const u = normalizeHttpMediaUrl(imgMatch[1], targetUrl);
        if (u && !isLikelyUiNoiseImageUrl(u)) imageUrls.push(u);
      }

      const part = [eTitle ? stripHtmlTags(eTitle) : '', eText].filter(Boolean).join(': ');
      if (part) lines.push(part);
    }

    const text = lines.join('\n\n').trim().slice(0, 24_000);
    const title = firstTitle || (feedTitle ? cleanText(feedTitle, 260) : null);
    if (!title && !text) return { ok: false, reason: 'Reddit RSS contained no readable text' };

    const dedupedImages = dedupeUrls(imageUrls);
    const hasRichMediaHint = /v\.redd\.it\/|reddit\.com\/gallery\//i.test(xml);

    return {
      ok: true,
      payload: {
        title,
        description: firstDescription,
        author: firstAuthor,
        siteName: 'Reddit',
        canonicalUrl: targetUrl,
        publishedAt: firstPublished,
        language: null,
        text,
        wordCount: countWords(text),
        imageUrls: dedupedImages,
        videoUrls: [],
        audioUrls: [],
        thumbnailUrl: dedupedImages[0] || null,
        product: null,
        rawMetadata: { rss_url: rssUrl, rss_entries: entryMatches.length, has_rich_media_hint: hasRichMediaHint },
      },
    };
  } catch (err) {
    return { ok: false, reason: sanitizeErrorMessage(err, []) };
  }
}

export function parseRedditJsonListing(rawBody: string, targetUrl: string): ParsedUniversalHtmlPayload | null {
  let textBody = (rawBody || '').trim();
  if (!textBody) return null;
  if (textBody.startsWith('<')) {
    const preMatch = /<pre[^>]*>([\s\S]*?)<\/pre>/i.exec(textBody);
    if (preMatch) {
      textBody = decodeXmlEntities(preMatch[1].trim());
    }
  }
  if (!textBody.startsWith('[') && !textBody.startsWith('{')) return null;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(textBody);
  } catch {
    return null;
  }

  let post: Record<string, unknown> | undefined;
  let commentChildren: Array<Record<string, unknown>> = [];

  if (Array.isArray(parsedJson)) {
    const firstListing = parsedJson[0] as Record<string, unknown> | undefined;
    const firstData = firstListing?.data as Record<string, unknown> | undefined;
    const firstChildren = Array.isArray(firstData?.children) ? firstData!.children : [];
    const firstChild = firstChildren[0] as Record<string, unknown> | undefined;
    if (firstChild?.data && typeof firstChild.data === 'object') {
      post = firstChild.data as Record<string, unknown>;
    }

    const secondListing = parsedJson[1] as Record<string, unknown> | undefined;
    const secondData = secondListing?.data as Record<string, unknown> | undefined;
    if (Array.isArray(secondData?.children)) {
      commentChildren = secondData!.children.filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'));
    }
  } else if (parsedJson && typeof parsedJson === 'object') {
    const obj = parsedJson as Record<string, unknown>;
    const objData = obj.data as Record<string, unknown> | undefined;
    const objChildren = Array.isArray(objData?.children) ? objData!.children : [];
    const firstChild = objChildren[0] as Record<string, unknown> | undefined;
    if (firstChild?.data && typeof firstChild.data === 'object') {
      post = firstChild.data as Record<string, unknown>;
    } else if (typeof obj.title === 'string' || typeof obj.id === 'string') {
      post = obj;
    }
  }

  if (!post) return null;

  const permalink =
    typeof post.permalink === 'string' && post.permalink.startsWith('/')
      ? `https://www.reddit.com${post.permalink}`
      : null;
  const canonicalUrl = permalink || targetUrl;

  const title = typeof post.title === 'string' ? cleanText(decodeXmlEntities(post.title), 260) : null;
  const rawAuthor = typeof post.author === 'string' ? post.author.trim() : '';
  const author = rawAuthor && rawAuthor !== '[deleted]' ? `u/${cleanText(rawAuthor.replace(/^u\//i, ''), 100)}` : null;
  const siteName =
    typeof post.subreddit_name_prefixed === 'string' && post.subreddit_name_prefixed.trim()
      ? cleanText(post.subreddit_name_prefixed, 100)
      : typeof post.subreddit === 'string' && post.subreddit.trim()
        ? `r/${cleanText(post.subreddit, 100)}`
        : 'Reddit';
  const createdUtc = typeof post.created_utc === 'number' && Number.isFinite(post.created_utc) ? post.created_utc : null;
  const publishedAt = createdUtc ? new Date(createdUtc * 1000).toISOString() : null;

  const selftext = typeof post.selftext === 'string' ? decodeXmlEntities(post.selftext).trim() : '';
  const commentLines: string[] = [];
  for (const ch of commentChildren) {
    if (ch.kind !== 't1' || !ch.data || typeof ch.data !== 'object') continue;
    const cd = ch.data as Record<string, unknown>;
    const cBody = typeof cd.body === 'string' ? decodeXmlEntities(cd.body).trim() : '';
    if (!cBody || cBody === '[deleted]' || cBody === '[removed]') continue;
    const cAuthorRaw = typeof cd.author === 'string' ? cd.author.trim() : '';
    const cAuthor = cAuthorRaw ? `u/${cAuthorRaw.replace(/^u\//i, '')}` : 'u/unknown';
    commentLines.push(`${cAuthor}: ${cBody.slice(0, 800)}`);
    if (commentLines.length >= 15) break;
  }

  const videoUrls: string[] = [];
  const audioUrls: string[] = [];
  let hlsUrl: string | null = null;
  let dashUrl: string | null = null;
  let durationSeconds: number | null = null;
  let hasAudioFlag = true;

  const pushVid = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const u = normalizeHttpMediaUrl(decodeXmlEntities(raw), canonicalUrl);
    if (u) videoUrls.push(u);
  };
  const inspectVideoContainer = (obj: Record<string, unknown> | undefined) => {
    if (!obj || typeof obj !== 'object') return;
    const sm = obj.secure_media as Record<string, unknown> | undefined;
    const m = obj.media as Record<string, unknown> | undefined;
    const pv = obj.preview as Record<string, unknown> | undefined;
    const candidates = [
      sm?.reddit_video as Record<string, unknown> | undefined,
      m?.reddit_video as Record<string, unknown> | undefined,
      pv?.reddit_video_preview as Record<string, unknown> | undefined,
    ];
    for (const rv of candidates) {
      if (!rv || typeof rv !== 'object') continue;
      if (typeof rv.fallback_url === 'string') {
        const cleanFb = normalizeHttpMediaUrl(decodeXmlEntities(rv.fallback_url), canonicalUrl);
        if (cleanFb) {
          videoUrls.push(cleanFb);
          if (rv.has_audio === false) hasAudioFlag = false;
          audioUrls.push(...deriveRedditAudioUrls(cleanFb, rv.has_audio !== false));
        }
      }
      if (typeof rv.hls_url === 'string') {
        const cleanHls = normalizeHttpMediaUrl(decodeXmlEntities(rv.hls_url), canonicalUrl);
        if (cleanHls) {
          videoUrls.push(cleanHls);
          if (!hlsUrl) hlsUrl = cleanHls;
        }
      }
      if (typeof rv.dash_url === 'string') {
        const cleanDash = normalizeHttpMediaUrl(decodeXmlEntities(rv.dash_url), canonicalUrl);
        if (cleanDash && !dashUrl) dashUrl = cleanDash;
      }
      if (durationSeconds === null && typeof rv.duration === 'number' && Number.isFinite(rv.duration)) {
        durationSeconds = rv.duration;
      }
    }
  };
  inspectVideoContainer(post);
  const crosspostList = Array.isArray(post.crosspost_parent_list)
    ? post.crosspost_parent_list.filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    : [];
  for (const cp of crosspostList) {
    inspectVideoContainer(cp);
  }
  if (videoUrls.length === 0 && post.is_video === true && typeof post.url === 'string') {
    pushVid(post.url);
    audioUrls.push(...deriveRedditAudioUrls(post.url, true));
  }

  const imageUrls: string[] = [];
  const isImageCandidate = (u: string): boolean => {
    try {
      const parsed = new URL(u);
      const host = parsed.hostname.toLowerCase();
      if (host === 'i.redd.it' || host === 'i.imgur.com' || host === 'preview.redd.it') return true;
      return /\.(?:jpg|jpeg|png|webp|gif|bmp|avif)(?:[?#]|$)/i.test(parsed.pathname);
    } catch {
      return false;
    }
  };
  const pushImg = (raw: unknown, requireExtOrHost = false) => {
    if (typeof raw !== 'string') return;
    const decoded = decodeXmlEntities(raw.trim());
    const u = normalizeHttpMediaUrl(decoded, canonicalUrl);
    if (!u || isLikelyUiNoiseImageUrl(u)) return;
    if (requireExtOrHost && !isImageCandidate(u)) return;
    imageUrls.push(u);
  };
  const inspectImageContainer = (obj: Record<string, unknown> | undefined) => {
    if (!obj || typeof obj !== 'object') return;
    pushImg(obj.url_overridden_by_dest, true);
    pushImg(obj.url, true);

    const mm =
      obj.media_metadata && typeof obj.media_metadata === 'object'
        ? (obj.media_metadata as Record<string, unknown>)
        : null;
    if (mm) {
      const seenIds = new Set<string>();
      const galleryData = obj.gallery_data as { items?: Array<Record<string, unknown>> } | undefined;
      const orderedIds = Array.isArray(galleryData?.items)
        ? galleryData!.items
            .map((it) => (typeof it?.media_id === 'string' ? it.media_id : ''))
            .filter(Boolean)
        : [];
      for (const id of [...orderedIds, ...Object.keys(mm)]) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const entry = mm[id] as Record<string, unknown> | undefined;
        if (!entry || typeof entry !== 'object') continue;
        const s = entry.s as Record<string, unknown> | undefined;
        if (typeof s?.mp4 === 'string') {
          pushVid(s.mp4);
        }
        pushImg(s?.u || s?.gif);
      }
    }

    const preview = obj.preview as { images?: Array<Record<string, unknown>> } | undefined;
    if (Array.isArray(preview?.images)) {
      for (const pImg of preview.images) {
        const srcObj = pImg?.source as Record<string, unknown> | undefined;
        pushImg(srcObj?.url);
      }
    }
  };
  inspectImageContainer(post);
  for (const cp of crosspostList) {
    inspectImageContainer(cp);
  }
  if (typeof post.thumbnail === 'string' && /^https?:\/\//i.test(post.thumbnail)) {
    pushImg(post.thumbnail);
  }

  const dedupedVideos = dedupeUrls(videoUrls);
  const dedupedAudio = dedupeUrls(audioUrls);
  const dedupedImages = dedupeUrls(imageUrls);
  const textParts = [selftext || title || '', commentLines.join('\n\n')].filter(Boolean);
  const fullText = textParts.join('\n\n').trim().slice(0, 24_000);
  const description = cleanText(selftext || commentLines[0] || title || '', 500);
  const thumbnailUrl = dedupedImages[0] || (typeof post.thumbnail === 'string' && /^https?:\/\//i.test(post.thumbnail) ? post.thumbnail : null);

  if (!title && !fullText && dedupedVideos.length === 0 && dedupedImages.length === 0) {
    return null;
  }

  return {
    title,
    description,
    author,
    siteName,
    canonicalUrl,
    publishedAt,
    language: null,
    text: fullText,
    wordCount: countWords(fullText),
    imageUrls: dedupedImages,
    videoUrls: dedupedVideos,
    audioUrls: dedupedAudio,
    hlsUrl,
    dashUrl,
    thumbnailUrl,
    durationSeconds,
    product: null,
    rawMetadata: {
      reddit_json_proxy: true,
      comment_count: commentLines.length,
      is_video: Boolean(post.is_video || dedupedVideos.length > 0),
      has_audio: hasAudioFlag,
      ...(hlsUrl ? { hls_url: hlsUrl } : {}),
      ...(dashUrl ? { dash_url: dashUrl } : {}),
    },
  };
}

export async function extractRedditArcticShift(
  targetUrl: string,
  opts: CloudFallbackCallOptions = {}
): Promise<{ ok: boolean; payload?: ParsedUniversalHtmlPayload; reason?: string }> {
  const postId = extractRedditPostId(targetUrl);
  if (!postId) {
    return { ok: false, reason: 'Could not determine Reddit postId for Arctic Shift' };
  }
  const postsApiUrl = `https://arctic-shift.photon-reddit.com/api/posts/ids?ids=${encodeURIComponent(postId)}`;
  const commentsApiUrl = `https://arctic-shift.photon-reddit.com/api/comments/tree?link_id=${encodeURIComponent(postId)}`;

  const safe = await ensureSafeTargetUrl(postsApiUrl, opts);
  if (!safe.ok) return { ok: false, reason: safe.reason };

  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? PROVIDER_REST_TIMEOUT_MS;
  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      postsApiUrl,
      {
        method: 'GET',
        signal: opts.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Hikidashi/1.0 (local research archiver)',
        },
      },
      timeoutMs,
      opts.deadlineAt
    );
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      return { ok: false, reason: `HTTP ${resp.status}` };
    }
    const json = (await resp.json()) as { data?: Array<Record<string, unknown>> };
    const posts = Array.isArray(json?.data) ? json.data.filter((p) => p && typeof p === 'object') : [];
    if (posts.length === 0) return { ok: false, reason: 'Arctic Shift returned no matching Reddit posts' };

    const first = posts[0];
    const commentChildren: Array<Record<string, unknown>> = [];
    const remMs = opts.deadlineAt ? opts.deadlineAt - Date.now() : timeoutMs;
    if (remMs > 1_000) {
      try {
        const cResp = await fetchWithTimeout(
          fetchImpl,
          commentsApiUrl,
          {
            method: 'GET',
            signal: opts.signal,
            headers: {
              Accept: 'application/json',
              'User-Agent': 'Hikidashi/1.0 (local research archiver)',
            },
          },
          Math.min(10_000, remMs),
          opts.deadlineAt
        );
        if (cResp.ok) {
          const cJson = (await cResp.json()) as { data?: Array<Record<string, unknown>> };
          if (Array.isArray(cJson?.data)) {
            for (const c of cJson.data.slice(0, 15)) {
              if (!c || typeof c !== 'object') continue;
              const rec = c as Record<string, unknown>;
              if (rec.kind === 't1' && rec.data && typeof rec.data === 'object') {
                commentChildren.push(rec);
              } else {
                commentChildren.push({ kind: 't1', data: rec });
              }
            }
          }
        } else {
          await cResp.body?.cancel().catch(() => {});
        }
      } catch {
        // comments fetch is best-effort
      }
    }

    const syntheticListing = [
      { kind: 'Listing', data: { children: [{ kind: 't3', data: first }] } },
      { kind: 'Listing', data: { children: commentChildren } },
    ];
    const listedPayload = parseRedditJsonListing(JSON.stringify(syntheticListing), targetUrl);
    if (!listedPayload) {
      return { ok: false, reason: 'Arctic Shift payload contained no readable text or media' };
    }

    return {
      ok: true,
      payload: {
        ...listedPayload,
        rawMetadata: {
          ...listedPayload.rawMetadata,
          arctic_shift_url: postsApiUrl,
          arctic_shift_count: posts.length,
        },
      },
    };
  } catch (err) {
    return { ok: false, reason: sanitizeErrorMessage(err, []) };
  }
}

async function runScrapingAntSingle(
  targetUrl: string,
  browser: boolean,
  opts: CloudFallbackCallOptions = {}
): Promise<{
  ok: boolean;
  html?: string;
  parsed?: ParsedUniversalHtmlPayload;
  status?: number;
  antPageStatus?: number | null;
  antLocation?: string | null;
  err?: string;
  credits: number;
  skipped?: boolean;
  geo: 'IN' | 'US';
  reddit: boolean;
}> {
  const env = getEnv(opts);
  const apiKey = env.SCRAPINGANT_API_KEY?.trim();
  const geo: 'IN' | 'US' = isIndianDomain(targetUrl) ? 'IN' : 'US';
  const reddit = isRedditUrl(targetUrl);
  if (!apiKey) return { ok: false, err: 'SCRAPINGANT_API_KEY not set', credits: 0, skipped: true, geo, reddit };

  const disabledReason = getProviderDisabledReason('scrapingant');
  if (disabledReason) {
    return { ok: false, err: `skipped (${disabledReason})`, credits: 0, skipped: true, geo, reddit };
  }

  if (isScrapingAntRestrictedDomain(targetUrl)) {
    return {
      ok: false,
      err: `skipped (ScrapingAnt Free plan restricted domain: ${normalizeHostForCache(targetUrl)})`,
      credits: 0,
      skipped: true,
      geo,
      reddit,
    };
  }

  const safe = await ensureSafeTargetUrl(targetUrl, opts);
  if (!safe.ok) return { ok: false, err: safe.reason, credits: 0, skipped: true, geo, reddit };

  const cap = parsePositiveIntEnv(env, 'SCRAPINGANT_MONTHLY_CREDIT_CAP', DEFAULT_SCRAPINGANT_CREDIT_CAP);
  const fetchImpl = opts.fetchImpl || fetch;
  const requestUrl = targetUrl;
  const cost = browser ? 125 : 25;

  const ledger = loadCloudFallbackUsage(opts);
  if (ledger.providers.scrapingant.credits + cost > cap) {
    return {
      ok: false,
      err: `ScrapingAnt monthly credit cap reached (${ledger.providers.scrapingant.credits}/${cap}, need ${cost})`,
      credits: 0,
      skipped: true,
      geo,
      reddit,
    };
  }

  const params = new URLSearchParams({
    url: requestUrl,
    proxy_type: 'residential',
    proxy_country: geo,
    browser: browser ? 'true' : 'false',
  });

  const attemptTimeoutMs =
    opts.timeoutMs ?? (browser ? PROVIDER_SCRAPINGANT_BROWSER_TIMEOUT_MS : PROVIDER_SCRAPINGANT_REST_TIMEOUT_MS);
  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `https://api.scrapingant.com/v2/general?${params.toString()}`,
      { method: 'GET', headers: { 'x-api-key': apiKey }, signal: opts.signal },
      attemptTimeoutMs,
      opts.deadlineAt
    );
    const antLocation = resp.headers?.get?.('ant-original-header-location') || null;
    const rawPageStatus = resp.headers?.get?.('ant-page-status-code') || '';
    const parsedPageStatus = rawPageStatus && /^\d{3}$/.test(rawPageStatus.trim()) ? Number(rawPageStatus.trim()) : null;

    if (!resp.ok) {
      const snippet = await readSafeErrorSnippet(resp, [apiKey]);
      maybeTripProviderCircuitBreaker('scrapingant', resp.status);
      if (resp.status === 422) {
        const restrictedHost = normalizeHostForCache(targetUrl);
        if (restrictedHost) scrapingAntRestrictedDomains.add(restrictedHost);
      }
      // ScrapingAnt does not bill failed requests
      recordUsage('scrapingant', { calls: 1, credits: 0 }, opts);
      const errMsg = snippet ? `HTTP ${resp.status}: ${snippet}` : `HTTP ${resp.status}`;
      return { ok: false, status: resp.status, antPageStatus: parsedPageStatus, antLocation, err: errMsg, credits: 0, geo, reddit };
    }
    const html = await resp.text();
    recordUsage('scrapingant', { calls: 1, credits: cost }, opts);
    const bodyTrimmed = (html || '').trim();
    const resolvedTarget = antLocation || requestUrl;
    const parsed =
      (bodyTrimmed.startsWith('[') || bodyTrimmed.startsWith('{')) && reddit
        ? parseRedditJsonListing(bodyTrimmed, resolvedTarget) || parseHtmlToUniversalPayload('', resolvedTarget)
        : parseHtmlToUniversalPayload(html || '', resolvedTarget);
    return {
      ok: true,
      html,
      parsed,
      status: resp.status,
      antPageStatus: parsedPageStatus,
      antLocation,
      credits: cost,
      geo,
      reddit,
    };
  } catch (err) {
    recordUsage('scrapingant', { calls: 1, credits: 0 }, opts);
    return { ok: false, err: sanitizeErrorMessage(err, [apiKey]), credits: 0, geo, reddit };
  }
}

export async function extractViaScrapingAnt(
  targetUrl: string,
  opts: CloudFallbackCallOptions = {}
): Promise<CloudFallbackProviderResult> {
  const startWithBrowser = Boolean(opts.scrapingAntBrowser);
  const first = await runScrapingAntSingle(targetUrl, startWithBrowser, opts);
  if (!first.ok || !first.parsed) {
    return emptyProviderFailure('scrapingant', first.err || 'ScrapingAnt request failed', Boolean(first.skipped));
  }
  const firstBlock = isBlockedOrShellContent(first.html || '', first.parsed.title || undefined, targetUrl, {
    ogTitle: typeof first.parsed.rawMetadata?.og_title === 'string' ? first.parsed.rawMetadata.og_title : null,
    ogDescription: typeof first.parsed.rawMetadata?.og_description === 'string' ? first.parsed.rawMetadata.og_description : null,
    mediaCount: first.parsed.imageUrls.length + first.parsed.videoUrls.length + (first.parsed.audioUrls?.length || 0),
  });
  if (isRedditLoginWallPayload(first.parsed) || (firstBlock.blocked && /reddit/i.test(firstBlock.reason || ''))) {
    return {
      ...emptyProviderFailure('scrapingant', firstBlock.reason || 'ScrapingAnt hit Reddit soft login wall'),
      creditsEstimated: first.credits,
    };
  }
  if (!firstBlock.blocked && (!first.antPageStatus || first.antPageStatus < 400)) {
    return toProviderSuccess(
      'scrapingant',
      first.parsed,
      first.credits,
      {
        geo_country: first.geo,
        browser: startWithBrowser,
        ...(first.antLocation ? { ant_location: first.antLocation } : {}),
        ...(first.antPageStatus ? { ant_page_status: first.antPageStatus } : {}),
      },
      startWithBrowser
    );
  }
  if (startWithBrowser) {
    return {
      ...emptyProviderFailure(
        'scrapingant',
        firstBlock.reason || (first.antPageStatus ? `ScrapingAnt target returned HTTP ${first.antPageStatus}` : 'ScrapingAnt returned empty JS/bot shell')
      ),
      creditsEstimated: first.credits,
    };
  }

  if (opts.deadlineAt && opts.deadlineAt - Date.now() < 1_500) {
    return {
      ...emptyProviderFailure('scrapingant', firstBlock.reason || 'ScrapingAnt skipped JS escalation due to chain deadline'),
      creditsEstimated: first.credits,
    };
  }

  // Escalate to residential + Chrome (125 credits) only on empty JS/bot shell
  const second = await runScrapingAntSingle(targetUrl, true, opts);
  if (!second.ok || !second.parsed) {
    return {
      ...emptyProviderFailure('scrapingant', `ScrapingAnt JS-shell escalation failed: ${second.err}`),
      creditsEstimated: first.credits,
    };
  }
  const totalCredits = first.credits + second.credits;
  const secondBlock = isBlockedOrShellContent(second.html || '', second.parsed.title || undefined, targetUrl, {
    ogTitle: typeof second.parsed.rawMetadata?.og_title === 'string' ? second.parsed.rawMetadata.og_title : null,
    ogDescription: typeof second.parsed.rawMetadata?.og_description === 'string' ? second.parsed.rawMetadata.og_description : null,
    mediaCount: second.parsed.imageUrls.length + second.parsed.videoUrls.length + (second.parsed.audioUrls?.length || 0),
  });
  if (secondBlock.blocked) {
    return {
      ...emptyProviderFailure('scrapingant', secondBlock.reason || 'ScrapingAnt returned empty JS/bot shell even with browser rendering'),
      creditsEstimated: totalCredits,
    };
  }
  return toProviderSuccess(
    'scrapingant',
    second.parsed,
    totalCredits,
    { geo_country: second.geo, browser: true, ...(second.antLocation ? { ant_location: second.antLocation } : {}) },
    true
  );
}

function resolveApifyActorId(platform: string, env: NodeJS.ProcessEnv): string {
  const p = (platform || '').toLowerCase();
  const raw =
    p === 'reddit'
      ? env.APIFY_REDDIT_ACTOR || DEFAULT_APIFY_ACTORS.reddit
      : p === 'instagram'
        ? env.APIFY_INSTAGRAM_ACTOR || DEFAULT_APIFY_ACTORS.instagram
        : p === 'tiktok'
          ? env.APIFY_TIKTOK_ACTOR || DEFAULT_APIFY_ACTORS.tiktok
          : p === 'facebook'
            ? env.APIFY_FACEBOOK_ACTOR || DEFAULT_APIFY_ACTORS.facebook
            : p === 'linkedin'
              ? env.APIFY_LINKEDIN_ACTOR || DEFAULT_APIFY_ACTORS.linkedin
              : env.APIFY_GENERAL_ACTOR || DEFAULT_APIFY_ACTORS.general;
  return raw.trim();
}

function buildApifyInput(
  actorId: string,
  platform: string,
  targetUrl: string,
  opts?: CloudFallbackCallOptions
): Record<string, unknown> {
  const actor = (actorId || '').toLowerCase();
  const p = (platform || '').toLowerCase();
  if (actor.includes('scrape-lads~reddit-scraper')) {
    return { urls: [targetUrl], maxPosts: 1, maxComments: 15, scrapeComments: true };
  }
  if (actor.includes('tri_angle~reddit-scraper')) {
    return { startUrls: [{ url: targetUrl }], maxItems: 1, maxPostCount: 1, maxComments: 15 };
  }
  if (actor.includes('reddit-scraper') || (!actor && p === 'reddit')) {
    return { startUrls: [{ url: targetUrl }], maxItems: 1, maxPostCount: 1, maxComments: 15 };
  }
  if (actor.includes('instagram-scraper') || (!actor && p === 'instagram')) {
    return { directUrls: [targetUrl], resultsLimit: 1 };
  }
  if (actor.includes('tiktok-scraper') || (!actor && p === 'tiktok')) {
    return { postURLs: [targetUrl], resultsPerPage: 1 };
  }
  if (actor.includes('facebook-posts-scraper') || (!actor && p === 'facebook')) {
    return { startUrls: [{ url: targetUrl }], resultsLimit: 1 };
  }
  if (actor.includes('linkedin-profile-posts') || actor.includes('linkedin-post') || (!actor && p === 'linkedin')) {
    return { targetUrls: [targetUrl], maxPosts: 5 };
  }
  if (actor.includes('website-content-crawler')) {
    return {
      startUrls: [{ url: targetUrl }],
      maxCrawlPages: 1,
      crawlerType: opts?.apifyCrawlerType || 'cheerio',
    };
  }
  if (actor.includes('web-scraper')) {
    return { startUrls: [{ url: targetUrl }], maxCrawlPages: 1 };
  }
  return { startUrls: [{ url: targetUrl }], maxCrawlPages: 1 };
}

function extractApifyDatasetPayload(items: unknown[], targetUrl: string): ParsedUniversalHtmlPayload | null {
  const validItems = items.filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'));
  if (validItems.length === 0) return null;

  const first =
    validItems.find(
      (it) =>
        it.dataType === 'post' ||
        typeof it.title === 'string' ||
        typeof it.caption === 'string' ||
        typeof it.selftext === 'string'
    ) || validItems[0];

  const images: string[] = [];
  const videos: string[] = [];
  const audioUrls: string[] = [];
  let hlsUrl: string | null = null;

  const pushImg = (v: unknown) => {
    const u = normalizeHttpMediaUrl(v, targetUrl);
    if (u && !isLikelyUiNoiseImageUrl(u)) images.push(u);
  };
  const pushVid = (v: unknown) => {
    const u = normalizeHttpMediaUrl(v, targetUrl);
    if (u) {
      videos.push(u);
      if (/\.m3u8(?:[?#]|$)/i.test(u) && !hlsUrl) hlsUrl = u;
      audioUrls.push(...deriveRedditAudioUrls(u, true));
    }
  };

  for (const key of ['displayUrl', 'thumbnailUrl', 'coverUrl', 'cover', 'imageUrl', 'image', 'url_overridden_by_dest']) {
    if (typeof first[key] === 'string') {
      if (key === 'url_overridden_by_dest' && !/\.(?:jpg|jpeg|png|webp|gif|bmp|avif)(?:[?#]|$)|i\.redd\.it|preview\.redd\.it/i.test(String(first[key]))) {
        continue;
      }
      pushImg(first[key]);
    } else if (Array.isArray(first[key])) {
      first[key].forEach(pushImg);
    }
  }
  if (Array.isArray(first.images)) first.images.forEach(pushImg);
  if (Array.isArray(first.childPosts)) {
    for (const child of first.childPosts) {
      if (child && typeof child === 'object') {
        const c = child as Record<string, unknown>;
        pushImg(c.displayUrl);
        pushVid(c.videoUrl);
      }
    }
  }
  for (const key of ['videoUrl', 'video_url', 'playAddr', 'mediaUrl', 'videoHlsUrl', 'hls_url', 'fallback_url']) {
    if (typeof first[key] === 'string') pushVid(first[key]);
  }
  if (Array.isArray(first.videos)) first.videos.forEach(pushVid);

  const sm = first.secure_media as Record<string, unknown> | undefined;
  const smRv = (sm?.reddit_video || (first.media as Record<string, unknown> | undefined)?.reddit_video) as Record<string, unknown> | undefined;
  if (smRv) {
    if (typeof smRv.fallback_url === 'string') pushVid(smRv.fallback_url);
    if (typeof smRv.hls_url === 'string') pushVid(smRv.hls_url);
  }

  const rawTitle =
    (typeof first.title === 'string' && first.title) ||
    (typeof first.alt === 'string' && first.alt) ||
    (typeof first.name === 'string' && first.name) ||
    null;
  const rawBody =
    (typeof first.selftext === 'string' && first.selftext) ||
    (typeof first.caption === 'string' && first.caption) ||
    (typeof first.body === 'string' && first.body) ||
    (typeof first.text === 'string' && first.text) ||
    (typeof first.description === 'string' && first.description) ||
    (typeof first.markdown === 'string' && first.markdown) ||
    '';

  const commentLines: string[] = [];
  if (Array.isArray(first.comments)) {
    for (const c of first.comments.slice(0, 15)) {
      if (!c || typeof c !== 'object') continue;
      const co = c as Record<string, unknown>;
      const cText = String(co.body || co.text || '').trim();
      if (!cText) continue;
      const cAuth = String(co.author || co.username || 'user').trim();
      commentLines.push(`${cAuth}: ${cText.slice(0, 800)}`);
    }
  }
  for (const it of validItems) {
    if (it === first) continue;
    if (it.dataType === 'comment' || (typeof it.body === 'string' && !it.title)) {
      const cText = String(it.body || '').trim();
      if (!cText) continue;
      const cAuth = String(it.author || it.username || 'user').trim();
      commentLines.push(`${cAuth}: ${cText.slice(0, 800)}`);
      if (commentLines.length >= 15) break;
    }
  }

  const rawAuthor =
    (typeof first.username === 'string' && first.username) ||
    (typeof first.ownerUsername === 'string' && first.ownerUsername) ||
    (typeof first.ownerFullName === 'string' && first.ownerFullName) ||
    (typeof first.author === 'string' && first.author) ||
    (first.authorMeta && typeof first.authorMeta === 'object'
      ? String((first.authorMeta as Record<string, unknown>).name || (first.authorMeta as Record<string, unknown>).nickName || '')
      : '') ||
    null;
  const publishedAt =
    (typeof first.timestamp === 'string' && first.timestamp) ||
    (typeof first.createTimeISO === 'string' && first.createTimeISO) ||
    (typeof first.createdAt === 'string' && first.createdAt) ||
    (typeof first.time === 'string' && first.time) ||
    null;
  const siteName =
    (typeof first.subreddit_name_prefixed === 'string' && first.subreddit_name_prefixed) ||
    (typeof first.subreddit === 'string' && first.subreddit ? `r/${first.subreddit}` : null) ||
    extractDomain(targetUrl) ||
    null;
  const permalink =
    typeof first.permalink === 'string' && first.permalink.startsWith('/')
      ? `https://www.reddit.com${first.permalink}`
      : null;
  const canonicalUrl = permalink || normalizeHttpMediaUrl(first.canonicalUrl || first.url, targetUrl) || targetUrl;

  const dedupedImages = dedupeUrls(images);
  const dedupedVideos = dedupeUrls(videos);
  const dedupedAudio = dedupeUrls(audioUrls);
  const combinedText = [rawBody.trim(), commentLines.join('\n\n')].filter(Boolean).join('\n\n').trim().slice(0, 24_000);
  const title = rawTitle ? cleanText(rawTitle, 260) : combinedText ? cleanText(combinedText, 120) : null;

  if (!title && !combinedText && dedupedImages.length === 0 && dedupedVideos.length === 0) return null;

  return {
    title,
    description: combinedText ? cleanText(combinedText, 500) : null,
    author: rawAuthor ? cleanText(rawAuthor, 120) : null,
    siteName,
    canonicalUrl,
    publishedAt,
    language: null,
    text: combinedText,
    wordCount: countWords(combinedText),
    imageUrls: dedupedImages,
    videoUrls: dedupedVideos,
    audioUrls: dedupedAudio,
    hlsUrl,
    thumbnailUrl: dedupedImages[0] || null,
    product: null,
    rawMetadata: {
      apify_item_count: validItems.length,
      media_kv_storage: false,
      comment_count: commentLines.length,
    },
  };
}

async function runApifyActorOnce(
  actorId: string,
  targetUrl: string,
  platform: string,
  token: string,
  opts: CloudFallbackCallOptions
): Promise<{ ok: boolean; status?: number; payload?: ParsedUniversalHtmlPayload; error?: string }> {
  if (!SAFE_ACTOR_ID_RE.test(actorId)) {
    return { ok: false, error: `Invalid Apify actor identifier: ${actorId}` };
  }
  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? PROVIDER_APIFY_TIMEOUT_MS;
  const effectiveTimeout = computeEffectiveTimeout(timeoutMs, opts.deadlineAt);
  const url = `https://api.apify.com/v2/acts/${encodeURIComponent(actorId)}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=45&memory=1024`;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildApifyInput(actorId, platform, targetUrl, opts)),
        signal: opts.signal,
      },
      effectiveTimeout,
      opts.deadlineAt
    );
    recordUsage('apify', { calls: 1 }, opts);
    if (!resp.ok) {
      maybeTripProviderCircuitBreaker('apify', resp.status);
      const snippet = await readSafeErrorSnippet(resp, [token]);
      return { ok: false, status: resp.status, error: snippet ? `HTTP ${resp.status}: ${snippet}` : `HTTP ${resp.status}` };
    }
    const items = (await resp.json()) as unknown;
    if (!Array.isArray(items) || items.length === 0) {
      return { ok: false, status: 200, error: `Apify actor ${actorId} returned empty dataset` };
    }
    const parsed = extractApifyDatasetPayload(items, targetUrl);
    if (!parsed) {
      return { ok: false, status: 200, error: `Apify actor ${actorId} items contained no usable metadata or media URLs` };
    }
    const blockCheck = isBlockedOrShellContent(
      `${parsed.title || ''}\n${parsed.text || ''}`,
      parsed.title || undefined,
      parsed.canonicalUrl || targetUrl,
      {
        ogTitle: parsed.title,
        ogDescription: parsed.description,
        mediaCount: parsed.imageUrls.length + parsed.videoUrls.length + (parsed.audioUrls?.length || 0),
      }
    );
    if (blockCheck.blocked) {
      return { ok: false, status: 200, error: `Apify actor ${actorId}: ${blockCheck.reason}` };
    }
    return { ok: true, status: 200, payload: parsed };
  } catch (err) {
    recordUsage('apify', { calls: 1 }, opts);
    return { ok: false, error: sanitizeErrorMessage(err, [token]) };
  }
}

export async function extractViaApify(
  targetUrl: string,
  platform = 'general',
  opts: CloudFallbackCallOptions = {}
): Promise<CloudFallbackProviderResult> {
  const env = getEnv(opts);
  const token = env.APIFY_TOKEN?.trim();
  if (!token) return emptyProviderFailure('apify', 'APIFY_TOKEN not set', true);

  const disabledReason = getProviderDisabledReason('apify');
  if (disabledReason) return emptyProviderFailure('apify', `skipped (${disabledReason})`, true);

  const safe = await ensureSafeTargetUrl(targetUrl, opts);
  if (!safe.ok) return emptyProviderFailure('apify', safe.reason, true);

  const primaryActor = resolveApifyActorId(platform, env);
  const firstTry = await runApifyActorOnce(primaryActor, targetUrl, platform, token, opts);
  if (firstTry.ok && firstTry.payload) {
    return toProviderSuccess('apify', firstTry.payload, 0, { actor_id: primaryActor });
  }

  // For Reddit, automatically fall back to tri_angle~reddit-scraper on 404/400/empty
  const pLower = (platform || '').toLowerCase();
  if (
    (pLower === 'reddit' || isRedditUrl(targetUrl)) &&
    primaryActor !== 'tri_angle~reddit-scraper' &&
    (!opts.deadlineAt || opts.deadlineAt - Date.now() > 4_000) &&
    firstTry.status !== 401 &&
    firstTry.status !== 402
  ) {
    const secondActor = 'tri_angle~reddit-scraper';
    const secondTry = await runApifyActorOnce(secondActor, targetUrl, 'reddit', token, opts);
    if (secondTry.ok && secondTry.payload) {
      return toProviderSuccess('apify', secondTry.payload, 0, { actor_id: secondActor, primary_failed: firstTry.error });
    }
    return emptyProviderFailure('apify', `${firstTry.error || 'primary failed'}; ${secondTry.error || 'fallback failed'}`);
  }

  return emptyProviderFailure('apify', firstTry.error || 'Apify extraction failed');
}

async function runZenRowsSingle(
  targetUrl: string,
  _jsRender: boolean,
  opts: CloudFallbackCallOptions = {}
): Promise<{
  ok: boolean;
  html?: string;
  parsed?: ParsedUniversalHtmlPayload;
  status?: number;
  err?: string;
  credits: number;
  skipped?: boolean;
  geo: 'IN' | null;
  reddit: boolean;
}> {
  const env = getEnv(opts);
  const apiKey = env.ZENROWS_API_KEY?.trim();
  const geo = detectGeoCountryForUrl(targetUrl);
  const reddit = isRedditUrl(targetUrl);
  if (!apiKey) return { ok: false, err: 'ZENROWS_API_KEY not set', credits: 0, skipped: true, geo, reddit };

  const disabledReason = getProviderDisabledReason('zenrows');
  if (disabledReason) {
    return { ok: false, err: `skipped (${disabledReason})`, credits: 0, skipped: true, geo, reddit };
  }

  const safe = await ensureSafeTargetUrl(targetUrl, opts);
  if (!safe.ok) return { ok: false, err: safe.reason, credits: 0, skipped: true, geo, reddit };

  const cap = parsePositiveIntEnv(env, 'ZENROWS_MONTHLY_CREDIT_CAP', DEFAULT_ZENROWS_CREDIT_CAP);
  const fetchImpl = opts.fetchImpl || fetch;
  const requestUrl = targetUrl;
  const cost = 25;

  const ledger = loadCloudFallbackUsage(opts);
  if (ledger.providers.zenrows.credits + cost > cap) {
    return {
      ok: false,
      err: `ZenRows monthly credit cap reached (${ledger.providers.zenrows.credits}/${cap}, need ${cost})`,
      credits: 0,
      skipped: true,
      geo,
      reddit,
    };
  }

  const params = new URLSearchParams({
    apikey: apiKey,
    url: requestUrl,
    mode: 'auto',
    original_status: 'true',
  });
  if (geo) params.set('proxy_country', geo.toLowerCase());

  const attemptTimeoutMs = opts.timeoutMs ?? PROVIDER_ZENROWS_TIMEOUT_MS;
  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `https://api.zenrows.com/v1/?${params.toString()}`,
      { method: 'GET', signal: opts.signal },
      attemptTimeoutMs,
      opts.deadlineAt
    );
    if (!resp.ok) {
      maybeTripProviderCircuitBreaker('zenrows', resp.status);
      const snippet = await readSafeErrorSnippet(resp, [apiKey]);
      recordUsage('zenrows', { calls: 1, credits: 0 }, opts);
      const errMsg = snippet ? `HTTP ${resp.status}: ${snippet}` : `HTTP ${resp.status}`;
      return { ok: false, status: resp.status, err: errMsg, credits: 0, geo, reddit };
    }
    const html = await resp.text();
    recordUsage('zenrows', { calls: 1, credits: cost }, opts);
    const bodyTrimmed = (html || '').trim();
    const parsed =
      (bodyTrimmed.startsWith('[') || bodyTrimmed.startsWith('{')) && reddit
        ? parseRedditJsonListing(bodyTrimmed, requestUrl) || parseHtmlToUniversalPayload('', requestUrl)
        : parseHtmlToUniversalPayload(html || '', requestUrl);
    return { ok: true, html, parsed, status: resp.status, credits: cost, geo, reddit };
  } catch (err) {
    recordUsage('zenrows', { calls: 1, credits: 0 }, opts);
    return { ok: false, err: sanitizeErrorMessage(err, [apiKey]), credits: 0, geo, reddit };
  }
}

export async function extractViaZenRows(
  targetUrl: string,
  opts: CloudFallbackCallOptions = {}
): Promise<CloudFallbackProviderResult> {
  const res = await runZenRowsSingle(targetUrl, true, opts);
  if (!res.ok || !res.parsed) {
    return emptyProviderFailure('zenrows', res.err || 'ZenRows request failed', Boolean(res.skipped));
  }
  const blockCheck = isBlockedOrShellContent(res.html || '', res.parsed.title || undefined, targetUrl, {
    ogTitle: typeof res.parsed.rawMetadata?.og_title === 'string' ? res.parsed.rawMetadata.og_title : null,
    ogDescription: typeof res.parsed.rawMetadata?.og_description === 'string' ? res.parsed.rawMetadata.og_description : null,
    mediaCount: res.parsed.imageUrls.length + res.parsed.videoUrls.length + (res.parsed.audioUrls?.length || 0),
  });
  if (isRedditLoginWallPayload(res.parsed) || blockCheck.blocked) {
    return {
      ...emptyProviderFailure('zenrows', blockCheck.reason || 'ZenRows returned blocked/shell content'),
      creditsEstimated: res.credits,
    };
  }
  return toProviderSuccess(
    'zenrows',
    res.parsed,
    res.credits,
    { mode: 'auto', original_status: true, geo_country: res.geo || 'auto' },
    true
  );
}

export async function extractViaBrightData(
  targetUrl: string,
  opts: CloudFallbackCallOptions = {}
): Promise<CloudFallbackProviderResult> {
  const env = getEnv(opts);
  const apiKey = env.BRIGHTDATA_API_KEY?.trim();
  if (!apiKey) return emptyProviderFailure('brightdata', 'BRIGHTDATA_API_KEY not set', true);

  const disabledReason = getProviderDisabledReason('brightdata');
  if (disabledReason) {
    return emptyProviderFailure('brightdata', `skipped (${disabledReason})`, true);
  }

  const safe = await ensureSafeTargetUrl(targetUrl, opts);
  if (!safe.ok) return emptyProviderFailure('brightdata', safe.reason, true);

  const cap = parsePositiveIntEnv(env, 'BRIGHTDATA_MONTHLY_CAP', DEFAULT_BRIGHTDATA_CALL_CAP);
  const ledger = loadCloudFallbackUsage(opts);
  if (ledger.providers.brightdata.calls >= cap) {
    return emptyProviderFailure(
      'brightdata',
      `Bright Data monthly hard cap reached (${ledger.providers.brightdata.calls}/${cap})`,
      true
    );
  }

  const zone = (env.BRIGHTDATA_ZONE || 'web_unlocker1').trim();
  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? PROVIDER_REST_TIMEOUT_MS;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      'https://api.brightdata.com/request',
      {
        method: 'POST',
        signal: opts.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          zone,
          url: targetUrl,
          format: 'raw',
        }),
      },
      timeoutMs,
      opts.deadlineAt
    );
    recordUsage('brightdata', { calls: 1 }, opts);
    if (!resp.ok) {
      maybeTripProviderCircuitBreaker('brightdata', resp.status);
      const snippet = await readSafeErrorSnippet(resp, [apiKey]);
      return emptyProviderFailure('brightdata', snippet ? `HTTP ${resp.status}: ${snippet}` : `HTTP ${resp.status}`);
    }
    const html = await resp.text();
    const parsed = parseHtmlToUniversalPayload(html, targetUrl);
    const blockCheck = isBlockedOrShellContent(html, parsed.title || undefined, targetUrl, {
      ogTitle: typeof parsed.rawMetadata?.og_title === 'string' ? parsed.rawMetadata.og_title : null,
      ogDescription: typeof parsed.rawMetadata?.og_description === 'string' ? parsed.rawMetadata.og_description : null,
      mediaCount: parsed.imageUrls.length + parsed.videoUrls.length + (parsed.audioUrls?.length || 0),
    });
    if (isRedditLoginWallPayload(parsed) || blockCheck.blocked) {
      return emptyProviderFailure('brightdata', blockCheck.reason || 'Bright Data returned blocked/shell content');
    }
    return toProviderSuccess('brightdata', parsed, 1, { zone });
  } catch (err) {
    recordUsage('brightdata', { calls: 1 }, opts);
    return emptyProviderFailure('brightdata', sanitizeErrorMessage(err, [apiKey]));
  }
}

export async function extractViaCloudflareBrowser(
  targetUrl: string,
  opts: CloudFallbackCallOptions = {}
): Promise<CloudFallbackProviderResult> {
  if (isRedditUrl(targetUrl) || isAkamaiHardenedDomain(targetUrl) || isIndianDomain(targetUrl)) {
    return emptyProviderFailure(
      'cloudflare',
      'Skipped Cloudflare Browser Run for Reddit/Akamai/Indian domain',
      true
    );
  }

  const env = getEnv(opts);
  const accountId = env.CF_ACCOUNT_ID?.trim();
  const apiToken = env.CF_API_TOKEN?.trim();
  if (!accountId || !apiToken) {
    return emptyProviderFailure('cloudflare', 'CF_ACCOUNT_ID / CF_API_TOKEN not set', true);
  }
  if (!SAFE_CF_ACCOUNT_RE.test(accountId)) {
    return emptyProviderFailure('cloudflare', 'Invalid CF_ACCOUNT_ID format', true);
  }

  const disabledReason = getProviderDisabledReason('cloudflare');
  if (disabledReason) {
    return emptyProviderFailure('cloudflare', `skipped (${disabledReason})`, true);
  }

  const safe = await ensureSafeTargetUrl(targetUrl, opts);
  if (!safe.ok) return emptyProviderFailure('cloudflare', safe.reason, true);

  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? PROVIDER_CF_TIMEOUT_MS;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/browser-run/content`,
      {
        method: 'POST',
        signal: opts.signal,
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url: targetUrl,
          gotoOptions: { waitUntil: 'networkidle2', timeout: 25_000 },
        }),
      },
      timeoutMs,
      opts.deadlineAt
    );
    recordUsage('cloudflare', { calls: 1 }, opts);
    if (!resp.ok) {
      maybeTripProviderCircuitBreaker('cloudflare', resp.status);
      const snippet = await readSafeErrorSnippet(resp, [apiToken]);
      return emptyProviderFailure('cloudflare', snippet ? `HTTP ${resp.status}: ${snippet}` : `HTTP ${resp.status}`);
    }
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    let html = '';
    const rawBody = await resp.text();
    if (contentType.includes('application/json') || rawBody.trim().startsWith('{')) {
      try {
        const json = JSON.parse(rawBody) as { success?: boolean; result?: unknown; errors?: Array<{ message?: string }> };
        if (json.success === false && !json.result) {
          const msg = json.errors?.[0]?.message || 'Cloudflare Browser Run returned success=false';
          return emptyProviderFailure('cloudflare', msg);
        }
        html = typeof json?.result === 'string' ? json.result : '';
      } catch {
        html = rawBody;
      }
    } else {
      html = rawBody;
    }
    const parsed = parseHtmlToUniversalPayload(html, targetUrl);
    const blockCheck = isBlockedOrShellContent(html, parsed.title || undefined, targetUrl, {
      ogTitle: typeof parsed.rawMetadata?.og_title === 'string' ? parsed.rawMetadata.og_title : null,
      ogDescription: typeof parsed.rawMetadata?.og_description === 'string' ? parsed.rawMetadata.og_description : null,
      mediaCount: parsed.imageUrls.length + parsed.videoUrls.length + (parsed.audioUrls?.length || 0),
    });
    if (isRedditLoginWallPayload(parsed) || blockCheck.blocked) {
      return emptyProviderFailure('cloudflare', blockCheck.reason || 'Cloudflare Browser Run returned blocked/shell content');
    }
    return toProviderSuccess('cloudflare', parsed, 0);
  } catch (err) {
    recordUsage('cloudflare', { calls: 1 }, opts);
    return emptyProviderFailure('cloudflare', sanitizeErrorMessage(err, [apiToken]));
  }
}

export async function extractViaFirecrawl(
  targetUrl: string,
  opts: CloudFallbackCallOptions = {}
): Promise<CloudFallbackProviderResult> {
  const env = getEnv(opts);
  const apiKey = env.FIRECRAWL_API_KEY?.trim();
  if (!apiKey) return emptyProviderFailure('firecrawl', 'FIRECRAWL_API_KEY not set', true);

  const disabledReason = getProviderDisabledReason('firecrawl');
  if (disabledReason) {
    return emptyProviderFailure('firecrawl', `skipped (${disabledReason})`, true);
  }

  const safe = await ensureSafeTargetUrl(targetUrl, opts);
  if (!safe.ok) return emptyProviderFailure('firecrawl', safe.reason, true);

  const cap = parsePositiveIntEnv(env, 'FIRECRAWL_MONTHLY_CAP', DEFAULT_FIRECRAWL_CALL_CAP);
  const ledger = loadCloudFallbackUsage(opts);
  if (ledger.providers.firecrawl.calls >= cap) {
    return emptyProviderFailure(
      'firecrawl',
      `Firecrawl monthly hard cap reached (${ledger.providers.firecrawl.calls}/${cap})`,
      true
    );
  }

  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? PROVIDER_FIRECRAWL_TIMEOUT_MS;
  const indianGeo = isIndianDomain(targetUrl);

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      'https://api.firecrawl.dev/v2/scrape',
      {
        method: 'POST',
        signal: opts.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url: targetUrl,
          formats: ['markdown', 'html', 'images'],
          proxy: 'auto',
          onlyMainContent: false,
          timeout: 25_000,
          ...(indianGeo ? { location: { country: 'IN', languages: ['en-IN'] } } : {}),
        }),
      },
      timeoutMs,
      opts.deadlineAt
    );
    recordUsage('firecrawl', { calls: 1 }, opts);
    if (!resp.ok) {
      maybeTripProviderCircuitBreaker('firecrawl', resp.status);
      const snippet = await readSafeErrorSnippet(resp, [apiKey]);
      return emptyProviderFailure('firecrawl', snippet ? `HTTP ${resp.status}: ${snippet}` : `HTTP ${resp.status}`);
    }
    const body = (await resp.json()) as {
      success?: boolean;
      error?: string;
      data?: {
        html?: string;
        markdown?: string;
        images?: unknown[];
        metadata?: Record<string, unknown>;
      };
    };
    if (body?.success === false && !body?.data) {
      return emptyProviderFailure('firecrawl', body.error || 'Firecrawl returned success=false');
    }
    const data = body?.data || {};
    const parsed = data.html
      ? parseHtmlToUniversalPayload(data.html, targetUrl)
      : {
          title: null,
          description: null,
          author: null,
          siteName: extractDomain(targetUrl) || null,
          canonicalUrl: targetUrl,
          publishedAt: null,
          language: null,
          text: '',
          wordCount: 0,
          imageUrls: [],
          videoUrls: [],
          audioUrls: [],
          thumbnailUrl: null,
          product: null,
          rawMetadata: {},
        };

    const md = typeof data.markdown === 'string' ? data.markdown.trim() : '';
    if (md && countWords(md) > parsed.wordCount) {
      parsed.text = md.slice(0, 24_000);
      parsed.wordCount = countWords(parsed.text);
    }
    if (Array.isArray(data.images)) {
      const extraImgs: string[] = [];
      for (const item of data.images) {
        const u = normalizeHttpMediaUrl(item, targetUrl);
        if (u && !isLikelyUiNoiseImageUrl(u)) extraImgs.push(u);
      }
      if (extraImgs.length > 0) {
        parsed.imageUrls = dedupeUrls([...parsed.imageUrls, ...extraImgs]);
      }
    }
    const meta = data.metadata || {};
    const metaOgTitle =
      (typeof meta.ogTitle === 'string' && meta.ogTitle) ||
      (typeof meta.title === 'string' && meta.title) ||
      null;
    const metaOgDesc =
      (typeof meta.ogDescription === 'string' && meta.ogDescription) ||
      (typeof meta.description === 'string' && meta.description) ||
      null;
    if (!parsed.title && metaOgTitle) parsed.title = cleanText(metaOgTitle, 260);
    if (!parsed.description && metaOgDesc) parsed.description = cleanText(metaOgDesc, 600);
    if (typeof meta.sourceURL === 'string') {
      const srcU = normalizeHttpMediaUrl(meta.sourceURL, targetUrl);
      if (srcU) {
        if (!parsed.canonicalUrl || parsed.canonicalUrl === targetUrl) parsed.canonicalUrl = srcU;
        parsed.rawMetadata.firecrawl_source_url = srcU;
      }
    }
    if (typeof meta.ogImage === 'string') {
      const u = normalizeHttpMediaUrl(meta.ogImage, targetUrl);
      if (u && !isLikelyUiNoiseImageUrl(u) && !parsed.imageUrls.includes(u)) parsed.imageUrls.unshift(u);
    }
    if (!parsed.thumbnailUrl && parsed.imageUrls.length > 0) {
      parsed.thumbnailUrl = parsed.imageUrls[0];
    }

    const blockCheck = isBlockedOrShellContent(
      data.html || md || '',
      parsed.title || undefined,
      parsed.canonicalUrl || targetUrl,
      {
        ogTitle: metaOgTitle || (typeof parsed.rawMetadata?.og_title === 'string' ? parsed.rawMetadata.og_title : null),
        ogDescription: metaOgDesc || (typeof parsed.rawMetadata?.og_description === 'string' ? parsed.rawMetadata.og_description : null),
        mediaCount: parsed.imageUrls.length + parsed.videoUrls.length + (parsed.audioUrls?.length || 0),
      }
    );
    if (isRedditLoginWallPayload(parsed) || blockCheck.blocked) {
      return emptyProviderFailure('firecrawl', blockCheck.reason || 'Firecrawl returned blocked/shell content');
    }
    if (typeof meta.statusCode === 'number' && meta.statusCode >= 400 && parsed.wordCount < 25) {
      return emptyProviderFailure('firecrawl', `Firecrawl target returned HTTP ${meta.statusCode}`);
    }
    return toProviderSuccess('firecrawl', parsed, 1, indianGeo ? { geo_country: 'IN' } : undefined);
  } catch (err) {
    recordUsage('firecrawl', { calls: 1 }, opts);
    return emptyProviderFailure('firecrawl', sanitizeErrorMessage(err, [apiKey]));
  }
}

export interface RaceProviderTask {
  provider: string;
  run: (signal: AbortSignal) => Promise<{
    ok: boolean;
    provider: CloudFallbackProviderResultName;
    payload?: ParsedUniversalHtmlPayload;
    creditsEstimated?: number;
    skipped?: boolean;
    error?: string;
    extraMeta?: Record<string, unknown>;
  }>;
}

export async function raceProviders(
  tasks: RaceProviderTask[],
  maxWaitMs: number,
  options?: {
    deadlineAt?: number;
    outerSignal?: AbortSignal;
    targetUrl?: string;
  }
): Promise<{
  winner: {
    provider: CloudFallbackProviderResultName;
    payload: ParsedUniversalHtmlPayload;
    extraMeta?: Record<string, unknown>;
  } | null;
  attempts: CloudFallbackAttempt[];
  creditsEstimated: number;
}> {
  if (tasks.length === 0) {
    return { winner: null, attempts: [], creditsEstimated: 0 };
  }

  const effectiveWaitMs = options?.deadlineAt
    ? Math.max(100, Math.min(maxWaitMs, options.deadlineAt - Date.now()))
    : Math.max(100, maxWaitMs);

  const waveController = new AbortController();
  const combinedSignal =
    options?.outerSignal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([options.outerSignal, waveController.signal])
      : waveController.signal;

  let timedOut = false;
  let winnerFound = false;
  const waveTimer = setTimeout(() => {
    timedOut = true;
    waveController.abort(new Error(`Wave timeout after ${effectiveWaitMs}ms`));
  }, effectiveWaitMs);

  const attempts: CloudFallbackAttempt[] = [];
  let creditsEstimated = 0;

  const promises = tasks.map(async (task) => {
    let recorded = false;
    try {
      const res = await task.run(combinedSignal);
      const credits = res.creditsEstimated || 0;
      creditsEstimated += credits;

      if (res.skipped) {
        recorded = true;
        attempts.push({ provider: task.provider, ok: false, reason: res.error || 'skipped' });
        throw new Error(res.error || 'skipped');
      }
      if (!res.ok || !res.payload) {
        recorded = true;
        attempts.push({
          provider: task.provider,
          ok: false,
          reason: res.error || 'failed',
          ...(credits ? { creditsEstimated: credits } : {}),
        });
        throw new Error(res.error || 'failed');
      }

      const p = res.payload;
      const blockCheck = isBlockedOrShellContent(
        `${p.title || ''}\n${p.text || ''}`,
        p.title || undefined,
        p.canonicalUrl || options?.targetUrl,
        {
          ogTitle: typeof p.rawMetadata?.og_title === 'string' ? p.rawMetadata.og_title : p.title,
          ogDescription: typeof p.rawMetadata?.og_description === 'string' ? p.rawMetadata.og_description : p.description,
          mediaCount: p.imageUrls.length + p.videoUrls.length + (p.audioUrls?.length || 0),
        }
      );
      if (isRedditLoginWallPayload(p) || blockCheck.blocked) {
        const reason = blockCheck.reason || 'Blocked or empty shell content detected';
        recorded = true;
        attempts.push({
          provider: task.provider,
          ok: false,
          reason,
          ...(credits ? { creditsEstimated: credits } : {}),
        });
        throw new Error(reason);
      }

      recorded = true;
      attempts.push({
        provider: task.provider,
        ok: true,
        ...(credits ? { creditsEstimated: credits } : {}),
      });
      return {
        provider: res.provider,
        payload: p,
        extraMeta: res.extraMeta,
      };
    } catch (err) {
      if (!recorded) {
        const reason = winnerFound
          ? 'Cancelled (faster wave provider won)'
          : timedOut
            ? `Wave timeout (${effectiveWaitMs}ms)`
            : sanitizeErrorMessage(err, []);
        attempts.push({ provider: task.provider, ok: false, reason });
      }
      throw err;
    }
  });

  try {
    const winner = await Promise.any(promises);
    winnerFound = true;
    clearTimeout(waveTimer);
    waveController.abort(new Error('Winner found in wave'));
    await Promise.race([Promise.allSettled(promises), new Promise((r) => setTimeout(r, 15))]);
    return { winner, attempts, creditsEstimated };
  } catch {
    clearTimeout(waveTimer);
    await Promise.allSettled(promises);
    return { winner: null, attempts, creditsEstimated };
  }
}

function buildSlugKeywordsForSearch(targetUrl: string): { host: string; query: string } | null {
  try {
    const parsed = new URL(targetUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host) return null;
    const rawTokens = decodeURIComponent(parsed.pathname)
      .split(/[\/\-_.,+%]+/)
      .map((t) => t.trim())
      .filter(
        (t) =>
          t.length >= 2 &&
          !/^(?:html?|php|aspx?|jsp|prn|prid|dp|gp|ref|itm|p|s|r|comments|product|products|item|detail|index|www)$/i.test(t)
      );
    const idTokens: string[] = [];
    const wordTokens: string[] = [];
    const seen = new Set<string>();
    for (const tok of rawTokens) {
      const low = tok.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      if (/\d/.test(tok) && tok.length <= 24) {
        idTokens.push(tok);
      } else if (/^[a-z]{3,}$/i.test(tok)) {
        wordTokens.push(tok);
      }
    }
    const combined = [...idTokens.slice(0, 3), ...wordTokens.slice(0, 6)];
    const query = combined.length > 0 ? `site:${host} ${combined.join(' ')}` : `site:${host} ${parsed.pathname}`;
    return { host, query: query.trim() };
  } catch {
    return null;
  }
}

function parseDuckDuckGoHtmlResults(ddgHtml: string, targetUrl: string): ParsedUniversalHtmlPayload | null {
  const safeHtml = typeof ddgHtml === 'string' ? ddgHtml : '';
  if (!safeHtml.trim()) return null;
  if (/anomaly-modal|if this persists|please complete the following captcha/i.test(safeHtml)) {
    return null;
  }

  let targetHost = '';
  try {
    targetHost = new URL(targetUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    targetHost = '';
  }

  const { document } = parseHTML(safeHtml);
  const items: Array<{ title: string; snippet: string; href: string; hostMatches: boolean }> = [];
  for (const row of Array.from(document.querySelectorAll('.result'))) {
    const className = row.getAttribute('class') || '';
    if (className.includes('result--ad')) continue;
    const linkEl = row.querySelector('a.result__a');
    const snipEl = row.querySelector('.result__snippet');
    const urlEl = row.querySelector('.result__url');
    const title = cleanText(linkEl?.textContent || '', 260) ?? '';
    const snippet = cleanText(snipEl?.textContent || '', 600) ?? '';
    const rawHref = (linkEl?.getAttribute('href') || urlEl?.textContent || '').trim();
    const hostMatches = Boolean(targetHost && (rawHref.toLowerCase().includes(targetHost) || (urlEl?.textContent || '').toLowerCase().includes(targetHost)));
    if (title || snippet) {
      items.push({ title, snippet, href: rawHref, hostMatches });
    }
    if (items.length >= 5) break;
  }

  if (items.length === 0) return null;
  items.sort((a, b) => Number(b.hostMatches) - Number(a.hostMatches));

  const primary = items[0];
  const combinedTitle = primary.title || cleanText(primary.snippet, 120) || null;
  const combinedLines = items
    .slice(0, 3)
    .map((it) => [it.title, it.snippet].filter(Boolean).join(' — '))
    .filter(Boolean);
  const text = combinedLines.join('\n\n').trim().slice(0, 12_000);
  const words = countWords(text);

  if (!combinedTitle || words < 15) {
    return null;
  }

  const priceMatch = /(?:₹|rs\.?|inr|\$|€|£)\s*[\d,]+(?:\.\d{1,2})?/i.exec(text);
  const product: ParsedUniversalProduct | null = priceMatch
    ? {
        name: combinedTitle,
        price: priceMatch[0].replace(/[^\d.,]/g, '').replace(/^,|,$/g, '') || null,
        currency: /₹|rs\.?|inr/i.test(priceMatch[0]) ? 'INR' : /\$/.test(priceMatch[0]) ? 'USD' : null,
        description: primary.snippet || null,
        images: [],
      }
    : null;

  return {
    title: combinedTitle,
    description: primary.snippet || cleanText(text, 500),
    author: null,
    siteName: extractDomain(targetUrl) || null,
    canonicalUrl: targetUrl,
    publishedAt: null,
    language: null,
    text,
    wordCount: words,
    imageUrls: [],
    videoUrls: [],
    audioUrls: [],
    thumbnailUrl: null,
    product,
    rawMetadata: {
      web_index_source: 'duckduckgo_html',
      ddg_result_count: items.length,
    },
  };
}

export async function extractViaWebIndexFallback(
  targetUrl: string,
  opts: CloudFallbackCallOptions = {}
): Promise<{
  ok: boolean;
  payload?: ParsedUniversalHtmlPayload;
  source?: 'wayback' | 'duckduckgo';
  reason?: string;
}> {
  const fetchImpl = opts.fetchImpl || fetch;
  const budgetMs = Math.min(opts.timeoutMs ?? ZERO_KEY_FALLBACK_TIMEOUT_MS, ZERO_KEY_FALLBACK_TIMEOUT_MS);
  const deadline = Date.now() + budgetMs;

  const makeSignal = (capMs: number): AbortSignal => {
    const rem = Math.max(250, Math.min(capMs, deadline - Date.now()));
    const tSig = AbortSignal.timeout(rem);
    return opts.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([opts.signal, tSig]) : tSig;
  };

  // 1. Wayback Machine snapshot check
  try {
    const wbApiUrl = `https://archive.org/wayback/available?url=${encodeURIComponent(targetUrl)}`;
    const wbSafe = await ensureSafeTargetUrl(wbApiUrl, opts);
    if (wbSafe.ok && deadline - Date.now() > 500) {
      const wbResp = await fetchImpl(wbApiUrl, {
        method: 'GET',
        signal: makeSignal(3_500),
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Hikidashi/1.0 (local research archiver)',
        },
      });
      if (wbResp.ok) {
        const wbJson = (await wbResp.json().catch(() => null)) as {
          archived_snapshots?: { closest?: { available?: boolean; url?: string; timestamp?: string } };
        } | null;
        const closest = wbJson?.archived_snapshots?.closest;
        const snapUrl =
          closest?.available && typeof closest.url === 'string'
            ? closest.url.replace(/^http:\/\//i, 'https://')
            : null;
        if (snapUrl && /^https:\/\/(?:web\.)?archive\.org\//i.test(snapUrl) && deadline - Date.now() > 500) {
          const snapSafe = await ensureSafeTargetUrl(snapUrl, opts);
          if (snapSafe.ok) {
            const pageResp = await fetchImpl(snapUrl, {
              method: 'GET',
              signal: makeSignal(4_000),
              headers: {
                Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
              },
            });
            if (pageResp.ok) {
              const archivedHtml = await pageResp.text();
              const parsed = parseHtmlToUniversalPayload(archivedHtml, targetUrl);
              const blockCheck = isBlockedOrShellContent(archivedHtml, parsed.title || undefined, targetUrl, {
                ogTitle: typeof parsed.rawMetadata?.og_title === 'string' ? parsed.rawMetadata.og_title : parsed.title,
                ogDescription:
                  typeof parsed.rawMetadata?.og_description === 'string' ? parsed.rawMetadata.og_description : parsed.description,
                mediaCount: parsed.imageUrls.length + parsed.videoUrls.length,
              });
              if (!blockCheck.blocked && !isRedditLoginWallPayload(parsed) && parsed.title && parsed.wordCount >= 15) {
                const preservedCanonical =
                  parsed.canonicalUrl && !parsed.canonicalUrl.includes('archive.org') ? parsed.canonicalUrl : targetUrl;
                return {
                  ok: true,
                  source: 'wayback',
                  payload: {
                    ...parsed,
                    canonicalUrl: preservedCanonical,
                    rawMetadata: {
                      ...parsed.rawMetadata,
                      web_index_source: 'wayback',
                      wayback_snapshot_url: snapUrl,
                      ...(closest?.timestamp ? { wayback_timestamp: closest.timestamp } : {}),
                    },
                  },
                };
              }
            }
          }
        }
      } else {
        await wbResp.body?.cancel().catch(() => {});
      }
    }
  } catch {
    // Proceed to DuckDuckGo HTML fallback
  }

  // 2. DuckDuckGo HTML (exact URL, then hostname + slug keywords)
  const queries: string[] = [targetUrl];
  const slugInfo = buildSlugKeywordsForSearch(targetUrl);
  if (slugInfo && slugInfo.query && slugInfo.query !== targetUrl) {
    queries.push(slugInfo.query);
  }

  for (const q of queries) {
    if (deadline - Date.now() <= 400) break;
    try {
      const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
      const ddgSafe = await ensureSafeTargetUrl(ddgUrl, opts);
      if (!ddgSafe.ok) continue;

      const ddgResp = await fetchImpl(ddgUrl, {
        method: 'GET',
        signal: makeSignal(4_000),
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        },
      });
      if (!ddgResp.ok) {
        await ddgResp.body?.cancel().catch(() => {});
        continue;
      }
      const ddgHtml = await ddgResp.text();
      const parsed = parseDuckDuckGoHtmlResults(ddgHtml, targetUrl);
      if (parsed && parsed.title && parsed.wordCount >= 15) {
        return {
          ok: true,
          source: 'duckduckgo',
          payload: {
            ...parsed,
            canonicalUrl: targetUrl,
            rawMetadata: {
              ...parsed.rawMetadata,
              ddg_query: q,
            },
          },
        };
      }
    } catch {
      // try next query
    }
  }

  return { ok: false, reason: 'No usable Wayback snapshot or DuckDuckGo search snippet found' };
}

export async function extractRedditPost(
  targetUrl: string,
  context: CloudFallbackChainContext = {},
  attemptsOut?: CloudFallbackAttempt[]
): Promise<CloudFallbackChainResult> {
  const attempts: CloudFallbackAttempt[] = attemptsOut || [];
  let totalCredits = 0;
  const env = getEnv(context);
  const deadlineAt = context.deadlineAt ?? Date.now() + FALLBACK_CHAIN_MAX_MS;
  const scopedBase: CloudFallbackCallOptions = { ...context, deadlineAt };

  const finalizeResult = (
    res: CloudFallbackChainResult
  ): CloudFallbackChainResult => ({
    ...res,
    mediaManifest:
      res.mediaManifest ||
      buildMediaManifestFromUrls({
        baseUrl: res.canonicalUrl || targetUrl,
        videoUrls: res.videoUrls,
        audioUrls: res.audioUrls,
        imageUrls: [...(res.product?.images || []), ...res.imageUrls],
      }),
  });

  const makeSuccess = (
    provider: CloudFallbackProviderResultName,
    parsed: ParsedUniversalHtmlPayload,
    resolvedShareUrl: string | null,
    extraMeta?: Record<string, unknown>,
    status: 'extracted' | 'partial' = 'extracted'
  ): CloudFallbackChainResult =>
    finalizeResult({
      ok: true,
      status,
      provider,
      ...parsed,
      canonicalUrl: parsed.canonicalUrl || resolvedShareUrl || targetUrl,
      rawMetadata: {
        ...parsed.rawMetadata,
        ...(resolvedShareUrl && resolvedShareUrl !== targetUrl ? { resolved_share_url: resolvedShareUrl } : {}),
        tier1_status: context.tier1Status || null,
        tier1_error: context.tier1Error || null,
        ...(extraMeta || {}),
      },
      creditsEstimated: totalCredits,
      attempts,
    });

  // STEP 1 — Resolve /s/ share links to canonical /comments/<id>/ URL
  let canonicalUrl = targetUrl;
  let postId = extractRedditPostId(canonicalUrl);
  let firecrawlShareCandidate: ParsedUniversalHtmlPayload | null = null;

  if (isRedditShareUrl(canonicalUrl) || !postId) {
    // 1a. Direct manual redirect (0 credits)
    const shareRem = deadlineAt - Date.now();
    if (shareRem > 500) {
      const resolved = await resolveRedditShareUrl(canonicalUrl, {
        ...scopedBase,
        timeoutMs: Math.min(context.timeoutMs ?? 8_000, shareRem),
      });
      if (resolved.ok) {
        canonicalUrl = resolved.url;
        postId = extractRedditPostId(canonicalUrl);
        attempts.push({
          provider: 'reddit_share_resolve',
          ok: true,
          reason: `Resolved in ${resolved.hops} hop(s)`,
          creditsEstimated: 0,
        });
      } else {
        attempts.push({
          provider: 'reddit_share_resolve',
          ok: false,
          reason: resolved.reason || 'Direct share redirect blocked or returned login shell',
          creditsEstimated: 0,
        });
      }
    }

    // 1b. If direct redirect was blocked, fetch share URL via ScrapingAnt browser=false to read Location or canonical HTML
    if (!postId && deadlineAt - Date.now() > 2_000 && env.SCRAPINGANT_API_KEY?.trim()) {
      const antShare = await runScrapingAntSingle(canonicalUrl, false, {
        ...scopedBase,
        timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_SCRAPINGANT_REST_TIMEOUT_MS, deadlineAt - Date.now()),
      });
      totalCredits += antShare.credits;
      const resolvedFromAnt =
        (antShare.antLocation && /\/comments\/[a-z0-9]+/i.test(antShare.antLocation)
          ? cleanResolvedRedditUrl(antShare.antLocation)
          : null) ||
        (antShare.html ? extractCanonicalRedditUrlFromText(antShare.html, canonicalUrl) : null) ||
        (antShare.parsed?.canonicalUrl && /\/comments\/[a-z0-9]+/i.test(antShare.parsed.canonicalUrl)
          ? cleanResolvedRedditUrl(antShare.parsed.canonicalUrl)
          : null);
      if (resolvedFromAnt) {
        canonicalUrl = resolvedFromAnt;
        postId = extractRedditPostId(canonicalUrl);
        attempts.push({
          provider: 'scrapingant_share_resolve',
          ok: true,
          reason: `Resolved /s/ via ScrapingAnt (${postId})`,
          creditsEstimated: antShare.credits,
        });
      } else {
        attempts.push({
          provider: 'scrapingant_share_resolve',
          ok: false,
          reason: antShare.err || 'ScrapingAnt could not resolve /s/ canonical URL',
          creditsEstimated: antShare.credits,
        });
      }
    }

    // 1c. If still no postId, ask Firecrawl v2 (proxy: "auto") on the /s/ share URL
    if (!postId && deadlineAt - Date.now() > 2_000 && env.FIRECRAWL_API_KEY?.trim()) {
      const fcShare = await extractViaFirecrawl(canonicalUrl, {
        ...scopedBase,
        timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_FIRECRAWL_TIMEOUT_MS, deadlineAt - Date.now()),
      });
      totalCredits += fcShare.creditsEstimated || 0;
      const fcCandUrl =
        (typeof fcShare.rawMetadata?.firecrawl_source_url === 'string' &&
        /\/comments\/[a-z0-9]+/i.test(fcShare.rawMetadata.firecrawl_source_url)
          ? cleanResolvedRedditUrl(fcShare.rawMetadata.firecrawl_source_url)
          : null) ||
        (fcShare.canonicalUrl && /\/comments\/[a-z0-9]+/i.test(fcShare.canonicalUrl)
          ? cleanResolvedRedditUrl(fcShare.canonicalUrl)
          : null);
      if (fcCandUrl) {
        canonicalUrl = fcCandUrl;
        postId = extractRedditPostId(canonicalUrl);
        attempts.push({
          provider: 'firecrawl_share_resolve',
          ok: true,
          reason: `Resolved /s/ via Firecrawl (${postId})`,
          creditsEstimated: fcShare.creditsEstimated,
        });
      } else {
        attempts.push({
          provider: 'firecrawl_share_resolve',
          ok: false,
          reason: fcShare.error || 'Firecrawl could not resolve /s/ canonical URL',
          creditsEstimated: fcShare.creditsEstimated,
        });
      }
      if (fcShare.ok) {
        firecrawlShareCandidate = fcShare;
      }
    }
  }

  // Helper to fetch Reddit .json?raw_json=1 via ScrapingAnt (browser=false) or ZenRows (mode=auto)
  const tryProxyRedditJsonRaw = async (
    proxyProvider: 'scrapingant' | 'zenrows',
    jsonUrl: string,
    callOpts: CloudFallbackCallOptions
  ): Promise<{
    ok: boolean;
    provider: CloudFallbackProviderResultName;
    payload?: ParsedUniversalHtmlPayload;
    creditsEstimated?: number;
    skipped?: boolean;
    error?: string;
    extraMeta?: Record<string, unknown>;
  }> => {
    if (proxyProvider === 'scrapingant') {
      const antRes = await runScrapingAntSingle(jsonUrl, false, callOpts);
      if (antRes.skipped) {
        return { ok: false, provider: 'scrapingant', skipped: true, error: antRes.err || 'skipped' };
      }
      if (!antRes.ok || typeof antRes.html !== 'string') {
        return {
          ok: false,
          provider: 'scrapingant',
          creditsEstimated: antRes.credits,
          error: antRes.err || 'ScrapingAnt .json request failed',
        };
      }
      const parsed = parseRedditJsonListing(antRes.html, canonicalUrl);
      if (!parsed) {
        const blockCheck = isBlockedOrShellContent(antRes.html, antRes.parsed?.title || undefined, canonicalUrl);
        return {
          ok: false,
          provider: 'scrapingant',
          creditsEstimated: antRes.credits,
          error: blockCheck.blocked ? blockCheck.reason : 'ScrapingAnt .json returned non-JSON response',
        };
      }
      return {
        ok: true,
        provider: 'scrapingant',
        payload: parsed,
        creditsEstimated: antRes.credits,
        extraMeta: { reddit_json_url: jsonUrl },
      };
    }

    const zenRes = await runZenRowsSingle(jsonUrl, true, callOpts);
    if (zenRes.skipped) {
      return { ok: false, provider: 'zenrows', skipped: true, error: zenRes.err || 'skipped' };
    }
    if (!zenRes.ok || typeof zenRes.html !== 'string') {
      return {
        ok: false,
        provider: 'zenrows',
        creditsEstimated: zenRes.credits,
        error: zenRes.err || 'ZenRows .json request failed',
      };
    }
    const parsed = parseRedditJsonListing(zenRes.html, canonicalUrl);
    if (!parsed) {
      const blockCheck = isBlockedOrShellContent(zenRes.html, zenRes.parsed?.title || undefined, canonicalUrl);
      return {
        ok: false,
        provider: 'zenrows',
        creditsEstimated: zenRes.credits,
        error: blockCheck.blocked ? blockCheck.reason : 'ZenRows .json returned non-JSON response',
      };
    }
    return {
      ok: true,
      provider: 'zenrows',
      payload: parsed,
      creditsEstimated: zenRes.credits,
      extraMeta: { reddit_json_url: jsonUrl },
    };
  };

  // STEP 2 — Parallelized Reddit extraction waves
  const jsonUrl = toRedditJsonUrl(canonicalUrl);
  const resolvedShareUrl = canonicalUrl !== targetUrl ? canonicalUrl : null;

  if (postId) {
    // Reddit Wave 1 (parallel): ScrapingAnt .json + Arctic Shift by postId
    if (deadlineAt - Date.now() > 1_000) {
      const redditWave1: RaceProviderTask[] = [];
      if (jsonUrl && env.SCRAPINGANT_API_KEY?.trim()) {
        redditWave1.push({
          provider: 'scrapingant',
          run: (signal) =>
            tryProxyRedditJsonRaw('scrapingant', jsonUrl, {
              ...scopedBase,
              signal,
              timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_SCRAPINGANT_REST_TIMEOUT_MS, Math.max(1_000, deadlineAt - Date.now())),
            }),
        });
      }
      redditWave1.push({
        provider: 'reddit_arctic_shift',
        run: async (signal) => {
          const arcticRes = await extractRedditArcticShift(canonicalUrl, {
            ...scopedBase,
            signal,
            timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_REST_TIMEOUT_MS, Math.max(1_000, deadlineAt - Date.now())),
          });
          if (arcticRes.ok && arcticRes.payload) {
            return { ok: true, provider: 'reddit_arctic_shift', payload: arcticRes.payload, creditsEstimated: 0 };
          }
          return {
            ok: false,
            provider: 'reddit_arctic_shift',
            creditsEstimated: 0,
            error: arcticRes.reason || 'Arctic Shift unavailable',
          };
        },
      });

      const w1 = await raceProviders(redditWave1, 30_000, {
        deadlineAt,
        outerSignal: context.signal,
        targetUrl: canonicalUrl,
      });
      attempts.push(...w1.attempts);
      totalCredits += w1.creditsEstimated;
      if (w1.winner) {
        return makeSuccess(w1.winner.provider, w1.winner.payload, resolvedShareUrl, w1.winner.extraMeta);
      }
    }

    // Reddit Wave 2 (parallel): Apify (scrape-lads -> tri_angle) + Firecrawl v2 (old.reddit.com)
    if (deadlineAt - Date.now() > 2_000 && (env.APIFY_TOKEN?.trim() || env.FIRECRAWL_API_KEY?.trim())) {
      const redditWave2: RaceProviderTask[] = [];
      if (env.APIFY_TOKEN?.trim()) {
        redditWave2.push({
          provider: 'apify',
          run: async (signal) => {
            const apifyRes = await extractViaApify(canonicalUrl, 'reddit', {
              ...scopedBase,
              signal,
              timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_APIFY_TIMEOUT_MS, Math.max(1_000, deadlineAt - Date.now())),
            });
            return {
              ok: apifyRes.ok,
              provider: 'apify',
              payload: apifyRes.ok ? apifyRes : undefined,
              creditsEstimated: apifyRes.creditsEstimated,
              skipped: apifyRes.skipped,
              error: apifyRes.error,
            };
          },
        });
      }
      if (env.FIRECRAWL_API_KEY?.trim()) {
        const oldCommentUrl = `https://old.reddit.com/comments/${encodeURIComponent(postId)}/`;
        redditWave2.push({
          provider: 'firecrawl',
          run: async (signal) => {
            const fcOld = await extractViaFirecrawl(oldCommentUrl, {
              ...scopedBase,
              signal,
              timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_FIRECRAWL_TIMEOUT_MS, Math.max(1_000, deadlineAt - Date.now())),
            });
            return {
              ok: fcOld.ok,
              provider: 'firecrawl',
              payload: fcOld.ok ? fcOld : undefined,
              creditsEstimated: fcOld.creditsEstimated,
              skipped: fcOld.skipped,
              error: fcOld.error,
              extraMeta: { old_reddit_fallback: oldCommentUrl },
            };
          },
        });
      }

      const w2 = await raceProviders(redditWave2, 50_000, {
        deadlineAt,
        outerSignal: context.signal,
        targetUrl: canonicalUrl,
      });
      attempts.push(...w2.attempts);
      totalCredits += w2.creditsEstimated;
      if (w2.winner) {
        return makeSuccess(w2.winner.provider, w2.winner.payload, resolvedShareUrl, w2.winner.extraMeta);
      }
    }

    // Reddit Wave 3: ZenRows (mode=auto) on .json?raw_json=1, then HTML canonicalUrl
    if (deadlineAt - Date.now() > 2_000 && env.ZENROWS_API_KEY?.trim()) {
      if (jsonUrl) {
        const zenJson = await tryProxyRedditJsonRaw('zenrows', jsonUrl, {
          ...scopedBase,
          timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_ZENROWS_TIMEOUT_MS, deadlineAt - Date.now()),
        });
        totalCredits += zenJson.creditsEstimated || 0;
        attempts.push({
          provider: 'zenrows',
          ok: zenJson.ok,
          reason: zenJson.ok ? undefined : zenJson.error,
          creditsEstimated: zenJson.creditsEstimated,
        });
        if (zenJson.ok && zenJson.payload) {
          return makeSuccess('zenrows', zenJson.payload, resolvedShareUrl, zenJson.extraMeta);
        }
      }
      if (deadlineAt - Date.now() > 1_500) {
        const zenHtml = await extractViaZenRows(canonicalUrl, {
          ...scopedBase,
          timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_ZENROWS_TIMEOUT_MS, deadlineAt - Date.now()),
        });
        totalCredits += zenHtml.creditsEstimated || 0;
        attempts.push({
          provider: 'zenrows',
          ok: zenHtml.ok,
          reason: zenHtml.ok ? undefined : zenHtml.error,
          creditsEstimated: zenHtml.creditsEstimated,
        });
        if (zenHtml.ok) {
          return makeSuccess('zenrows', zenHtml, resolvedShareUrl);
        }
      }
    }
  } else {
    // postId unknown (e.g. direct /s/ blocked): Apify + Firecrawl candidate -> ScrapingAnt .json -> ZenRows
    if (deadlineAt - Date.now() > 2_000 && env.APIFY_TOKEN?.trim()) {
      const apifyRes = await extractViaApify(targetUrl, 'reddit', {
        ...scopedBase,
        timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_APIFY_TIMEOUT_MS, deadlineAt - Date.now()),
      });
      if (!apifyRes.skipped) {
        attempts.push({ provider: 'apify', ok: apifyRes.ok, reason: apifyRes.ok ? undefined : apifyRes.error });
        if (apifyRes.ok) return makeSuccess('apify', apifyRes, null);
      }
    }

    if (firecrawlShareCandidate) {
      attempts.push({ provider: 'firecrawl', ok: true });
      return makeSuccess('firecrawl', firecrawlShareCandidate, resolvedShareUrl);
    }

    if (jsonUrl && deadlineAt - Date.now() > 2_000 && env.SCRAPINGANT_API_KEY?.trim()) {
      const antJson = await tryProxyRedditJsonRaw('scrapingant', jsonUrl, {
        ...scopedBase,
        timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_SCRAPINGANT_REST_TIMEOUT_MS, deadlineAt - Date.now()),
      });
      totalCredits += antJson.creditsEstimated || 0;
      attempts.push({
        provider: 'scrapingant',
        ok: antJson.ok,
        reason: antJson.ok ? undefined : antJson.error,
        creditsEstimated: antJson.creditsEstimated,
      });
      if (antJson.ok && antJson.payload) {
        return makeSuccess('scrapingant', antJson.payload, null, antJson.extraMeta);
      }
    }

    if (deadlineAt - Date.now() > 2_000 && env.ZENROWS_API_KEY?.trim()) {
      if (jsonUrl) {
        const zenJson = await tryProxyRedditJsonRaw('zenrows', jsonUrl, {
          ...scopedBase,
          timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_ZENROWS_TIMEOUT_MS, deadlineAt - Date.now()),
        });
        totalCredits += zenJson.creditsEstimated || 0;
        attempts.push({
          provider: 'zenrows',
          ok: zenJson.ok,
          reason: zenJson.ok ? undefined : zenJson.error,
          creditsEstimated: zenJson.creditsEstimated,
        });
        if (zenJson.ok && zenJson.payload) {
          return makeSuccess('zenrows', zenJson.payload, null, zenJson.extraMeta);
        }
      }
      if (deadlineAt - Date.now() > 1_500) {
        const zenHtml = await extractViaZenRows(targetUrl, {
          ...scopedBase,
          timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_ZENROWS_TIMEOUT_MS, deadlineAt - Date.now()),
        });
        totalCredits += zenHtml.creditsEstimated || 0;
        attempts.push({
          provider: 'zenrows',
          ok: zenHtml.ok,
          reason: zenHtml.ok ? undefined : zenHtml.error,
          creditsEstimated: zenHtml.creditsEstimated,
        });
        if (zenHtml.ok) return makeSuccess('zenrows', zenHtml, null);
      }
    }
  }

  // Direct RSS check if all paid & archive paths failed on a known comments URL
  if (postId && deadlineAt - Date.now() > 1_000) {
    const rssRes = await tryRedditRssFeed(canonicalUrl, {
      ...scopedBase,
      timeoutMs: Math.min(context.timeoutMs ?? PROVIDER_REST_TIMEOUT_MS, deadlineAt - Date.now()),
    });
    if (rssRes.ok && rssRes.payload) {
      attempts.push({ provider: 'reddit_rss', ok: true, creditsEstimated: 0 });
      return makeSuccess('reddit_rss', rssRes.payload, resolvedShareUrl);
    }
  }

  if (firecrawlShareCandidate) {
    attempts.push({ provider: 'firecrawl', ok: true });
    return makeSuccess('firecrawl', firecrawlShareCandidate, resolvedShareUrl);
  }

  // Zero-key last-resort fallback (8s budget)
  const indexRes = await extractViaWebIndexFallback(canonicalUrl || targetUrl, {
    ...context,
    timeoutMs: ZERO_KEY_FALLBACK_TIMEOUT_MS,
  });
  if (indexRes.ok && indexRes.payload) {
    attempts.push({ provider: 'web_index_fallback', ok: true, reason: indexRes.source, creditsEstimated: 0 });
    return makeSuccess('web_index_fallback', indexRes.payload, resolvedShareUrl, undefined, 'partial');
  }
  attempts.push({
    provider: 'web_index_fallback',
    ok: false,
    reason: indexRes.reason || 'Unavailable',
    creditsEstimated: 0,
  });

  return {
    ok: false,
    status: 'failed',
    provider: null,
    title: null,
    description: null,
    author: null,
    siteName: null,
    canonicalUrl: null,
    publishedAt: null,
    language: null,
    text: '',
    wordCount: 0,
    imageUrls: [],
    videoUrls: [],
    audioUrls: [],
    product: null,
    rawMetadata: {},
    creditsEstimated: totalCredits,
    attempts,
    mediaManifest: createEmptyMediaManifest(),
  };
}

export async function runCloudFallbackChain(
  targetUrl: string,
  context: CloudFallbackChainContext = {}
): Promise<CloudFallbackChainResult> {
  const attempts: CloudFallbackAttempt[] = [];
  let totalCredits = 0;

  const nowMs = Date.now();
  pruneMapIfLarge(nowMs);
  const cacheKey = getFallbackCacheKey(targetUrl);

  if (!context.skipCache) {
    const cached = fallbackChainCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
      return {
        ...cached.result,
        creditsEstimated: 0,
        rawMetadata: { ...cached.result.rawMetadata, cache_hit: true },
        attempts: [{ provider: 'cache', ok: cached.result.ok, reason: '5m in-memory cache hit', creditsEstimated: 0 }],
      };
    }
    if (cached) fallbackChainCache.delete(cacheKey);
  }

  const safe = await ensureSafeTargetUrl(targetUrl, context);
  if (!safe.ok) {
    return {
      ok: false,
      status: 'failed',
      provider: null,
      title: null,
      description: null,
      author: null,
      siteName: null,
      canonicalUrl: null,
      publishedAt: null,
      language: null,
      text: '',
      wordCount: 0,
      imageUrls: [],
      videoUrls: [],
      audioUrls: [],
      product: null,
      rawMetadata: {},
      creditsEstimated: 0,
      attempts: [{ provider: 'validator', ok: false, reason: safe.reason }],
    };
  }

  fallbackAttemptedAt.set(cacheKey, nowMs);
  const deadlineAt = context.deadlineAt ?? nowMs + FALLBACK_CHAIN_MAX_MS;
  const scopedBase: CloudFallbackCallOptions = { ...context, deadlineAt };

  const storeSuccess = (result: CloudFallbackChainResult): CloudFallbackChainResult => {
    const withManifest: CloudFallbackChainResult = {
      ...result,
      status: result.status || 'extracted',
      mediaManifest:
        result.mediaManifest ||
        buildMediaManifestFromUrls({
          baseUrl: result.canonicalUrl || (result.rawMetadata?.resolved_share_url as string) || targetUrl,
          videoUrls: result.videoUrls,
          audioUrls: result.audioUrls,
          imageUrls: [...(result.product?.images || []), ...result.imageUrls],
        }),
    };
    if (!context.skipCache && withManifest.ok) {
      fallbackChainCache.set(cacheKey, {
        expiresAt: Date.now() + FALLBACK_CACHE_TTL_MS,
        result: withManifest,
      });
    }
    return withManifest;
  };

  // 1. Dedicated Reddit Pipeline
  if (isRedditUrl(targetUrl)) {
    const redditResult = await extractRedditPost(targetUrl, { ...context, deadlineAt }, attempts);
    if (redditResult.ok) {
      return storeSuccess(redditResult);
    }
    return redditResult;
  }

  const isIndiaOrAkamai = isIndianDomain(targetUrl) || isAkamaiHardenedDomain(targetUrl);
  const isSocial = isSocialPriorityDomain(targetUrl, context.platform);
  const isBlockedTier1 = Boolean(
    context.tier1Status && /403|412|429|999|bot_challenge|blocked|reddit_login_wall|empty_js_shell/i.test(context.tier1Status)
  );
  const useAntBrowser = Boolean(
    context.scrapingAntBrowser ?? (isIndiaOrAkamai || isBlockedTier1 || context.forceJsRender)
  );

  const buildTask = (
    provider: CloudFallbackProviderName,
    extraOpts?: Partial<CloudFallbackCallOptions> & { platformOverride?: string }
  ): RaceProviderTask => ({
    provider,
    run: async (signal) => {
      const rem = Math.max(500, deadlineAt - Date.now());
      const defaultTimeout =
        provider === 'firecrawl'
          ? PROVIDER_FIRECRAWL_TIMEOUT_MS
          : provider === 'scrapingant'
            ? (useAntBrowser ? PROVIDER_SCRAPINGANT_BROWSER_TIMEOUT_MS : PROVIDER_SCRAPINGANT_REST_TIMEOUT_MS)
            : provider === 'zenrows'
              ? PROVIDER_ZENROWS_TIMEOUT_MS
              : provider === 'apify'
                ? PROVIDER_APIFY_TIMEOUT_MS
                : provider === 'cloudflare'
                  ? PROVIDER_CF_TIMEOUT_MS
                  : PROVIDER_REST_TIMEOUT_MS;
      const callOpts: CloudFallbackCallOptions = {
        ...scopedBase,
        ...extraOpts,
        signal,
        timeoutMs: context.timeoutMs ?? Math.min(extraOpts?.timeoutMs ?? defaultTimeout, rem),
        ...(provider === 'scrapingant' ? { scrapingAntBrowser: useAntBrowser } : {}),
      };

      let res: CloudFallbackProviderResult;
      if (provider === 'firecrawl') {
        res = await extractViaFirecrawl(targetUrl, callOpts);
      } else if (provider === 'cloudflare') {
        res = await extractViaCloudflareBrowser(targetUrl, callOpts);
      } else if (provider === 'scrapingant') {
        res = await extractViaScrapingAnt(targetUrl, callOpts);
      } else if (provider === 'zenrows') {
        res = await extractViaZenRows(targetUrl, callOpts);
      } else if (provider === 'apify') {
        res = await extractViaApify(targetUrl, extraOpts?.platformOverride || context.platform || 'general', callOpts);
      } else {
        res = await extractViaBrightData(targetUrl, callOpts);
      }

      return {
        ok: res.ok,
        provider: res.provider,
        payload: res.ok ? res : undefined,
        creditsEstimated: res.creditsEstimated,
        skipped: res.skipped,
        error: res.error,
      };
    },
  });

  // 2. Define 2-Wave Parallel Routing by Domain Class
  let wave1Tasks: RaceProviderTask[];
  let wave1TimeoutMs: number;
  let wave2Tasks: RaceProviderTask[];
  let wave2TimeoutMs: number;

  if (isIndiaOrAkamai) {
    // Indian E-Commerce / Akamai
    wave1TimeoutMs = 75_000;
    wave1Tasks = [
      buildTask('zenrows', { timeoutMs: 75_000 }),
      buildTask('firecrawl', { timeoutMs: 28_000 }),
    ];
    wave2TimeoutMs = 45_000;
    wave2Tasks = [
      buildTask('scrapingant', { timeoutMs: 45_000 }),
      buildTask('apify', {
        timeoutMs: 45_000,
        platformOverride: 'general',
        apifyCrawlerType: 'playwright:adaptive',
      }),
    ];
  } else if (isSocial) {
    // Social (Instagram, TikTok, Facebook, LinkedIn)
    wave1TimeoutMs = 50_000;
    wave1Tasks = [
      buildTask('apify', { timeoutMs: 50_000 }),
      buildTask('firecrawl', { timeoutMs: 28_000 }),
    ];
    wave2TimeoutMs = 65_000;
    wave2Tasks = [buildTask('zenrows', { timeoutMs: 65_000 })];
  } else {
    // General / JS SPAs / Threads
    wave1TimeoutMs = 40_000;
    wave1Tasks = [
      buildTask('firecrawl', { timeoutMs: 28_000 }),
      buildTask('cloudflare', { timeoutMs: 30_000 }),
    ];
    wave2TimeoutMs = 70_000;
    wave2Tasks = [
      buildTask('zenrows', { timeoutMs: 70_000 }),
      buildTask('scrapingant', { timeoutMs: 45_000 }),
    ];
  }

  for (const wave of [
    { tasks: wave1Tasks, maxWaitMs: wave1TimeoutMs },
    { tasks: wave2Tasks, maxWaitMs: wave2TimeoutMs },
  ]) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 500) {
      attempts.push({
        provider: 'chain_deadline',
        ok: false,
        reason: `Cloud fallback chain reached ${Math.round(FALLBACK_CHAIN_MAX_MS / 1000)}s cap`,
      });
      break;
    }

    const raceRes = await raceProviders(wave.tasks, wave.maxWaitMs, {
      deadlineAt,
      outerSignal: context.signal,
      targetUrl,
    });
    attempts.push(...raceRes.attempts);
    totalCredits += raceRes.creditsEstimated;

    if (raceRes.winner) {
      const p = raceRes.winner.payload;
      return storeSuccess({
        ok: true,
        status: 'extracted',
        provider: raceRes.winner.provider,
        title: p.title,
        description: p.description,
        author: p.author,
        siteName: p.siteName,
        canonicalUrl: p.canonicalUrl,
        publishedAt: p.publishedAt,
        language: p.language,
        text: p.text,
        wordCount: p.wordCount,
        imageUrls: p.imageUrls,
        videoUrls: p.videoUrls,
        audioUrls: p.audioUrls,
        hlsUrl: p.hlsUrl,
        dashUrl: p.dashUrl,
        thumbnailUrl: p.thumbnailUrl,
        durationSeconds: p.durationSeconds,
        product: p.product,
        rawMetadata: {
          ...p.rawMetadata,
          ...(raceRes.winner.extraMeta || {}),
          tier1_status: context.tier1Status || null,
          tier1_error: context.tier1Error || null,
        },
        creditsEstimated: totalCredits,
        attempts,
      });
    }
  }

  // 3. Zero-key last-resort fallback (8s budget) so Akamai never yields a blank failed card
  const indexRes = await extractViaWebIndexFallback(targetUrl, {
    ...context,
    timeoutMs: ZERO_KEY_FALLBACK_TIMEOUT_MS,
  });
  if (indexRes.ok && indexRes.payload) {
    attempts.push({
      provider: 'web_index_fallback',
      ok: true,
      reason: indexRes.source,
      creditsEstimated: 0,
    });
    const p = indexRes.payload;
    return storeSuccess({
      ok: true,
      status: 'partial',
      provider: 'web_index_fallback',
      title: p.title,
      description: p.description,
      author: p.author,
      siteName: p.siteName,
      canonicalUrl: targetUrl,
      publishedAt: p.publishedAt,
      language: p.language,
      text: p.text,
      wordCount: p.wordCount,
      imageUrls: p.imageUrls,
      videoUrls: p.videoUrls,
      audioUrls: p.audioUrls,
      hlsUrl: p.hlsUrl,
      dashUrl: p.dashUrl,
      thumbnailUrl: p.thumbnailUrl,
      durationSeconds: p.durationSeconds,
      product: p.product,
      rawMetadata: {
        ...p.rawMetadata,
        tier1_status: context.tier1Status || null,
        tier1_error: context.tier1Error || null,
      },
      creditsEstimated: totalCredits,
      attempts,
    });
  }
  attempts.push({
    provider: 'web_index_fallback',
    ok: false,
    reason: indexRes.reason || 'Unavailable',
    creditsEstimated: 0,
  });

  return {
    ok: false,
    status: 'failed',
    provider: null,
    title: null,
    description: null,
    author: null,
    siteName: null,
    canonicalUrl: null,
    publishedAt: null,
    language: null,
    text: '',
    wordCount: 0,
    imageUrls: [],
    videoUrls: [],
    audioUrls: [],
    product: null,
    rawMetadata: {},
    creditsEstimated: totalCredits,
    attempts,
    mediaManifest: createEmptyMediaManifest(),
  };
}
