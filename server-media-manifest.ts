import { parseHTML } from 'linkedom';

export interface DiscoveredMediaManifest {
  hasVideo: boolean;
  videoUrls: string[];
  hasAudio: boolean;
  audioUrls: string[];
  hasImages: boolean;
  imageUrls: string[];
  hasDocument: boolean;
  documentUrls: string[];
}

export const MAX_MANIFEST_IMAGES = 6;
export const MAX_MANIFEST_VIDEOS = 8;
export const MAX_MANIFEST_AUDIO = 8;
export const MAX_MANIFEST_DOCS = 8;

const DOC_EXT_RE = /\.(?:pdf|docx?|md|markdown|pptx?|xlsx?)(?:[?#]|$)/i;
const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|mkv|m3u8|mpd)(?:[?#]|$)/i;
const AUDIO_EXT_RE = /\.(?:mp3|m4a|wav|ogg|opus|flac|aac)(?:[?#]|$)/i;
const REPO_HOST_RE = /^(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)$/i;
const EMBED_VIDEO_HOST_RE = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be|player\.vimeo\.com|vimeo\.com|loom\.com|streamable\.com)$/i;

export function createEmptyMediaManifest(): DiscoveredMediaManifest {
  return {
    hasVideo: false,
    videoUrls: [],
    hasAudio: false,
    audioUrls: [],
    hasImages: false,
    imageUrls: [],
    hasDocument: false,
    documentUrls: [],
  };
}

export function isLikelyUiNoiseImage(
  url: string,
  alt?: string | null,
  width?: number | null,
  height?: number | null
): boolean {
  const low = (url || '').toLowerCase();
  if (!low || low.startsWith('data:') || low.startsWith('javascript:') || low.startsWith('blob:')) return true;
  if (/favicon|spacer|1x1|analytics|tracking|grey-pixel|blank\.gif|transparent\.png|pixel\.gif|sprite|gravatar.*s=(?:16|24|32|40)\b|\/icons?\//i.test(low)) {
    return true;
  }
  if (/\.svg(?:[?#]|$)/i.test(low)) return true;
  if (/avatar|profile[_-]?pic|emoji|badge|shield|watermark|doubleclick|googlesyndication/i.test(low)) return true;
  if (width && height && width > 0 && height > 0 && width <= 64 && height <= 64) return true;
  if (alt && /^(?:logo|icon|badge|arrow|chevron|spinner|loader|avatar)$/i.test(alt.trim())) return true;
  return false;
}

function normalizeHttpUrl(raw: unknown, baseUrl?: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/&amp;/g, '&');
  if (!trimmed || /^(?:data|javascript|vbscript|blob|file):/i.test(trimmed)) return null;
  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    resolved.hash = '';
    return resolved.toString();
  } catch {
    return null;
  }
}

function dedupeCap(urls: string[], cap: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const u = normalizeHttpUrl(raw);
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
    if (out.length >= cap) break;
  }
  return out;
}

function isRepoOrDocUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (DOC_EXT_RE.test(parsed.pathname)) return true;
    if (REPO_HOST_RE.test(parsed.hostname)) {
      const segs = parsed.pathname.split('/').filter(Boolean);
      return segs.length >= 2;
    }
    return false;
  } catch {
    return false;
  }
}

function isDocContentType(ct: string | null | undefined): boolean {
  const low = (ct || '').toLowerCase();
  return (
    low.includes('application/pdf') ||
    low.includes('application/vnd.openxmlformats-officedocument') ||
    low.includes('application/msword') ||
    low.includes('application/vnd.ms-powerpoint') ||
    low.includes('application/vnd.ms-excel') ||
    low.includes('text/markdown')
  );
}

function parseSrcsetBest(srcset: string, baseUrl: string): string | null {
  const parts = srcset
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((part) => {
      const tokens = part.split(/\s+/);
      const url = tokens[0] || '';
      const desc = tokens[1] || '';
      let score = 1;
      const wM = /^(\d+)w$/i.exec(desc);
      const xM = /^([\d.]+)x$/i.exec(desc);
      if (wM) score = Number(wM[1]);
      else if (xM) score = Number(xM[1]) * 1000;
      return { url, score };
    })
    .filter((c) => Boolean(c.url))
    .sort((a, b) => b.score - a.score);
  return parts.length > 0 ? normalizeHttpUrl(parts[0].url, baseUrl) : null;
}

function collectJsonLdNodes(value: unknown, out: Record<string, unknown>[]): void {
  if (!value) return;
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdNodes(item, out);
    return;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj['@graph'])) collectJsonLdNodes(obj['@graph'], out);
    out.push(obj);
  }
}

