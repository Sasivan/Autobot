import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { extractText, getMeta } from 'unpdf';
import {
  cleanText,
  extractDomain,
  extractHtmlMetadata,
  parseGithubRepoUrl,
  safeHttpGet,
  sanitizeAndNormalizeUrl,
  validatePublicTargetUrl,
} from './server-resource-enrichment.ts';

const execFileAsync = promisify(execFile);

export const REPO_DOC_CACHE_TTL_S = 24 * 60 * 60; // 24 hours
export const ELIGIBLE_REPO_DOC_TYPES = new Set(['repository', 'document']);

const MAX_CLEAN_TEXT_CHARS = 120_000;
const MAX_EXCERPT_CHARS = 320;
const MAX_TREE_ENTRIES = 400;
const MAX_LINKS = 80;
const MAX_HEADINGS = 80;
const MAX_REMOTE_DOC_BYTES = 15 * 1024 * 1024; // 15 MB
const REMOTE_DOC_TIMEOUT_MS = 15_000;
const OFFICE_SCRIPT_PATH = path.resolve(process.cwd(), 'scripts', 'extract_office.py');
const USER_AGENT = 'HikidashiBot/1.0 (+local-first knowledge library)';

const TEXT_EXTENSIONS = new Set([
  'txt', 'log', 'rst', 'ini', 'cfg', 'conf', 'env', 'toml', 'yaml', 'yml', 'xml',
  'py', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'java', 'go', 'rs', 'c', 'cpp', 'h',
  'cs', 'rb', 'php', 'sql', 'sh', 'bash', 'css', 'scss', 'vue', 'svelte', 'gitignore',
  'dockerfile',
]);

const MANIFEST_FILES = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'cargo.toml',
  'go.mod',
  'composer.json',
  'gemfile',
  'pom.xml',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
]);

export type RepoDocKind = 'repository' | 'document';
export type RepoDocStatus = 'extracted' | 'partial' | 'unavailable' | 'failed';

export interface RepoDocHeading {
  level: 1 | 2 | 3;
  text: string;
}

export interface RepoDocStructure {
  headings: RepoDocHeading[];
  paragraph_count: number;
  list_item_count: number;
  code_block_count: number;
  table_count: number;
  code_languages: string[];
}

export interface RepoDocFileEntry {
  path: string;
  type: 'blob' | 'tree';
  size: number | null;
}

export interface RepoDocLink {
  url: string;
  text: string;
  kind: 'internal' | 'external' | 'social' | 'repo';
}

export interface RepoMeta {
  owner: string;
  repo: string;
  full_name: string;
  stars: number | null;
  forks: number | null;
  open_issues: number | null;
  watchers: number | null;
  archived: boolean;
  is_fork: boolean;
  homepage: string | null;
  topics: string[];
  languages: Record<string, number>;
  created_at: string | null;
  updated_at: string | null;
  pushed_at: string | null;
  readme_path: string | null;
  manifests: string[];
  dependencies: string[];
  tree_total_entries: number;
  tree_truncated: boolean;
  rate_limit_remaining: number | null;
}

export interface DocSheetSummary {
  name: string;
  row_count: number;
  col_count: number;
  sample_rows: string[][];
}

export interface DocMeta {
  mime_type: string | null;
  file_ext: string | null;
  creator: string | null;
  producer: string | null;
  subject: string | null;
  keywords: string[];
  created_at: string | null;
  modified_at: string | null;
  encrypted: boolean;
  has_text_layer: boolean;
  frontmatter: Record<string, string>;
  sheets: DocSheetSummary[];
  table_columns: string[];
  sample_rows: string[][];
  json_keys: string[];
}

export interface SourceForRepoDocLab {
  id: number;
  capture_id: number;
  platform: string;
  source_type: string;
  original_input: string;
  normalized_url: string | null;
  linked_shortcode: string | null;
  capture_input_kind: 'url' | 'file';
  capture_title: string | null;
  capture_original_filename: string | null;
  capture_stored_filename: string | null;
  capture_mime_type: string | null;
  capture_file_ext: string | null;
  capture_file_size_bytes: number | null;
}

export interface PreviousRepoDocExtraction {
  kind: RepoDocKind;
  status: RepoDocStatus;
  provider: string | null;
  title: string | null;
  description: string | null;
  owner_or_author: string | null;
  format_label: string | null;
  language: string | null;
  license: string | null;
  default_branch: string | null;
  canonical_url: string | null;
  clean_text: string;
  excerpt: string | null;
  word_count: number;
  char_count: number;
  line_count: number;
  page_count: number | null;
  reading_time_min: number;
  file_count: number;
  file_size_bytes: number | null;
  repo_meta: RepoMeta | null;
  doc_meta: DocMeta | null;
  structure: RepoDocStructure;
  file_tree: RepoDocFileEntry[];
  links: RepoDocLink[];
  provenance: Record<string, string>;
  http_status: number | null;
  final_url: string | null;
  cached_until: number | null;
  extracted_at: number | null;
  last_error: string | null;
}

export interface RepoDocExtractionPayload {
  kind: RepoDocKind;
  status: RepoDocStatus;
  provider: string | null;
  title: string | null;
  description: string | null;
  owner_or_author: string | null;
  format_label: string | null;
  language: string | null;
  license: string | null;
  default_branch: string | null;
  canonical_url: string | null;
  clean_text: string;
  excerpt: string | null;
  word_count: number;
  char_count: number;
  line_count: number;
  page_count: number | null;
  reading_time_min: number;
  file_count: number;
  file_size_bytes: number | null;
  repo_meta_json: RepoMeta | null;
  doc_meta_json: DocMeta | null;
  structure_json: RepoDocStructure;
  file_tree_json: RepoDocFileEntry[];
  links_json: RepoDocLink[];
  provenance_json: Record<string, string>;
  http_status: number | null;
  final_url: string | null;
  cache_ttl_seconds: number;
  cached_until: number | null;
  extracted_at: number | null;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
}

export interface RepoDocExtractOutcome {
  cached: boolean;
  payload: RepoDocExtractionPayload;
}

const EMPTY_STRUCTURE: RepoDocStructure = {
  headings: [],
  paragraph_count: 0,
  list_item_count: 0,
  code_block_count: 0,
  table_count: 0,
  code_languages: [],
};

function countWords(text: string): number {
  const m = text.match(/\S+/g);
  return m ? m.length : 0;
}

function readingTimeMin(words: number): number {
  if (words <= 0) return 0;
  return Math.max(1, Math.round(words / 220));
}

function makeExcerpt(text: string): string | null {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  if (flat.length <= MAX_EXCERPT_CHARS) return flat;
  return flat.slice(0, MAX_EXCERPT_CHARS).trimEnd() + '…';
}

function classifyLink(rawUrl: string, baseDomain: string | null): RepoDocLink['kind'] {
  if (parseGithubRepoUrl(rawUrl)) return 'repo';
  const d = (extractDomain(rawUrl) || '').toLowerCase();
  if (
    d === 'x.com' || d === 'twitter.com' || d === 'reddit.com' ||
    d === 'instagram.com' || d === 'youtube.com' || d === 'youtu.be' ||
    d === 'linkedin.com' || d === 'threads.net' || d === 'threads.com'
  ) {
    return 'social';
  }
  if (baseDomain && d === baseDomain.toLowerCase()) return 'internal';
  return 'external';
}

