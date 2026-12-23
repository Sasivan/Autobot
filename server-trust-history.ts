import crypto from 'node:crypto';
import { Cron } from 'croner';
import * as jsonpatch from 'fast-json-patch';
import { z } from 'zod';
import {
  ADOPTED_BATCH_3C_DEPENDENCIES,
  deriveIndependenceGroup,
  normalizeLicense,
  normalizeSafeUrl,
  type ClaimRecord,
  type Stage3EDependencyInfo,
} from './server-claim-verification.ts';

// ── Adopted Dependencies Metadata (Stages 3A–3G) ──────────────────────────

export const ADOPTED_BATCH_3D_DEPENDENCIES: Stage3EDependencyInfo[] = [
  ...ADOPTED_BATCH_3C_DEPENDENCIES,
  {
    name: 'croner',
    version: '10.0+',
    license: 'MIT',
    repository: 'https://github.com/hexagon/croner',
    offline_capable: true,
    stage: '3G',
    purpose: 'Zero-dependency TypeScript cron parser and scheduler for computing next-run refresh schedules completely offline.',
  },
  {
    name: 'fast-json-patch',
    version: '3.2+',
    license: 'MIT',
    repository: 'https://github.com/Starcounter-Jack/JSON-Patch',
    offline_capable: true,
    stage: '3G',
    purpose: 'RFC 6902 structural JSON diff engine for tracking field-level changes across versioned research history snapshots.',
  },
];

// ── Zod Input Validation Schemas ──────────────────────────────────────────

export const ResolveConflictSchema = z.object({
  id: z.number().int().positive(),
  resolution_status: z.enum(['unresolved', 'keep_left', 'keep_right', 'mark_disputed', 'dismissed']),
  preferred_source: z.string().trim().max(240).optional().nullable(),
  rationale: z.string().trim().max(800).optional().nullable(),
});

export const UpsertScheduleSchema = z.object({
  target_type: z.enum(['enrichment', 'inspection', 'repository', 'resource_research', 'trust_reassess']),
  target_key: z.string().trim().min(2).max(200),
  target_label: z.string().trim().min(2).max(200),
  target_url: z.string().trim().max(2048).optional().nullable(),
  registry_id: z.number().int().positive().optional().nullable(),
  cadence_label: z.enum(['hourly', 'daily', 'weekly', 'monthly', 'custom']).default('weekly'),
  cron_expr: z.string().trim().min(5).max(80).optional(),
  enabled: z.boolean().optional().default(true),
  offline_policy: z.enum(['preserve_cached_offline', 'live_when_online_else_preserve']).optional().default('preserve_cached_offline'),
});

export const PatchScheduleSchema = z.object({
  enabled: z.boolean().optional(),
  cadence_label: z.enum(['hourly', 'daily', 'weekly', 'monthly', 'custom']).optional(),
  cron_expr: z.string().trim().min(5).max(80).optional(),
  offline_policy: z.enum(['preserve_cached_offline', 'live_when_online_else_preserve']).optional(),
});

// ── Stage 3F Types ────────────────────────────────────────────────────────

export interface TrustFactorItem {
  factor: string;
  points: number;
  max_points: number;
  detail: string;
}

export interface TrustAssessmentDraft {
  source_key: string;
  registry_id: number | null;
  canonical_name: string;
  source_kind: string;
  domain: string | null;
  source_url: string | null;
  trust_score: number;
  trust_tier: 'high_authority' | 'corroborated' | 'moderate' | 'low_confidence' | 'disputed_or_stale';
  factors: TrustFactorItem[];
  corroboration_stats: {
    supported_claims: number;
    contradicted_claims: number;
    mixed_claims: number;
    insufficient_claims: number;
    unresolved_conflicts: number;
    resolved_conflicts: number;
  };
  citation_count: number;
  last_verified_at: number | null;
  uncertainty_notes: string[];
  assessed_at: number;
}

export interface CitationDraft {
  citation_key: string;
  registry_id: number | null;
  source_key: string;
  claim_id: number | null;
  evidence_table: string;
  evidence_record_id: string;
  title: string;
  authors: string[];
  publisher: string | null;
  source_type: string;
  published_date: string | null;
  accessed_at: number;
  source_url: string | null;
  doi: string | null;
  license: string | null;
  version_tag: string | null;
  verbatim_excerpt: string;
  location_context: string | null;
  csl: Record<string, unknown>;
  bibtex: string;
  ris: string;
  apa_formatted: string;
}

export interface ConflictItemDraft {
  conflict_key: string;
  target_type: 'claim' | 'evidence_conflict' | 'enrichment_conflict';
  target_id: number;
  subject_name: string;
  summary: string;
  left_position: string;
  right_position: string;
}

export interface TrustCorpusRaw {
  claims: ClaimRecord[];
  evidence_conflicts: Array<Record<string, unknown>>;
  resources: Array<Record<string, unknown>>;
  enrichments: Array<Record<string, unknown>>;
  inspections: Array<Record<string, unknown>>;
  repos: Array<Record<string, unknown>>;
  researches: Array<Record<string, unknown>>;
  captures: Array<Record<string, unknown>>;
  existing_resolutions: Record<string, { resolution_status?: string }>;
}

// ── Citation Formatters (BibTeX / CSL-JSON 1.0 / RIS / APA-7) ─────────────

function sanitizeCiteKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'vault_source';
}

function escapeBibtex(value: string): string {
  return value.replace(/[{}]/g, (m) => (m === '{' ? '\\{' : '\\}')).replace(/[\r\n]+/g, ' ').trim();
}

