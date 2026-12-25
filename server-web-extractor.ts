import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';
import {
  cleanText,
  decodeHtmlEntities,
  detectBotChallengeOrLoginWall,
  extractDomain,
  extractHtmlMetadata,
  extractJsonLdStructuredData,
  parseGithubRepoUrl,
  safeHttpGet,
  sanitizeAndNormalizeUrl,
} from './server-resource-enrichment.ts';
import {
  deriveRedditAudioUrls,
  formatCloudFallbackDiagnostics,
  isBlockedOrShellContent,
  isCloudFallbackConfigured,
  isRedditShareUrl,
  isRedditSoftLoginWall,
  runCloudFallbackChain,
  type CloudFallbackAttempt,
} from './server-cloud-fallback.ts';
import {
  buildMediaManifestFromUrls,
  extractMediaManifestFromHtml,
  mergeMediaManifests,
  type DiscoveredMediaManifest,
} from './server-media-manifest.ts';

export const WEB_EXTRACT_CACHE_TTL_S = 24 * 60 * 60; // 24 hours
const MAX_CLEAN_TEXT_CHARS = 24_000;
const MAX_LINKS = 60;
const MAX_MEDIA_REFS = 40;
const MAX_HEADINGS = 40;
const MAX_COMMENTS = 15;

export type WebExtractionStatus = 'extracted' | 'partial' | 'unavailable' | 'failed';

export interface WebHeading {
  level: 1 | 2 | 3;
  text: string;
}

export interface WebQualityCandidate {
  engine: string;
  word_count: number;
  score: number;
  tier: WebContentQuality['tier'];
  unique_word_ratio: number;
  boilerplate_ratio: number;
  duplicate_line_ratio: number;
}

export interface WebContentQuality {
  score: number;
  tier: 'high' | 'medium' | 'low' | 'boilerplate' | 'minimal';
  engine: string;
  word_count: number;
  unique_word_ratio: number;
  sentence_count: number;
  avg_words_per_sentence: number;
  boilerplate_hits: number;
  boilerplate_ratio: number;
  duplicate_line_ratio: number;
  boilerplate_removed_count: number;
  duplicate_lines_removed: number;
  link_density: number | null;
  reasons: string[];
  candidates?: WebQualityCandidate[];
}

export interface AmazonProductData {
  asin: string | null;
  isbn10: string | null;
  isbn13: string | null;
  title: string | null;
  brand_or_author: string | null;
  price: string | null;
  currency: string | null;
  availability: string | null;
  rating: number | null;
  review_count: number | null;
  category: string | null;
  image_url: string | null;
  bullet_points: string[];
  description: string | null;
  specifications: Record<string, string>;
}

export interface WebStructure {
  headings: WebHeading[];
  paragraph_count: number;
  list_item_count: number;
  code_block_count: number;
  table_count: number;
  quality?: WebContentQuality;
  product?: AmazonProductData;
  media_manifest?: DiscoveredMediaManifest;
}

export interface TrafilaturaExtractResult {
  ok: boolean;
  available?: boolean;
  version?: string | null;
  text?: string;
  title?: string | null;
  author?: string | null;
  sitename?: string | null;
  hostname?: string | null;
  date?: string | null;
  description?: string | null;
  language?: string | null;
  image?: string | null;
  pagetype?: string | null;
  categories?: string[];
  tags?: string[];
  license?: string | null;
  empty?: boolean;
  error?: string;
}

export type TrafilaturaExtractFn = (input: {
  html: string;
  url: string;
  favor_precision?: boolean;
  include_tables?: boolean;
  include_comments?: boolean;
}) => Promise<TrafilaturaExtractResult | null>;

type BridgeCallerLike = <T = Record<string, unknown>>(
  payload: Record<string, unknown>
) => Promise<{ ok: boolean; code: number; data: T }>;

export async function runTrafilaturaViaBridge(
  callBridge: BridgeCallerLike,
  input: {
    html: string;
    url: string;
    favor_precision?: boolean;
    include_tables?: boolean;
    include_comments?: boolean;
  }
): Promise<TrafilaturaExtractResult | null> {
  try {
    const res = await callBridge<TrafilaturaExtractResult>({
      op: 'trafilatura_extract',
      html: input.html.slice(0, 1_500_000),
      url: input.url,
      favor_precision: input.favor_precision ?? true,
      include_tables: input.include_tables ?? true,
      include_comments: input.include_comments ?? false,
    });
    if (!res.data || typeof res.data !== 'object') return null;
    return res.data;
  } catch {
    return null;
  }
}

export interface WebExtractedLink {
  url: string;
  text: string;
  kind: 'internal' | 'external' | 'social' | 'repo';
}

export interface WebMediaRef {
  url: string;
  type: 'image' | 'video' | 'audio';
  alt: string | null;
}

export interface SocialComment {
  author: string;
  body: string;
  score: number | null;
  created_at: string | null;
}

export interface SocialMeta {
  platform: string;
  handle: string | null;
  subreddit: string | null;
  score: number | null;
  num_comments: number | null;
  external_link: string | null;
  comments: SocialComment[];
}

export interface SourceForWebLab {
  id: number;
  capture_id: number;
  platform: string;
  source_type: string;
  original_input: string;
  normalized_url: string | null;
  linked_shortcode: string | null;
  capture_input_kind: 'url' | 'file';
  capture_title: string | null;
  ig_author: string | null;
  ig_author_name: string | null;
  ig_caption: string | null;
  ig_permalink: string | null;
  ig_published_at: number | null;
  ig_thumb_path: string | null;
}

export interface PreviousWebExtraction {
  status: WebExtractionStatus;
  provider: string | null;
  title: string | null;
  author: string | null;
  site_name: string | null;
  canonical_url: string | null;
  published_at: string | null;
  language: string | null;
  excerpt: string | null;
  clean_text: string;
  word_count: number;
  reading_time_min: number;
  structure: WebStructure;
  links: WebExtractedLink[];
  media_refs: WebMediaRef[];
  social_meta: SocialMeta | null;
  provenance: Record<string, string>;
  http_status: number | null;
  final_url: string | null;
  cached_until: number | null;
  extracted_at: number | null;
  last_error: string | null;
}

export interface WebExtractionPayload {
  status: WebExtractionStatus;
  provider: string | null;
  title: string | null;
  author: string | null;
  site_name: string | null;
  canonical_url: string | null;
  published_at: string | null;
  language: string | null;
  excerpt: string | null;
  clean_text: string;
  word_count: number;
  reading_time_min: number;
  structure_json: WebStructure;
  links_json: WebExtractedLink[];
  media_refs_json: WebMediaRef[];
  social_meta_json: SocialMeta | null;
  provenance_json: Record<string, string>;
  http_status: number | null;
  final_url: string | null;
  cache_ttl_seconds: number;
  cached_until: number | null;
  extracted_at: number | null;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  mediaManifest?: DiscoveredMediaManifest;
}

export const ELIGIBLE_WEB_TYPES = new Set(['website', 'article', 'social_post', 'social_profile']);

const SOCIAL_DOMAINS = new Set([
  'x.com', 'twitter.com', 'reddit.com', 'instagram.com', 'linkedin.com',
  'facebook.com', 'threads.net', 'threads.com', 'tiktok.com', 'bsky.app', 'mastodon.social',
  'youtube.com', 'youtu.be',
]);

function countWords(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  return clean.split(/\s+/).filter(Boolean).length;
}

function estimateReadingMin(words: number): number {
  if (words <= 0) return 0;
  return Math.max(1, Math.round(words / 220));
}

function makeExcerpt(text: string, maxLen = 280): string | null {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length <= maxLen ? flat : `${flat.slice(0, maxLen - 1).trimEnd()}…`;
}

function classifyLinkKind(urlStr: string, baseDomain: string | null): WebExtractedLink['kind'] {
  if (parseGithubRepoUrl(urlStr)) return 'repo';
  const dom = extractDomain(urlStr);
  if (!dom) return 'external';
  if (baseDomain && (dom === baseDomain || dom.endsWith(`.${baseDomain}`))) return 'internal';
  if (SOCIAL_DOMAINS.has(dom) || Array.from(SOCIAL_DOMAINS).some((s) => dom.endsWith(`.${s}`))) return 'social';
  return 'external';
}

function parseTagAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '').trim();
  }
  return attrs;
}

function stripNoiseBlocks(html: string, dropChrome: boolean): string {
  let out = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|canvas|iframe|object|embed|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  if (dropChrome) {
    out = out
      .replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, ' ');
  }
  return out;
}