function hasJsonLdType(node: Record<string, unknown>, target: string): boolean {
  const t = node['@type'];
  if (typeof t === 'string') return t.toLowerCase() === target.toLowerCase();
  if (Array.isArray(t)) return t.some((v) => typeof v === 'string' && v.toLowerCase() === target.toLowerCase());
  return false;
}

function collectImageValues(val: unknown, baseUrl: string, out: string[]): void {
  if (!val) return;
  if (typeof val === 'string') {
    const u = normalizeHttpUrl(val, baseUrl);
    if (u && !isLikelyUiNoiseImage(u)) out.push(u);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectImageValues(item, baseUrl, out);
    return;
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    collectImageValues(obj.url, baseUrl, out);
    collectImageValues(obj.contentUrl, baseUrl, out);
    collectImageValues(obj.thumbnailUrl, baseUrl, out);
  }
}

export function extractEmbedVideoUrl(rawSrc: string, baseUrl: string): string | null {
  const normalized = normalizeHttpUrl(rawSrc, baseUrl);
  if (!normalized) return null;
  try {
    const u = new URL(normalized);
    if (!EMBED_VIDEO_HOST_RE.test(u.hostname)) return null;
    if (/youtube|youtu\.be|vimeo|loom\.com|streamable\.com/i.test(u.hostname)) {
      return normalized;
    }
    return null;
  } catch {
    return null;
  }
}

