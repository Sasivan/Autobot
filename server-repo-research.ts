import { marked, type Token, type Tokens } from 'marked';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';
import { z } from 'zod';
import {
  cleanText,
  extractDomain,
  parseGithubRepoUrl,
  sanitizeAndNormalizeUrl,
  validatePublicTargetUrl,
} from './server-resource-enrichment.ts';
import {
  ADOPTED_RESEARCH_DEPENDENCIES,
  RESEARCH_CACHE_TTL_S,
  analyzeHtmlWithLinkedom,
  checkRobotsTxt,
  normalizeCacheKeyUrl,
  safeFetchWithTrace,
  stripLoneSurrogates,
  type ResearchDependencyInfo,
  type ResearchErrorKind,
  type VerificationCheckItem,
} from './server-research-lab.ts';

const GITHUB_API_ACCEPT = 'application/vnd.github+json';
const RAW_TEXT_ACCEPT = 'text/plain, text/markdown, application/json, application/xml, */*;q=0.5';
const MAX_RAW_FILE_BYTES = 220 * 1024; // 220 KB per README/manifest
const MAX_MANIFEST_DEPS = 80;
const MAX_RELATED_RESOURCES = 35;

export interface ExtendedResearchDependencyInfo extends Omit<ResearchDependencyInfo, 'stage'> {
  stage: '3A' | '3B' | '3C' | '3D' | '3A & 3B' | '3C & 3D' | '3A–3D';
}

export const ADOPTED_BATCH_3B_DEPENDENCIES: ExtendedResearchDependencyInfo[] = [
  ...ADOPTED_RESEARCH_DEPENDENCIES.map((d) => ({
    ...d,
    stage: (d.name === 'zod' || d.name === 'normalize-url' || d.name === 'tldts' || d.name === 'linkedom'
      ? '3A–3D'
      : d.stage) as ExtendedResearchDependencyInfo['stage'],
  })),
  {
    name: 'marked',
    version: '17+',
    license: 'MIT',
    repository: 'https://github.com/markedjs/marked',
    offline_capable: true,
    stage: '3C & 3D',
    purpose: 'Zero-dependency Markdown lexer/AST parser for safe README headings, install commands, badges, code blocks, and related link extraction.',
  },
  {
    name: 'smol-toml',
    version: '1+',
    license: 'BSD-3-Clause',
    repository: 'https://github.com/squirrelchat/smol-toml',
    offline_capable: true,
    stage: '3C',
    purpose: 'Zero-dependency TOML v1.1 parser for offline Python pyproject.toml and Rust Cargo.toml manifest and dependency extraction.',
  },
  {
    name: 'yaml',
    version: '2+',
    license: 'ISC',
    repository: 'https://github.com/eemeli/yaml',
    offline_capable: true,
    stage: '3C',
    purpose: 'Zero-dependency YAML 1.1/1.2 parser for CITATION.cff, docker-compose.yml, mkdocs.yml, and workflow manifests.',
  },
];

// ---------- Zod Schemas ----------

export const AnalyzeRepoSchema = z
  .object({
    registry_id: z.number().int().positive().optional().nullable(),
    url: z.string().trim().max(2048).optional().nullable(),
    force: z.boolean().optional().default(false),
  })
  .refine((d) => Boolean(d.registry_id || (d.url && d.url.trim())), {
    message: 'Provide a public repository URL or select a repository resource.',
  });

export const ResearchResourceSchema = z
  .object({
    registry_id: z.number().int().positive().optional().nullable(),
    url: z.string().trim().max(2048).optional().nullable(),
    name: z.string().trim().max(240).optional().nullable(),
    force: z.boolean().optional().default(false),
    offline_only: z.boolean().optional().default(false),
  })
  .refine((d) => Boolean(d.registry_id || (d.url && d.url.trim())), {
    message: 'Provide a public http(s) URL or select a canonical resource.',
  });

// ---------- Types ----------

export interface ReadmeAnalysis {
  present: boolean;
  path?: string | null;
  source_url?: string | null;
  title?: string | null;
  summary?: string | null;
  word_count: number;
  heading_count: number;
  headings: Array<{ depth: number; text: string }>;
  code_block_count: number;
  code_languages: string[];
  install_commands: string[];
  badges_count: number;
  links_count: number;
  docs_links: string[];
  related_links: string[];
  truncated?: boolean;
}

export interface ManifestDependency {
  name: string;
  spec: string;
  scope: 'runtime' | 'dev' | 'optional' | 'peer' | 'container';
}

export interface ManifestAnalysis {
  file: string;
  ecosystem: 'node' | 'python' | 'rust' | 'go' | 'docker' | 'citation' | 'yaml' | 'unknown';
  source_url: string;
  name?: string | null;
  version?: string | null;
  license?: string | null;
  description?: string | null;
  dependency_count: number;
  dependencies: ManifestDependency[];
  parse_error?: string | null;
}

export interface RepoRelease {
  tag: string;
  name: string | null;
  published_at: string | null;
  prerelease: boolean;
  draft: boolean;
  url: string | null;
  notes_excerpt: string | null;
}

export interface RepoActivity {
  days_since_push: number | null;
  repo_age_days: number | null;
  release_count_sampled: number;
  latest_release_tag: string | null;
  latest_release_at: string | null;
  activity_tier: 'active' | 'recent' | 'stale' | 'archived' | 'unknown';
  community_files: string[];
}

export interface RelatedResourceItem {
  url: string;
  label: string;
  kind: 'documentation' | 'homepage' | 'repository' | 'package' | 'paper' | 'feed' | 'sitemap' | 'changelog' | 'related';
  source: string;
  dedupe_key: string;
}

export interface RepoIntelligenceRecord {
  id?: number;
  registry_id: number | null;
  repo_host: 'github' | 'gitlab' | 'unsupported';
  owner: string;
  repo: string;
  canonical_key: string;
  input_url: string;
  final_url: string | null;
  status: 'analyzed' | 'partial' | 'blocked' | 'failed' | 'unavailable';
  default_branch: string | null;
  description: string | null;
  homepage_url: string | null;
  license_spdx: string | null;
  license_name: string | null;
  stars: number | null;
  forks: number | null;
  open_issues: number | null;
  watchers: number | null;
  archived: boolean;
  fork: boolean;
  pushed_at: string | null;
  created_at_remote: string | null;
  updated_at_remote: string | null;
  languages: Record<string, number>;
  topics: string[];
  readme: ReadmeAnalysis;
  manifests: ManifestAnalysis[];
  releases: RepoRelease[];
  activity: RepoActivity;
  related_resources: RelatedResourceItem[];
  provenance: Record<string, { source: string; url: string | null; fetched_at: number }>;
  error_message: string | null;
  error_kind: ResearchErrorKind | 'rate_limited' | 'unsupported_host' | null;
  rate_limit_remaining: number | null;
  rate_limit_reset: number | null;
  cache_expires_at: number | null;
  analyzed_at: number | null;
  last_checked_at: number;
  preserved_previous: boolean;
  response_time_ms: number;
}

export type ResearchResourceKind =
  | 'repository'
  | 'package'
  | 'paper'
  | 'documentation'
  | 'website'
  | 'tool'
  | 'profile'
  | 'community'
  | 'unknown';

export interface ResearchSourceResult {
  adapter: string;
  status: 'ok' | 'unavailable' | 'failed' | 'blocked' | 'rate_limited' | 'skipped';
  url: string | null;
  http_status: number | null;
  elapsed_ms: number;
  detail: string;
}

export interface ResearchKeyFact {
  label: string;
  value: string;
  source: string;
  source_url: string | null;
}

export interface VaultContextSnapshot {
  registry_id: number;
  canonical_name: string;
  canonical_url: string | null;
  domain: string | null;
  resource_type: string;
  category: string;
  subcategory: string;
  origin_scope: string;
  curation_status: string;
  curator_notes: string | null;
  user_tags: string[];
  aliases: string[];
  source_links: Array<{ source_kind: string; source_ref: string; origin_scope: string }>;
  evidence_count: number;
  enrichment_snapshot: {
    status: string;
    official_title: string | null;
    description: string | null;
    license: string | null;
    language: string | null;
    source: string;
  } | null;
  related_in_vault: Array<{
    registry_id: number;
    name: string;
    url: string | null;
    type: string;
    domain: string | null;
  }>;
}

export interface ResourceResearchRecord {
  id?: number;
  registry_id: number | null;
  resource_kind: ResearchResourceKind;
  research_key: string;
  canonical_name: string;
  target_url: string | null;
  final_url: string | null;
  domain: string | null;
  status: 'researched' | 'partial' | 'blocked' | 'failed' | 'unavailable';
  summary: {
    title: string | null;
    description: string | null;
    kind_detected: ResearchResourceKind;
    publisher: string | null;
    license: string | null;
    version: string | null;
    language: string | null;
    stars: number | null;
    topics: string[];
    reading_time_min: number | null;
    word_count: number | null;
  };
  sources: ResearchSourceResult[];
  documentation: {
    docs_urls: string[];
    feeds: Array<{ url: string; title: string | null; type: string; item_count?: number }>;
    sitemaps: Array<{ url: string; url_count?: number }>;
    robots_allowed: boolean | null;
    excerpt: string | null;
    headings: string[];
    readme_present: boolean;
  };
  key_facts: ResearchKeyFact[];
  related_resources: RelatedResourceItem[];
  vault_context: Partial<VaultContextSnapshot>;
  gaps: string[];
  provenance: Record<string, { source: string; url: string | null; fetched_at: number }>;
  error_message: string | null;
  error_kind: string | null;
  cache_expires_at: number | null;
  researched_at: number | null;
  last_checked_at: number;
  preserved_previous: boolean;
  response_time_ms: number;
}

// ---------- URL & Repo Parsing Helpers ----------

export interface ParsedRepoTarget {
  host: 'github' | 'gitlab';
  owner: string;
  repo: string;
  canonical_key: string;
  canonical_url: string;
}

