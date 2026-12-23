import crypto from 'node:crypto';
import * as jsonpatch from 'fast-json-patch';
import { distance as levenshteinDistance } from 'fastest-levenshtein';
import normalizeUrl from 'normalize-url';
import { parse as parseDomain } from 'tldts';
import { z } from 'zod';
import type { AdoptedDependencyInfo } from './src/types';

export const ALLOWED_RESOURCE_TYPES = [
  'repository',
  'library',
  'framework',
  'tool',
  'model',
  'dataset',
  'paper',
  'article',
  'documentation',
  'tutorial',
  'video',
  'course',
  'product',
  'service',
  'platform',
  'api',
  'standard',
  'architecture_pattern',
  'concept',
  'website',
  'person',
  'organization',
  'other',
] as const;

export const ALLOWED_CURATION_STATUSES = ['active', 'verified', 'archived'] as const;
export const ALLOWED_ORIGIN_SCOPES = ['explicit', 'implicit', 'hybrid', 'manual'] as const;

const SafeHttpUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL must use http:// or https:// protocol.' }
  );

export const TagStringSchema = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[\w\s./:+#-]+$/, 'Tag contains unsupported characters.');

export const CreateResourceSchema = z.object({
  canonical_name: z.string().trim().min(1, 'Resource name is required.').max(180),
  canonical_url: SafeHttpUrlSchema.optional().nullable().default(null),
  resource_type: z.string().trim().min(1).max(60).default('tool'),
  category: z.string().trim().min(1).max(100).default('Software Engineering'),
  subcategory: z.string().trim().min(1).max(100).default('General'),
  origin_scope: z.enum(ALLOWED_ORIGIN_SCOPES).optional().default('manual'),
  curation_status: z.enum(ALLOWED_CURATION_STATUSES).optional().default('active'),
  confidence: z.number().finite().min(0).max(1).optional().default(0.95),
  is_pinned: z.boolean().optional().default(false),
  curator_notes: z.string().trim().max(4000).optional().nullable().default(null),
  user_tags: z.array(TagStringSchema).max(25).optional().default([]),
  aliases: z.array(z.string().trim().min(1).max(180)).max(20).optional().default([]),
  force_duplicate: z.boolean().optional().default(false),
});

export const UpdateResourceSchema = z
  .object({
    canonical_name: z.string().trim().min(1).max(180).optional(),
    canonical_url: SafeHttpUrlSchema.optional().nullable(),
    resource_type: z.string().trim().min(1).max(60).optional(),
    category: z.string().trim().min(1).max(100).optional(),
    subcategory: z.string().trim().min(1).max(100).optional(),
    curation_status: z.enum(ALLOWED_CURATION_STATUSES).optional(),
    confidence: z.number().finite().min(0).max(1).optional(),
    is_pinned: z.boolean().optional(),
    curator_notes: z.string().trim().max(4000).optional().nullable(),
    user_tags: z.array(TagStringSchema).max(25).optional(),
    expected_version: z.number().int().positive().optional(),
    reason: z.string().trim().max(240).optional().default('Manual resource edit'),
  })
  .refine((data) => Object.keys(data).some((k) => k !== 'expected_version' && k !== 'reason'), {
    message: 'Provide at least one field to update.',
  });

export const DeleteResourceSchema = z.object({
  reason: z.string().trim().max(240).optional().default('Moved to Recycle Bin'),
  permanent: z.boolean().optional().default(false),
  confirm_permanent: z.boolean().optional().default(false),
  force_permanent: z.boolean().optional().default(false),
});

export const ArchiveResourceSchema = z.object({
  archived: z.boolean().default(true),
  reason: z.string().trim().max(240).optional().default('Manual archive toggle'),
});

export const AddAliasSchema = z.object({
  alias_value: z.string().trim().min(1, 'Alias value is required.').max(180),
  alias_kind: z.enum(['name', 'url', 'domain', 'slug', 'acronym', 'handle', 'doi']).optional().default('name'),
  is_primary: z.boolean().optional().default(false),
});

export const BulkActionSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, 'Select at least one resource.').max(200),
  action: z.enum([
    'verify',
    'activate',
    'archive',
    'unarchive',
    'soft_delete',
    'restore',
    'pin',
    'unpin',
    'set_category',
    'set_type',
    'add_tag',
    'remove_tag',
  ]),
  value: z.string().trim().max(120).optional(),
  reason: z.string().trim().max(240).optional().default('Bulk curation operation'),
});