export function extractMediaManifestFromHtml(
  html: string,
  baseUrl: string,
  opts?: { contentType?: string | null; extraVideoUrls?: string[]; extraAudioUrls?: string[]; extraImageUrls?: string[] }
): DiscoveredMediaManifest {
  const videoUrls: string[] = [...(opts?.extraVideoUrls || [])];
  const audioUrls: string[] = [...(opts?.extraAudioUrls || [])];
  const priorityImages: string[] = [];
  const domImages: string[] = [];
  const documentUrls: string[] = [];
  let ogTypeHasVideo = false;

  if (isRepoOrDocUrl(baseUrl) || isDocContentType(opts?.contentType)) {
    const n = normalizeHttpUrl(baseUrl);
    if (n) documentUrls.push(n);
  }
  const ct = (opts?.contentType || '').toLowerCase();
  if (ct.startsWith('video/') || VIDEO_EXT_RE.test(baseUrl)) {
    const n = normalizeHttpUrl(baseUrl);
    if (n) videoUrls.push(n);
  }
  if (ct.startsWith('audio/') || AUDIO_EXT_RE.test(baseUrl)) {
    const n = normalizeHttpUrl(baseUrl);
    if (n) audioUrls.push(n);
  }

  const safeHtml = typeof html === 'string' ? html : '';
  if (safeHtml.trim().startsWith('<')) {
    try {
      const { document } = parseHTML(safeHtml);

      // 1. OpenGraph / Twitter meta tags
      for (const el of Array.from(document.querySelectorAll('meta[property], meta[name]'))) {
        const prop = (el.getAttribute('property') || el.getAttribute('name') || '').toLowerCase();
        const content = (el.getAttribute('content') || '').trim();
        if (!content) continue;
        if (prop === 'og:type' && content.toLowerCase().includes('video')) {
          ogTypeHasVideo = true;
        } else if (
          prop === 'og:video' ||
          prop === 'og:video:secure_url' ||
          prop === 'og:video:url' ||
          prop === 'twitter:player:stream'
        ) {
          const u = normalizeHttpUrl(content, baseUrl);
          if (u) videoUrls.push(u);
        } else if (
          prop === 'og:audio' ||
          prop === 'og:audio:secure_url' ||
          prop === 'og:audio:url'
        ) {
          const u = normalizeHttpUrl(content, baseUrl);
          if (u) audioUrls.push(u);
        } else if (
          prop === 'og:image' ||
          prop === 'og:image:secure_url' ||
          prop === 'og:image:url' ||
          prop === 'twitter:image' ||
          prop === 'twitter:image:src'
        ) {
          const u = normalizeHttpUrl(content, baseUrl);
          if (u && !isLikelyUiNoiseImage(u)) priorityImages.push(u);
        }
      }

      // 2. JSON-LD VideoObject / AudioObject / PodcastEpisode / Product / Article images
      const nodes: Record<string, unknown>[] = [];
      for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
        const raw = script.textContent?.trim();
        if (!raw) continue;
        try {
          collectJsonLdNodes(JSON.parse(raw), nodes);
        } catch {
          // ignore malformed JSON-LD
        }
      }
      for (const node of nodes) {
        if (hasJsonLdType(node, 'VideoObject')) {
          const cu = normalizeHttpUrl(node.contentUrl, baseUrl);
          const eu = normalizeHttpUrl(node.embedUrl, baseUrl);
          if (cu) videoUrls.push(cu);
          if (eu) videoUrls.push(eu);
          collectImageValues(node.thumbnailUrl, baseUrl, priorityImages);
          collectImageValues(node.image, baseUrl, priorityImages);
        } else if (hasJsonLdType(node, 'AudioObject') || hasJsonLdType(node, 'PodcastEpisode')) {
          const cu = normalizeHttpUrl(node.contentUrl, baseUrl);
          if (cu) audioUrls.push(cu);
          if (node.associatedMedia && typeof node.associatedMedia === 'object') {
            const am = node.associatedMedia as Record<string, unknown>;
            const amUrl = normalizeHttpUrl(am.contentUrl || am.url, baseUrl);
            if (amUrl) audioUrls.push(amUrl);
          }
          collectImageValues(node.image, baseUrl, priorityImages);
        } else if (hasJsonLdType(node, 'Product') || hasJsonLdType(node, 'Article') || hasJsonLdType(node, 'NewsArticle') || hasJsonLdType(node, 'BlogPosting')) {
          collectImageValues(node.image, baseUrl, priorityImages);
        }
      }

      // 3. <video>, <audio>, <source>, <enclosure>
      for (const video of Array.from(document.querySelectorAll('video'))) {
        const src = normalizeHttpUrl(video.getAttribute('src'), baseUrl);
        if (src) videoUrls.push(src);
        const poster = normalizeHttpUrl(video.getAttribute('poster'), baseUrl);
        if (poster && !isLikelyUiNoiseImage(poster)) domImages.push(poster);
      }
      for (const audio of Array.from(document.querySelectorAll('audio'))) {
        const src = normalizeHttpUrl(audio.getAttribute('src'), baseUrl);
        if (src) audioUrls.push(src);
      }
      for (const source of Array.from(document.querySelectorAll('source[src]'))) {
        const src = normalizeHttpUrl(source.getAttribute('src'), baseUrl);
        if (!src) continue;
        const typeAttr = (source.getAttribute('type') || '').toLowerCase();
        const parentTag = source.parentElement?.tagName?.toLowerCase() || '';
        if (parentTag === 'audio' || typeAttr.startsWith('audio/') || AUDIO_EXT_RE.test(src)) {
          audioUrls.push(src);
        } else if (parentTag === 'video' || typeAttr.startsWith('video/') || VIDEO_EXT_RE.test(src)) {
          videoUrls.push(src);
        }
      }
      for (const enc of Array.from(document.querySelectorAll('enclosure[url]'))) {
        const u = normalizeHttpUrl(enc.getAttribute('url'), baseUrl);
        if (!u) continue;
        const typeAttr = (enc.getAttribute('type') || '').toLowerCase();
        if (typeAttr.startsWith('video/') || VIDEO_EXT_RE.test(u)) videoUrls.push(u);
        else if (typeAttr.startsWith('audio/') || AUDIO_EXT_RE.test(u)) audioUrls.push(u);
      }

      // 4. Embedded video iframes (YouTube, Vimeo, Loom, Streamable)
      for (const iframe of Array.from(document.querySelectorAll('iframe[src], iframe[data-src]'))) {
        const rawSrc = iframe.getAttribute('src') || iframe.getAttribute('data-src') || '';
        const embed = extractEmbedVideoUrl(rawSrc, baseUrl);
        if (embed) videoUrls.push(embed);
      }

      // 5. High-res non-UI <img>
      for (const img of Array.from(document.querySelectorAll('img'))) {
        const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
        const candidate =
          (srcset ? parseSrcsetBest(srcset, baseUrl) : null) ||
          normalizeHttpUrl(img.getAttribute('data-src'), baseUrl) ||
          normalizeHttpUrl(img.getAttribute('src'), baseUrl);
        if (!candidate) continue;
        const alt = img.getAttribute('alt') || '';
        const w = Number(img.getAttribute('width') || '0');
        const h = Number(img.getAttribute('height') || '0');
        if (isLikelyUiNoiseImage(candidate, alt, Number.isFinite(w) && w > 0 ? w : null, Number.isFinite(h) && h > 0 ? h : null)) {
          continue;
        }
        domImages.push(candidate);
      }

      // 6. Direct document links in page (PDF/DOCX/MD/PPTX/XLSX)
      for (const a of Array.from(document.querySelectorAll('a[href]'))) {
        const href = normalizeHttpUrl(a.getAttribute('href'), baseUrl);
        if (href && DOC_EXT_RE.test(href)) {
          documentUrls.push(href);
        }
      }
    } catch {
      // Fallback safely on malformed HTML
    }
  }

  for (const extra of opts?.extraImageUrls || []) {
    const u = normalizeHttpUrl(extra, baseUrl);
    if (u && !isLikelyUiNoiseImage(u)) priorityImages.push(u);
  }

  const finalVideos = dedupeCap(videoUrls, MAX_MANIFEST_VIDEOS);
  const finalAudio = dedupeCap(audioUrls, MAX_MANIFEST_AUDIO);
  const finalImages = dedupeCap([...priorityImages, ...domImages], MAX_MANIFEST_IMAGES);
  const finalDocs = dedupeCap(documentUrls, MAX_MANIFEST_DOCS);

  return {
    hasVideo: ogTypeHasVideo || finalVideos.length > 0,
    videoUrls: finalVideos,
    hasAudio: finalAudio.length > 0,
    audioUrls: finalAudio,
    hasImages: finalImages.length > 0,
    imageUrls: finalImages,
    hasDocument: finalDocs.length > 0,
    documentUrls: finalDocs,
  };
}

