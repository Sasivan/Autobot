import crypto from 'node:crypto';
import normalizeUrl from 'normalize-url';
import { distance as levenshteinDistance } from 'fastest-levenshtein';
import Fuse from 'fuse.js';
import { getDomain } from 'tldts';
import type { AdoptedDependencyInfo, UnifiedOriginKind } from './server-resource-classification.ts';

export type RegistryOriginScope = 'explicit' | 'implicit' | 'hybrid';
export type RegistryCurationStatus = 'active' | 'verified' | 'archived';

export interface RegistrySyncClassificationInput {
  id: number;
  origin_kind: UnifiedOriginKind;
  canonical_key: string;
  display_name: string;
  canonical_url: string | null;
  domain: string | null;
  prior_type: string;
  resource_type: string;
  category: string;
  subcategory: string;
  confidence: number;
  classification_method: string;
  signals: string[];
  triggering_entities: string[];
  evidence: unknown[];
  alternatives: unknown[];
  rationale: string | null;
  review_status: string;
  source_count: number;
  primary_source_id: number | null;
  implicit_canonical_id: number | null;
  source_links: {
    source_id: number;
    capture_id: number;
    origin_kind: UnifiedOriginKind;
    origin_record_id: number | null;
  }[];
}

export interface RegistrySyncEntityInput {
  id: number;
  canonical_key: string;
  canonical_name: string;
  category: string;
  subcategory: string | null;
  normalized_form: string;
  aliases: string[];
  signals: string[];
  source_count: number;
  total_mentions: number;
  confidence: number;
  canonical_url: string | null;
  domain: string | null;
  merged_into_id: number | null;
}

export interface RegistrySyncManualMerge {
  source_key: string;
  target_key: string;
  reason: string;
}

export interface RegistrySyncPreservedCuration {
  registry_key: string;
  curation_status: RegistryCurationStatus;
}

export interface RegistrySyncInputs {
  classifications: RegistrySyncClassificationInput[];
  canonical_entities: RegistrySyncEntityInput[];
  explicit_count: number;
  implicit_count: number;
  manual_merges: RegistrySyncManualMerge[];
  dismissed_candidate_pairs: string[];
  preserved_curations: RegistrySyncPreservedCuration[];
  last_run_input_hash: string | null;
}

export interface RegistryAliasDraft {
  alias_kind: 'canonical_key' | 'url' | 'name' | 'repo_slug';
  alias_value: string;
  normalized_value: string;
  stage_origin: '2a_explicit' | '2b_entity' | '2c_implicit' | '2d_classification' | 'manual_merge';
  is_primary: boolean;
  classification_id: number | null;
}

export interface RegistrySourceLinkDraft {
  source_id: number;
  capture_id: number;
  stage_origin: '2a_explicit' | '2c_implicit' | '2d_classification';
  origin_record_id: number | null;
  confidence: number;
}

export interface RegistryEntityLinkDraft {
  canonical_entity_id: number;
  match_reason: 'exact_url' | 'domain_and_name' | 'exact_name' | 'triggering_entity' | 'fuzzy_name';
  similarity: number;
}

export interface RegistryMergeLogDraft {
  merge_kind: 'auto_dedup';
  target_key: string;
  target_name: string;
  source_key: string;
  source_name: string;
  similarity: number;
  reason: string;
}

export interface RegistryMergeCandidateDraft {
  left_key: string;
  right_key: string;
  similarity: number;
  reason: string;
  shared_signals: string[];
}

export interface CentralResourceDraft {
  registry_key: string;
  canonical_name: string;
  canonical_url: string | null;
  normalized_url: string | null;
  domain: string | null;
  resource_type: string;
  category: string;
  subcategory: string;
  origin_scope: RegistryOriginScope;
  confidence: number;
  explicit_count: number;
  implicit_count: number;
  classification_count: number;
  curation_status: RegistryCurationStatus;
  primary_classification_id: number | null;
  implicit_canonical_id: number | null;
  signals: string[];
  evidence_summary: {
    triggering_entities: string[];
    classification_methods: string[];
    rationales: string[];
    prior_keys: string[];
    top_evidence: unknown[];
    alternatives: unknown[];
  };
  aliases: RegistryAliasDraft[];
  source_links: RegistrySourceLinkDraft[];
  entity_links: RegistryEntityLinkDraft[];
}

export interface RegistrySyncPayload {
  status: 'completed' | 'partial' | 'empty' | 'failed';
  input_hash: string;
  input_classifications_count: number;
  input_explicit_count: number;
  input_implicit_count: number;
  input_entities_count: number;
  canonical_count: number;
  hybrid_count: number;
  aliases_collapsed: number;
  entity_links_count: number;
  source_links_count: number;
  merge_candidates_count: number;
  auto_merges_count: number;
  manual_merges_preserved: number;
  warnings: string[];
  processing_ms: number;
  resources: CentralResourceDraft[];
  auto_merges: RegistryMergeLogDraft[];
  merge_candidates: RegistryMergeCandidateDraft[];
}