export const MergeResourcesSchema = z
  .object({
    target_id: z.number().int().positive(),
    source_ids: z.array(z.number().int().positive()).min(1).max(25),
    reason: z.string().trim().max(200).optional().default('manual_safe_merge'),
  })
  .refine((d) => !d.source_ids.includes(d.target_id), {
    message: 'Cannot merge a resource into itself.',
  });

export const MaintenanceActionSchema = z.object({
  action: z.enum(['scan', 'recompute_counts', 'normalize_aliases', 'integrity']).default('scan'),
});

export const EnrichApplySchema = z.object({
  provider: z.enum(['github', 'npm', 'pypi', 'crossref']),
  metadata: z.record(z.string(), z.unknown()),
  apply_fields: z.array(z.enum(['canonical_name', 'canonical_url', 'category', 'subcategory', 'curator_notes', 'user_tags'])).optional().default([]),
});

export const ImportResourcesSchema = z.object({
  items: z
    .array(
      z.object({
        canonical_name: z.string().trim().min(1).max(180),
        canonical_url: SafeHttpUrlSchema.optional().nullable().default(null),
        resource_type: z.string().trim().min(1).max(60).optional().default('tool'),
        category: z.string().trim().min(1).max(100).optional().default('Software Engineering'),
        subcategory: z.string().trim().min(1).max(100).optional().default('General'),
        curator_notes: z.string().trim().max(4000).optional().nullable().default(null),
        user_tags: z.array(TagStringSchema).max(25).optional().default([]),
        aliases: z.array(z.string().trim().min(1).max(180)).max(20).optional().default([]),
      })
    )
    .min(1, 'Import payload must contain at least one resource.')
    .max(50),
  skip_duplicates: z.boolean().optional().default(true),
});

export const ADOPTED_MANAGEMENT_DEPENDENCIES: AdoptedDependencyInfo[] = [
  {
    name: 'zod',
    version: '3.x / 4.x',
    license: 'MIT',
    repository: 'https://github.com/colinhacks/zod',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Strict TypeScript-first runtime validation for every resource create, edit, alias, merge, bulk, import, and maintenance request.',
  },
  {
    name: 'fast-json-patch',
    version: '3.x',
    license: 'MIT',
    repository: 'https://github.com/Starcounter-Jack/JSON-Patch',
    offline_capable: true,
    cached_locally: true,
    purpose: 'RFC 6902 structural JSON Patch diffing for complete, auditable, reversible change history across resource edits and bulk updates.',
  },
  {
    name: 'normalize-url',
    version: '10.x',
    license: 'MIT',
    repository: 'https://github.com/sindresorhus/normalize-url',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Deterministic canonical URL normalization and tracking-parameter stripping on resource creation and editing.',
  },
  {
    name: 'tldts',
    version: '7.6.10',
    license: 'MIT',
    repository: 'https://github.com/remusao/tldts',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Public-suffix-aware root domain extraction for duplicate checking and safe URL handling.',
  },
  {
    name: 'fastest-levenshtein',
    version: '1.0.16',
    license: 'MIT',
    repository: 'https://github.com/ka-weihe/fastest-levenshtein',
    offline_capable: true,
    cached_locally: true,
    purpose: 'High-speed edit-distance similarity checks for pre-create duplicate alerts and registry maintenance scans.',
  },
  {
    name: 'fuse.js',
    version: '7.5.0',
    license: 'Apache-2.0',
    repository: 'https://github.com/krisk/Fuse',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Client-side and server-side fuzzy search across canonical names, aliases, tags, and curator notes.',
  },
  {
    name: 'node:crypto (SHA-256)',
    version: 'Node 22 stdlib',
    license: 'MIT',
    repository: 'https://github.com/nodejs/node',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Deterministic registry_key generation, batch correlation IDs, and integrity checksums on JSON/CSV exports.',
  },
  {
    name: 'SQLite3 (WAL mode)',
    version: 'Python stdlib',
    license: 'Public Domain',
    repository: 'https://www.sqlite.org',
    offline_capable: true,
    cached_locally: true,
    purpose: 'ACID transactional storage with foreign-key enforcement, soft-delete Recycle Bin, optimistic versioning, and audit rollback snapshots.',
  },
];