export function buildMediaManifestFromUrls(input: {
  baseUrl?: string;
  contentType?: string | null;
  hasVideoHint?: boolean;
  videoUrls?: string[];
  audioUrls?: string[];
  imageUrls?: string[];
  documentUrls?: string[];
}): DiscoveredMediaManifest {
  const base = input.baseUrl;
  const videos = dedupeCap(
    (input.videoUrls || []).map((u) => normalizeHttpUrl(u, base) || '').filter(Boolean),
    MAX_MANIFEST_VIDEOS
  );
  const audio = dedupeCap(
    (input.audioUrls || []).map((u) => normalizeHttpUrl(u, base) || '').filter(Boolean),
    MAX_MANIFEST_AUDIO
  );
  const images = dedupeCap(
    (input.imageUrls || [])
      .map((u) => normalizeHttpUrl(u, base) || '')
      .filter((u) => Boolean(u) && !isLikelyUiNoiseImage(u)),
    MAX_MANIFEST_IMAGES
  );
  const docs = dedupeCap(
    [
      ...(input.documentUrls || []),
      ...(base && (isRepoOrDocUrl(base) || isDocContentType(input.contentType)) ? [base] : []),
    ]
      .map((u) => normalizeHttpUrl(u, base) || '')
      .filter(Boolean),
    MAX_MANIFEST_DOCS
  );
  return {
    hasVideo: Boolean(input.hasVideoHint) || videos.length > 0,
    videoUrls: videos,
    hasAudio: audio.length > 0,
    audioUrls: audio,
    hasImages: images.length > 0,
    imageUrls: images,
    hasDocument: docs.length > 0,
    documentUrls: docs,
  };
}