function selectMainHtml(html: string): { region: string; source: string } {
  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  if (articleMatch && cleanText(articleMatch[1], 10000)?.length && cleanText(articleMatch[1], 10000)!.length > 180) {
    return { region: stripNoiseBlocks(articleMatch[1], true), source: 'article_element' };
  }
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  if (mainMatch && cleanText(mainMatch[1], 10000)?.length && cleanText(mainMatch[1], 10000)!.length > 120) {
    return { region: stripNoiseBlocks(mainMatch[1], true), source: 'main_element' };
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  if (bodyMatch) {
    return { region: stripNoiseBlocks(bodyMatch[1], true), source: 'body_cleaned' };
  }
  return { region: stripNoiseBlocks(html, false), source: 'html_document' };
}

function extractHtmlLang(html: string): string | null {
  const m = /<html\b[^>]*\blang\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(html);
  const val = (m?.[1] || m?.[2] || m?.[3] || '').trim();
  return val ? val.slice(0, 20) : null;
}

function extractJsonLdArticle(html: string): { author: string | null; published_at: string | null; headline: string | null } {
  const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  let author: string | null = null;
  let published_at: string | null = null;
  let headline: string | null = null;

  const inspect = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) inspect(child);
      return;
    }
    if (!headline && typeof node.headline === 'string') headline = cleanText(node.headline, 300);
    if (!published_at && typeof node.datePublished === 'string') published_at = node.datePublished.trim().slice(0, 64);
    if (!author && node.author) {
      if (typeof node.author === 'string') author = cleanText(node.author, 120);
      else if (typeof node.author.name === 'string') author = cleanText(node.author.name, 120);
      else if (Array.isArray(node.author) && node.author[0]?.name) author = cleanText(String(node.author[0].name), 120);
    }
    if (node['@graph']) inspect(node['@graph']);
  };

  while ((m = re.exec(html)) !== null) {
    try {
      inspect(JSON.parse(m[1]));
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return { author, published_at, headline };
}

const BOILERPLATE_EXACT_LINES = new Set([
  'skip to main content',
  'skip to',
  'main content',
  'about this item',
  'compare with similar items',
  'buying options',
  'sign in',
  'log in',
  'login',
  'register',
  'create account',
  'add to cart',
  'buy now',
  'add to list',
  'menu',
  'search',
  'home',
  'privacy policy',
  'terms of service',
  'terms of use',
  'terms & conditions',
  'cookie settings',
  'cookie policy',
  'manage preferences',
  'accept all cookies',
  'accept cookies',
  'reject all',
  'back to top',
  'share',
  'sponsored',
  'advertisement',
  'show more',
  'show less',
  'read more',
  'see more',
  'see less',
  'load more',
  'videos',
  'reviews',
  'customer reviews',
  'product details',
  'product information',
]);

const BOILERPLATE_PHRASE_PATTERNS: RegExp[] = [
  /\b(?:accept|reject|manage)\s+(?:all\s+)?cookies?\b/i,
  /\bwe\s+use\s+cookies\b/i,
  /\bby\s+continuing\s+to\s+use\s+this\s+site\b/i,
  /\ball\s+rights\s+reserved\b/i,
  /\bprivacy\s+policy\b.*\bterms\s+(?:of\s+service|of\s+use|and\s+conditions)\b/i,
  /\bsubscribe\s+to\s+(?:our|the)\s+newsletter\b/i,
  /\bsign\s+in\s+to\s+(?:continue|view|comment|save)\b/i,
  /\bkeyboard\s+shortcuts?\b/i,
  /\bskip\s+to\s+main\s+content\b/i,
  /\breport\s+an\s+issue\s+with\s+this\s+product\b/i,
  /\bmake\s+sure\s+this\s+fits\s+by\s+entering\s+your\s+model\s+number\b/i,
  /\benter\s+your\s+location\b/i,
  /\bdeliver\s+to\b/i,
];

function normalizeLineForDedupe(line: string): string {
  return line
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function removeBoilerplateBlocks(rawText: string): {
  text: string;
  boilerplate_removed_count: number;
  duplicate_lines_removed: number;
} {
  const blocks = rawText
    .replace(/\r\n/g, '\n')
    .split(/\n{1,}/)
    .map((b) => b.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);

  const kept: string[] = [];
  const seenNorm = new Set<string>();
  let boilerplateRemoved = 0;
  let duplicateRemoved = 0;

  for (const block of blocks) {
    if (block.length < 2) {
      boilerplateRemoved += 1;
      continue;
    }
    const norm = normalizeLineForDedupe(block);
    if (!norm) {
      boilerplateRemoved += 1;
      continue;
    }
    const wc = countWords(block);
    // Drop exact short navigation/UI chrome lines
    if (wc <= 6 && BOILERPLATE_EXACT_LINES.has(norm)) {
      boilerplateRemoved += 1;
      continue;
    }
    // Drop short cookie/consent/copyright/newsletter boilerplate blocks
    if (wc <= 42 && BOILERPLATE_PHRASE_PATTERNS.some((re) => re.test(block))) {
      boilerplateRemoved += 1;
      continue;
    }
    // Drop exact duplicate lines (avoid stripping meaningful single-word headers if rare)
    if (seenNorm.has(norm)) {
      duplicateRemoved += 1;
      continue;
    }
    seenNorm.add(norm);
    kept.push(block);
  }

  return {
    text: kept.join('\n\n').slice(0, MAX_CLEAN_TEXT_CHARS),
    boilerplate_removed_count: boilerplateRemoved,
    duplicate_lines_removed: duplicateRemoved,
  };
}

export function scoreWebContentQuality(
  text: string,
  opts: {
    engine: string;
    boilerplate_removed_count?: number;
    duplicate_lines_removed?: number;
    link_density?: number | null;
    is_structured_product?: boolean;
  }
): WebContentQuality {
  const cleaned = text.trim();
  const rawTokens = cleaned ? cleaned.split(/\s+/).filter(Boolean) : [];
  const wordCount = rawTokens.length;
  const normWords = rawTokens.map((w) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
  const uniqueWordRatio = normWords.length > 0 ? Number((new Set(normWords).size / normWords.length).toFixed(3)) : 0;

  const lines = cleaned ? cleaned.split(/\n+/).map((l) => l.trim()).filter(Boolean) : [];
  const seen = new Set<string>();
  let dupLines = 0;
  let bpHits = 0;
  for (const line of lines) {
    const norm = normalizeLineForDedupe(line);
    if (!norm) continue;
    if (seen.has(norm)) dupLines += 1;
    else seen.add(norm);
    const lwc = countWords(line);
    if ((lwc <= 6 && BOILERPLATE_EXACT_LINES.has(norm)) || (lwc <= 45 && BOILERPLATE_PHRASE_PATTERNS.some((re) => re.test(line)))) {
      bpHits += 1;
    }
  }
  const duplicateLineRatio = lines.length > 0 ? Number((dupLines / lines.length).toFixed(3)) : 0;
  const boilerplateRatio = lines.length > 0 ? Number((bpHits / lines.length).toFixed(3)) : 0;

  const sentences = cleaned ? cleaned.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => countWords(s) >= 3) : [];
  const sentenceCount = sentences.length;
  const avgWordsPerSentence = sentenceCount > 0 ? Number((wordCount / sentenceCount).toFixed(1)) : 0;
  const linkDensity = opts.link_density != null && Number.isFinite(opts.link_density) ? Number(opts.link_density.toFixed(3)) : null;

  const reasons: string[] = [];
  if (wordCount === 0) {
    return {
      score: 0,
      tier: 'minimal',
      engine: opts.engine,
      word_count: 0,
      unique_word_ratio: 0,
      sentence_count: 0,
      avg_words_per_sentence: 0,
      boilerplate_hits: 0,
      boilerplate_ratio: 0,
      duplicate_line_ratio: 0,
      boilerplate_removed_count: opts.boilerplate_removed_count ?? 0,
      duplicate_lines_removed: opts.duplicate_lines_removed ?? 0,
      link_density: linkDensity,
      reasons: ['No readable text extracted.'],
    };
  }

  let score = 0;

  // 1) Volume (0..28)
  if (wordCount >= 250) { score += 28; reasons.push(`Substantial length (${wordCount} words).`); }
  else if (wordCount >= 120) { score += 24; reasons.push(`Good length (${wordCount} words).`); }
  else if (wordCount >= 45) { score += 18; }
  else if (wordCount >= 15) { score += 11; reasons.push(`Short text (${wordCount} words).`); }
  else { score += 5; reasons.push(`Minimal text (${wordCount} words).`); }

  // 2) Lexical diversity (0..26)
  if (uniqueWordRatio >= 0.55) { score += 26; reasons.push(`High lexical diversity (${uniqueWordRatio}).`); }
  else if (uniqueWordRatio >= 0.42) { score += 21; }
  else if (uniqueWordRatio >= 0.30) { score += 14; reasons.push(`Moderate repetition (${uniqueWordRatio} unique ratio).`); }
  else { score += 4; reasons.push(`Heavy repetition (${uniqueWordRatio} unique ratio).`); }

  // 3) Sentence / structural coherence (0..22)
  if (opts.is_structured_product && sentenceCount >= 2) {
    score += 20;
    reasons.push('Structured product fields extracted.');
  } else if (sentenceCount >= 4 && avgWordsPerSentence >= 7 && avgWordsPerSentence <= 42) {
    score += 22;
    reasons.push(`Natural prose cadence (${avgWordsPerSentence} words/sentence).`);
  } else if (sentenceCount >= 2 && avgWordsPerSentence >= 4) {
    score += 15;
  } else {
    score += 6;
    reasons.push('Fragmented or list-only text.');
  }

  // 4) Low boilerplate & deduplication cleanliness (0..24)
  const cleanlinessPenalty = Math.min(24, Math.round(boilerplateRatio * 34 + duplicateLineRatio * 28 + (linkDensity != null && linkDensity > 0.35 ? (linkDensity - 0.35) * 35 : 0)));
  score += Math.max(0, 24 - cleanlinessPenalty);
  if (boilerplateRatio > 0.12) reasons.push(`Contains boilerplate lines (${Math.round(boilerplateRatio * 100)}%).`);
  if (duplicateLineRatio > 0.10) reasons.push(`Contains duplicate lines (${Math.round(duplicateLineRatio * 100)}%).`);
  if (linkDensity != null && linkDensity > 0.45) reasons.push(`High link density (${Math.round(linkDensity * 100)}%).`);

  score = Math.max(0, Math.min(100, Math.round(score)));
  const tier: WebContentQuality['tier'] =
    wordCount < 15
      ? 'minimal'
      : boilerplateRatio >= 0.30 || (uniqueWordRatio < 0.25 && !opts.is_structured_product)
        ? 'boilerplate'
        : score >= 75
          ? 'high'
          : score >= 52
            ? 'medium'
            : 'low';

  return {
    score,
    tier,
    engine: opts.engine,
    word_count: wordCount,
    unique_word_ratio: uniqueWordRatio,
    sentence_count: sentenceCount,
    avg_words_per_sentence: avgWordsPerSentence,
    boilerplate_hits: bpHits,
    boilerplate_ratio: boilerplateRatio,
    duplicate_line_ratio: duplicateLineRatio,
    boilerplate_removed_count: opts.boilerplate_removed_count ?? 0,
    duplicate_lines_removed: opts.duplicate_lines_removed ?? 0,
    link_density: linkDensity,
    reasons,
  };
}

function estimateHtmlLinkDensity(html: string): number | null {
  try {
    const { document } = parseHTML(html);
    for (const el of document.querySelectorAll('script,style,noscript,template,svg')) el.remove();
    const totalLen = (document.body?.textContent || '').replace(/\s+/g, ' ').trim().length;
    if (totalLen < 20) return null;
    let linkLen = 0;
    for (const a of document.querySelectorAll('a')) {
      linkLen += (a.textContent || '').replace(/\s+/g, ' ').trim().length;
    }
    return Math.min(1, linkLen / totalLen);
  } catch {
    return null;
  }
}

function extractWithReadability(html: string, baseUrl: string): {
  title: string | null;
  byline: string | null;
  siteName: string | null;
  excerpt: string | null;
  lang: string | null;
  text: string;
  rawText: string;
  linkDensity: number | null;
  boilerplate_removed_count: number;
  duplicate_lines_removed: number;
} | null {
  try {
    const { document } = parseHTML(html);
    for (const el of document.querySelectorAll('script,style,noscript,template,svg,iframe')) {
      el.remove();
    }
    const reader = new Readability(document as unknown as Document, {
      charThreshold: 40,
      keepClasses: false,
    });
    const parsed = reader.parse();
    if (!parsed || !parsed.textContent || !parsed.textContent.trim()) return null;

    const rawText = parsed.textContent.replace(/\r\n/g, '\n').trim();
    const cleaned = removeBoilerplateBlocks(rawText);
    const linkDensity = parsed.content ? estimateHtmlLinkDensity(parsed.content) : null;

    return {
      title: parsed.title ? cleanText(parsed.title, 260) : null,
      byline: parsed.byline ? cleanText(parsed.byline, 140) : null,
      siteName: parsed.siteName ? cleanText(parsed.siteName, 120) : null,
      excerpt: parsed.excerpt ? cleanText(parsed.excerpt, 400) : null,
      lang: parsed.lang ? cleanText(parsed.lang, 20) : null,
      text: cleaned.text,
      rawText,
      linkDensity,
      boilerplate_removed_count: cleaned.boilerplate_removed_count,
      duplicate_lines_removed: cleaned.duplicate_lines_removed,
    };
  } catch {
    return null;
  }
}

function cleanAmazonByline(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return cleanText(
    raw
      .replace(/^visit\s+the\s+/i, '')
      .replace(/\s+store$/i, '')
      .replace(/^brand:\s*/i, '')
      .replace(/\s*\(author\)\s*/gi, '')
      .replace(/\s{2,}/g, ' '),
    140
  );
}

function normalizePriceNumber(raw: string | null | undefined): { price: string | null; currency: string | null } {
  if (!raw) return { price: null, currency: null };
  const s = raw.replace(/\s+/g, ' ').trim();
  if (!s) return { price: null, currency: null };
  let currency: string | null = null;
  if (s.includes('$')) currency = 'USD';
  else if (s.includes('₹') || /\binr\b/i.test(s)) currency = 'INR';
  else if (s.includes('€') || /\beur\b/i.test(s)) currency = 'EUR';
  else if (s.includes('£') || /\bgbp\b/i.test(s)) currency = 'GBP';
  else if (s.includes('¥')) currency = 'JPY';
  const m = s.match(/(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/);
  return { price: m ? m[1] : s.slice(0, 24), currency };
}

function extractAmazonProductStructured(html: string, baseUrl: string): {
  product: AmazonProductData;
  clean_text: string;
  provenance: Record<string, string>;
  headings: WebHeading[];
  list_item_count: number;
  table_count: number;
  boilerplate_removed_count: number;
  duplicate_lines_removed: number;
} | null {
  const dom = extractDomain(baseUrl) || '';
  const isAmazonDomain = dom.includes('amazon.');
  const ldRawBlocks: any[] = [];
  const ldRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = ldRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(lm[1]);
      const pushNode = (node: any) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) { for (const c of node) pushNode(c); return; }
        ldRawBlocks.push(node);
        if (node['@graph']) pushNode(node['@graph']);
      };
      pushNode(parsed);
    } catch {
      // ignore malformed JSON-LD
    }
  }

  const productNode = ldRawBlocks.find((n) => {
    const t = Array.isArray(n['@type']) ? n['@type'].join(' ') : String(n['@type'] || '');
    return /\b(Product|Book)\b/i.test(t);
  }) || null;

  const hasAmazonPath = /\/(?:dp|gp\/product|gp\/aw\/d)\/[A-Z0-9]{10}/i.test(baseUrl);
  const hasAmazonProductMarker = /id=["']productTitle["']/i.test(html);
  if (!productNode && !(isAmazonDomain && (hasAmazonPath || hasAmazonProductMarker))) {
    return null;
  }

  const { document } = parseHTML(html);
  const qText = (sel: string, maxLen = 300): string | null => {
    try {
      const el = document.querySelector(sel);
      if (!el) return null;
      return cleanText(el.textContent, maxLen);
    } catch {
      return null;
    }
  };
  const qAttr = (sel: string, attr: string): string | null => {
    try {
      const el = document.querySelector(sel);
      const val = el?.getAttribute(attr);
      return val ? val.trim() : null;
    } catch {
      return null;
    }
  };

  const prov: Record<string, string> = {};

  // ASIN
  const asinFromUrl = baseUrl.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?#]|$)/i)?.[1]?.toUpperCase() || null;
  const asinFromDom = qAttr('#ASIN', 'value') || qAttr('[data-asin]', 'data-asin') || null;
  const asin = asinFromUrl || (asinFromDom && /^[A-Z0-9]{10}$/i.test(asinFromDom) ? asinFromDom.toUpperCase() : null);
  if (asin) prov['product.asin'] = asinFromUrl ? 'url:asin_path' : 'dom:#ASIN|data-asin';

  // Title
  const ldTitle = typeof productNode?.name === 'string' ? cleanText(productNode.name, 260) : null;
  const domTitle = qText('#productTitle', 260) || qText('#ebooksProductTitle', 260);
  const title = domTitle || ldTitle || null;
  if (title) prov['product.title'] = domTitle ? 'dom:#productTitle' : 'json_ld:Product.name';

  // Brand / Author
  const ldBrand =
    typeof productNode?.brand === 'string' ? cleanText(productNode.brand, 140)
    : typeof productNode?.brand?.name === 'string' ? cleanText(productNode.brand.name, 140)
    : typeof productNode?.author === 'string' ? cleanText(productNode.author, 140)
    : typeof productNode?.author?.name === 'string' ? cleanText(productNode.author.name, 140)
    : Array.isArray(productNode?.author) && productNode.author[0]?.name ? cleanText(String(productNode.author[0].name), 140)
    : null;
  const domBylineRaw =
    qText('#bylineInfo .author a', 140) ||
    qText('.author .contributorNameID', 140) ||
    qText('#bylineInfo', 140);
  const domBrand = cleanAmazonByline(domBylineRaw);
  const brandOrAuthor = ldBrand || domBrand || null;
  if (brandOrAuthor) prov['product.brand_or_author'] = ldBrand ? 'json_ld:Product.brand|author' : 'dom:#bylineInfo';

  // Price & currency
  let price: string | null = null;
  let currency: string | null = null;
  const offer = Array.isArray(productNode?.offers) ? productNode.offers[0] : productNode?.offers;
  if (offer && typeof offer === 'object') {
    if (offer.price != null && String(offer.price).trim()) {
      price = String(offer.price).trim().slice(0, 24);
      currency = typeof offer.priceCurrency === 'string' ? offer.priceCurrency.trim().slice(0, 12) : null;
      prov['product.price'] = 'json_ld:offers.price';
    } else if (offer.lowPrice != null && String(offer.lowPrice).trim()) {
      price = String(offer.lowPrice).trim().slice(0, 24);
      currency = typeof offer.priceCurrency === 'string' ? offer.priceCurrency.trim().slice(0, 12) : null;
      prov['product.price'] = 'json_ld:offers.lowPrice';
    }
  }
  if (!price) {
    const priceSelectors = [
      '#corePriceDisplay_desktop_feature_div .a-price .a-offscreen',
      '#corePrice_feature_div .a-price .a-offscreen',
      '#priceblock_ourprice',
      '#priceblock_dealprice',
      '#price',
      '.a-price .a-offscreen',
      '[data-a-color="price"] .a-offscreen',
      '.swatchElement.selected .a-color-price',
      '.swatchElement.selected .slot-price span',
      '#tmmSwatches .selected .a-color-price',
    ];
    for (const sel of priceSelectors) {
      const txt = qText(sel, 40);
      if (txt) {
        const parsed = normalizePriceNumber(txt);
        if (parsed.price) {
          price = parsed.price;
          currency = parsed.currency;
          prov['product.price'] = `dom:${sel}`;
          break;
        }
      }
    }
  }

  // Availability
  let availability: string | null = null;
  if (typeof offer?.availability === 'string') {
    availability = offer.availability.replace(/^https?:\/\/schema\.org\//i, '').trim().slice(0, 64);
    prov['product.availability'] = 'json_ld:offers.availability';
  }
  if (!availability) {
    const availDom = qText('#availability span', 80) || qText('#availability', 80);
    if (availDom) {
      availability = availDom;
      prov['product.availability'] = 'dom:#availability';
    }
  }

  // Rating & Review count
  let rating: number | null = null;
  let reviewCount: number | null = null;
  const agg = productNode?.aggregateRating;
  if (agg && typeof agg === 'object') {
    const rv = Number(agg.ratingValue);
    if (Number.isFinite(rv) && rv > 0 && rv <= 5) {
      rating = Math.round(rv * 100) / 100;
      prov['product.rating'] = 'json_ld:aggregateRating.ratingValue';
    }
    const rc = Number(agg.reviewCount ?? agg.ratingCount);
    if (Number.isFinite(rc) && rc >= 0) {
      reviewCount = Math.round(rc);
      prov['product.review_count'] = 'json_ld:aggregateRating.reviewCount';
    }
  }
  if (rating === null) {
    const popoverTitle = qAttr('#acrPopover', 'title') || qText('#acrPopover .a-icon-alt', 60) || qText('[data-hook="rating-out-of-text"]', 60);
    const rm = popoverTitle?.match(/(\d+(?:\.\d+)?)\s*(?:out of\s*5|\/5)/i);
    if (rm) {
      const rv = Number(rm[1]);
      if (Number.isFinite(rv) && rv > 0 && rv <= 5) {
        rating = Math.round(rv * 100) / 100;
        prov['product.rating'] = 'dom:#acrPopover';
      }
    }
  }
  if (reviewCount === null) {
    const rcText = qText('#acrCustomerReviewText', 60) || qText('[data-hook="total-review-count"]', 60);
    const cm = rcText?.replace(/,/g, '').match(/(\d+)/);
    if (cm) {
      reviewCount = Number(cm[1]);
      prov['product.review_count'] = 'dom:#acrCustomerReviewText';
    }
  }

  // Breadcrumb category
  let category: string | null = null;
  const crumbs: string[] = [];
  for (const el of document.querySelectorAll('#wayfinding-breadcrumbs_feature_div ul li a, #wayfinding-breadcrumbs_container ul li a')) {
    const ct = cleanText(el.textContent, 60);
    if (ct && !crumbs.includes(ct)) crumbs.push(ct);
  }
  if (crumbs.length > 0) {
    category = crumbs.join(' > ').slice(0, 220);
    prov['product.category'] = 'dom:#wayfinding-breadcrumbs_feature_div';
  } else if (typeof productNode?.category === 'string') {
    category = cleanText(productNode.category, 220);
    prov['product.category'] = 'json_ld:Product.category';
  }

  // Hero image
  const ldImg = typeof productNode?.image === 'string' ? productNode.image
    : Array.isArray(productNode?.image) && typeof productNode.image[0] === 'string' ? productNode.image[0] : null;
  const domImg = qAttr('#landingImage', 'data-old-hires') || qAttr('#landingImage', 'src') || qAttr('#imgBlkFront', 'src');
  const imageUrl = sanitizeAndNormalizeUrl(ldImg || domImg, baseUrl);
  if (imageUrl) prov['product.image_url'] = ldImg ? 'json_ld:Product.image' : 'dom:#landingImage|#imgBlkFront';

  // Feature bullets (deduplicated & boilerplate-filtered)
  const bulletPoints: string[] = [];
  const seenBullets = new Set<string>();
  let bpRemoved = 0;
  let dupRemoved = 0;
  for (const li of document.querySelectorAll('#feature-bullets ul li span.a-list-item, #feature-bullets ul li')) {
    const rawLine = cleanText(li.textContent, 320);
    if (!rawLine || rawLine.length < 8) continue;
    const norm = normalizeLineForDedupe(rawLine);
    if (!norm || BOILERPLATE_EXACT_LINES.has(norm) || BOILERPLATE_PHRASE_PATTERNS.some((re) => re.test(rawLine))) {
      bpRemoved += 1;
      continue;
    }
    if (seenBullets.has(norm)) {
      dupRemoved += 1;
      continue;
    }
    seenBullets.add(norm);
    bulletPoints.push(rawLine);
    if (bulletPoints.length >= 12) break;
  }
  if (bulletPoints.length > 0) prov['product.bullet_points'] = 'dom:#feature-bullets';

  // Product / Book Description
  let description: string | null = null;
  let descSource: string | null = null;
  const descCandidates: Array<{ sel: string; src: string }> = [
    { sel: '#bookDescription_feature_div .a-expander-content', src: 'dom:#bookDescription_feature_div' },
    { sel: '#bookDescription_feature_div', src: 'dom:#bookDescription_feature_div' },
    { sel: '#editorialReviews_feature_div .a-expander-content', src: 'dom:#editorialReviews_feature_div' },
    { sel: '#productDescription p', src: 'dom:#productDescription' },
    { sel: '#productDescription', src: 'dom:#productDescription' },
    { sel: '#aplus_feature_div', src: 'dom:#aplus_feature_div' },
  ];
  for (const c of descCandidates) {
    try {
      const nodes = Array.from(document.querySelectorAll(c.sel));
      if (nodes.length === 0) continue;
      const raw = nodes.map((n) => (n.textContent || '').trim()).filter(Boolean).join('\n');
      if (raw.length < 40) continue;
      const cleaned = removeBoilerplateBlocks(raw);
      bpRemoved += cleaned.boilerplate_removed_count;
      dupRemoved += cleaned.duplicate_lines_removed;
      if (countWords(cleaned.text) >= 12) {
        description = cleaned.text.slice(0, 4000);
        descSource = c.src;
        break;
      }
    } catch {
      // ignore selector issue
    }
  }
  if (!description && typeof productNode?.description === 'string') {
    const cleaned = removeBoilerplateBlocks(cleanText(productNode.description, 4000) || '');
    if (cleaned.text) {
      description = cleaned.text;
      descSource = 'json_ld:Product.description';
    }
  }
  if (description && descSource) prov['product.description'] = descSource;

  // Specifications table / detail bullets
  const specs: Record<string, string> = {};
  const addSpec = (kRaw: string | null | undefined, vRaw: string | null | undefined) => {
    const k = cleanText(String(kRaw || '').replace(/[:‏‎\u200f\u200e]+/g, ' ').trim(), 80);
    const v = cleanText(String(vRaw || '').replace(/[‏‎\u200f\u200e]+/g, ' ').trim(), 180);
    if (!k || !v || k.length < 2 || v.length < 1 || Object.keys(specs).length >= 24) return;
    if (/^(best sellers rank|customer reviews|date first available|asin)$/i.test(k) && specs[k]) return;
    specs[k] = v;
  };
  let tableCount = 0;
  for (const row of document.querySelectorAll('#productDetails_techSpec_section_1 tr, #productDetails_detailBullets_sections1 tr, #technicalSpecifications_section_1 tr, table.a-keyvalue tr')) {
    tableCount += 1;
    const th = row.querySelector('th')?.textContent;
    const td = row.querySelector('td')?.textContent;
    addSpec(th, td);
  }
  for (const li of document.querySelectorAll('#detailBullets_feature_div ul li .a-list-item, #detailBulletsWrapper_feature_div ul li')) {
    const txt = (li.textContent || '').replace(/[‏‎\u200f\u200e]+/g, '').replace(/\s+/g, ' ').trim();
    const parts = txt.split(':');
    if (parts.length >= 2) {
      const k = parts[0].trim();
      const v = parts.slice(1).join(':').trim();
      if (k.length <= 48 && v.length <= 180 && !/best sellers rank|customer reviews/i.test(k)) {
        addSpec(k, v);
      }
    }
  }
  const rpiMap: Array<[string, string]> = [
    ['Publisher', '#rpi-attribute-book_details-publisher .rpi-attribute-value'],
    ['Language', '#rpi-attribute-book_details-language .rpi-attribute-value'],
    ['Print length', '#rpi-attribute-book_details-fiona_pages .rpi-attribute-value'],
    ['ISBN-10', '#rpi-attribute-book_details-isbn10 .rpi-attribute-value'],
    ['ISBN-13', '#rpi-attribute-book_details-isbn13 .rpi-attribute-value'],
    ['Publication date', '#rpi-attribute-book_details-publication_date .rpi-attribute-value'],
    ['Edition', '#rpi-attribute-book_details-edition .rpi-attribute-value'],
    ['Dimensions', '#rpi-attribute-book_details-dimensions .rpi-attribute-value'],
  ];
  for (const [label, sel] of rpiMap) {
    const val = qText(sel, 140);
    if (val) addSpec(label, val);
  }
  if (Object.keys(specs).length > 0) prov['product.specifications'] = 'dom:productDetails|#detailBullets_feature_div|#rpi-attribute';

  let isbn10: string | null = null;
  let isbn13: string | null = null;
  if (typeof productNode?.isbn === 'string') {
    const rawIsbn = productNode.isbn.replace(/[^0-9X]/gi, '');
    if (rawIsbn.length === 13) isbn13 = rawIsbn;
    else if (rawIsbn.length === 10) isbn10 = rawIsbn;
  }
  for (const [k, v] of Object.entries(specs)) {
    if (/isbn-?10/i.test(k)) {
      const clean = v.replace(/[^0-9X]/gi, '');
      if (!isbn10 && clean.length === 10) isbn10 = clean;
      else if (!isbn13 && clean.length === 13) isbn13 = clean;
    }
    if (!isbn13 && /isbn-?13/i.test(k)) {
      const clean = v.replace(/[^0-9]/g, '');
      if (clean.length === 13) isbn13 = clean;
    }
  }

  // Assemble clean, structured, zero-boilerplate text for downstream Stage 1H
  const parts: string[] = [];
  if (title) parts.push(title);
  const metaHeader: string[] = [];
  if (brandOrAuthor) metaHeader.push(`By ${brandOrAuthor}`);
  if (category) metaHeader.push(`Category: ${category}`);
  if (price) metaHeader.push(`Price: ${currency ? `${currency} ` : ''}${price}`);
  if (availability) metaHeader.push(`Availability: ${availability}`);
  if (rating !== null) metaHeader.push(`Rating: ${rating}/5${reviewCount !== null ? ` (${reviewCount.toLocaleString()} reviews)` : ''}`);
  if (asin) metaHeader.push(`ASIN: ${asin}`);
  if (isbn13) metaHeader.push(`ISBN-13: ${isbn13}`);
  else if (isbn10) metaHeader.push(`ISBN-10: ${isbn10}`);
  if (metaHeader.length > 0) parts.push(metaHeader.join(' | '));
  if (bulletPoints.length > 0) {
    parts.push('Key features:\n' + bulletPoints.map((b) => `- ${b}`).join('\n'));
  }
  if (description) parts.push(description);
  const specEntries = Object.entries(specs).slice(0, 14);
  if (specEntries.length > 0) {
    parts.push('Specifications:\n' + specEntries.map(([k, v]) => `${k}: ${v}`).join('\n'));
  }

  const cleanJoined = parts.join('\n\n').slice(0, MAX_CLEAN_TEXT_CHARS);
  if (!title && countWords(cleanJoined) < 8) return null;

  const headings: WebHeading[] = [];
  if (title) headings.push({ level: 1, text: title });
  if (bulletPoints.length > 0) headings.push({ level: 2, text: 'Key features' });
  if (specEntries.length > 0) headings.push({ level: 2, text: 'Specifications' });

  return {
    product: {
      asin,
      isbn10,
      isbn13,
      title,
      brand_or_author: brandOrAuthor,
      price,
      currency,
      availability,
      rating,
      review_count: reviewCount,
      category,
      image_url: imageUrl,
      bullet_points: bulletPoints,
      description,
      specifications: specs,
    },
    clean_text: cleanJoined,
    provenance: prov,
    headings,
    list_item_count: bulletPoints.length,
    table_count: tableCount > 0 ? 1 : 0,
    boilerplate_removed_count: bpRemoved,
    duplicate_lines_removed: dupRemoved,
  };
}

function extractMetaContent(html: string, names: string[]): { value: string | null; key: string | null } {
  const headMatch = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(html);
  const scan = headMatch ? headMatch[1] : html.slice(0, 64 * 1024);
  const want = new Set(names.map((n) => n.toLowerCase()));
  const re = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(scan)) !== null) {
    const attrs = parseTagAttrs(m[0]);
    const k = (attrs.property || attrs.name || '').toLowerCase();
    if (k && want.has(k) && attrs.content) {
      const cleaned = cleanText(attrs.content, 300);
      if (cleaned) return { value: cleaned, key: `meta:${k}` };
    }
  }
  return { value: null, key: null };
}

