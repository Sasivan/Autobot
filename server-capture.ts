import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const MAX_CAPTURE_FILE_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_CAPTURE_URL_LENGTH = 4000;

export const ALLOWED_CAPTURE_EXTENSIONS = new Set([
  // Documents & plain text
  '.pdf',
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.docx',
  '.xlsx',
  '.pptx',
  '.epub',
  // Images (SVG intentionally excluded)
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  // Audio
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.flac',
  '.aac',
  // Video
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
]);

const BLOCKED_MIME_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'application/x-msdownload',
  'application/x-executable',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-httpd-php',
]);

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

function isBlockedCaptureIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (!clean) return true;
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isBlockedCaptureIp(mapped);
  }
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) return true;
    if (clean.startsWith('ff')) return true;
    return false;
  }
  return true;
}

function stripMarkdownUrlArtifacts(raw: string): string {
  let s = raw.trim();
  // Full markdown link: [text](https://example.com)
  const fullMd = /^\[[^\]]*\]\((https?:\/\/[^)\s]+)\)$/i.exec(s);
  if (fullMd) return fullMd[1].trim();
  // Truncated/corrupted markdown link copy-paste: https://a](https://a or https://a](https://b)
  const splitIdx = s.indexOf('](');
  if (splitIdx > 0 && /^https?:\/\//i.test(s)) {
    s = s.slice(0, splitIdx).trim();
  }
  // Remove leading '[' or trailing unbalanced ']' / ')' / '>'
  if (s.startsWith('[') && /^\[https?:\/\//i.test(s)) {
    s = s.slice(1).trim();
  }
  s = s.replace(/\]+$/, '');
  if (s.endsWith(')')) {
    const opens = (s.match(/\(/g) || []).length;
    const closes = (s.match(/\)/g) || []).length;
    if (closes > opens) s = s.slice(0, -1).trim();
  }
  return s;
}

/**
 * Validates a URL for Stage 1A capture without normalizing tracking params,
 * stripping query strings, or classifying its platform/source type (those belong to 1B).
 */
export function validateCaptureUrl(
  rawInput: unknown
): { ok: true; original_url: string; capture_key: string } | { ok: false; error: string; code: string } {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'URL must be a text string.', code: 'invalid_url' };
  }
  const trimmed = stripMarkdownUrlArtifacts(rawInput);
  if (!trimmed) {
    return { ok: false, error: 'Enter an HTTP or HTTPS URL to capture.', code: 'empty_url' };
  }
  if (trimmed.length > MAX_CAPTURE_URL_LENGTH) {
    return {
      ok: false,
      error: `URL exceeds the maximum supported length of ${MAX_CAPTURE_URL_LENGTH} characters.`,
      code: 'url_too_long',
    };
  }
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) {
    return {
      ok: false,
      error: 'URL cannot contain spaces or control characters. Paste a single valid HTTP/HTTPS URL.',
      code: 'invalid_url',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Enter a valid absolute URL starting with https:// or http://.',
      code: 'invalid_url',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Unsupported URL scheme (${parsed.protocol}). Only http:// and https:// URLs can be captured.`,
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

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) {
    return { ok: false, error: 'URL is missing a hostname.', code: 'invalid_url' };
  }
  if (host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((sfx) => host.endsWith(sfx))) {
    return { ok: false, error: 'Local or private network URLs cannot be captured.', code: 'blocked_host' };
  }
  if (net.isIP(host)) {
    if (isBlockedCaptureIp(host)) {
      return { ok: false, error: 'Private, loopback, or link-local IP addresses cannot be captured.', code: 'blocked_host' };
    }
  } else if (!host.includes('.')) {
    return { ok: false, error: 'URL hostname must be a valid public domain.', code: 'invalid_url' };
  }

  // Exact trimmed URL string preserved verbatim; capture_key hashes it for reliable dedupe.
  const digest = crypto.createHash('sha256').update(trimmed, 'utf8').digest('hex');
  return {
    ok: true,
    original_url: trimmed,
    capture_key: `url:${digest}`,
  };
}

export function sanitizeDisplayFilename(rawName: string | null | undefined): string {
  const base = path.basename(String(rawName || 'upload').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim();
  return (cleaned || 'upload').slice(0, 180);
}

export function validateCaptureFileMeta(
  originalFilename: string,
  mimeType: string | null | undefined,
  sizeBytes: number
): { ok: true; displayName: string; ext: string; mime: string } | { ok: false; error: string; code: string } {
  const displayName = sanitizeDisplayFilename(originalFilename);
  const ext = path.extname(displayName).toLowerCase();
  if (!ext || !ALLOWED_CAPTURE_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `Unsupported file type (${ext || 'no extension'}). Allowed: PDF, TXT, MD, CSV, TSV, JSON, DOCX, XLSX, PPTX, EPUB, PNG/JPG/WEBP/GIF, MP3/WAV/M4A/OGG/FLAC/AAC, MP4/MOV/WEBM/MKV.`,
      code: 'unsupported_file_type',
    };
  }
  const normalizedMime = String(mimeType || 'application/octet-stream')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (BLOCKED_MIME_TYPES.has(normalizedMime)) {
    return {
      ok: false,
      error: `Blocked active MIME type (${normalizedMime}).`,
      code: 'blocked_mime_type',
    };
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return {
      ok: false,
      error: 'Uploaded file is empty.',
      code: 'empty_file',
    };
  }
  if (sizeBytes > MAX_CAPTURE_FILE_BYTES) {
    return {
      ok: false,
      error: `File exceeds the ${Math.round(MAX_CAPTURE_FILE_BYTES / (1024 * 1024))} MB capture limit.`,
      code: 'file_too_large',
    };
  }
  return {
    ok: true,
    displayName,
    ext,
    mime: normalizedMime || 'application/octet-stream',
  };
}

export function validateOptionalText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

export function resolveConfinedCapturePath(capturesDir: string, storedFilename: string): string | null {
  const safeBase = path.resolve(capturesDir);
  if (!storedFilename || storedFilename.includes('/') || storedFilename.includes('\\') || storedFilename.includes('..')) {
    return null;
  }
  const resolved = path.resolve(safeBase, storedFilename);
  if (!resolved.startsWith(safeBase + path.sep)) {
    return null;
  }
  return resolved;
}

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function generateStoredFilename(ext: string): string {
  const safeExt = ALLOWED_CAPTURE_EXTENSIONS.has(ext.toLowerCase()) ? ext.toLowerCase() : '';
  return `${crypto.randomUUID()}${safeExt}`;
}