function fmtIsoDate(secOrStr: unknown): string {
  if (typeof secOrStr === 'string' && secOrStr.trim()) {
    return secOrStr.trim().slice(0, 10);
  }
  if (typeof secOrStr === 'number' && Number.isFinite(secOrStr) && secOrStr > 0) {
    return new Date(secOrStr * 1000).toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

export function buildFormattedCitation(input: {
  citationKey: string;
  registryId: number | null;
  sourceKey: string;
  claimId: number | null;
  evidenceTable: string;
  evidenceRecordId: string;
  title: string;
  authors: string[];
  publisher: string | null;
  sourceType: 'software' | 'article-journal' | 'webpage' | 'dataset' | 'misc';
  publishedDate: string | null;
  accessedAt: number;
  sourceUrl: string | null;
  doi: string | null;
  license: string | null;
  versionTag: string | null;
  verbatimExcerpt: string;
  locationContext: string | null;
}): CitationDraft {
  const safeUrl = normalizeSafeUrl(input.sourceUrl);
  const yearMatch = (input.publishedDate || '').match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : String(new Date(input.accessedAt * 1000).getUTCFullYear());
  const accessIso = new Date(input.accessedAt * 1000).toISOString().slice(0, 10);

  const csl: Record<string, unknown> = {
    id: input.citationKey,
    type: input.sourceType,
    title: input.title,
    author: input.authors.map((a) => ({ literal: a })),
    ...(input.publisher ? { publisher: input.publisher } : {}),
    ...(input.versionTag ? { version: input.versionTag } : {}),
    ...(input.doi ? { DOI: input.doi } : {}),
    ...(safeUrl ? { URL: safeUrl } : {}),
    issued: { 'date-parts': [[Number(year)]] },
    accessed: { 'date-parts': accessIso.split('-').map(Number) },
    note: [
      input.locationContext ? `Location: ${input.locationContext}` : null,
      input.license ? `License: ${input.license}` : null,
      `Vault ref: ${input.evidenceTable}#${input.evidenceRecordId}`,
    ]
      .filter(Boolean)
      .join(' | '),
  };

  const bibType = input.sourceType === 'article-journal' ? 'article' : input.sourceType === 'software' ? 'software' : 'misc';
  const bibLines = [
    `@${bibType}{${input.citationKey},`,
    `  title = {${escapeBibtex(input.title)}},`,
    input.authors.length > 0 ? `  author = {${escapeBibtex(input.authors.join(' and '))}},` : null,
    input.publisher ? `  publisher = {${escapeBibtex(input.publisher)}},` : null,
    `  year = {${year}},`,
    input.versionTag ? `  version = {${escapeBibtex(input.versionTag)}},` : null,
    input.doi ? `  doi = {${escapeBibtex(input.doi)}},` : null,
    safeUrl ? `  url = {${safeUrl}},` : null,
    `  urldate = {${accessIso}},`,
    input.license ? `  note = {License: ${escapeBibtex(input.license)}; Source: ${input.evidenceTable}#${input.evidenceRecordId}}` : `  note = {Source: ${input.evidenceTable}#${input.evidenceRecordId}}`,
    `}`,
  ].filter(Boolean);

  const risType = input.sourceType === 'article-journal' ? 'JOUR' : input.sourceType === 'software' ? 'COMP' : 'ELEC';
  const risLines = [
    `TY  - ${risType}`,
    `ID  - ${input.citationKey}`,
    `TI  - ${input.title.replace(/[\r\n]+/g, ' ')}`,
    ...input.authors.map((a) => `AU  - ${a}`),
    input.publisher ? `PB  - ${input.publisher}` : null,
    `PY  - ${year}`,
    input.versionTag ? `ET  - ${input.versionTag}` : null,
    input.doi ? `DO  - ${input.doi}` : null,
    safeUrl ? `UR  - ${safeUrl}` : null,
    `Y2  - ${accessIso}`,
    `N1  - ${input.verbatimExcerpt.slice(0, 180).replace(/[\r\n]+/g, ' ')}`,
    `ER  - `,
  ].filter(Boolean);

  const authorText = input.authors.length > 0 ? input.authors.join(', ') : (input.publisher || 'Unknown Author');
  const apaParts = [
    `${authorText}.`,
    `(${year}).`,
    `${input.title}${input.versionTag ? ` (Version ${input.versionTag})` : ''}${input.sourceType === 'software' ? ' [Computer software]' : ''}.`,
    input.publisher ? `${input.publisher}.` : null,
    input.doi ? `https://doi.org/${input.doi}` : safeUrl,
  ].filter(Boolean);

  return {
    citation_key: input.citationKey,
    registry_id: input.registryId,
    source_key: input.sourceKey,
    claim_id: input.claimId,
    evidence_table: input.evidenceTable,
    evidence_record_id: input.evidenceRecordId,
    title: input.title,
    authors: input.authors,
    publisher: input.publisher,
    source_type: input.sourceType,
    published_date: input.publishedDate,
    accessed_at: input.accessedAt,
    source_url: safeUrl,
    doi: input.doi,
    license: input.license,
    version_tag: input.versionTag,
    verbatim_excerpt: input.verbatimExcerpt,
    location_context: input.locationContext,
    csl,
    bibtex: bibLines.join('\n'),
    ris: risLines.join('\n'),
    apa_formatted: apaParts.join(' '),
  };
}

// ── Stage 3F: Conflicts, Citations & Explainable Trust Assessment Engine ──

export function buildCitationsFromVault(raw: TrustCorpusRaw): CitationDraft[] {
  const now = Math.floor(Date.now() / 1000);
  const out: CitationDraft[] = [];
  const usedKeys = new Set<string>();

  const claimBySource = new Map<string, number>();
  for (const c of raw.claims) {
    if (!c.is_synthetic && c.source_table && c.source_record_id) {
      const k = `${c.source_table}:${c.source_record_id}`;
      if (!claimBySource.has(k)) claimBySource.set(k, c.id);
    }
  }

  const nextUniqueKey = (base: string): string => {
    const clean = sanitizeCiteKey(base);
    if (!usedKeys.has(clean)) {
      usedKeys.add(clean);
      return clean;
    }
    let idx = 2;
    while (usedKeys.has(`${clean}_${idx}`)) idx++;
    const k = `${clean}_${idx}`;
    usedKeys.add(k);
    return k;
  };

  for (const r of raw.repos) {
    const slug = `${r.owner}/${r.repo}`;
    const srcUrl = normalizeSafeUrl(typeof r.final_url === 'string' ? r.final_url : String(r.input_url || ''));
    const activity = (r.activity || {}) as Record<string, unknown>;
    const ver = typeof activity.latest_release_tag === 'string' ? activity.latest_release_tag : null;
    const pubDate = fmtIsoDate(activity.latest_release_at || r.last_pushed_at || r.fetched_at || now);
    const key = nextUniqueKey(`${r.owner}_${r.repo}_${ver || pubDate.slice(0, 4)}`);
    out.push(
      buildFormattedCitation({
        citationKey: key,
        registryId: r.registry_id != null ? Number(r.registry_id) : null,
        sourceKey: deriveIndependenceGroup({ sourceUrl: srcUrl, repoSlug: slug }),
        claimId: claimBySource.get(`repo_intelligence:${r.id}`) ?? null,
        evidenceTable: 'repo_intelligence',
        evidenceRecordId: String(r.id),
        title: typeof r.description === 'string' && r.description.trim() ? `${slug}: ${r.description.trim().slice(0, 120)}` : slug,
        authors: [String(r.owner || 'Maintainer')],
        publisher: r.repo_host === 'gitlab' ? 'GitLab' : 'GitHub',
        sourceType: 'software',
        publishedDate: pubDate,
        accessedAt: Number(r.last_checked_at || now),
        sourceUrl: srcUrl,
        doi: null,
        license: typeof r.license_spdx === 'string' ? r.license_spdx : null,
        versionTag: ver,
        verbatimExcerpt: typeof r.description === 'string' && r.description.trim() ? r.description.trim() : `Repository ${slug} (${r.stars ?? 0} stars)`,
        locationContext: 'github_api + readme + manifests',
      }),
    );
  }

  for (const rr of raw.researches) {
    const summary = (rr.summary || {}) as Record<string, unknown>;
    const title = String(summary.title || rr.canonical_name || `Research #${rr.id}`);
    const kind = String(rr.resource_kind || 'website');
    const url = normalizeSafeUrl(typeof rr.final_url === 'string' ? rr.final_url : (typeof rr.input_url === 'string' ? rr.input_url : null));
    const facts = Array.isArray(rr.key_facts) ? (rr.key_facts as Array<Record<string, unknown>>) : [];
    const verFact = facts.find((f) => /version/i.test(String(f.label || '')));
    const licFact = facts.find((f) => /license/i.test(String(f.label || '')));
    const doiFact = facts.find((f) => /^doi$/i.test(String(f.label || '')));
    const srcKey = deriveIndependenceGroup({ sourceUrl: url, sourceKind: `resource_research:${kind}`, subjectName: title });
    const key = nextUniqueKey(`${rr.canonical_name || kind}_${rr.id}`);

    out.push(
      buildFormattedCitation({
        citationKey: key,
        registryId: rr.registry_id != null ? Number(rr.registry_id) : null,
        sourceKey: srcKey,
        claimId: claimBySource.get(`resource_research:${rr.id}`) ?? null,
        evidenceTable: 'resource_research',
        evidenceRecordId: String(rr.id),
        title,
        authors: [String(rr.domain || 'Web Publisher')],
        publisher: typeof rr.domain === 'string' ? rr.domain : 'Local Vault',
        sourceType: kind === 'paper' ? 'article-journal' : kind === 'package' || kind === 'repository' ? 'software' : 'webpage',
        publishedDate: fmtIsoDate(rr.researched_at || rr.last_checked_at || now),
        accessedAt: Number(rr.last_checked_at || now),
        sourceUrl: url,
        doi: doiFact ? String(doiFact.value || '') : null,
        license: licFact ? String(licFact.value || '') : null,
        versionTag: verFact ? String(verFact.value || '') : null,
        verbatimExcerpt: typeof summary.description === 'string' && summary.description.trim() ? summary.description.trim() : `${kind} research dossier for ${title}`,
        locationContext: 'summary + key_facts',
      }),
    );
  }

  for (const insp of raw.inspections) {
    if (insp.status !== 'inspected' && insp.status !== 'partial') continue;
    const meta = (insp.metadata || {}) as Record<string, unknown>;
    const url = normalizeSafeUrl(typeof insp.final_url === 'string' ? insp.final_url : String(insp.input_url || ''));
    const title = String(meta.title || insp.domain || `Website #${insp.id}`);
    const key = nextUniqueKey(`web_${insp.domain || insp.id}_${insp.id}`);
    out.push(
      buildFormattedCitation({
        citationKey: key,
        registryId: insp.registry_id != null ? Number(insp.registry_id) : null,
        sourceKey: deriveIndependenceGroup({ sourceUrl: url, sourceKind: 'website_inspection' }),
        claimId: claimBySource.get(`website_inspections:${insp.id}`) ?? null,
        evidenceTable: 'website_inspections',
        evidenceRecordId: String(insp.id),
        title,
        authors: [String(meta.author || insp.domain || 'Website Maintainer')],
        publisher: typeof insp.domain === 'string' ? insp.domain : null,
        sourceType: 'webpage',
        publishedDate: fmtIsoDate(insp.inspected_at || now),
        accessedAt: Number(insp.inspected_at || now),
        sourceUrl: url,
        doi: null,
        license: null,
        versionTag: null,
        verbatimExcerpt: typeof meta.description === 'string' && meta.description.trim() ? meta.description.trim() : `HTTP ${insp.http_status} snapshot for ${url || insp.domain}`,
        locationContext: 'html.meta + readability',
      }),
    );
  }

  for (const cap of raw.captures) {
    const cid = Number(cap.id);
    const url = normalizeSafeUrl(typeof cap.original_url === 'string' ? cap.original_url : null);
    const title = String(cap.title || `Capture #${cid}`);
    const key = nextUniqueKey(`capture_${cid}_${title.slice(0, 18)}`);
    out.push(
      buildFormattedCitation({
        citationKey: key,
        registryId: null,
        sourceKey: deriveIndependenceGroup({ sourceUrl: url, captureId: cid, sourceKind: 'capture' }),
        claimId: claimBySource.get(`captures:${cid}`) ?? null,
        evidenceTable: 'captures',
        evidenceRecordId: String(cid),
        title,
        authors: ['Vault User Capture'],
        publisher: url ? new URL(url).hostname : 'Local Archive',
        sourceType: 'misc',
        publishedDate: fmtIsoDate(cap.created_at || now),
        accessedAt: Number(cap.created_at || now),
        sourceUrl: url,
        doi: null,
        license: null,
        versionTag: null,
        verbatimExcerpt: typeof cap.notes === 'string' && cap.notes.trim() ? cap.notes.trim() : title,
        locationContext: 'capture.title+notes',
      }),
    );
  }

  return out;
}

export function buildConflictItems(raw: TrustCorpusRaw): ConflictItemDraft[] {
  const conflicts: ConflictItemDraft[] = [];

  for (const c of raw.claims) {
    if (c.verification_status === 'contradicted' || c.verification_status === 'mixed') {
      const lv = c.latest_verification as { evidence_matches?: Array<Record<string, unknown>> } | null | undefined;
      const matches = Array.isArray(lv?.evidence_matches) ? lv.evidence_matches : [];
      const contra = matches.filter((m) => m.stance === 'contradicting');
      const sup = matches.filter((m) => m.stance === 'supporting');
      conflicts.push({
        conflict_key: `claim:${c.id}`,
        target_type: 'claim',
        target_id: c.id,
        subject_name: c.subject_name,
        summary: `[3E ${c.verification_status}] ${c.claim_text.slice(0, 180)}`,
        left_position: `Claim (${c.source_table}#${c.source_record_id ?? c.id}): "${c.exact_source_text.slice(0, 200)}"${sup.length > 0 ? ` (+${sup.length} supporting match)` : ''}`,
        right_position: contra.length > 0
          ? contra.map((m) => `${m.source_table}#${m.source_record_id}: ${String(m.reason || m.excerpt || '')}`).join(' | ').slice(0, 460)
          : String(c.verification_explanation || 'Conflicting evidence recorded.'),
      });
    }
  }

  for (const enr of raw.enrichments) {
    const cList = Array.isArray(enr.conflicts) ? (enr.conflicts as Array<Record<string, unknown>>) : [];
    for (let i = 0; i < cList.length; i++) {
      const cf = cList[i];
      conflicts.push({
        conflict_key: `enrichment:${enr.id}:${String(cf.field || i)}`,
        target_type: 'enrichment_conflict',
        target_id: Number(enr.id),
        subject_name: String(enr.official_title || enr.domain || `Resource #${enr.registry_id}`),
        summary: `[3A enrichment diff] Field "${String(cf.field || 'value')}" differs from canonical vault value`,
        left_position: `Vault canonical: ${String(cf.current ?? 'empty')}`,
        right_position: `Enriched (${String(cf.source || enr.enrichment_source)}): ${String(cf.enriched ?? '')}`,
      });
    }
  }

  for (const ec of raw.evidence_conflicts.slice(0, 20)) {
    conflicts.push({
      conflict_key: `ev_conflict:${ec.id}`,
      target_type: 'evidence_conflict',
      target_id: Number(ec.id),
      subject_name: String(ec.canonical_name || `Registry #${ec.registry_id ?? ec.id}`),
      summary: `[2F ${String(ec.severity || 'warning')}] ${String(ec.conflict_type || 'metadata conflict')}: ${String(ec.explanation || '').slice(0, 140)}`,
      left_position: String(ec.left_value || 'Source A'),
      right_position: String(ec.right_value || 'Source B'),
    });
  }

  return conflicts;
}

export function computeTrustAssessments(
  raw: TrustCorpusRaw,
  citations: CitationDraft[],
  conflicts: ConflictItemDraft[],
): TrustAssessmentDraft[] {
  const now = Math.floor(Date.now() / 1000);
  const resMap = raw.existing_resolutions || {};

  // Group citations by source_key & registry_id
  const citeCountBySource = new Map<string, number>();
  for (const ct of citations) {
    citeCountBySource.set(ct.source_key, (citeCountBySource.get(ct.source_key) ?? 0) + 1);
  }

  // Group claims by subject / independence_group
  const claimsForSubject = (name: string, sourceKey: string): ClaimRecord[] => {
    const low = name.toLowerCase();
    return raw.claims.filter((c) => {
      if (c.is_synthetic) return false;
      if (c.independence_group === sourceKey) return true;
      const cLow = c.subject_name.toLowerCase();
      return cLow === low || (low.length >= 5 && cLow.includes(low)) || (cLow.length >= 5 && low.includes(cLow));
    });
  };

  const countConflictsFor = (name: string) => {
    const low = name.toLowerCase();
    let unresolved = 0;
    let resolved = 0;
    for (const cf of conflicts) {
      const cfLow = cf.subject_name.toLowerCase();
      if (cfLow === low || (low.length >= 5 && cfLow.includes(low))) {
        const saved = resMap[cf.conflict_key];
        if (saved && saved.resolution_status && saved.resolution_status !== 'unresolved') resolved++;
        else unresolved++;
      }
    }
    return { unresolved, resolved };
  };

  const mapByKey = new Map<string, {
    source_key: string;
    registry_id: number | null;
    canonical_name: string;
    source_kind: string;
    domain: string | null;
    source_url: string | null;
    authorityScore: number;
    authorityDetail: string;
    httpsOk: boolean;
    secHeadersCount: number;
    httpStatus: number | null;
    licenseClear: boolean;
    licenseLabel: string | null;
    hasVersionOrManifest: boolean;
    isActive: boolean;
    lastChecked: number | null;
    notes: string[];
  }>();

  for (const repo of raw.repos) {
    const slug = `${repo.owner}/${repo.repo}`;
    const url = normalizeSafeUrl(typeof repo.final_url === 'string' ? repo.final_url : String(repo.input_url || ''));
    const sk = deriveIndependenceGroup({ sourceUrl: url, repoSlug: slug });
    const lic = typeof repo.license_spdx === 'string' ? normalizeLicense(repo.license_spdx) : 'unknown';
    const act = (repo.activity || {}) as Record<string, unknown>;
    const manifests = Array.isArray(repo.manifests) ? repo.manifests : [];
    const manifestHasLic = manifests.some((m) => typeof (m as Record<string, unknown>).license === 'string');
    const licClear = (lic !== 'unknown' && lic !== 'noassertion') || manifestHasLic;
    const isActive = !repo.archived && act.activity_tier === 'active';
    const notes: string[] = [];
    if (lic === 'noassertion') notes.push('GitHub SPDX returned NOASSERTION; manifest license checked as secondary signal.');
    if (repo.archived) notes.push('Repository is archived (read-only).');

    mapByKey.set(sk, {
      source_key: sk,
      registry_id: repo.registry_id != null ? Number(repo.registry_id) : null,
      canonical_name: slug,
      source_kind: 'repository',
      domain: repo.repo_host === 'gitlab' ? 'gitlab.com' : 'github.com',
      source_url: url,
      authorityScore: 22,
      authorityDetail: `Public ${repo.repo_host || 'git'} repository with primary manifest & release provenance`,
      httpsOk: Boolean(url?.startsWith('https://')),
      secHeadersCount: url?.startsWith('https://') ? 2 : 0,
      httpStatus: repo.status === 'analyzed' ? 200 : null,
      licenseClear: licClear,
      licenseLabel: String(repo.license_spdx || (manifestHasLic ? 'manifest' : '')),
      hasVersionOrManifest: manifests.length > 0 || Boolean(act.latest_release_tag),
      isActive,
      lastChecked: typeof repo.last_checked_at === 'number' ? repo.last_checked_at : null,
      notes,
    });
  }

  for (const rr of raw.researches) {
    const url = normalizeSafeUrl(typeof rr.final_url === 'string' ? rr.final_url : (typeof rr.input_url === 'string' ? rr.input_url : null));
    const summary = (rr.summary || {}) as Record<string, unknown>;
    const name = String(summary.title || rr.canonical_name || `Research #${rr.id}`);
    const kind = String(rr.resource_kind || 'website');
    const sk = deriveIndependenceGroup({ sourceUrl: url, sourceKind: `resource_research:${kind}`, subjectName: name });
    const facts = Array.isArray(rr.key_facts) ? (rr.key_facts as Array<Record<string, unknown>>) : [];
    const hasRegistry = facts.some((f) => ['npm_registry', 'pypi_registry', 'crossref_api'].includes(String(f.source || '')));
    const licFact = facts.find((f) => /license/i.test(String(f.label || '')));
    const verFact = facts.find((f) => /version/i.test(String(f.label || '')));
    const existing = mapByKey.get(sk);
    if (!existing) {
      mapByKey.set(sk, {
        source_key: sk,
        registry_id: rr.registry_id != null ? Number(rr.registry_id) : null,
        canonical_name: name,
        source_kind: hasRegistry ? 'package_registry' : kind,
        domain: typeof rr.domain === 'string' ? rr.domain : null,
        source_url: url,
        authorityScore: hasRegistry ? 24 : kind === 'paper' ? 23 : kind === 'profile' ? 12 : 16,
        authorityDetail: hasRegistry
          ? 'Backed by official public registry API (PyPI / npm / Crossref)'
          : kind === 'profile'
            ? 'Social/creator profile without structured package or paper registry'
            : `Structured Stage 3D ${kind} dossier`,
        httpsOk: Boolean(url?.startsWith('https://')),
        secHeadersCount: url?.startsWith('https://') ? 2 : 0,
        httpStatus: rr.status === 'researched' ? 200 : null,
        licenseClear: Boolean(licFact && normalizeLicense(String(licFact.value || '')) !== 'noassertion'),
        licenseLabel: licFact ? String(licFact.value) : null,
        hasVersionOrManifest: Boolean(verFact || facts.length >= 2),
        isActive: rr.status === 'researched' || rr.status === 'partial',
        lastChecked: typeof rr.last_checked_at === 'number' ? rr.last_checked_at : null,
        notes: !url ? ['No external URL present; assessed using local vault context only.'] : [],
      });
    }
  }

  for (const insp of raw.inspections) {
    const url = normalizeSafeUrl(typeof insp.final_url === 'string' ? insp.final_url : String(insp.input_url || ''));
    const sk = deriveIndependenceGroup({ sourceUrl: url, sourceKind: 'website_inspection' });
    const sh = (insp.security_headers || {}) as Record<string, unknown>;
    const secCount = [
      sh.strict_transport_security,
      sh.content_security_policy,
      sh.x_content_type_options,
      sh.x_frame_options,
    ].filter(Boolean).length;
    const prev = mapByKey.get(sk);
    if (prev) {
      prev.secHeadersCount = Math.max(prev.secHeadersCount, secCount);
      prev.httpStatus = typeof insp.http_status === 'number' ? insp.http_status : prev.httpStatus;
      if (insp.status === 'blocked') prev.notes.push(`Website blocked static inspection (HTTP ${insp.http_status ?? 'blocked'}).`);
    } else {
      const meta = (insp.metadata || {}) as Record<string, unknown>;
      mapByKey.set(sk, {
        source_key: sk,
        registry_id: insp.registry_id != null ? Number(insp.registry_id) : null,
        canonical_name: String(meta.title || insp.domain || sk),
        source_kind: 'website',
        domain: typeof insp.domain === 'string' ? insp.domain : null,
        source_url: url,
        authorityScore: insp.status === 'blocked' ? 10 : 17,
        authorityDetail: insp.status === 'blocked' ? 'Website blocked automated static inspection (restricted verification)' : 'Direct HTTPS website inspection snapshot',
        httpsOk: Boolean(sh.https ?? url?.startsWith('https://')),
        secHeadersCount: secCount,
        httpStatus: typeof insp.http_status === 'number' ? insp.http_status : null,
        licenseClear: false,
        licenseLabel: null,
        hasVersionOrManifest: Boolean(meta.description),
        isActive: insp.status === 'inspected',
        lastChecked: typeof insp.inspected_at === 'number' ? insp.inspected_at : null,
        notes: insp.status === 'blocked' ? [`Site returned blocked/restricted response (HTTP ${insp.http_status ?? 'n/a'}).`] : [],
      });
    }
  }

  for (const cap of raw.captures) {
    const cid = Number(cap.id);
    const url = normalizeSafeUrl(typeof cap.original_url === 'string' ? cap.original_url : null);
    const sk = deriveIndependenceGroup({ sourceUrl: url, captureId: cid, sourceKind: 'capture' });
    if (!mapByKey.has(sk)) {
      mapByKey.set(sk, {
        source_key: sk,
        registry_id: null,
        canonical_name: String(cap.title || `Capture #${cid}`),
        source_kind: url ? 'social_post' : 'local_capture',
        domain: url ? new URL(url).hostname : null,
        source_url: url,
        authorityScore: url ? 11 : 9,
        authorityDetail: url ? 'User-captured social/web bookmark (uncorroborated single mention until cross-checked)' : 'Local capture note without external URL',
        httpsOk: Boolean(url?.startsWith('https://')),
        secHeadersCount: url?.startsWith('https://') ? 1 : 0,
        httpStatus: null,
        licenseClear: false,
        licenseLabel: null,
        hasVersionOrManifest: false,
        isActive: true,
        lastChecked: typeof cap.created_at === 'number' ? cap.created_at : null,
        notes: ['User-submitted capture requires independent corroboration before treating claims as verified.'],
      });
    }
  }

  const assessments: TrustAssessmentDraft[] = [];

  for (const entry of mapByKey.values()) {
    const relClaims = claimsForSubject(entry.canonical_name, entry.source_key);
    let supported = 0;
    let contradicted = 0;
    let mixed = 0;
    let insufficient = 0;
    for (const c of relClaims) {
      if (c.verification_status === 'supported') supported++;
      else if (c.verification_status === 'contradicted') contradicted++;
      else if (c.verification_status === 'mixed') mixed++;
      else insufficient++;
    }

    const { unresolved, resolved } = countConflictsFor(entry.canonical_name);

    // 1. Source authority (25 max)
    const f1: TrustFactorItem = {
      factor: 'Source Authority & Provenance',
      points: entry.authorityScore,
      max_points: 25,
      detail: entry.authorityDetail,
    };

    // 2. Claim corroboration (25 max)
    let corrobPts = 10; // baseline neutral when no claims contradicted
    if (relClaims.length > 0) {
      corrobPts = Math.max(
        0,
        Math.min(25, Math.round(12 + supported * 4 - contradicted * 8 - mixed * 3 + (supported > 0 && contradicted === 0 ? 3 : 0))),
      );
    } else {
      entry.notes.push('No extracted claims linked directly to this source yet (baseline neutral score used).');
    }
    const f2: TrustFactorItem = {
      factor: 'Independent Claim Corroboration',
      points: corrobPts,
      max_points: 25,
      detail: `${supported} supported · ${mixed} mixed · ${contradicted} contradicted · ${insufficient} insufficient`,
    };

    // 3. Transport & HTTP security hygiene (15 max)
    const hygPts = (entry.httpsOk ? 8 : 2) + Math.min(5, entry.secHeadersCount * 1.25) + (entry.httpStatus && entry.httpStatus < 400 ? 2 : 0);
    const f3: TrustFactorItem = {
      factor: 'Transport & Security Hygiene',
      points: Number(Math.min(15, hygPts).toFixed(1)),
      max_points: 15,
      detail: `${entry.httpsOk ? 'HTTPS' : 'No HTTPS'} · ${entry.secHeadersCount} security header(s) · HTTP ${entry.httpStatus ?? 'n/a'}`,
    };

    // 4. Metadata & license clarity (15 max)
    const metaPts = (entry.licenseClear ? 8 : 2) + (entry.hasVersionOrManifest ? 7 : 2);
    const f4: TrustFactorItem = {
      factor: 'License & Metadata Completeness',
      points: metaPts,
      max_points: 15,
      detail: `License: ${entry.licenseLabel || 'unspecified'} · Manifest/version: ${entry.hasVersionOrManifest ? 'present' : 'absent'}`,
    };

    // 5. Maintenance & freshness (10 max)
    const freshPts = entry.isActive ? 10 : entry.lastChecked ? 5 : 2;
    const f5: TrustFactorItem = {
      factor: 'Freshness & Maintenance Activity',
      points: freshPts,
      max_points: 10,
      detail: entry.isActive ? 'Active status / clean recent check' : 'Stale, archived, or partially checked',
    };

    // 6. Conflict & resolution penalty adjustment (10 max baseline, penalized by unresolved conflicts)
    const confPts = Math.max(0, Math.min(10, 10 - unresolved * 4 - contradicted * 3 + Math.min(3, resolved * 2)));
    const f6: TrustFactorItem = {
      factor: 'Conflict & Contradiction Integrity',
      points: confPts,
      max_points: 10,
      detail: `${unresolved} unresolved conflict(s) · ${resolved} curated resolution(s)`,
    };

    const factors = [f1, f2, f3, f4, f5, f6];
    const totalScore = Number(Math.max(0, Math.min(100, factors.reduce((s, f) => s + f.points, 0))).toFixed(1));

    let tier: TrustAssessmentDraft['trust_tier'] = 'moderate';
    if (unresolved > 0 && contradicted > 0) tier = 'disputed_or_stale';
    else if (totalScore >= 82) tier = 'high_authority';
    else if (totalScore >= 68) tier = 'corroborated';
    else if (totalScore >= 50) tier = 'moderate';
    else tier = 'low_confidence';

    assessments.push({
      source_key: entry.source_key,
      registry_id: entry.registry_id,
      canonical_name: entry.canonical_name,
      source_kind: entry.source_kind,
      domain: entry.domain,
      source_url: entry.source_url,
      trust_score: totalScore,
      trust_tier: tier,
      factors,
      corroboration_stats: {
        supported_claims: supported,
        contradicted_claims: contradicted,
        mixed_claims: mixed,
        insufficient_claims: insufficient,
        unresolved_conflicts: unresolved,
        resolved_conflicts: resolved,
      },
      citation_count: citeCountBySource.get(entry.source_key) ?? 0,
      last_verified_at: entry.lastChecked,
      uncertainty_notes: Array.from(new Set(entry.notes)),
      assessed_at: now,
    });
  }

  return assessments.sort((a, b) => b.trust_score - a.trust_score);
}

export function formatCitationsExport(
  citations: Array<Record<string, unknown>>,
  format: 'bibtex' | 'csl' | 'ris' | 'apa',
): { mime: string; ext: string; body: string } {
  if (format === 'csl') {
    const items = citations.map((c) => c.csl || {});
    return {
      mime: 'application/vnd.citationstyles.csl+json; charset=utf-8',
      ext: 'csl.json',
      body: JSON.stringify(items, null, 2),
    };
  }
  if (format === 'bibtex') {
    return {
      mime: 'application/x-bibtex; charset=utf-8',
      ext: 'bib',
      body: citations.map((c) => String(c.bibtex || '')).filter(Boolean).join('\n\n') + '\n',
    };
  }
  if (format === 'ris') {
    return {
      mime: 'application/x-research-info-systems; charset=utf-8',
      ext: 'ris',
      body: citations.map((c) => String(c.ris || '')).filter(Boolean).join('\n') + '\n',
    };
  }
  return {
    mime: 'text/plain; charset=utf-8',
    ext: 'txt',
    body: citations.map((c) => String(c.apa_formatted || '')).filter(Boolean).join('\n\n') + '\n',
  };
}

export function validateSafePublicScheduleUrl(
  rawUrl: string | null | undefined,
): { safe: boolean; url: string | null; reason?: string } {
  const raw = String(rawUrl ?? '').trim();
  if (!raw) return { safe: true, url: null };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { safe: false, url: null, reason: 'Invalid URL syntax.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { safe: false, url: null, reason: `Unsupported protocol "${parsed.protocol}"; only http(s) URLs are allowed.` };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80:')
  ) {
    return { safe: false, url: null, reason: 'Private, loopback, link-local, and internal hosts are blocked.' };
  }
  const cleaned = normalizeSafeUrl(parsed.toString());
  if (!cleaned) {
    return { safe: false, url: null, reason: 'URL did not pass safety normalization.' };
  }
  return { safe: true, url: cleaned };
}

// ── Stage 3G: Versioned Snapshots, RFC 6902 Diffs & Croner Schedules ───────

export const CADENCE_TO_CRON: Record<'hourly' | 'daily' | 'weekly' | 'monthly', string> = {
  hourly: '0 * * * *',
  daily: '0 2 * * *',
  weekly: '0 2 * * 0',
  monthly: '0 3 1 * *',
};

export function validateAndComputeNextRun(
  cronExpr: string,
  fromDate: Date = new Date(),
): { valid: boolean; next_run_at: number | null; next_runs_preview: string[]; error?: string } {
  try {
    const job = new Cron(cronExpr.trim(), { paused: true });
    const next = job.nextRun(fromDate);
    if (!next) {
      return { valid: false, next_run_at: null, next_runs_preview: [], error: 'Cron expression yields no future execution time.' };
    }
    const preview = job.nextRuns(3, fromDate).map((d) => d.toISOString());
    return {
      valid: true,
      next_run_at: Math.floor(next.getTime() / 1000),
      next_runs_preview: preview,
    };
  } catch (err) {
    return {
      valid: false,
      next_run_at: null,
      next_runs_preview: [],
      error: err instanceof Error ? err.message : 'Invalid cron expression.',
    };
  }
}

export function canonicalDigest(obj: unknown): string {
  const sortDeep = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(sortDeep);
    if (val && typeof val === 'object') {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        sorted[k] = sortDeep((val as Record<string, unknown>)[k]);
      }
      return sorted;
    }
    return val;
  };
  return crypto.createHash('sha256').update(JSON.stringify(sortDeep(obj))).digest('hex').slice(0, 32);
}