function extractUrlsFromText(text: string, baseDomain: string | null = null): RepoDocLink[] {
  const seen = new Set<string>();
  const out: RepoDocLink[] = [];
  const matches = text.match(/https?:\/\/[^\s<>'"\)\]]+/gi) || [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    const norm = sanitizeAndNormalizeUrl(cleaned);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push({ url: norm, text: extractDomain(norm) || norm.slice(0, 80), kind: classifyLink(norm, baseDomain) });
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

function parseMarkdown(raw: string, baseUrl?: string | null): {
  title: string | null;
  clean_text: string;
  frontmatter: Record<string, string>;
  structure: RepoDocStructure;
  links: RepoDocLink[];
} {
  let body = raw.replace(/\r\n/g, '\n');
  const frontmatter: Record<string, string> = {};

  // YAML frontmatter
  const fmMatch = /^---\n([\s\S]*?)\n---\n?/.exec(body);
  if (fmMatch) {
    for (const line of fmMatch[1].split('\n')) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (k && v && Object.keys(frontmatter).length < 25) {
          frontmatter[k.slice(0, 60)] = v.slice(0, 300);
        }
      }
    }
    body = body.slice(fmMatch[0].length);
  }

  const headings: RepoDocHeading[] = [];
  const codeLangs = new Set<string>();
  let codeBlocks = 0;
  let listItems = 0;
  let tableCount = 0;
  let inCode = false;
  let inTable = false;

  const lines = body.split('\n');
  for (const line of lines) {
    const fence = /^```([a-zA-Z0-9_+-]*)/.exec(line.trim());
    if (fence) {
      if (!inCode) {
        inCode = true;
        codeBlocks += 1;
        if (fence[1]) codeLangs.add(fence[1].toLowerCase().slice(0, 24));
      } else {
        inCode = false;
      }
      continue;
    }
    if (inCode) continue;

    const hMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line.trim());
    if (hMatch && headings.length < MAX_HEADINGS) {
      const lvl = Math.min(3, hMatch[1].length) as 1 | 2 | 3;
      const hTxt = hMatch[2].replace(/[*_`~]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
      if (hTxt) headings.push({ level: lvl, text: hTxt.slice(0, 200) });
      inTable = false;
      continue;
    }
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      listItems += 1;
      inTable = false;
      continue;
    }
    if (/^\s*\|.+\|\s*$/.test(line)) {
      if (!inTable) {
        tableCount += 1;
        inTable = true;
      }
      continue;
    }
    inTable = false;
  }

  // Extract markdown links
  const baseDomain = extractDomain(baseUrl || undefined);
  const seen = new Set<string>();
  const links: RepoDocLink[] = [];
  const linkRe = /\[([^\]]{1,160})\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(body)) !== null) {
    const target = sanitizeAndNormalizeUrl(m[2], baseUrl || undefined);
    if (!target || seen.has(target)) continue;
    seen.add(target);
    links.push({ url: target, text: cleanText(m[1], 120) || target.slice(0, 80), kind: classifyLink(target, baseDomain) });
    if (links.length >= MAX_LINKS) break;
  }
  for (const extra of extractUrlsFromText(body, baseDomain)) {
    if (links.length >= MAX_LINKS) break;
    if (!seen.has(extra.url)) {
      seen.add(extra.url);
      links.push(extra);
    }
  }

  // Produce readable clean text (strip markdown image/badge syntax, preserve text)
  const clean = body
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_CLEAN_TEXT_CHARS);

  const paragraphCount = clean.split(/\n\s*\n/).filter((p) => p.trim().length > 0).length;
  const title = frontmatter.title || headings.find((h) => h.level === 1)?.text || headings[0]?.text || null;

  return {
    title,
    clean_text: clean,
    frontmatter,
    structure: {
      headings,
      paragraph_count: paragraphCount,
      list_item_count: listItems,
      code_block_count: codeBlocks,
      table_count: tableCount,
      code_languages: [...codeLangs].slice(0, 20),
    },
    links,
  };
}

function resolveConfinedPath(baseDir: string, storedFilename: string): string | null {
  if (!storedFilename || storedFilename.includes('\0')) return null;
  const base = path.resolve(baseDir);
  const full = path.resolve(base, path.basename(storedFilename));
  if (full === base || !full.startsWith(base + path.sep)) return null;
  return full;
}

function failureOrPreserve(
  kind: RepoDocKind,
  provider: string | null,
  status: RepoDocStatus,
  httpStatus: number | null,
  finalUrl: string | null,
  error: string,
  checkedAt: number,
  previous: PreviousRepoDocExtraction | null,
  formatLabel: string | null = null
): RepoDocExtractOutcome {
  if (
    previous &&
    (previous.status === 'extracted' || previous.status === 'partial') &&
    (previous.clean_text.length > 0 || previous.file_tree.length > 0 || previous.title)
  ) {
    return {
      cached: false,
      payload: {
        kind: previous.kind,
        status: previous.status,
        provider: previous.provider,
        title: previous.title,
        description: previous.description,
        owner_or_author: previous.owner_or_author,
        format_label: previous.format_label,
        language: previous.language,
        license: previous.license,
        default_branch: previous.default_branch,
        canonical_url: previous.canonical_url,
        clean_text: previous.clean_text,
        excerpt: previous.excerpt,
        word_count: previous.word_count,
        char_count: previous.char_count,
        line_count: previous.line_count,
        page_count: previous.page_count,
        reading_time_min: previous.reading_time_min,
        file_count: previous.file_count,
        file_size_bytes: previous.file_size_bytes,
        repo_meta_json: previous.repo_meta,
        doc_meta_json: previous.doc_meta,
        structure_json: previous.structure,
        file_tree_json: previous.file_tree,
        links_json: previous.links,
        provenance_json: previous.provenance,
        http_status: httpStatus ?? previous.http_status,
        final_url: finalUrl ?? previous.final_url,
        cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
        cached_until: null,
        extracted_at: previous.extracted_at,
        last_checked_at: checkedAt,
        last_error: error,
        preserved_previous: true,
      },
    };
  }
  return {
    cached: false,
    payload: {
      kind,
      status,
      provider,
      title: null,
      description: null,
      owner_or_author: null,
      format_label: formatLabel,
      language: null,
      license: null,
      default_branch: null,
      canonical_url: null,
      clean_text: '',
      excerpt: null,
      word_count: 0,
      char_count: 0,
      line_count: 0,
      page_count: null,
      reading_time_min: 0,
      file_count: 0,
      file_size_bytes: null,
      repo_meta_json: null,
      doc_meta_json: null,
      structure_json: EMPTY_STRUCTURE,
      file_tree_json: [],
      links_json: [],
      provenance_json: {},
      http_status: httpStatus,
      final_url: finalUrl,
      cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
      cached_until: null,
      extracted_at: null,
      last_checked_at: checkedAt,
      last_error: error,
      preserved_previous: false,
    },
  };
}

