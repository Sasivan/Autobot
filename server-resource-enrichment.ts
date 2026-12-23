import dns from 'node:dns/promises';
import net from 'node:net';

export const ENRICHMENT_CACHE_TTL_S = 24 * 60 * 60; // 24 hours
const FETCH_TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 512 * 1024; // 512 KB cap for lightweight HTML/JSON metadata
const USER_AGENT = 'ReelVault-Metadata-Enricher/1.0 (+https://github.com/spanthetree/hikidashi)';

export type ResourceEnrichmentStatus = 'enriched' | 'partial' | 'failed' | 'unavailable';

export interface ResourceEnrichment {
  status: ResourceEnrichmentStatus;
  official_title: string | null;
  site_or_repo_name: string | null;
  description: string | null;
  canonical_url: string | null;
  domain: string | null;
  resource_type: string;
  preview_image: string | null;
  favicon_url: string | null;
  repo_owner: string | null;
  repo_name: string | null;
  repo_description: string | null;
  http_status: number | null;
  final_url: string | null;
  source: 'github_api' | 'html_meta' | null;
  last_checked_at: number;
  last_success_at: number | null;
  last_error: string | null;
  preserved_previous: boolean;
  cached?: boolean;
}

export interface EnrichResourceInput {
  id: number;
  name: string;
  category: string;
  entity_type: string;
  domain: string | null;
  canonical_url: string | null;
  previous: ResourceEnrichment | null;
  force?: boolean;
}

export interface EnrichResourceResult {
  enrichment: ResourceEnrichment;
  cached: boolean;
  source_page_update: {
    http_status: number | null;
    final_url: string | null;
    page_title: string | null;
    meta_description: string | null;
    canonical_url_meta: string | null;
    favicon_url: string | null;
    enrichment_error: string | null;
    last_checked_at: number;
  } | null;
}

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'utm_name',
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'igshid',
  'igsh',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'ref_url',
  'si',
  'spm',
  'mkt_tok',
]);

const RESERVED_GITHUB_OWNERS = new Set([
  'user-attachments',
  'features',
  'pricing',
  'topics',
  'explore',
  'about',
  'marketplace',
  'settings',
  'notifications',
  'orgs',
  'search',
  'login',
  'signup',
  'sponsors',
  'apps',
  'collections',
  'events',
  'readme',
  'security',
  'enterprise',
  'customer-stories',
  'site',
]);

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

export function sanitizeAndNormalizeUrl(raw: string | null | undefined, base?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = base ? new URL(trimmed, base) : new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  // Strip embedded credentials & hash fragment
  parsed.username = '';
  parsed.password = '';
  parsed.hash = '';

  const cleanParams = new URLSearchParams();
  for (const [k, v] of parsed.searchParams.entries()) {
    const kl = k.toLowerCase();
    if (TRACKING_PARAMS.has(kl) || kl.startsWith('utm_')) continue;
    cleanParams.append(k, v);
  }
  parsed.search = cleanParams.toString() ? `?${cleanParams.toString()}` : '';
  return parsed.toString();
}