function extractStructuredWebContent(html: string, baseUrl: string): {
  clean_text: string;
  structure: WebStructure;
  links: WebExtractedLink[];
  media_refs: WebMediaRef[];
  region_source: string;
} {
  const { region, source } = selectMainHtml(html);

  // Headings (h1-h3)
  const headings: WebHeading[] = [];
  const headingRe = /<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = headingRe.exec(region)) !== null && headings.length < MAX_HEADINGS) {
    const level = Number(hm[1][1]) as 1 | 2 | 3;
    const text = cleanText(hm[2], 220);
    if (text && text.length >= 2) headings.push({ level, text });
  }

  // Structural counts
  const paragraphCount = (region.match(/<p\b[^>]*>/gi) || []).length;
  const listItemCount = (region.match(/<li\b[^>]*>/gi) || []).length;
  const codeBlockCount = (region.match(/<pre\b[^>]*>/gi) || []).length;
  const tableCount = (region.match(/<table\b[^>]*>/gi) || []).length;

  // Clean readable text preserving paragraph/block breaks
  const withBreaks = region
    .replace(/<\/(p|div|section|article|h1|h2|h3|h4|h5|h6|li|blockquote|pre|tr)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  const decoded = decodeHtmlEntities(withBreaks);
  const paragraphs = decoded
    .split(/\n{2,}/)
    .map((p) => p.replace(/[ \t]+/g, ' ').replace(/\n+/g, ' ').trim())
    .filter((p) => p.length >= 2);
  const rawJoined = paragraphs.join('\n\n').slice(0, MAX_CLEAN_TEXT_CHARS);
  const cleanedBoilerplate = removeBoilerplateBlocks(rawJoined);
  const cleanJoined = cleanedBoilerplate.text;

  // Links
  const baseDomain = extractDomain(baseUrl);
  const links: WebExtractedLink[] = [];
  const seenLinks = new Set<string>();
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRe.exec(region)) !== null && links.length < MAX_LINKS) {
    const attrs = parseTagAttrs(`<a ${lm[1]}>`);
    const href = attrs.href;
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:')) continue;
    const norm = sanitizeAndNormalizeUrl(href, baseUrl);
    if (!norm || seenLinks.has(norm.toLowerCase())) continue;
    seenLinks.add(norm.toLowerCase());
    const text = cleanText(lm[2], 120) || extractDomain(norm) || norm;
    links.push({ url: norm, text, kind: classifyLinkKind(norm, baseDomain) });
  }

  // Media references (images, video, audio)
  const mediaRefs: WebMediaRef[] = [];
  const seenMedia = new Set<string>();
  const addMedia = (rawUrl: string | null | undefined, type: WebMediaRef['type'], alt: string | null) => {
    if (!rawUrl || mediaRefs.length >= MAX_MEDIA_REFS || rawUrl.startsWith('data:')) return;
    const norm = sanitizeAndNormalizeUrl(rawUrl, baseUrl);
    if (!norm || seenMedia.has(norm.toLowerCase())) return;
    seenMedia.add(norm.toLowerCase());
    mediaRefs.push({ url: norm, type, alt: alt ? cleanText(alt, 140) : null });
  };

  const imgRe = /<img\b[^>]*>/gi;
  let im: RegExpExecArray | null;
  while ((im = imgRe.exec(region)) !== null && mediaRefs.length < MAX_MEDIA_REFS) {
    const attrs = parseTagAttrs(im[0]);
    addMedia(attrs.src || attrs['data-src'], 'image', attrs.alt || attrs.title || null);
  }
  const vidRe = /<(video|audio)\b[^>]*>/gi;
  let vm: RegExpExecArray | null;
  while ((vm = vidRe.exec(region)) !== null && mediaRefs.length < MAX_MEDIA_REFS) {
    const tagType = vm[1].toLowerCase() === 'audio' ? 'audio' : 'video';
    const attrs = parseTagAttrs(vm[0]);
    addMedia(attrs.src, tagType, attrs.title || null);
    if (tagType === 'video' && attrs.poster) addMedia(attrs.poster, 'image', 'Video poster');
  }
  const srcRe = /<source\b[^>]*>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = srcRe.exec(region)) !== null && mediaRefs.length < MAX_MEDIA_REFS) {
    const attrs = parseTagAttrs(sm[0]);
    if (attrs.src) {
      const mType = (attrs.type || '').toLowerCase();
      addMedia(attrs.src, mType.startsWith('audio/') ? 'audio' : mType.startsWith('image/') ? 'image' : 'video', null);
    }
  }

  return {
    clean_text: cleanJoined,
    structure: {
      headings,
      paragraph_count: paragraphCount || paragraphs.length,
      list_item_count: listItemCount,
      code_block_count: codeBlockCount,
      table_count: tableCount,
    },
    links,
    media_refs: mediaRefs,
    region_source: source,
  };
}

