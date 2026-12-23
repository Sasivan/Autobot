import crypto from 'node:crypto';
import MiniSearch from 'minisearch';
import nlp from 'compromise';
import { distance as levenshteinDistance } from 'fastest-levenshtein';
import { getDomain } from 'tldts';
import normalizeUrl from 'normalize-url';
import { z } from 'zod';
import { ADOPTED_BATCH_3B_DEPENDENCIES, type ExtendedResearchDependencyInfo } from './server-repo-research.ts';

// ── Adopted Dependencies Metadata (Stages 3A–3E) ──────────────────────────

export interface Stage3EDependencyInfo extends Omit<ExtendedResearchDependencyInfo, 'stage'> {
  stage: string;
}

export const ADOPTED_BATCH_3C_DEPENDENCIES: Stage3EDependencyInfo[] = [
  ...ADOPTED_BATCH_3B_DEPENDENCIES,
  {
    name: 'minisearch',
    version: '7.2+',
    license: 'MIT',
    repository: 'https://github.com/lucaong/minisearch',
    offline_capable: true,
    stage: '3E',
    purpose: 'Zero-dependency offline full-text BM25/TF-IDF-hybrid index with field boosting and fuzzy matching for evidence retrieval across vault sources.',
  },
  {
    name: 'compromise',
    version: '14.22+',
    license: 'MIT',
    repository: 'https://github.com/spencermountain/compromise',
    offline_capable: true,
    stage: '3E',
    purpose: 'Offline deterministic NLP for sentence splitting, negation detection, polarity classification, and numeric/entity cue extraction.',
  },
  {
    name: 'fastest-levenshtein',
    version: '1.0+',
    license: 'MIT',
    repository: 'https://github.com/ka-weihe/fastest-levenshtein',
    offline_capable: true,
    stage: '3E',
    purpose: 'Normalized edit-distance similarity for near-duplicate claim and evidence clustering so repetition never inflates verification.',
  },
];

// ── Zod Schemas ───────────────────────────────────────────────────────────

export const ClaimTypeSchema = z.enum([
  'license',
  'version',
  'capability',
  'pricing',
  'activity',
  'attribution',
  'statistic',
  'requirement',
  'compatibility',
  'general',
]);

export const CustomClaimSchema = z.object({
  subject_name: z.string().trim().min(1).max(160),
  claim_text: z.string().trim().min(8).max(1200),
  exact_source_text: z.string().trim().min(8).max(2000).optional(),
  claim_type: ClaimTypeSchema.optional(),
  source_url: z.string().trim().max(2048).optional().nullable(),
  location_context: z.string().trim().max(240).optional().default('manual_entry'),
  is_synthetic: z.boolean().optional().default(true),
  independence_group: z.string().trim().max(180).optional(),
});

export const VerifyClaimRequestSchema = z.object({
  force: z.boolean().optional().default(false),
});

export const ExtractClaimsRequestSchema = z.object({
  include_evidence_map: z.boolean().optional().default(false),
  max_claims: z.number().int().min(10).max(200).optional().default(90),
});

// ── Types ─────────────────────────────────────────────────────────────────

export type ClaimType = z.infer<typeof ClaimTypeSchema>;
export type ClaimPolarity = 'affirmative' | 'negative' | 'qualified';
export type VerificationVerdict =
  | 'supported'
  | 'contradicted'
  | 'mixed'
  | 'insufficient_evidence'
  | 'unverified';
export type EvidenceStance =
  | 'supporting'
  | 'contradicting'
  | 'same_origin_echo'
  | 'duplicate_copy'
  | 'weak_overlap';

export interface StructuredSlot {
  slot_kind: 'license' | 'version' | 'pricing' | 'activity' | 'requirement' | 'count' | 'boolean_feature';
  key: string;
  value: string;
  normalized: string;
}

export interface ExtractedClaimDraft {
  claim_key: string;
  registry_id: number | null;
  subject_name: string;
  claim_text: string;
  exact_source_text: string;
  claim_type: ClaimType;
  polarity: ClaimPolarity;
  source_kind: string;
  source_table: string;
  source_record_id: string | null;
  source_url: string | null;
  independence_group: string;
  location_context: string;
  extraction_method: string;
  extraction_confidence: number;
  structured_slot: StructuredSlot | null;
  provenance: Record<string, unknown>;
  is_synthetic: boolean;
  extracted_at: number;
}

export interface EvidenceCorpusEntry {
  id: string;
  source_kind: string;
  source_table: string;
  source_record_id: string;
  registry_id: number | null;
  capture_id: number | null;
  subject_name: string;
  text: string;
  exact_excerpt: string;
  source_url: string | null;
  location_context: string;
  independence_group: string;
  structured_slot: StructuredSlot | null;
  polarity: ClaimPolarity;
  reliability_note: string | null;
}

export interface EvidenceMatch {
  evidence_id: string;
  source_kind: string;
  source_table: string;
  source_record_id: string;
  source_url: string | null;
  subject_name: string;
  location_context: string;
  independence_group: string;
  stance: EvidenceStance;
  lexical_score: number;
  edit_similarity: number;
  excerpt: string;
  slot_comparison: string | null;
  reason: string;
}

export interface VerificationResult {
  verdict: VerificationVerdict;
  confidence: number;
  supporting_groups: number;
  contradicting_groups: number;
  same_origin_count: number;
  duplicate_count: number;
  insufficient_count: number;
  evidence_matches: EvidenceMatch[];
  reasoning_steps: string[];
  uncertainty_notes: string[];
  explanation: string;
  cache_key: string;
  cache_expires_at: number;
  verified_at: number;
  processing_ms: number;
  is_offline_only: boolean;
  cached?: boolean;
}

export interface VaultCorpusRaw {
  captures: Array<Record<string, unknown>>;
  items: Array<Record<string, unknown>>;
  content_understanding: Array<Record<string, unknown>>;
  source_metadata: Array<Record<string, unknown>>;
  repo_doc_extractions: Array<Record<string, unknown>>;
  web_extractions: Array<Record<string, unknown>>;
  repo_intelligence: Array<Record<string, unknown>>;
  website_inspections: Array<Record<string, unknown>>;
  resource_research: Array<Record<string, unknown>>;
  resource_enrichments: Array<Record<string, unknown>>;
  evidence_map: Array<Record<string, unknown>>;
  evidence_conflicts: Array<Record<string, unknown>>;
}

export interface ClaimRecord {
  id: number;
  claim_key: string;
  registry_id: number | null;
  subject_name: string;
  claim_text: string;
  exact_source_text: string;
  claim_type: ClaimType;
  polarity: ClaimPolarity;
  source_kind: string;
  source_table: string;
  source_record_id: string | null;
  source_url: string | null;
  independence_group: string;
  location_context: string | null;
  extraction_method: string;
  extraction_confidence: number;
  structured_slot: StructuredSlot | null;
  provenance: Record<string, unknown>;
  verification_status: VerificationVerdict;
  verification_confidence: number | null;
  verification_explanation: string | null;
  supporting_groups: number;
  contradicting_groups: number;
  duplicate_evidence_count: number;
  same_origin_count: number;
  is_synthetic: boolean;
  extracted_at: number;
  last_verified_at: number | null;
  latest_verification?: {
    id: number;
    cache_key: string | null;
    cache_expires_at: number | null;
    verdict: VerificationVerdict;
    verified_at: number;
    [key: string]: unknown;
  } | null;
}

const CACHE_TTL_SEC = 24 * 60 * 60;

// ── Text, URL & Hashing Utilities ─────────────────────────────────────────

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function normalizeSafeUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return normalizeUrl(parsed.toString(), {
      stripWWW: true,
      removeTrailingSlash: true,
      removeQueryParameters: [/^utm_/i, 'ref', 'igsh', 's', 'fbclid'],
    });
  } catch {
    return null;
  }
}

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.:_-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function editSimilarity(a: string, b: string): number {
  const na = normalizeText(a).slice(0, 320);
  const nb = normalizeText(b).slice(0, 320);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const maxLen = Math.max(na.length, nb.length);
  const dist = levenshteinDistance(na, nb);
  return Math.max(0, Math.min(1, Number((1 - dist / maxLen).toFixed(4))));
}

function tokenSet(text: string): Set<string> {
  const STOP = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
    'have', 'has', 'had', 'not', 'but', 'you', 'your', 'our', 'their', 'its',
    'can', 'will', 'all', 'any', 'into', 'more', 'than', 'also', 'very', 'just',
    'use', 'using', 'used', 'one', 'two', 'about', 'out', 'per', 'via',
  ]);
  return new Set(
    normalizeText(text)
      .split(' ')
      .filter((t) => t.length >= 3 && !STOP.has(t)),
  );
}

function subjectTokens(subject: string): Set<string> {
  return new Set(
    normalizeText(subject)
      .split(/[\s/:._-]+/)
      .filter((t) => t.length >= 2 && !['com', 'org', 'net', 'io', 'www', 'http', 'https', 'github', 'pypi', 'npm', 'npmjs'].includes(t)),
  );
}