export function getManagementDiagnostics() {
  return {
    engine: 'Hikidashi Resource Lifecycle Manager v2.7',
    offline_only: true,
    paid_apis_used: false,
    public_enrichment_interfaces: [
      { id: 'github', name: 'GitHub Public REST API', auth_required: false, docs: 'https://docs.github.com/en/rest', rate_limit: '60 req/hr unauthenticated' },
      { id: 'npm', name: 'npm Registry Public API', auth_required: false, docs: 'https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md', rate_limit: 'Public / no key' },
      { id: 'pypi', name: 'PyPI JSON Public API', auth_required: false, docs: 'https://warehouse.pypa.io/api-reference/json.html', rate_limit: 'Public / no key' },
      { id: 'crossref', name: 'Crossref REST API', auth_required: false, docs: 'https://api.crossref.org/swagger-ui/index.html', rate_limit: 'Public polite pool' },
    ],
    safeguards: [
      'Zod runtime schema validation on every mutating endpoint',
      'RFC 6902 JSON Patch audit logs with 1-click snapshot rollback',
      'Non-destructive soft delete (Recycle Bin) preserving evidence & provenance',
      'Strict URL scheme allowlist (http/https only) and formula-safe CSV exports',
      'Allowlisted zero-auth public API metadata preview with SSRF protections',
      'Parameterized SQLite queries in WAL mode with foreign key enforcement',
    ],
    adopted_dependencies: ADOPTED_MANAGEMENT_DEPENDENCIES,
    checked_at: Date.now(),
  };
}

export function normalizeSafeUrl(rawUrl: string | null | undefined): {
  canonical_url: string | null;
  normalized_url: string | null;
  domain: string | null;
} {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return { canonical_url: null, normalized_url: null, domain: null };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { canonical_url: null, normalized_url: null, domain: null };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { canonical_url: null, normalized_url: null, domain: null };
  }
  let normalized: string;
  try {
    normalized = normalizeUrl(parsed.toString(), {
      stripWWW: true,
      removeTrailingSlash: true,
      removeQueryParameters: [/^utm_\w+/i, 'ref', 'fbclid', 'gclid', 'igshid', 'mc_cid', 'mc_eid'],
    });
  } catch {
    normalized = parsed.toString();
  }
  const domInfo = parseDomain(parsed.hostname);
  const domain = domInfo.domain ? domInfo.domain.toLowerCase() : parsed.hostname.toLowerCase().replace(/^www\./, '');
  return {
    canonical_url: parsed.toString(),
    normalized_url: normalized,
    domain,
  };
}