function emptyStructure(): WebStructure {
  return { headings: [], paragraph_count: 0, list_item_count: 0, code_block_count: 0, table_count: 0 };
}

function buildPreservedFallback(
  prev: PreviousWebExtraction | null,
  status: WebExtractionStatus,
  provider: string | null,
  httpStatus: number | null,
  finalUrl: string | null,
  errorMsg: string,
  checkedAt: number
): WebExtractionPayload {
  const hasPrevSuccess = Boolean(prev && (prev.status === 'extracted' || prev.status === 'partial') && (prev.clean_text || prev.title));
  if (hasPrevSuccess && prev) {
    return {
      status: prev.status,
      provider: prev.provider,
      title: prev.title,
      author: prev.author,
      site_name: prev.site_name,
      canonical_url: prev.canonical_url,
      published_at: prev.published_at,
      language: prev.language,
      excerpt: prev.excerpt,
      clean_text: prev.clean_text,
      word_count: prev.word_count,
      reading_time_min: prev.reading_time_min,
      structure_json: prev.structure,
      links_json: prev.links,
      media_refs_json: prev.media_refs,
      social_meta_json: prev.social_meta,
      provenance_json: prev.provenance,
      http_status: httpStatus ?? prev.http_status,
      final_url: finalUrl ?? prev.final_url,
      cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
      cached_until: prev.cached_until,
      extracted_at: prev.extracted_at,
      last_checked_at: checkedAt,
      last_error: errorMsg,
      preserved_previous: true,
    };
  }
  return {
    status,
    provider,
    title: null,
    author: null,
    site_name: null,
    canonical_url: null,
    published_at: null,
    language: null,
    excerpt: null,
    clean_text: '',
    word_count: 0,
    reading_time_min: 0,
    structure_json: emptyStructure(),
    links_json: [],
    media_refs_json: [],
    social_meta_json: null,
    provenance_json: {},
    http_status: httpStatus,
    final_url: finalUrl,
    cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
    cached_until: null,
    extracted_at: null,
    last_checked_at: checkedAt,
    last_error: errorMsg,
    preserved_previous: false,
  };
}