export function mergeMediaManifests(
  ...manifests: Array<Partial<DiscoveredMediaManifest> | null | undefined>
): DiscoveredMediaManifest {
  const videos: string[] = [];
  const audio: string[] = [];
  const images: string[] = [];
  const docs: string[] = [];
  let hasVideoFlag = false;
  let hasAudioFlag = false;
  let hasImagesFlag = false;
  let hasDocFlag = false;

  for (const m of manifests) {
    if (!m) continue;
    if (m.hasVideo) hasVideoFlag = true;
    if (m.hasAudio) hasAudioFlag = true;
    if (m.hasImages) hasImagesFlag = true;
    if (m.hasDocument) hasDocFlag = true;
    if (Array.isArray(m.videoUrls)) videos.push(...m.videoUrls);
    if (Array.isArray(m.audioUrls)) audio.push(...m.audioUrls);
    if (Array.isArray(m.imageUrls)) {
      images.push(...m.imageUrls.filter((u) => typeof u === 'string' && !isLikelyUiNoiseImage(u)));
    }
    if (Array.isArray(m.documentUrls)) docs.push(...m.documentUrls);
  }

  const finalVideos = dedupeCap(videos, MAX_MANIFEST_VIDEOS);
  const finalAudio = dedupeCap(audio, MAX_MANIFEST_AUDIO);
  const finalImages = dedupeCap(images, MAX_MANIFEST_IMAGES);
  const finalDocs = dedupeCap(docs, MAX_MANIFEST_DOCS);

  return {
    hasVideo: hasVideoFlag || finalVideos.length > 0,
    videoUrls: finalVideos,
    hasAudio: hasAudioFlag || finalAudio.length > 0,
    audioUrls: finalAudio,
    hasImages: hasImagesFlag || finalImages.length > 0,
    imageUrls: finalImages,
    hasDocument: hasDocFlag || finalDocs.length > 0,
    documentUrls: finalDocs,
  };
}

export function readMediaManifestFromRecord(raw: unknown): DiscoveredMediaManifest {
  if (!raw || typeof raw !== 'object') return createEmptyMediaManifest();
  const obj = raw as Record<string, unknown>;
  return mergeMediaManifests({
    hasVideo: Boolean(obj.hasVideo),
    videoUrls: Array.isArray(obj.videoUrls) ? obj.videoUrls.filter((v): v is string => typeof v === 'string') : [],
    hasAudio: Boolean(obj.hasAudio),
    audioUrls: Array.isArray(obj.audioUrls) ? obj.audioUrls.filter((v): v is string => typeof v === 'string') : [],
    hasImages: Boolean(obj.hasImages),
    imageUrls: Array.isArray(obj.imageUrls) ? obj.imageUrls.filter((v): v is string => typeof v === 'string') : [],
    hasDocument: Boolean(obj.hasDocument),
    documentUrls: Array.isArray(obj.documentUrls) ? obj.documentUrls.filter((v): v is string => typeof v === 'string') : [],
  });
}