export function buildManualRegistryKey(name: string, normalizedUrl: string | null): string {
  const base = normalizedUrl ? `url:${normalizedUrl}` : `manual:${name.toLowerCase().trim()}`;
  const digest = crypto.createHash('sha256').update(`${base}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 12);
  return `reg:manual:${digest}`;
}

export function computeJsonPatch(before: Record<string, unknown>, after: Record<string, unknown>): jsonpatch.Operation[] {
  return jsonpatch.compare(before, after);
}

export function computeChecksum(payload: string): string {
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function generateBatchId(): string {
  return `batch_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function resourcesToSafeCsv(items: Record<string, unknown>[]): string {
  const headers = [
    'id',
    'registry_key',
    'canonical_name',
    'resource_type',
    'category',
    'subcategory',
    'origin_scope',
    'curation_status',
    'created_by',
    'is_pinned',
    'canonical_url',
    'domain',
    'confidence',
    'source_count',
    'alias_count',
    'entity_count',
    'user_tags',
    'curator_notes',
    'version',
    'deleted_at',
    'updated_at',
  ];
  const rows = items.map((item) =>
    headers
      .map((h) => {
        const val = item[h];
        if (Array.isArray(val)) return sanitizeCsvCell(val.join('; '));
        return sanitizeCsvCell(val);
      })
      .join(',')
  );
  return [headers.join(','), ...rows].join('\n');
}

export function findFuzzyDuplicateMatches(
  candidateName: string,
  candidateUrl: string | null,
  existing: Array<{ id: number; canonical_name: string; normalized_url: string | null; curation_status: string; deleted_at?: number | null }>
): Array<{ id: number; canonical_name: string; similarity: number; match_reason: string; deleted: boolean }> {
  const normName = candidateName.toLowerCase().trim();
  const normUrl = candidateUrl ? normalizeSafeUrl(candidateUrl).normalized_url : null;
  const matches: Array<{ id: number; canonical_name: string; similarity: number; match_reason: string; deleted: boolean }> = [];

  for (const row of existing) {
    if (normUrl && row.normalized_url && row.normalized_url === normUrl) {
      matches.push({
        id: row.id,
        canonical_name: row.canonical_name,
        similarity: 1,
        match_reason: 'exact_url',
        deleted: Boolean(row.deleted_at),
      });
      continue;
    }
    const existingName = (row.canonical_name || '').toLowerCase().trim();
    if (!existingName || !normName) continue;
    if (existingName === normName) {
      matches.push({
        id: row.id,
        canonical_name: row.canonical_name,
        similarity: 1,
        match_reason: 'exact_name',
        deleted: Boolean(row.deleted_at),
      });
      continue;
    }
    const maxLen = Math.max(normName.length, existingName.length);
    if (maxLen < 4) continue;
    const dist = levenshteinDistance(normName, existingName);
    const sim = 1 - dist / maxLen;
    if (sim >= 0.84) {
      matches.push({
        id: row.id,
        canonical_name: row.canonical_name,
        similarity: Number(sim.toFixed(3)),
        match_reason: 'fuzzy_name',
        deleted: Boolean(row.deleted_at),
      });
    }
  }
  return matches.sort((a, b) => b.similarity - a.similarity).slice(0, 5);
}

export interface EnrichmentPreviewResult {
  supported: boolean;
  provider?: 'github' | 'npm' | 'pypi' | 'crossref';
  endpoint?: string;
  fetched_at?: number;
  offline_fallback?: boolean;
  message?: string;
  metadata?: Record<string, unknown>;
  suggested_updates?: {
    canonical_name?: string;
    canonical_url?: string;
    category?: string;
    subcategory?: string;
    curator_notes?: string;
    user_tags?: string[];
  };
}

function detectPublicApiTarget(rawUrl: string): {
  provider: 'github' | 'npm' | 'pypi' | 'crossref';
  endpoint: string;
} | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const parts = parsed.pathname.split('/').filter(Boolean);

  if (host === 'github.com' && parts.length >= 2) {
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (/^[a-zA-Z0-9_.-]+$/.test(owner) && /^[a-zA-Z0-9_.-]+$/.test(repo)) {
      return {
        provider: 'github',
        endpoint: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      };
    }
  }
  if (host === 'npmjs.com' && parts[0] === 'package' && parts[1]) {
    const pkg = parts[1].startsWith('@') && parts[2] ? `${parts[1]}/${parts[2]}` : parts[1];
    if (/^(@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(pkg)) {
      return {
        provider: 'npm',
        endpoint: `https://registry.npmjs.org/${pkg.split('/').map(encodeURIComponent).join('/')}`,
      };
    }
  }
  if (host === 'pypi.org' && parts[0] === 'project' && parts[1]) {
    const pkg = parts[1];
    if (/^[a-zA-Z0-9_.-]+$/.test(pkg)) {
      return {
        provider: 'pypi',
        endpoint: `https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`,
      };
    }
  }
  if (host === 'doi.org' && parts.length >= 2) {
    const doi = parts.join('/');
    if (/^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/.test(doi)) {
      return {
        provider: 'crossref',
        endpoint: `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
      };
    }
  }
  return null;
}

const ALLOWED_ENRICH_HOSTS = new Set(['api.github.com', 'registry.npmjs.org', 'pypi.org', 'api.crossref.org']);

export async function previewPublicApiEnrichment(rawUrl: string | null | undefined): Promise<EnrichmentPreviewResult> {
  if (!rawUrl || !rawUrl.trim()) {
    return {
      supported: false,
      message: 'Add a GitHub, npm, PyPI, or DOI URL to preview authorized public metadata.',
    };
  }
  const target = detectPublicApiTarget(rawUrl.trim());
  if (!target) {
    return {
      supported: false,
      message: 'No zero-auth public API matched this URL. Supported: github.com, npmjs.com/package, pypi.org/project, doi.org.',
    };
  }
  const endpointUrl = new URL(target.endpoint);
  if (endpointUrl.protocol !== 'https:' || !ALLOWED_ENRICH_HOSTS.has(endpointUrl.hostname)) {
    return { supported: false, message: 'Blocked non-allowlisted enrichment host.' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(endpointUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Hikidashi-Resource-Manager/2.7 (public metadata preview)',
      },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        supported: true,
        provider: target.provider,
        endpoint: target.endpoint,
        offline_fallback: true,
        message: `Public ${target.provider} API returned HTTP ${resp.status} (rate-limited, unavailable, or private). Local record unchanged.`,
      };
    }
    const json = (await resp.json()) as Record<string, any>;
    const fetchedAt = Date.now();

    if (target.provider === 'github') {
      const topics = Array.isArray(json.topics) ? json.topics.filter((t: unknown) => typeof t === 'string').slice(0, 8) : [];
      const metadata = {
        provider: 'github',
        full_name: json.full_name,
        description: json.description,
        stars: json.stargazers_count,
        forks: json.forks_count,
        open_issues: json.open_issues_count,
        language: json.language,
        license: json.license?.spdx_id || json.license?.name || null,
        topics,
        default_branch: json.default_branch,
        homepage: json.homepage || null,
        archived_upstream: Boolean(json.archived),
        pushed_at: json.pushed_at,
      };
      return {
        supported: true,
        provider: 'github',
        endpoint: target.endpoint,
        fetched_at: fetchedAt,
        metadata,
        suggested_updates: {
          canonical_url: typeof json.html_url === 'string' ? json.html_url : undefined,
          curator_notes: typeof json.description === 'string' && json.description.trim() ? json.description.trim().slice(0, 500) : undefined,
          user_tags: topics.slice(0, 5),
        },
      };
    }

    if (target.provider === 'npm') {
      const latest = json['dist-tags']?.latest || null;
      const latestMeta = latest && json.versions ? json.versions[latest] : null;
      const keywords = Array.isArray(json.keywords) ? json.keywords.filter((k: unknown) => typeof k === 'string').slice(0, 8) : [];
      const metadata = {
        provider: 'npm',
        name: json.name,
        latest_version: latest,
        description: json.description || latestMeta?.description || null,
        license: typeof json.license === 'string' ? json.license : latestMeta?.license || null,
        homepage: json.homepage || latestMeta?.homepage || null,
        keywords,
        modified_at: json.time?.modified || null,
      };
      return {
        supported: true,
        provider: 'npm',
        endpoint: target.endpoint,
        fetched_at: fetchedAt,
        metadata,
        suggested_updates: {
          curator_notes: typeof metadata.description === 'string' ? metadata.description.slice(0, 500) : undefined,
          user_tags: keywords.slice(0, 5),
        },
      };
    }

    if (target.provider === 'pypi') {
      const info = json.info || {};
      const metadata = {
        provider: 'pypi',
        name: info.name,
        latest_version: info.version,
        summary: info.summary || null,
        author: info.author || null,
        license: info.license || null,
        requires_python: info.requires_python || null,
        home_page: info.home_page || info.project_url || null,
      };
      return {
        supported: true,
        provider: 'pypi',
        endpoint: target.endpoint,
        fetched_at: fetchedAt,
        metadata,
        suggested_updates: {
          curator_notes: typeof info.summary === 'string' && info.summary.trim() ? info.summary.trim().slice(0, 500) : undefined,
        },
      };
    }

    // crossref
    const msg = json.message || {};
    const title = Array.isArray(msg.title) ? msg.title[0] : null;
    const authors = Array.isArray(msg.author)
      ? msg.author.slice(0, 6).map((a: any) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean)
      : [];
    const metadata = {
      provider: 'crossref',
      doi: msg.DOI || null,
      title,
      authors,
      container_title: Array.isArray(msg['container-title']) ? msg['container-title'][0] : null,
      publisher: msg.publisher || null,
      published_year: msg.published?.['date-parts']?.[0]?.[0] || msg.created?.['date-parts']?.[0]?.[0] || null,
      citation_count: msg['is-referenced-by-count'] ?? null,
    };
    return {
      supported: true,
      provider: 'crossref',
      endpoint: target.endpoint,
      fetched_at: fetchedAt,
      metadata,
      suggested_updates: {
        canonical_name: typeof title === 'string' && title.trim() ? title.trim().slice(0, 180) : undefined,
        category: 'Research & Publications',
      },
    };
  } catch (err) {
    return {
      supported: true,
      provider: target.provider,
      endpoint: target.endpoint,
      offline_fallback: true,
      message: `Public ${target.provider} API unreachable in current environment (${err instanceof Error ? err.name : 'network error'}). Local-only mode remains unaffected.`,
    };
  } finally {
    clearTimeout(timeout);
  }
}