function subjectsMatch(
  claimSubject: string,
  evSubject: string,
  evText?: string,
  claimRegistryId?: number | null,
  evRegistryId?: number | null,
  evSourceKind?: string,
): boolean {
  if (claimRegistryId != null && evRegistryId != null && claimRegistryId === evRegistryId) {
    return true;
  }
  const ta = subjectTokens(claimSubject);
  if (ta.size === 0) return false;
  const tb = subjectTokens(evSubject);
  let hits = 0;
  for (const tok of ta) {
    if (tb.has(tok)) hits++;
  }
  if (hits > 0 && (hits >= Math.min(ta.size, tb.size) || Array.from(ta).some((t) => t.length >= 5 && tb.has(t)))) {
    return true;
  }
  const isGenericContainer =
    evSourceKind === 'capture' ||
    evSourceKind === 'item' ||
    evSourceKind === 'content_understanding' ||
    /^(instagram reel|capture #|understanding #|website #|web #|repodoc #|research #|fixture:)/i.test(evSubject);
  if (isGenericContainer && evText && !evText.startsWith('URL retained in Content Understanding:')) {
    const normB = normalizeText(evText);
    for (const tok of ta) {
      if (tok.length >= 5 && normB.includes(tok)) return true;
    }
  }
  return false;
}

// ── Independent-Source Grouping (Anti-Echo Key) ───────────────────────────

export function deriveIndependenceGroup(opts: {
  sourceUrl?: string | null;
  sourceKind?: string;
  captureId?: number | null;
  repoSlug?: string | null;
  itemShortcode?: string | null;
  subjectName?: string | null;
}): string {
  // Explicitly separate package registries from GitHub repositories so cross-registry checks count as independent!
  const safe = normalizeSafeUrl(opts.sourceUrl);
  if (safe) {
    try {
      const u = new URL(safe);
      const host = u.hostname.toLowerCase();
      const parts = u.pathname.split('/').filter(Boolean);
      if (host === 'github.com' || host === 'raw.githubusercontent.com' || host === 'api.github.com') {
        const cleanParts = host === 'api.github.com' && parts[0] === 'repos' ? parts.slice(1) : parts;
        if (cleanParts.length >= 2) {
          return `github:${cleanParts[0].toLowerCase()}/${cleanParts[1].toLowerCase().replace(/\.git$/, '')}`;
        }
      }
      if (host === 'gitlab.com' && parts.length >= 2) {
        return `gitlab:${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
      }
      if (host === 'pypi.org' || host === 'files.pythonhosted.org') {
        const pkg = parts[0] === 'project' || parts[0] === 'pypi' ? parts[1] : parts[0];
        if (pkg) return `registry:pypi.org/${pkg.toLowerCase()}`;
        return 'registry:pypi.org';
      }
      if (host === 'npmjs.com' || host === 'registry.npmjs.org') {
        const pkg = parts[0] === 'package' ? parts.slice(1).join('/') : parts[0];
        if (pkg) return `registry:npmjs.org/${pkg.toLowerCase()}`;
        return 'registry:npmjs.org';
      }
      if (host === 'instagram.com') {
        const sc = parts[0] === 'reel' || parts[0] === 'p' ? parts[1] : '';
        if (sc) return `instagram:${sc}`;
      }
      const regDom = getDomain(host) || host;
      return `domain:${regDom.toLowerCase()}`;
    } catch {
      // fall through
    }
  }
  if (opts.repoSlug) {
    return `github:${opts.repoSlug.toLowerCase().replace(/\.git$/, '')}`;
  }
  if (opts.itemShortcode) {
    return `instagram:${opts.itemShortcode}`;
  }
  if (opts.captureId != null && Number.isFinite(opts.captureId)) {
    return `capture:${opts.captureId}`;
  }
  if (opts.sourceKind === 'manual_input') {
    return `manual:${sha256((opts.subjectName || 'unknown').toLowerCase()).slice(0, 10)}`;
  }
  return `vault:${opts.sourceKind || 'unknown'}:${sha256((opts.subjectName || '').toLowerCase()).slice(0, 10)}`;
}

// ── License & Version Normalization ───────────────────────────────────────

export function normalizeLicense(raw: string): string {
  const s = raw.toLowerCase().trim();
  if (!s || s === 'none' || s === 'null' || s === 'unknown') return 'unknown';
  if (s === 'noassertion' || s === 'other' || s.includes('custom license')) return 'noassertion';
  if (s.includes('polyform') && s.includes('noncommercial')) return 'polyform-noncommercial';
  if (s.includes('noncommercial') || s.includes('non-commercial')) return 'noncommercial';
  if (s.includes('agpl')) return 'agpl';
  if (s.includes('lgpl')) return 'lgpl';
  if (s.includes('gpl-3') || s.includes('gplv3')) return 'gpl-3.0';
  if (s.includes('gpl-2') || s.includes('gplv2')) return 'gpl-2.0';
  if (/\bgpl\b/.test(s)) return 'gpl';
  if (s.includes('apache-2') || s.includes('apache 2')) return 'apache-2.0';
  if (s.includes('bsd-3') || s.includes('bsd 3')) return 'bsd-3-clause';
  if (s.includes('bsd-2') || s.includes('bsd 2')) return 'bsd-2-clause';
  if (/\bmit\b/.test(s)) return 'mit';
  if (/\bisc\b/.test(s)) return 'isc';
  if (s.includes('mpl-2') || s.includes('mpl 2')) return 'mpl-2.0';
  if (s.includes('proprietary') || s.includes('commercial only') || s.includes('all rights reserved')) return 'proprietary';
  return s.replace(/\s+/g, '-').slice(0, 40);
}

export function normalizeVersion(raw: string): string | null {
  const m = raw.match(/\bv?(\d+\.\d+(?:\.\d+)?(?:[-+][a-zA-Z0-9.-]+)?)\b/);
  return m ? m[1].toLowerCase() : null;
}

// ── NLP Polarity, Type & Slot Extraction (compromise) ─────────────────────

export function detectPolarity(text: string): ClaimPolarity {
  const lower = text.toLowerCase();
  if (
    /\b(not|never|no longer|cannot|can't|doesn't|does not|don't|do not|isn't|is not|won't|will not|without|unsupported|deprecated|avoid|discontinued|neither)\b/.test(lower)
  ) {
    return 'negative';
  }
  try {
    const doc = nlp(text);
    if (doc.has('#Negative')) return 'negative';
  } catch {
    // ignore compromise parse edge cases
  }
  if (/\b(may|might|could|possibly|reportedly|apparently|partially|sometimes|optional|only|requires|limited to|roughly|approx|about)\b/.test(lower)) {
    return 'qualified';
  }
  return 'affirmative';
}

export function classifyClaimTypeAndSlot(text: string): { claimType: ClaimType; slot: StructuredSlot | null } {
  const lower = text.toLowerCase();

  // License claims
  const licMatch = lower.match(/\b(polyform[- ]noncommercial(?:[- ]1\.0\.0)?|apache[- ]2(?:\.0)?|bsd[- ]3(?:-clause)?|bsd[- ]2(?:-clause)?|gplv?[- ]?[23](?:\.0)?|agpl|lgpl|mit license|\bmit\b|\bisc\b|mpl[- ]2(?:\.0)?|noassertion|proprietary|noncommercial)\b/i);
  if (licMatch || /\blicens(e|ed|ing)\b/.test(lower)) {
    const normLic = licMatch ? normalizeLicense(licMatch[1]) : 'unknown';
    return {
      claimType: 'license',
      slot: normLic !== 'unknown'
        ? { slot_kind: 'license', key: 'license', value: licMatch![1], normalized: normLic }
        : null,
    };
  }

  // Version claims
  if (/\b(version|release|latest release|tag|v\d+\.\d+)\b/.test(lower)) {
    const ver = normalizeVersion(text);
    if (ver) {
      return {
        claimType: 'version',
        slot: { slot_kind: 'version', key: 'version', value: ver, normalized: ver },
      };
    }
    return { claimType: 'version', slot: null };
  }

  // Requirement claims (Python version, CUDA, GPU, OS)
  const pyReq = text.match(/python\s*([><=~^!]+\s*\d+\.\d+)/i);
  if (pyReq || /\b(requires|needs|minimum|depends on)\b/.test(lower)) {
    return {
      claimType: 'requirement',
      slot: pyReq
        ? { slot_kind: 'requirement', key: 'python', value: pyReq[1].replace(/\s+/g, ''), normalized: pyReq[1].replace(/\s+/g, '').toLowerCase() }
        : null,
    };
  }

  // Activity / archive claims
  if (/\b(archived|read-only|abandoned|unmaintained|deprecated|actively maintained|active)\b/.test(lower)) {
    const val = /\b(archived|read-only|abandoned|unmaintained|deprecated)\b/.test(lower) ? 'inactive' : 'active';
    return {
      claimType: 'activity',
      slot: { slot_kind: 'activity', key: 'activity', value: val, normalized: val },
    };
  }

  // Pricing claims
  if (/\b(free|open[- ]source|paid|subscription|pricing|cost|noncommercial|commercial|self-hosted)\b/.test(lower)) {
    let normPrice = 'mentioned';
    if (/\b(noncommercial|non-commercial)\b/.test(lower)) normPrice = 'noncommercial';
    else if (/\b(paid|subscription|fee|\$\d+)\b/.test(lower) && !/\bno subscription|no fee|not paid\b/.test(lower)) normPrice = 'paid';
    else if (/\bfree\b/.test(lower) && !/\bnot free\b/.test(lower)) normPrice = 'free';
    else if (/\bself-hosted\b/.test(lower)) normPrice = 'self-hosted';
    return {
      claimType: 'pricing',
      slot: normPrice !== 'mentioned'
        ? { slot_kind: 'pricing', key: 'pricing', value: normPrice, normalized: normPrice }
        : null,
    };
  }

  // Capability / offline / local claims
  if (/\b(offline|local|locally|cloud|api|supports?|transcription|memory|browser|desktop|cli|faster|speed|accuracy)\b/.test(lower)) {
    let featureKey: string | null = null;
    if (/\b(offline|local|locally)\b/.test(lower)) featureKey = 'local_offline';
    else if (/\bcloud\b/.test(lower)) featureKey = 'cloud_hosted';
    else if (/\bshared memory\b/.test(lower)) featureKey = 'shared_memory';
    else if (/\btranscription\b/.test(lower)) featureKey = 'transcription';
    const pol = detectPolarity(text);
    return {
      claimType: 'capability',
      slot: featureKey
        ? {
            slot_kind: 'boolean_feature',
            key: featureKey,
            value: pol === 'negative' ? 'false' : 'true',
            normalized: `${featureKey}:${pol === 'negative' ? 'false' : 'true'}`,
          }
        : null,
    };
  }

  // Quantitative / statistic claims
  const numMatch = text.match(/\b(\d[\d,.]*)\s*(stars?|forks?|downloads?|releases?|languages?|manifests?|words?|reels?|agents?|users?|%)\b/i);
  if (numMatch) {
    return {
      claimType: 'statistic',
      slot: {
        slot_kind: 'count',
        key: numMatch[2].toLowerCase().replace(/s$/, ''),
        value: `${numMatch[1]} ${numMatch[2]}`,
        normalized: numMatch[1].replace(/,/g, ''),
      },
    };
  }

  if (/\b(created by|built by|maintained by|published by|authored by|by\s+@?[a-z])/i.test(lower)) {
    return { claimType: 'attribution', slot: null };
  }

  if (/\b(compatible|works with|integrates|exports? to|runs on|linux|windows|macos|docker)\b/.test(lower)) {
    return { claimType: 'compatibility', slot: null };
  }

  return { claimType: 'general', slot: null };
}

function isUsefulClaimSentence(sentence: string): boolean {
  const s = sentence.trim();
  if (s.length < 22 || s.length > 420) return false;
  if (s.endsWith('?')) return false;
  if (/^(subscribe|follow|like|comment|share|click|sign up|skip to|contribute to)\b/i.test(s)) return false;
  if (/\b(the one who's gonna be|never gonna give you up|book of the book)\b/i.test(s)) return false;
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length < 4) return false;
  // Reject heavily repetitive ASR loops (unique word ratio < 0.45)
  const uniqueRatio = new Set(words.map((w) => w.toLowerCase())).size / words.length;
  if (uniqueRatio < 0.45) return false;
  return true;
}

function splitSentences(text: string): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  try {
    const out = nlp(cleaned).sentences().out('array') as string[];
    if (Array.isArray(out) && out.length > 0) {
      return out.map((s) => s.trim()).filter(Boolean);
    }
  } catch {
    // fallback below
  }
  return cleaned.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
}

// ── Build Unified Offline Evidence Corpus ─────────────────────────────────

export function buildEvidenceCorpus(raw: VaultCorpusRaw): EvidenceCorpusEntry[] {
  const entries: EvidenceCorpusEntry[] = [];
  const captureUrlMap = new Map<number, string>();
  const captureTitleMap = new Map<number, string>();

  for (const cap of raw.captures) {
    const cid = Number(cap.id);
    const url = typeof cap.original_url === 'string' ? cap.original_url : null;
    const title = typeof cap.title === 'string' ? cap.title : `Capture #${cid}`;
    if (url) captureUrlMap.set(cid, url);
    captureTitleMap.set(cid, title);

    const text = [cap.title, cap.notes].filter((v) => typeof v === 'string' && v.trim()).join(' — ');
    if (text.length >= 16) {
      entries.push({
        id: `capture:${cid}`,
        source_kind: 'capture',
        source_table: 'captures',
        source_record_id: String(cid),
        registry_id: null,
        capture_id: cid,
        subject_name: title,
        text,
        exact_excerpt: text.slice(0, 420),
        source_url: url,
        location_context: 'title+notes',
        independence_group: deriveIndependenceGroup({ sourceUrl: url, sourceKind: 'capture', captureId: cid }),
        structured_slot: classifyClaimTypeAndSlot(text).slot,
        polarity: detectPolarity(text),
        reliability_note: 'User capture metadata',
      });
    }
  }

  for (const it of raw.items) {
    const sc = String(it.shortcode || '');
    const permalink = typeof it.permalink === 'string' ? it.permalink : null;
    const subj = (typeof it.author_name === 'string' && it.author_name) || `Instagram Reel ${sc}`;
    if (typeof it.transcript === 'string' && it.transcript.trim().length >= 20) {
      entries.push({
        id: `item:${sc}:transcript`,
        source_kind: 'item',
        source_table: 'item',
        source_record_id: sc,
        registry_id: null,
        capture_id: null,
        subject_name: subj,
        text: it.transcript,
        exact_excerpt: it.transcript.slice(0, 420),
        source_url: permalink,
        location_context: 'transcript (ASR)',
        independence_group: deriveIndependenceGroup({ sourceUrl: permalink, itemShortcode: sc, sourceKind: 'item' }),
        structured_slot: classifyClaimTypeAndSlot(it.transcript).slot,
        polarity: detectPolarity(it.transcript),
        reliability_note: 'Automated speech-to-text transcript; may contain recognition errors (e.g., proper nouns).',
      });
    }
    if (typeof it.summary === 'string' && it.summary.trim().length >= 20) {
      entries.push({
        id: `item:${sc}:summary`,
        source_kind: 'item',
        source_table: 'item',
        source_record_id: sc,
        registry_id: null,
        capture_id: null,
        subject_name: subj,
        text: it.summary,
        exact_excerpt: it.summary.slice(0, 420),
        source_url: permalink,
        location_context: 'derived_summary',
        independence_group: deriveIndependenceGroup({ sourceUrl: permalink, itemShortcode: sc, sourceKind: 'item' }),
        structured_slot: classifyClaimTypeAndSlot(it.summary).slot,
        polarity: detectPolarity(it.summary),
        reliability_note: 'Derived summary from the same reel transcript (not independent evidence).',
      });
    }
  }

  for (const cu of raw.content_understanding) {
    const id = String(cu.id);
    const cid = cu.capture_id != null ? Number(cu.capture_id) : null;
    const url = cid != null ? (captureUrlMap.get(cid) ?? null) : null;
    const subject = typeof cu.headline === 'string' && cu.headline.trim()
      ? cu.headline
      : (cid != null ? (captureTitleMap.get(cid) ?? `Understanding #${id}`) : `Understanding #${id}`);
    const text = [cu.brief_summary, cu.detailed_summary].filter((v) => typeof v === 'string' && v.trim()).join(' ');
    if (text.length >= 20 && cu.status !== 'insufficient_content') {
      entries.push({
        id: `cu:${id}`,
        source_kind: 'content_understanding',
        source_table: 'content_understanding',
        source_record_id: id,
        registry_id: null,
        capture_id: cid,
        subject_name: subject,
        text: text.slice(0, 1200),
        exact_excerpt: text.slice(0, 420),
        source_url: url,
        location_context: `brief_summary (${cu.summary_provider || 'local'})`,
        independence_group: deriveIndependenceGroup({ sourceUrl: url, captureId: cid, sourceKind: 'content_understanding', subjectName: subject }),
        structured_slot: classifyClaimTypeAndSlot(text).slot,
        polarity: detectPolarity(text),
        reliability_note: 'Stage 1H derived summary; shares origin with its capture.',
      });
    }
  }

  for (const rd of raw.repo_doc_extractions) {
    const id = String(rd.id);
    const cid = rd.capture_id != null ? Number(rd.capture_id) : null;
    const url = (typeof rd.final_url === 'string' && rd.final_url) || (typeof rd.canonical_url === 'string' && rd.canonical_url) || (cid != null ? captureUrlMap.get(cid) ?? null : null);
    const subject = String(rd.title || `Repo/Doc #${id}`);
    if (typeof rd.license === 'string' && rd.license.trim()) {
      const licNorm = normalizeLicense(rd.license);
      entries.push({
        id: `repodoc:${id}:license`,
        source_kind: 'repo_doc_extraction',
        source_table: 'repo_doc_extractions',
        source_record_id: id,
        registry_id: null,
        capture_id: cid,
        subject_name: subject,
        text: `${subject} license: ${rd.license}`,
        exact_excerpt: `license: ${rd.license}`,
        source_url: url,
        location_context: 'license_field',
        independence_group: deriveIndependenceGroup({ sourceUrl: url, captureId: cid, sourceKind: 'repo_doc_extraction', subjectName: subject }),
        structured_slot: { slot_kind: 'license', key: 'license', value: rd.license, normalized: licNorm },
        polarity: 'affirmative',
        reliability_note: rd.license.toLowerCase() === 'other' ? 'Non-standard license label ("Other"); check manifest/LICENSE file.' : null,
      });
    }
    const text = [rd.description, rd.excerpt].filter((v) => typeof v === 'string' && v.trim()).join(' ');
    if (text.length >= 16) {
      entries.push({
        id: `repodoc:${id}:excerpt`,
        source_kind: 'repo_doc_extraction',
        source_table: 'repo_doc_extractions',
        source_record_id: id,
        registry_id: null,
        capture_id: cid,
        subject_name: subject,
        text: text.slice(0, 1200),
        exact_excerpt: text.slice(0, 420),
        source_url: url,
        location_context: 'excerpt',
        independence_group: deriveIndependenceGroup({ sourceUrl: url, captureId: cid, sourceKind: 'repo_doc_extraction', subjectName: subject }),
        structured_slot: classifyClaimTypeAndSlot(text).slot,
        polarity: detectPolarity(text),
        reliability_note: null,
      });
    }
  }

  for (const we of raw.web_extractions) {
    if (we.status !== 'extracted') continue;
    const id = String(we.id);
    const cid = we.capture_id != null ? Number(we.capture_id) : null;
    const url = (typeof we.final_url === 'string' && we.final_url) || (typeof we.canonical_url === 'string' && we.canonical_url) || null;
    const subject = String(we.title || `Web #${id}`);
    const text = [we.excerpt, we.clean_text].filter((v) => typeof v === 'string' && v.trim()).join(' ');
    if (text.length >= 16) {
      entries.push({
        id: `webext:${id}`,
        source_kind: 'web_extraction',
        source_table: 'web_extractions',
        source_record_id: id,
        registry_id: null,
        capture_id: cid,
        subject_name: subject,
        text: text.slice(0, 1000),
        exact_excerpt: text.slice(0, 420),
        source_url: url,
        location_context: 'clean_text/excerpt',
        independence_group: deriveIndependenceGroup({ sourceUrl: url, captureId: cid, sourceKind: 'web_extraction', subjectName: subject }),
        structured_slot: classifyClaimTypeAndSlot(text).slot,
        polarity: detectPolarity(text),
        reliability_note: null,
      });
    }
  }

  for (const repo of raw.repo_intelligence) {
    if (!repo) continue;
    const id = String(repo.id);
    const slug = `${repo.owner}/${repo.repo}`;
    const url = typeof repo.final_url === 'string' ? repo.final_url : (typeof repo.input_url === 'string' ? repo.input_url : null);
    const group = deriveIndependenceGroup({ sourceUrl: url, repoSlug: slug, sourceKind: 'repo_intelligence' });
    const regId = repo.registry_id != null ? Number(repo.registry_id) : null;

    if (typeof repo.description === 'string' && repo.description.trim()) {
      entries.push({
        id: `repo:${id}:desc`,
        source_kind: 'repo_intelligence',
        source_table: 'repo_intelligence',
        source_record_id: id,
        registry_id: regId,
        capture_id: null,
        subject_name: slug,
        text: `${slug}: ${repo.description}`,
        exact_excerpt: repo.description,
        source_url: url,
        location_context: 'metadata.description',
        independence_group: group,
        structured_slot: classifyClaimTypeAndSlot(repo.description).slot,
        polarity: detectPolarity(repo.description),
        reliability_note: 'Official repository metadata (self-authored by maintainer).',
      });
    }

    if (typeof repo.license_spdx === 'string' && repo.license_spdx.trim()) {
      const licSpdx = repo.license_spdx;
      entries.push({
        id: `repo:${id}:license_spdx`,
        source_kind: 'repo_intelligence',
        source_table: 'repo_intelligence',
        source_record_id: id,
        registry_id: regId,
        capture_id: null,
        subject_name: slug,
        text: `${slug} repository license SPDX is ${licSpdx}`,
        exact_excerpt: `license_spdx: ${licSpdx}${repo.license_name ? ` (${repo.license_name})` : ''}`,
        source_url: url,
        location_context: 'github_api.license_spdx',
        independence_group: group,
        structured_slot: { slot_kind: 'license', key: 'license', value: licSpdx, normalized: normalizeLicense(licSpdx) },
        polarity: 'affirmative',
        reliability_note: licSpdx === 'NOASSERTION' ? 'GitHub SPDX detector returned NOASSERTION (unable to auto-classify license).' : null,
      });
    }

    const manifests = Array.isArray(repo.manifests) ? repo.manifests : [];
    for (let i = 0; i < manifests.length; i++) {
      const m = manifests[i] as Record<string, unknown>;
      const mFile = String(m.file || m.filename || m.path || `manifest[${i}]`);
      if (typeof m.license === 'string' && m.license.trim()) {
        entries.push({
          id: `repo:${id}:manifest_lic:${i}`,
          source_kind: 'repo_intelligence',
          source_table: 'repo_intelligence',
          source_record_id: id,
          registry_id: regId,
          capture_id: null,
          subject_name: slug,
          text: `${slug} ${mFile} declares license ${m.license}`,
          exact_excerpt: `${mFile}: license = "${m.license}"`,
          source_url: typeof m.source_url === 'string' ? m.source_url : url,
          location_context: `manifest:${mFile}`,
          independence_group: group,
          structured_slot: { slot_kind: 'license', key: 'license', value: m.license, normalized: normalizeLicense(m.license) },
          polarity: 'affirmative',
          reliability_note: 'Direct package manifest declaration inside repository.',
        });
      }
      if (typeof m.version === 'string' && m.version.trim()) {
        const ver = normalizeVersion(m.version);
        if (ver) {
          entries.push({
            id: `repo:${id}:manifest_ver:${i}`,
            source_kind: 'repo_intelligence',
            source_table: 'repo_intelligence',
            source_record_id: id,
            registry_id: regId,
            capture_id: null,
            subject_name: slug,
            text: `${slug} ${mFile} version is ${m.version}`,
            exact_excerpt: `${mFile}: version = "${m.version}"`,
            source_url: typeof m.source_url === 'string' ? m.source_url : url,
            location_context: `manifest:${mFile}`,
            independence_group: group,
            structured_slot: { slot_kind: 'version', key: 'version', value: m.version, normalized: ver },
            polarity: 'affirmative',
            reliability_note: null,
          });
        }
      }
    }

    const activity = (repo.activity || {}) as Record<string, unknown>;
    if (typeof activity.latest_release_tag === 'string' && activity.latest_release_tag.trim()) {
      const ver = normalizeVersion(activity.latest_release_tag);
      if (ver) {
        entries.push({
          id: `repo:${id}:release`,
          source_kind: 'repo_intelligence',
          source_table: 'repo_intelligence',
          source_record_id: id,
          registry_id: regId,
          capture_id: null,
          subject_name: slug,
          text: `${slug} latest release tag is ${activity.latest_release_tag}`,
          exact_excerpt: `latest_release_tag: ${activity.latest_release_tag} (${activity.latest_release_at || 'date unknown'})`,
          source_url: url,
          location_context: 'releases[0].tag_name',
          independence_group: group,
          structured_slot: { slot_kind: 'version', key: 'version', value: activity.latest_release_tag, normalized: ver },
          polarity: 'affirmative',
          reliability_note: null,
        });
      }
    }
    if (typeof activity.activity_tier === 'string' && activity.activity_tier.trim()) {
      entries.push({
        id: `repo:${id}:activity`,
        source_kind: 'repo_intelligence',
        source_table: 'repo_intelligence',
        source_record_id: id,
        registry_id: regId,
        capture_id: null,
        subject_name: slug,
        text: `${slug} repository activity tier is ${activity.activity_tier} (archived=${Boolean(repo.archived)})`,
        exact_excerpt: `activity_tier: ${activity.activity_tier}, days_since_push: ${activity.days_since_push ?? 'n/a'}, archived: ${Boolean(repo.archived)}`,
        source_url: url,
        location_context: 'activity',
        independence_group: group,
        structured_slot: { slot_kind: 'activity', key: 'activity', value: repo.archived ? 'inactive' : activity.activity_tier, normalized: repo.archived ? 'inactive' : (activity.activity_tier === 'active' ? 'active' : 'inactive') },
        polarity: 'affirmative',
        reliability_note: null,
      });
    }
  }

  for (const insp of raw.website_inspections) {
    if (insp.status !== 'inspected' && insp.status !== 'partial') continue;
    const id = String(insp.id);
    const meta = (insp.metadata || {}) as Record<string, unknown>;
    const cnt = (insp.content || {}) as Record<string, unknown>;
    const url = typeof insp.final_url === 'string' ? insp.final_url : (typeof insp.input_url === 'string' ? insp.input_url : null);
    const subject = String(meta.title || insp.domain || `Website #${id}`);
    const text = [meta.description, cnt.excerpt].filter((v) => typeof v === 'string' && v.trim()).join(' ');
    if (text.length >= 20) {
      entries.push({
        id: `insp:${id}`,
        source_kind: 'website_inspection',
        source_table: 'website_inspections',
        source_record_id: id,
        registry_id: insp.registry_id != null ? Number(insp.registry_id) : null,
        capture_id: null,
        subject_name: subject,
        text: text.slice(0, 1200),
        exact_excerpt: text.slice(0, 420),
        source_url: url,
        location_context: 'metadata.description+excerpt',
        independence_group: deriveIndependenceGroup({ sourceUrl: url, sourceKind: 'website_inspection' }),
        structured_slot: classifyClaimTypeAndSlot(text).slot,
        polarity: detectPolarity(text),
        reliability_note: 'Static HTML inspection snapshot.',
      });
    }
  }

  for (const rr of raw.resource_research) {
    if (!rr) continue;
    const id = String(rr.id);
    const summary = (rr.summary || {}) as Record<string, unknown>;
    const subj = String(summary.title || rr.canonical_name || `Research #${id}`);
    const regId = rr.registry_id != null ? Number(rr.registry_id) : null;
    const keyFacts = Array.isArray(rr.key_facts) ? rr.key_facts : [];

    for (let i = 0; i < keyFacts.length; i++) {
      const f = keyFacts[i] as Record<string, unknown>;
      const label = String(f.label || '');
      const val = String(f.value || '');
      const fUrl = typeof f.source_url === 'string' ? f.source_url : (typeof rr.final_url === 'string' ? rr.final_url : null);
      const srcAdapter = String(f.source || 'research');
      // Use distinct independence groups per registry adapter!
      let group = deriveIndependenceGroup({ sourceUrl: fUrl, sourceKind: `resource_research:${srcAdapter}`, subjectName: subj });
      if (srcAdapter === 'pypi_registry') group = `registry:pypi.org/${subj.toLowerCase()}`;
      else if (srcAdapter === 'npm_registry') group = `registry:npmjs.org/${subj.toLowerCase()}`;
      else if (srcAdapter === 'crossref_api') group = `registry:crossref.org`;

      let slot: StructuredSlot | null = null;
      const lblLow = label.toLowerCase();
      if (lblLow.includes('license')) {
        slot = { slot_kind: 'license', key: 'license', value: val, normalized: normalizeLicense(val) };
      } else if (lblLow.includes('version')) {
        const ver = normalizeVersion(val);
        if (ver) slot = { slot_kind: 'version', key: 'version', value: val, normalized: ver };
      } else if (lblLow.includes('requires python')) {
        slot = { slot_kind: 'requirement', key: 'python', value: val, normalized: val.replace(/\s+/g, '').toLowerCase() };
      }

      if (label && val && srcAdapter !== 'local_vault_context') {
        entries.push({
          id: `rr:${id}:fact:${i}`,
          source_kind: 'resource_research',
          source_table: 'resource_research',
          source_record_id: id,
          registry_id: regId,
          capture_id: null,
          subject_name: subj,
          text: `${subj} ${label}: ${val}`,
          exact_excerpt: `${label}: ${val}`,
          source_url: fUrl,
          location_context: `key_facts[${i}] (${srcAdapter})`,
          independence_group: group,
          structured_slot: slot,
          polarity: 'affirmative',
          reliability_note: srcAdapter.includes('registry') ? `Official public registry API (${srcAdapter}).` : null,
        });
      }
    }

    if (typeof summary.description === 'string' && summary.description.trim().length >= 16) {
      const url = typeof rr.final_url === 'string' ? rr.final_url : null;
      entries.push({
        id: `rr:${id}:desc`,
        source_kind: 'resource_research',
        source_table: 'resource_research',
        source_record_id: id,
        registry_id: regId,
        capture_id: null,
        subject_name: subj,
        text: `${subj}: ${summary.description}`,
        exact_excerpt: summary.description,
        source_url: url,
        location_context: 'summary.description',
        independence_group: deriveIndependenceGroup({ sourceUrl: url, sourceKind: 'resource_research', subjectName: subj }),
        structured_slot: classifyClaimTypeAndSlot(summary.description).slot,
        polarity: detectPolarity(summary.description),
        reliability_note: null,
      });
    }
  }

  for (const em of raw.evidence_map) {
    const snippet = typeof em.verbatim_snippet === 'string' ? em.verbatim_snippet.trim() : '';
    if (snippet.length < 18) continue;
    const id = String(em.id);
    const cid = em.capture_id != null ? Number(em.capture_id) : null;
    const url = typeof em.canonical_url === 'string' ? em.canonical_url : (cid != null ? captureUrlMap.get(cid) ?? null : null);
    const subj = String(em.canonical_name || `Resource #${em.registry_id}`);
    entries.push({
      id: `evmap:${id}`,
      source_kind: 'evidence_map',
      source_table: 'resource_evidence_map',
      source_record_id: id,
      registry_id: em.registry_id != null ? Number(em.registry_id) : null,
      capture_id: cid,
      subject_name: subj,
      text: snippet.slice(0, 800),
      exact_excerpt: snippet.slice(0, 420),
      source_url: url,
      location_context: `${em.stage_origin || 'stage2'}:${em.location_type || 'mention'}`,
      independence_group: deriveIndependenceGroup({ sourceUrl: url, captureId: cid, sourceKind: 'evidence_map', subjectName: subj }),
      structured_slot: classifyClaimTypeAndSlot(snippet).slot,
      polarity: detectPolarity(snippet),
      reliability_note: em.quality_flag ? `Evidence quality flag: ${em.quality_flag}` : null,
    });
  }

  return entries;
}

// ── Claim Extraction from Real Vault Corpus ───────────────────────────────

function makeClaimKey(sourceKind: string, sourceTable: string, sourceRecordId: string | null, claimText: string): string {
  return sha256(`${sourceKind}|${sourceTable}|${sourceRecordId ?? ''}|${normalizeText(claimText)}`).slice(0, 32);
}

export function extractClaimsFromCorpus(
  raw: VaultCorpusRaw,
  options: { includeEvidenceMap?: boolean; maxClaims?: number } = {},
): ExtractedClaimDraft[] {
  const now = Math.floor(Date.now() / 1000);
  const maxClaims = options.maxClaims ?? 90;
  const drafts: ExtractedClaimDraft[] = [];
  const seenKeys = new Set<string>();

  const pushClaim = (d: Omit<ExtractedClaimDraft, 'claim_key' | 'extracted_at' | 'is_synthetic'>) => {
    if (drafts.length >= maxClaims) return;
    if (!d.claim_text.trim() || !d.exact_source_text.trim()) return;
    const key = makeClaimKey(d.source_kind, d.source_table, d.source_record_id, d.claim_text);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    drafts.push({
      ...d,
      claim_key: key,
      extracted_at: now,
      is_synthetic: false,
    });
  };

  // 1. Repository Intelligence (Stage 3C) — structured + README claims
  for (const repo of raw.repo_intelligence) {
    if (!repo) continue;
    const id = String(repo.id);
    const slug = `${repo.owner}/${repo.repo}`;
    const url = typeof repo.final_url === 'string' ? repo.final_url : (typeof repo.input_url === 'string' ? repo.input_url : null);
    const regId = repo.registry_id != null ? Number(repo.registry_id) : null;
    const group = deriveIndependenceGroup({ sourceUrl: url, repoSlug: slug, sourceKind: 'repo_intelligence' });

    if (typeof repo.license_spdx === 'string' && repo.license_spdx.trim()) {
      const lic = repo.license_spdx.trim();
      pushClaim({
        registry_id: regId,
        subject_name: slug,
        claim_text: `${slug} is reported by GitHub API with SPDX license ${lic}.`,
        exact_source_text: `license_spdx: "${lic}"${repo.license_name ? `, license_name: "${repo.license_name}"` : ''}`,
        claim_type: 'license',
        polarity: 'affirmative',
        source_kind: 'repo_intelligence',
        source_table: 'repo_intelligence',
        source_record_id: id,
        source_url: url,
        independence_group: group,
        location_context: 'github_api.license_spdx',
        extraction_method: 'structured_field_rule',
        extraction_confidence: lic === 'NOASSERTION' ? 0.65 : 0.95,
        structured_slot: { slot_kind: 'license', key: 'license', value: lic, normalized: normalizeLicense(lic) },
        provenance: { repo_host: repo.repo_host, owner: repo.owner, repo: repo.repo, stage: '3C' },
      });
    }

    const manifests = Array.isArray(repo.manifests) ? repo.manifests : [];
    for (let i = 0; i < manifests.length; i++) {
      const m = manifests[i] as Record<string, unknown>;
      const mFile = String(m.file || m.filename || m.path || `manifest[${i}]`);
      if (typeof m.license === 'string' && m.license.trim()) {
        pushClaim({
          registry_id: regId,
          subject_name: slug,
          claim_text: `${slug} manifest (${mFile}) declares license ${m.license}.`,
          exact_source_text: `${mFile}: license = "${m.license}"`,
          claim_type: 'license',
          polarity: 'affirmative',
          source_kind: 'repo_intelligence',
          source_table: 'repo_intelligence',
          source_record_id: id,
          source_url: typeof m.source_url === 'string' ? m.source_url : url,
          independence_group: group,
          location_context: `manifest:${mFile}`,
          extraction_method: 'structured_field_rule',
          extraction_confidence: 0.96,
          structured_slot: { slot_kind: 'license', key: 'license', value: m.license, normalized: normalizeLicense(m.license) },
          provenance: { stage: '3C', manifest_path: mFile },
        });
      }
    }

    const activity = (repo.activity || {}) as Record<string, unknown>;
    if (typeof activity.latest_release_tag === 'string' && activity.latest_release_tag.trim()) {
      const ver = normalizeVersion(activity.latest_release_tag);
      pushClaim({
        registry_id: regId,
        subject_name: slug,
        claim_text: `${slug} latest release version is ${activity.latest_release_tag}.`,
        exact_source_text: `latest_release_tag: "${activity.latest_release_tag}" (${activity.latest_release_at || 'date unknown'})`,
        claim_type: 'version',
        polarity: 'affirmative',
        source_kind: 'repo_intelligence',
        source_table: 'repo_intelligence',
        source_record_id: id,
        source_url: url,
        independence_group: group,
        location_context: 'releases[0].tag_name',
        extraction_method: 'structured_field_rule',
        extraction_confidence: 0.95,
        structured_slot: ver ? { slot_kind: 'version', key: 'version', value: activity.latest_release_tag, normalized: ver } : null,
        provenance: { stage: '3C', released_at: activity.latest_release_at ?? null },
      });
    }

    if (typeof repo.description === 'string' && isUsefulClaimSentence(repo.description)) {
      const { claimType, slot } = classifyClaimTypeAndSlot(repo.description);
      pushClaim({
        registry_id: regId,
        subject_name: slug,
        claim_text: `${slug}: ${repo.description.trim()}`,
        exact_source_text: repo.description.trim(),
        claim_type: claimType,
        polarity: detectPolarity(repo.description),
        source_kind: 'repo_intelligence',
        source_table: 'repo_intelligence',
        source_record_id: id,
        source_url: url,
        independence_group: group,
        location_context: 'metadata.description',
        extraction_method: 'compromise_sentence_rule',
        extraction_confidence: 0.85,
        structured_slot: slot,
        provenance: { stage: '3C', self_authored: true },
      });
    }

    if (typeof activity.activity_tier === 'string' && activity.activity_tier.trim()) {
      pushClaim({
        registry_id: regId,
        subject_name: slug,
        claim_text: `${slug} is classified as ${activity.activity_tier} (archived=${Boolean(repo.archived)}).`,
        exact_source_text: `activity_tier: "${activity.activity_tier}", days_since_push: ${activity.days_since_push ?? 'n/a'}, archived: ${Boolean(repo.archived)}`,
        claim_type: 'activity',
        polarity: repo.archived ? 'negative' : 'affirmative',
        source_kind: 'repo_intelligence',
        source_table: 'repo_intelligence',
        source_record_id: id,
        source_url: url,
        independence_group: group,
        location_context: 'activity',
        extraction_method: 'structured_field_rule',
        extraction_confidence: 0.9,
        structured_slot: { slot_kind: 'activity', key: 'activity', value: repo.archived ? 'inactive' : activity.activity_tier, normalized: repo.archived ? 'inactive' : (activity.activity_tier === 'active' ? 'active' : 'inactive') },
        provenance: { stage: '3C', days_since_push: activity.days_since_push ?? null },
      });
    }
  }

  // 2. Resource Research (Stage 3D)
  for (const rr of raw.resource_research) {
    if (!rr) continue;
    const id = String(rr.id);
    const summary = (rr.summary || {}) as Record<string, unknown>;
    const subj = String(summary.title || rr.canonical_name || `Research #${id}`);
    const regId = rr.registry_id != null ? Number(rr.registry_id) : null;
    const keyFacts = Array.isArray(rr.key_facts) ? rr.key_facts : [];

    for (let i = 0; i < keyFacts.length; i++) {
      const f = keyFacts[i] as Record<string, unknown>;
      const label = String(f.label || '');
      const val = String(f.value || '');
      const src = String(f.source || 'research');
      if (src === 'local_vault_context') continue;
      if (!/version|license|requires python/i.test(label)) continue;
      const fUrl = typeof f.source_url === 'string' ? f.source_url : (typeof rr.final_url === 'string' ? rr.final_url : null);
      let group = deriveIndependenceGroup({ sourceUrl: fUrl, sourceKind: `resource_research:${src}`, subjectName: subj });
      if (src === 'pypi_registry') group = `registry:pypi.org/${subj.toLowerCase()}`;
      else if (src === 'npm_registry') group = `registry:npmjs.org/${subj.toLowerCase()}`;

      let slot: StructuredSlot | null = null;
      let claimType: ClaimType = 'general';
      if (/license/i.test(label)) {
        claimType = 'license';
        slot = { slot_kind: 'license', key: 'license', value: val, normalized: normalizeLicense(val) };
      } else if (/version/i.test(label)) {
        claimType = 'version';
        const ver = normalizeVersion(val);
        if (ver) slot = { slot_kind: 'version', key: 'version', value: val, normalized: ver };
      } else if (/requires python/i.test(label)) {
        claimType = 'requirement';
        slot = { slot_kind: 'requirement', key: 'python', value: val, normalized: val.replace(/\s+/g, '').toLowerCase() };
      }
      pushClaim({
        registry_id: regId,
        subject_name: subj,
        claim_text: `${subj} ${label.toLowerCase()} is ${val}.`,
        exact_source_text: `${label}: ${val}`,
        claim_type: claimType,
        polarity: 'affirmative',
        source_kind: 'resource_research',
        source_table: 'resource_research',
        source_record_id: id,
        source_url: fUrl,
        independence_group: group,
        location_context: `key_facts[${i}] (${src})`,
        extraction_method: 'structured_field_rule',
        extraction_confidence: 0.94,
        structured_slot: slot,
        provenance: { stage: '3D', adapter: src },
      });
    }

    if (typeof summary.description === 'string' && isUsefulClaimSentence(summary.description)) {
      const url = typeof rr.final_url === 'string' ? rr.final_url : null;
      const { claimType, slot } = classifyClaimTypeAndSlot(summary.description);
      pushClaim({
        registry_id: regId,
        subject_name: subj,
        claim_text: `${subj}: ${summary.description.trim()}`,
        exact_source_text: summary.description.trim(),
        claim_type: claimType,
        polarity: detectPolarity(summary.description),
        source_kind: 'resource_research',
        source_table: 'resource_research',
        source_record_id: id,
        source_url: url,
        independence_group: deriveIndependenceGroup({ sourceUrl: url, sourceKind: 'resource_research', subjectName: subj }),
        location_context: 'summary.description',
        extraction_method: 'compromise_sentence_rule',
        extraction_confidence: 0.82,
        structured_slot: slot,
        provenance: { stage: '3D', resource_kind: rr.resource_kind },
      });
    }
  }

  // 3. Website Inspections (Stage 3B)
  for (const insp of raw.website_inspections) {
    if (insp.status !== 'inspected' && insp.status !== 'partial') continue;
    const id = String(insp.id);
    const meta = (insp.metadata || {}) as Record<string, unknown>;
    const cnt = (insp.content || {}) as Record<string, unknown>;
    const url = typeof insp.final_url === 'string' ? insp.final_url : (typeof insp.input_url === 'string' ? insp.input_url : null);
    const subj = String(meta.title || insp.domain || `Website #${id}`);
    const body = typeof cnt.excerpt === 'string' && cnt.excerpt.trim() ? cnt.excerpt : (typeof meta.description === 'string' ? meta.description : '');
    const sents = splitSentences(body).filter(isUsefulClaimSentence).slice(0, 2);
    for (const s of sents) {
      const { claimType, slot } = classifyClaimTypeAndSlot(s);
      pushClaim({
        registry_id: insp.registry_id != null ? Number(insp.registry_id) : null,
        subject_name: subj,
        claim_text: s,
        exact_source_text: s,
        claim_type: claimType,
        polarity: detectPolarity(s),
        source_kind: 'website_inspection',
        source_table: 'website_inspections',
        source_record_id: id,
        source_url: url,
        independence_group: deriveIndependenceGroup({ sourceUrl: url, sourceKind: 'website_inspection' }),
        location_context: 'content.excerpt',
        extraction_method: 'compromise_sentence_rule',
        extraction_confidence: 0.78,
        structured_slot: slot,
        provenance: { stage: '3B', http_status: insp.http_status ?? null },
      });
    }
  }

  // 4. Repo/Doc Extractions (Stage 1G)
  for (const rd of raw.repo_doc_extractions) {
    const id = String(rd.id);
    const cid = rd.capture_id != null ? Number(rd.capture_id) : null;
    const url = (typeof rd.final_url === 'string' && rd.final_url) || (typeof rd.canonical_url === 'string' && rd.canonical_url) || null;
    const subj = String(rd.title || `RepoDoc #${id}`);
    const group = deriveIndependenceGroup({ sourceUrl: url, captureId: cid, sourceKind: 'repo_doc_extraction', subjectName: subj });
    if (typeof rd.excerpt === 'string' && rd.excerpt.trim().length >= 16) {
      const { claimType, slot } = classifyClaimTypeAndSlot(rd.excerpt);
      pushClaim({
        registry_id: null,
        subject_name: subj,
        claim_text: `${subj}: ${rd.excerpt.trim()}`,
        exact_source_text: rd.excerpt.trim(),
        claim_type: claimType,
        polarity: detectPolarity(rd.excerpt),
        source_kind: 'repo_doc_extraction',
        source_table: 'repo_doc_extractions',
        source_record_id: id,
        source_url: url,
        independence_group: group,
        location_context: 'excerpt',
        extraction_method: 'compromise_sentence_rule',
        extraction_confidence: 0.78,
        structured_slot: slot,
        provenance: { stage: '1G', capture_id: cid, kind: rd.kind },
      });
    }
  }

  // 5. Captured Reels (item transcripts / summaries) — flagged honestly with ASR warning
  for (const it of raw.items) {
    const sc = String(it.shortcode || '');
    const permalink = typeof it.permalink === 'string' ? it.permalink : null;
    const group = deriveIndependenceGroup({ sourceUrl: permalink, itemShortcode: sc, sourceKind: 'item' });
    const subj = (typeof it.summary === 'string' && it.summary.includes('HiveDock'))
      ? 'HiveDock'
      : `Instagram Reel ${sc}`;

    if (typeof it.transcript === 'string' && it.transcript.trim()) {
      const sents = splitSentences(it.transcript).filter(isUsefulClaimSentence).slice(0, 2);
      for (const s of sents) {
        const { claimType, slot } = classifyClaimTypeAndSlot(s);
        pushClaim({
          registry_id: null,
          subject_name: subj,
          claim_text: s,
          exact_source_text: s,
          claim_type: claimType,
          polarity: detectPolarity(s),
          source_kind: 'item',
          source_table: 'item',
          source_record_id: sc,
          source_url: permalink,
          independence_group: group,
          location_context: 'transcript (ASR)',
          extraction_method: 'compromise_sentence_rule',
          extraction_confidence: 0.62,
          structured_slot: slot,
          provenance: { stage: '1D', asr_source: true, warning: 'Extracted from automated speech-to-text transcript; proper nouns may contain ASR errors.' },
        });
      }
    }
  }

  // 6. Content Understanding (Stage 1H) — derived summaries
  for (const cu of raw.content_understanding) {
    if (cu.status !== 'completed') continue;
    const id = String(cu.id);
    const cid = cu.capture_id != null ? Number(cu.capture_id) : null;
    const subj = String(cu.headline || `Capture #${cid ?? id}`);
    const body = typeof cu.brief_summary === 'string' ? cu.brief_summary : '';
    const sents = splitSentences(body).filter(isUsefulClaimSentence).slice(0, 2);
    for (const s of sents) {
      const { claimType, slot } = classifyClaimTypeAndSlot(s);
      pushClaim({
        registry_id: null,
        subject_name: subj,
        claim_text: s,
        exact_source_text: s,
        claim_type: claimType,
        polarity: detectPolarity(s),
        source_kind: 'content_understanding',
        source_table: 'content_understanding',
        source_record_id: id,
        source_url: null,
        independence_group: deriveIndependenceGroup({ captureId: cid, sourceKind: 'content_understanding', subjectName: subj }),
        location_context: `brief_summary (${cu.summary_provider || 'local'})`,
        extraction_method: 'compromise_sentence_rule',
        extraction_confidence: 0.64,
        structured_slot: slot,
        provenance: { stage: '1H', capture_id: cid, derived_summary: true, summary_provider: cu.summary_provider },
      });
    }
  }

  // 7. Optional evidence_map snippets
  if (options.includeEvidenceMap) {
    for (const em of raw.evidence_map.slice(0, 15)) {
      const snippet = typeof em.verbatim_snippet === 'string' ? em.verbatim_snippet.trim() : '';
      if (!isUsefulClaimSentence(snippet)) continue;
      const { claimType, slot } = classifyClaimTypeAndSlot(snippet);
      pushClaim({
        registry_id: em.registry_id != null ? Number(em.registry_id) : null,
        subject_name: String(em.canonical_name || `Resource #${em.registry_id}`),
        claim_text: snippet,
        exact_source_text: snippet,
        claim_type: claimType,
        polarity: detectPolarity(snippet),
        source_kind: 'evidence_map',
        source_table: 'resource_evidence_map',
        source_record_id: String(em.id),
        source_url: typeof em.canonical_url === 'string' ? em.canonical_url : null,
        independence_group: deriveIndependenceGroup({
          sourceUrl: typeof em.canonical_url === 'string' ? em.canonical_url : null,
          captureId: em.capture_id != null ? Number(em.capture_id) : null,
          sourceKind: 'evidence_map',
          subjectName: String(em.canonical_name || ''),
        }),
        location_context: `${em.stage_origin || 'stage2'}:${em.location_type || 'mention'}`,
        extraction_method: 'compromise_sentence_rule',
        extraction_confidence: 0.72,
        structured_slot: slot,
        provenance: { stage: em.stage_origin || '2F', quality_flag: em.quality_flag ?? null },
      });
    }
  }

  return drafts;
}

// ── Evidence Verification Engine (MiniSearch + Anti-Echo + Slot Rules) ────

function compareStructuredSlots(
  claimSlot: StructuredSlot | null,
  evSlot: StructuredSlot | null,
  evText: string,
  claimType: ClaimType,
): { stance: 'supporting' | 'contradicting' | 'weak_overlap' | null; detail: string | null } {
  // License checks (including free/open-source vs noncommercial!)
  if (claimType === 'license' || claimSlot?.slot_kind === 'license') {
    const cLic = claimSlot?.normalized;
    const eLic = evSlot?.slot_kind === 'license' ? evSlot.normalized : null;
    if (cLic && eLic) {
      if (cLic === 'noassertion' || eLic === 'noassertion') {
        return {
          stance: 'weak_overlap',
          detail: `Ambiguous license label (${cLic} vs ${eLic}); GitHub/parser could not auto-classify SPDX license.`,
        };
      }
      if (cLic === eLic) {
        return { stance: 'supporting', detail: `License slot matches (${cLic} == ${eLic}).` };
      }
      return { stance: 'contradicting', detail: `License conflict: claim states "${claimSlot?.value}" (${cLic}) vs evidence "${evSlot?.value}" (${eLic}).` };
    }
    if (cLic === 'noassertion') {
      return {
        stance: 'weak_overlap',
        detail: 'Claim license is NOASSERTION (indeterminate); cannot confirm via free-text overlap alone.',
      };
    }
  }

  // Cross-type: "free" pricing claim vs noncommercial license warning
  if (claimSlot?.slot_kind === 'pricing' && claimSlot.normalized === 'free') {
    if (evSlot?.slot_kind === 'license' && evSlot.normalized.includes('noncommercial')) {
      return {
        stance: 'contradicting',
        detail: `Scope conflict: claim states "free" without restriction, while evidence declares "${evSlot.value}" (noncommercial restriction).`,
      };
    }
  }

  // Version checks (normalized semver!)
  if (claimSlot?.slot_kind === 'version' && evSlot?.slot_kind === 'version') {
    if (claimSlot.normalized === evSlot.normalized) {
      return { stance: 'supporting', detail: `Normalized version matches (${claimSlot.normalized}).` };
    }
    return { stance: 'contradicting', detail: `Version mismatch: claim states ${claimSlot.value} vs evidence ${evSlot.value}.` };
  }

  // Activity checks
  if (claimSlot?.slot_kind === 'activity' && evSlot?.slot_kind === 'activity') {
    if (claimSlot.normalized === evSlot.normalized) {
      return { stance: 'supporting', detail: `Activity status matches (${claimSlot.normalized}).` };
    }
    return { stance: 'contradicting', detail: `Activity mismatch: claim states ${claimSlot.value} vs evidence ${evSlot.value}.` };
  }

  // Requirement checks (e.g. Python >=3.9)
  if (claimSlot?.slot_kind === 'requirement' && evSlot?.slot_kind === 'requirement' && claimSlot.key === evSlot.key) {
    if (claimSlot.normalized === evSlot.normalized) {
      return { stance: 'supporting', detail: `Requirement ${claimSlot.key} matches (${claimSlot.value}).` };
    }
    return { stance: 'contradicting', detail: `Requirement ${claimSlot.key} differs: ${claimSlot.value} vs ${evSlot.value}.` };
  }

  // Polarity check on matching boolean capability features (offline/local, cloud, etc.)
  if (claimSlot?.slot_kind === 'boolean_feature' && evSlot?.slot_kind === 'boolean_feature' && claimSlot.key === evSlot.key) {
    if (claimSlot.value === evSlot.value) {
      return { stance: 'supporting', detail: `Capability "${claimSlot.key}" polarity matches (${claimSlot.value}).` };
    }
    return { stance: 'contradicting', detail: `Capability "${claimSlot.key}" polarity inverted (${claimSlot.value} vs ${evSlot.value}).` };
  }

  // Direct negation phrase check in free text when claim asserts local/offline
  if (claimSlot?.slot_kind === 'boolean_feature' && claimSlot.key === 'local_offline') {
    const low = evText.toLowerCase();
    if (claimSlot.value === 'true' && /\b(cloud[- ]only|requires? (?:an? )?(?:internet|cloud|paid api)|does not run locally|cannot run offline|no offline)\b/.test(low)) {
      return { stance: 'contradicting', detail: 'Evidence states cloud-only / no offline support.' };
    }
  }

  return { stance: null, detail: null };
}

export function buildMiniSearchIndex(corpus: EvidenceCorpusEntry[]): MiniSearch<EvidenceCorpusEntry> {
  const index = new MiniSearch<EvidenceCorpusEntry>({
    fields: ['subject_name', 'text', 'location_context'],
    storeFields: ['id'],
    searchOptions: {
      boost: { subject_name: 2.2, text: 1.0, location_context: 0.4 },
      fuzzy: 0.2,
      prefix: true,
    },
  });
  index.addAll(corpus);
  return index;
}

export function computeCorpusSignature(corpus: EvidenceCorpusEntry[]): string {
  const hash = crypto.createHash('sha256');
  hash.update(String(corpus.length));
  for (const e of corpus.slice(0, 200)) {
    hash.update('|' + e.id + ':' + (e.structured_slot?.normalized ?? ''));
  }
  return hash.digest('hex').slice(0, 16);
}

export function verifyClaimAgainstCorpus(
  claim: Pick<
    ClaimRecord,
    | 'registry_id'
    | 'subject_name'
    | 'claim_text'
    | 'exact_source_text'
    | 'claim_type'
    | 'polarity'
    | 'source_table'
    | 'source_record_id'
    | 'independence_group'
    | 'structured_slot'
    | 'provenance'
  >,
  corpus: EvidenceCorpusEntry[],
  precomputedIndex?: MiniSearch<EvidenceCorpusEntry>,
): VerificationResult {
  const start = Date.now();
  const now = Math.floor(start / 1000);
  const corpusSig = computeCorpusSignature(corpus);
  const cacheKey = sha256(
    `${normalizeText(claim.subject_name)}|${normalizeText(claim.claim_text)}|${claim.structured_slot?.normalized ?? ''}|${claim.independence_group}|${corpusSig}`,
  ).slice(0, 24);

  const reasoning: string[] = [];
  const uncertainty: string[] = [];

  if (!corpus || corpus.length === 0) {
    return {
      verdict: 'insufficient_evidence',
      confidence: 0,
      supporting_groups: 0,
      contradicting_groups: 0,
      same_origin_count: 0,
      duplicate_count: 0,
      insufficient_count: 0,
      evidence_matches: [],
      reasoning_steps: ['Local evidence corpus is empty — no sources available to compare against.'],
      uncertainty_notes: ['No offline evidence records were present when verifying this claim.'],
      explanation: 'Insufficient evidence: no evidence sources are available in the local vault corpus.',
      cache_key: cacheKey,
      cache_expires_at: now + CACHE_TTL_SEC,
      verified_at: now,
      processing_ms: Date.now() - start,
      is_offline_only: true,
    };
  }

  const index = precomputedIndex ?? buildMiniSearchIndex(corpus);
  const queryText = [claim.subject_name, claim.claim_text, claim.structured_slot?.value || ''].join(' ');
  const searchTokens = Array.from(tokenSet(queryText)).slice(0, 14).join(' ');
  const bm25Hits = searchTokens ? index.search(searchTokens, { combineWith: 'OR' }).slice(0, 30) : [];

  const byId = new Map(corpus.map((c) => [c.id, c]));
  const scoreMap = new Map<string, number>();
  for (const h of bm25Hits) {
    scoreMap.set(String(h.id), Number(h.score.toFixed(3)));
  }

  // Ensure structured slot comparisons on matching subjects are always evaluated even if BM25 missed them
  for (const ev of corpus) {
    if (subjectsMatch(claim.subject_name, ev.subject_name, ev.text, claim.registry_id, ev.registry_id, ev.source_kind)) {
      if (claim.structured_slot && ev.structured_slot && claim.structured_slot.slot_kind === ev.structured_slot.slot_kind) {
        if (!scoreMap.has(ev.id)) scoreMap.set(ev.id, 1.0);
      } else if (claim.structured_slot?.slot_kind === 'pricing' && ev.structured_slot?.slot_kind === 'license') {
        if (!scoreMap.has(ev.id)) scoreMap.set(ev.id, 1.0);
      }
    }
  }

  reasoning.push(
    `Retrieved ${scoreMap.size} candidate evidence item(s) via MiniSearch BM25/TF-IDF + structured-slot subject matching across ${corpus.length} offline corpus records.`,
  );

  // Deduplicate near-identical evidence texts (anti-repetition)
  const seenAcceptedExcerpts: Array<{ text: string; group: string }> = [];
  const matches: EvidenceMatch[] = [];
  const supportingGroups = new Set<string>();
  const contradictingGroups = new Set<string>();
  let sameOriginCount = 0;
  let duplicateCount = 0;
  let weakCount = 0;

  const claimTokens = tokenSet(`${claim.subject_name} ${claim.claim_text}`);

  const candidates = Array.from(scoreMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24);

  for (const [evId, lexScore] of candidates) {
    const ev = byId.get(evId);
    if (!ev) continue;

    // Skip the exact originating record itself (self-comparison is never verification)
    if (claim.source_record_id && ev.source_table === claim.source_table && ev.source_record_id === claim.source_record_id) {
      const sim = editSimilarity(claim.exact_source_text, ev.exact_excerpt);
      if (sim >= 0.72 || ev.structured_slot?.normalized === claim.structured_slot?.normalized) {
        sameOriginCount++;
        matches.push({
          evidence_id: ev.id,
          source_kind: ev.source_kind,
          source_table: ev.source_table,
          source_record_id: ev.source_record_id,
          source_url: ev.source_url,
          subject_name: ev.subject_name,
          location_context: ev.location_context,
          independence_group: ev.independence_group,
          stance: 'same_origin_echo',
          lexical_score: lexScore,
          edit_similarity: sim,
          excerpt: ev.exact_excerpt,
          slot_comparison: null,
          reason: 'Originating record itself — excluded from independent verification.',
        });
        continue;
      }
    }

    const subjOk = subjectsMatch(claim.subject_name, ev.subject_name, ev.text, claim.registry_id, ev.registry_id, ev.source_kind);
    const evToks = tokenSet(`${ev.subject_name} ${ev.text}`);
    let overlapCount = 0;
    for (const t of claimTokens) if (evToks.has(t)) overlapCount++;
    const overlapRatio = claimTokens.size > 0 ? overlapCount / claimTokens.size : 0;

    // Never compare structured slots or free-text assertions across different subjects (prevents cross-package contamination)
    if (!subjOk) continue;
    if (ev.source_kind === 'evidence_map' && ev.exact_excerpt.startsWith('URL retained in Content Understanding:')) continue;

    const sim = editSimilarity(claim.exact_source_text, ev.exact_excerpt);

    // Same-origin echo check (same capture / same GitHub repo / same URL group)
    if (ev.independence_group === claim.independence_group) {
      sameOriginCount++;
      matches.push({
        evidence_id: ev.id,
        source_kind: ev.source_kind,
        source_table: ev.source_table,
        source_record_id: ev.source_record_id,
        source_url: ev.source_url,
        subject_name: ev.subject_name,
        location_context: ev.location_context,
        independence_group: ev.independence_group,
        stance: 'same_origin_echo',
        lexical_score: lexScore,
        edit_similarity: sim,
        excerpt: ev.exact_excerpt,
        slot_comparison: null,
        reason: `Shares independence group "${ev.independence_group}" with the claim — repetition or same-origin echo never counts as independent corroboration.`,
      });
      if (ev.reliability_note && !uncertainty.includes(ev.reliability_note)) {
        uncertainty.push(ev.reliability_note);
      }
      // Special check: if the SAME repo's manifest contradicts GitHub's SPDX label (e.g. NOASSERTION vs PolyForm-Noncommercial), surface it explicitly!
      if (claim.structured_slot?.slot_kind === 'license' && ev.structured_slot?.slot_kind === 'license' && claim.structured_slot.normalized !== ev.structured_slot.normalized) {
        if (claim.structured_slot.normalized === 'noassertion' || ev.structured_slot.normalized === 'noassertion') {
          uncertainty.push(`Internal license ambiguity within ${ev.independence_group}: "${claim.structured_slot.value}" vs "${ev.structured_slot.value}".`);
        } else {
          uncertainty.push(`Internal license discrepancy within ${ev.independence_group}: "${claim.structured_slot.value}" vs "${ev.structured_slot.value}".`);
        }
      }
      continue;
    }

    // Duplicate evidence suppression (near-identical excerpt across copies)
    const isDup = seenAcceptedExcerpts.some((prev) => editSimilarity(prev.text, ev.exact_excerpt) >= 0.88);
    if (isDup) {
      duplicateCount++;
      matches.push({
        evidence_id: ev.id,
        source_kind: ev.source_kind,
        source_table: ev.source_table,
        source_record_id: ev.source_record_id,
        source_url: ev.source_url,
        subject_name: ev.subject_name,
        location_context: ev.location_context,
        independence_group: ev.independence_group,
        stance: 'duplicate_copy',
        lexical_score: lexScore,
        edit_similarity: sim,
        excerpt: ev.exact_excerpt,
        slot_comparison: null,
        reason: 'Near-duplicate text (>=88% Levenshtein similarity) of an already-counted evidence item — suppressed to prevent inflation.',
      });
      continue;
    }

    // Slot comparison on genuinely independent source
    const slotCmp = compareStructuredSlots(claim.structured_slot, ev.structured_slot, ev.text, claim.claim_type);
    if (slotCmp.stance === 'supporting') {
      supportingGroups.add(ev.independence_group);
      seenAcceptedExcerpts.push({ text: ev.exact_excerpt, group: ev.independence_group });
      matches.push({
        evidence_id: ev.id,
        source_kind: ev.source_kind,
        source_table: ev.source_table,
        source_record_id: ev.source_record_id,
        source_url: ev.source_url,
        subject_name: ev.subject_name,
        location_context: ev.location_context,
        independence_group: ev.independence_group,
        stance: 'supporting',
        lexical_score: lexScore,
        edit_similarity: sim,
        excerpt: ev.exact_excerpt,
        slot_comparison: slotCmp.detail,
        reason: slotCmp.detail || 'Independent structured agreement.',
      });
      continue;
    }

    if (slotCmp.stance === 'contradicting') {
      contradictingGroups.add(ev.independence_group);
      seenAcceptedExcerpts.push({ text: ev.exact_excerpt, group: ev.independence_group });
      matches.push({
        evidence_id: ev.id,
        source_kind: ev.source_kind,
        source_table: ev.source_table,
        source_record_id: ev.source_record_id,
        source_url: ev.source_url,
        subject_name: ev.subject_name,
        location_context: ev.location_context,
        independence_group: ev.independence_group,
        stance: 'contradicting',
        lexical_score: lexScore,
        edit_similarity: sim,
        excerpt: ev.exact_excerpt,
        slot_comparison: slotCmp.detail,
        reason: slotCmp.detail || 'Independent structured contradiction.',
      });
      continue;
    }

    if (slotCmp.stance === 'weak_overlap') {
      weakCount++;
      matches.push({
        evidence_id: ev.id,
        source_kind: ev.source_kind,
        source_table: ev.source_table,
        source_record_id: ev.source_record_id,
        source_url: ev.source_url,
        subject_name: ev.subject_name,
        location_context: ev.location_context,
        independence_group: ev.independence_group,
        stance: 'weak_overlap',
        lexical_score: lexScore,
        edit_similarity: sim,
        excerpt: ev.exact_excerpt,
        slot_comparison: slotCmp.detail,
        reason: slotCmp.detail || 'Ambiguous match; preserved as uncertainty.',
      });
      if (slotCmp.detail) uncertainty.push(slotCmp.detail);
      continue;
    }

    // Free-text cross-source comparison (strict: similarity alone NEVER verifies; require strong subject + token overlap + non-inverted polarity)
    if (subjOk && overlapRatio >= 0.45 && claim.polarity === ev.polarity && ev.source_kind !== 'item') {
      supportingGroups.add(ev.independence_group);
      seenAcceptedExcerpts.push({ text: ev.exact_excerpt, group: ev.independence_group });
      matches.push({
        evidence_id: ev.id,
        source_kind: ev.source_kind,
        source_table: ev.source_table,
        source_record_id: ev.source_record_id,
        source_url: ev.source_url,
        subject_name: ev.subject_name,
        location_context: ev.location_context,
        independence_group: ev.independence_group,
        stance: 'supporting',
        lexical_score: lexScore,
        edit_similarity: sim,
        excerpt: ev.exact_excerpt,
        slot_comparison: null,
        reason: `Independent source (${ev.independence_group}) corroborates subject and ${(overlapRatio * 100).toFixed(0)}% of content terms with consistent polarity (${ev.polarity}).`,
      });
      continue;
    }

    if (subjOk && overlapRatio >= 0.42 && claim.polarity !== ev.polarity && claim.polarity !== 'qualified' && ev.polarity !== 'qualified') {
      contradictingGroups.add(ev.independence_group);
      seenAcceptedExcerpts.push({ text: ev.exact_excerpt, group: ev.independence_group });
      matches.push({
        evidence_id: ev.id,
        source_kind: ev.source_kind,
        source_table: ev.source_table,
        source_record_id: ev.source_record_id,
        source_url: ev.source_url,
        subject_name: ev.subject_name,
        location_context: ev.location_context,
        independence_group: ev.independence_group,
        stance: 'contradicting',
        lexical_score: lexScore,
        edit_similarity: sim,
        excerpt: ev.exact_excerpt,
        slot_comparison: `Polarity inversion (${claim.polarity} vs ${ev.polarity})`,
        reason: `Independent source (${ev.independence_group}) discusses the same terms with opposite polarity (${ev.polarity} vs ${claim.polarity}).`,
      });
      continue;
    }

    weakCount++;
    matches.push({
      evidence_id: ev.id,
      source_kind: ev.source_kind,
      source_table: ev.source_table,
      source_record_id: ev.source_record_id,
      source_url: ev.source_url,
      subject_name: ev.subject_name,
      location_context: ev.location_context,
      independence_group: ev.independence_group,
      stance: 'weak_overlap',
      lexical_score: lexScore,
      edit_similarity: sim,
      excerpt: ev.exact_excerpt,
      slot_comparison: null,
      reason: `Partial topical overlap (${(overlapRatio * 100).toFixed(0)}% terms, same_subject=${subjOk}) — insufficient alone for verification.`,
    });
  }

  // Provenance caveats
  if (claim.provenance?.asr_source) {
    uncertainty.push('Claim originated from automated speech-to-text (ASR) transcript; proper nouns and numbers may be misheard.');
  }
  if (claim.provenance?.derived_summary) {
    uncertainty.push('Claim was extracted from a Stage 1 derived summary rather than raw primary text.');
  }
  if (claim.provenance?.self_authored) {
    uncertainty.push('Claim reflects self-authored metadata from the resource maintainer (not an independent third party).');
  }

  const supN = supportingGroups.size;
  const conN = contradictingGroups.size;
  let verdict: VerificationVerdict;
  let confidence: number;
  let explanation: string;

  if (supN > 0 && conN > 0) {
    verdict = 'mixed';
    confidence = Math.min(0.68, Number((0.45 + 0.08 * Math.min(supN, conN)).toFixed(2)));
    explanation = `Mixed evidence: ${supN} independent source group(s) support this claim while ${conN} independent source group(s) contradict it. Both sides are preserved for review.`;
    reasoning.push(`Conflict detected across independent groups (+${supN} supporting, -${conN} contradicting) → verdict: mixed.`);
  } else if (conN > 0) {
    verdict = 'contradicted';
    confidence = conN >= 2 ? 0.86 : 0.72;
    explanation = `Contradicted by ${conN} independent source group(s) (${Array.from(contradictingGroups).join(', ')}) with 0 independent supporting groups.`;
    reasoning.push(`Found ${conN} independent contradicting group(s) and 0 supporting → verdict: contradicted.`);
    if (conN === 1) uncertainty.push('Only 1 independent contradicting source is present in the local vault.');
  } else if (supN > 0) {
    verdict = 'supported';
    confidence = supN >= 2 ? 0.88 : 0.68;
    explanation = `Supported by ${supN} independent source group(s) (${Array.from(supportingGroups).join(', ')}) with 0 independent contradicting groups.`;
    reasoning.push(`Found ${supN} independent supporting group(s) and 0 contradicting → verdict: supported.`);
    if (supN === 1) uncertainty.push('Supported by only 1 independent external source group so far; confidence capped at 0.68.');
  } else {
    verdict = 'insufficient_evidence';
    confidence = 0.0;
    const exclParts: string[] = [];
    if (sameOriginCount > 0) exclParts.push(`${sameOriginCount} same-origin echo(es) excluded`);
    if (duplicateCount > 0) exclParts.push(`${duplicateCount} duplicate copy/copies suppressed`);
    if (weakCount > 0) exclParts.push(`${weakCount} weak overlap item(s)`);
    explanation = exclParts.length > 0
      ? `Insufficient independent evidence: ${exclParts.join(', ')}. Repetition or self-assertion alone never verifies a claim.`
      : 'Insufficient evidence: no matching independent records were found in the local offline vault.';
    reasoning.push(`0 independent supporting and 0 independent contradicting groups (${sameOriginCount} echoes, ${duplicateCount} duplicates, ${weakCount} weak overlaps) → verdict: insufficient_evidence.`);
    uncertainty.push('No independent corroborating or refuting source exists locally; external web search is outside Stage 3E offline verification.');
  }

  return {
    verdict,
    confidence,
    supporting_groups: supN,
    contradicting_groups: conN,
    same_origin_count: sameOriginCount,
    duplicate_count: duplicateCount,
    insufficient_count: weakCount,
    evidence_matches: matches,
    reasoning_steps: reasoning,
    uncertainty_notes: Array.from(new Set(uncertainty)),
    explanation,
    cache_key: cacheKey,
    cache_expires_at: now + CACHE_TTL_SEC,
    verified_at: now,
    processing_ms: Date.now() - start,
    is_offline_only: true,
  };
}

// ── Stage 3E Live Verification Self-Check Suite (7 deterministic checks) ──

export interface VerifyCheckItem {
  name: string;
  passed: boolean;
  detail: string;
}

export function runStage3EVerificationChecks(stats: {
  integrity: string;
  claims_total: number;
  claims_verified: number;
  claims_dups: number;
  verifications_total: number;
}): { status: 'passed' | 'partial' | 'failed'; checks_passed: number; checks_total: number; checks: VerifyCheckItem[] } {
  const checks: VerifyCheckItem[] = [];

  // 1. compromise claim extraction, polarity, and slot parsing
  const lic = classifyClaimTypeAndSlot('This project is licensed under MIT License.');
  const neg = detectPolarity('This tool does not support offline execution.');
  const ver = classifyClaimTypeAndSlot('Latest release is v1.2.1.');
  const c1 =
    lic.claimType === 'license' &&
    lic.slot?.normalized === 'mit' &&
    neg === 'negative' &&
    ver.claimType === 'version' &&
    ver.slot?.normalized === '1.2.1';
  checks.push({
    name: 'Offline NLP polarity, type & structured slot parsing (compromise)',
    passed: c1,
    detail: `lic=${lic.slot?.normalized}, neg=${neg}, ver=${ver.slot?.normalized}`,
  });

  // 2. MiniSearch offline retrieval & ranking
  const miniCorpus: EvidenceCorpusEntry[] = [
    {
      id: 'e1', source_kind: 'repo_intelligence', source_table: 'repo_intelligence', source_record_id: '1',
      registry_id: null, capture_id: null, subject_name: 'alpha/tool',
      text: 'alpha/tool version is 1.2.1 on GitHub releases', exact_excerpt: 'latest_release_tag: v1.2.1',
      source_url: 'https://github.com/alpha/tool', location_context: 'releases[0]',
      independence_group: 'github:alpha/tool',
      structured_slot: { slot_kind: 'version', key: 'version', value: 'v1.2.1', normalized: '1.2.1' },
      polarity: 'affirmative', reliability_note: null,
    },
    {
      id: 'e2', source_kind: 'resource_research', source_table: 'resource_research', source_record_id: '2',
      registry_id: null, capture_id: null, subject_name: 'tool',
      text: 'tool latest version on PyPI registry is 1.2.1', exact_excerpt: 'Latest version: 1.2.1',
      source_url: 'https://pypi.org/project/tool/', location_context: 'key_facts[0]',
      independence_group: 'registry:pypi.org/tool',
      structured_slot: { slot_kind: 'version', key: 'version', value: '1.2.1', normalized: '1.2.1' },
      polarity: 'affirmative', reliability_note: null,
    },
  ];
  const idx = buildMiniSearchIndex(miniCorpus);
  const hits = idx.search('alpha tool version');
  checks.push({
    name: 'MiniSearch offline BM25/TF-IDF evidence retrieval',
    passed: hits.length === 2,
    detail: `indexed=2, hits=${hits.length}`,
  });

  // 3. Anti-repetition & duplicate suppression (5 repeated copies MUST stay insufficient_evidence!)
  const echoCorpus: EvidenceCorpusEntry[] = Array.from({ length: 5 }, (_, i) => ({
    id: `echo:${i}`, source_kind: 'content_understanding', source_table: 'content_understanding', source_record_id: String(i + 1),
    registry_id: null, capture_id: 99, subject_name: 'EchoTool',
    text: 'EchoTool runs completely offline with zero setup required.',
    exact_excerpt: 'EchoTool runs completely offline with zero setup required.',
    source_url: 'https://example.org/echotool', location_context: `copy_${i}`,
    independence_group: i < 3 ? 'domain:example.org' : `domain:mirror${i}.org`,
    structured_slot: { slot_kind: 'boolean_feature', key: 'local_offline', value: 'true', normalized: 'local_offline:true' },
    polarity: 'affirmative', reliability_note: null,
  }));
  // Make the 2 "mirror" entries verbatim duplicates of the first accepted excerpt so Levenshtein catches them
  const dupRes = verifyClaimAgainstCorpus(
    {
      registry_id: null,
      subject_name: 'EchoTool',
      claim_text: 'EchoTool runs completely offline with zero setup required.',
      exact_source_text: 'EchoTool runs completely offline with zero setup required.',
      claim_type: 'capability',
      polarity: 'affirmative',
      source_table: 'manual',
      source_record_id: 'self',
      independence_group: 'domain:example.org',
      structured_slot: { slot_kind: 'boolean_feature', key: 'local_offline', value: 'true', normalized: 'local_offline:true' },
      provenance: {},
    },
    echoCorpus,
  );
  // mirror3 counts as 1 independent group, mirror4 is suppressed as duplicate_copy -> NOT 2!
  const dupTest = dupRes.same_origin_count === 3 && dupRes.duplicate_count === 1 && dupRes.supporting_groups === 1;
  checks.push({
    name: 'Anti-echo & duplicate suppression (fastest-levenshtein + independence groups)',
    passed: dupTest,
    detail: `echoes=${dupRes.same_origin_count}, dups=${dupRes.duplicate_count}, sup_groups=${dupRes.supporting_groups}`,
  });

  // 4. Genuine cross-source corroboration vs self-assertion alone
  const selfOnlyRes = verifyClaimAgainstCorpus(
    {
      registry_id: null,
      subject_name: 'alpha/tool',
      claim_text: 'alpha/tool version is 1.2.1.',
      exact_source_text: 'version: 1.2.1',
      claim_type: 'version',
      polarity: 'affirmative',
      source_table: 'repo_intelligence',
      source_record_id: '1',
      independence_group: 'github:alpha/tool',
      structured_slot: { slot_kind: 'version', key: 'version', value: '1.2.1', normalized: '1.2.1' },
      provenance: {},
    },
    [miniCorpus[0]],
  );
  const crossRes = verifyClaimAgainstCorpus(
    {
      registry_id: null,
      subject_name: 'alpha/tool',
      claim_text: 'alpha/tool version is 1.2.1.',
      exact_source_text: 'version: 1.2.1',
      claim_type: 'version',
      polarity: 'affirmative',
      source_table: 'repo_intelligence',
      source_record_id: '1',
      independence_group: 'github:alpha/tool',
      structured_slot: { slot_kind: 'version', key: 'version', value: '1.2.1', normalized: '1.2.1' },
      provenance: {},
    },
    miniCorpus,
  );
  checks.push({
    name: 'Cross-source corroboration vs self-assertion guard',
    passed: selfOnlyRes.verdict === 'insufficient_evidence' && crossRes.verdict === 'supported' && crossRes.supporting_groups === 1,
    detail: `self_only=${selfOnlyRes.verdict}, cross_registry=${crossRes.verdict} (groups=${crossRes.supporting_groups})`,
  });

  // 5. Contradiction & mixed detection (license conflict)
  const mixedCorpus: EvidenceCorpusEntry[] = [
    {
      id: 'm1', source_kind: 'resource_research', source_table: 'resource_research', source_record_id: '1',
      registry_id: null, capture_id: null, subject_name: 'SampleLib',
      text: 'SampleLib license is MIT', exact_excerpt: 'License: MIT',
      source_url: 'https://npmjs.com/package/samplelib', location_context: 'npm_registry',
      independence_group: 'registry:npmjs.org/samplelib',
      structured_slot: { slot_kind: 'license', key: 'license', value: 'MIT', normalized: 'mit' },
      polarity: 'affirmative', reliability_note: null,
    },
    {
      id: 'm2', source_kind: 'repo_intelligence', source_table: 'repo_intelligence', source_record_id: '2',
      registry_id: null, capture_id: null, subject_name: 'SampleLib',
      text: 'SampleLib license is PolyForm-Noncommercial-1.0.0', exact_excerpt: 'license: PolyForm-Noncommercial-1.0.0',
      source_url: 'https://github.com/org/samplelib', location_context: 'manifest:pyproject.toml',
      independence_group: 'github:org/samplelib',
      structured_slot: { slot_kind: 'license', key: 'license', value: 'PolyForm-Noncommercial-1.0.0', normalized: 'polyform-noncommercial' },
      polarity: 'affirmative', reliability_note: null,
    },
  ];
  const mixedRes = verifyClaimAgainstCorpus(
    {
      registry_id: null,
      subject_name: 'SampleLib',
      claim_text: 'SampleLib is MIT licensed.',
      exact_source_text: 'SampleLib is MIT licensed.',
      claim_type: 'license',
      polarity: 'affirmative',
      source_table: 'manual',
      source_record_id: 'm',
      independence_group: 'manual:sample',
      structured_slot: { slot_kind: 'license', key: 'license', value: 'MIT', normalized: 'mit' },
      provenance: {},
    },
    mixedCorpus,
  );
  checks.push({
    name: 'Conflicting evidence yields mixed verdict preserving both sides',
    passed: mixedRes.verdict === 'mixed' && mixedRes.supporting_groups === 1 && mixedRes.contradicting_groups === 1,
    detail: `verdict=${mixedRes.verdict}, +${mixedRes.supporting_groups}/-${mixedRes.contradicting_groups}`,
  });

  // 6. Missing source & unsafe URL guard
  const emptyRes = verifyClaimAgainstCorpus(
    {
      registry_id: null,
      subject_name: 'GhostApp',
      claim_text: 'GhostApp supports quantum encryption.',
      exact_source_text: 'GhostApp supports quantum encryption.',
      claim_type: 'capability',
      polarity: 'affirmative',
      source_table: 'manual',
      source_record_id: 'g',
      independence_group: 'manual:ghost',
      structured_slot: null,
      provenance: {},
    },
    [],
  );
  const badScheme = normalizeSafeUrl('javascript:alert(1)');
  checks.push({
    name: 'Missing-source fallback & unsafe URL scheme rejection',
    passed: emptyRes.verdict === 'insufficient_evidence' && badScheme === null,
    detail: `empty_corpus=${emptyRes.verdict}, js_url_blocked=${badScheme === null}`,
  });

  // 7. SQLite persistence, dedup & integrity
  checks.push({
    name: 'SQLite Stage 3E persistence, zero duplicates & integrity',
    passed: stats.integrity === 'ok' && stats.claims_dups === 0 && stats.claims_total > 0,
    detail: `integrity=${stats.integrity}, claims=${stats.claims_total}, verified=${stats.claims_verified}, runs=${stats.verifications_total}, dups=${stats.claims_dups}`,
  });

  const passed = checks.filter((c) => c.passed).length;
  return {
    status: passed === checks.length ? 'passed' : passed > 0 ? 'partial' : 'failed',
    checks_passed: passed,
    checks_total: checks.length,
    checks,
  };
}