export function parseRepositoryTarget(rawUrl: string): ParsedRepoTarget | null {
  const cleaned = sanitizeAndNormalizeUrl(rawUrl);
  if (!cleaned) return null;
  const gh = parseGithubRepoUrl(cleaned);
  if (gh) {
    const owner = gh.owner.trim();
    const repo = gh.repo.replace(/\.git$/i, '').trim();
    if (!owner || !repo) return null;
    return {
      host: 'github',
      owner,
      repo,
      canonical_key: `github:${owner.toLowerCase()}/${repo.toLowerCase()}`,
      canonical_url: `https://github.com/${owner}/${repo}`,
    };
  }
  try {
    const u = new URL(cleaned);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'gitlab.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      const dashIdx = parts.indexOf('-');
      const repoParts = dashIdx >= 0 ? parts.slice(0, dashIdx) : parts;
      if (repoParts.length >= 2) {
        const repo = repoParts[repoParts.length - 1].replace(/\.git$/i, '');
        const owner = repoParts.slice(0, -1).join('/');
        if (owner && repo) {
          return {
            host: 'gitlab',
            owner,
            repo,
            canonical_key: `gitlab:${owner.toLowerCase()}/${repo.toLowerCase()}`,
            canonical_url: `https://gitlab.com/${owner}/${repo}`,
          };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function parseNpmPackageUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'npmjs.com' && host !== 'npmjs.org') return null;
    const m = u.pathname.match(/^\/package\/((?:@[^/]+\/)?[^/]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

export function parsePypiPackageUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'pypi.org') return null;
    const m = u.pathname.match(/^\/project\/([^/]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

export function parseDoiFromUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'doi.org' || host === 'dx.doi.org') {
      const doi = u.pathname.replace(/^\/+/, '').trim();
      return /^10\.\d{4,9}\/.+/.test(doi) ? decodeURIComponent(doi) : null;
    }
    if (host === 'arxiv.org') {
      const m = u.pathname.match(/^\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5})/);
      if (m) return `10.48550/arXiv.${m[1]}`;
    }
  } catch {
    return null;
  }
  return null;
}

export function classifyRelatedUrl(url: string, label: string): RelatedResourceItem['kind'] {
  const lowUrl = url.toLowerCase();
  const lowLbl = label.toLowerCase();
  if (/github\.com\/[^/]+\/[^/]+|gitlab\.com\/[^/]+\/[^/]+/.test(lowUrl)) return 'repository';
  if (/npmjs\.com\/package\/|pypi\.org\/project\/|crates\.io\/crates\//.test(lowUrl)) return 'package';
  if (/doi\.org\/|arxiv\.org\/|semanticscholar\.org\//.test(lowUrl)) return 'paper';
  if (/sitemap.*\.xml/.test(lowUrl)) return 'sitemap';
  if (/(feed|rss|atom)(\.xml)?$|\/feed\/?$/.test(lowUrl)) return 'feed';
  if (/changelog|releases/.test(lowUrl) || /changelog|release notes/.test(lowLbl)) return 'changelog';
  if (/docs\.|\/docs(\/|$)|documentation|readthedocs|wiki/.test(lowUrl) || /docs|documentation|guide/.test(lowLbl)) {
    return 'documentation';
  }
  return 'related';
}

export function deduplicateRelatedResources(items: RelatedResourceItem[], cap = MAX_RELATED_RESOURCES): RelatedResourceItem[] {
  const seen = new Set<string>();
  const out: RelatedResourceItem[] = [];
  for (const it of items) {
    const clean = sanitizeAndNormalizeUrl(it.url);
    if (!clean) continue;
    const key = normalizeCacheKeyUrl(clean) || clean;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...it,
      url: clean,
      label: cleanText(it.label || clean, 120) || clean,
      dedupe_key: key,
    });
    if (out.length >= cap) break;
  }
  return out;
}

function classifyFetchError(errKind: ResearchErrorKind | null, status: number | null): {
  kind: ResearchErrorKind | 'rate_limited';
  isRateLimit: boolean;
} {
  if (status === 429 || (status === 403 && errKind === 'http_error')) {
    return { kind: 'rate_limited', isRateLimit: status === 429 };
  }
  return { kind: errKind || 'network_error', isRateLimit: false };
}

function parseRateLimitHeaders(headers: Record<string, string>): { remaining: number | null; reset: number | null } {
  const remRaw = headers['x-ratelimit-remaining'];
  const rstRaw = headers['x-ratelimit-reset'];
  const rem = remRaw !== undefined && /^\d+$/.test(remRaw) ? Number(remRaw) : null;
  const rst = rstRaw !== undefined && /^\d+$/.test(rstRaw) ? Number(rstRaw) : null;
  return { remaining: rem, reset: rst };
}

// ---------- Offline Markdown README AST Analysis (marked) ----------

function flattenInlineText(tokens: Token[] | undefined): string {
  if (!tokens) return '';
  let out = '';
  for (const t of tokens) {
    if ('text' in t && typeof t.text === 'string' && !('tokens' in t && Array.isArray(t.tokens) && t.tokens.length > 0)) {
      out += t.text;
    } else if ('tokens' in t && Array.isArray(t.tokens)) {
      out += flattenInlineText(t.tokens);
    } else if ('raw' in t && typeof t.raw === 'string') {
      out += t.raw;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function analyzeReadmeMarkdown(
  markdown: string,
  opts: { path?: string | null; sourceUrl?: string | null; baseUrl?: string | null; truncated?: boolean } = {}
): ReadmeAnalysis {
  const safeMd = stripLoneSurrogates(markdown || '').trim();
  if (!safeMd) {
    return {
      present: false,
      word_count: 0,
      heading_count: 0,
      headings: [],
      code_block_count: 0,
      code_languages: [],
      install_commands: [],
      badges_count: 0,
      links_count: 0,
      docs_links: [],
      related_links: [],
      truncated: false,
    };
  }

  const tokens = marked.lexer(safeMd);
  const headings: Array<{ depth: number; text: string }> = [];
  const codeLangs = new Set<string>();
  const installCommands: string[] = [];
  const docsLinks: string[] = [];
  const relatedLinks: string[] = [];
  let codeBlockCount = 0;
  let badgesCount = 0;
  let linksCount = 0;
  let summary: string | null = null;

  const isBadgeUrl = (href: string) =>
    /img\.shields\.io|badge\.fury\.io|badgen\.net|travis-ci\.|codecov\.io|github\.com\/[^/]+\/[^/]+\/(actions|workflows)/i.test(href);

  const installPattern = /^\s*(npm\s+(i|install)|pnpm\s+add|yarn\s+add|bun\s+(add|install)|pip3?\s+install|uv\s+(pip\s+install|add)|cargo\s+(add|install)|go\s+(get|install)|brew\s+install|docker\s+(pull|run)|git\s+clone)\b/i;

  const visitInline = (inlines: Token[] | undefined) => {
    if (!inlines) return;
    for (const tk of inlines) {
      if (tk.type === 'image') {
        const img = tk as Tokens.Image;
        if (isBadgeUrl(img.href || '')) badgesCount++;
      }
      if (tk.type === 'link') {
        const lnk = tk as Tokens.Link;
        const href = lnk.href || '';
        if (isBadgeUrl(href)) badgesCount++;
        const resolved = sanitizeAndNormalizeUrl(href, opts.baseUrl || undefined);
        if (resolved) {
          linksCount++;
          const lbl = flattenInlineText(lnk.tokens) || lnk.text || '';
          const kind = classifyRelatedUrl(resolved, lbl);
          if (kind === 'documentation' || kind === 'changelog') {
            if (!docsLinks.includes(resolved) && docsLinks.length < 15) docsLinks.push(resolved);
          } else if (
            !isBadgeUrl(resolved) &&
            !relatedLinks.includes(resolved) &&
            relatedLinks.length < 25
          ) {
            relatedLinks.push(resolved);
          }
        }
        visitInline(lnk.tokens);
      } else if ('tokens' in tk && Array.isArray(tk.tokens)) {
        visitInline(tk.tokens);
      }
    }
  };

  for (const token of tokens) {
    if (token.type === 'heading') {
      const h = token as Tokens.Heading;
      const text = cleanText(flattenInlineText(h.tokens) || h.text, 140);
      if (text) headings.push({ depth: h.depth, text });
      visitInline(h.tokens);
    } else if (token.type === 'paragraph') {
      const p = token as Tokens.Paragraph;
      visitInline(p.tokens);
      if (!summary) {
        const txt = cleanText(flattenInlineText(p.tokens), 320);
        // Skip badge-only paragraphs
        if (txt && txt.length >= 25 && !/^\[?!\[/.test(txt)) {
          summary = txt;
        }
      }
    } else if (token.type === 'code') {
      const c = token as Tokens.Code;
      codeBlockCount++;
      const lang = (c.lang || '').trim().toLowerCase().split(/\s+/)[0];
      if (lang && lang.length <= 24) codeLangs.add(lang);
      for (const line of (c.text || '').split('\n')) {
        const trimmed = line.replace(/^\$\s*/, '').trim();
        if (trimmed && trimmed.length <= 160 && installPattern.test(trimmed)) {
          if (!installCommands.includes(trimmed) && installCommands.length < 8) {
            installCommands.push(trimmed);
          }
        }
      }
    } else if (token.type === 'list') {
      const lst = token as Tokens.List;
      for (const item of lst.items || []) {
        if (item.tokens) {
          for (const sub of item.tokens) {
            if ('tokens' in sub && Array.isArray(sub.tokens)) visitInline(sub.tokens);
          }
        }
      }
    }
  }

  const plainWords = safeMd
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_`>|~-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;

  const h1 = headings.find((h) => h.depth === 1)?.text || headings[0]?.text || null;

  return {
    present: true,
    path: opts.path ?? 'README.md',
    source_url: opts.sourceUrl ?? null,
    title: h1,
    summary,
    word_count: plainWords,
    heading_count: headings.length,
    headings: headings.slice(0, 20),
    code_block_count: codeBlockCount,
    code_languages: Array.from(codeLangs).slice(0, 12),
    install_commands: installCommands,
    badges_count: badgesCount,
    links_count: linksCount,
    docs_links: docsLinks,
    related_links: relatedLinks,
    truncated: Boolean(opts.truncated),
  };
}

// ---------- Offline Manifest Parsers (JSON / TOML / YAML / requirements.txt / go.mod) ----------

export function parseManifestFile(file: string, content: string, sourceUrl: string): ManifestAnalysis {
  const safe = stripLoneSurrogates(content || '');
  const lower = file.toLowerCase();

  if (lower === 'package.json') {
    try {
      const pkg = JSON.parse(safe) as Record<string, unknown>;
      const deps: ManifestDependency[] = [];
      const addMap = (obj: unknown, scope: ManifestDependency['scope']) => {
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            if (deps.length < MAX_MANIFEST_DEPS) {
              deps.push({ name: cleanText(k, 100) || k, spec: cleanText(String(v ?? '*'), 60) || '*', scope });
            }
          }
        }
      };
      addMap(pkg.dependencies, 'runtime');
      addMap(pkg.devDependencies, 'dev');
      addMap(pkg.peerDependencies, 'peer');
      addMap(pkg.optionalDependencies, 'optional');
      const totalCount =
        Object.keys((pkg.dependencies as object) || {}).length +
        Object.keys((pkg.devDependencies as object) || {}).length +
        Object.keys((pkg.peerDependencies as object) || {}).length +
        Object.keys((pkg.optionalDependencies as object) || {}).length;
      const lic =
        typeof pkg.license === 'string'
          ? pkg.license
          : pkg.license && typeof pkg.license === 'object' && 'type' in pkg.license
            ? String((pkg.license as { type?: unknown }).type ?? '')
            : null;
      return {
        file,
        ecosystem: 'node',
        source_url: sourceUrl,
        name: typeof pkg.name === 'string' ? pkg.name : null,
        version: typeof pkg.version === 'string' ? pkg.version : null,
        license: lic || null,
        description: typeof pkg.description === 'string' ? cleanText(pkg.description, 260) : null,
        dependency_count: totalCount,
        dependencies: deps,
      };
    } catch (err) {
      return {
        file,
        ecosystem: 'node',
        source_url: sourceUrl,
        dependency_count: 0,
        dependencies: [],
        parse_error: err instanceof Error ? err.message : 'Invalid JSON',
      };
    }
  }

  if (lower === 'pyproject.toml') {
    try {
      const doc = parseToml(safe) as Record<string, any>;
      const proj = doc.project || {};
      const poetry = doc.tool?.poetry || {};
      const deps: ManifestDependency[] = [];
      let totalCount = 0;

      const parsePyDepLine = (raw: string, scope: ManifestDependency['scope']) => {
        const cleaned = raw.trim();
        if (!cleaned) return;
        totalCount++;
        if (deps.length >= MAX_MANIFEST_DEPS) return;
        const m = cleaned.match(/^([A-Za-z0-9._-]+(?:\[[^\]]+\])?)\s*(.*)$/);
        deps.push({
          name: m ? m[1] : cleaned.slice(0, 80),
          spec: m && m[2] ? m[2].slice(0, 60) : '*',
          scope,
        });
      };

      if (Array.isArray(proj.dependencies)) {
        for (const d of proj.dependencies) if (typeof d === 'string') parsePyDepLine(d, 'runtime');
      }
      if (proj['optional-dependencies'] && typeof proj['optional-dependencies'] === 'object') {
        for (const arr of Object.values(proj['optional-dependencies'])) {
          if (Array.isArray(arr)) {
            for (const d of arr) if (typeof d === 'string') parsePyDepLine(d, 'optional');
          }
        }
      }
      if (poetry.dependencies && typeof poetry.dependencies === 'object') {
        for (const [k, v] of Object.entries(poetry.dependencies)) {
          if (k.toLowerCase() === 'python') continue;
          totalCount++;
          if (deps.length < MAX_MANIFEST_DEPS) {
            deps.push({ name: k, spec: typeof v === 'string' ? v.slice(0, 60) : '*', scope: 'runtime' });
          }
        }
      }

      const rawLic = proj.license;
      const licenseStr =
        typeof rawLic === 'string'
          ? rawLic
          : rawLic && typeof rawLic === 'object'
            ? String(rawLic.text || rawLic.file || '') || null
            : typeof poetry.license === 'string'
              ? poetry.license
              : null;

      return {
        file,
        ecosystem: 'python',
        source_url: sourceUrl,
        name: typeof proj.name === 'string' ? proj.name : typeof poetry.name === 'string' ? poetry.name : null,
        version: typeof proj.version === 'string' ? proj.version : typeof poetry.version === 'string' ? poetry.version : null,
        license: licenseStr,
        description: cleanText(String(proj.description || poetry.description || ''), 260) || null,
        dependency_count: totalCount,
        dependencies: deps,
      };
    } catch (err) {
      return {
        file,
        ecosystem: 'python',
        source_url: sourceUrl,
        dependency_count: 0,
        dependencies: [],
        parse_error: err instanceof Error ? err.message : 'Invalid TOML',
      };
    }
  }

  if (lower === 'cargo.toml') {
    try {
      const doc = parseToml(safe) as Record<string, any>;
      const pkg = doc.package || {};
      const deps: ManifestDependency[] = [];
      let totalCount = 0;
      const addCargoMap = (obj: unknown, scope: ManifestDependency['scope']) => {
        if (!obj || typeof obj !== 'object') return;
        for (const [k, v] of Object.entries(obj as Record<string, any>)) {
          totalCount++;
          if (deps.length < MAX_MANIFEST_DEPS) {
            const spec = typeof v === 'string' ? v : typeof v?.version === 'string' ? v.version : '*';
            deps.push({ name: k, spec: spec.slice(0, 60), scope });
          }
        }
      };
      addCargoMap(doc.dependencies, 'runtime');
      addCargoMap(doc['dev-dependencies'], 'dev');
      return {
        file,
        ecosystem: 'rust',
        source_url: sourceUrl,
        name: typeof pkg.name === 'string' ? pkg.name : null,
        version: typeof pkg.version === 'string' ? pkg.version : null,
        license: typeof pkg.license === 'string' ? pkg.license : null,
        description: typeof pkg.description === 'string' ? cleanText(pkg.description, 260) : null,
        dependency_count: totalCount,
        dependencies: deps,
      };
    } catch (err) {
      return {
        file,
        ecosystem: 'rust',
        source_url: sourceUrl,
        dependency_count: 0,
        dependencies: [],
        parse_error: err instanceof Error ? err.message : 'Invalid TOML',
      };
    }
  }

  if (lower === 'requirements.txt') {
    const deps: ManifestDependency[] = [];
    let totalCount = 0;
    for (const raw of safe.split('\n')) {
      const line = raw.split('#')[0].trim();
      if (!line || line.startsWith('-') || line.startsWith('http')) continue;
      totalCount++;
      if (deps.length < MAX_MANIFEST_DEPS) {
        const m = line.match(/^([A-Za-z0-9._-]+(?:\[[^\]]+\])?)\s*(.*)$/);
        deps.push({ name: m ? m[1] : line.slice(0, 80), spec: m && m[2] ? m[2].slice(0, 60) : '*', scope: 'runtime' });
      }
    }
    return {
      file,
      ecosystem: 'python',
      source_url: sourceUrl,
      dependency_count: totalCount,
      dependencies: deps,
    };
  }

  if (lower === 'go.mod') {
    const modMatch = safe.match(/^module\s+(\S+)/m);
    const goVerMatch = safe.match(/^go\s+([0-9.]+)/m);
    const deps: ManifestDependency[] = [];
    let inRequire = false;
    let totalCount = 0;
    for (const raw of safe.split('\n')) {
      const line = raw.split('//')[0].trim();
      if (!line) continue;
      if (line === 'require (') {
        inRequire = true;
        continue;
      }
      if (inRequire && line === ')') {
        inRequire = false;
        continue;
      }
      if (inRequire || line.startsWith('require ')) {
        const body = line.replace(/^require\s+/, '');
        const parts = body.split(/\s+/);
        if (parts.length >= 2) {
          totalCount++;
          if (deps.length < MAX_MANIFEST_DEPS) {
            deps.push({ name: parts[0], spec: parts[1], scope: 'runtime' });
          }
        }
      }
    }
    return {
      file,
      ecosystem: 'go',
      source_url: sourceUrl,
      name: modMatch ? modMatch[1] : null,
      version: goVerMatch ? `go ${goVerMatch[1]}` : null,
      dependency_count: totalCount,
      dependencies: deps,
    };
  }

  if (lower === 'citation.cff' || lower === 'docker-compose.yml' || lower === 'docker-compose.yaml' || lower === 'compose.yml') {
    try {
      const doc = parseYaml(safe) as Record<string, any>;
      if (lower === 'citation.cff') {
        return {
          file,
          ecosystem: 'citation',
          source_url: sourceUrl,
          name: typeof doc?.title === 'string' ? doc.title : null,
          version: typeof doc?.version === 'string' || typeof doc?.version === 'number' ? String(doc.version) : null,
          license: typeof doc?.license === 'string' ? doc.license : null,
          description: typeof doc?.abstract === 'string' ? cleanText(doc.abstract, 260) : null,
          dependency_count: 0,
          dependencies: [],
        };
      }
      const services = doc?.services && typeof doc.services === 'object' ? Object.entries(doc.services) : [];
      const deps: ManifestDependency[] = services.slice(0, MAX_MANIFEST_DEPS).map(([svc, cfg]) => ({
        name: svc,
        spec: typeof (cfg as any)?.image === 'string' ? String((cfg as any).image).slice(0, 80) : 'build',
        scope: 'container',
      }));
      return {
        file,
        ecosystem: 'docker',
        source_url: sourceUrl,
        dependency_count: services.length,
        dependencies: deps,
      };
    } catch (err) {
      return {
        file,
        ecosystem: lower === 'citation.cff' ? 'citation' : 'docker',
        source_url: sourceUrl,
        dependency_count: 0,
        dependencies: [],
        parse_error: err instanceof Error ? err.message : 'Invalid YAML',
      };
    }
  }

  return {
    file,
    ecosystem: 'unknown',
    source_url: sourceUrl,
    dependency_count: 0,
    dependencies: [],
  };
}

// ---------- RSS / Atom / Sitemap XML Parsing (via linkedom) ----------

export function parseFeedXml(xml: string, feedUrl: string): {
  kind: 'rss' | 'atom' | 'unknown';
  title: string | null;
  item_count: number;
  items: Array<{ title: string; link: string | null; published: string | null }>;
} {
  const safe = stripLoneSurrogates(xml || '');
  if (!safe.trim()) return { kind: 'unknown', title: null, item_count: 0, items: [] };
  try {
    const { document } = parseHTML(safe);
    const rssItems = Array.from(document.querySelectorAll('item'));
    const atomEntries = Array.from(document.querySelectorAll('entry'));
    if (rssItems.length > 0 || document.querySelector('rss, channel')) {
      const title = cleanText(document.querySelector('channel > title')?.textContent || '', 140);
      const items = rssItems.slice(0, 12).map((el) => ({
        title: cleanText(el.querySelector('title')?.textContent || 'Untitled', 140) || 'Untitled',
        link: sanitizeAndNormalizeUrl(el.querySelector('link')?.textContent || '', feedUrl),
        published: cleanText(el.querySelector('pubDate')?.textContent || '', 80),
      }));
      return { kind: 'rss', title, item_count: rssItems.length, items };
    }
    if (atomEntries.length > 0 || document.querySelector('feed')) {
      const title = cleanText(document.querySelector('feed > title')?.textContent || '', 140);
      const items = atomEntries.slice(0, 12).map((el) => {
        const linkEl = el.querySelector('link[href]');
        return {
          title: cleanText(el.querySelector('title')?.textContent || 'Untitled', 140) || 'Untitled',
          link: sanitizeAndNormalizeUrl(linkEl?.getAttribute('href') || '', feedUrl),
          published: cleanText(
            el.querySelector('updated, published')?.textContent || '',
            80
          ),
        };
      });
      return { kind: 'atom', title, item_count: atomEntries.length, items };
    }
  } catch {
    // non-fatal
  }
  return { kind: 'unknown', title: null, item_count: 0, items: [] };
}

export function parseSitemapXml(xml: string): { url_count: number; sample_urls: string[] } {
  const safe = stripLoneSurrogates(xml || '');
  const matches = safe.match(/<loc>\s*([^<\s]+)\s*<\/loc>/gi) || [];
  const urls: string[] = [];
  for (const m of matches) {
    const inner = m.replace(/<\/?loc>/gi, '').trim();
    const clean = sanitizeAndNormalizeUrl(inner);
    if (clean && !urls.includes(clean)) {
      urls.push(clean);
      if (urls.length >= 25) break;
    }
  }
  return { url_count: matches.length, sample_urls: urls };
}

// ---------- Activity Tier Helper ----------

function computeActivityTier(opts: {
  archived: boolean;
  pushedAt: string | null;
  createdAt: string | null;
  releases: RepoRelease[];
  communityFiles: string[];
}): RepoActivity {
  const nowMs = Date.now();
  const daysSince = (iso: string | null) => {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return null;
    return Math.max(0, Math.floor((nowMs - ms) / 86_400_000));
  };
  const dPush = daysSince(opts.pushedAt);
  const dAge = daysSince(opts.createdAt);
  let tier: RepoActivity['activity_tier'] = 'unknown';
  if (opts.archived) tier = 'archived';
  else if (dPush !== null) {
    if (dPush <= 30) tier = 'active';
    else if (dPush <= 180) tier = 'recent';
    else tier = 'stale';
  }
  return {
    days_since_push: dPush,
    repo_age_days: dAge,
    release_count_sampled: opts.releases.length,
    latest_release_tag: opts.releases[0]?.tag ?? null,
    latest_release_at: opts.releases[0]?.published_at ?? null,
    activity_tier: tier,
    community_files: opts.communityFiles,
  };
}

// ---------- Stage 3C: Repository Intelligence Runner ----------

export async function analyzeRepository(
  rawUrl: string,
  prev: Partial<RepoIntelligenceRecord> | null,
  opts: { registryId?: number | null; force?: boolean } = {}
): Promise<{ cached: boolean; record: RepoIntelligenceRecord }> {
  const nowS = Math.floor(Date.now() / 1000);
  const t0 = Date.now();
  const target = parseRepositoryTarget(rawUrl);

  const emptyReadme = analyzeReadmeMarkdown('');
  const emptyActivity = computeActivityTier({ archived: false, pushedAt: null, createdAt: null, releases: [], communityFiles: [] });

  if (!target) {
    return {
      cached: false,
      record: {
        registry_id: opts.registryId ?? null,
        repo_host: 'unsupported',
        owner: '',
        repo: '',
        canonical_key: `unsupported:${normalizeCacheKeyUrl(rawUrl) || rawUrl.slice(0, 120)}`,
        input_url: rawUrl,
        final_url: null,
        status: 'unavailable',
        default_branch: null,
        description: null,
        homepage_url: null,
        license_spdx: null,
        license_name: null,
        stars: null,
        forks: null,
        open_issues: null,
        watchers: null,
        archived: false,
        fork: false,
        pushed_at: null,
        created_at_remote: null,
        updated_at_remote: null,
        languages: {},
        topics: [],
        readme: emptyReadme,
        manifests: [],
        releases: [],
        activity: emptyActivity,
        related_resources: [],
        provenance: {},
        error_message: 'Only public GitHub and GitLab repository URLs are supported for Stage 3C repository intelligence.',
        error_kind: 'unsupported_host',
        rate_limit_remaining: null,
        rate_limit_reset: null,
        cache_expires_at: null,
        analyzed_at: null,
        last_checked_at: nowS,
        preserved_previous: false,
        response_time_ms: Date.now() - t0,
      },
    };
  }

  // Return cached record if fresh & not forced
  if (
    !opts.force &&
    prev &&
    prev.cache_expires_at &&
    prev.cache_expires_at > nowS &&
    (prev.status === 'analyzed' || prev.status === 'partial')
  ) {
    return {
      cached: true,
      record: prev as RepoIntelligenceRecord,
    };
  }

  const preserveOnFail = (
    errMsg: string,
    errKind: RepoIntelligenceRecord['error_kind'],
    rateRem: number | null = null,
    rateReset: number | null = null
  ): { cached: false; record: RepoIntelligenceRecord } => {
    const hasPrevGood = Boolean(prev && (prev.status === 'analyzed' || prev.status === 'partial') && prev.analyzed_at);
    if (hasPrevGood && prev) {
      return {
        cached: false,
        record: {
          ...(prev as RepoIntelligenceRecord),
          registry_id: opts.registryId ?? prev.registry_id ?? null,
          status: 'partial',
          error_message: errMsg,
          error_kind: errKind,
          rate_limit_remaining: rateRem,
          rate_limit_reset: rateReset,
          last_checked_at: nowS,
          preserved_previous: true,
          response_time_ms: Date.now() - t0,
        },
      };
    }
    return {
      cached: false,
      record: {
        registry_id: opts.registryId ?? null,
        repo_host: target.host,
        owner: target.owner,
        repo: target.repo,
        canonical_key: target.canonical_key,
        input_url: rawUrl,
        final_url: null,
        status: errKind === 'ssrf_blocked' ? 'blocked' : 'failed',
        default_branch: null,
        description: null,
        homepage_url: null,
        license_spdx: null,
        license_name: null,
        stars: null,
        forks: null,
        open_issues: null,
        watchers: null,
        archived: false,
        fork: false,
        pushed_at: null,
        created_at_remote: null,
        updated_at_remote: null,
        languages: {},
        topics: [],
        readme: emptyReadme,
        manifests: [],
        releases: [],
        activity: emptyActivity,
        related_resources: [],
        provenance: {},
        error_message: errMsg,
        error_kind: errKind,
        rate_limit_remaining: rateRem,
        rate_limit_reset: rateReset,
        cache_expires_at: nowS + 300, // 5 min negative cache
        analyzed_at: null,
        last_checked_at: nowS,
        preserved_previous: false,
        response_time_ms: Date.now() - t0,
      },
    };
  };

  // Validate target URL before making any outbound request
  const urlCheck = await validatePublicTargetUrl(target.canonical_url);
  if (!urlCheck.ok) {
    return preserveOnFail(urlCheck.reason || 'Blocked target URL', 'ssrf_blocked');
  }

  const provenance: Record<string, { source: string; url: string | null; fetched_at: number }> = {};
  const relatedCandidates: RelatedResourceItem[] = [];
  const partialNotes: string[] = [];

  if (target.host === 'github') {
    const apiBase = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`;
    const metaRes = await safeFetchWithTrace(apiBase, { accept: GITHUB_API_ACCEPT, maxBytes: 256 * 1024 });
    const rl = parseRateLimitHeaders(metaRes.headers);

    if (!metaRes.ok || !metaRes.body) {
      const c = classifyFetchError(metaRes.errorKind, metaRes.status);
      const isGhRate = c.kind === 'rate_limited' || rl.remaining === 0;
      const errText = isGhRate
        ? `GitHub unauthenticated API rate limit reached (remaining: ${rl.remaining ?? 0}).`
        : metaRes.error || `GitHub API returned HTTP ${metaRes.status ?? 'error'}`;
      return preserveOnFail(errText, isGhRate ? 'rate_limited' : c.kind, rl.remaining, rl.reset);
    }

    let meta: Record<string, any>;
    try {
      meta = JSON.parse(metaRes.body) as Record<string, any>;
    } catch {
      return preserveOnFail('GitHub API returned malformed JSON.', 'network_error', rl.remaining, rl.reset);
    }

    const defaultBranch = typeof meta.default_branch === 'string' && meta.default_branch ? meta.default_branch : 'main';
    const homepage = sanitizeAndNormalizeUrl(meta.homepage || '');
    provenance.metadata = { source: 'github_rest_api', url: apiBase, fetched_at: nowS };
    if (homepage) {
      relatedCandidates.push({
        url: homepage,
        label: 'Project homepage',
        kind: classifyRelatedUrl(homepage, 'homepage'),
        source: 'github_rest_api:homepage',
        dedupe_key: '',
      });
    }

    // Parallel secondary API fetches (zero auth, capped & fault-tolerant)
    const [langRes, relRes, contentsRes] = await Promise.all([
      safeFetchWithTrace(`${apiBase}/languages`, { accept: GITHUB_API_ACCEPT, maxBytes: 128 * 1024 }),
      safeFetchWithTrace(`${apiBase}/releases?per_page=5`, { accept: GITHUB_API_ACCEPT, maxBytes: 256 * 1024 }),
      safeFetchWithTrace(`${apiBase}/contents?ref=${encodeURIComponent(defaultBranch)}`, {
        accept: GITHUB_API_ACCEPT,
        maxBytes: 256 * 1024,
      }),
    ]);

    let languages: Record<string, number> = {};
    if (langRes.ok && langRes.body) {
      try {
        const parsed = JSON.parse(langRes.body);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          languages = parsed as Record<string, number>;
          provenance.languages = { source: 'github_rest_api', url: `${apiBase}/languages`, fetched_at: nowS };
        }
      } catch {
        partialNotes.push('languages_parse_failed');
      }
    } else {
      partialNotes.push('languages_unavailable');
    }

    const releases: RepoRelease[] = [];
    if (relRes.ok && relRes.body) {
      try {
        const arr = JSON.parse(relRes.body);
        if (Array.isArray(arr)) {
          for (const rel of arr.slice(0, 5)) {
            releases.push({
              tag: String(rel.tag_name || rel.name || 'release'),
              name: typeof rel.name === 'string' ? rel.name : null,
              published_at: typeof rel.published_at === 'string' ? rel.published_at : null,
              prerelease: Boolean(rel.prerelease),
              draft: Boolean(rel.draft),
              url: sanitizeAndNormalizeUrl(rel.html_url || ''),
              notes_excerpt: cleanText(String(rel.body || '').replace(/[#*`>]/g, ' '), 240),
            });
          }
          provenance.releases = { source: 'github_rest_api', url: `${apiBase}/releases?per_page=5`, fetched_at: nowS };
        }
      } catch {
        partialNotes.push('releases_parse_failed');
      }
    }

    // Identify root README, manifests, and community files from /contents
    const rootFiles = new Map<string, string>();
    const communityFiles: string[] = [];
    if (contentsRes.ok && contentsRes.body) {
      try {
        const items = JSON.parse(contentsRes.body);
        if (Array.isArray(items)) {
          for (const item of items) {
            if (item?.type === 'file' && typeof item.name === 'string') {
              const name = item.name;
              const low = name.toLowerCase();
              if (typeof item.download_url === 'string') {
                rootFiles.set(low, item.download_url);
              }
              if (/^(license|contributing|changelog|security|code_of_conduct|readme|citation)/.test(low)) {
                communityFiles.push(name);
              }
            }
          }
        }
      } catch {
        partialNotes.push('contents_parse_failed');
      }
    }

    // Fetch & analyze README via marked
    const readmeCandidateName =
      Array.from(rootFiles.keys()).find((k) => /^readme(\.(md|markdown|rst|txt))?$/.test(k)) || null;
    const readmeRawUrl = readmeCandidateName
      ? rootFiles.get(readmeCandidateName)!
      : `https://raw.githubusercontent.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/${encodeURIComponent(defaultBranch)}/README.md`;
    let readme = emptyReadme;
    const readmeRes = await safeFetchWithTrace(readmeRawUrl, { accept: RAW_TEXT_ACCEPT, maxBytes: MAX_RAW_FILE_BYTES });
    if (readmeRes.ok && readmeRes.body) {
      readme = analyzeReadmeMarkdown(readmeRes.body, {
        path: readmeCandidateName || 'README.md',
        sourceUrl: readmeRawUrl,
        baseUrl: `${target.canonical_url}/blob/${defaultBranch}/`,
        truncated: readmeRes.truncated,
      });
      provenance.readme = { source: 'raw_github_marked_ast', url: readmeRawUrl, fetched_at: nowS };
      for (const du of readme.docs_links) {
        relatedCandidates.push({
          url: du,
          label: 'Documentation (README)',
          kind: classifyRelatedUrl(du, 'docs'),
          source: 'readme_ast',
          dedupe_key: '',
        });
      }
      for (const ru of readme.related_links.slice(0, 12)) {
        relatedCandidates.push({
          url: ru,
          label: extractDomain(ru) || ru,
          kind: classifyRelatedUrl(ru, ru),
          source: 'readme_ast',
          dedupe_key: '',
        });
      }
    } else {
      partialNotes.push('readme_unavailable');
    }

    // Fetch & parse supported manifests locally (up to 4 manifests to stay polite & fast)
    const manifestOrder = [
      'package.json',
      'pyproject.toml',
      'cargo.toml',
      'requirements.txt',
      'go.mod',
      'citation.cff',
      'docker-compose.yml',
      'docker-compose.yaml',
    ];
    const toFetchManifests = manifestOrder.filter((m) => rootFiles.has(m)).slice(0, 4);
    const manifests: ManifestAnalysis[] = [];
    if (toFetchManifests.length > 0) {
      const mResults = await Promise.all(
        toFetchManifests.map(async (mFile) => {
          const url = rootFiles.get(mFile)!;
          const res = await safeFetchWithTrace(url, { accept: RAW_TEXT_ACCEPT, maxBytes: MAX_RAW_FILE_BYTES });
          if (!res.ok || !res.body) return null;
          return parseManifestFile(mFile, res.body, url);
        })
      );
      for (const m of mResults) {
        if (m) manifests.push(m);
      }
      if (manifests.length > 0) {
        provenance.manifests = {
          source: 'raw_github_local_parsers',
          url: manifests[0].source_url,
          fetched_at: nowS,
        };
      }
    }

    // Add releases & HTML URL to related resources if available
    if (releases[0]?.url) {
      relatedCandidates.push({
        url: releases[0].url,
        label: `Latest release (${releases[0].tag})`,
        kind: 'changelog',
        source: 'github_rest_api:releases',
        dedupe_key: '',
      });
    }

    const latestRl = parseRateLimitHeaders(contentsRes.headers['x-ratelimit-remaining'] ? contentsRes.headers : metaRes.headers);
    const activity = computeActivityTier({
      archived: Boolean(meta.archived),
      pushedAt: typeof meta.pushed_at === 'string' ? meta.pushed_at : null,
      createdAt: typeof meta.created_at === 'string' ? meta.created_at : null,
      releases,
      communityFiles,
    });

    const licenseSpdx =
      meta.license && typeof meta.license.spdx_id === 'string' && meta.license.spdx_id !== 'NOASSERTION'
        ? meta.license.spdx_id
        : meta.license?.spdx_id || manifests.find((m) => m.license)?.license || null;

    return {
      cached: false,
      record: {
        registry_id: opts.registryId ?? null,
        repo_host: 'github',
        owner: String(meta.owner?.login || target.owner),
        repo: String(meta.name || target.repo),
        canonical_key: target.canonical_key,
        input_url: rawUrl,
        final_url: sanitizeAndNormalizeUrl(meta.html_url || target.canonical_url),
        status: partialNotes.length > 1 ? 'partial' : 'analyzed',
        default_branch: defaultBranch,
        description: cleanText(meta.description || '', 400),
        homepage_url: homepage,
        license_spdx: licenseSpdx,
        license_name: typeof meta.license?.name === 'string' ? meta.license.name : null,
        stars: typeof meta.stargazers_count === 'number' ? meta.stargazers_count : null,
        forks: typeof meta.forks_count === 'number' ? meta.forks_count : null,
        open_issues: typeof meta.open_issues_count === 'number' ? meta.open_issues_count : null,
        watchers: typeof meta.subscribers_count === 'number' ? meta.subscribers_count : typeof meta.watchers_count === 'number' ? meta.watchers_count : null,
        archived: Boolean(meta.archived),
        fork: Boolean(meta.fork),
        pushed_at: typeof meta.pushed_at === 'string' ? meta.pushed_at : null,
        created_at_remote: typeof meta.created_at === 'string' ? meta.created_at : null,
        updated_at_remote: typeof meta.updated_at === 'string' ? meta.updated_at : null,
        languages,
        topics: Array.isArray(meta.topics) ? meta.topics.filter((t: unknown) => typeof t === 'string').slice(0, 20) : [],
        readme,
        manifests,
        releases,
        activity,
        related_resources: deduplicateRelatedResources(relatedCandidates),
        provenance,
        error_message: partialNotes.length > 0 ? `Partial signals skipped: ${partialNotes.join(', ')}` : null,
        error_kind: null,
        rate_limit_remaining: latestRl.remaining ?? rl.remaining,
        rate_limit_reset: latestRl.reset ?? rl.reset,
        cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
        analyzed_at: nowS,
        last_checked_at: nowS,
        preserved_previous: false,
        response_time_ms: Date.now() - t0,
      },
    };
  }

  // GitLab public REST API v4 adapter
  const glPath = encodeURIComponent(`${target.owner}/${target.repo}`);
  const glApi = `https://gitlab.com/api/v4/projects/${glPath}?license=true`;
  const glRes = await safeFetchWithTrace(glApi, { accept: 'application/json', maxBytes: 256 * 1024 });
  if (!glRes.ok || !glRes.body) {
    const c = classifyFetchError(glRes.errorKind, glRes.status);
    return preserveOnFail(glRes.error || `GitLab API returned HTTP ${glRes.status ?? 'error'}`, c.kind);
  }
  let gl: Record<string, any>;
  try {
    gl = JSON.parse(glRes.body);
  } catch {
    return preserveOnFail('GitLab API returned malformed JSON.', 'network_error');
  }
  provenance.metadata = { source: 'gitlab_rest_api', url: glApi, fetched_at: nowS };
  const branch = typeof gl.default_branch === 'string' ? gl.default_branch : 'main';
  const glReadmeUrl = `https://gitlab.com/${target.owner}/${target.repo}/-/raw/${encodeURIComponent(branch)}/README.md`;
  let readme = emptyReadme;
  const rRes = await safeFetchWithTrace(glReadmeUrl, { accept: RAW_TEXT_ACCEPT, maxBytes: MAX_RAW_FILE_BYTES });
  if (rRes.ok && rRes.body) {
    readme = analyzeReadmeMarkdown(rRes.body, {
      path: 'README.md',
      sourceUrl: glReadmeUrl,
      baseUrl: target.canonical_url,
      truncated: rRes.truncated,
    });
    provenance.readme = { source: 'gitlab_raw_marked_ast', url: glReadmeUrl, fetched_at: nowS };
  }
  return {
    cached: false,
    record: {
      registry_id: opts.registryId ?? null,
      repo_host: 'gitlab',
      owner: target.owner,
      repo: target.repo,
      canonical_key: target.canonical_key,
      input_url: rawUrl,
      final_url: sanitizeAndNormalizeUrl(gl.web_url || target.canonical_url),
      status: 'analyzed',
      default_branch: branch,
      description: cleanText(gl.description || '', 400),
      homepage_url: null,
      license_spdx: typeof gl.license?.key === 'string' ? gl.license.key.toUpperCase() : null,
      license_name: typeof gl.license?.name === 'string' ? gl.license.name : null,
      stars: typeof gl.star_count === 'number' ? gl.star_count : null,
      forks: typeof gl.forks_count === 'number' ? gl.forks_count : null,
      open_issues: typeof gl.open_issues_count === 'number' ? gl.open_issues_count : null,
      watchers: null,
      archived: Boolean(gl.archived),
      fork: Boolean(gl.forked_from_project),
      pushed_at: typeof gl.last_activity_at === 'string' ? gl.last_activity_at : null,
      created_at_remote: typeof gl.created_at === 'string' ? gl.created_at : null,
      updated_at_remote: typeof gl.last_activity_at === 'string' ? gl.last_activity_at : null,
      languages: {},
      topics: Array.isArray(gl.topics) ? gl.topics.slice(0, 20) : [],
      readme,
      manifests: [],
      releases: [],
      activity: computeActivityTier({
        archived: Boolean(gl.archived),
        pushedAt: typeof gl.last_activity_at === 'string' ? gl.last_activity_at : null,
        createdAt: typeof gl.created_at === 'string' ? gl.created_at : null,
        releases: [],
        communityFiles: [],
      }),
      related_resources: deduplicateRelatedResources(
        readme.docs_links.map((u) => ({
          url: u,
          label: 'Documentation (README)',
          kind: 'documentation' as const,
          source: 'readme_ast',
          dedupe_key: '',
        }))
      ),
      provenance,
      error_message: null,
      error_kind: null,
      rate_limit_remaining: null,
      rate_limit_reset: null,
      cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
      analyzed_at: nowS,
      last_checked_at: nowS,
      preserved_previous: false,
      response_time_ms: Date.now() - t0,
    },
  };
}

// ---------- Stage 3D: Modular Resource Research Runner ----------

export function detectResearchKind(
  url: string | null | undefined,
  vaultType?: string | null
): ResearchResourceKind {
  if (url) {
    if (parseRepositoryTarget(url)) return 'repository';
    if (parseNpmPackageUrl(url) || parsePypiPackageUrl(url)) return 'package';
    if (parseDoiFromUrl(url)) return 'paper';
    const low = url.toLowerCase();
    if (/docs\.|\/docs(\/|$)|documentation|readthedocs|developer\./.test(low)) return 'documentation';
    if (/reddit\.com|discord\.|forum\.|news\.ycombinator/.test(low)) return 'community';
    if (/(x\.com|twitter\.com|instagram\.com|youtube\.com|linkedin\.com)\/[^/]+\/?$/.test(low)) return 'profile';
  }
  const vt = (vaultType || '').toLowerCase();
  if (vt.includes('repo')) return 'repository';
  if (vt.includes('package') || vt.includes('library')) return 'package';
  if (vt.includes('paper') || vt.includes('research')) return 'paper';
  if (vt.includes('doc')) return 'documentation';
  if (vt.includes('tool') || vt.includes('software') || vt.includes('model') || vt.includes('app')) return 'tool';
  if (vt.includes('person') || vt.includes('creator')) return 'profile';
  if (vt.includes('community')) return 'community';
  return url ? 'website' : 'unknown';
}

export async function researchResource(opts: {
  registryId?: number | null;
  url?: string | null;
  name?: string | null;
  vaultContext?: VaultContextSnapshot | null;
  prev?: Partial<ResourceResearchRecord> | null;
  existingRepoIntel?: Partial<RepoIntelligenceRecord> | null;
  force?: boolean;
  offlineOnly?: boolean;
}): Promise<{ cached: boolean; record: ResourceResearchRecord }> {
  const nowS = Math.floor(Date.now() / 1000);
  const t0 = Date.now();
  const vc = opts.vaultContext ?? null;
  const rawUrl = opts.url || vc?.canonical_url || null;
  const sanitizedUrl = rawUrl ? sanitizeAndNormalizeUrl(rawUrl) : null;
  const normKey = sanitizedUrl
    ? normalizeCacheKeyUrl(sanitizedUrl) || sanitizedUrl
    : vc
      ? `registry:${vc.registry_id}`
      : `name:${(opts.name || 'unknown').toLowerCase().trim()}`;
  const canonicalName = opts.name || vc?.canonical_name || extractDomain(sanitizedUrl || '') || normKey;
  const resourceKind = detectResearchKind(sanitizedUrl, vc?.resource_type);

  // Cache hit check
  if (
    !opts.force &&
    !opts.offlineOnly &&
    opts.prev &&
    opts.prev.cache_expires_at &&
    opts.prev.cache_expires_at > nowS &&
    (opts.prev.status === 'researched' || opts.prev.status === 'partial')
  ) {
    return {
      cached: true,
      record: opts.prev as ResourceResearchRecord,
    };
  }

  const sources: ResearchSourceResult[] = [];
  const keyFacts: ResearchKeyFact[] = [];
  const related: RelatedResourceItem[] = [];
  const gaps: string[] = [];
  const provenance: Record<string, { source: string; url: string | null; fetched_at: number }> = {};
  const docsUrls: string[] = [];
  const feeds: Array<{ url: string; title: string | null; type: string; item_count?: number }> = [];
  const sitemaps: Array<{ url: string; url_count?: number }> = [];
  let robotsAllowed: boolean | null = null;
  let excerpt: string | null = null;
  let headings: string[] = [];
  let readmePresent = false;
  let finalUrl: string | null = sanitizedUrl;

  const summary: ResourceResearchRecord['summary'] = {
    title: vc?.enrichment_snapshot?.official_title || vc?.canonical_name || canonicalName,
    description: vc?.enrichment_snapshot?.description || null,
    kind_detected: resourceKind,
    publisher: null,
    license: vc?.enrichment_snapshot?.license || null,
    version: null,
    language: vc?.enrichment_snapshot?.language || null,
    stars: null,
    topics: [...(vc?.user_tags || [])],
    reading_time_min: null,
    word_count: null,
  };

  // Adapter 1: Local Vault Context (always works offline!)
  if (vc) {
    sources.push({
      adapter: 'local_vault_context',
      status: 'ok',
      url: null,
      http_status: null,
      elapsed_ms: 1,
      detail: `${vc.aliases.length} aliases, ${vc.evidence_count} evidence links, ${vc.related_in_vault.length} related vault resources`,
    });
    keyFacts.push({
      label: 'Vault classification',
      value: `${vc.category} / ${vc.subcategory} (${vc.resource_type})`,
      source: 'local_vault_context',
      source_url: null,
    });
    if (vc.evidence_count > 0) {
      keyFacts.push({
        label: 'Evidence links',
        value: `${vc.evidence_count} mapped source mention(s)`,
        source: 'local_vault_context',
        source_url: null,
      });
    }
    for (const rv of vc.related_in_vault) {
      if (rv.url) {
        related.push({
          url: rv.url,
          label: `${rv.name} (in vault)`,
          kind: classifyRelatedUrl(rv.url, rv.name),
          source: 'local_vault_crossref',
          dedupe_key: '',
        });
      }
    }
    provenance.vault_context = { source: 'sqlite_central_resources', url: null, fetched_at: nowS };
  }

  // Honest offline or missing-URL paths
  if (!sanitizedUrl) {
    gaps.push('no_url');
    if (rawUrl && !sanitizedUrl) {
      gaps.push('invalid_url');
      return {
        cached: false,
        record: {
          registry_id: opts.registryId ?? vc?.registry_id ?? null,
          resource_kind: resourceKind,
          research_key: normKey,
          canonical_name: canonicalName,
          target_url: rawUrl,
          final_url: null,
          domain: null,
          status: 'blocked',
          summary,
          sources,
          documentation: { docs_urls: [], feeds: [], sitemaps: [], robots_allowed: null, excerpt: null, headings: [], readme_present: false },
          key_facts: keyFacts,
          related_resources: deduplicateRelatedResources(related),
          vault_context: vc || {},
          gaps,
          provenance,
          error_message: 'Invalid or unsupported URL scheme. Only public http(s) URLs are allowed.',
          error_kind: 'invalid_url',
          cache_expires_at: null,
          researched_at: null,
          last_checked_at: nowS,
          preserved_previous: false,
          response_time_ms: Date.now() - t0,
        },
      };
    }
    return {
      cached: false,
      record: {
        registry_id: opts.registryId ?? vc?.registry_id ?? null,
        resource_kind: resourceKind,
        research_key: normKey,
        canonical_name: canonicalName,
        target_url: null,
        final_url: null,
        domain: null,
        status: vc ? 'partial' : 'unavailable',
        summary,
        sources,
        documentation: { docs_urls: [], feeds: [], sitemaps: [], robots_allowed: null, excerpt: null, headings: [], readme_present: false },
        key_facts: keyFacts,
        related_resources: deduplicateRelatedResources(related),
        vault_context: vc || {},
        gaps: vc ? [...gaps, 'offline_vault_only'] : gaps,
        provenance,
        error_message: vc
          ? 'No public URL recorded; populated from local vault evidence and cross-references only.'
          : 'No public URL available to research.',
        error_kind: 'no_url',
        cache_expires_at: nowS + 3600,
        researched_at: vc ? nowS : null,
        last_checked_at: nowS,
        preserved_previous: false,
        response_time_ms: Date.now() - t0,
      },
    };
  }

  if (opts.offlineOnly) {
    gaps.push('offline_vault_only');
    return {
      cached: false,
      record: {
        registry_id: opts.registryId ?? vc?.registry_id ?? null,
        resource_kind: resourceKind,
        research_key: normKey,
        canonical_name: canonicalName,
        target_url: sanitizedUrl,
        final_url: sanitizedUrl,
        domain: extractDomain(sanitizedUrl),
        status: vc ? 'partial' : 'unavailable',
        summary,
        sources,
        documentation: { docs_urls: [], feeds: [], sitemaps: [], robots_allowed: null, excerpt: null, headings: [], readme_present: false },
        key_facts: keyFacts,
        related_resources: deduplicateRelatedResources(related),
        vault_context: vc || {},
        gaps,
        provenance,
        error_message: 'Offline mode requested — skipped live network adapters.',
        error_kind: null,
        cache_expires_at: nowS + 300,
        researched_at: nowS,
        last_checked_at: nowS,
        preserved_previous: false,
        response_time_ms: Date.now() - t0,
      },
    };
  }

  // SSRF safety pre-check
  const safety = await validatePublicTargetUrl(sanitizedUrl);
  if (!safety.ok) {
    sources.push({
      adapter: 'url_safety_guard',
      status: 'blocked',
      url: sanitizedUrl,
      http_status: null,
      elapsed_ms: Date.now() - t0,
      detail: safety.reason || 'Blocked target URL',
    });
    const hasPrev = Boolean(opts.prev && (opts.prev.status === 'researched' || opts.prev.status === 'partial'));
    if (hasPrev && opts.prev) {
      return {
        cached: false,
        record: {
          ...(opts.prev as ResourceResearchRecord),
          status: 'partial',
          error_message: safety.reason || 'Blocked target URL',
          error_kind: 'ssrf_blocked',
          last_checked_at: nowS,
          preserved_previous: true,
          response_time_ms: Date.now() - t0,
        },
      };
    }
    return {
      cached: false,
      record: {
        registry_id: opts.registryId ?? vc?.registry_id ?? null,
        resource_kind: resourceKind,
        research_key: normKey,
        canonical_name: canonicalName,
        target_url: sanitizedUrl,
        final_url: null,
        domain: extractDomain(sanitizedUrl),
        status: 'blocked',
        summary,
        sources,
        documentation: { docs_urls: [], feeds: [], sitemaps: [], robots_allowed: null, excerpt: null, headings: [], readme_present: false },
        key_facts: keyFacts,
        related_resources: deduplicateRelatedResources(related),
        vault_context: vc || {},
        gaps: [...gaps, 'ssrf_blocked'],
        provenance,
        error_message: safety.reason || 'Blocked target URL',
        error_kind: 'ssrf_blocked',
        cache_expires_at: nowS + 300,
        researched_at: null,
        last_checked_at: nowS,
        preserved_previous: false,
        response_time_ms: Date.now() - t0,
      },
    };
  }

  let anyExternalOk = false;
  let lastExtErr: string | null = null;
  let lastExtErrKind: string | null = null;

  // Adapter 2: Repository Intelligence (when resource is a GitHub/GitLab repo)
  const repoTarget = parseRepositoryTarget(sanitizedUrl);
  if (repoTarget) {
    const rt0 = Date.now();
    const useExisting =
      !opts.force &&
      opts.existingRepoIntel &&
      (opts.existingRepoIntel.status === 'analyzed' || opts.existingRepoIntel.status === 'partial') &&
      opts.existingRepoIntel.cache_expires_at &&
      opts.existingRepoIntel.cache_expires_at > nowS;
    const ri = useExisting
      ? (opts.existingRepoIntel as RepoIntelligenceRecord)
      : (await analyzeRepository(sanitizedUrl, opts.existingRepoIntel ?? null, { registryId: opts.registryId, force: opts.force })).record;

    if (ri.status === 'analyzed' || ri.status === 'partial') {
      anyExternalOk = true;
      summary.title = `${ri.owner}/${ri.repo}`;
      summary.description = ri.description || ri.readme?.summary || summary.description;
      summary.publisher = ri.owner;
      summary.license = ri.license_spdx || summary.license;
      summary.language = Object.keys(ri.languages || {})[0] || summary.language;
      summary.stars = ri.stars;
      summary.version = ri.releases?.[0]?.tag || ri.manifests?.find((m) => m.version)?.version || null;
      summary.topics = Array.from(new Set([...(ri.topics || []), ...summary.topics])).slice(0, 20);
      readmePresent = Boolean(ri.readme?.present);
      excerpt = ri.readme?.summary || ri.description || null;
      headings = (ri.readme?.headings || []).map((h) => h.text).slice(0, 12);
      for (const u of ri.readme?.docs_links || []) if (!docsUrls.includes(u)) docsUrls.push(u);
      related.push(...(ri.related_resources || []));
      if (ri.stars !== null) {
        keyFacts.push({ label: 'GitHub stars', value: ri.stars.toLocaleString('en-US'), source: 'repo_intelligence_3c', source_url: ri.final_url });
      }
      if (ri.license_spdx) {
        keyFacts.push({ label: 'License', value: ri.license_spdx, source: 'repo_intelligence_3c', source_url: ri.final_url });
      }
      if (ri.activity?.activity_tier) {
        keyFacts.push({
          label: 'Activity',
          value: `${ri.activity.activity_tier}${ri.activity.days_since_push !== null ? ` (pushed ${ri.activity.days_since_push}d ago)` : ''}`,
          source: 'repo_intelligence_3c',
          source_url: ri.final_url,
        });
      }
      if (ri.manifests?.length) {
        keyFacts.push({
          label: 'Manifests',
          value: ri.manifests.map((m) => `${m.file} (${m.dependency_count} deps)`).join(', '),
          source: 'repo_intelligence_3c',
          source_url: ri.manifests[0].source_url,
        });
      }
      provenance.repository = { source: useExisting ? 'repo_intelligence_cache' : 'repo_intelligence_3c', url: ri.final_url, fetched_at: nowS };
      sources.push({
        adapter: 'github_repo_intel',
        status: 'ok',
        url: ri.final_url,
        http_status: 200,
        elapsed_ms: Date.now() - rt0,
        detail: `${ri.stars ?? 0} stars · ${ri.manifests.length} manifest(s) · ${ri.releases.length} release(s)`,
      });
    } else {
      lastExtErr = ri.error_message;
      lastExtErrKind = ri.error_kind;
      sources.push({
        adapter: 'github_repo_intel',
        status: ri.error_kind === 'rate_limited' ? 'rate_limited' : 'failed',
        url: repoTarget.canonical_url,
        http_status: null,
        elapsed_ms: Date.now() - rt0,
        detail: ri.error_message || 'Repository analysis failed',
      });
      gaps.push(ri.error_kind === 'rate_limited' ? 'rate_limited' : 'repo_api_failed');
    }
  }

  // Adapter 3: npm Registry API (use /latest endpoint to keep payload tiny & untruncated)
  const npmPkg = parseNpmPackageUrl(sanitizedUrl);
  if (npmPkg) {
    const nt0 = Date.now();
    const api = `https://registry.npmjs.org/${encodeURIComponent(npmPkg)}/latest`;
    const nr = await safeFetchWithTrace(api, { accept: 'application/json', maxBytes: 256 * 1024 });
    if (nr.ok && nr.body) {
      try {
        const d = JSON.parse(nr.body) as Record<string, any>;
        anyExternalOk = true;
        const latest = typeof d.version === 'string' ? d.version : (d['dist-tags']?.latest || null);
        summary.title = d.name || npmPkg;
        summary.description = cleanText(d.description || '', 360) || summary.description;
        summary.version = latest;
        summary.license = typeof d.license === 'string' ? d.license : summary.license;
        summary.publisher = (typeof d.author === 'string' ? d.author : d.author?.name) || d.maintainers?.[0]?.name || null;
        summary.language = 'JavaScript / TypeScript';
        if (d.homepage) {
          const hp = sanitizeAndNormalizeUrl(d.homepage);
          if (hp) related.push({ url: hp, label: 'Homepage', kind: 'homepage', source: 'npm_registry', dedupe_key: '' });
        }
        if (d.repository?.url) {
          const rurl = sanitizeAndNormalizeUrl(String(d.repository.url).replace(/^git\+/, '').replace(/\.git$/, ''));
          if (rurl) related.push({ url: rurl, label: 'Source repository', kind: 'repository', source: 'npm_registry', dedupe_key: '' });
        }
        if (latest) keyFacts.push({ label: 'Latest version', value: latest, source: 'npm_registry', source_url: api });
        if (summary.license) keyFacts.push({ label: 'License', value: summary.license, source: 'npm_registry', source_url: api });
        if (Array.isArray(d.keywords) && d.keywords.length > 0) {
          summary.topics = Array.from(new Set([...summary.topics, ...d.keywords.filter((k: unknown) => typeof k === 'string')])).slice(0, 20);
        }
        provenance.npm = { source: 'npm_registry_latest_api', url: api, fetched_at: nowS };
        sources.push({ adapter: 'npm_registry', status: 'ok', url: api, http_status: nr.status, elapsed_ms: Date.now() - nt0, detail: `v${latest || '?'} · ${summary.license || 'unknown license'}` });
      } catch {
        sources.push({ adapter: 'npm_registry', status: 'failed', url: api, http_status: nr.status, elapsed_ms: Date.now() - nt0, detail: 'Malformed npm registry JSON' });
      }
    } else {
      lastExtErr = nr.error;
      lastExtErrKind = nr.errorKind;
      sources.push({ adapter: 'npm_registry', status: 'failed', url: api, http_status: nr.status, elapsed_ms: Date.now() - nt0, detail: nr.error || 'npm request failed' });
    }
  }

  // Adapter 4: PyPI JSON API
  const pypiPkg = parsePypiPackageUrl(sanitizedUrl);
  if (pypiPkg) {
    const pt0 = Date.now();
    const api = `https://pypi.org/pypi/${encodeURIComponent(pypiPkg)}/json`;
    const pr = await safeFetchWithTrace(api, { accept: 'application/json', maxBytes: 512 * 1024 });
    if (pr.ok && pr.body) {
      try {
        const d = JSON.parse(pr.body) as Record<string, any>;
        const info = d.info || {};
        anyExternalOk = true;
        summary.title = info.name || pypiPkg;
        summary.description = cleanText(info.summary || '', 360) || summary.description;
        summary.version = info.version || null;
        summary.license = cleanText(info.license || '', 60) || summary.license;
        summary.publisher = info.author || null;
        summary.language = 'Python';
        for (const [k, u] of Object.entries((info.project_urls || {}) as Record<string, unknown>)) {
          if (typeof u === 'string') {
            const cu = sanitizeAndNormalizeUrl(u);
            if (cu) {
              const kind = classifyRelatedUrl(cu, k);
              related.push({ url: cu, label: k, kind, source: 'pypi_registry', dedupe_key: '' });
              if (kind === 'documentation' && !docsUrls.includes(cu)) docsUrls.push(cu);
            }
          }
        }
        if (info.version) keyFacts.push({ label: 'Latest version', value: info.version, source: 'pypi_registry', source_url: api });
        if (info.requires_python) keyFacts.push({ label: 'Requires Python', value: info.requires_python, source: 'pypi_registry', source_url: api });
        provenance.pypi = { source: 'pypi_json_api', url: api, fetched_at: nowS };
        sources.push({ adapter: 'pypi_registry', status: 'ok', url: api, http_status: pr.status, elapsed_ms: Date.now() - pt0, detail: `v${info.version || '?'} · Python` });
      } catch {
        sources.push({ adapter: 'pypi_registry', status: 'failed', url: api, http_status: pr.status, elapsed_ms: Date.now() - pt0, detail: 'Malformed PyPI JSON' });
      }
    } else {
      lastExtErr = pr.error;
      lastExtErrKind = pr.errorKind;
      sources.push({ adapter: 'pypi_registry', status: 'failed', url: api, http_status: pr.status, elapsed_ms: Date.now() - pt0, detail: pr.error || 'PyPI request failed' });
    }
  }

  // Adapter 5: Crossref DOI API (for research papers)
  const doi = parseDoiFromUrl(sanitizedUrl);
  if (doi) {
    const dt0 = Date.now();
    const api = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
    const cr = await safeFetchWithTrace(api, { accept: 'application/json', maxBytes: 256 * 1024 });
    if (cr.ok && cr.body) {
      try {
        const d = JSON.parse(cr.body) as Record<string, any>;
        const msg = d.message || {};
        anyExternalOk = true;
        summary.title = Array.isArray(msg.title) ? cleanText(msg.title[0] || '', 240) : summary.title;
        summary.description = cleanText(String(msg.abstract || '').replace(/<[^>]+>/g, ' '), 360) || summary.description;
        summary.publisher = cleanText(msg.publisher || '', 120) || null;
        if (typeof msg['is-referenced-by-count'] === 'number') {
          keyFacts.push({ label: 'Citations', value: String(msg['is-referenced-by-count']), source: 'crossref_api', source_url: api });
        }
        if (msg.DOI) keyFacts.push({ label: 'DOI', value: msg.DOI, source: 'crossref_api', source_url: `https://doi.org/${msg.DOI}` });
        provenance.crossref = { source: 'crossref_rest_api', url: api, fetched_at: nowS };
        sources.push({ adapter: 'crossref_api', status: 'ok', url: api, http_status: cr.status, elapsed_ms: Date.now() - dt0, detail: `DOI ${doi}` });
      } catch {
        sources.push({ adapter: 'crossref_api', status: 'failed', url: api, http_status: cr.status, elapsed_ms: Date.now() - dt0, detail: 'Malformed Crossref JSON' });
      }
    } else {
      sources.push({ adapter: 'crossref_api', status: 'unavailable', url: api, http_status: cr.status, elapsed_ms: Date.now() - dt0, detail: cr.error || 'DOI metadata unavailable' });
    }
  }

  // Adapter 6: robots.txt + HTML Website Inspection (for non-repo or supplemental context)
  if (!repoTarget) {
    const rt = await checkRobotsTxt(sanitizedUrl);
    robotsAllowed = rt.allowed;
    sources.push({
      adapter: 'robots_txt',
      status: rt.checked ? 'ok' : 'unavailable',
      url: rt.robots_url,
      http_status: rt.status,
      elapsed_ms: 0,
      detail: rt.checked
        ? `allowed=${String(rt.allowed)} · ${rt.sitemaps.length} sitemap(s)`
        : 'No robots.txt found',
    });
    for (const sm of rt.sitemaps.slice(0, 3)) {
      sitemaps.push({ url: sm });
      related.push({ url: sm, label: 'Sitemap XML', kind: 'sitemap', source: 'robots_txt', dedupe_key: '' });
    }

    const wt0 = Date.now();
    const wRes = await safeFetchWithTrace(sanitizedUrl, {
      accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
      maxBytes: 900 * 1024,
    });
    if (wRes.ok && /html|xml/i.test(wRes.contentType || 'html') && wRes.body) {
      anyExternalOk = true;
      finalUrl = wRes.finalUrl || sanitizedUrl;
      const insp = analyzeHtmlWithLinkedom(wRes.body, finalUrl, {
        htmlBytes: wRes.contentBytes,
        contentEncoding: wRes.contentEncoding,
        responseTimeMs: wRes.responseTimeMs,
        truncated: wRes.truncated,
      });
      summary.title = insp.metadata.og_title || insp.metadata.title || summary.title;
      summary.description = insp.metadata.og_description || insp.metadata.description || insp.content.excerpt || summary.description;
      summary.publisher = insp.metadata.site_name || extractDomain(finalUrl) || summary.publisher;
      summary.language = insp.metadata.language || summary.language;
      summary.word_count = insp.content.word_count;
      summary.reading_time_min = insp.content.reading_time_min;
      excerpt = insp.content.excerpt || insp.metadata.description || null;
      headings = insp.content.headings.map((h) => h.text).slice(0, 12);

      for (const f of insp.metadata.feeds.slice(0, 3)) {
        feeds.push({ url: f.url, title: f.title, type: f.type });
        related.push({ url: f.url, label: f.title || 'RSS/Atom feed', kind: 'feed', source: 'website_html', dedupe_key: '' });
      }
      if (insp.content.word_count > 0) {
        keyFacts.push({ label: 'Readable content', value: `${insp.content.word_count} words (~${insp.content.reading_time_min} min read)`, source: 'website_html_readability', source_url: finalUrl });
      }
      if (insp.structured_data.json_ld_types.length > 0) {
        keyFacts.push({ label: 'Structured data', value: insp.structured_data.json_ld_types.join(', '), source: 'website_html_jsonld', source_url: finalUrl });
      }
      keyFacts.push({
        label: 'Accessibility check',
        value: `${insp.accessibility.checks_passed}/${insp.accessibility.checks_total} structural checks passed`,
        source: 'website_html_a11y',
        source_url: finalUrl,
      });

      // Pull out repo/docs/package links discovered on the page
      const { document } = parseHTML(stripLoneSurrogates(wRes.body));
      for (const a of Array.from(document.querySelectorAll('a[href]')).slice(0, 120)) {
        const href = sanitizeAndNormalizeUrl(a.getAttribute('href') || '', finalUrl);
        if (!href) continue;
        const lbl = cleanText(a.textContent || '', 80) || href;
        const kind = classifyRelatedUrl(href, lbl);
        if (kind === 'repository' || kind === 'documentation' || kind === 'package' || kind === 'changelog' || kind === 'paper') {
          related.push({ url: href, label: lbl, kind, source: 'website_html_links', dedupe_key: '' });
          if (kind === 'documentation' && !docsUrls.includes(href) && docsUrls.length < 10) {
            docsUrls.push(href);
          }
        }
      }

      provenance.website = { source: 'website_html_linkedom', url: finalUrl, fetched_at: nowS };
      sources.push({
        adapter: 'website_html',
        status: 'ok',
        url: finalUrl,
        http_status: wRes.status,
        elapsed_ms: Date.now() - wt0,
        detail: `HTTP ${wRes.status} · ${insp.content.word_count} words · ${insp.metadata.feeds.length} feed(s)`,
      });

      // Adapter 7: Parse first discovered RSS/Atom feed (if any)
      if (feeds.length > 0) {
        const ft0 = Date.now();
        const fRes = await safeFetchWithTrace(feeds[0].url, { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml', maxBytes: 180 * 1024 });
        if (fRes.ok && fRes.body) {
          const parsedFeed = parseFeedXml(fRes.body, feeds[0].url);
          feeds[0].item_count = parsedFeed.item_count;
          if (parsedFeed.item_count > 0) {
            keyFacts.push({ label: 'Feed activity', value: `${parsedFeed.item_count} item(s) in ${parsedFeed.kind.toUpperCase()} feed`, source: 'rss_atom_feed', source_url: feeds[0].url });
          }
          sources.push({ adapter: 'rss_atom_feed', status: 'ok', url: feeds[0].url, http_status: fRes.status, elapsed_ms: Date.now() - ft0, detail: `${parsedFeed.kind.toUpperCase()} · ${parsedFeed.item_count} items` });
        } else {
          sources.push({ adapter: 'rss_atom_feed', status: 'unavailable', url: feeds[0].url, http_status: fRes.status, elapsed_ms: Date.now() - ft0, detail: fRes.error || 'Feed unreachable' });
        }
      } else {
        gaps.push('no_feed_found');
      }
    } else {
      lastExtErr = wRes.error || `HTTP ${wRes.status ?? 'error'}`;
      lastExtErrKind = wRes.errorKind;
      gaps.push(wRes.status === 403 || wRes.status === 429 ? 'paywall_or_blocked' : 'website_fetch_failed');
      sources.push({
        adapter: 'website_html',
        status: wRes.status === 403 ? 'blocked' : 'failed',
        url: sanitizedUrl,
        http_status: wRes.status,
        elapsed_ms: Date.now() - wt0,
        detail: wRes.error || `HTTP ${wRes.status ?? 'error'}`,
      });
    }
  }

  // Final status & failure preservation
  if (!anyExternalOk) {
    const hasPrevGood = Boolean(opts.prev && (opts.prev.status === 'researched' || opts.prev.status === 'partial') && opts.prev.researched_at);
    if (hasPrevGood && opts.prev) {
      return {
        cached: false,
        record: {
          ...(opts.prev as ResourceResearchRecord),
          sources,
          gaps: Array.from(new Set([...(opts.prev.gaps || []), ...gaps])),
          status: 'partial',
          error_message: lastExtErr || 'Live refresh failed; previous valid research preserved.',
          error_kind: lastExtErrKind,
          last_checked_at: nowS,
          preserved_previous: true,
          response_time_ms: Date.now() - t0,
        },
      };
    }
    return {
      cached: false,
      record: {
        registry_id: opts.registryId ?? vc?.registry_id ?? null,
        resource_kind: resourceKind,
        research_key: normKey,
        canonical_name: canonicalName,
        target_url: sanitizedUrl,
        final_url: finalUrl,
        domain: extractDomain(sanitizedUrl),
        status: vc ? 'partial' : 'failed',
        summary,
        sources,
        documentation: { docs_urls: docsUrls, feeds, sitemaps, robots_allowed: robotsAllowed, excerpt, headings, readme_present: readmePresent },
        key_facts: keyFacts,
        related_resources: deduplicateRelatedResources(related),
        vault_context: vc || {},
        gaps: vc ? Array.from(new Set([...gaps, 'offline_vault_only'])) : gaps,
        provenance,
        error_message: lastExtErr || 'All external research adapters failed or were blocked.',
        error_kind: lastExtErrKind || 'network_error',
        cache_expires_at: nowS + 300,
        researched_at: vc ? nowS : null,
        last_checked_at: nowS,
        preserved_previous: false,
        response_time_ms: Date.now() - t0,
      },
    };
  }

  return {
    cached: false,
    record: {
      registry_id: opts.registryId ?? vc?.registry_id ?? null,
      resource_kind: resourceKind,
      research_key: normKey,
      canonical_name: canonicalName,
      target_url: sanitizedUrl,
      final_url: finalUrl,
      domain: extractDomain(finalUrl || sanitizedUrl),
      status: gaps.some((g) => g === 'paywall_or_blocked' || g === 'rate_limited' || g === 'website_fetch_failed') ? 'partial' : 'researched',
      summary,
      sources,
      documentation: { docs_urls: docsUrls, feeds, sitemaps, robots_allowed: robotsAllowed, excerpt, headings, readme_present: readmePresent },
      key_facts: keyFacts,
      related_resources: deduplicateRelatedResources(related),
      vault_context: vc || {},
      gaps,
      provenance,
      error_message: null,
      error_kind: null,
      cache_expires_at: nowS + RESEARCH_CACHE_TTL_S,
      researched_at: nowS,
      last_checked_at: nowS,
      preserved_previous: false,
      response_time_ms: Date.now() - t0,
    },
  };
}

// ---------- Deterministic Live Verification Suites (3C & 3D) ----------

export async function runStage3CVerificationChecks(dbStats: {
  ok: boolean;
  integrity?: string;
  repo_total?: number;
  repo_ok?: number;
  repo_dups?: number;
}): Promise<VerificationCheckItem[]> {
  const checks: VerificationCheckItem[] = [];

  // 1. Repository URL parser & canonical dedup key
  const gh1 = parseRepositoryTarget('https://github.com/SYSTRAN/faster-whisper.git');
  const gh2 = parseRepositoryTarget('https://github.com/systran/faster-whisper?utm_source=ig');
  const gl = parseRepositoryTarget('https://gitlab.com/group/sub/project/-/tree/main');
  const nonRepo = parseRepositoryTarget('https://ollama.com/library/llama3');
  checks.push({
    name: 'Repository URL parsing & canonical deduplication keys',
    ok:
      Boolean(gh1 && gh2 && gh1.canonical_key === gh2.canonical_key && gh1.canonical_key === 'github:systran/faster-whisper') &&
      gl?.canonical_key === 'gitlab:group/sub/project' &&
      nonRepo === null,
    detail: `gh_dedup=${gh1?.canonical_key === gh2?.canonical_key}, gitlab=${gl?.canonical_key}, non_repo=null`,
  });

  // 2. README AST analysis via marked
  const sampleReadme = `# Demo Tool\n\nA fast local-first indexer for research vaults with offline search.\n\n![License](https://img.shields.io/badge/license-MIT-blue)\n\n## Install\n\n\`\`\`bash\nnpm install demo-tool\n\`\`\`\n\nRead the [documentation](https://demo.example.org/docs) or visit [GitHub](https://github.com/example/other).\n`;
  const readme = analyzeReadmeMarkdown(sampleReadme, { path: 'README.md', sourceUrl: 'https://raw.example.org/README.md' });
  checks.push({
    name: 'README Markdown AST extraction (marked)',
    ok:
      readme.present &&
      readme.title === 'Demo Tool' &&
      readme.install_commands.includes('npm install demo-tool') &&
      readme.badges_count === 1 &&
      readme.docs_links.length === 1 &&
      readme.related_links.length === 1,
    detail: `headings=${readme.heading_count}, install=${readme.install_commands.length}, badges=${readme.badges_count}, docs=${readme.docs_links.length}`,
  });

  // 3. Offline manifest parsers (package.json, pyproject.toml via smol-toml, docker-compose.yml via yaml)
  const pkg = parseManifestFile('package.json', JSON.stringify({ name: 'demo', version: '1.2.3', license: 'MIT', dependencies: { zod: '^4.0.0' }, devDependencies: { tsx: '^4.0.0' } }), 'https://example.org/package.json');
  const py = parseManifestFile('pyproject.toml', '[project]\nname = "whisper-tool"\nversion = "0.5.0"\nlicense = {text = "MIT"}\ndependencies = ["numpy>=1.24", "ctranslate2"]\n', 'https://example.org/pyproject.toml');
  const dc = parseManifestFile('docker-compose.yml', 'services:\n  api:\n    image: node:22-alpine\n  db:\n    image: sqlite:latest\n', 'https://example.org/docker-compose.yml');
  checks.push({
    name: 'Manifest parsers (JSON, smol-toml, yaml)',
    ok:
      pkg.dependency_count === 2 &&
      pkg.license === 'MIT' &&
      py.name === 'whisper-tool' &&
      py.dependency_count === 2 &&
      dc.dependency_count === 2,
    detail: `node_deps=${pkg.dependency_count}, py_deps=${py.dependency_count}, docker_svcs=${dc.dependency_count}`,
  });

  // 4. SSRF guard blocks unsafe repo target URLs
  const blockedLocal = await validatePublicTargetUrl('http://127.0.0.1/owner/repo');
  const badScheme = parseRepositoryTarget('javascript:alert(1)');
  checks.push({
    name: 'Safe URL guard blocks loopback & non-web schemes',
    ok: !blockedLocal.ok && badScheme === null,
    detail: `loopback_blocked=${!blockedLocal.ok}, js_scheme_rejected=${badScheme === null}`,
  });

  // 5. SQLite Stage 3C persistence, dedup & integrity
  checks.push({
    name: 'SQLite Stage 3C persistence, dedup & integrity',
    ok: Boolean(dbStats.ok && dbStats.integrity === 'ok' && (dbStats.repo_dups ?? 0) === 0),
    detail: `integrity=${dbStats.integrity}, repo_rows=${dbStats.repo_total ?? 0} (${dbStats.repo_ok ?? 0} analyzed/partial), dups=${dbStats.repo_dups ?? 0}`,
  });

  return checks;
}

export async function runStage3DVerificationChecks(dbStats: {
  ok: boolean;
  integrity?: string;
  rr_total?: number;
  rr_ok?: number;
  rr_dups?: number;
}): Promise<VerificationCheckItem[]> {
  const checks: VerificationCheckItem[] = [];

  // 1. Modular resource kind detection across repo & non-repo resources
  const kRepo = detectResearchKind('https://github.com/SYSTRAN/faster-whisper');
  const kNpm = detectResearchKind('https://www.npmjs.com/package/marked');
  const kPypi = detectResearchKind('https://pypi.org/project/faster-whisper/');
  const kPaper = detectResearchKind('https://arxiv.org/abs/2301.00001');
  const kDocs = detectResearchKind('https://docs.github.com/en/copilot');
  const kSite = detectResearchKind('https://ollama.com');
  checks.push({
    name: 'Modular kind classifier handles repo & non-repo resources',
    ok:
      kRepo === 'repository' &&
      kNpm === 'package' &&
      kPypi === 'package' &&
      kPaper === 'paper' &&
      kDocs === 'documentation' &&
      kSite === 'website',
    detail: `repo=${kRepo}, npm=${kNpm}, pypi=${kPypi}, paper=${kPaper}, docs=${kDocs}, site=${kSite}`,
  });

  // 2. RSS/Atom & sitemap XML parsing via linkedom
  const feed = parseFeedXml(
    '<?xml version="1.0"?><rss version="2.0"><channel><title>Tool Blog</title><item><title>v2 Released</title><link>https://example.org/v2</link></item></channel></rss>',
    'https://example.org/feed.xml'
  );
  const sm = parseSitemapXml('<urlset><url><loc>https://example.org/docs</loc></url><url><loc>https://example.org/blog</loc></url></urlset>');
  checks.push({
    name: 'Feed (RSS/Atom) & sitemap XML extraction (linkedom)',
    ok: feed.kind === 'rss' && feed.item_count === 1 && sm.url_count === 2,
    detail: `feed=${feed.kind}/${feed.item_count}, sitemap_urls=${sm.url_count}`,
  });

  // 3. Related resource deduplication
  const deduped = deduplicateRelatedResources([
    { url: 'https://ollama.com/?utm_source=ig', label: 'Ollama A', kind: 'related', source: 'a', dedupe_key: '' },
    { url: 'https://ollama.com/', label: 'Ollama B', kind: 'related', source: 'b', dedupe_key: '' },
    { url: 'javascript:alert(1)', label: 'Bad', kind: 'related', source: 'c', dedupe_key: '' },
  ]);
  checks.push({
    name: 'Related resource deduplication & scheme filtering',
    ok: deduped.length === 1 && deduped[0].dedupe_key === 'https://ollama.com',
    detail: `input=3, output=${deduped.length}, key=${deduped[0]?.dedupe_key}`,
  });

  // 4. Offline graceful vault-only research path
  const offlineRes = await researchResource({
    registryId: 99999,
    name: 'Offline Sample',
    url: null,
    offlineOnly: true,
    vaultContext: {
      registry_id: 99999,
      canonical_name: 'Offline Sample',
      canonical_url: null,
      domain: null,
      resource_type: 'tool',
      category: 'AI',
      subcategory: 'Local',
      origin_scope: 'fixture',
      curation_status: 'active',
      curator_notes: null,
      user_tags: ['offline'],
      aliases: ['sample-alias'],
      source_links: [],
      evidence_count: 2,
      enrichment_snapshot: null,
      related_in_vault: [],
    },
  });
  checks.push({
    name: 'Honest offline/no-URL vault fallback without external calls',
    ok: offlineRes.record.status === 'partial' && offlineRes.record.gaps.includes('no_url') && offlineRes.record.sources[0]?.adapter === 'local_vault_context',
    detail: `status=${offlineRes.record.status}, gaps=${offlineRes.record.gaps.join(',')}`,
  });

  // 5. Safe URL guard blocks private network research targets
  const privRes = await researchResource({
    url: 'http://169.254.169.254/latest/meta-data/',
    name: 'Metadata Test',
    force: true,
  });
  checks.push({
    name: 'Safe URL guard blocks cloud metadata & private research targets',
    ok: privRes.record.status === 'blocked' && privRes.record.error_kind === 'ssrf_blocked',
    detail: `status=${privRes.record.status}, error_kind=${privRes.record.error_kind}`,
  });

  // 6. SQLite Stage 3D persistence, dedup & integrity
  checks.push({
    name: 'SQLite Stage 3D persistence, dedup & integrity',
    ok: Boolean(dbStats.ok && dbStats.integrity === 'ok' && (dbStats.rr_dups ?? 0) === 0),
    detail: `integrity=${dbStats.integrity}, research_rows=${dbStats.rr_total ?? 0} (${dbStats.rr_ok ?? 0} researched/partial), dups=${dbStats.rr_dups ?? 0}`,
  });

  return checks;
}
