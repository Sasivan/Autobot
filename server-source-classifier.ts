import net from 'node:net';
import path from 'node:path';

export type SourceType =
  | 'video'
  | 'social_post'
  | 'social_profile'
  | 'website'
  | 'article'
  | 'repository'
  | 'image'
  | 'document'
  | 'audio'
  | 'other';

export type SourceSupportStatus = 'supported' | 'limited' | 'unsupported';

export interface SourceCapabilities {
  supports_metadata: boolean;
  supports_media: boolean;
  supports_web_extract: boolean;
  supports_repo_extract: boolean;
  supports_doc_extract: boolean;
  supports_ocr: boolean;
  supports_transcription: boolean;
}

export interface ClassifiedSource {
  canonical_key: string;
  original_input: string;
  platform: string;
  source_type: SourceType;
  normalized_url: string | null;
  canonical_url_hint: string | null;
  classification_method: string;
  confidence: number;
  uncertainty_note: string | null;
  support_status: SourceSupportStatus;
  is_supported: boolean;
  capabilities: SourceCapabilities;
  source_meta: Record<string, unknown>;
  tracking_params_removed: string[];
}

export type ClassifyUrlResult =
  | { ok: true; result: ClassifiedSource }
  | { ok: false; error: string; code: string };

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igsh',
  'igshid',
  'ig_rid',
  'ref',
  'ref_src',
  'ref_url',
  'ref_campaign',
  'referrer',
  'si',
  'spm',
  's',
  'share_id',
  'share_token',
  'context',
  'rdt',
  'trk',
  'scid',
  'feature',
]);

const DOC_EXTS = new Set(['.pdf', '.doc', '.docx', '.xlsx', '.pptx', '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.rtf', '.epub']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv']);
const UNSUPPORTED_EXTS = new Set(['.exe', '.msi', '.zip', '.rar', '.7z', '.tar', '.gz', '.dmg', '.apk', '.iso', '.bat', '.sh']);

const INSTAGRAM_RESERVED = new Set(['explore', 'accounts', 'direct', 'about', 'developer', 'legal', 'p', 'reel', 'reels', 'tv', 'stories', 'tags']);
const X_RESERVED = new Set(['home', 'explore', 'search', 'settings', 'messages', 'notifications', 'i', 'compose', 'hashtag', 'login', 'signup', 'tos', 'privacy']);
const GITHUB_RESERVED = new Set([
  'features', 'topics', 'explore', 'settings', 'marketplace', 'sponsors', 'orgs', 'pricing', 'about',
  'login', 'signup', 'search', 'notifications', 'collections', 'events', 'enterprise', 'security',
  'new', 'issues', 'pulls', 'stars', 'trending',
]);
const GITLAB_RESERVED = new Set(['explore', 'users', 'groups', 'dashboard', 'search', 'help', 'pricing', 'about', 'gitlab-org']);

const BASE_CAPABILITIES: SourceCapabilities = {
  supports_metadata: false,
  supports_media: false,
  supports_web_extract: false,
  supports_repo_extract: false,
  supports_doc_extract: false,
  supports_ocr: false,
  supports_transcription: false,
};

function caps(overrides: Partial<SourceCapabilities>): SourceCapabilities {
  return { ...BASE_CAPABILITIES, ...overrides };
}

function matchesDomain(host: string, base: string): boolean {
  return host === base || host.endsWith(`.${base}`);
}

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function stripTrackingParams(
  searchParams: URLSearchParams,
  keepKeys?: Set<string>
): { clean: URLSearchParams; removed: string[] } {
  const clean = new URLSearchParams();
  const removed: string[] = [];
  const entries = Array.from(searchParams.entries()).sort(([a], [b]) => a.localeCompare(b));
  for (const [k, v] of entries) {
    const lower = k.toLowerCase();
    if (keepKeys) {
      if (keepKeys.has(lower)) {
        clean.append(k, v);
      } else {
        removed.push(k);
      }
      continue;
    }
    if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
      removed.push(k);
    } else {
      clean.append(k, v);
    }
  }
  return { clean, removed };
}

function formatNormalizedUrl(
  protocol: 'http:' | 'https:',
  host: string,
  pathname: string,
  params: URLSearchParams,
  port = ''
): string {
  let cleanPath = pathname.replace(/\/{2,}/g, '/') || '/';
  if (cleanPath.length > 1 && cleanPath.endsWith('/')) {
    cleanPath = cleanPath.slice(0, -1);
  }
  const qs = params.toString();
  const portSuffix = port && !((protocol === 'http:' && port === '80') || (protocol === 'https:' && port === '443')) ? `:${port}` : '';
  return `${protocol}//${host}${portSuffix}${cleanPath}${qs ? `?${qs}` : ''}`;
}

function normalizeHost(rawHost: string): string {
  return rawHost.toLowerCase().replace(/\.$/, '');
}

function stripWwwPrefix(host: string): string {
  if (host.startsWith('www.')) return host.slice(4);
  return host;
}

function stripKnownSubdomains(host: string): string {
  return host.replace(/^(www|m|mobile|old|np|new|amp)\./, '');
}

/**
 * Pure deterministic Stage 1B URL classifier and normalizer.
 * Zero network calls, zero AI/API calls, zero content scraping.
 */