function isCloudFallbackBlockStatus(status: number | null | undefined): boolean {
  return status === 403 || status === 412 || status === 429 || status === 999;
}

async function tryCloudFallbackWeb(
  urlStr: string,
  platform: string | undefined,
  checkedAt: number,
  tier1Status: string,
  tier1Error: string | null
): Promise<{
  payload: WebExtractionPayload | null;
  diagnostics: string;
  attempts: CloudFallbackAttempt[];
}> {
  if (!isCloudFallbackConfigured()) {
    return {
      payload: null,
      diagnostics: formatCloudFallbackDiagnostics([]),
      attempts: [],
    };
  }
  try {
    const fb = await runCloudFallbackChain(urlStr, { platform, tier1Status, tier1Error });
    const diagnostics = formatCloudFallbackDiagnostics(fb.attempts);
    if (!fb.ok || !fb.provider) {
      return { payload: null, diagnostics, attempts: fb.attempts };
    }
    const text = (fb.text || fb.description || '').trim().slice(0, MAX_CLEAN_TEXT_CHARS);
    const wordCount = countWords(text);
    const hasAudio = Boolean(fb.audioUrls && fb.audioUrls.length > 0);
    if (wordCount === 0 && !fb.title && fb.imageUrls.length === 0 && fb.videoUrls.length === 0 && !hasAudio) {
      return {
        payload: null,
        diagnostics: `${diagnostics} | fallback returned empty content`,
        attempts: fb.attempts,
      };
    }
    const provider = `cloud_fallback:${fb.provider}`;
    const allVideoUrls = [...fb.videoUrls, ...(fb.hlsUrl ? [fb.hlsUrl] : [])].filter(Boolean);
    const audioUrls = fb.audioUrls || [];
    const mediaRefs: WebMediaRef[] = [
      ...allVideoUrls.map((u) => ({ url: u, type: 'video' as const, alt: fb.title || 'Fallback video' })),
      ...audioUrls.map((u) => ({ url: u, type: 'audio' as const, alt: fb.title || 'Fallback audio' })),
      ...fb.imageUrls.map((u) => ({ url: u, type: 'image' as const, alt: fb.title || 'Fallback image' })),
    ].slice(0, MAX_MEDIA_REFS);
    const quality = scoreWebContentQuality(text, {
      engine: provider,
      is_structured_product: Boolean(fb.product),
    });
    const prod: AmazonProductData | undefined = fb.product
      ? {
          asin: null,
          isbn10: null,
          isbn13: null,
          title: fb.product.name || fb.title || null,
          brand_or_author: fb.product.brand || fb.author || null,
          price: fb.product.price || null,
          currency: fb.product.currency || null,
          availability: fb.product.availability || null,
          rating: null,
          review_count: null,
          category: null,
          description: fb.product.description || fb.description || null,
          image_url: fb.product.images[0] || fb.imageUrls[0] || null,
          bullet_points: [],
          specifications: {},
        }
      : undefined;
    const fbManifest = buildMediaManifestFromUrls({
      baseUrl: fb.canonicalUrl || urlStr,
      contentType: 'text/html',
      hasVideoHint: allVideoUrls.length > 0,
      videoUrls: allVideoUrls,
      audioUrls,
      imageUrls: [...(fb.product?.images || []), ...fb.imageUrls, ...(fb.thumbnailUrl ? [fb.thumbnailUrl] : [])],
    });
    const isPartialFallback = fb.status === 'partial' || fb.provider === 'web_index_fallback';
    return {
      payload: {
        status: isPartialFallback ? 'partial' : wordCount >= 15 ? 'extracted' : 'partial',
        provider,
        title: fb.title || fb.product?.name || null,
        author: fb.author || fb.product?.brand || null,
        site_name: fb.siteName || extractDomain(fb.canonicalUrl || urlStr),
        canonical_url: sanitizeAndNormalizeUrl(fb.canonicalUrl || urlStr),
        published_at: fb.publishedAt || null,
        language: fb.language || null,
        excerpt: makeExcerpt(fb.description || text),
        clean_text: text,
        word_count: wordCount,
        reading_time_min: estimateReadingMin(wordCount),
        structure_json: {
          ...emptyStructure(),
          quality,
          media_manifest: fbManifest,
          ...(prod ? { product: prod } : {}),
        },
        links_json: [],
        media_refs_json: mediaRefs,
        social_meta_json: null,
        provenance_json: {
          clean_text: provider,
          fallback_used: fb.provider,
          tier1_status: tier1Status,
        },
        http_status: 200,
        final_url: fb.canonicalUrl || urlStr,
        cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
        cached_until: checkedAt + WEB_EXTRACT_CACHE_TTL_S,
        extracted_at: checkedAt,
        last_checked_at: checkedAt,
        last_error: null,
        preserved_previous: false,
        mediaManifest: fbManifest,
      },
      diagnostics,
      attempts: fb.attempts,
    };
  } catch (err) {
    const attempts: CloudFallbackAttempt[] = [
      {
        provider: 'cloud_fallback_chain',
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
      },
    ];
    return {
      payload: null,
      diagnostics: formatCloudFallbackDiagnostics(attempts),
      attempts,
    };
  }
}