export function extractDomain(urlStr: string | null | undefined): string | null {
  if (!urlStr) return null;
  try {
    const u = new URL(urlStr);
    return u.hostname.toLowerCase().replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

export function isBlockedIpAddress(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (!clean) return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isBlockedIpAddress(mapped);
  }

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (clean.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

export async function validatePublicTargetUrl(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Unsupported URL scheme (${parsed.protocol}).` };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) {
    return { ok: false, reason: 'URL is missing a hostname.' };
  }
  if (
    host === 'localhost' ||
    BLOCKED_HOST_SUFFIXES.some((sfx) => host.endsWith(sfx))
  ) {
    return { ok: false, reason: 'Blocked local or private hostname.' };
  }

  // Literal IP check
  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      return { ok: false, reason: 'Blocked private, loopback, or link-local IP address.' };
    }
    return { ok: true, url: parsed };
  }

  // Hostname must contain at least one dot for public DNS
  if (!host.includes('.')) {
    return { ok: false, reason: 'Blocked non-public hostname.' };
  }

  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!records.length) {
      return { ok: false, reason: `Could not resolve hostname: ${host}.` };
    }
    for (const rec of records) {
      if (isBlockedIpAddress(rec.address)) {
        return { ok: false, reason: `Blocked private or loopback destination IP for ${host}.` };
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `DNS lookup failed for ${host}: ${msg.slice(0, 100)}` };
  }

  return { ok: true, url: parsed };
}

export function parseGithubRepoUrl(urlStr: string): { owner: string; repo: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return null;
  }
  const domain = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (domain !== 'github.com') return null;
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!owner || !repo) return null;
  if (RESERVED_GITHUB_OWNERS.has(owner.toLowerCase())) return null;
  // Reject non-root repo subpaths like /issues/12 or /blob/... only if clearly non-repo;
  // otherwise keep the owner/repo canonical repository identifier.
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return { owner, repo };
}

export function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
  };
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (m, name) => named[name.toLowerCase()] ?? m);
}

export function cleanText(raw: string | null | undefined, maxLen = 400): string | null {
  if (!raw) return null;
  const stripped = raw.replace(/<[^>]*>/g, ' ');
  const decoded = decodeHtmlEntities(stripped).replace(/\s+/g, ' ').trim();
  if (!decoded) return null;
  return decoded.slice(0, maxLen);
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tag)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = decodeHtmlEntities(val).trim();
  }
  return attrs;
}

export function extractHtmlMetadata(html: string, baseUrl: string): {
  official_title: string | null;
  site_name: string | null;
  description: string | null;
  canonical_url: string | null;
  preview_image: string | null;
  favicon_url: string | null;
} {
  // Inspect only the document head when present for speed and accuracy
  const headMatch = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(html);
  const scanArea = headMatch ? headMatch[1] : html.slice(0, 64 * 1024);

  const metaByKey = new Map<string, string>();
  const metaRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(scanArea)) !== null) {
    const attrs = parseAttributes(m[0]);
    const key = (attrs.property || attrs.name || attrs['http-equiv'] || '').toLowerCase();
    const content = attrs.content;
    if (key && content && !metaByKey.has(key)) {
      metaByKey.set(key, content);
    }
  }

  let titleTag: string | null = null;
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(scanArea);
  if (titleMatch) {
    titleTag = cleanText(titleMatch[1], 240);
  }

  let canonicalHref: string | null = null;
  let faviconHref: string | null = null;
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(scanArea)) !== null) {
    const attrs = parseAttributes(m[0]);
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
    const href = attrs.href;
    if (!href) continue;
    if (!canonicalHref && rel.includes('canonical')) {
      canonicalHref = sanitizeAndNormalizeUrl(href, baseUrl);
    }
    if (!faviconHref && (rel.includes('icon') || rel.includes('apple-touch-icon'))) {
      faviconHref = sanitizeAndNormalizeUrl(href, baseUrl);
    }
  }

  const officialTitle =
    cleanText(metaByKey.get('og:title'), 240) ||
    cleanText(metaByKey.get('twitter:title'), 240) ||
    cleanText(metaByKey.get('title'), 240) ||
    titleTag;

  const siteName = cleanText(metaByKey.get('og:site_name'), 120);

  const description =
    cleanText(metaByKey.get('og:description'), 500) ||
    cleanText(metaByKey.get('description'), 500) ||
    cleanText(metaByKey.get('twitter:description'), 500);

  const ogUrl = sanitizeAndNormalizeUrl(metaByKey.get('og:url'), baseUrl);
  const canonicalUrl = canonicalHref || ogUrl || null;

  const rawImage = metaByKey.get('og:image') || metaByKey.get('twitter:image') || null;
  const previewImage = sanitizeAndNormalizeUrl(rawImage, baseUrl);

  return {
    official_title: officialTitle,
    site_name: siteName,
    description,
    canonical_url: canonicalUrl,
    preview_image: previewImage,
    favicon_url: faviconHref,
  };
}

async function readBodyCapped(resp: Response, maxBytes: number): Promise<string> {
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = maxBytes - total;
        if (value.byteLength > remaining) {
          chunks.push(value.slice(0, remaining));
          total += remaining;
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
}

export interface JsonLdStructuredMeta {
  type: string | null;
  title: string | null;
  description: string | null;
  author: string | null;
  brand: string | null;
  image: string | null;
  published_at: string | null;
  price: string | null;
  currency: string | null;
  source_key: string | null;
}

export function extractJsonLdStructuredData(html: string, baseUrl: string): JsonLdStructuredMeta {
  const empty: JsonLdStructuredMeta = {
    type: null,
    title: null,
    description: null,
    author: null,
    brand: null,
    image: null,
    published_at: null,
    price: null,
    currency: null,
    source_key: null,
  };
  const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;

  const readImage = (val: unknown): string | null => {
    if (typeof val === 'string') return sanitizeAndNormalizeUrl(val, baseUrl);
    if (Array.isArray(val) && val.length > 0) return readImage(val[0]);
    if (val && typeof val === 'object' && typeof (val as any).url === 'string') {
      return sanitizeAndNormalizeUrl((val as any).url, baseUrl);
    }
    return null;
  };

  const inspect = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) inspect(child);
      return;
    }
    const rawType = Array.isArray(node['@type']) ? node['@type'][0] : node['@type'];
    const nodeType = typeof rawType === 'string' ? rawType : null;
    if (!empty.type && nodeType && /^(Product|Article|NewsArticle|BlogPosting|SocialMediaPosting|WebPage|VideoObject|CreativeWork|TechArticle)$/i.test(nodeType)) {
      empty.type = nodeType;
    }
    if (!empty.title) {
      const t = typeof node.headline === 'string' ? node.headline : typeof node.name === 'string' ? node.name : null;
      if (t) {
        empty.title = cleanText(t, 240);
        empty.source_key = node.headline ? `json_ld:${nodeType || 'obj'}.headline` : `json_ld:${nodeType || 'obj'}.name`;
      }
    }
    if (!empty.description && typeof node.description === 'string') {
      empty.description = cleanText(node.description, 500);
    }
    if (!empty.published_at && typeof node.datePublished === 'string') {
      empty.published_at = node.datePublished.trim().slice(0, 64);
    }
    if (!empty.author && node.author) {
      if (typeof node.author === 'string') empty.author = cleanText(node.author, 120);
      else if (typeof node.author.name === 'string') empty.author = cleanText(node.author.name, 120);
      else if (Array.isArray(node.author) && node.author[0]?.name) empty.author = cleanText(String(node.author[0].name), 120);
    }
    if (!empty.brand && node.brand) {
      if (typeof node.brand === 'string') empty.brand = cleanText(node.brand, 120);
      else if (typeof node.brand.name === 'string') empty.brand = cleanText(node.brand.name, 120);
    }
    if (!empty.image && node.image) {
      empty.image = readImage(node.image);
    }
    if (!empty.price && node.offers) {
      const offer = Array.isArray(node.offers) ? node.offers[0] : node.offers;
      if (offer && typeof offer === 'object') {
        if (offer.price != null && String(offer.price).trim()) empty.price = String(offer.price).trim().slice(0, 32);
        else if (offer.lowPrice != null && String(offer.lowPrice).trim()) empty.price = String(offer.lowPrice).trim().slice(0, 32);
        if (typeof offer.priceCurrency === 'string') empty.currency = offer.priceCurrency.trim().slice(0, 12);
      }
    }
    if (node['@graph']) inspect(node['@graph']);
  };

  while ((m = re.exec(html)) !== null) {
    try {
      inspect(JSON.parse(m[1]));
    } catch {
      // ignore malformed JSON-LD blocks
    }
  }
  return empty;
}

export function detectBotChallengeOrLoginWall(
  html: string,
  urlStr: string
): { blocked: boolean; reason: string | null } {
  const sample = html.slice(0, 16000);
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(sample);
  const title = (titleMatch ? titleMatch[1] : '').replace(/\s+/g, ' ').trim().toLowerCase();
  const low = sample.toLowerCase();
  const dom = extractDomain(urlStr) || '';

  // Amazon Robot Check / CAPTCHA
  if (
    (dom.includes('amazon.') && (
      low.includes('enter the characters you see below') ||
      low.includes("sorry, we just need to make sure you're not a robot") ||
      low.includes('/errors/validatecaptcha') ||
      title === 'robot check'
    ))
  ) {
    return { blocked: true, reason: 'Amazon returned a robot-check / CAPTCHA page (automated access is restricted; use manual import).' };
  }

  // Cloudflare / DDoS-Guard JS challenge pages
  if (
    (title === 'just a moment...' || title.includes('attention required! | cloudflare')) &&
    (low.includes('cf-browser-verification') || low.includes('challenge-platform') || low.includes('cf-chl-'))
  ) {
    return { blocked: true, reason: 'Site returned a bot-protection challenge page (automated access is restricted; use manual import).' };
  }

  // Generic CAPTCHA interstitial without meaningful article content
  if (
    html.length < 30000 &&
    (title.includes('access denied') || title.includes('security check') || title.includes('verify you are human')) &&
    (low.includes('captcha') || low.includes('recaptcha') || low.includes('hcaptcha') || low.includes('turnstile'))
  ) {
    return { blocked: true, reason: 'Site returned an access/security verification page (automated access is restricted; use manual import).' };
  }

  return { blocked: false, reason: null };
}

function buildCombinedSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSig;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSig, externalSignal]);
  }
  const ac = new AbortController();
  const onAbort = () => ac.abort(externalSignal.reason || new Error('Operation cancelled.'));
  const onTimeout = () => ac.abort(timeoutSig.reason || Object.assign(new Error('Request timed out.'), { name: 'TimeoutError' }));
  if (externalSignal.aborted) onAbort();
  else externalSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSig.addEventListener('abort', onTimeout, { once: true });
  return ac.signal;
}

export async function safeHttpGet(
  startUrl: string,
  accept: string,
  externalSignal?: AbortSignal,
  maxBytes?: number
): Promise<{
  ok: boolean;
  status: number | null;
  finalUrl: string;
  contentType: string;
  body: string;
  error: string | null;
}> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (externalSignal?.aborted) {
      return {
        ok: false,
        status: null,
        finalUrl: currentUrl,
        contentType: '',
        body: '',
        error: 'Request cancelled.',
      };
    }
    const check = await validatePublicTargetUrl(currentUrl);
    if (!check.ok) {
      return {
        ok: false,
        status: null,
        finalUrl: currentUrl,
        contentType: '',
        body: '',
        error: check.reason,
      };
    }

    let resp: Response;
    try {
      resp = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: buildCombinedSignal(FETCH_TIMEOUT_MS, externalSignal),
        headers: {
          'User-Agent': USER_AGENT,
          Accept: accept,
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const msg = err instanceof Error ? err.message : String(err);
      const friendly =
        externalSignal?.aborted
          ? 'Request cancelled.'
          : name === 'TimeoutError' || name === 'AbortError'
            ? `Request timed out after ${FETCH_TIMEOUT_MS / 1000}s.`
            : `Request failed: ${msg.slice(0, 140)}`;
      return {
        ok: false,
        status: null,
        finalUrl: currentUrl,
        contentType: '',
        body: '',
        error: friendly,
      };
    }

    // Handle redirects manually so every hop is SSRF-validated
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) {
        return {
          ok: false,
          status: resp.status,
          finalUrl: currentUrl,
          contentType: '',
          body: '',
          error: `Redirect (${resp.status}) missing Location header.`,
        };
      }
      const nextUrl = sanitizeAndNormalizeUrl(loc, currentUrl);
      if (!nextUrl) {
        return {
          ok: false,
          status: resp.status,
          finalUrl: currentUrl,
          contentType: '',
          body: '',
          error: 'Redirect pointed to an unsupported or invalid URL.',
        };
      }
      currentUrl = nextUrl;
      continue;
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const finalUrl = sanitizeAndNormalizeUrl(currentUrl) || currentUrl;

    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        finalUrl,
        contentType,
        body: '',
        error: `HTTP ${resp.status} ${resp.statusText || 'Error'}`.trim(),
      };
    }

    const effectiveCap = maxBytes && Number.isFinite(maxBytes) && maxBytes > 0 ? Math.min(Math.floor(maxBytes), 2_500_000) : MAX_BODY_BYTES;
    const body = await readBodyCapped(resp, effectiveCap);
    return {
      ok: true,
      status: resp.status,
      finalUrl,
      contentType,
      body,
      error: null,
    };
  }

  return {
    ok: false,
    status: null,
    finalUrl: currentUrl,
    contentType: '',
    body: '',
    error: `Too many redirects (exceeded ${MAX_REDIRECTS}).`,
  };
}

export async function safeHttpHead(
  startUrl: string,
  externalSignal?: AbortSignal
): Promise<{
  ok: boolean;
  status: number | null;
  finalUrl: string;
  contentType: string;
  contentLength: number | null;
  lastModified: string | null;
  error: string | null;
}> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (externalSignal?.aborted) {
      return { ok: false, status: null, finalUrl: currentUrl, contentType: '', contentLength: null, lastModified: null, error: 'Request cancelled.' };
    }
    const check = await validatePublicTargetUrl(currentUrl);
    if (!check.ok) {
      return { ok: false, status: null, finalUrl: currentUrl, contentType: '', contentLength: null, lastModified: null, error: check.reason };
    }
    let resp: Response;
    try {
      resp = await fetch(check.url.toString(), {
        method: 'HEAD',
        redirect: 'manual',
        signal: buildCombinedSignal(FETCH_TIMEOUT_MS, externalSignal),
        headers: { 'User-Agent': USER_AGENT },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, status: null, finalUrl: currentUrl, contentType: '', contentLength: null, lastModified: null, error: externalSignal?.aborted ? 'Request cancelled.' : `Request failed: ${msg.slice(0, 140)}` };
    }
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      const nextUrl = loc ? sanitizeAndNormalizeUrl(loc, currentUrl) : null;
      if (!nextUrl) {
        return { ok: false, status: resp.status, finalUrl: currentUrl, contentType: '', contentLength: null, lastModified: null, error: `Redirect (${resp.status}) invalid or missing Location.` };
      }
      currentUrl = nextUrl;
      continue;
    }
    const contentType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const lenRaw = resp.headers.get('content-length');
    const lenNum = lenRaw ? Number(lenRaw) : NaN;
    const contentLength = Number.isFinite(lenNum) && lenNum >= 0 ? lenNum : null;
    const lastModified = resp.headers.get('last-modified') || null;
    const finalUrl = sanitizeAndNormalizeUrl(currentUrl) || currentUrl;
    if (!resp.ok) {
      return { ok: false, status: resp.status, finalUrl, contentType, contentLength, lastModified, error: `HTTP ${resp.status} ${resp.statusText || 'Error'}`.trim() };
    }
    return { ok: true, status: resp.status, finalUrl, contentType, contentLength, lastModified, error: null };
  }
  return { ok: false, status: null, finalUrl: currentUrl, contentType: '', contentLength: null, lastModified: null, error: `Too many redirects (exceeded ${MAX_REDIRECTS}).` };
}

function hasAnyExtractedMetadata(prev: ResourceEnrichment | null): boolean {
  if (!prev) return false;
  return Boolean(
    prev.official_title ||
      prev.site_or_repo_name ||
      prev.description ||
      prev.preview_image ||
      prev.repo_owner ||
      prev.repo_description
  );
}

function buildFailedEnrichment(
  input: EnrichResourceInput,
  normalizedUrl: string | null,
  now: number,
  error: string,
  httpStatus: number | null = null,
  finalUrl: string | null = null,
  statusOverride: 'failed' | 'unavailable' = 'failed'
): ResourceEnrichment {
  const prev = input.previous;
  const keepPrev = hasAnyExtractedMetadata(prev);
  return {
    status: statusOverride,
    official_title: keepPrev ? prev!.official_title : null,
    site_or_repo_name: keepPrev ? prev!.site_or_repo_name : null,
    description: keepPrev ? prev!.description : null,
    canonical_url: keepPrev ? prev!.canonical_url : normalizedUrl || input.canonical_url || null,
    domain: keepPrev ? prev!.domain : extractDomain(normalizedUrl || input.canonical_url) || input.domain || null,
    resource_type: input.category,
    preview_image: keepPrev ? prev!.preview_image : null,
    favicon_url: keepPrev ? prev!.favicon_url : null,
    repo_owner: keepPrev ? prev!.repo_owner : null,
    repo_name: keepPrev ? prev!.repo_name : null,
    repo_description: keepPrev ? prev!.repo_description : null,
    http_status: httpStatus ?? (keepPrev ? prev!.http_status : null),
    final_url: finalUrl ?? (keepPrev ? prev!.final_url : null),
    source: keepPrev ? prev!.source : null,
    last_checked_at: now,
    last_success_at: prev?.last_success_at ?? null,
    last_error: error.slice(0, 260),
    preserved_previous: keepPrev,
  };
}

export async function enrichResourceMetadata(input: EnrichResourceInput): Promise<EnrichResourceResult> {
  const now = Math.floor(Date.now() / 1000);
  const prev = input.previous;

  // Return cached enrichment for recent successful/partial fetches unless manually retried
  if (
    !input.force &&
    prev &&
    (prev.status === 'enriched' || prev.status === 'partial') &&
    prev.last_success_at &&
    now - prev.last_success_at < ENRICHMENT_CACHE_TTL_S
  ) {
    return {
      enrichment: { ...prev, resource_type: input.category, cached: true },
      cached: true,
      source_page_update: null,
    };
  }

  const normalizedUrl = sanitizeAndNormalizeUrl(input.canonical_url);
  if (!normalizedUrl) {
    const enrichment = buildFailedEnrichment(
      input,
      null,
      now,
      'No public HTTP/HTTPS URL is associated with this resource.',
      null,
      null,
      'unavailable'
    );
    return { enrichment, cached: false, source_page_update: null };
  }

  // GitHub repository public metadata enrichment (unauthenticated)
  const ghRepo = parseGithubRepoUrl(normalizedUrl);
  if (ghRepo) {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(ghRepo.owner)}/${encodeURIComponent(ghRepo.repo)}`;
    const ghRes = await safeHttpGet(apiUrl, 'application/vnd.github+json');

    if (ghRes.ok) {
      try {
        const data = JSON.parse(ghRes.body) as Record<string, any>;
        const ownerObj = (data.owner && typeof data.owner === 'object' ? data.owner : {}) as Record<string, any>;
        const repoOwner = cleanText(typeof ownerObj.login === 'string' ? ownerObj.login : ghRepo.owner, 120);
        const repoName = cleanText(typeof data.name === 'string' ? data.name : ghRepo.repo, 120);
        const fullName = cleanText(typeof data.full_name === 'string' ? data.full_name : `${ghRepo.owner}/${ghRepo.repo}`, 200);
        const repoDescription = cleanText(typeof data.description === 'string' ? data.description : null, 500);
        const htmlUrl = sanitizeAndNormalizeUrl(typeof data.html_url === 'string' ? data.html_url : normalizedUrl) || normalizedUrl;
        const avatarUrl = sanitizeAndNormalizeUrl(typeof ownerObj.avatar_url === 'string' ? ownerObj.avatar_url : null);
        const status: ResourceEnrichmentStatus = fullName && repoDescription ? 'enriched' : 'partial';

        const enrichment: ResourceEnrichment = {
          status,
          official_title: repoName || fullName,
          site_or_repo_name: fullName,
          description: repoDescription,
          canonical_url: htmlUrl,
          domain: 'github.com',
          resource_type: input.category,
          preview_image: avatarUrl,
          favicon_url: 'https://github.com/favicon.ico',
          repo_owner: repoOwner,
          repo_name: repoName,
          repo_description: repoDescription,
          http_status: ghRes.status,
          final_url: htmlUrl,
          source: 'github_api',
          last_checked_at: now,
          last_success_at: now,
          last_error: null,
          preserved_previous: false,
        };
        return {
          enrichment,
          cached: false,
          source_page_update: {
            http_status: ghRes.status,
            final_url: htmlUrl,
            page_title: fullName,
            meta_description: repoDescription,
            canonical_url_meta: htmlUrl,
            favicon_url: 'https://github.com/favicon.ico',
            enrichment_error: null,
            last_checked_at: now,
          },
        };
      } catch {
        // Fall through to failure handler below if response JSON was malformed
      }
    }

    // If not rate-limited, report the GitHub API error cleanly (do not fabricate or blindly mask 404s)
    if (ghRes.status !== 403 && ghRes.status !== 429) {
      const errMsg = ghRes.error || 'Could not parse GitHub repository metadata.';
      const enrichment = buildFailedEnrichment(input, normalizedUrl, now, errMsg, ghRes.status, ghRes.finalUrl, 'failed');
      return {
        enrichment,
        cached: false,
        source_page_update: {
          http_status: ghRes.status,
          final_url: ghRes.finalUrl,
          page_title: null,
          meta_description: null,
          canonical_url_meta: null,
          favicon_url: null,
          enrichment_error: errMsg.slice(0, 260),
          last_checked_at: now,
        },
      };
    }
    // On 403/429 GitHub API rate limit, fall back to lightweight HTML meta fetch of the public repo page
  }

  // Standard lightweight HTML metadata fetch
  const res = await safeHttpGet(normalizedUrl, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5');
  if (!res.ok) {
    const errMsg = res.error || 'Could not fetch page metadata.';
    const enrichment = buildFailedEnrichment(input, normalizedUrl, now, errMsg, res.status, res.finalUrl, 'failed');
    return {
      enrichment,
      cached: false,
      source_page_update: {
        http_status: res.status,
        final_url: res.finalUrl,
        page_title: null,
        meta_description: null,
        canonical_url_meta: null,
        favicon_url: null,
        enrichment_error: errMsg.slice(0, 260),
        last_checked_at: now,
      },
    };
  }

  const isHtml = !res.contentType || res.contentType.includes('text/html') || res.contentType.includes('application/xhtml');
  if (!isHtml) {
    const errMsg = `Page returned non-HTML content (${res.contentType.split(';')[0]}).`;
    const enrichment = buildFailedEnrichment(input, normalizedUrl, now, errMsg, res.status, res.finalUrl, 'unavailable');
    return {
      enrichment,
      cached: false,
      source_page_update: {
        http_status: res.status,
        final_url: res.finalUrl,
        page_title: null,
        meta_description: null,
        canonical_url_meta: null,
        favicon_url: null,
        enrichment_error: errMsg.slice(0, 260),
        last_checked_at: now,
      },
    };
  }

  const meta = extractHtmlMetadata(res.body, res.finalUrl);
  const canonicalUrl = sanitizeAndNormalizeUrl(meta.canonical_url || res.finalUrl) || res.finalUrl;
  const domain = extractDomain(canonicalUrl) || extractDomain(res.finalUrl) || input.domain || null;

  const hasTitle = Boolean(meta.official_title);
  const hasDesc = Boolean(meta.description);
  const hasAny = hasTitle || hasDesc || Boolean(meta.preview_image) || Boolean(meta.site_name);
  const status: ResourceEnrichmentStatus =
    hasTitle && hasDesc ? 'enriched' : hasAny ? 'partial' : 'unavailable';

  // If HTML returned zero extractable metadata, avoid wiping out prior valid metadata
  if (!hasAny) {
    const errMsg = 'Page loaded successfully, but no public title or description metadata was found.';
    const enrichment = buildFailedEnrichment(input, canonicalUrl, now, errMsg, res.status, res.finalUrl, 'unavailable');
    return {
      enrichment,
      cached: false,
      source_page_update: {
        http_status: res.status,
        final_url: res.finalUrl,
        page_title: null,
        meta_description: null,
        canonical_url_meta: meta.canonical_url,
        favicon_url: meta.favicon_url,
        enrichment_error: errMsg,
        last_checked_at: now,
      },
    };
  }

  const enrichment: ResourceEnrichment = {
    status,
    official_title: meta.official_title,
    site_or_repo_name: meta.site_name || domain,
    description: meta.description,
    canonical_url: canonicalUrl,
    domain,
    resource_type: input.category,
    preview_image: meta.preview_image,
    favicon_url: meta.favicon_url,
    repo_owner: ghRepo ? ghRepo.owner : null,
    repo_name: ghRepo ? ghRepo.repo : null,
    repo_description: ghRepo ? meta.description : null,
    http_status: res.status,
    final_url: res.finalUrl,
    source: 'html_meta',
    last_checked_at: now,
    last_success_at: now,
    last_error: null,
    preserved_previous: false,
  };

  return {
    enrichment,
    cached: false,
    source_page_update: {
      http_status: res.status,
      final_url: res.finalUrl,
      page_title: meta.official_title,
      meta_description: meta.description,
      canonical_url_meta: meta.canonical_url,
      favicon_url: meta.favicon_url,
      enrichment_error: null,
      last_checked_at: now,
    },
  };
}