export function computeSnapshotDiff(
  previousSnapshot: Record<string, unknown> | null,
  currentSnapshot: Record<string, unknown>,
): { patch: jsonpatch.Operation[]; summary: string; changes_count: number } {
  if (!previousSnapshot || Object.keys(previousSnapshot).length === 0) {
    return {
      patch: [],
      summary: 'Initial baseline snapshot recorded',
      changes_count: 0,
    };
  }
  const patch = jsonpatch.compare(previousSnapshot, currentSnapshot);
  if (patch.length === 0) {
    return {
      patch: [],
      summary: 'No state changes detected since previous version',
      changes_count: 0,
    };
  }
  const paths = patch.slice(0, 4).map((p) => `${p.op} ${p.path}`);
  return {
    patch,
    summary: `${patch.length} change(s): ${paths.join(', ')}${patch.length > 4 ? ` (+${patch.length - 4} more)` : ''}`,
    changes_count: patch.length,
  };
}

export interface SnapshotDraft {
  target_type: string;
  target_key: string;
  target_record_id: number | null;
  registry_id: number | null;
  target_label: string;
  content_digest: string;
  trigger_kind: string;
  status: string;
  snapshot: Record<string, unknown>;
  diff_patch: jsonpatch.Operation[];
  change_summary: string;
  changes_count: number;
  provenance: Record<string, unknown>;
  captured_at: number;
}