async function extractRedditContent(
  urlStr: string,
  prev: PreviousWebExtraction | null,
  checkedAt: number,
  signal?: AbortSignal
): Promise<WebExtractionPayload> {
  if (isRedditShareUrl(urlStr)) {
    const fb = await tryCloudFallbackWeb(
      urlStr,
      'reddit',
      checkedAt,
      'reddit_share_url',
      'Reddit /s/ mobile share link requires redirect resolution and cloud extraction'
    );
    if (fb.payload) return fb.payload;
    return buildPreservedFallback(
      prev,
      'unavailable',
      'reddit_json',
      null,
      urlStr,
      `Could not resolve Reddit /s/ share link cleanly. | ${fb.diagnostics}`,
      checkedAt
    );
  }

  let jsonUrl: string;
  try {
    const parsed = new URL(urlStr);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    jsonUrl = `https://www.reddit.com${cleanPath.endsWith('.json') ? cleanPath : `${cleanPath}.json`}?raw_json=1&limit=${MAX_COMMENTS}`;
  } catch {
    return buildPreservedFallback(prev, 'failed', 'reddit_json', null, urlStr, 'Invalid Reddit URL.', checkedAt);
  }

  const resp = await safeHttpGet(jsonUrl, 'application/json', signal);
  if (!resp.ok) {
    const fb = await tryCloudFallbackWeb(
      urlStr,
      'reddit',
      checkedAt,
      resp.status ? `http_${resp.status}` : 'reddit_fetch_failed',
      resp.error || `Reddit HTTP ${resp.status}`
    );
    if (fb.payload) return fb.payload;
    const st: WebExtractionStatus = resp.status === 401 || resp.status === 403 || resp.status === 404 || resp.status === 429 ? 'unavailable' : 'failed';
    const note = resp.status
      ? `Reddit public JSON returned HTTP ${resp.status} (anonymous access may be rate-limited or blocked). Use manual content import linked to this capture to supply post text honestly.`
      : resp.error || 'Reddit fetch failed.';
    return buildPreservedFallback(prev, st, 'reddit_json', resp.status, resp.finalUrl, `${note} | ${fb.diagnostics}`, checkedAt);
  }

  try {
    const parsed = JSON.parse(resp.body);
    const listing = Array.isArray(parsed) ? parsed[0] : parsed;
    const post = listing?.data?.children?.[0]?.data;
    if (!post || typeof post !== 'object') {
      const fb = await tryCloudFallbackWeb(urlStr, 'reddit', checkedAt, 'reddit_empty_json', 'Reddit JSON missing post data');
      if (fb.payload) return fb.payload;
      return buildPreservedFallback(
        prev,
        'unavailable',
        'reddit_json',
        resp.status,
        resp.finalUrl,
        `Reddit JSON response did not contain post data. | ${fb.diagnostics}`,
        checkedAt
      );
    }

    const title = cleanText(post.title, 300);
    const body = typeof post.selftext === 'string' ? post.selftext.trim() : '';
    const subreddit = typeof post.subreddit_name_prefixed === 'string' ? post.subreddit_name_prefixed : (typeof post.subreddit === 'string' ? `r/${post.subreddit}` : null);
    const author = typeof post.author === 'string' ? `u/${post.author}` : null;
    const publishedAt = typeof post.created_utc === 'number' ? new Date(post.created_utc * 1000).toISOString() : null;
    const score = typeof post.score === 'number' ? post.score : null;
    const numComments = typeof post.num_comments === 'number' ? post.num_comments : null;
    const extLink = post.is_self === false && typeof post.url === 'string' ? sanitizeAndNormalizeUrl(post.url) : null;

    const comments: SocialComment[] = [];
    const commentChildren = Array.isArray(parsed) && parsed[1]?.data?.children ? parsed[1].data.children : [];
    for (const ch of commentChildren) {
      if (ch?.kind !== 't1' || !ch.data?.body || comments.length >= MAX_COMMENTS) continue;
      comments.push({
        author: typeof ch.data.author === 'string' ? `u/${ch.data.author}` : 'u/unknown',
        body: String(ch.data.body).trim().slice(0, 800),
        score: typeof ch.data.score === 'number' ? ch.data.score : null,
        created_at: typeof ch.data.created_utc === 'number' ? new Date(ch.data.created_utc * 1000).toISOString() : null,
      });
    }

    const links: WebExtractedLink[] = [];
    if (extLink) links.push({ url: extLink, text: extractDomain(extLink) || extLink, kind: classifyLinkKind(extLink, 'reddit.com') });
    for (const m of body.match(/https?:\/\/[^\s<>'")\]]+/gi) || []) {
      const n = sanitizeAndNormalizeUrl(m);
      if (n && !links.some((l) => l.url === n) && links.length < MAX_LINKS) {
        links.push({ url: n, text: extractDomain(n) || n, kind: classifyLinkKind(n, 'reddit.com') });
      }
    }

    const mediaRefs: WebMediaRef[] = [];
    const redditVideoUrls: string[] = [];
    const redditAudioUrls: string[] = [];
    const pushMediaRef = (rawUrl: string | null | undefined, type: WebMediaRef['type'], alt: string | null) => {
      if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return;
      const n = sanitizeAndNormalizeUrl(decodeHtmlEntities(rawUrl));
      if (!n) return;
      if (type === 'video') redditVideoUrls.push(n);
      if (type === 'audio') redditAudioUrls.push(n);
      if (!mediaRefs.some((m) => m.url === n) && mediaRefs.length < MAX_MEDIA_REFS) {
        mediaRefs.push({ url: n, type, alt });
      }
    };

    const inspectRedditPostMedia = (obj: any) => {
      if (!obj || typeof obj !== 'object') return;
      const rv = obj.secure_media?.reddit_video || obj.media?.reddit_video || obj.preview?.reddit_video_preview;
      if (rv && typeof rv === 'object') {
        if (typeof rv.fallback_url === 'string') {
          pushMediaRef(rv.fallback_url, 'video', title || 'Reddit video');
          for (const au of deriveRedditAudioUrls(rv.fallback_url, rv.has_audio !== false)) {
            pushMediaRef(au, 'audio', title || 'Reddit audio');
          }
        }
        if (typeof rv.hls_url === 'string') {
          pushMediaRef(rv.hls_url, 'video', title || 'Reddit HLS video');
        }
      }
      if (typeof obj.url_overridden_by_dest === 'string') {
        if (/\.(?:jpg|jpeg|png|webp|gif)(?:[?#]|$)|i\.redd\.it|i\.imgur\.com/i.test(obj.url_overridden_by_dest)) {
          pushMediaRef(obj.url_overridden_by_dest, 'image', title || 'Reddit image');
        } else if (/\.(?:mp4|mov|webm)(?:[?#]|$)|v\.redd\.it/i.test(obj.url_overridden_by_dest)) {
          pushMediaRef(obj.url_overridden_by_dest, 'video', title || 'Reddit video');
          for (const au of deriveRedditAudioUrls(obj.url_overridden_by_dest, true)) {
            pushMediaRef(au, 'audio', title || 'Reddit audio');
          }
        }
      }
      if (obj.media_metadata && typeof obj.media_metadata === 'object') {
        const ids = Array.isArray(obj.gallery_data?.items)
          ? obj.gallery_data.items.map((it: any) => String(it?.media_id || ''))
          : Object.keys(obj.media_metadata);
        for (const gid of ids) {
          const rawImg = obj.media_metadata[gid]?.s?.u || obj.media_metadata[gid]?.s?.gif || obj.media_metadata[gid]?.s?.mp4;
          if (typeof rawImg === 'string') {
            pushMediaRef(rawImg, /\.mp4(?:[?#]|$)/i.test(rawImg) ? 'video' : 'image', title || 'Reddit gallery media');
          }
        }
      }
      if (Array.isArray(obj.preview?.images)) {
        for (const pImg of obj.preview.images) {
          const prevSrc = pImg?.source?.url;
          if (typeof prevSrc === 'string') pushMediaRef(prevSrc, 'image', title || 'Reddit preview');
        }
      }
    };

    inspectRedditPostMedia(post);
    if (Array.isArray(post.crosspost_parent_list)) {
      for (const cp of post.crosspost_parent_list) inspectRedditPostMedia(cp);
    }
    if (typeof post.thumbnail === 'string' && /^https?:\/\//i.test(post.thumbnail)) {
      pushMediaRef(post.thumbnail, 'image', title || 'Reddit thumbnail');
    }

    const cleanParts: string[] = [];
    if (title) cleanParts.push(title);
    if (body) cleanParts.push(body);
    if (comments.length > 0) {
      cleanParts.push(comments.map((c) => `${c.author}: ${c.body}`).join('\n\n'));
    }
    const cleanTextAll = cleanParts.join('\n\n').slice(0, MAX_CLEAN_TEXT_CHARS);
    const wordCount = countWords(cleanTextAll);
    const prov: Record<string, string> = {
      title: 'reddit_json.title',
      author: 'reddit_json.author',
      published_at: 'reddit_json.created_utc',
      clean_text: 'reddit_json.selftext+comments',
      social_meta: 'reddit_json',
    };

    const redditManifest = buildMediaManifestFromUrls({
      baseUrl: urlStr,
      hasVideoHint: Boolean(post.is_video || redditVideoUrls.length > 0),
      videoUrls: redditVideoUrls,
      audioUrls: redditAudioUrls,
      imageUrls: mediaRefs.filter((m) => m.type === 'image').map((m) => m.url),
    });

    return {
      status: cleanTextAll ? 'extracted' : 'partial',
      provider: 'reddit_json',
      title,
      author,
      site_name: subreddit ? `Reddit · ${subreddit}` : 'Reddit',
      canonical_url: sanitizeAndNormalizeUrl(post.permalink ? `https://www.reddit.com${post.permalink}` : urlStr),
      published_at: publishedAt,
      language: null,
      excerpt: makeExcerpt(body || title || ''),
      clean_text: cleanTextAll,
      word_count: wordCount,
      reading_time_min: estimateReadingMin(wordCount),
      structure_json: {
        headings: title ? [{ level: 1, text: title }] : [],
        paragraph_count: cleanParts.length,
        list_item_count: comments.length,
        code_block_count: (body.match(/```/g) || []).length > 1 ? Math.floor((body.match(/```/g) || []).length / 2) : 0,
        table_count: 0,
        media_manifest: redditManifest,
      },
      links_json: links,
      media_refs_json: mediaRefs,
      social_meta_json: {
        platform: 'reddit',
        handle: author,
        subreddit,
        score,
        num_comments: numComments,
        external_link: extLink,
        comments,
      },
      provenance_json: prov,
      http_status: resp.status,
      final_url: resp.finalUrl,
      cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
      cached_until: checkedAt + WEB_EXTRACT_CACHE_TTL_S,
      extracted_at: checkedAt,
      last_checked_at: checkedAt,
      last_error: null,
      preserved_previous: false,
      mediaManifest: redditManifest,
    };
  } catch (err) {
    return buildPreservedFallback(
      prev,
      'failed',
      'reddit_json',
      resp.status,
      resp.finalUrl,
      `Failed to parse Reddit JSON: ${(err instanceof Error ? err.message : String(err)).slice(0, 140)}`,
      checkedAt
    );
  }
}

async function extractXOembedContent(
  urlStr: string,
  prev: PreviousWebExtraction | null,
  checkedAt: number,
  signal?: AbortSignal
): Promise<WebExtractionPayload> {
  const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(urlStr)}&omit_script=true`;
  const resp = await safeHttpGet(oembedUrl, 'application/json', signal);
  if (!resp.ok) {
    let fbDiag: string | null = null;
    if (isCloudFallbackBlockStatus(resp.status)) {
      const fb = await tryCloudFallbackWeb(urlStr, 'x', checkedAt, `http_${resp.status}`, resp.error || `X oEmbed HTTP ${resp.status}`);
      if (fb.payload) return fb.payload;
      fbDiag = fb.diagnostics;
    }
    const st: WebExtractionStatus = resp.status === 401 || resp.status === 403 || resp.status === 404 ? 'unavailable' : 'failed';
    const baseNote = resp.status
      ? `X/Twitter oEmbed returned HTTP ${resp.status} (post may be unavailable, protected, or synthetic).`
      : resp.error || 'X/Twitter oEmbed fetch failed.';
    return buildPreservedFallback(prev, st, 'x_oembed', resp.status, resp.finalUrl, fbDiag ? `${baseNote} | ${fbDiag}` : baseNote, checkedAt);
  }

  try {
    const data = JSON.parse(resp.body) as {
      author_name?: string;
      author_url?: string;
      html?: string;
      provider_name?: string;
      url?: string;
    };
    const html = String(data.html || '');
    const pMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html);
    const postText = cleanText(pMatch ? pMatch[1] : html, 2000) || '';
    const links: WebExtractedLink[] = [];
    const seen = new Set<string>();
    const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am: RegExpExecArray | null;
    while ((am = aRe.exec(html)) !== null && links.length < MAX_LINKS) {
      const n = sanitizeAndNormalizeUrl(decodeHtmlEntities(am[1]));
      if (!n || seen.has(n.toLowerCase())) continue;
      seen.add(n.toLowerCase());
      links.push({ url: n, text: cleanText(am[2], 120) || n, kind: classifyLinkKind(n, 'x.com') });
    }
    const handle = data.author_url ? `@${data.author_url.split('/').filter(Boolean).pop()}` : null;
    const wordCount = countWords(postText);
    const title = data.author_name ? `Post by ${data.author_name}${handle ? ` (${handle})` : ''}` : 'X Post';

    return {
      status: postText ? 'extracted' : 'partial',
      provider: 'x_oembed',
      title,
      author: data.author_name ? cleanText(data.author_name, 120) : null,
      site_name: data.provider_name || 'X',
      canonical_url: sanitizeAndNormalizeUrl(data.url || urlStr),
      published_at: null,
      language: null,
      excerpt: makeExcerpt(postText),
      clean_text: postText,
      word_count: wordCount,
      reading_time_min: estimateReadingMin(wordCount),
      structure_json: {
        headings: [{ level: 1, text: title }],
        paragraph_count: postText ? 1 : 0,
        list_item_count: 0,
        code_block_count: 0,
        table_count: 0,
      },
      links_json: links,
      media_refs_json: [],
      social_meta_json: {
        platform: 'x',
        handle,
        subreddit: null,
        score: null,
        num_comments: null,
        external_link: links.find((l) => l.kind === 'external' || l.kind === 'repo')?.url || null,
        comments: [],
      },
      provenance_json: {
        title: 'x_oembed.author_name',
        author: 'x_oembed.author_name',
        clean_text: 'x_oembed.html<p>',
        links: 'x_oembed.html<a>',
      },
      http_status: resp.status,
      final_url: resp.finalUrl,
      cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
      cached_until: checkedAt + WEB_EXTRACT_CACHE_TTL_S,
      extracted_at: checkedAt,
      last_checked_at: checkedAt,
      last_error: null,
      preserved_previous: false,
    };
  } catch (err) {
    return buildPreservedFallback(
      prev,
      'failed',
      'x_oembed',
      resp.status,
      resp.finalUrl,
      `Failed to parse X oEmbed JSON: ${(err instanceof Error ? err.message : String(err)).slice(0, 140)}`,
      checkedAt
    );
  }
}

async function extractWebpageContent(
  urlStr: string,
  prev: PreviousWebExtraction | null,
  checkedAt: number,
  signal?: AbortSignal,
  trafilaturaFn?: TrafilaturaExtractFn,
  platform?: string
): Promise<WebExtractionPayload> {
  const resp = await safeHttpGet(urlStr, 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5', signal, 2 * 1024 * 1024);
  if (!resp.ok) {
    let fbDiag: string | null = null;
    if (isCloudFallbackBlockStatus(resp.status)) {
      const fb = await tryCloudFallbackWeb(urlStr, platform, checkedAt, `http_${resp.status}`, resp.error || `HTTP ${resp.status}`);
      if (fb.payload) return fb.payload;
      fbDiag = fb.diagnostics;
    }
    const st: WebExtractionStatus = resp.status === 401 || resp.status === 403 || resp.status === 404 || resp.status === 429 ? 'unavailable' : 'failed';
    const baseNote = resp.status
      ? `Page returned HTTP ${resp.status}.${resp.status === 401 || resp.status === 403 || resp.status === 404 ? ' Use manual content import linked to this capture if you have the page text.' : ''}`
      : resp.error || 'Page fetch failed.';
    return buildPreservedFallback(prev, st, 'html_article_parser', resp.status, resp.finalUrl, fbDiag ? `${baseNote} | ${fbDiag}` : baseNote, checkedAt);
  }

  const ct = resp.contentType.toLowerCase();
  if (ct.includes('text/plain') || ct.includes('text/markdown')) {
    const txt = resp.body.trim().slice(0, MAX_CLEAN_TEXT_CHARS);
    const words = countWords(txt);
    const quality = scoreWebContentQuality(txt, { engine: 'plain_text_fetcher' });
    return {
      status: txt ? 'extracted' : 'partial',
      provider: 'plain_text_fetcher',
      title: extractDomain(resp.finalUrl),
      author: null,
      site_name: extractDomain(resp.finalUrl),
      canonical_url: sanitizeAndNormalizeUrl(resp.finalUrl),
      published_at: null,
      language: null,
      excerpt: makeExcerpt(txt),
      clean_text: txt,
      word_count: words,
      reading_time_min: estimateReadingMin(words),
      structure_json: { ...emptyStructure(), quality },
      links_json: [],
      media_refs_json: [],
      social_meta_json: null,
      provenance_json: { clean_text: 'http_body_text' },
      http_status: resp.status,
      final_url: resp.finalUrl,
      cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
      cached_until: checkedAt + WEB_EXTRACT_CACHE_TTL_S,
      extracted_at: checkedAt,
      last_checked_at: checkedAt,
      last_error: null,
      preserved_previous: false,
    };
  }

  if (!ct.includes('text/html') && !ct.includes('application/xhtml+xml') && !resp.body.trim().startsWith('<')) {
    return buildPreservedFallback(
      prev,
      'unavailable',
      'html_article_parser',
      resp.status,
      resp.finalUrl,
      `Unsupported content type for webpage extraction: ${ct || 'unknown'}.`,
      checkedAt
    );
  }

  const challenge = detectBotChallengeOrLoginWall(resp.body, resp.finalUrl);
  const shellEarly = !challenge.blocked ? isBlockedOrShellContent(resp.body, undefined, resp.finalUrl) : null;
  if (challenge.blocked || shellEarly?.blocked) {
    const reason = challenge.reason || shellEarly?.reason || 'Bot challenge or blocked shell detected';
    const fb = await tryCloudFallbackWeb(
      urlStr,
      platform,
      checkedAt,
      challenge.blocked ? 'bot_challenge' : 'shell_blocked',
      reason
    );
    if (fb.payload) return fb.payload;
    const baseNote = challenge.reason || shellEarly?.reason || 'Site returned a bot-protection / CAPTCHA page.';
    return buildPreservedFallback(
      prev,
      'unavailable',
      'html_article_parser',
      resp.status,
      resp.finalUrl,
      `${baseNote} | ${fb.diagnostics}`,
      checkedAt
    );
  }

  const meta = extractHtmlMetadata(resp.body, resp.finalUrl);
  const ld = extractJsonLdArticle(resp.body);
  const ldRich = extractJsonLdStructuredData(resp.body, resp.finalUrl);
  const authorMeta = extractMetaContent(resp.body, ['author', 'article:author', 'twitter:creator']);
  const pubMeta = extractMetaContent(resp.body, ['article:published_time', 'og:published_time', 'date', 'pubdate', 'dc.date']);
  const timeMatch = /<time\b[^>]*datetime=["']([^"']+)["']/i.exec(resp.body);
  const lang = extractHtmlLang(resp.body);
  const parsed = extractStructuredWebContent(resp.body, resp.finalUrl);
  const dom = extractDomain(resp.finalUrl) || '';

  // 1) Structured Amazon Product extraction (JSON-LD + targeted DOM selectors via linkedom)
  const amazonStructured = extractAmazonProductStructured(resp.body, resp.finalUrl);
  if (amazonStructured && countWords(amazonStructured.clean_text) >= 12) {
    const p = amazonStructured.product;
    const title = p.title || meta.official_title || ld.headline || ldRich.title || null;
    const author = p.brand_or_author || authorMeta.value || ld.author || ldRich.author || ldRich.brand || null;
    const publishedAt = pubMeta.value || ld.published_at || ldRich.published_at || (timeMatch ? timeMatch[1].trim().slice(0, 64) : null);
    const canonical = sanitizeAndNormalizeUrl(meta.canonical_url || resp.finalUrl);
    const siteName = meta.site_name || (dom.includes('amazon.') ? 'Amazon' : extractDomain(resp.finalUrl));
    const mediaRefs = [...parsed.media_refs];
    const heroImg = p.image_url || meta.preview_image || ldRich.image;
    if (heroImg && !mediaRefs.some((m) => m.url === heroImg) && mediaRefs.length < MAX_MEDIA_REFS) {
      mediaRefs.unshift({ url: heroImg, type: 'image', alt: title || 'Product image' });
    }
    const wordCount = countWords(amazonStructured.clean_text);
    const quality = scoreWebContentQuality(amazonStructured.clean_text, {
      engine: 'amazon_product_structured',
      boilerplate_removed_count: amazonStructured.boilerplate_removed_count,
      duplicate_lines_removed: amazonStructured.duplicate_lines_removed,
      link_density: 0,
      is_structured_product: true,
    });
    const provenance: Record<string, string> = {
      clean_text: 'amazon_product_structured:json_ld+linkedom',
      ...amazonStructured.provenance,
    };
    if (title) provenance.title = amazonStructured.provenance['product.title'] || (meta.official_title ? 'html_meta.title/og:title' : 'json_ld.name');
    if (author) provenance.author = amazonStructured.provenance['product.brand_or_author'] || authorMeta.key || 'json_ld.brand';
    if (publishedAt) provenance.published_at = pubMeta.key || (ld.published_at || ldRich.published_at ? 'json_ld.datePublished' : 'html_time.datetime');
    if (siteName) provenance.site_name = meta.site_name ? 'meta:og:site_name' : 'url_domain';
    if (lang) provenance.language = 'html.lang';
    if (canonical) provenance.canonical_url = meta.canonical_url ? 'link:canonical' : 'http_final_url';

    const amzManifest = mergeMediaManifests(
      extractMediaManifestFromHtml(resp.body, resp.finalUrl, {
        contentType: ct,
        extraImageUrls: mediaRefs.filter((m) => m.type === 'image').map((m) => m.url),
      })
    );

    return {
      status: wordCount >= 15 ? 'extracted' : 'partial',
      provider: 'amazon_product_structured',
      title,
      author,
      site_name: siteName,
      canonical_url: canonical,
      published_at: publishedAt,
      language: lang,
      excerpt: makeExcerpt(p.description || p.bullet_points[0] || meta.description || amazonStructured.clean_text),
      clean_text: amazonStructured.clean_text,
      word_count: wordCount,
      reading_time_min: estimateReadingMin(wordCount),
      structure_json: {
        headings: amazonStructured.headings,
        paragraph_count: amazonStructured.clean_text.split(/\n{2,}/).filter(Boolean).length,
        list_item_count: amazonStructured.list_item_count,
        code_block_count: 0,
        table_count: amazonStructured.table_count,
        quality,
        product: p,
        media_manifest: amzManifest,
      },
      links_json: parsed.links,
      media_refs_json: mediaRefs,
      social_meta_json: null,
      provenance_json: provenance,
      http_status: resp.status,
      final_url: resp.finalUrl,
      cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
      cached_until: checkedAt + WEB_EXTRACT_CACHE_TTL_S,
      extracted_at: checkedAt,
      last_checked_at: checkedAt,
      last_error: null,
      preserved_previous: false,
      mediaManifest: amzManifest,
    };
  }

  // 2) General multi-engine extraction cascade:
  //    a) Trafilatura (Apache-2.0, local Python bridge)
  //    b) Mozilla Readability + linkedom (local Node DOM parser)
  //    c) Legacy cleaned HTML parser (baseline fallback)
  type Candidate = {
    engine: 'trafilatura' | 'readability+linkedom' | 'html_article_parser';
    text: string;
    textSource: string;
    quality: WebContentQuality;
  };
  const candidates: Candidate[] = [];

  const traf = trafilaturaFn
    ? await trafilaturaFn({ html: resp.body, url: resp.finalUrl, favor_precision: true, include_tables: true })
    : null;
  if (traf?.ok && traf.text && traf.text.trim()) {
    const trafCleaned = removeBoilerplateBlocks(traf.text);
    const trafQuality = scoreWebContentQuality(trafCleaned.text, {
      engine: 'trafilatura',
      boilerplate_removed_count: trafCleaned.boilerplate_removed_count,
      duplicate_lines_removed: trafCleaned.duplicate_lines_removed,
    });
    candidates.push({
      engine: 'trafilatura',
      text: trafCleaned.text,
      textSource: `trafilatura:${traf.version || '2.x'}:bare_extraction`,
      quality: trafQuality,
    });
  }

  const readability = extractWithReadability(resp.body, resp.finalUrl);
  if (readability && readability.text) {
    const readQuality = scoreWebContentQuality(readability.text, {
      engine: 'readability+linkedom',
      boilerplate_removed_count: readability.boilerplate_removed_count,
      duplicate_lines_removed: readability.duplicate_lines_removed,
      link_density: readability.linkDensity,
    });
    candidates.push({
      engine: 'readability+linkedom',
      text: readability.text,
      textSource: 'readability+linkedom:parse',
      quality: readQuality,
    });
  }

  const legacyQuality = scoreWebContentQuality(parsed.clean_text, {
    engine: 'html_article_parser',
    link_density: estimateHtmlLinkDensity(resp.body),
  });
  candidates.push({
    engine: 'html_article_parser',
    text: parsed.clean_text,
    textSource: parsed.region_source,
    quality: legacyQuality,
  });

  // Deterministic quality-first selection with precision tie-break:
  // Trafilatura (+4) > Readability+linkedom (+2) > html_article_parser (+0)
  const engineBonus = (e: Candidate['engine']) => (e === 'trafilatura' ? 4 : e === 'readability+linkedom' ? 2 : 0);
  const viable = candidates.filter((c) => c.quality.word_count >= 15);
  const pool = viable.length > 0 ? viable : candidates;
  const best = [...pool].sort((a, b) => (b.quality.score + engineBonus(b.engine)) - (a.quality.score + engineBonus(a.engine)))[0];

  const candidateSummary: WebQualityCandidate[] = candidates.map((c) => ({
    engine: c.engine,
    word_count: c.quality.word_count,
    score: c.quality.score,
    tier: c.quality.tier,
    unique_word_ratio: c.quality.unique_word_ratio,
    boilerplate_ratio: c.quality.boilerplate_ratio,
    duplicate_line_ratio: c.quality.duplicate_line_ratio,
  }));

  // Resolve metadata with strict provenance priority (explicit page meta/JSON-LD beats inferred heuristics)
  const title =
    meta.official_title ||
    ld.headline ||
    ldRich.title ||
    (traf?.ok ? traf.title || null : null) ||
    readability?.title ||
    parsed.structure.headings.find((h) => h.level === 1)?.text ||
    null;
  const author =
    authorMeta.value ||
    ld.author ||
    ldRich.author ||
    ldRich.brand ||
    (traf?.ok ? traf.author || null : null) ||
    readability?.byline ||
    null;
  const publishedAt =
    pubMeta.value ||
    ld.published_at ||
    ldRich.published_at ||
    (timeMatch ? timeMatch[1].trim().slice(0, 64) : null) ||
    (traf?.ok ? traf.date || null : null);
  const canonical = sanitizeAndNormalizeUrl(meta.canonical_url || resp.finalUrl);
  const siteName =
    meta.site_name ||
    (traf?.ok ? traf.sitename || null : null) ||
    readability?.siteName ||
    (dom.includes('amazon.') ? 'Amazon' : extractDomain(resp.finalUrl));
  const resolvedLang = lang || (traf?.ok ? traf.language || null : null) || readability?.lang || null;

  // Add og:image / JSON-LD / trafilatura image to media_refs if missing
  const mediaRefs = [...parsed.media_refs];
  const heroImg = meta.preview_image || ldRich.image || (traf?.ok ? sanitizeAndNormalizeUrl(traf.image, resp.finalUrl) : null);
  if (heroImg && !mediaRefs.some((m) => m.url === heroImg) && mediaRefs.length < MAX_MEDIA_REFS) {
    mediaRefs.unshift({ url: heroImg, type: 'image', alt: title || 'Preview image' });
  }

  // Build honest clean_text: fall back to public OG/JSON-LD metadata for JS-rendered SPAs (e.g., Threads)
  let finalText = best.text;
  let textSource = best.textSource;
  let providerName: string = best.engine;
  let finalQuality: WebContentQuality = { ...best.quality, candidates: candidateSummary };
  let usedMetaFallback = false;

  if (countWords(finalText) < 15) {
    const metaLines: string[] = [];
    if (title) metaLines.push(title);
    const desc = meta.description || ldRich.description || (traf?.ok ? traf.description : null);
    if (desc && desc !== title) metaLines.push(desc);
    if (ldRich.price) metaLines.push(`Price: ${ldRich.currency ? `${ldRich.currency} ` : ''}${ldRich.price}`);
    const metaCombined = metaLines.join('\n\n').trim();
    if (countWords(metaCombined) > countWords(finalText)) {
      finalText = metaCombined.slice(0, MAX_CLEAN_TEXT_CHARS);
      textSource = meta.description ? 'meta:og:description|description' : 'json_ld:description';
      providerName = 'html_meta_fallback';
      usedMetaFallback = true;
      const metaQual = scoreWebContentQuality(finalText, { engine: 'html_meta_fallback' });
      const cappedScore = Math.min(metaQual.score, 62);
      finalQuality = {
        ...metaQual,
        score: cappedScore,
        tier: metaQual.word_count < 15 ? 'minimal' : cappedScore >= 52 ? 'medium' : 'low',
        reasons: [...metaQual.reasons, 'Metadata-only fallback (main body unavailable / JS-rendered).'],
        candidates: candidateSummary,
      };
    }
  }

  const provenance: Record<string, string> = { clean_text: textSource };
  if (title) {
    provenance.title = meta.official_title
      ? 'html_meta.title/og:title'
      : ld.headline
        ? 'json_ld.headline'
        : ldRich.title
          ? (ldRich.source_key || 'json_ld.name')
          : traf?.ok && traf.title
            ? 'trafilatura.title'
            : readability?.title
              ? 'readability.title'
              : 'heading_h1';
  }
  if (author) {
    provenance.author =
      authorMeta.key ||
      (ld.author
        ? 'json_ld.author'
        : ldRich.brand
          ? 'json_ld.brand'
          : traf?.ok && traf.author
            ? 'trafilatura.author'
            : 'readability.byline');
  }
  if (publishedAt) {
    provenance.published_at =
      pubMeta.key ||
      (ld.published_at || ldRich.published_at
        ? 'json_ld.datePublished'
        : timeMatch
          ? 'html_time.datetime'
          : 'trafilatura.date');
  }
  if (siteName) {
    provenance.site_name = meta.site_name
      ? 'meta:og:site_name'
      : traf?.ok && traf.sitename
        ? 'trafilatura.sitename'
        : readability?.siteName
          ? 'readability.siteName'
          : 'url_domain';
  }
  if (resolvedLang) provenance.language = lang ? 'html.lang' : traf?.ok && traf.language ? 'trafilatura.language' : 'readability.lang';
  if (canonical) provenance.canonical_url = meta.canonical_url ? 'link:canonical' : 'http_final_url';
  if (traf?.ok && !traf.empty && providerName !== 'trafilatura') {
    provenance.trafilatura_evaluated = `trafilatura:${traf.version || '2.x'}`;
  } else if (traf && traf.available === false) {
    provenance.trafilatura_status = 'unavailable_fallback_used';
  }

  const wordCount = countWords(finalText);
  const redditSoftWall = isRedditSoftLoginWall(`${resp.body.slice(0, 12000)}\n${finalText}`, wordCount, title);
  const shellLate = isBlockedOrShellContent(
    `${resp.body.slice(0, 12000)}\n${finalText}`,
    title || undefined,
    resp.finalUrl,
    { ogTitle: meta.official_title, ogDescription: meta.description, mediaCount: mediaRefs.length }
  );
  let fallbackDiag: string | null = null;
  if (wordCount < 40 || redditSoftWall || shellLate.blocked) {
    const fb = await tryCloudFallbackWeb(
      urlStr,
      platform,
      checkedAt,
      redditSoftWall ? 'reddit_login_wall' : shellLate.blocked ? 'shell_blocked' : 'empty_js_shell',
      redditSoftWall
        ? `Reddit soft login wall detected (${wordCount} words)`
        : shellLate.blocked
          ? (shellLate.reason || 'Blocked shell detected')
          : `Direct HTML yielded only ${wordCount} words`
    );
    if (fb.payload && (fb.payload.word_count > wordCount || redditSoftWall || shellLate.blocked)) {
      return fb.payload;
    }
    fallbackDiag = fb.diagnostics;
  }
  const status: WebExtractionStatus = wordCount >= 15 ? (usedMetaFallback ? 'partial' : 'extracted') : (title || finalText) ? 'partial' : 'unavailable';

  const pageManifest = mergeMediaManifests(
    extractMediaManifestFromHtml(resp.body, resp.finalUrl, {
      contentType: ct,
      extraImageUrls: mediaRefs.filter((m) => m.type === 'image').map((m) => m.url),
      extraVideoUrls: mediaRefs.filter((m) => m.type === 'video').map((m) => m.url),
    })
  );

  const baseLastError = status === 'partial'
    ? (usedMetaFallback
      ? 'Page appears JS-rendered or minimal; extracted public OpenGraph/JSON-LD metadata only. Use manual content import for full text.'
      : 'Very little readable body text found (page may be JS-rendered or minimal).')
    : status === 'unavailable'
      ? 'No readable public text or metadata found (page may be JS-rendered or login-walled).'
      : null;

  return {
    status,
    provider: providerName,
    title,
    author,
    site_name: siteName,
    canonical_url: canonical,
    published_at: publishedAt,
    language: resolvedLang,
    excerpt: makeExcerpt(meta.description || ldRich.description || readability?.excerpt || finalText),
    clean_text: finalText,
    word_count: wordCount,
    reading_time_min: estimateReadingMin(wordCount),
    structure_json: {
      ...parsed.structure,
      quality: finalQuality,
      media_manifest: pageManifest,
    },
    links_json: parsed.links,
    media_refs_json: mediaRefs,
    social_meta_json: dom.includes('threads.') ? {
      platform: 'threads',
      handle: author,
      subreddit: null,
      score: null,
      num_comments: null,
      external_link: null,
      comments: [],
    } : null,
    provenance_json: provenance,
    http_status: resp.status,
    final_url: resp.finalUrl,
    cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
    cached_until: checkedAt + WEB_EXTRACT_CACHE_TTL_S,
    extracted_at: checkedAt,
    last_checked_at: checkedAt,
    last_error: baseLastError
      ? (fallbackDiag ? `${baseLastError} | ${fallbackDiag}` : baseLastError)
      : null,
    preserved_previous: false,
    mediaManifest: pageManifest,
  };
}

export async function extractWebOrSocialContent(
  source: SourceForWebLab,
  opts: { previous: PreviousWebExtraction | null; force?: boolean; signal?: AbortSignal; trafilatura?: TrafilaturaExtractFn }
): Promise<{ payload: WebExtractionPayload; cached: boolean }> {
  const checkedAt = Math.floor(Date.now() / 1000);
  const prev = opts.previous;

  // Preserve manually imported content unless explicitly forced
  if (!opts.force && prev && prev.provider === 'manual_import' && (prev.clean_text || prev.title)) {
    return {
      cached: true,
      payload: {
        status: prev.status,
        provider: prev.provider,
        title: prev.title,
        author: prev.author,
        site_name: prev.site_name,
        canonical_url: prev.canonical_url,
        published_at: prev.published_at,
        language: prev.language,
        excerpt: prev.excerpt,
        clean_text: prev.clean_text,
        word_count: prev.word_count,
        reading_time_min: prev.reading_time_min,
        structure_json: prev.structure,
        links_json: prev.links,
        media_refs_json: prev.media_refs,
        social_meta_json: prev.social_meta,
        provenance_json: prev.provenance,
        http_status: prev.http_status,
        final_url: prev.final_url,
        cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
        cached_until: prev.cached_until,
        extracted_at: prev.extracted_at,
        last_checked_at: checkedAt,
        last_error: prev.last_error,
        preserved_previous: false,
      },
    };
  }

  // Return cached success when fresh and not forced
  if (
    !opts.force &&
    prev &&
    prev.cached_until &&
    prev.cached_until > checkedAt &&
    (prev.status === 'extracted' || prev.status === 'partial')
  ) {
    return {
      cached: true,
      payload: {
        status: prev.status,
        provider: prev.provider,
        title: prev.title,
        author: prev.author,
        site_name: prev.site_name,
        canonical_url: prev.canonical_url,
        published_at: prev.published_at,
        language: prev.language,
        excerpt: prev.excerpt,
        clean_text: prev.clean_text,
        word_count: prev.word_count,
        reading_time_min: prev.reading_time_min,
        structure_json: prev.structure,
        links_json: prev.links,
        media_refs_json: prev.media_refs,
        social_meta_json: prev.social_meta,
        provenance_json: prev.provenance,
        http_status: prev.http_status,
        final_url: prev.final_url,
        cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
        cached_until: prev.cached_until,
        extracted_at: prev.extracted_at,
        last_checked_at: checkedAt,
        last_error: prev.last_error,
        preserved_previous: false,
      },
    };
  }

  if (!ELIGIBLE_WEB_TYPES.has(source.source_type)) {
    return {
      cached: false,
      payload: buildPreservedFallback(
        prev,
        'unavailable',
        null,
        null,
        source.normalized_url || source.original_input,
        `Source type "${source.source_type}" is not a webpage or social post (repositories are handled in Stage 1G).`,
        checkedAt
      ),
    };
  }

  const targetUrl = source.normalized_url || source.original_input;
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return {
      cached: false,
      payload: buildPreservedFallback(
        prev,
        'unavailable',
        null,
        null,
        targetUrl || null,
        'No valid HTTP/HTTPS URL available for content extraction.',
        checkedAt
      ),
    };
  }

  // Instagram library fast path when linked locally
  if (source.platform === 'instagram' && source.linked_shortcode && (source.ig_caption || source.ig_author)) {
    const caption = (source.ig_caption || '').trim();
    const links: WebExtractedLink[] = [];
    for (const m of caption.match(/https?:\/\/[^\s<>'")\]]+/gi) || []) {
      const n = sanitizeAndNormalizeUrl(m);
      if (n && !links.some((l) => l.url === n)) {
        links.push({ url: n, text: extractDomain(n) || n, kind: classifyLinkKind(n, 'instagram.com') });
      }
    }
    const wordCount = countWords(caption);
    return {
      cached: false,
      payload: {
        status: caption ? 'extracted' : 'partial',
        provider: 'instagram_library',
        title: source.ig_author ? `Instagram post by @${source.ig_author}` : 'Instagram post',
        author: source.ig_author_name || (source.ig_author ? `@${source.ig_author}` : null),
        site_name: 'Instagram',
        canonical_url: sanitizeAndNormalizeUrl(source.ig_permalink || targetUrl),
        published_at: source.ig_published_at ? new Date(source.ig_published_at * 1000).toISOString() : null,
        language: null,
        excerpt: makeExcerpt(caption),
        clean_text: caption,
        word_count: wordCount,
        reading_time_min: estimateReadingMin(wordCount),
        structure_json: {
          headings: [],
          paragraph_count: caption ? caption.split(/\n+/).length : 0,
          list_item_count: 0,
          code_block_count: 0,
          table_count: 0,
        },
        links_json: links,
        media_refs_json: [],
        social_meta_json: {
          platform: 'instagram',
          handle: source.ig_author ? `@${source.ig_author}` : null,
          subreddit: null,
          score: null,
          num_comments: null,
          external_link: links[0]?.url || null,
          comments: [],
        },
        provenance_json: {
          clean_text: 'local_sqlite.item.caption',
          author: 'local_sqlite.item.author',
          published_at: 'local_sqlite.item.published_at',
        },
        http_status: null,
        final_url: source.ig_permalink || targetUrl,
        cache_ttl_seconds: WEB_EXTRACT_CACHE_TTL_S,
        cached_until: checkedAt + WEB_EXTRACT_CACHE_TTL_S,
        extracted_at: checkedAt,
        last_checked_at: checkedAt,
        last_error: null,
        preserved_previous: false,
      },
    };
  }

  if (source.platform === 'reddit') {
    const payload = await extractRedditContent(targetUrl, prev, checkedAt, opts.signal);
    return { cached: false, payload };
  }

  if (source.platform === 'x') {
    const payload = await extractXOembedContent(targetUrl, prev, checkedAt, opts.signal);
    return { cached: false, payload };
  }

  const payload = await extractWebpageContent(targetUrl, prev, checkedAt, opts.signal, opts.trafilatura, source.platform);
  return { cached: false, payload };
}