export interface RegistryDiagnostics {
  engine: string;
  dedup_strategies: string[];
  offline_only: boolean;
  external_apis_used: boolean;
  adopted_dependencies: AdoptedDependencyInfo[];
  checked_at: number;
}

const GENERIC_ROOT_HOSTS = new Set([
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'huggingface.co',
  'openai.com',
  'anthropic.com',
  'google.com',
  'ai.google.dev',
  'youtube.com',
  'youtu.be',
  'x.com',
  'twitter.com',
  'instagram.com',
  'reddit.com',
  'pypi.org',
  'npmjs.com',
  'docs.rs',
  'crates.io',
]);

const STRIP_QUERY_PARAMS = [
  /^utm_/i,
  'ref',
  'ref_src',
  'fbclid',
  'gclid',
  'igsh',
  'igshid',
  'si',
  'feature',
  'mc_cid',
  'mc_eid',
];

export function safeNormalizeUrl(raw: string | null | undefined): {
  normalized_url: string | null;
  domain: string | null;
  pathname: string;
  has_query: boolean;
  is_root_url: boolean;
  repo_full: string | null;
  repo_slug: string | null;
} {
  if (!raw || !raw.trim()) {
    return {
      normalized_url: null,
      domain: null,
      pathname: '/',
      has_query: false,
      is_root_url: true,
      repo_full: null,
      repo_slug: null,
    };
  }
  const trimmed = raw.trim();
  try {
    const parsedInitial = new URL(trimmed);
    if (parsedInitial.protocol !== 'http:' && parsedInitial.protocol !== 'https:') {
      return {
        normalized_url: null,
        domain: null,
        pathname: '/',
        has_query: false,
        is_root_url: true,
        repo_full: null,
        repo_slug: null,
      };
    }
    const clean = normalizeUrl(trimmed, {
      defaultProtocol: 'https',
      forceHttps: true,
      stripHash: true,
      stripWWW: true,
      removeTrailingSlash: true,
      removeSingleSlash: true,
      sortQueryParameters: true,
      removeQueryParameters: STRIP_QUERY_PARAMS,
    });
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    const domain = getDomain(clean) || host;
    const pathname = parsed.pathname || '/';
    const hasQuery = parsed.search.length > 0;
    const isRootUrl = (pathname === '/' || pathname === '') && !hasQuery;

    let repoFull: string | null = null;
    let repoSlug: string | null = null;
    if (host === 'github.com' || host === 'gitlab.com' || host === 'bitbucket.org' || host === 'huggingface.co') {
      const parts = pathname.split('/').filter(Boolean);
      if (parts.length >= 2) {
        repoFull = `${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
        repoSlug = parts[1].toLowerCase();
      }
    }

    return {
      normalized_url: clean,
      domain,
      pathname,
      has_query: hasQuery,
      is_root_url: isRootUrl,
      repo_full: repoFull,
      repo_slug: repoSlug,
    };
  } catch {
    return {
      normalized_url: null,
      domain: getDomain(trimmed) || null,
      pathname: '/',
      has_query: false,
      is_root_url: true,
      repo_full: null,
      repo_slug: null,
    };
  }
}

export function normalizeNameToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/\b(official reference|official documentation|official website|documentation|docs|cli & filtergraph documentation|container documentation)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function compactNameKey(raw: string): string {
  return normalizeNameToken(raw).replace(/\s+/g, '');
}

export function stringSimilarity(a: string, b: string): number {
  const na = compactNameKey(a);
  const nb = compactNameKey(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const dist = levenshteinDistance(na, nb);
  const maxLen = Math.max(na.length, nb.length);
  return Math.max(0, Math.min(1, Number((1 - dist / maxLen).toFixed(4))));
}

function tokenJaccard(a: string, b: string): number {
  const ta = new Set(normalizeNameToken(a).split(' ').filter((w) => w.length > 1));
  const tb = new Set(normalizeNameToken(b).split(' ').filter((w) => w.length > 1));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const w of ta) {
    if (tb.has(w)) inter += 1;
  }
  const union = ta.size + tb.size - inter;
  return union > 0 ? inter / union : 0;
}

function stripDomainExtension(nameOrDomain: string): string {
  const lower = nameOrDomain.toLowerCase().trim();
  return lower.replace(/\.(com|org|dev|io|ai|app|net|co|xyz|gg|rs)$/i, '');
}

function isDomainDerivedName(name: string, domain: string | null): boolean {
  if (!domain) return false;
  const a = compactNameKey(stripDomainExtension(name));
  const b = compactNameKey(stripDomainExtension(domain));
  return Boolean(a && b && a === b);
}

interface PreparedItem {
  cls: RegistrySyncClassificationInput;
  normUrl: string | null;
  domain: string | null;
  isRootUrl: boolean;
  repoFull: string | null;
  repoSlug: string | null;
  compactName: string;
  strippedCompactName: string;
  tokenName: string;
  manualTargetKey: string | null;
}

function resolveManualTarget(key: string, mergeMap: Map<string, string>): string {
  let curr = key;
  const seen = new Set<string>();
  while (mergeMap.has(curr) && !seen.has(curr)) {
    seen.add(curr);
    curr = mergeMap.get(curr)!;
  }
  return curr;
}

function buildPreparedItem(
  cls: RegistrySyncClassificationInput,
  manualMap: Map<string, string>
): PreparedItem {
  const urlInfo = safeNormalizeUrl(cls.canonical_url);
  const effectiveDomain = cls.domain || urlInfo.domain || null;
  const stripped = stripDomainExtension(cls.display_name);
  return {
    cls,
    normUrl: urlInfo.normalized_url,
    domain: effectiveDomain,
    isRootUrl: urlInfo.is_root_url,
    repoFull: urlInfo.repo_full,
    repoSlug: urlInfo.repo_slug,
    compactName: compactNameKey(cls.display_name),
    strippedCompactName: compactNameKey(stripped),
    tokenName: normalizeNameToken(cls.display_name),
    manualTargetKey: manualMap.has(cls.canonical_key) ? resolveManualTarget(cls.canonical_key, manualMap) : null,
  };
}

function shouldAutoMerge(a: PreparedItem, b: PreparedItem): {
  merge: boolean;
  reason: string;
  similarity: number;
} {
  // 1. Respect persisted user manual merge target keys
  if (a.manualTargetKey && b.manualTargetKey && a.manualTargetKey === b.manualTargetKey) {
    return { merge: true, reason: 'manual_merge_preserved', similarity: 1 };
  }
  if (a.manualTargetKey && a.manualTargetKey === b.cls.canonical_key) {
    return { merge: true, reason: 'manual_merge_preserved', similarity: 1 };
  }
  if (b.manualTargetKey && b.manualTargetKey === a.cls.canonical_key) {
    return { merge: true, reason: 'manual_merge_preserved', similarity: 1 };
  }

  // 2. Exact identical canonical_key across explicit & implicit
  if (a.cls.canonical_key === b.cls.canonical_key) {
    return { merge: true, reason: 'exact_canonical_key', similarity: 1 };
  }

  // 3. Exact non-root canonical URL match (e.g. github.com/spanthetree profile + person)
  if (a.normUrl && b.normUrl && a.normUrl === b.normUrl && !a.isRootUrl) {
    return { merge: true, reason: 'exact_nonroot_url', similarity: 1 };
  }

  // 4. Root URL match ONLY when normalized name / domain-stripped name strongly aligns
  if (a.normUrl && b.normUrl && a.normUrl === b.normUrl && a.isRootUrl) {
    const sim = Math.max(
      stringSimilarity(a.cls.display_name, b.cls.display_name),
      stringSimilarity(stripDomainExtension(a.cls.display_name), stripDomainExtension(b.cls.display_name))
    );
    if (sim >= 0.85) {
      return { merge: true, reason: 'root_url_name_match', similarity: sim };
    }
    return { merge: false, reason: 'root_url_guard_divergent_names', similarity: sim };
  }

  // 5. GitHub/GitLab repo slug matching a recognized entity/tool (e.g., SYSTRAN/faster-whisper <-> faster-whisper)
  if (a.repoSlug && b.compactName && !b.repoFull && a.repoSlug.replace(/[^a-z0-9]/g, '') === b.compactName) {
    return { merge: true, reason: 'repo_entity_slug_match', similarity: 0.96 };
  }
  if (b.repoSlug && a.compactName && !a.repoFull && b.repoSlug.replace(/[^a-z0-9]/g, '') === a.compactName) {
    return { merge: true, reason: 'repo_entity_slug_match', similarity: 0.96 };
  }

  // 6. Exact normalized name match when neither has conflicting non-root URLs
  if (
    a.strippedCompactName &&
    a.strippedCompactName === b.strippedCompactName &&
    a.strippedCompactName.length >= 4 &&
    (!a.normUrl || !b.normUrl || a.isRootUrl || b.isRootUrl || a.domain === b.domain)
  ) {
    // Do not merge different entity/person/org if they point to completely different non-generic domains
    if (
      a.domain &&
      b.domain &&
      a.domain !== b.domain &&
      !GENERIC_ROOT_HOSTS.has(a.domain) &&
      !GENERIC_ROOT_HOSTS.has(b.domain)
    ) {
      return { merge: false, reason: 'distinct_domains', similarity: 0 };
    }
    return { merge: true, reason: 'exact_normalized_name', similarity: 0.95 };
  }

  return { merge: false, reason: 'distinct', similarity: 0 };
}

function chooseBestCanonicalName(items: PreparedItem[]): string {
  const ranked = [...items].sort((a, b) => {
    const scoreItem = (p: PreparedItem): number => {
      let score = 0;
      if (!isDomainDerivedName(p.cls.display_name, p.domain)) score += 30;
      if (!p.cls.display_name.includes('.')) score += 10;
      if (p.cls.origin_kind === 'explicit') score += 8;
      if (p.repoFull && p.cls.display_name.includes('/')) score += 15;
      if (/[A-Z]/.test(p.cls.display_name)) score += 5;
      score += p.cls.confidence * 10;
      score += p.cls.source_count * 3;
      return score;
    };
    return scoreItem(b) - scoreItem(a);
  });
  return ranked[0]?.cls.display_name || items[0].cls.display_name;
}

function chooseBestClassificationItem(items: PreparedItem[]): PreparedItem {
  const ranked = [...items].sort((a, b) => {
    const scoreItem = (p: PreparedItem): number => {
      let score = 0;
      if (p.cls.review_status === 'overridden') score += 100;
      else if (p.cls.review_status === 'verified') score += 50;
      if (p.normUrl && !p.isRootUrl) score += 25;
      if (p.repoFull) score += 15;
      if (p.cls.origin_kind === 'explicit') score += 8;
      score += p.cls.confidence * 20;
      score += p.cls.source_count * 4;
      return score;
    };
    return scoreItem(b) - scoreItem(a);
  });
  return ranked[0];
}

function deriveRegistryKey(primary: PreparedItem, groupItems: PreparedItem[]): string {
  // Prefer explicit non-root normalized URL key or repo key for stability across runs
  const withNonRootUrl = groupItems.find((g) => g.normUrl && !g.isRootUrl);
  if (withNonRootUrl?.normUrl) {
    const stripped = withNonRootUrl.normUrl.replace(/^https?:\/\//i, '').toLowerCase();
    return `reg:${stripped.slice(0, 140)}`;
  }
  const withExplicitRoot = groupItems.find(
    (g) => g.normUrl && g.isRootUrl && !GENERIC_ROOT_HOSTS.has((g.domain || '').toLowerCase())
  );
  if (withExplicitRoot?.domain) {
    return `reg:domain:${withExplicitRoot.domain.toLowerCase()}`;
  }
  const rawSlug = compactNameKey(primary.cls.display_name) || primary.cls.canonical_key;
  return `reg:${primary.cls.resource_type}:${rawSlug.slice(0, 96)}`;
}

export function computeRegistryInputHash(inputs: RegistrySyncInputs): string {
  const fingerprint = JSON.stringify({
    cls: inputs.classifications.map((c) => [
      c.id,
      c.origin_kind,
      c.canonical_key,
      c.resource_type,
      c.category,
      c.subcategory,
      c.review_status,
      c.source_links.length,
    ]),
    ents: inputs.canonical_entities.map((e) => [e.id, e.canonical_key, e.canonical_name, e.merged_into_id]),
    merges: inputs.manual_merges,
    curations: inputs.preserved_curations,
    dismissed: inputs.dismissed_candidate_pairs,
  });
  return crypto.createHash('sha256').update(fingerprint).digest('hex');
}

export function buildCentralRegistry(
  inputs: RegistrySyncInputs
): { cached: boolean; input_hash: string; payload: RegistrySyncPayload | null } {
  const startedAt = Date.now();
  const inputHash = computeRegistryInputHash(inputs);

  if (inputs.last_run_input_hash && inputs.last_run_input_hash === inputHash) {
    return { cached: true, input_hash: inputHash, payload: null };
  }

  const warnings: string[] = [];
  if (inputs.classifications.length === 0) {
    return {
      cached: false,
      input_hash: inputHash,
      payload: {
        status: 'empty',
        input_hash: inputHash,
        input_classifications_count: 0,
        input_explicit_count: inputs.explicit_count,
        input_implicit_count: inputs.implicit_count,
        input_entities_count: inputs.canonical_entities.length,
        canonical_count: 0,
        hybrid_count: 0,
        aliases_collapsed: 0,
        entity_links_count: 0,
        source_links_count: 0,
        merge_candidates_count: 0,
        auto_merges_count: 0,
        manual_merges_preserved: 0,
        warnings: ['No Stage 2D classified resources available yet.'],
        processing_ms: Date.now() - startedAt,
        resources: [],
        auto_merges: [],
        merge_candidates: [],
      },
    };
  }

  const manualMap = new Map<string, string>();
  for (const mm of inputs.manual_merges) {
    if (mm.source_key && mm.target_key && mm.source_key !== mm.target_key) {
      manualMap.set(mm.source_key, mm.target_key);
    }
  }

  const curationMap = new Map<string, RegistryCurationStatus>();
  for (const pc of inputs.preserved_curations) {
    curationMap.set(pc.registry_key, pc.curation_status);
  }

  const dismissedSet = new Set(inputs.dismissed_candidate_pairs);

  const prepared = inputs.classifications.map((cls) => buildPreparedItem(cls, manualMap));

  // Cluster items using deterministic union-find / group matching
  const groups: {
    members: PreparedItem[];
    mergeReasons: { source_key: string; source_name: string; reason: string; similarity: number }[];
  }[] = [];

  for (const item of prepared) {
    let matchedGroup: (typeof groups)[number] | null = null;
    let bestReason = 'distinct';
    let bestSim = 0;

    for (const grp of groups) {
      for (const existing of grp.members) {
        const res = shouldAutoMerge(existing, item);
        if (res.merge && res.similarity > bestSim) {
          matchedGroup = grp;
          bestReason = res.reason;
          bestSim = res.similarity;
        }
      }
      if (matchedGroup) break;
    }

    if (matchedGroup) {
      matchedGroup.members.push(item);
      matchedGroup.mergeReasons.push({
        source_key: item.cls.canonical_key,
        source_name: item.cls.display_name,
        reason: bestReason,
        similarity: bestSim,
      });
    } else {
      groups.push({ members: [item], mergeReasons: [] });
    }
  }

  // Track used registry keys & unique aliases (normalized alias_kind + normalized_value)
  const usedRegistryKeys = new Set<string>();
  const globalAliasSeen = new Set<string>();
  const autoMerges: RegistryMergeLogDraft[] = [];
  const drafts: CentralResourceDraft[] = [];
  const activeEntities = inputs.canonical_entities.filter((e) => !e.merged_into_id);

  let hybridCount = 0;
  let aliasesCollapsed = 0;
  let totalSourceLinks = 0;
  let totalEntityLinks = 0;
  let manualMergesPreserved = 0;

  for (const grp of groups) {
    const primary = chooseBestClassificationItem(grp.members);
    const canonicalName = chooseBestCanonicalName(grp.members);

    let regKey = deriveRegistryKey(primary, grp.members);
    if (primary.manualTargetKey && primary.manualTargetKey.startsWith('reg:')) {
      regKey = primary.manualTargetKey;
    }
    if (usedRegistryKeys.has(regKey)) {
      let suffix = 2;
      while (usedRegistryKeys.has(`${regKey}_${suffix}`)) suffix += 1;
      regKey = `${regKey}_${suffix}`;
    }
    usedRegistryKeys.add(regKey);

    const bestUrlItem =
      grp.members.find((m) => m.normUrl && !m.isRootUrl) ||
      grp.members.find((m) => m.normUrl && m.isRootUrl && !GENERIC_ROOT_HOSTS.has((m.domain || '').toLowerCase())) ||
      grp.members.find((m) => m.normUrl) ||
      primary;

    const hasExplicit = grp.members.some((m) => m.cls.origin_kind === 'explicit');
    const hasImplicit = grp.members.some((m) => m.cls.origin_kind === 'implicit');
    const originScope: RegistryOriginScope =
      hasExplicit && hasImplicit ? 'hybrid' : hasExplicit ? 'explicit' : 'implicit';
    if (originScope === 'hybrid') hybridCount += 1;

    const explicitCount = grp.members.filter((m) => m.cls.origin_kind === 'explicit').length;
    const implicitCount = grp.members.filter((m) => m.cls.origin_kind === 'implicit').length;

    const baseConf = Math.max(...grp.members.map((m) => m.cls.confidence));
    const multiSignalBoost = grp.members.length > 1 ? Math.min(0.06, (grp.members.length - 1) * 0.03) : 0;
    const confidence = Number(Math.min(0.99, baseConf + multiSignalBoost).toFixed(3));

    const implicitCanonItem = grp.members.find((m) => m.cls.implicit_canonical_id != null);

    // Build deduplicated aliases
    const aliases: RegistryAliasDraft[] = [];
    const addAlias = (
      aliasKind: RegistryAliasDraft['alias_kind'],
      aliasValue: string | null | undefined,
      stageOrigin: RegistryAliasDraft['stage_origin'],
      isPrimary: boolean,
      clsId: number | null
    ) => {
      if (!aliasValue || !aliasValue.trim()) return;
      const trimmed = aliasValue.trim().slice(0, 280);
      const norm =
        aliasKind === 'url'
          ? (safeNormalizeUrl(trimmed).normalized_url || trimmed.toLowerCase())
          : trimmed.toLowerCase();
      const dedupKey = `${aliasKind}::${norm}`;
      if (globalAliasSeen.has(dedupKey)) return;
      globalAliasSeen.add(dedupKey);
      aliases.push({
        alias_kind: aliasKind,
        alias_value: trimmed,
        normalized_value: norm,
        stage_origin: stageOrigin,
        is_primary: isPrimary,
        classification_id: clsId,
      });
    };

    for (const m of grp.members) {
      const stOrigin: RegistryAliasDraft['stage_origin'] =
        m.cls.origin_kind === 'explicit' ? '2d_classification' : '2c_implicit';
      addAlias('canonical_key', m.cls.canonical_key, stOrigin, m === primary, m.cls.id);
      addAlias('name', m.cls.display_name, stOrigin, m.cls.display_name === canonicalName, m.cls.id);
      if (m.cls.canonical_url) {
        addAlias('url', m.cls.canonical_url, stOrigin, m === bestUrlItem, m.cls.id);
      }
      if (m.repoFull) {
        addAlias('repo_slug', m.repoFull, '2a_explicit', m === bestUrlItem, m.cls.id);
      }
    }

    // Record auto-dedup merge logs when multiple items merged
    for (const mr of grp.mergeReasons) {
      if (mr.reason === 'manual_merge_preserved') {
        manualMergesPreserved += 1;
      } else {
        aliasesCollapsed += 1;
        autoMerges.push({
          merge_kind: 'auto_dedup',
          target_key: regKey,
          target_name: canonicalName,
          source_key: mr.source_key,
          source_name: mr.source_name,
          similarity: mr.similarity,
          reason: mr.reason,
        });
      }
    }

    // Aggregate deduplicated source links
    const sourceLinkMap = new Map<string, RegistrySourceLinkDraft>();
    for (const m of grp.members) {
      const stageOrig: RegistrySourceLinkDraft['stage_origin'] =
        m.cls.origin_kind === 'explicit' ? '2a_explicit' : '2c_implicit';
      for (const sl of m.cls.source_links) {
        const key = `${sl.source_id}::${stageOrig}`;
        const prev = sourceLinkMap.get(key);
        if (!prev || m.cls.confidence > prev.confidence) {
          sourceLinkMap.set(key, {
            source_id: sl.source_id,
            capture_id: sl.capture_id,
            stage_origin: stageOrig,
            origin_record_id: sl.origin_record_id,
            confidence: m.cls.confidence,
          });
        }
      }
    }
    const sourceLinks = [...sourceLinkMap.values()];
    totalSourceLinks += sourceLinks.length;

    // Connect Stage 2B canonical entities
    const trigNames = new Set(
      grp.members.flatMap((m) => m.cls.triggering_entities || []).map((t) => compactNameKey(t)).filter(Boolean)
    );
    const memberNames = grp.members.map((m) => m.cls.display_name);
    const memberNormUrls = new Set(
      grp.members.filter((m) => m.normUrl && !m.isRootUrl).map((m) => m.normUrl!)
    );

    const entityLinkMap = new Map<number, RegistryEntityLinkDraft>();
    for (const ent of activeEntities) {
      const entUrl = safeNormalizeUrl(ent.canonical_url);
      let matchReason: RegistryEntityLinkDraft['match_reason'] | null = null;
      let similarity = 0;

      // 1. Exact non-root URL match
      if (entUrl.normalized_url && !entUrl.is_root_url && memberNormUrls.has(entUrl.normalized_url)) {
        matchReason = 'exact_url';
        similarity = 1.0;
      }
      // 2. Direct triggering entity reference from Stage 2C/2D
      else if (trigNames.has(compactNameKey(ent.canonical_name))) {
        matchReason = 'triggering_entity';
        similarity = 0.95;
      } else {
        // 3. Name / alias similarity
        const allEntNames = [ent.canonical_name, ...(ent.aliases || [])].filter(Boolean);
        let maxSim = 0;
        for (const mn of memberNames) {
          for (const en of allEntNames) {
            const s = stringSimilarity(mn, en);
            if (s > maxSim) maxSim = s;
            const strippedS = stringSimilarity(stripDomainExtension(mn), en);
            if (strippedS > maxSim) maxSim = strippedS;
          }
          if (bestUrlItem.repoSlug) {
            const slugSim = stringSimilarity(bestUrlItem.repoSlug, ent.canonical_name);
            if (slugSim > maxSim) maxSim = slugSim;
          }
        }
        if (maxSim >= 0.98) {
          matchReason = 'exact_name';
          similarity = 1.0;
        } else if (
          bestUrlItem.domain &&
          ent.domain &&
          bestUrlItem.domain === ent.domain &&
          maxSim >= 0.78
        ) {
          matchReason = 'domain_and_name';
          similarity = maxSim;
        } else if (maxSim >= 0.88) {
          matchReason = 'fuzzy_name';
          similarity = maxSim;
        }
      }

      if (matchReason) {
        const prev = entityLinkMap.get(ent.id);
        if (!prev || similarity > prev.similarity) {
          entityLinkMap.set(ent.id, {
            canonical_entity_id: ent.id,
            match_reason: matchReason,
            similarity: Number(similarity.toFixed(3)),
          });
        }
        addAlias('name', ent.canonical_name, '2b_entity', false, null);
      }
    }
    const entityLinks = [...entityLinkMap.values()];
    totalEntityLinks += entityLinks.length;

    const allSignals = [...new Set(grp.members.flatMap((m) => m.cls.signals || []))];
    const allTriggers = [...new Set(grp.members.flatMap((m) => m.cls.triggering_entities || []))];
    const allMethods = [...new Set(grp.members.map((m) => m.cls.classification_method))];
    const allRationales = [...new Set(grp.members.map((m) => m.cls.rationale).filter((r): r is string => Boolean(r)))];
    const priorKeys = grp.members.map((m) => `${m.cls.origin_kind}:${m.cls.canonical_key}`);

    const preservedStatus = curationMap.get(regKey);
    const defaultStatus: RegistryCurationStatus =
      preservedStatus || (primary.cls.review_status === 'verified' ? 'verified' : 'active');

    drafts.push({
      registry_key: regKey,
      canonical_name: canonicalName,
      canonical_url: bestUrlItem.cls.canonical_url || bestUrlItem.normUrl,
      normalized_url: bestUrlItem.normUrl,
      domain: bestUrlItem.domain,
      resource_type: primary.cls.resource_type,
      category: primary.cls.category,
      subcategory: primary.cls.subcategory,
      origin_scope: originScope,
      confidence,
      explicit_count: explicitCount,
      implicit_count: implicitCount,
      classification_count: grp.members.length,
      curation_status: defaultStatus,
      primary_classification_id: primary.cls.id,
      implicit_canonical_id: implicitCanonItem?.cls.implicit_canonical_id ?? null,
      signals: allSignals,
      evidence_summary: {
        triggering_entities: allTriggers.slice(0, 20),
        classification_methods: allMethods,
        rationales: allRationales.slice(0, 6),
        prior_keys: priorKeys,
        top_evidence: (primary.cls.evidence || []).slice(0, 6),
        alternatives: (primary.cls.alternatives || []).slice(0, 3),
      },
      aliases,
      source_links: sourceLinks,
      entity_links: entityLinks,
    });
  }

  // Build Fuse index across canonical drafts to discover Safe Merge Candidates
  const searchable = drafts.map((d, idx) => ({
    idx,
    registry_key: d.registry_key,
    canonical_name: d.canonical_name,
    domain: d.domain || '',
    category: d.category,
    aliases_text: d.aliases.map((a) => a.alias_value).join(' '),
  }));

  const fuse = new Fuse(searchable, {
    keys: [
      { name: 'canonical_name', weight: 0.55 },
      { name: 'domain', weight: 0.25 },
      { name: 'aliases_text', weight: 0.2 },
    ],
    threshold: 0.52,
    includeScore: true,
    ignoreLocation: true,
  });

  const candidateMap = new Map<string, RegistryMergeCandidateDraft>();
  const addCandidate = (
    dA: CentralResourceDraft,
    dB: CentralResourceDraft,
    sim: number,
    reason: string,
    sharedSignals: string[]
  ) => {
    const [left, right] = dA.registry_key < dB.registry_key ? [dA, dB] : [dB, dA];
    const pairKey = `${left.registry_key}::${right.registry_key}`;
    if (dismissedSet.has(pairKey)) return;
    const prev = candidateMap.get(pairKey);
    if (!prev || sim > prev.similarity) {
      candidateMap.set(pairKey, {
        left_key: left.registry_key,
        right_key: right.registry_key,
        similarity: Number(sim.toFixed(3)),
        reason,
        shared_signals: sharedSignals,
      });
    }
  };

  for (let i = 0; i < drafts.length; i += 1) {
    const dA = drafts[i];
    const normA = normalizeNameToken(dA.canonical_name);

    // Query Fuse by name + domain
    const hits = fuse.search(dA.canonical_name, { limit: 8 });
    for (const hit of hits) {
      const j = hit.item.idx;
      if (j <= i) continue;
      const dB = drafts[j];
      const normB = normalizeNameToken(dB.canonical_name);

      const levSim = stringSimilarity(dA.canonical_name, dB.canonical_name);
      const jacSim = tokenJaccard(dA.canonical_name, dB.canonical_name);
      const sameNonGenericDomain =
        Boolean(dA.domain && dB.domain && dA.domain === dB.domain) &&
        !GENERIC_ROOT_HOSTS.has((dA.domain || '').toLowerCase());
      const sameDomainAny = Boolean(dA.domain && dB.domain && dA.domain === dB.domain);

      const tokenContains =
        (normA.length >= 4 && normB.includes(normA)) || (normB.length >= 4 && normA.includes(normB));

      const sharedEntities = dA.entity_links
        .map((e) => e.canonical_entity_id)
        .filter((eid) => dB.entity_links.some((eb) => eb.canonical_entity_id === eid));

      if (sameNonGenericDomain && (tokenContains || jacSim >= 0.35 || levSim >= 0.55)) {
        const sim = Math.max(levSim, jacSim, 0.72);
        addCandidate(dA, dB, sim, 'same_domain_companion_match', [
          `domain:${dA.domain}`,
          ...(tokenContains ? ['name_containment'] : []),
        ]);
      } else if (sameDomainAny && tokenContains && normA.length >= 4 && normB.length >= 4) {
        addCandidate(dA, dB, Math.max(levSim, 0.7), 'shared_domain_token_overlap', [
          `domain:${dA.domain}`,
          'name_containment',
        ]);
      } else if (levSim >= 0.72 && dA.category === dB.category) {
        addCandidate(dA, dB, levSim, 'fuzzy_name_and_category', [
          `category:${dA.category}`,
          `levenshtein:${levSim.toFixed(2)}`,
        ]);
      } else if (sharedEntities.length > 0 && (tokenContains || levSim >= 0.6)) {
        addCandidate(dA, dB, Math.max(levSim, 0.68), 'shared_canonical_entity', [
          `entities:${sharedEntities.length}`,
        ]);
      }
    }

    // Direct non-generic domain sweep in case Fuse missed differently phrased official docs
    if (dA.domain && !GENERIC_ROOT_HOSTS.has(dA.domain.toLowerCase())) {
      for (let j = i + 1; j < drafts.length; j += 1) {
        const dB = drafts[j];
        if (dB.domain === dA.domain) {
          const normB = normalizeNameToken(dB.canonical_name);
          const tokenContains =
            (normA.length >= 4 && normB.includes(normA)) || (normB.length >= 4 && normA.includes(normB));
          if (tokenContains || tokenJaccard(dA.canonical_name, dB.canonical_name) >= 0.3) {
            const sim = Math.max(stringSimilarity(dA.canonical_name, dB.canonical_name), 0.74);
            addCandidate(dA, dB, sim, 'same_domain_companion_match', [
              `domain:${dA.domain}`,
              'name_containment',
            ]);
          }
        }
      }
    }
  }

  const mergeCandidates = [...candidateMap.values()]
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 30);

  return {
    cached: false,
    input_hash: inputHash,
    payload: {
      status: drafts.length > 0 ? 'completed' : 'empty',
      input_hash: inputHash,
      input_classifications_count: inputs.classifications.length,
      input_explicit_count: inputs.explicit_count,
      input_implicit_count: inputs.implicit_count,
      input_entities_count: inputs.canonical_entities.length,
      canonical_count: drafts.length,
      hybrid_count: hybridCount,
      aliases_collapsed: aliasesCollapsed,
      entity_links_count: totalEntityLinks,
      source_links_count: totalSourceLinks,
      merge_candidates_count: mergeCandidates.length,
      auto_merges_count: autoMerges.length,
      manual_merges_preserved: manualMergesPreserved,
      warnings,
      processing_ms: Date.now() - startedAt,
      resources: drafts,
      auto_merges: autoMerges,
      merge_candidates: mergeCandidates,
    },
  };
}

export function getRegistryDiagnostics(): RegistryDiagnostics {
  return {
    engine: 'Central Resource Registry & Deduplication Engine v1.0 (Local Offline)',
    dedup_strategies: [
      'normalize-url canonicalization + tracking parameter removal',
      'exact non-root URL deduplication (github.com/user, x.com/user, youtube.com/@user)',
      'root-domain + Levenshtein name guard (prevents blind generic-domain collapses)',
      'repository slug <-> entity alignment (owner/repo leaf match)',
      'Fuse.js + fastest-levenshtein + tldts safe merge candidate detection',
      'Stage 2B canonical entity graph alignment (URL, domain, triggering entity, fuzzy)',
    ],
    offline_only: true,
    external_apis_used: false,
    adopted_dependencies: [
      {
        name: 'normalize-url',
        version: '10.0.0',
        license: 'MIT',
        repository: 'https://github.com/sindresorhus/normalize-url',
        offline_capable: true,
        cached_locally: true,
        purpose: 'Canonicalizes HTTP/HTTPS URLs, strips tracking params, normalizes trailing slashes and query ordering.',
      },
      {
        name: 'fastest-levenshtein',
        version: '1.0.16',
        license: 'MIT',
        repository: 'https://github.com/ka-weihe/fastest-levenshtein',
        offline_capable: true,
        cached_locally: true,
        purpose: 'High-speed local edit-distance scoring for alias deduplication and entity alignment.',
      },
      {
        name: 'fuse.js',
        version: '7.5.0',
        license: 'Apache-2.0',
        repository: 'https://github.com/krisk/Fuse',
        offline_capable: true,
        cached_locally: true,
        purpose: 'Zero-dependency offline fuzzy search for merge candidate detection and catalog lookup.',
      },
      {
        name: 'tldts',
        version: '7.6.10',
        license: 'MIT',
        repository: 'https://github.com/remusao/tldts',
        offline_capable: true,
        cached_locally: true,
        purpose: 'Public Suffix List domain extraction and generic-root domain safety guards.',
      },
      {
        name: 'compromise',
        version: '14.22.0',
        license: 'MIT',
        repository: 'https://github.com/spencermountain/compromise',
        offline_capable: true,
        cached_locally: true,
        purpose: 'Upstream local NLP cue classification inherited into Stage 2D/2E evidence.',
      },
      {
        name: '@huggingface/transformers + Xenova/bge-small-en-v1.5',
        version: '4.3.2',
        license: 'Apache-2.0 / MIT',
        repository: 'https://github.com/huggingface/transformers.js',
        offline_capable: true,
        cached_locally: true,
        purpose: 'Local ONNX semantic classification scores feeding canonical registry provenance.',
      },
    ],
    checked_at: Math.floor(Date.now() / 1000),
  };
}