export interface HistoryRawInput {
  enrichments: Array<Record<string, unknown>>;
  inspections: Array<Record<string, unknown>>;
  repos: Array<Record<string, unknown>>;
  researches: Array<Record<string, unknown>>;
  trusts: Array<Record<string, unknown>>;
  latest_by_key: Record<string, { snapshot?: Record<string, unknown>; version_number?: number; content_digest?: string }>;
}

export function buildNormalizedTargetSnapshots(
  raw: HistoryRawInput,
  triggerKind = 'manual',
): SnapshotDraft[] {
  const now = Math.floor(Date.now() / 1000);
  const drafts: SnapshotDraft[] = [];

  const emitTarget = (
    target_type: string,
    target_key: string,
    target_record_id: number | null,
    registry_id: number | null,
    target_label: string,
    snapshot: Record<string, unknown>,
    provenance: Record<string, unknown>,
  ) => {
    const prev = raw.latest_by_key[`${target_type}|${target_key}`];
    const digest = canonicalDigest(snapshot);
    const diff = computeSnapshotDiff(prev?.snapshot ?? null, snapshot);
    const status = !prev ? 'recorded' : diff.changes_count > 0 ? 'changed' : 'unchanged';
    drafts.push({
      target_type,
      target_key,
      target_record_id,
      registry_id,
      target_label,
      content_digest: digest,
      trigger_kind: triggerKind,
      status,
      snapshot,
      diff_patch: diff.patch,
      change_summary: diff.summary,
      changes_count: diff.changes_count,
      provenance,
      captured_at: now,
    });
  };

  for (const r of raw.repos) {
    const act = (r.activity || {}) as Record<string, unknown>;
    const manifests = Array.isArray(r.manifests) ? (r.manifests as Array<Record<string, unknown>>) : [];
    const slug = `${r.owner}/${r.repo}`;
    emitTarget(
      'repository',
      String(r.canonical_key || `github:${slug.toLowerCase()}`),
      Number(r.id),
      r.registry_id != null ? Number(r.registry_id) : null,
      slug,
      {
        status: r.status,
        license_spdx: r.license_spdx ?? null,
        stars: r.stars ?? 0,
        forks: r.forks ?? 0,
        archived: Boolean(r.archived),
        latest_release_tag: act.latest_release_tag ?? null,
        activity_tier: act.activity_tier ?? null,
        manifest_files: manifests.map((m) => String(m.file || m.filename || 'manifest')),
        manifest_licenses: manifests.map((m) => m.license ?? null).filter(Boolean),
      },
      { stage: '3C', source_url: r.final_url || r.input_url },
    );
  }

  for (const rr of raw.researches) {
    const summary = (rr.summary || {}) as Record<string, unknown>;
    const facts = Array.isArray(rr.key_facts) ? (rr.key_facts as Array<Record<string, unknown>>) : [];
    emitTarget(
      'resource_research',
      String(rr.research_key || `rr:${rr.id}`),
      Number(rr.id),
      rr.registry_id != null ? Number(rr.registry_id) : null,
      String(summary.title || rr.canonical_name || `Research #${rr.id}`),
      {
        status: rr.status,
        resource_kind: rr.resource_kind,
        title: summary.title ?? null,
        facts: facts.map((f) => `${f.label}:${f.value}`),
      },
      { stage: '3D', source_url: rr.final_url || rr.input_url },
    );
  }

  for (const insp of raw.inspections) {
    const meta = (insp.metadata || {}) as Record<string, unknown>;
    const a11y = (insp.accessibility || {}) as Record<string, unknown>;
    emitTarget(
      'inspection',
      String(insp.target_url || `insp:${insp.id}`),
      Number(insp.id),
      insp.registry_id != null ? Number(insp.registry_id) : null,
      String(meta.title || insp.domain || `Inspection #${insp.id}`),
      {
        status: insp.status,
        http_status: insp.http_status ?? null,
        title: meta.title ?? null,
        a11y_passed: a11y.passed ?? null,
      },
      { stage: '3B', domain: insp.domain },
    );
  }

  for (const enr of raw.enrichments) {
    emitTarget(
      'enrichment',
      `registry:${enr.registry_id}`,
      Number(enr.id),
      Number(enr.registry_id),
      String(enr.resource_name || enr.official_title || `Resource #${enr.registry_id}`),
      {
        status: enr.status,
        http_status: enr.http_status ?? null,
        official_title: enr.official_title ?? null,
        license: enr.license ?? null,
        author: enr.author ?? null,
      },
      { stage: '3A', target_url: enr.target_url },
    );
  }

  for (const tr of raw.trusts) {
    emitTarget(
      'trust_assessment',
      String(tr.source_key),
      Number(tr.id),
      tr.registry_id != null ? Number(tr.registry_id) : null,
      String(tr.canonical_name || tr.source_key),
      {
        trust_score: tr.trust_score,
        trust_tier: tr.trust_tier,
        citation_count: tr.citation_count,
        corroboration_stats: tr.corroboration_stats,
      },
      { stage: '3F', source_kind: tr.source_kind },
    );
  }

  return drafts;
}