async function safeGithubGet(url: string, accept = 'application/vnd.github+json'): Promise<{
  ok: boolean;
  status: number | null;
  body: string;
  rateRemaining: number | null;
  error: string | null;
}> {
  const check = await validatePublicTargetUrl(url);
  if (!check.ok) {
    return { ok: false, status: null, body: '', rateRemaining: null, error: check.reason };
  }
  try {
    const resp = await fetch(check.url.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(12_000),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    const rlRaw = resp.headers.get('x-ratelimit-remaining');
    const rateRemaining = rlRaw !== null && /^\d+$/.test(rlRaw) ? Number(rlRaw) : null;
    const text = (await resp.text()).slice(0, 2_000_000);
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        body: text,
        rateRemaining,
        error: `GitHub API returned HTTP ${resp.status}${resp.status === 403 && rateRemaining === 0 ? ' (anonymous rate limit exceeded)' : ''}.`,
      };
    }
    return { ok: true, status: resp.status, body: text, rateRemaining, error: null };
  } catch (err) {
    return {
      ok: false,
      status: null,
      body: '',
      rateRemaining: null,
      error: `GitHub request failed: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`,
    };
  }
}

async function safeHttpGetBuffer(startUrl: string): Promise<{
  ok: boolean;
  status: number | null;
  finalUrl: string;
  contentType: string;
  buffer: Buffer | null;
  error: string | null;
}> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= 4; hop++) {
    const check = await validatePublicTargetUrl(currentUrl);
    if (!check.ok) {
      return { ok: false, status: null, finalUrl: currentUrl, contentType: '', buffer: null, error: check.reason };
    }
    let resp: Response;
    try {
      resp = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(REMOTE_DOC_TIMEOUT_MS),
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
      });
    } catch (err) {
      return {
        ok: false,
        status: null,
        finalUrl: currentUrl,
        contentType: '',
        buffer: null,
        error: `Request failed: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`,
      };
    }
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      const next = loc ? sanitizeAndNormalizeUrl(loc, currentUrl) : null;
      if (!next) {
        return { ok: false, status: resp.status, finalUrl: currentUrl, contentType: '', buffer: null, error: `Invalid redirect (${resp.status}).` };
      }
      currentUrl = next;
      continue;
    }
    if (!resp.ok) {
      return { ok: false, status: resp.status, finalUrl: currentUrl, contentType: resp.headers.get('content-type') || '', buffer: null, error: `Document URL returned HTTP ${resp.status}.` };
    }
    const lenHdr = Number(resp.headers.get('content-length') || 0);
    if (lenHdr > MAX_REMOTE_DOC_BYTES) {
      return { ok: false, status: resp.status, finalUrl: currentUrl, contentType: '', buffer: null, error: `Remote document exceeds ${Math.round(MAX_REMOTE_DOC_BYTES / 1024 / 1024)} MB safety limit.` };
    }
    const ab = await resp.arrayBuffer();
    if (ab.byteLength > MAX_REMOTE_DOC_BYTES) {
      return { ok: false, status: resp.status, finalUrl: currentUrl, contentType: '', buffer: null, error: `Remote document exceeds ${Math.round(MAX_REMOTE_DOC_BYTES / 1024 / 1024)} MB safety limit.` };
    }
    return {
      ok: true,
      status: resp.status,
      finalUrl: currentUrl,
      contentType: (resp.headers.get('content-type') || '').toLowerCase(),
      buffer: Buffer.from(ab),
      error: null,
    };
  }
  return { ok: false, status: null, finalUrl: currentUrl, contentType: '', buffer: null, error: 'Too many redirects.' };
}