export function classifyUrlInput(rawInput: unknown): ClassifyUrlResult {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'URL must be a text string.', code: 'invalid_url' };
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter an HTTP or HTTPS URL to classify.', code: 'empty_url' };
  }
  if (trimmed.length > 4000 || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    return { ok: false, error: 'Enter a single valid HTTP or HTTPS URL without spaces.', code: 'invalid_url' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid absolute URL starting with https:// or http://.', code: 'invalid_url' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Unsupported URL scheme (${parsed.protocol}). Only http:// and https:// URLs can be classified.`,
      code: 'unsupported_scheme',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'URLs with embedded username/password credentials are not permitted.',
      code: 'credentials_not_allowed',
    };
  }

  const rawHost = normalizeHost(parsed.hostname);
  if (!rawHost || (!net.isIP(rawHost) && !rawHost.includes('.'))) {
    return { ok: false, error: 'URL hostname must be a valid public domain.', code: 'invalid_url' };
  }

  const segments = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map(safeDecodeSegment);
  const pathLower = parsed.pathname.toLowerCase();
  const baseExt = path.extname(segments[segments.length - 1] || '').toLowerCase();
  const genericHost = stripWwwPrefix(rawHost);

  // 1. Instagram (strict hostname check)
  if (matchesDomain(rawHost, 'instagram.com') || matchesDomain(rawHost, 'instagr.am')) {
    const { clean, removed } = stripTrackingParams(parsed.searchParams, new Set());
    if ((segments[0] === 'reel' || segments[0] === 'reels') && segments[1] && /^[A-Za-z0-9_-]{5,40}$/.test(segments[1])) {
      const sc = segments[1];
      const norm = formatNormalizedUrl('https:', 'instagram.com', `/reel/${sc}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `instagram:reel:${sc}`,
          original_input: trimmed,
          platform: 'instagram',
          source_type: 'video',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:instagram_reel',
          confidence: 0.99,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({
            supports_metadata: true,
            supports_media: true,
            supports_ocr: true,
            supports_transcription: true,
          }),
          source_meta: { kind: 'reel', shortcode: sc, original_host: rawHost },
          tracking_params_removed: removed,
        },
      };
    }
    if (segments[0] === 'p' && segments[1] && /^[A-Za-z0-9_-]{5,40}$/.test(segments[1])) {
      const sc = segments[1];
      const norm = formatNormalizedUrl('https:', 'instagram.com', `/p/${sc}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `instagram:post:${sc}`,
          original_input: trimmed,
          platform: 'instagram',
          source_type: 'social_post',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:instagram_post',
          confidence: 0.97,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({
            supports_metadata: true,
            supports_media: true,
            supports_ocr: true,
            supports_transcription: true,
          }),
          source_meta: { kind: 'post', shortcode: sc, original_host: rawHost },
          tracking_params_removed: removed,
        },
      };
    }
    if (segments[0] === 'tv' && segments[1] && /^[A-Za-z0-9_-]{5,40}$/.test(segments[1])) {
      const sc = segments[1];
      const norm = formatNormalizedUrl('https:', 'instagram.com', `/tv/${sc}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `instagram:tv:${sc}`,
          original_input: trimmed,
          platform: 'instagram',
          source_type: 'video',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:instagram_tv',
          confidence: 0.95,
          uncertainty_note: 'Legacy Instagram TV URL; availability may vary.',
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true, supports_media: true, supports_ocr: true, supports_transcription: true }),
          source_meta: { kind: 'tv', shortcode: sc, original_host: rawHost },
          tracking_params_removed: removed,
        },
      };
    }
    if (segments[0] === 'stories' && segments[1]) {
      const norm = formatNormalizedUrl('https:', 'instagram.com', parsed.pathname, clean);
      return {
        ok: true,
        result: {
          canonical_key: `instagram:story:${segments[1].toLowerCase()}:${segments[2] || 'latest'}`,
          original_input: trimmed,
          platform: 'instagram',
          source_type: 'social_post',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:instagram_story',
          confidence: 0.92,
          uncertainty_note: 'Instagram Stories expire quickly and may require authentication.',
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true }),
          source_meta: { kind: 'story', handle: segments[1], story_id: segments[2] || null },
          tracking_params_removed: removed,
        },
      };
    }
    if (segments.length === 1 && !INSTAGRAM_RESERVED.has(segments[0].toLowerCase()) && /^[A-Za-z0-9._]{1,40}$/.test(segments[0])) {
      const handle = segments[0];
      const norm = formatNormalizedUrl('https:', 'instagram.com', `/${handle}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `instagram:profile:${handle.toLowerCase()}`,
          original_input: trimmed,
          platform: 'instagram',
          source_type: 'social_profile',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:instagram_profile',
          confidence: 0.88,
          uncertainty_note: 'Profile URL identified; individual posts are not fetched in Stage 1B.',
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true }),
          source_meta: { kind: 'profile', handle },
          tracking_params_removed: removed,
        },
      };
    }
    const norm = formatNormalizedUrl('https:', 'instagram.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'instagram',
        source_type: 'website',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:instagram_other',
        confidence: 0.72,
        uncertainty_note: 'General Instagram page URL (not a specific reel, post, or profile).',
        support_status: 'limited',
        is_supported: true,
        capabilities: caps({ supports_metadata: true }),
        source_meta: { kind: 'other', original_host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // 2. Reddit (strict hostname check)
  if (matchesDomain(rawHost, 'reddit.com') || rawHost === 'redd.it') {
    const { clean, removed } = stripTrackingParams(parsed.searchParams, new Set());
    if (rawHost === 'redd.it' && segments[0] && /^[A-Za-z0-9]{4,16}$/.test(segments[0])) {
      const postId = segments[0].toLowerCase();
      const norm = formatNormalizedUrl('https:', 'reddit.com', `/comments/${postId}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `reddit:post:${postId}`,
          original_input: trimmed,
          platform: 'reddit',
          source_type: 'social_post',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:reddit_shortlink',
          confidence: 0.96,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
          source_meta: { kind: 'post', post_id: postId, original_host: rawHost },
          tracking_params_removed: removed,
        },
      };
    }
    const rPostMatch = parsed.pathname.match(/^\/r\/([A-Za-z0-9_]+)\/comments\/([A-Za-z0-9]+)(?:\/([^/]+))?/i);
    if (rPostMatch) {
      const subreddit = rPostMatch[1];
      const postId = rPostMatch[2].toLowerCase();
      const slug = rPostMatch[3] ? `/${rPostMatch[3]}` : '';
      const norm = formatNormalizedUrl('https:', 'reddit.com', `/r/${subreddit}/comments/${postId}${slug}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `reddit:post:${postId}`,
          original_input: trimmed,
          platform: 'reddit',
          source_type: 'social_post',
          normalized_url: norm,
          canonical_url_hint: `https://reddit.com/r/${subreddit}/comments/${postId}`,
          classification_method: 'rule:reddit_post',
          confidence: 0.98,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
          source_meta: { kind: 'post', subreddit, post_id: postId, slug: rPostMatch[3] || null },
          tracking_params_removed: removed,
        },
      };
    }
    const shortCommentsMatch = parsed.pathname.match(/^\/comments\/([A-Za-z0-9]+)/i);
    if (shortCommentsMatch) {
      const postId = shortCommentsMatch[1].toLowerCase();
      const norm = formatNormalizedUrl('https:', 'reddit.com', `/comments/${postId}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `reddit:post:${postId}`,
          original_input: trimmed,
          platform: 'reddit',
          source_type: 'social_post',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:reddit_post',
          confidence: 0.96,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
          source_meta: { kind: 'post', post_id: postId },
          tracking_params_removed: removed,
        },
      };
    }
    if ((segments[0] === 'r') && segments[1] && segments.length <= 2) {
      const sub = segments[1];
      const norm = formatNormalizedUrl('https:', 'reddit.com', `/r/${sub}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `reddit:subreddit:${sub.toLowerCase()}`,
          original_input: trimmed,
          platform: 'reddit',
          source_type: 'website',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:reddit_subreddit',
          confidence: 0.92,
          uncertainty_note: 'Subreddit feed URL rather than an individual thread.',
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true, supports_web_extract: true }),
          source_meta: { kind: 'subreddit', subreddit: sub },
          tracking_params_removed: removed,
        },
      };
    }
    if ((segments[0] === 'user' || segments[0] === 'u') && segments[1]) {
      const handle = segments[1];
      const norm = formatNormalizedUrl('https:', 'reddit.com', `/user/${handle}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `reddit:user:${handle.toLowerCase()}`,
          original_input: trimmed,
          platform: 'reddit',
          source_type: 'social_profile',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:reddit_profile',
          confidence: 0.93,
          uncertainty_note: null,
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true }),
          source_meta: { kind: 'profile', handle },
          tracking_params_removed: removed,
        },
      };
    }
    const norm = formatNormalizedUrl('https:', 'reddit.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'reddit',
        source_type: 'website',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:reddit_other',
        confidence: 0.75,
        uncertainty_note: 'General Reddit URL.',
        support_status: 'limited',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_web_extract: true }),
        source_meta: { kind: 'other', original_host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // 3. X / Twitter (strict hostname check)
  if (matchesDomain(rawHost, 'x.com') || matchesDomain(rawHost, 'twitter.com')) {
    const { clean, removed } = stripTrackingParams(parsed.searchParams, new Set());
    const statusMatch = parsed.pathname.match(/^\/([A-Za-z0-9_]+)\/status(?:es)?\/(\d+)/i);
    if (statusMatch) {
      const handle = statusMatch[1];
      const postId = statusMatch[2];
      const norm = formatNormalizedUrl('https:', 'x.com', `/${handle}/status/${postId}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `x:post:${postId}`,
          original_input: trimmed,
          platform: 'x',
          source_type: 'social_post',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:x_post',
          confidence: 0.98,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true, supports_transcription: true }),
          source_meta: { kind: 'post', handle, post_id: postId, original_host: rawHost },
          tracking_params_removed: removed,
        },
      };
    }
    const webStatusMatch = parsed.pathname.match(/^\/i\/web\/status\/(\d+)/i);
    if (webStatusMatch) {
      const postId = webStatusMatch[1];
      const norm = formatNormalizedUrl('https:', 'x.com', `/i/web/status/${postId}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `x:post:${postId}`,
          original_input: trimmed,
          platform: 'x',
          source_type: 'social_post',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:x_post',
          confidence: 0.97,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true, supports_transcription: true }),
          source_meta: { kind: 'post', post_id: postId, original_host: rawHost },
          tracking_params_removed: removed,
        },
      };
    }
    if (segments.length === 1 && !X_RESERVED.has(segments[0].toLowerCase()) && /^[A-Za-z0-9_]{1,20}$/.test(segments[0])) {
      const handle = segments[0];
      const norm = formatNormalizedUrl('https:', 'x.com', `/${handle}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `x:profile:${handle.toLowerCase()}`,
          original_input: trimmed,
          platform: 'x',
          source_type: 'social_profile',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:x_profile',
          confidence: 0.88,
          uncertainty_note: 'Profile URL identified; timeline posts are not extracted in Stage 1B.',
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true }),
          source_meta: { kind: 'profile', handle, original_host: rawHost },
          tracking_params_removed: removed,
        },
      };
    }
    const norm = formatNormalizedUrl('https:', 'x.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'x',
        source_type: 'website',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:x_other',
        confidence: 0.7,
        uncertainty_note: 'General X/Twitter page URL.',
        support_status: 'limited',
        is_supported: true,
        capabilities: caps({ supports_metadata: true }),
        source_meta: { kind: 'other', original_host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // 4. YouTube (strict hostname check)
  if (matchesDomain(rawHost, 'youtube.com') || rawHost === 'youtu.be' || matchesDomain(rawHost, 'youtube-nocookie.com')) {
    const keepYt = new Set(['v', 't', 'list']);
    const { clean, removed } = stripTrackingParams(parsed.searchParams, keepYt);
    let videoId: string | null = null;
    let ytKind: string | null = null;

    if (rawHost === 'youtu.be' && segments[0] && /^[A-Za-z0-9_-]{6,20}$/.test(segments[0])) {
      videoId = segments[0];
      ytKind = 'video';
    } else if (segments[0] === 'watch' && parsed.searchParams.get('v')) {
      videoId = parsed.searchParams.get('v')!;
      ytKind = 'video';
    } else if ((segments[0] === 'shorts' || segments[0] === 'live' || segments[0] === 'embed') && segments[1]) {
      videoId = segments[1];
      ytKind = segments[0];
    }

    if (videoId && /^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      const ytParams = new URLSearchParams();
      ytParams.set('v', videoId);
      const tParam = parsed.searchParams.get('t');
      if (tParam) ytParams.set('t', tParam);
      const norm = formatNormalizedUrl('https:', 'youtube.com', '/watch', ytParams);
      const canonicalHint = `https://youtube.com/watch?v=${encodeURIComponent(videoId)}`;
      return {
        ok: true,
        result: {
          canonical_key: `youtube:video:${videoId}`,
          original_input: trimmed,
          platform: 'youtube',
          source_type: 'video',
          normalized_url: norm,
          canonical_url_hint: canonicalHint,
          classification_method: ytKind === 'shorts' ? 'rule:youtube_shorts' : 'rule:youtube_video',
          confidence: 0.99,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({
            supports_metadata: true,
            supports_media: true,
            supports_ocr: true,
            supports_transcription: true,
          }),
          source_meta: {
            kind: ytKind,
            video_id: videoId,
            timestamp: tParam || null,
            original_host: rawHost,
          },
          tracking_params_removed: removed,
        },
      };
    }

    if (segments[0] === 'playlist' && parsed.searchParams.get('list')) {
      const listId = parsed.searchParams.get('list')!;
      const pParams = new URLSearchParams();
      pParams.set('list', listId);
      const norm = formatNormalizedUrl('https:', 'youtube.com', '/playlist', pParams);
      return {
        ok: true,
        result: {
          canonical_key: `youtube:playlist:${listId}`,
          original_input: trimmed,
          platform: 'youtube',
          source_type: 'website',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:youtube_playlist',
          confidence: 0.9,
          uncertainty_note: 'Playlist URL rather than an individual video.',
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true }),
          source_meta: { kind: 'playlist', playlist_id: listId },
          tracking_params_removed: removed,
        },
      };
    }

    if (
      (segments[0]?.startsWith('@') && segments.length <= 2) ||
      ((segments[0] === 'channel' || segments[0] === 'c' || segments[0] === 'user') && segments[1])
    ) {
      const norm = formatNormalizedUrl('https:', 'youtube.com', parsed.pathname, new URLSearchParams());
      return {
        ok: true,
        result: {
          canonical_key: `youtube:channel:${segments.join('/').toLowerCase()}`,
          original_input: trimmed,
          platform: 'youtube',
          source_type: 'social_profile',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:youtube_channel',
          confidence: 0.9,
          uncertainty_note: 'Channel URL identified; individual videos are not fetched in Stage 1B.',
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true }),
          source_meta: { kind: 'channel', identifier: segments.slice(0, 2).join('/') },
          tracking_params_removed: removed,
        },
      };
    }

    const norm = formatNormalizedUrl('https:', 'youtube.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'youtube',
        source_type: 'website',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:youtube_other',
        confidence: 0.7,
        uncertainty_note: 'General YouTube page URL.',
        support_status: 'limited',
        is_supported: true,
        capabilities: caps({ supports_metadata: true }),
        source_meta: { kind: 'other', original_host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // 5. GitHub (strict hostname check)
  if (rawHost === 'github.com' || rawHost === 'www.github.com') {
    const { clean, removed } = stripTrackingParams(parsed.searchParams);
    if (segments.length >= 2 && !GITHUB_RESERVED.has(segments[0].toLowerCase())) {
      const owner = segments[0];
      const repo = segments[1].replace(/\.git$/i, '');
      const subKind = segments[2] || null;
      const isRootRepo = segments.length === 2;
      const normPath = isRootRepo ? `/${owner}/${repo}` : `/${owner}/${repo}/${segments.slice(2).join('/')}`;
      const norm = formatNormalizedUrl('https:', 'github.com', normPath, clean);
      const repoKey = `${owner.toLowerCase()}/${repo.toLowerCase()}`;
      const canonicalKey = isRootRepo
        ? `github:repo:${repoKey}`
        : `github:${subKind || 'path'}:${repoKey}:${segments.slice(2).join('/').toLowerCase()}`;
      return {
        ok: true,
        result: {
          canonical_key: canonicalKey,
          original_input: trimmed,
          platform: 'github',
          source_type: 'repository',
          normalized_url: norm,
          canonical_url_hint: `https://github.com/${owner}/${repo}`,
          classification_method: isRootRepo ? 'rule:github_repo' : 'rule:github_subpath',
          confidence: isRootRepo ? 0.99 : 0.95,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({
            supports_metadata: true,
            supports_repo_extract: true,
            supports_web_extract: true,
          }),
          source_meta: {
            kind: isRootRepo ? 'repo' : subKind || 'subpath',
            owner,
            repo,
            subpath: isRootRepo ? null : segments.slice(2).join('/'),
          },
          tracking_params_removed: removed,
        },
      };
    }
    if (segments.length === 1 && !GITHUB_RESERVED.has(segments[0].toLowerCase())) {
      const owner = segments[0];
      const norm = formatNormalizedUrl('https:', 'github.com', `/${owner}`, clean);
      return {
        ok: true,
        result: {
          canonical_key: `github:profile:${owner.toLowerCase()}`,
          original_input: trimmed,
          platform: 'github',
          source_type: 'social_profile',
          normalized_url: norm,
          canonical_url_hint: norm,
          classification_method: 'rule:github_profile',
          confidence: 0.88,
          uncertainty_note: 'GitHub user or organization profile (not a single repository).',
          support_status: 'limited',
          is_supported: true,
          capabilities: caps({ supports_metadata: true }),
          source_meta: { kind: 'profile', owner },
          tracking_params_removed: removed,
        },
      };
    }
    const norm = formatNormalizedUrl('https:', 'github.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'github',
        source_type: 'website',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:github_other',
        confidence: 0.72,
        uncertainty_note: 'GitHub platform page rather than a specific repository.',
        support_status: 'limited',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_web_extract: true }),
        source_meta: { kind: 'other' },
        tracking_params_removed: removed,
      },
    };
  }

  // 6. GitLab (strict hostname check)
  if (rawHost === 'gitlab.com' || rawHost === 'www.gitlab.com') {
    const { clean, removed } = stripTrackingParams(parsed.searchParams);
    if (segments.length >= 2 && !GITLAB_RESERVED.has(segments[0].toLowerCase())) {
      const dashIdx = segments.indexOf('-');
      const repoParts = dashIdx >= 2 ? segments.slice(0, dashIdx) : segments.slice(0, 2);
      const repoPath = repoParts.join('/').replace(/\.git$/i, '');
      const norm = formatNormalizedUrl('https:', 'gitlab.com', parsed.pathname.replace(/\.git$/i, ''), clean);
      return {
        ok: true,
        result: {
          canonical_key: `gitlab:repo:${repoPath.toLowerCase()}`,
          original_input: trimmed,
          platform: 'gitlab',
          source_type: 'repository',
          normalized_url: norm,
          canonical_url_hint: `https://gitlab.com/${repoPath}`,
          classification_method: 'rule:gitlab_repo',
          confidence: 0.94,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({ supports_metadata: true, supports_repo_extract: true, supports_web_extract: true }),
          source_meta: { kind: 'repo', repo_path: repoPath },
          tracking_params_removed: removed,
        },
      };
    }
  }

  // 7. arXiv papers
  if (matchesDomain(rawHost, 'arxiv.org')) {
    const { clean, removed } = stripTrackingParams(parsed.searchParams);
    const paperMatch = parsed.pathname.match(/^\/(abs|pdf|html)\/([0-9]+\.[0-9]+(?:v\d+)?|[a-z-]+\/\d+(?:v\d+)?)(?:\.pdf)?$/i);
    if (paperMatch) {
      const mode = paperMatch[1].toLowerCase();
      const paperId = paperMatch[2];
      const norm = formatNormalizedUrl('https:', 'arxiv.org', parsed.pathname, clean);
      return {
        ok: true,
        result: {
          canonical_key: `arxiv:paper:${paperId.toLowerCase()}`,
          original_input: trimmed,
          platform: 'arxiv',
          source_type: mode === 'pdf' ? 'document' : 'article',
          normalized_url: norm,
          canonical_url_hint: `https://arxiv.org/abs/${paperId}`,
          classification_method: 'rule:arxiv_paper',
          confidence: 0.98,
          uncertainty_note: null,
          support_status: 'supported',
          is_supported: true,
          capabilities: caps({
            supports_metadata: true,
            supports_doc_extract: mode === 'pdf',
            supports_web_extract: mode !== 'pdf',
          }),
          source_meta: { kind: mode, paper_id: paperId },
          tracking_params_removed: removed,
        },
      };
    }
  }

  // 8. Medium / Substack article hosts
  const { clean, removed } = stripTrackingParams(parsed.searchParams);
  if (matchesDomain(rawHost, 'substack.com') || rawHost === 'medium.com' || rawHost === 'www.medium.com') {
    const platform = matchesDomain(rawHost, 'substack.com') ? 'substack' : 'medium';
    const isArticle = segments.includes('p') || segments.length >= 2;
    const hostNorm = platform === 'medium' ? 'medium.com' : rawHost;
    const norm = formatNormalizedUrl('https:', hostNorm, parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform,
        source_type: isArticle ? 'article' : 'website',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: `rule:${platform}`,
        confidence: isArticle ? 0.9 : 0.78,
        uncertainty_note: isArticle ? null : 'Publication homepage rather than a single article.',
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_web_extract: true }),
        source_meta: { kind: isArticle ? 'article' : 'homepage', host: hostNorm },
        tracking_params_removed: removed,
      },
    };
  }

  // 8b. Extended Video, Audio, Gallery, Social & Commerce Platforms (Universal Media 25-platform router)
  // Facebook
  if (matchesDomain(rawHost, 'facebook.com') || matchesDomain(rawHost, 'fb.watch') || matchesDomain(rawHost, 'fb.com')) {
    const isVideo = rawHost === 'fb.watch' || /^\/(watch|reel|videos|video\.php)\b/i.test(pathLower) || parsed.searchParams.has('v');
    const norm = formatNormalizedUrl('https:', rawHost === 'fb.watch' ? 'fb.watch' : 'www.facebook.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'facebook',
        source_type: isVideo ? 'video' : 'social_post',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: isVideo ? 'rule:facebook_video' : 'rule:facebook_post',
        confidence: 0.92,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true, supports_transcription: isVideo }),
        source_meta: { kind: isVideo ? 'video' : 'post', original_host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // Threads
  if (matchesDomain(rawHost, 'threads.net') || matchesDomain(rawHost, 'threads.com')) {
    const postMatch = parsed.pathname.match(/^\/@([A-Za-z0-9_.]+)\/post\/([A-Za-z0-9_-]+)/i);
    const profMatch = parsed.pathname.match(/^\/@([A-Za-z0-9_.]+)\/?$/i);
    const norm = formatNormalizedUrl('https:', 'www.threads.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: postMatch ? `threads:post:${postMatch[2]}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'threads',
        source_type: profMatch && !postMatch ? 'social_profile' : 'social_post',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: postMatch ? 'rule:threads_post' : profMatch ? 'rule:threads_profile' : 'rule:threads_other',
        confidence: postMatch ? 0.96 : 0.88,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
        source_meta: { kind: postMatch ? 'post' : profMatch ? 'profile' : 'other', handle: postMatch?.[1] || profMatch?.[1] || null, post_id: postMatch?.[2] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // TikTok
  if (matchesDomain(rawHost, 'tiktok.com') || matchesDomain(rawHost, 'vm.tiktok.com') || matchesDomain(rawHost, 'vt.tiktok.com')) {
    const isPhoto = /\/photo\//i.test(pathLower);
    const isVideo = /\/video\//i.test(pathLower) || rawHost === 'vm.tiktok.com' || rawHost === 'vt.tiktok.com';
    const isProfile = !isPhoto && !isVideo && /^\/@[A-Za-z0-9_.]+\/?$/i.test(parsed.pathname);
    const vidMatch = parsed.pathname.match(/\/(?:video|photo)\/(\d+)/i);
    const norm = formatNormalizedUrl('https:', rawHost.includes('vm.') || rawHost.includes('vt.') ? rawHost : 'www.tiktok.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: vidMatch ? `tiktok:${isPhoto ? 'photo' : 'video'}:${vidMatch[1]}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'tiktok',
        source_type: isProfile ? 'social_profile' : isPhoto ? 'social_post' : 'video',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: isPhoto ? 'rule:tiktok_photo' : isProfile ? 'rule:tiktok_profile' : 'rule:tiktok_video',
        confidence: 0.96,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true, supports_transcription: !isPhoto && !isProfile }),
        source_meta: { kind: isPhoto ? 'photo_carousel' : isProfile ? 'profile' : 'video', item_id: vidMatch?.[1] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // Pinterest
  if (/^(?:[a-z0-9-]+\.)?pinterest\.[a-z.]{2,}$/i.test(rawHost) || rawHost === 'pin.it') {
    const pinMatch = parsed.pathname.match(/^\/pin\/([A-Za-z0-9_-]+)/i);
    const norm = formatNormalizedUrl('https:', rawHost === 'pin.it' ? 'pin.it' : 'www.pinterest.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: pinMatch ? `pinterest:pin:${pinMatch[1]}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'pinterest',
        source_type: 'social_post',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: pinMatch ? 'rule:pinterest_pin' : 'rule:pinterest_other',
        confidence: 0.94,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
        source_meta: { kind: pinMatch ? 'pin' : 'board_or_page', pin_id: pinMatch?.[1] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // Tumblr
  if (matchesDomain(rawHost, 'tumblr.com')) {
    const norm = formatNormalizedUrl('https:', rawHost, parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'tumblr',
        source_type: 'social_post',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:tumblr',
        confidence: 0.92,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
        source_meta: { kind: 'post', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // Flickr
  if (matchesDomain(rawHost, 'flickr.com') || rawHost === 'flic.kr') {
    const norm = formatNormalizedUrl('https:', rawHost === 'flic.kr' ? 'flic.kr' : 'www.flickr.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'flickr',
        source_type: 'image',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:flickr',
        confidence: 0.94,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
        source_meta: { kind: 'photo_or_album', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // DeviantArt
  if (matchesDomain(rawHost, 'deviantart.com') || rawHost === 'fav.me') {
    const norm = formatNormalizedUrl('https:', rawHost === 'fav.me' ? 'fav.me' : 'www.deviantart.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'deviantart',
        source_type: 'image',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:deviantart',
        confidence: 0.93,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
        source_meta: { kind: 'artwork', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // Pixiv
  if (matchesDomain(rawHost, 'pixiv.net')) {
    const artMatch = parsed.pathname.match(/\/artworks\/(\d+)/i);
    const norm = formatNormalizedUrl('https:', 'www.pixiv.net', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: artMatch ? `pixiv:artwork:${artMatch[1]}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'pixiv',
        source_type: 'image',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: artMatch ? 'rule:pixiv_artwork' : 'rule:pixiv',
        confidence: 0.95,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
        source_meta: { kind: artMatch ? 'artwork' : 'page', artwork_id: artMatch?.[1] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // Imgur
  if (matchesDomain(rawHost, 'imgur.com')) {
    const isAlbum = /^\/(a|gallery)\//i.test(pathLower);
    const norm = formatNormalizedUrl('https:', rawHost === 'i.imgur.com' ? 'i.imgur.com' : 'imgur.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'imgur',
        source_type: isAlbum ? 'social_post' : 'image',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: isAlbum ? 'rule:imgur_gallery' : 'rule:imgur',
        confidence: 0.95,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
        source_meta: { kind: isAlbum ? 'gallery' : 'media', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // Vimeo
  if (matchesDomain(rawHost, 'vimeo.com')) {
    const vidMatch = parsed.pathname.match(/\/(?:video\/)?(\d+)/);
    const norm = formatNormalizedUrl('https:', 'vimeo.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: vidMatch ? `vimeo:video:${vidMatch[1]}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'vimeo',
        source_type: 'video',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:vimeo',
        confidence: 0.97,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_ocr: true, supports_transcription: true }),
        source_meta: { kind: 'video', video_id: vidMatch?.[1] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // Dailymotion
  if (matchesDomain(rawHost, 'dailymotion.com') || rawHost === 'dai.ly') {
    const vidMatch = parsed.pathname.match(/\/video\/([A-Za-z0-9]+)/i) || (rawHost === 'dai.ly' && segments[0] ? [parsed.pathname, segments[0]] : null);
    const norm = formatNormalizedUrl('https:', rawHost === 'dai.ly' ? 'dai.ly' : 'www.dailymotion.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: vidMatch ? `dailymotion:video:${vidMatch[1]}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'dailymotion',
        source_type: 'video',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:dailymotion',
        confidence: 0.96,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_ocr: true, supports_transcription: true }),
        source_meta: { kind: 'video', video_id: vidMatch?.[1] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // Twitch
  if (matchesDomain(rawHost, 'twitch.tv')) {
    const norm = formatNormalizedUrl('https:', rawHost === 'clips.twitch.tv' ? 'clips.twitch.tv' : 'www.twitch.tv', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'twitch',
        source_type: 'video',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:twitch',
        confidence: 0.94,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_ocr: true, supports_transcription: true }),
        source_meta: { kind: rawHost === 'clips.twitch.tv' || pathLower.includes('/clip/') ? 'clip' : 'video', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // SoundCloud
  if (matchesDomain(rawHost, 'soundcloud.com')) {
    const norm = formatNormalizedUrl('https:', rawHost.startsWith('on.') ? rawHost : 'soundcloud.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'soundcloud',
        source_type: 'audio',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:soundcloud',
        confidence: 0.96,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_transcription: true }),
        source_meta: { kind: 'audio', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // Bilibili
  if (matchesDomain(rawHost, 'bilibili.com') || rawHost === 'b23.tv') {
    const bvMatch = parsed.pathname.match(/\/video\/(BV[A-Za-z0-9]+|av\d+)/i);
    const norm = formatNormalizedUrl('https:', rawHost === 'b23.tv' ? 'b23.tv' : 'www.bilibili.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: bvMatch ? `bilibili:video:${bvMatch[1]}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'bilibili',
        source_type: 'video',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:bilibili',
        confidence: 0.96,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true, supports_transcription: true }),
        source_meta: { kind: 'video', bvid: bvMatch?.[1] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // Rumble
  if (matchesDomain(rawHost, 'rumble.com')) {
    const norm = formatNormalizedUrl('https:', 'rumble.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'rumble',
        source_type: 'video',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:rumble',
        confidence: 0.95,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_ocr: true, supports_transcription: true }),
        source_meta: { kind: 'video', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // PeerTube (known public instances + canonical PeerTube watch paths)
  if (
    matchesDomain(rawHost, 'framatube.org') ||
    matchesDomain(rawHost, 'tilvids.com') ||
    matchesDomain(rawHost, 'peertube.tv') ||
    matchesDomain(rawHost, 'peertube.social') ||
    /^peertube\./i.test(rawHost) ||
    /^\/(?:w|videos\/watch)\/[A-Za-z0-9_-]{8,}/.test(parsed.pathname)
  ) {
    const norm = formatNormalizedUrl('https:', rawHost, parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `peertube:video:${rawHost}:${segments[segments.length - 1] || 'watch'}`,
        original_input: trimmed,
        platform: 'peertube',
        source_type: 'video',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:peertube',
        confidence: 0.93,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_ocr: true, supports_transcription: true }),
        source_meta: { kind: 'video', instance: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // Bluesky
  if (matchesDomain(rawHost, 'bsky.app')) {
    const postMatch = parsed.pathname.match(/^\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)/i);
    const profMatch = parsed.pathname.match(/^\/profile\/([^/]+)\/?$/i);
    const norm = formatNormalizedUrl('https:', 'bsky.app', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: postMatch ? `bluesky:post:${postMatch[1].toLowerCase()}:${postMatch[2]}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'bluesky',
        source_type: profMatch && !postMatch ? 'social_profile' : 'social_post',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: postMatch ? 'rule:bluesky_post' : 'rule:bluesky',
        confidence: 0.97,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true, supports_ocr: true }),
        source_meta: { kind: postMatch ? 'post' : 'profile', handle: postMatch?.[1] || profMatch?.[1] || null, post_id: postMatch?.[2] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // LinkedIn
  if (matchesDomain(rawHost, 'linkedin.com') || rawHost === 'lnkd.in') {
    const isArticle = /^\/pulse\//i.test(pathLower);
    const isProfile = /^\/(?:in|company|school)\//i.test(pathLower);
    const norm = formatNormalizedUrl('https:', rawHost === 'lnkd.in' ? 'lnkd.in' : 'www.linkedin.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'linkedin',
        source_type: isArticle ? 'article' : isProfile ? 'social_profile' : 'social_post',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: isArticle ? 'rule:linkedin_article' : isProfile ? 'rule:linkedin_profile' : 'rule:linkedin_post',
        confidence: 0.93,
        uncertainty_note: 'LinkedIn often restricts unauthenticated access.',
        support_status: 'limited',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true }),
        source_meta: { kind: isArticle ? 'article' : isProfile ? 'profile' : 'post', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // Amazon
  if (/^(?:www\.)?amazon\.(?:com|co\.uk|de|in|ca|co\.jp|fr|es|it|com\.au)$/i.test(rawHost) || rawHost === 'amzn.to') {
    const asinMatch = parsed.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})\b/i);
    const norm = formatNormalizedUrl('https:', rawHost === 'amzn.to' ? 'amzn.to' : `www.${stripWwwPrefix(rawHost)}`, parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: asinMatch ? `amazon:product:${asinMatch[1].toUpperCase()}` : `url:${norm}`,
        original_input: trimmed,
        platform: 'amazon',
        source_type: 'website',
        normalized_url: norm,
        canonical_url_hint: asinMatch ? `https://www.${stripWwwPrefix(rawHost)}/dp/${asinMatch[1].toUpperCase()}` : norm,
        classification_method: asinMatch ? 'rule:amazon_product' : 'rule:amazon',
        confidence: 0.95,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true }),
        source_meta: { kind: asinMatch ? 'product' : 'page', asin: asinMatch?.[1]?.toUpperCase() || null },
        tracking_params_removed: removed,
      },
    };
  }

  // Awwwards
  if (matchesDomain(rawHost, 'awwwards.com')) {
    const norm = formatNormalizedUrl('https:', 'www.awwwards.com', parsed.pathname, clean);
    return {
      ok: true,
      result: {
        canonical_key: `url:${norm}`,
        original_input: trimmed,
        platform: 'awwwards',
        source_type: 'website',
        normalized_url: norm,
        canonical_url_hint: norm,
        classification_method: 'rule:awwwards',
        confidence: 0.95,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_web_extract: true }),
        source_meta: { kind: 'showcase', host: rawHost },
        tracking_params_removed: removed,
      },
    };
  }

  // 9. Direct file URLs identified by extension
  const normGenericHost = stripKnownSubdomains(rawHost) === genericHost ? genericHost : rawHost;
  const normProtocol: 'http:' | 'https:' = parsed.protocol === 'https:' ? 'https:' : 'http:';
  const normGeneric = formatNormalizedUrl(normProtocol, normGenericHost, parsed.pathname, clean, parsed.port);

  if (UNSUPPORTED_EXTS.has(baseExt)) {
    return {
      ok: true,
      result: {
        canonical_key: `url:${normGeneric}`,
        original_input: trimmed,
        platform: 'web',
        source_type: 'other',
        normalized_url: normGeneric,
        canonical_url_hint: normGeneric,
        classification_method: 'rule:url_unsupported_ext',
        confidence: 0.94,
        uncertainty_note: `Direct archive or executable URL (${baseExt}) is not supported for content extraction.`,
        support_status: 'unsupported',
        is_supported: false,
        capabilities: caps({}),
        source_meta: { file_ext: baseExt, host: normGenericHost },
        tracking_params_removed: removed,
      },
    };
  }
  if (DOC_EXTS.has(baseExt)) {
    return {
      ok: true,
      result: {
        canonical_key: `url:${normGeneric}`,
        original_input: trimmed,
        platform: 'web',
        source_type: 'document',
        normalized_url: normGeneric,
        canonical_url_hint: normGeneric,
        classification_method: 'rule:url_document_ext',
        confidence: 0.95,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_doc_extract: true, supports_ocr: baseExt === '.pdf' }),
        source_meta: { file_ext: baseExt, host: normGenericHost },
        tracking_params_removed: removed,
      },
    };
  }
  if (IMAGE_EXTS.has(baseExt)) {
    return {
      ok: true,
      result: {
        canonical_key: `url:${normGeneric}`,
        original_input: trimmed,
        platform: 'web',
        source_type: 'image',
        normalized_url: normGeneric,
        canonical_url_hint: normGeneric,
        classification_method: 'rule:url_image_ext',
        confidence: 0.96,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_ocr: true }),
        source_meta: { file_ext: baseExt, host: normGenericHost },
        tracking_params_removed: removed,
      },
    };
  }
  if (AUDIO_EXTS.has(baseExt)) {
    return {
      ok: true,
      result: {
        canonical_key: `url:${normGeneric}`,
        original_input: trimmed,
        platform: 'web',
        source_type: 'audio',
        normalized_url: normGeneric,
        canonical_url_hint: normGeneric,
        classification_method: 'rule:url_audio_ext',
        confidence: 0.95,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_media: true, supports_transcription: true }),
        source_meta: { file_ext: baseExt, host: normGenericHost },
        tracking_params_removed: removed,
      },
    };
  }
  if (VIDEO_EXTS.has(baseExt)) {
    return {
      ok: true,
      result: {
        canonical_key: `url:${normGeneric}`,
        original_input: trimmed,
        platform: 'web',
        source_type: 'video',
        normalized_url: normGeneric,
        canonical_url_hint: normGeneric,
        classification_method: 'rule:url_video_ext',
        confidence: 0.95,
        uncertainty_note: null,
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({
          supports_metadata: true,
          supports_media: true,
          supports_ocr: true,
          supports_transcription: true,
        }),
        source_meta: { file_ext: baseExt, host: normGenericHost },
        tracking_params_removed: removed,
      },
    };
  }

  // 10. Generic website vs article/docs path heuristic
  if (/^\/(blog|article|articles|post|posts|news)\/[^/]+/.test(pathLower)) {
    return {
      ok: true,
      result: {
        canonical_key: `url:${normGeneric}`,
        original_input: trimmed,
        platform: 'web',
        source_type: 'article',
        normalized_url: normGeneric,
        canonical_url_hint: normGeneric,
        classification_method: 'rule:web_path_article',
        confidence: 0.74,
        uncertainty_note: 'Classified as article from URL path heuristic; verify after extraction.',
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_web_extract: true }),
        source_meta: { host: normGenericHost, path_hint: segments[0] || null },
        tracking_params_removed: removed,
      },
    };
  }

  if (/^\/(docs|doc|documentation|guide|guides|wiki|reference)\b/.test(pathLower)) {
    return {
      ok: true,
      result: {
        canonical_key: `url:${normGeneric}`,
        original_input: trimmed,
        platform: 'web',
        source_type: 'website',
        normalized_url: normGeneric,
        canonical_url_hint: normGeneric,
        classification_method: 'rule:web_path_docs',
        confidence: 0.8,
        uncertainty_note: 'Documentation page identified from URL path.',
        support_status: 'supported',
        is_supported: true,
        capabilities: caps({ supports_metadata: true, supports_web_extract: true }),
        source_meta: { host: normGenericHost, section_hint: 'docs', path_hint: segments[0] || null },
        tracking_params_removed: removed,
      },
    };
  }

  // 11. Fallback generic website
  return {
    ok: true,
    result: {
      canonical_key: `url:${normGeneric}`,
      original_input: trimmed,
      platform: 'web',
      source_type: 'website',
      normalized_url: normGeneric,
      canonical_url_hint: normGeneric,
      classification_method: 'rule:fallback_web',
      confidence: 0.65,
      uncertainty_note: 'Classified as generic website from URL structure; refine after metadata extraction.',
      support_status: 'supported',
      is_supported: true,
      capabilities: caps({ supports_metadata: true, supports_web_extract: true }),
      source_meta: { host: normGenericHost },
      tracking_params_removed: removed,
    },
  };
}

function mimeGroup(mime: string | null | undefined): SourceType | null {
  const m = String(mime || '').split(';')[0].trim().toLowerCase();
  if (!m || m === 'application/octet-stream') return null;
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  if (
    m === 'application/pdf' ||
    m.startsWith('text/') ||
    m === 'application/json' ||
    m === 'application/csv'
  ) {
    return 'document';
  }
  return null;
}

export function classifyFileInput(input: {
  original_filename?: string | null;
  file_ext?: string | null;
  mime_type?: string | null;
  file_size_bytes?: number | null;
  file_sha256?: string | null;
}): ClassifiedSource {
  const display = input.original_filename || 'uploaded_file';
  const ext = (input.file_ext || path.extname(display) || '').toLowerCase();
  const mime = String(input.mime_type || 'application/octet-stream').toLowerCase();
  const key = input.file_sha256 ? `file:sha256:${input.file_sha256}` : `file:name:${display.toLowerCase()}`;

  let sourceType: SourceType = 'other';
  let supportStatus: SourceSupportStatus = 'unsupported';
  let isSupported = false;
  let capabilities = caps({});

  if (DOC_EXTS.has(ext)) {
    sourceType = 'document';
    supportStatus = 'supported';
    isSupported = true;
    capabilities = caps({ supports_metadata: true, supports_doc_extract: true, supports_ocr: ext === '.pdf' });
  } else if (IMAGE_EXTS.has(ext)) {
    sourceType = 'image';
    supportStatus = 'supported';
    isSupported = true;
    capabilities = caps({ supports_metadata: true, supports_ocr: true });
  } else if (AUDIO_EXTS.has(ext)) {
    sourceType = 'audio';
    supportStatus = 'supported';
    isSupported = true;
    capabilities = caps({ supports_metadata: true, supports_media: true, supports_transcription: true });
  } else if (VIDEO_EXTS.has(ext)) {
    sourceType = 'video';
    supportStatus = 'supported';
    isSupported = true;
    capabilities = caps({
      supports_metadata: true,
      supports_media: true,
      supports_ocr: true,
      supports_transcription: true,
    });
  }

  const mGroup = mimeGroup(mime);
  let confidence = isSupported ? 0.99 : 0.9;
  let uncertaintyNote: string | null = isSupported
    ? null
    : `File extension (${ext || 'none'}) is not supported for Stage 1 extraction.`;

  if (isSupported && mGroup && mGroup !== sourceType) {
    confidence = 0.72;
    uncertaintyNote = `Extension (${ext}) suggests ${sourceType}, but MIME type (${mime}) suggests ${mGroup}.`;
  } else if (isSupported && !mGroup) {
    confidence = 0.92;
  }

  return {
    canonical_key: key,
    original_input: display,
    platform: 'local_file',
    source_type: sourceType,
    normalized_url: null,
    canonical_url_hint: null,
    classification_method: 'rule:file_extension',
    confidence,
    uncertainty_note: uncertaintyNote,
    support_status: supportStatus,
    is_supported: isSupported,
    capabilities,
    source_meta: {
      file_ext: ext || null,
      mime_type: mime,
      file_size_bytes: input.file_size_bytes ?? null,
      file_sha256: input.file_sha256 || null,
    },
    tracking_params_removed: [],
  };
}

export interface CaptureLike {
  id: number;
  input_kind: 'url' | 'file' | string;
  original_url?: string | null;
  original_filename?: string | null;
  file_ext?: string | null;
  mime_type?: string | null;
  file_size_bytes?: number | null;
  file_sha256?: string | null;
  linked_shortcode?: string | null;
}

export function classifyCaptureRecord(capture: CaptureLike): ClassifyUrlResult {
  if (capture.input_kind === 'file') {
    return {
      ok: true,
      result: classifyFileInput({
        original_filename: capture.original_filename,
        file_ext: capture.file_ext,
        mime_type: capture.mime_type,
        file_size_bytes: capture.file_size_bytes,
        file_sha256: capture.file_sha256,
      }),
    };
  }
  return classifyUrlInput(capture.original_url || '');
}

export type DetectedModality =
  | 'article'
  | 'social_post'
  | 'product'
  | 'video'
  | 'audio'
  | 'images'
  | 'document'
  | 'repo'
  | 'links';

export interface ExternalMediaLink {
  url: string;
  kind: 'video' | 'hls' | 'audio' | 'original_post' | 'download';
  label: string;
  heavy_video?: boolean;
}

export function computeDetectedModalities(input: {
  sourceType?: string | null;
  platform?: string | null;
  url?: string | null;
  hasVideo?: boolean;
  hasAudio?: boolean;
  hasImages?: boolean;
  hasDocument?: boolean;
  hasRepo?: boolean;
  hasProduct?: boolean;
  wordCount?: number;
  linksCount?: number;
}): DetectedModality[] {
  const mods = new Set<DetectedModality>();
  const st = (input.sourceType || '').toLowerCase();
  const plat = (input.platform || '').toLowerCase();
  const urlLower = (input.url || '').toLowerCase();

  if (st === 'repository' || plat === 'github' || input.hasRepo) {
    mods.add('repo');
  }
  if (st === 'document' || input.hasDocument) {
    mods.add('document');
  }
  if (
    input.hasProduct ||
    /\b(amazon|flipkart|meesho|myntra|ajio|jiomart|nykaa|tatacliq|ebay|etsy|shopify)\b/.test(plat) ||
    /\/(dp|gp\/product|p\/|product|products|itm)\b/i.test(urlLower)
  ) {
    mods.add('product');
  }
  if (
    st === 'social_post' ||
    st === 'social_profile' ||
    ['reddit', 'x', 'twitter', 'instagram', 'threads', 'tiktok', 'facebook', 'bluesky', 'linkedin', 'mastodon'].includes(plat)
  ) {
    mods.add('social_post');
  }
  if (st === 'article' || (st === 'website' && (input.wordCount || 0) >= 80 && !mods.has('product'))) {
    mods.add('article');
  } else if ((input.wordCount || 0) >= 180 && !mods.has('repo') && !mods.has('document')) {
    mods.add('article');
  }
  if (st === 'video' || input.hasVideo) {
    mods.add('video');
  }
  if (st === 'audio' || input.hasAudio) {
    mods.add('audio');
  }
  if (st === 'image' || input.hasImages) {
    mods.add('images');
  }
  if ((input.linksCount || 0) > 0) {
    mods.add('links');
  }

  return Array.from(mods);
}

export function collectExternalMediaLinks(input: {
  originalUrl?: string | null;
  videoUrls?: string[];
  audioUrls?: string[];
}): ExternalMediaLink[] {
  const out: ExternalMediaLink[] = [];
  const seen = new Set<string>();
  const push = (entry: ExternalMediaLink) => {
    const clean = (entry.url || '').trim();
    if (!clean || !/^https?:\/\//i.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    out.push({ ...entry, url: clean });
  };

  for (const v of input.videoUrls || []) {
    if (/\.m3u8(?:[?#]|$)/i.test(v)) {
      push({ url: v, kind: 'hls', label: 'HLS Video Stream (.m3u8)', heavy_video: true });
    } else if (/youtube\.com|youtu\.be|vimeo\.com|v\.redd\.it|tiktok\.com|instagram\.com|\.mp4|\.webm|\.mov/i.test(v)) {
      push({
        url: v,
        kind: /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(v) ? 'download' : 'video',
        label: /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(v) ? 'Direct Video File (MP4/WebM)' : 'External Video Player',
        heavy_video: true,
      });
    } else {
      push({ url: v, kind: 'video', label: 'Embedded Video Source', heavy_video: true });
    }
  }
  for (const a of input.audioUrls || []) {
    push({ url: a, kind: 'audio', label: 'Direct Audio Stream', heavy_video: false });
  }
  if (input.originalUrl && /^https?:\/\//i.test(input.originalUrl)) {
    push({
      url: input.originalUrl,
      kind: 'original_post',
      label: 'Open Original Source',
      heavy_video: false,
    });
  }
  return out.slice(0, 24);
}