// ── Live Verification Suites (Stage 3F & Stage 3G) ────────────────────────

export interface VerifyCheckItem {
  name: string;
  passed: boolean;
  detail: string;
}

export function runStage3FVerificationChecks(stats: {
  integrity: string;
  trust_total: number;
  trust_dups: number;
  citations_total: number;
  citations_dups: number;
  conflicts_total: number;
  conflicts_resolved: number;
}): { status: 'passed' | 'partial' | 'failed'; checks_passed: number; checks_total: number; checks: VerifyCheckItem[] } {
  const checks: VerifyCheckItem[] = [];

  // 1. Explainable trust score calculation (factor sum equals trust_score)
  const syntheticAssessments = computeTrustAssessments(
    {
      claims: [],
      evidence_conflicts: [],
      resources: [],
      enrichments: [],
      inspections: [],
      repos: [
        {
          id: 1,
          registry_id: 1,
          owner: 'org',
          repo: 'high-trust',
          repo_host: 'github',
          input_url: 'https://github.com/org/high-trust',
          final_url: 'https://github.com/org/high-trust',
          status: 'analyzed',
          license_spdx: 'MIT',
          archived: false,
          manifests: [{ file: 'package.json', license: 'MIT' }],
          activity: { activity_tier: 'active', latest_release_tag: 'v2.0.0' },
          last_checked_at: Math.floor(Date.now() / 1000),
        },
      ],
      researches: [],
      captures: [
        { id: 9, title: 'Unverified note', original_url: null, notes: 'uncorroborated', created_at: Math.floor(Date.now() / 1000) },
      ],
      existing_resolutions: {},
    },
    [],
    [],
  );
  const hi = syntheticAssessments.find((a) => a.canonical_name === 'org/high-trust');
  const lo = syntheticAssessments.find((a) => a.source_kind === 'local_capture');
  const factorSumOk = Boolean(
    hi &&
      lo &&
      Math.abs(hi.factors.reduce((s, f) => s + f.points, 0) - hi.trust_score) <= 0.2 &&
      hi.trust_score > lo.trust_score + 20,
  );
  checks.push({
    name: 'Explainable trust factor sum & authority differentiation',
    passed: factorSumOk,
    detail: `repo=${hi?.trust_score ?? 0}, capture=${lo?.trust_score ?? 0}, factors=${hi?.factors.length ?? 0}`,
  });

  // 2. BibTeX, CSL-JSON, RIS, and APA citation generation
  const cite = buildFormattedCitation({
    citationKey: 'systran_faster_whisper_2025',
    registryId: 10,
    sourceKey: 'github:systran/faster-whisper',
    claimId: null,
    evidenceTable: 'repo_intelligence',
    evidenceRecordId: '2',
    title: 'SYSTRAN/faster-whisper',
    authors: ['SYSTRAN'],
    publisher: 'GitHub',
    sourceType: 'software',
    publishedDate: '2025-10-31',
    accessedAt: Math.floor(Date.now() / 1000),
    sourceUrl: 'https://github.com/SYSTRAN/faster-whisper',
    doi: null,
    license: 'MIT',
    versionTag: 'v1.2.1',
    verbatimExcerpt: 'Faster Whisper transcription with CTranslate2',
    locationContext: 'github_api',
  });
  const citeOk =
    cite.bibtex.includes('@software{systran_faster_whisper_2025,') &&
    cite.ris.includes('TY  - COMP') &&
    (cite.csl as { type?: string }).type === 'software' &&
    cite.apa_formatted.includes('2025');
  checks.push({
    name: 'Offline citation compilation (BibTeX, CSL-JSON, RIS, APA)',
    passed: citeOk,
    detail: `key=${cite.citation_key}, bibtex_len=${cite.bibtex.length}`,
  });

  // 3. Unsafe URL scheme rejection on citations
  const badCite = buildFormattedCitation({
    citationKey: 'xss_probe',
    registryId: null,
    sourceKey: 'test',
    claimId: null,
    evidenceTable: 'manual',
    evidenceRecordId: '1',
    title: 'Bad URL test',
    authors: ['Test'],
    publisher: null,
    sourceType: 'webpage',
    publishedDate: '2026-01-01',
    accessedAt: Math.floor(Date.now() / 1000),
    sourceUrl: 'javascript:alert(1)',
    doi: null,
    license: null,
    versionTag: null,
    verbatimExcerpt: 'test',
    locationContext: 'test',
  });
  checks.push({
    name: 'Citation URL sanitizer rejects javascript: schemes',
    passed: badCite.source_url === null && !badCite.bibtex.includes('javascript:'),
    detail: `sanitized_url=${String(badCite.source_url)}`,
  });

  // 4. Live SQLite trust assessments persisted with zero duplicate keys
  checks.push({
    name: 'Persisted trust assessments with unique source keys',
    passed: stats.trust_total > 0 && stats.trust_dups === 0,
    detail: `trust_total=${stats.trust_total}, dups=${stats.trust_dups}`,
  });

  // 5. Traceable citations persisted with zero duplicate keys
  checks.push({
    name: 'Traceable evidence citations persisted without duplicates',
    passed: stats.citations_total > 0 && stats.citations_dups === 0,
    detail: `citations_total=${stats.citations_total}, dups=${stats.citations_dups}`,
  });

  // 6. Contradiction handling queue active
  checks.push({
    name: 'Contradiction & conflict resolution queue tracked in SQLite',
    passed: stats.conflicts_total > 0,
    detail: `conflicts_total=${stats.conflicts_total}, resolved=${stats.conflicts_resolved}`,
  });

  // 7. SQLite database integrity
  checks.push({
    name: 'SQLite integrity check passes across Stage 3F tables',
    passed: stats.integrity === 'ok',
    detail: `integrity=${stats.integrity}`,
  });

  const passed = checks.filter((c) => c.passed).length;
  return {
    status: passed === checks.length ? 'passed' : passed > 0 ? 'partial' : 'failed',
    checks_passed: passed,
    checks_total: checks.length,
    checks,
  };
}