function extractDepsFromManifest(filename: string, raw: string): string[] {
  const deps: string[] = [];
  const lower = filename.toLowerCase();
  try {
    if (lower === 'package.json') {
      const pkg = JSON.parse(raw) as Record<string, unknown>;
      for (const sec of ['dependencies', 'devDependencies']) {
        const obj = pkg[sec];
        if (obj && typeof obj === 'object') {
          for (const k of Object.keys(obj as Record<string, unknown>)) {
            if (!deps.includes(k)) deps.push(k);
          }
        }
      }
    } else if (lower === 'requirements.txt') {
      for (const line of raw.split('\n')) {
        const clean = line.split('#')[0].trim();
        if (!clean) continue;
        const name = clean.split(/[<>=!~;\s\[]/)[0].trim();
        if (name && !deps.includes(name)) deps.push(name);
      }
    } else if (lower === 'pyproject.toml') {
      const m = /dependencies\s*=\s*\[([\s\S]*?)\]/i.exec(raw);
      if (m) {
        for (const item of m[1].match(/["']([^"']+)["']/g) || []) {
          const name = item.replace(/["']/g, '').split(/[<>=!~;\s\[]/)[0].trim();
          if (name && !deps.includes(name)) deps.push(name);
        }
      }
    } else if (lower === 'go.mod') {
      for (const line of raw.split('\n')) {
        const m = /^\s*([a-zA-Z0-9._\-/]+\.[a-zA-Z0-9._\-/]+)\s+v[\d.]/.exec(line);
        if (m && !deps.includes(m[1])) deps.push(m[1]);
      }
    } else if (lower === 'cargo.toml') {
      const m = /\[dependencies\]([\s\S]*?)(?:\n\[|$)/.exec(raw);
      if (m) {
        for (const line of m[1].split('\n')) {
          const k = /^([a-zA-Z0-9_-]+)\s*=/.exec(line.trim());
          if (k && !deps.includes(k[1])) deps.push(k[1]);
        }
      }
    }
  } catch {
    // Ignore malformed manifests
  }
  return deps.slice(0, 60);
}

async function extractGithubRepository(
  source: SourceForRepoDocLab,
  checkedAt: number,
  previous: PreviousRepoDocExtraction | null
): Promise<RepoDocExtractOutcome> {
  const targetUrl = source.normalized_url || source.original_input;
  const parsed = parseGithubRepoUrl(targetUrl);
  if (!parsed) {
    return failureOrPreserve(
      'repository',
      'github_api',
      'unavailable',
      null,
      targetUrl,
      'Not a valid GitHub repository URL (expected github.com/owner/repo).',
      checkedAt,
      previous,
      'GitHub Repo'
    );
  }

  const { owner, repo } = parsed;
  const apiBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const repoResp = await safeGithubGet(apiBase);

  if (!repoResp.ok) {
    return failureOrPreserve(
      'repository',
      'github_api',
      repoResp.status === 404 || repoResp.status === 403 ? 'unavailable' : 'failed',
      repoResp.status,
      apiBase,
      repoResp.error || 'Could not fetch GitHub repository.',
      checkedAt,
      previous,
      'GitHub Repo'
    );
  }

  let data: Record<string, any>;
  try {
    data = JSON.parse(repoResp.body);
  } catch {
    return failureOrPreserve('repository', 'github_api', 'failed', repoResp.status, apiBase, 'Malformed JSON returned by GitHub API.', checkedAt, previous, 'GitHub Repo');
  }

  const defaultBranch = typeof data.default_branch === 'string' && data.default_branch ? data.default_branch : 'main';
  const fullName = typeof data.full_name === 'string' ? data.full_name : `${owner}/${repo}`;
  const htmlUrl = typeof data.html_url === 'string' ? data.html_url : `https://github.com/${fullName}`;
  const provenance: Record<string, string> = {
    title: 'github_api.full_name',
    owner_or_author: 'github_api.owner.login',
    canonical_url: 'github_api.html_url',
    default_branch: 'github_api.default_branch',
  };
  if (data.description) provenance.description = 'github_api.description';
  if (data.language) provenance.language = 'github_api.language';
  if (data.license?.spdx_id || data.license?.name) provenance.license = 'github_api.license';

  // Parallel public requests: README, Languages, Tree
  const [readmeRes, langRes, treeRes] = await Promise.all([
    safeGithubGet(`${apiBase}/readme`),
    safeGithubGet(`${apiBase}/languages`),
    safeGithubGet(`${apiBase}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`),
  ]);

  let rateRemaining = treeRes.rateRemaining ?? langRes.rateRemaining ?? readmeRes.rateRemaining ?? repoResp.rateRemaining;
  const partialNotes: string[] = [];

  // Languages
  let languages: Record<string, number> = {};
  if (langRes.ok) {
    try {
      const parsedLangs = JSON.parse(langRes.body);
      if (parsedLangs && typeof parsedLangs === 'object' && !Array.isArray(parsedLangs)) {
        languages = parsedLangs as Record<string, number>;
        if (Object.keys(languages).length > 0) provenance.languages = 'github_api./languages';
      }
    } catch { /* ignore */ }
  }

  // Tree
  let fileTree: RepoDocFileEntry[] = [];
  let treeTotal = 0;
  let treeTruncated = false;
  const manifests: string[] = [];
  if (treeRes.ok) {
    try {
      const td = JSON.parse(treeRes.body) as { tree?: any[]; truncated?: boolean };
      const rawTree = Array.isArray(td.tree) ? td.tree : [];
      treeTotal = rawTree.length;
      treeTruncated = Boolean(td.truncated) || rawTree.length > MAX_TREE_ENTRIES;
      const mapped: RepoDocFileEntry[] = rawTree
        .filter((e) => e && typeof e.path === 'string')
        .map((e) => ({
          path: String(e.path),
          type: e.type === 'tree' ? 'tree' : 'blob',
          size: typeof e.size === 'number' ? e.size : null,
        }));
      // Identify root/top-level manifests
      for (const e of mapped) {
        if (e.type !== 'blob') continue;
        const depth = e.path.split('/').length;
        const base = path.posix.basename(e.path).toLowerCase();
        if (depth <= 2 && MANIFEST_FILES.has(base) && manifests.length < 15) {
          manifests.push(e.path);
        }
      }
      // Prioritize shallow entries then alphabetical
      mapped.sort((a, b) => {
        const da = a.path.split('/').length;
        const db = b.path.split('/').length;
        if (da !== db) return da - db;
        return a.path.localeCompare(b.path);
      });
      fileTree = mapped.slice(0, MAX_TREE_ENTRIES);
      provenance.file_tree = `github_api./git/trees/${defaultBranch}`;
    } catch { /* ignore */ }
  } else if (treeRes.status) {
    partialNotes.push(`tree HTTP ${treeRes.status}`);
  }

  // README
  let readmePath: string | null = null;
  let readmeRaw = '';
  let mdParsed: ReturnType<typeof parseMarkdown> = {
    title: null,
    clean_text: '',
    frontmatter: {},
    structure: EMPTY_STRUCTURE,
    links: [],
  };
  if (readmeRes.ok) {
    try {
      const rd = JSON.parse(readmeRes.body) as { path?: string; content?: string; encoding?: string };
      readmePath = typeof rd.path === 'string' ? rd.path : 'README.md';
      if (rd.encoding === 'base64' && typeof rd.content === 'string') {
        readmeRaw = Buffer.from(rd.content.replace(/\s+/g, ''), 'base64').toString('utf8');
      }
      if (readmeRaw) {
        mdParsed = parseMarkdown(readmeRaw, htmlUrl);
        provenance.clean_text = `github_api./readme (${readmePath})`;
        if (mdParsed.links.length > 0) provenance.links = readmePath;
      }
    } catch { /* ignore */ }
  } else if (readmeRes.status === 404) {
    partialNotes.push('no README found');
  } else if (readmeRes.status) {
    partialNotes.push(`README HTTP ${readmeRes.status}`);
  }

  // Fetch up to 2 root dependency manifests from raw.githubusercontent.com
  const deps: string[] = [];
  const rootManifests = manifests.filter((p) => !p.includes('/') && ['package.json', 'pyproject.toml', 'requirements.txt', 'cargo.toml', 'go.mod'].includes(p.toLowerCase()));
  for (const mf of rootManifests.slice(0, 2)) {
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(defaultBranch)}/${mf}`;
    const mfResp = await safeHttpGet(rawUrl, 'text/plain,*/*');
    if (mfResp.ok && mfResp.body) {
      for (const d of extractDepsFromManifest(mf, mfResp.body)) {
        if (!deps.includes(d)) deps.push(d);
      }
      if (deps.length > 0) provenance.dependencies = `raw:${mf}`;
    }
  }

  const wordCount = countWords(mdParsed.clean_text);
  const lineCount = mdParsed.clean_text ? mdParsed.clean_text.split('\n').length : 0;
  const repoMeta: RepoMeta = {
    owner: data.owner?.login || owner,
    repo: data.name || repo,
    full_name: fullName,
    stars: typeof data.stargazers_count === 'number' ? data.stargazers_count : null,
    forks: typeof data.forks_count === 'number' ? data.forks_count : null,
    open_issues: typeof data.open_issues_count === 'number' ? data.open_issues_count : null,
    watchers: typeof data.subscribers_count === 'number' ? data.subscribers_count : typeof data.watchers_count === 'number' ? data.watchers_count : null,
    archived: Boolean(data.archived),
    is_fork: Boolean(data.fork),
    homepage: typeof data.homepage === 'string' && data.homepage.trim() ? sanitizeAndNormalizeUrl(data.homepage) : null,
    topics: Array.isArray(data.topics) ? data.topics.map(String).slice(0, 25) : [],
    languages,
    created_at: typeof data.created_at === 'string' ? data.created_at : null,
    updated_at: typeof data.updated_at === 'string' ? data.updated_at : null,
    pushed_at: typeof data.pushed_at === 'string' ? data.pushed_at : null,
    readme_path: readmePath,
    manifests,
    dependencies: deps.slice(0, 60),
    tree_total_entries: treeTotal,
    tree_truncated: treeTruncated,
    rate_limit_remaining: rateRemaining,
  };

  // Merge homepage link if present
  const links = [...mdParsed.links];
  if (repoMeta.homepage && !links.some((l) => l.url === repoMeta.homepage) && links.length < MAX_LINKS) {
    links.unshift({ url: repoMeta.homepage, text: 'Repository homepage', kind: classifyLink(repoMeta.homepage, 'github.com') });
  }

  const status: RepoDocStatus = readmeRaw || fileTree.length > 0 ? (partialNotes.length > 0 && !readmeRaw ? 'partial' : 'extracted') : 'partial';

  return {
    cached: false,
    payload: {
      kind: 'repository',
      status,
      provider: 'github_api',
      title: fullName,
      description: cleanText(data.description, 500),
      owner_or_author: repoMeta.owner,
      format_label: 'GitHub Repo',
      language: typeof data.language === 'string' ? data.language : null,
      license: typeof data.license?.spdx_id === 'string' && data.license.spdx_id !== 'NOASSERTION'
        ? data.license.spdx_id
        : typeof data.license?.name === 'string' ? data.license.name : null,
      default_branch: defaultBranch,
      canonical_url: htmlUrl,
      clean_text: mdParsed.clean_text,
      excerpt: makeExcerpt(mdParsed.clean_text) || cleanText(data.description, MAX_EXCERPT_CHARS),
      word_count: wordCount,
      char_count: mdParsed.clean_text.length,
      line_count: lineCount,
      page_count: null,
      reading_time_min: readingTimeMin(wordCount),
      file_count: treeTotal || fileTree.length,
      file_size_bytes: typeof data.size === 'number' ? data.size * 1024 : null,
      repo_meta_json: repoMeta,
      doc_meta_json: null,
      structure_json: mdParsed.structure,
      file_tree_json: fileTree,
      links_json: links,
      provenance_json: provenance,
      http_status: repoResp.status,
      final_url: apiBase,
      cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
      cached_until: checkedAt + REPO_DOC_CACHE_TTL_S,
      extracted_at: checkedAt,
      last_checked_at: checkedAt,
      last_error: partialNotes.length > 0 ? `Partial repo data: ${partialNotes.join('; ')}` : null,
      preserved_previous: false,
    },
  };
}

function inferExt(source: SourceForRepoDocLab, contentType = ''): string {
  const fromCap = (source.capture_file_ext || '').toLowerCase().replace(/^\./, '');
  if (fromCap) return fromCap;
  const name = source.capture_original_filename || source.normalized_url || source.original_input || '';
  const m = /\.([a-zA-Z0-9]{1,10})(?:$|[?#])/.exec(name);
  if (m) return m[1].toLowerCase();
  if (contentType.includes('pdf')) return 'pdf';
  if (contentType.includes('markdown')) return 'md';
  if (contentType.includes('csv')) return 'csv';
  if (contentType.includes('json')) return 'json';
  if (contentType.includes('html')) return 'html';
  if (contentType.includes('wordprocessingml')) return 'docx';
  if (contentType.includes('spreadsheetml')) return 'xlsx';
  if (contentType.includes('presentationml')) return 'pptx';
  if (contentType.includes('text/plain')) return 'txt';
  return '';
}

function parseCsvRows(raw: string): { headers: string[]; rows: string[][]; rowCount: number } {
  const lines = raw.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQ = !inQ;
        }
      } else if (ch === ',' && !inQ) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  if (lines.length === 0) return { headers: [], rows: [], rowCount: 0 };
  const headers = parseLine(lines[0]).slice(0, 25);
  const dataLines = lines.slice(1);
  const rows = dataLines.slice(0, 15).map((l) => parseLine(l).slice(0, 25));
  return { headers, rows, rowCount: dataLines.length };
}

function heuristicPdfHeadings(text: string): RepoDocHeading[] {
  const headings: RepoDocHeading[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length < 4 || trimmed.length > 100) continue;
    if (/^\d+(?:\.\d+){0,2}\s+[A-Z]/.test(trimmed)) {
      const depth = (trimmed.split(' ')[0].match(/\./g) || []).length;
      headings.push({ level: Math.min(3, depth + 1) as 1 | 2 | 3, text: trimmed });
    } else if (/^(?:abstract|introduction|conclusion|references|summary|overview|methodology|results|background)\b/i.test(trimmed)) {
      headings.push({ level: 2, text: trimmed });
    }
    if (headings.length >= 40) break;
  }
  return headings;
}

async function extractPdfBuffer(
  buf: Buffer,
  fileSize: number,
  source: SourceForRepoDocLab,
  finalUrl: string | null,
  httpStatus: number | null,
  checkedAt: number,
  previous: PreviousRepoDocExtraction | null
): Promise<RepoDocExtractOutcome> {
  try {
    const uint8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const [textRes, metaRes] = await Promise.all([
      extractText(uint8, { mergePages: false }),
      getMeta(uint8).catch(() => ({ info: {}, metadata: null })),
    ]);

    const pages = Array.isArray(textRes.text) ? textRes.text : [String(textRes.text || '')];
    const pageCount = textRes.totalPages || pages.length;
    const joined = pages
      .map((p, idx) => (pages.length > 1 ? `[Page ${idx + 1}]\n${p.trim()}` : p.trim()))
      .filter((p) => p.length > 0)
      .join('\n\n')
      .slice(0, MAX_CLEAN_TEXT_CHARS);

    const info = (metaRes?.info || {}) as Record<string, any>;
    const title = cleanText(info.Title || source.capture_title || source.capture_original_filename, 300);
    const author = cleanText(info.Author, 200);
    const subject = cleanText(info.Subject, 400);
    const producer = cleanText(info.Producer || info.Creator, 200);
    const keywords = typeof info.Keywords === 'string'
      ? info.Keywords.split(/[,;]/).map((k) => k.trim()).filter(Boolean).slice(0, 20)
      : [];

    const hasTextLayer = joined.replace(/\[Page \d+\]/g, '').trim().length > 0;
    const wordCount = countWords(joined);
    const lineCount = joined ? joined.split('\n').length : 0;
    const headings = hasTextLayer ? heuristicPdfHeadings(joined) : [];
    const links = hasTextLayer ? extractUrlsFromText(joined) : [];

    const provenance: Record<string, string> = {
      page_count: 'unpdf.totalPages',
      clean_text: hasTextLayer ? 'unpdf.extractText' : 'none (no embedded text layer)',
    };
    if (info.Title) provenance.title = 'pdf.info.Title';
    if (info.Author) provenance.author = 'pdf.info.Author';
    if (info.Subject) provenance.subject = 'pdf.info.Subject';
    if (info.Producer || info.Creator) provenance.producer = 'pdf.info.Producer';

    const docMeta: DocMeta = {
      mime_type: source.capture_mime_type || 'application/pdf',
      file_ext: 'pdf',
      creator: cleanText(info.Creator, 200),
      producer,
      subject,
      keywords,
      created_at: typeof info.CreationDate === 'string' ? info.CreationDate.slice(0, 64) : null,
      modified_at: typeof info.ModDate === 'string' ? info.ModDate.slice(0, 64) : null,
      encrypted: false,
      has_text_layer: hasTextLayer,
      frontmatter: {},
      sheets: [],
      table_columns: [],
      sample_rows: [],
      json_keys: [],
    };

    const status: RepoDocStatus = hasTextLayer ? 'extracted' : 'partial';
    const note = hasTextLayer
      ? null
      : 'PDF contains no extractable text layer (may be scanned images — OCR is not run automatically on PDFs yet).';

    return {
      cached: false,
      payload: {
        kind: 'document',
        status,
        provider: 'pdf_unpdf',
        title,
        description: subject,
        owner_or_author: author,
        format_label: 'PDF',
        language: null,
        license: null,
        default_branch: null,
        canonical_url: source.normalized_url || null,
        clean_text: joined,
        excerpt: makeExcerpt(joined) || subject,
        word_count: wordCount,
        char_count: joined.length,
        line_count: lineCount,
        page_count: pageCount,
        reading_time_min: readingTimeMin(wordCount),
        file_count: pageCount,
        file_size_bytes: fileSize,
        repo_meta_json: null,
        doc_meta_json: docMeta,
        structure_json: {
          headings,
          paragraph_count: joined ? joined.split(/\n\s*\n/).filter(Boolean).length : 0,
          list_item_count: (joined.match(/^\s*(?:[-•*]|\d+\.)\s+/gm) || []).length,
          code_block_count: 0,
          table_count: 0,
          code_languages: [],
        },
        file_tree_json: pages.slice(0, 100).map((p, idx) => ({
          path: `Page ${idx + 1}`,
          type: 'blob',
          size: p.length,
        })),
        links_json: links,
        provenance_json: provenance,
        http_status: httpStatus,
        final_url: finalUrl,
        cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
        cached_until: checkedAt + REPO_DOC_CACHE_TTL_S,
        extracted_at: checkedAt,
        last_checked_at: checkedAt,
        last_error: note,
        preserved_previous: false,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isEncrypted = /password|encrypt/i.test(msg);
    return failureOrPreserve(
      'document',
      'pdf_unpdf',
      isEncrypted ? 'unavailable' : 'failed',
      httpStatus,
      finalUrl,
      isEncrypted ? 'PDF is password-protected or encrypted.' : `PDF extraction failed: ${msg.slice(0, 180)}`,
      checkedAt,
      previous,
      'PDF'
    );
  }
}

async function extractDocument(
  source: SourceForRepoDocLab,
  capturesDir: string,
  checkedAt: number,
  previous: PreviousRepoDocExtraction | null
): Promise<RepoDocExtractOutcome> {
  let buf: Buffer | null = null;
  let tempFileToDelete: string | null = null;
  let finalUrl: string | null = null;
  let httpStatus: number | null = null;
  let contentType = source.capture_mime_type || '';
  let localPath: string | null = null;

  if (source.capture_input_kind === 'file' && source.capture_stored_filename) {
    localPath = resolveConfinedPath(capturesDir, source.capture_stored_filename);
    if (!localPath || !fs.existsSync(localPath)) {
      return failureOrPreserve('document', null, 'unavailable', null, null, 'Stored document file is missing from local storage.', checkedAt, previous, 'Document');
    }
    try {
      buf = fs.readFileSync(localPath);
    } catch (err) {
      return failureOrPreserve('document', null, 'failed', null, null, `Could not read stored file: ${err instanceof Error ? err.message : String(err)}`, checkedAt, previous, 'Document');
    }
  } else {
    const url = source.normalized_url || source.original_input;
    const remote = await safeHttpGetBuffer(url);
    if (!remote.ok || !remote.buffer) {
      return failureOrPreserve('document', null, remote.status === 404 || remote.status === 403 ? 'unavailable' : 'failed', remote.status, remote.finalUrl, remote.error || 'Could not download remote document.', checkedAt, previous, 'Document');
    }
    buf = remote.buffer;
    finalUrl = remote.finalUrl;
    httpStatus = remote.status;
    contentType = remote.contentType;
  }

  const ext = inferExt(source, contentType);
  const fileSize = buf.byteLength;

  try {
    // 1. PDF
    if (ext === 'pdf' || buf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return await extractPdfBuffer(buf, fileSize, source, finalUrl, httpStatus, checkedAt, previous);
    }

    // 2. Office / EPUB ZIP-XML archives (.docx, .xlsx, .pptx, .epub)
    if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx' || ext === 'epub') {
      let targetPath = localPath;
      if (!targetPath) {
        const tmpDir = path.resolve(capturesDir, '.tmp');
        fs.mkdirSync(tmpDir, { recursive: true });
        targetPath = path.join(tmpDir, `stage1g_${source.id}_${Date.now()}.${ext}`);
        fs.writeFileSync(targetPath, buf);
        tempFileToDelete = targetPath;
      }
      const { stdout } = await execFileAsync('python3', [OFFICE_SCRIPT_PATH, targetPath, ext], {
        timeout: 20_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      const out = JSON.parse(stdout || '{}') as Record<string, any>;
      if (!out.ok) {
        return failureOrPreserve('document', 'office_xml', 'failed', httpStatus, finalUrl, String(out.error || 'Office extraction failed.'), checkedAt, previous, ext.toUpperCase());
      }
      const clean = String(out.clean_text || '').slice(0, MAX_CLEAN_TEXT_CHARS);
      const words = countWords(clean);
      const docMeta: DocMeta = {
        mime_type: contentType || null,
        file_ext: ext,
        creator: out.author || null,
        producer: 'office_xml',
        subject: out.description || null,
        keywords: Array.isArray(out.keywords) ? out.keywords : [],
        created_at: out.created_at || null,
        modified_at: out.modified_at || null,
        encrypted: false,
        has_text_layer: clean.trim().length > 0,
        frontmatter: {},
        sheets: Array.isArray(out.sheets) ? out.sheets : [],
        table_columns: [],
        sample_rows: [],
        json_keys: [],
      };
      return {
        cached: false,
        payload: {
          kind: 'document',
          status: clean.trim().length > 0 ? 'extracted' : 'partial',
          provider: 'office_xml',
          title: cleanText(out.title || source.capture_title || source.capture_original_filename, 300),
          description: cleanText(out.description, 400),
          owner_or_author: cleanText(out.author, 200),
          format_label: String(out.format || ext.toUpperCase()),
          language: null,
          license: null,
          default_branch: null,
          canonical_url: finalUrl,
          clean_text: clean,
          excerpt: makeExcerpt(clean),
          word_count: words,
          char_count: clean.length,
          line_count: clean ? clean.split('\n').length : 0,
          page_count: typeof out.page_count === 'number' ? out.page_count : null,
          reading_time_min: readingTimeMin(words),
          file_count: Array.isArray(out.file_entries) ? out.file_entries.length : 1,
          file_size_bytes: fileSize,
          repo_meta_json: null,
          doc_meta_json: docMeta,
          structure_json: {
            headings: Array.isArray(out.headings) ? out.headings.slice(0, MAX_HEADINGS) : [],
            paragraph_count: Number(out.paragraph_count || 0),
            list_item_count: Number(out.list_item_count || 0),
            code_block_count: 0,
            table_count: Number(out.table_count || 0),
            code_languages: [],
          },
          file_tree_json: Array.isArray(out.file_entries) ? out.file_entries.slice(0, MAX_TREE_ENTRIES) : [],
          links_json: Array.isArray(out.links) ? out.links.slice(0, MAX_LINKS) : [],
          provenance_json: out.provenance && typeof out.provenance === 'object' ? out.provenance : {},
          http_status: httpStatus,
          final_url: finalUrl,
          cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
          cached_until: checkedAt + REPO_DOC_CACHE_TTL_S,
          extracted_at: checkedAt,
          last_checked_at: checkedAt,
          last_error: null,
          preserved_previous: false,
        },
      };
    }

    // 3. Markdown
    if (ext === 'md' || ext === 'markdown') {
      const raw = buf.toString('utf8');
      const md = parseMarkdown(raw, finalUrl);
      const words = countWords(md.clean_text);
      const provenance: Record<string, string> = { clean_text: 'markdown_parser' };
      if (md.frontmatter.title) provenance.title = 'yaml_frontmatter.title';
      else if (md.title) provenance.title = 'heading_h1';
      if (md.frontmatter.author) provenance.owner_or_author = 'yaml_frontmatter.author';
      if (md.links.length) provenance.links = 'markdown_links';
      return {
        cached: false,
        payload: {
          kind: 'document',
          status: 'extracted',
          provider: 'markdown_parser',
          title: cleanText(md.title || source.capture_title || source.capture_original_filename, 300),
          description: cleanText(md.frontmatter.description || null, 400),
          owner_or_author: cleanText(md.frontmatter.author || null, 200),
          format_label: 'Markdown',
          language: md.frontmatter.lang || null,
          license: null,
          default_branch: null,
          canonical_url: finalUrl,
          clean_text: md.clean_text,
          excerpt: makeExcerpt(md.clean_text),
          word_count: words,
          char_count: md.clean_text.length,
          line_count: raw.split('\n').length,
          page_count: 1,
          reading_time_min: readingTimeMin(words),
          file_count: 1,
          file_size_bytes: fileSize,
          repo_meta_json: null,
          doc_meta_json: {
            mime_type: contentType || 'text/markdown',
            file_ext: ext,
            creator: md.frontmatter.author || null,
            producer: 'markdown_parser',
            subject: md.frontmatter.description || null,
            keywords: [],
            created_at: md.frontmatter.date || null,
            modified_at: null,
            encrypted: false,
            has_text_layer: true,
            frontmatter: md.frontmatter,
            sheets: [],
            table_columns: [],
            sample_rows: [],
            json_keys: [],
          },
          structure_json: md.structure,
          file_tree_json: [{ path: source.capture_original_filename || 'document.md', type: 'blob', size: fileSize }],
          links_json: md.links,
          provenance_json: provenance,
          http_status: httpStatus,
          final_url: finalUrl,
          cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
          cached_until: checkedAt + REPO_DOC_CACHE_TTL_S,
          extracted_at: checkedAt,
          last_checked_at: checkedAt,
          last_error: null,
          preserved_previous: false,
        },
      };
    }

    // 4. CSV / TSV
    if (ext === 'csv' || ext === 'tsv') {
      const raw = buf.toString('utf8');
      const delimNormalized = ext === 'tsv' ? raw.replace(/\t/g, ',') : raw;
      const parsed = parseCsvRows(delimNormalized);
      const preview = [parsed.headers.join(' | '), ...parsed.rows.map((r) => r.join(' | '))].filter(Boolean).join('\n').slice(0, MAX_CLEAN_TEXT_CHARS);
      const words = countWords(preview);
      return {
        cached: false,
        payload: {
          kind: 'document',
          status: 'extracted',
          provider: 'csv_parser',
          title: cleanText(source.capture_title || source.capture_original_filename, 300),
          description: `${parsed.rowCount} data rows × ${parsed.headers.length} columns`,
          owner_or_author: null,
          format_label: ext.toUpperCase(),
          language: null,
          license: null,
          default_branch: null,
          canonical_url: finalUrl,
          clean_text: preview,
          excerpt: makeExcerpt(preview),
          word_count: words,
          char_count: preview.length,
          line_count: raw.split('\n').length,
          page_count: 1,
          reading_time_min: readingTimeMin(words),
          file_count: 1,
          file_size_bytes: fileSize,
          repo_meta_json: null,
          doc_meta_json: {
            mime_type: contentType || 'text/csv',
            file_ext: ext,
            creator: null,
            producer: 'csv_parser',
            subject: null,
            keywords: [],
            created_at: null,
            modified_at: null,
            encrypted: false,
            has_text_layer: true,
            frontmatter: {},
            sheets: [],
            table_columns: parsed.headers,
            sample_rows: parsed.rows,
            json_keys: [],
          },
          structure_json: {
            headings: [],
            paragraph_count: 0,
            list_item_count: 0,
            code_block_count: 0,
            table_count: 1,
            code_languages: [],
          },
          file_tree_json: [{ path: source.capture_original_filename || `data.${ext}`, type: 'blob', size: fileSize }],
          links_json: extractUrlsFromText(raw),
          provenance_json: { clean_text: 'csv_parser', table_columns: 'csv_header_row' },
          http_status: httpStatus,
          final_url: finalUrl,
          cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
          cached_until: checkedAt + REPO_DOC_CACHE_TTL_S,
          extracted_at: checkedAt,
          last_checked_at: checkedAt,
          last_error: null,
          preserved_previous: false,
        },
      };
    }

    // 5. JSON
    if (ext === 'json') {
      const raw = buf.toString('utf8');
      let parsed: unknown = null;
      let keys: string[] = [];
      let desc = 'JSON document';
      let pretty = raw;
      try {
        parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          desc = `JSON array (${parsed.length} items)`;
          if (parsed[0] && typeof parsed[0] === 'object') keys = Object.keys(parsed[0] as Record<string, unknown>).slice(0, 30);
        } else if (parsed && typeof parsed === 'object') {
          keys = Object.keys(parsed as Record<string, unknown>).slice(0, 30);
          desc = `JSON object (${keys.length} top-level keys)`;
        }
        pretty = JSON.stringify(parsed, null, 2);
      } catch {
        desc = 'Unparseable JSON (returned raw text)';
      }
      const clean = pretty.slice(0, MAX_CLEAN_TEXT_CHARS);
      const words = countWords(clean);
      return {
        cached: false,
        payload: {
          kind: 'document',
          status: parsed !== null ? 'extracted' : 'partial',
          provider: 'json_parser',
          title: cleanText(source.capture_title || source.capture_original_filename, 300),
          description: desc,
          owner_or_author: null,
          format_label: 'JSON',
          language: null,
          license: null,
          default_branch: null,
          canonical_url: finalUrl,
          clean_text: clean,
          excerpt: makeExcerpt(clean),
          word_count: words,
          char_count: clean.length,
          line_count: clean.split('\n').length,
          page_count: 1,
          reading_time_min: readingTimeMin(words),
          file_count: 1,
          file_size_bytes: fileSize,
          repo_meta_json: null,
          doc_meta_json: {
            mime_type: contentType || 'application/json',
            file_ext: 'json',
            creator: null,
            producer: 'json_parser',
            subject: desc,
            keywords: [],
            created_at: null,
            modified_at: null,
            encrypted: false,
            has_text_layer: true,
            frontmatter: {},
            sheets: [],
            table_columns: [],
            sample_rows: [],
            json_keys: keys,
          },
          structure_json: { ...EMPTY_STRUCTURE, code_block_count: 1, code_languages: ['json'] },
          file_tree_json: [{ path: source.capture_original_filename || 'data.json', type: 'blob', size: fileSize }],
          links_json: extractUrlsFromText(raw),
          provenance_json: { clean_text: 'json_parser', json_keys: 'json.top_level_keys' },
          http_status: httpStatus,
          final_url: finalUrl,
          cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
          cached_until: checkedAt + REPO_DOC_CACHE_TTL_S,
          extracted_at: checkedAt,
          last_checked_at: checkedAt,
          last_error: null,
          preserved_previous: false,
        },
      };
    }

    // 6. Local HTML document
    if (ext === 'html' || ext === 'htm') {
      const raw = buf.toString('utf8');
      const meta = extractHtmlMetadata(raw, finalUrl || 'https://local.invalid/');
      const stripped = raw
        .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_CLEAN_TEXT_CHARS);
      const words = countWords(stripped);
      return {
        cached: false,
        payload: {
          kind: 'document',
          status: 'extracted',
          provider: 'html_doc_parser',
          title: cleanText(meta.official_title || source.capture_title || source.capture_original_filename, 300),
          description: meta.description,
          owner_or_author: null,
          format_label: 'HTML',
          language: null,
          license: null,
          default_branch: null,
          canonical_url: finalUrl,
          clean_text: stripped,
          excerpt: makeExcerpt(stripped),
          word_count: words,
          char_count: stripped.length,
          line_count: raw.split('\n').length,
          page_count: 1,
          reading_time_min: readingTimeMin(words),
          file_count: 1,
          file_size_bytes: fileSize,
          repo_meta_json: null,
          doc_meta_json: {
            mime_type: contentType || 'text/html',
            file_ext: ext,
            creator: null,
            producer: 'html_doc_parser',
            subject: meta.description,
            keywords: [],
            created_at: null,
            modified_at: null,
            encrypted: false,
            has_text_layer: stripped.length > 0,
            frontmatter: {},
            sheets: [],
            table_columns: [],
            sample_rows: [],
            json_keys: [],
          },
          structure_json: EMPTY_STRUCTURE,
          file_tree_json: [{ path: source.capture_original_filename || 'document.html', type: 'blob', size: fileSize }],
          links_json: extractUrlsFromText(raw),
          provenance_json: { clean_text: 'html_doc_parser', title: meta.official_title ? 'html_meta.title/og:title' : 'filename' },
          http_status: httpStatus,
          final_url: finalUrl,
          cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
          cached_until: checkedAt + REPO_DOC_CACHE_TTL_S,
          extracted_at: checkedAt,
          last_checked_at: checkedAt,
          last_error: null,
          preserved_previous: false,
        },
      };
    }

    // 7. Plain text & code files (check null-byte safety so we don't dump binaries)
    const sampleCheck = buf.subarray(0, 2048);
    const hasNull = sampleCheck.includes(0);
    if (!hasNull && (TEXT_EXTENSIONS.has(ext) || contentType.startsWith('text/'))) {
      const raw = buf.toString('utf8');
      const clean = raw.slice(0, MAX_CLEAN_TEXT_CHARS);
      const words = countWords(clean);
      return {
        cached: false,
        payload: {
          kind: 'document',
          status: 'extracted',
          provider: 'text_parser',
          title: cleanText(source.capture_title || source.capture_original_filename, 300),
          description: `${raw.split('\n').length} lines · ${ext.toUpperCase() || 'TXT'}`,
          owner_or_author: null,
          format_label: ext ? ext.toUpperCase() : 'Text',
          language: null,
          license: null,
          default_branch: null,
          canonical_url: finalUrl,
          clean_text: clean,
          excerpt: makeExcerpt(clean),
          word_count: words,
          char_count: clean.length,
          line_count: raw.split('\n').length,
          page_count: 1,
          reading_time_min: readingTimeMin(words),
          file_count: 1,
          file_size_bytes: fileSize,
          repo_meta_json: null,
          doc_meta_json: {
            mime_type: contentType || 'text/plain',
            file_ext: ext || 'txt',
            creator: null,
            producer: 'text_parser',
            subject: null,
            keywords: [],
            created_at: null,
            modified_at: null,
            encrypted: false,
            has_text_layer: true,
            frontmatter: {},
            sheets: [],
            table_columns: [],
            sample_rows: [],
            json_keys: [],
          },
          structure_json: {
            ...EMPTY_STRUCTURE,
            paragraph_count: clean.split(/\n\s*\n/).filter(Boolean).length,
          },
          file_tree_json: [{ path: source.capture_original_filename || `document.${ext || 'txt'}`, type: 'blob', size: fileSize }],
          links_json: extractUrlsFromText(raw),
          provenance_json: { clean_text: 'text_parser' },
          http_status: httpStatus,
          final_url: finalUrl,
          cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
          cached_until: checkedAt + REPO_DOC_CACHE_TTL_S,
          extracted_at: checkedAt,
          last_checked_at: checkedAt,
          last_error: null,
          preserved_previous: false,
        },
      };
    }

    return failureOrPreserve(
      'document',
      null,
      'unavailable',
      httpStatus,
      finalUrl,
      `Unsupported document format (.${ext || 'unknown'}, ${contentType || 'unknown MIME'}). Supported: PDF, Markdown, TXT, CSV/TSV, JSON, HTML, DOCX, XLSX, PPTX, EPUB.`,
      checkedAt,
      previous,
      ext ? ext.toUpperCase() : 'Binary'
    );
  } finally {
    if (tempFileToDelete && fs.existsSync(tempFileToDelete)) {
      try { fs.unlinkSync(tempFileToDelete); } catch { /* ignore */ }
    }
  }
}

export async function extractRepoOrDocument(
  source: SourceForRepoDocLab,
  options: {
    capturesDir: string;
    previous?: PreviousRepoDocExtraction | null;
    force?: boolean;
  }
): Promise<RepoDocExtractOutcome> {
  const checkedAt = Math.floor(Date.now() / 1000);
  const previous = options.previous || null;
  const kind: RepoDocKind = source.source_type === 'repository' ? 'repository' : 'document';

  // Return cached extraction when within 24h TTL and not forced
  if (
    !options.force &&
    previous &&
    (previous.status === 'extracted' || previous.status === 'partial') &&
    previous.cached_until &&
    previous.cached_until > checkedAt
  ) {
    return {
      cached: true,
      payload: {
        kind: previous.kind,
        status: previous.status,
        provider: previous.provider,
        title: previous.title,
        description: previous.description,
        owner_or_author: previous.owner_or_author,
        format_label: previous.format_label,
        language: previous.language,
        license: previous.license,
        default_branch: previous.default_branch,
        canonical_url: previous.canonical_url,
        clean_text: previous.clean_text,
        excerpt: previous.excerpt,
        word_count: previous.word_count,
        char_count: previous.char_count,
        line_count: previous.line_count,
        page_count: previous.page_count,
        reading_time_min: previous.reading_time_min,
        file_count: previous.file_count,
        file_size_bytes: previous.file_size_bytes,
        repo_meta_json: previous.repo_meta,
        doc_meta_json: previous.doc_meta,
        structure_json: previous.structure,
        file_tree_json: previous.file_tree,
        links_json: previous.links,
        provenance_json: previous.provenance,
        http_status: previous.http_status,
        final_url: previous.final_url,
        cache_ttl_seconds: REPO_DOC_CACHE_TTL_S,
        cached_until: previous.cached_until,
        extracted_at: previous.extracted_at,
        last_checked_at: checkedAt,
        last_error: previous.last_error,
        preserved_previous: false,
      },
    };
  }

  if (kind === 'repository') {
    return extractGithubRepository(source, checkedAt, previous);
  }
  return extractDocument(source, options.capturesDir, checkedAt, previous);
}