export function runStage3GVerificationChecks(stats: {
  integrity: string;
  snapshots_total: number;
  schedules_total: number;
}): { status: 'passed' | 'partial' | 'failed'; checks_passed: number; checks_total: number; checks: VerifyCheckItem[] } {
  const checks: VerifyCheckItem[] = [];

  // 1. croner cron expression evaluation & invalid cron rejection
  const validCron = validateAndComputeNextRun('0 2 * * 0');
  const invalidCron = validateAndComputeNextRun('not-a-cron-expr');
  checks.push({
    name: 'croner offline schedule computation & invalid cron rejection',
    passed: validCron.valid && validCron.next_runs_preview.length === 3 && !invalidCron.valid,
    detail: `next_run=${validCron.next_runs_preview[0] ?? 'none'}, invalid_blocked=${!invalidCron.valid}`,
  });

  // 2. fast-json-patch structural diff detection across research snapshot versions
  const v1 = { status: 'analyzed', stars: 4, latest_release_tag: 'v0.28.0', license_spdx: 'NOASSERTION' };
  const v2 = { status: 'analyzed', stars: 6, latest_release_tag: 'v0.29.0', license_spdx: 'PolyForm-Noncommercial-1.0.0' };
  const diff = computeSnapshotDiff(v1, v2);
  checks.push({
    name: 'RFC 6902 structural diff detection (fast-json-patch)',
    passed: diff.changes_count === 3 && diff.patch.every((p) => p.op === 'replace'),
    detail: `changes=${diff.changes_count} (${diff.patch.map((p) => p.path).join(', ')})`,
  });

  // 3. Zero-change digest idempotency check
  const sameDiff = computeSnapshotDiff(v2, { ...v2 });
  const digestEqual = canonicalDigest(v2) === canonicalDigest({ ...v2 });
  checks.push({
    name: 'Unchanged state digest idempotency avoids duplicate versions',
    passed: sameDiff.changes_count === 0 && digestEqual,
    detail: `diff_changes=${sameDiff.changes_count}, digest_equal=${digestEqual}`,
  });

  // 4. Snapshot history persisted in SQLite
  checks.push({
    name: 'Versioned research snapshots persisted in SQLite',
    passed: stats.snapshots_total > 0,
    detail: `snapshots_total=${stats.snapshots_total}`,
  });

  // 5. Refresh schedules persisted cleanly
  checks.push({
    name: 'Refresh schedules configured and persisted',
    passed: stats.schedules_total > 0,
    detail: `schedules_total=${stats.schedules_total}`,
  });

  // 6. SQLite database integrity
  checks.push({
    name: 'SQLite integrity check passes across Stage 3G tables',
    passed: stats.integrity === 'ok',
    detail: `integrity=${stats.integrity}`,
  });

  const passed = checks.filter((c) => c.passed).length;
  return {
    status: passed === checks.length ? 'passed' : passed > 0 ? 'partial' : 'failed',
    checks_passed: passed,
    checks_total: checks.length,
    checks,
  };
}
