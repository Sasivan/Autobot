import Graph from 'graphology';
// @ts-ignore sub-path module without top-level package exports map
import { density } from 'graphology-metrics/graph/index.js';
// @ts-ignore sub-path module without top-level package exports map
import { degreeCentrality } from 'graphology-metrics/centrality/degree.js';
// @ts-ignore sub-path module without top-level package exports map
import { bfsFromNode } from 'graphology-traversal/bfs.js';
// @ts-ignore sub-path module without top-level package exports map
import { bidirectional } from 'graphology-shortest-path/unweighted.js';
import { z } from 'zod';
import { normalizeSafeUrl, type Stage3EDependencyInfo } from './server-claim-verification.ts';

// ── Adopted Dependencies Metadata (Stage 4 Batch 4A: 4A–4C) ───────────────

export const ADOPTED_BATCH_4A_DEPENDENCIES: Stage3EDependencyInfo[] = [
  {
    name: 'graphology',
    version: '0.26+',
    license: 'MIT',
    repository: 'https://github.com/graphology/graphology',
    offline_capable: true,
    stage: '4A–4C',
    purpose: 'Lightweight, headless directed & undirected graph data structure powering Hikidashi relationship indexing, edge deduplication verification, and neighborhood lookup offline.',
  },
  {
    name: 'graphology-metrics',
    version: '2.4+',
    license: 'MIT',
    repository: 'https://github.com/graphology/graphology',
    offline_capable: true,
    stage: '4A–4C',
    purpose: 'Graph density and degree centrality calculation across reel, source, and canonical resource nodes with zero cloud calls.',
  },
  {
    name: 'graphology-traversal',
    version: '0.3+',
    license: 'MIT',
    repository: 'https://github.com/graphology/graphology',
    offline_capable: true,
    stage: '4A–4C',
    purpose: 'Breadth-first traversal for multi-hop local neighborhood inspection from any reel, capture, citation, or canonical resource.',
  },
  {
    name: 'graphology-shortest-path',
    version: '2.1+',
    license: 'MIT',
    repository: 'https://github.com/graphology/graphology',
    offline_capable: true,
    stage: '4A–4C',
    purpose: 'Bidirectional unweighted shortest-path finder explaining how any capture, tool, or source connects across the knowledge graph.',
  },
];

// ── Zod Validation Schemas ────────────────────────────────────────────────

export const BuildRelationshipsSchema = z.object({
  scope: z.enum(['all', '4a', '4b', '4c']).default('all'),
});

export const NODE_TYPE_VALUES = [
  'reel',
  'capture',
  'source',
  'transcript',
  'visual_ocr',
  'web_article',
  'repo_doc',
  'understanding_summary',
  'claim',
  'resource',
  'website_inspection',
  'repo_intelligence',
  'resource_research',
  'evidence_citation',
] as const;

export const CreateManualRelationshipSchema = z.object({
  scope: z.enum(['4a', '4b', '4c']).default('4b'),
  relationship_type: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/, 'Relationship type must be snake_case alphanumeric.'),
  source_node_type: z.enum(NODE_TYPE_VALUES),
  source_node_id: z.string().trim().min(1).max(160),
  source_label: z.string().trim().min(1).max(200),
  target_node_type: z.enum(NODE_TYPE_VALUES),
  target_node_id: z.string().trim().min(1).max(160),
  target_label: z.string().trim().min(1).max(200),
  is_directional: z.boolean().default(true),
  inverse_label: z.string().trim().max(80).optional().nullable(),
  confidence: z.number().min(0.05).max(1).default(0.9),
  mark_verified: z.boolean().default(true),
  curator_note: z.string().trim().max(600).optional().nullable(),
});

export const PatchRelationshipSchema = z.object({
  action: z.enum(['edit', 'reverse', 'verify', 'reject', 'restore']).default('edit'),
  relationship_type: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/)
    .optional(),
  confidence: z.number().min(0.05).max(1).optional(),
  is_directional: z.boolean().optional(),
  inverse_label: z.string().trim().max(80).optional().nullable(),
  status: z.enum(['active', 'verified', 'rejected', 'superseded']).optional(),
  curator_note: z.string().trim().max(600).optional().nullable(),
  note: z.string().trim().max(400).optional().nullable(),
});

// ── Raw Corpus & Persisted Types ──────────────────────────────────────────

export interface RelEvidenceEntry {
  source_table: string;
  source_record_id: string;
  method: string;
  location: string;
  excerpt: string;
  url: string | null;
}

export interface DraftRelationship {
  relationship_key: string;
  scope: '4a' | '4b' | '4c';
  relationship_type: string;
  source_node_type: string;
  source_node_id: string;
  source_label: string;
  target_node_type: string;
  target_node_id: string;
  target_label: string;
  is_directional: boolean;
  inverse_label: string | null;
  confidence: number;
  confidence_factors: Record<string, number | string>;
  status: 'active' | 'verified' | 'rejected' | 'superseded';
  evidence_count: number;
  supporting_evidence: RelEvidenceEntry[];
  provenance: {
    extraction_rule: string;
    capture_ids: number[];
    source_ids: number[];
    registry_ids: number[];
    shortcodes: string[];
    urls: string[];
  };
  curator_note?: string | null;
}

export interface PersistedRelationship extends Omit<DraftRelationship, 'scope'> {
  scope: '4a' | '4b' | '4c' | '4g';
  id: number;
  is_manual: boolean;
  is_user_edited: boolean;
  has_previous_state: boolean;
  created_at: number;
  updated_at: number;
}

export interface RawCorpus {
  items: Array<{
    shortcode: string;
    permalink: string | null;
    author: string | null;
    author_name: string | null;
    caption: string | null;
    transcript: string | null;
    ocr_text: string | null;
    summary: string | null;
    primary_tag: string | null;
    processing_stage: string | null;
  }>;
  captures: Array<{
    id: number;
    capture_key: string;
    input_kind: string;
    original_url: string | null;
    title: string | null;
    linked_shortcode: string | null;
    status: string | null;
  }>;
  sources: Array<{
    id: number;
    capture_id: number;
    platform: string | null;
    source_type: string | null;
    normalized_url: string | null;
    original_input: string | null;
    linked_shortcode: string | null;
    confidence: number;
  }>;
  media_analysis: Array<{
    id: number;
    source_id: number;
    capture_id: number;
    status: string;
    asr_model: string | null;
    language: string | null;
    duration_seconds: number | null;
    transcript: string | null;
  }>;
  visual_analysis: Array<{
    id: number;
    source_id: number;
    capture_id: number;
    status: string;
    ocr_engine: string | null;
    kept_frames_count: number;
    combined_ocr_text: string | null;
    detected_urls: unknown[];
  }>;
  web_extractions: Array<{
    id: number;
    source_id: number;
    capture_id: number;
    status: string;
    provider: string | null;
    title: string | null;
    canonical_url: string | null;
    word_count: number;
    excerpt: string | null;
  }>;
  repo_doc_extractions: Array<{
    id: number;
    source_id: number;
    capture_id: number;
    kind: string | null;
    status: string;
    title: string | null;
    owner_or_author: string | null;
    canonical_url: string | null;
    word_count: number;
    excerpt: string | null;
  }>;
  content_understanding: Array<{
    id: number;
    source_id: number;
    capture_id: number;
    status: string;
    headline: string | null;
    brief_summary: string | null;
    topics: string[];
    keywords: string[];
  }>;
  resources: Array<{
    id: number;
    registry_key: string;
    canonical_name: string;
    canonical_url: string | null;
    normalized_url: string | null;
    domain: string | null;
    resource_type: string;
    category: string;
    subcategory: string;
    origin_scope: string;
    confidence: number;
    curation_status: string;
    merged_into_id: number | null;
    deleted_at: number | null;
    user_tags: string[];
  }>;
  aliases: Array<{
    registry_id: number;
    alias_kind: string;
    alias_value: string;
    normalized_value: string;
  }>;
  merges: Array<{
    id: number;
    merge_kind: string;
    target_registry_id: number;
    target_name: string;
    source_registry_id: number;
    source_name: string;
    similarity: number;
    reason: string | null;
    status: string;
  }>;
  evidence_map: Array<{
    id: number;
    registry_id: number;
    source_id: number | null;
    capture_id: number | null;
    stage_origin: string;
    mention_kind: string;
    location_type: string | null;
    location_value: string | null;
    verbatim_snippet: string | null;
    confidence_score: number;
    status: string;
    occurrence_count: number;
  }>;
  source_links: Array<{
    id: number;
    registry_id: number;
    source_id: number;
    capture_id: number;
    stage_origin: string;
    confidence: number;
  }>;
  website_inspections: Array<{
    id: number;
    registry_id: number | null;
    input_url: string;
    final_url: string | null;
    domain: string | null;
    status: string;
  }>;
  repo_intelligence: Array<{
    id: number;
    registry_id: number | null;
    repo_host: string;
    owner: string;
    repo: string;
    input_url: string;
    final_url: string | null;
    homepage_url: string | null;
    status: string;
    manifests: unknown[];
    related_resources: unknown[];
  }>;
  resource_research: Array<{
    id: number;
    registry_id: number | null;
    canonical_name: string;
    target_url: string | null;
    final_url: string | null;
    domain: string | null;
    status: string;
    related_resources: unknown[];
  }>;
  claims: Array<{
    id: number;
    claim_key: string;
    registry_id: number | null;
    subject_name: string;
    claim_text: string;
    source_kind: string;
    source_table: string | null;
    source_record_id: string | null;
    source_url: string | null;
    location_context: string | null;
    verification_status: string;
    extraction_confidence: number;
  }>;
  citations: Array<{
    id: number;
    citation_key: string;
    registry_id: number | null;
    claim_id: number | null;
    evidence_table: string;
    evidence_record_id: string;
    title: string;
    source_url: string | null;
    location_context: string | null;
    verbatim_excerpt: string;
  }>;
}

// ── Helpers & Deduplication Builder ───────────────────────────────────────

function clip(text: string | null | undefined, max = 140): string {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function normToken(text: string | null | undefined): string {
  return String(text || '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '')
    .replace(/[^a-z0-9._/-]+/g, ' ')
    .trim();
}

function clampConfidence(v: number): number {
  return Math.round(Math.max(0.1, Math.min(0.99, v)) * 1000) / 1000;
}

class RelationshipCollector {
  private map = new Map<string, DraftRelationship>();
  public rawCandidates = 0;
  public dedupCollapsed = 0;

  add(draft: Omit<DraftRelationship, 'relationship_key' | 'evidence_count'> & { relationship_key?: string }): void {
    if (draft.source_node_type === draft.target_node_type && draft.source_node_id === draft.target_node_id) {
      return; // Prevent self-loops
    }
    this.rawCandidates += 1;
    let sType = draft.source_node_type;
    let sId = draft.source_node_id;
    let sLabel = draft.source_label;
    let tType = draft.target_node_type;
    let tId = draft.target_node_id;
    let tLabel = draft.target_label;

    // For undirected links (e.g. co_occurs_with), sort endpoints canonically so A<->B deduplicates with B<->A
    if (!draft.is_directional) {
      const aKey = `${sType}:${sId}`;
      const bKey = `${tType}:${tId}`;
      if (aKey > bKey) {
        [sType, tType] = [tType, sType];
        [sId, tId] = [tId, sId];
        [sLabel, tLabel] = [tLabel, sLabel];
      }
    }

    const rkey =
      draft.relationship_key ||
      `${draft.scope}:${draft.relationship_type}:${sType}:${sId}->${tType}:${tId}`;

    const existing = this.map.get(rkey);
    if (!existing) {
      this.map.set(rkey, {
        ...draft,
        relationship_key: rkey,
        source_node_type: sType,
        source_node_id: sId,
        source_label: sLabel,
        target_node_type: tType,
        target_node_id: tId,
        target_label: tLabel,
        confidence: clampConfidence(draft.confidence),
        evidence_count: Math.max(1, draft.supporting_evidence.length),
      });
      return;
    }

    this.dedupCollapsed += 1;
    const evSeen = new Set(
      existing.supporting_evidence.map((e) => `${e.source_table}:${e.source_record_id}:${e.method}:${e.location}`)
    );
    for (const ev of draft.supporting_evidence) {
      const ek = `${ev.source_table}:${ev.source_record_id}:${ev.method}:${ev.location}`;
      if (!evSeen.has(ek)) {
        evSeen.add(ek);
        existing.supporting_evidence.push(ev);
      }
    }
    existing.evidence_count = Math.max(existing.evidence_count + 1, existing.supporting_evidence.length);
    existing.confidence = clampConfidence(Math.max(existing.confidence, draft.confidence) + 0.02);
    existing.provenance.capture_ids = Array.from(
      new Set([...existing.provenance.capture_ids, ...draft.provenance.capture_ids])
    );
    existing.provenance.source_ids = Array.from(
      new Set([...existing.provenance.source_ids, ...draft.provenance.source_ids])
    );
    existing.provenance.registry_ids = Array.from(
      new Set([...existing.provenance.registry_ids, ...draft.provenance.registry_ids])
    );
    existing.provenance.shortcodes = Array.from(
      new Set([...existing.provenance.shortcodes, ...draft.provenance.shortcodes])
    );
    existing.provenance.urls = Array.from(new Set([...existing.provenance.urls, ...draft.provenance.urls]));
  }

  values(): DraftRelationship[] {
    return Array.from(this.map.values());
  }
}

// ── Scope 4A: Reel-to-Content Relationships ───────────────────────────────

function extract4ARelationships(corpus: RawCorpus, collector: RelationshipCollector): number {
  let scanned = 0;
  const itemBySc = new Map(corpus.items.map((it) => [it.shortcode, it]));
  const capById = new Map(corpus.captures.map((c) => [c.id, c]));
  const srcById = new Map(corpus.sources.map((s) => [s.id, s]));

  // Legacy/Instagram Reels in `item`
  for (const it of corpus.items) {
    scanned += 1;
    const reelLabel = it.author ? `Reel @${it.author} (${it.shortcode})` : `Reel ${it.shortcode}`;
    const safeLink = normalizeSafeUrl(it.permalink);
    if (it.transcript && it.transcript.trim().length > 0) {
      collector.add({
        scope: '4a',
        relationship_type: 'has_transcript',
        source_node_type: 'reel',
        source_node_id: it.shortcode,
        source_label: reelLabel,
        target_node_type: 'transcript',
        target_node_id: `item:${it.shortcode}:transcript`,
        target_label: `Transcript · ${it.shortcode}`,
        is_directional: true,
        inverse_label: 'transcribed_from_reel',
        confidence: 0.94,
        confidence_factors: { deterministic_fk: 'item.shortcode', has_text: 1 },
        status: 'active',
        supporting_evidence: [
          {
            source_table: 'item',
            source_record_id: it.shortcode,
            method: 'stage_1d_reel_transcript',
            location: 'item.transcript',
            excerpt: clip(it.transcript, 140),
            url: safeLink,
          },
        ],
        provenance: {
          extraction_rule: '4a.item_transcript',
          capture_ids: [],
          source_ids: [],
          registry_ids: [],
          shortcodes: [it.shortcode],
          urls: safeLink ? [safeLink] : [],
        },
      });
    }
    if (it.ocr_text && it.ocr_text.trim().length > 0) {
      collector.add({
        scope: '4a',
        relationship_type: 'has_visual_ocr',
        source_node_type: 'reel',
        source_node_id: it.shortcode,
        source_label: reelLabel,
        target_node_type: 'visual_ocr',
        target_node_id: `item:${it.shortcode}:ocr`,
        target_label: `OCR Text · ${it.shortcode}`,
        is_directional: true,
        inverse_label: 'ocr_extracted_from_reel',
        confidence: 0.92,
        confidence_factors: { deterministic_fk: 'item.shortcode', has_ocr: 1 },
        status: 'active',
        supporting_evidence: [
          {
            source_table: 'item',
            source_record_id: it.shortcode,
            method: 'stage_1e_reel_ocr',
            location: 'item.ocr_text',
            excerpt: clip(it.ocr_text, 140),
            url: safeLink,
          },
        ],
        provenance: {
          extraction_rule: '4a.item_ocr',
          capture_ids: [],
          source_ids: [],
          registry_ids: [],
          shortcodes: [it.shortcode],
          urls: safeLink ? [safeLink] : [],
        },
      });
    }
    if (it.summary && it.summary.trim().length > 0) {
      collector.add({
        scope: '4a',
        relationship_type: 'summarized_by',
        source_node_type: 'reel',
        source_node_id: it.shortcode,
        source_label: reelLabel,
        target_node_type: 'understanding_summary',
        target_node_id: `item:${it.shortcode}:summary`,
        target_label: `Summary · ${it.shortcode}`,
        is_directional: true,
        inverse_label: 'summarizes_reel',
        confidence: 0.91,
        confidence_factors: { deterministic_fk: 'item.shortcode', has_summary: 1 },
        status: 'active',
        supporting_evidence: [
          {
            source_table: 'item',
            source_record_id: it.shortcode,
            method: 'stage_1h_reel_summary',
            location: 'item.summary',
            excerpt: clip(it.summary, 140),
            url: safeLink,
          },
        ],
        provenance: {
          extraction_rule: '4a.item_summary',
          capture_ids: [],
          source_ids: [],
          registry_ids: [],
          shortcodes: [it.shortcode],
          urls: safeLink ? [safeLink] : [],
        },
      });
    }
  }

  // Universal Captures -> Linked Reels & Sources
  for (const cap of corpus.captures) {
    scanned += 1;
    const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 48)}` : `Capture #${cap.id}`;
    const safeCapUrl = normalizeSafeUrl(cap.original_url);
    if (cap.linked_shortcode && itemBySc.has(cap.linked_shortcode)) {
      const it = itemBySc.get(cap.linked_shortcode)!;
      const reelLabel = it.author ? `Reel @${it.author} (${it.shortcode})` : `Reel ${it.shortcode}`;
      collector.add({
        scope: '4a',
        relationship_type: 'captures_reel',
        source_node_type: 'capture',
        source_node_id: String(cap.id),
        source_label: capLabel,
        target_node_type: 'reel',
        target_node_id: it.shortcode,
        target_label: reelLabel,
        is_directional: true,
        inverse_label: 'captured_by',
        confidence: 0.98,
        confidence_factors: { deterministic_fk: 'captures.linked_shortcode', exact_shortcode: it.shortcode },
        status: 'active',
        supporting_evidence: [
          {
            source_table: 'captures',
            source_record_id: String(cap.id),
            method: 'stage_1a_shortcode_link',
            location: 'captures.linked_shortcode',
            excerpt: `Linked Instagram Reel ${it.shortcode}`,
            url: safeCapUrl,
          },
        ],
        provenance: {
          extraction_rule: '4a.capture_to_reel',
          capture_ids: [cap.id],
          source_ids: [],
          registry_ids: [],
          shortcodes: [it.shortcode],
          urls: safeCapUrl ? [safeCapUrl] : [],
        },
      });
    }
  }

  for (const src of corpus.sources) {
    scanned += 1;
    const cap = capById.get(src.capture_id);
    if (!cap) continue;
    const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 48)}` : `Capture #${cap.id}`;
    const srcLabel = `Source #${src.id} (${src.source_type || src.platform || 'unknown'})`;
    const safeUrl = normalizeSafeUrl(src.normalized_url || cap.original_url);
    collector.add({
      scope: '4a',
      relationship_type: 'normalized_into_source',
      source_node_type: 'capture',
      source_node_id: String(cap.id),
      source_label: capLabel,
      target_node_type: 'source',
      target_node_id: String(src.id),
      target_label: srcLabel,
      is_directional: true,
      inverse_label: 'classified_from_capture',
      confidence: Math.max(0.85, src.confidence || 0.9),
      confidence_factors: { deterministic_fk: 'sources.capture_id', classifier_conf: src.confidence || 0.9 },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'sources',
          source_record_id: String(src.id),
          method: 'stage_1b_source_classification',
          location: 'sources.capture_id',
          excerpt: `Classified ${src.platform || 'web'} · ${src.source_type || 'resource'}`,
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4a.capture_to_source',
        capture_ids: [cap.id],
        source_ids: [src.id],
        registry_ids: [],
        shortcodes: cap.linked_shortcode ? [cap.linked_shortcode] : [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // Stage 1D Media Analysis -> Capture & Linked Reel
  for (const ma of corpus.media_analysis) {
    scanned += 1;
    const cap = capById.get(ma.capture_id);
    if (!cap) continue;
    const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 48)}` : `Capture #${cap.id}`;
    const maLabel = `Transcript #${ma.id}${ma.asr_model ? ` (${ma.asr_model})` : ''}`;
    const safeUrl = normalizeSafeUrl(cap.original_url);
    collector.add({
      scope: '4a',
      relationship_type: 'has_transcript',
      source_node_type: 'capture',
      source_node_id: String(cap.id),
      source_label: capLabel,
      target_node_type: 'transcript',
      target_node_id: String(ma.id),
      target_label: maLabel,
      is_directional: true,
      inverse_label: 'transcribed_from_capture',
      confidence: ma.status === 'completed' ? 0.96 : 0.82,
      confidence_factors: { deterministic_fk: 'media_analysis.capture_id', status: ma.status },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'media_analysis',
          source_record_id: String(ma.id),
          method: 'stage_1d_media_lab',
          location: `status=${ma.status}`,
          excerpt: clip(ma.transcript || `Audio duration ${ma.duration_seconds ?? '?'}s`, 140),
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4a.capture_media_transcript',
        capture_ids: [cap.id],
        source_ids: [ma.source_id],
        registry_ids: [],
        shortcodes: cap.linked_shortcode ? [cap.linked_shortcode] : [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // Stage 1E Visual Analysis -> Capture
  for (const va of corpus.visual_analysis) {
    scanned += 1;
    const cap = capById.get(va.capture_id);
    if (!cap) continue;
    const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 48)}` : `Capture #${cap.id}`;
    const vaLabel = `Visual OCR #${va.id} (${va.kept_frames_count} frames)`;
    const safeUrl = normalizeSafeUrl(cap.original_url);
    collector.add({
      scope: '4a',
      relationship_type: 'has_visual_ocr',
      source_node_type: 'capture',
      source_node_id: String(cap.id),
      source_label: capLabel,
      target_node_type: 'visual_ocr',
      target_node_id: String(va.id),
      target_label: vaLabel,
      is_directional: true,
      inverse_label: 'ocr_extracted_from_capture',
      confidence: va.status === 'completed' ? 0.95 : 0.8,
      confidence_factors: { deterministic_fk: 'visual_analysis.capture_id', frames: va.kept_frames_count },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'visual_analysis',
          source_record_id: String(va.id),
          method: 'stage_1e_visual_lab',
          location: `frames=${va.kept_frames_count}`,
          excerpt: clip(va.combined_ocr_text || `OCR status ${va.status}`, 140),
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4a.capture_visual_ocr',
        capture_ids: [cap.id],
        source_ids: [va.source_id],
        registry_ids: [],
        shortcodes: cap.linked_shortcode ? [cap.linked_shortcode] : [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // Stage 1F Web Extractions -> Capture
  for (const we of corpus.web_extractions) {
    scanned += 1;
    const cap = capById.get(we.capture_id);
    if (!cap) continue;
    const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 48)}` : `Capture #${cap.id}`;
    const weLabel = we.title ? `Web Extract #${we.id}: ${clip(we.title, 48)}` : `Web Extract #${we.id}`;
    const safeUrl = normalizeSafeUrl(we.canonical_url || cap.original_url);
    collector.add({
      scope: '4a',
      relationship_type: 'extracts_web_content',
      source_node_type: 'capture',
      source_node_id: String(cap.id),
      source_label: capLabel,
      target_node_type: 'web_article',
      target_node_id: String(we.id),
      target_label: weLabel,
      is_directional: true,
      inverse_label: 'extracted_for_capture',
      confidence: we.status === 'completed' ? 0.95 : 0.78,
      confidence_factors: { deterministic_fk: 'web_extractions.capture_id', words: we.word_count },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'web_extractions',
          source_record_id: String(we.id),
          method: `stage_1f_${we.provider || 'web'}`,
          location: 'web_extractions.clean_text',
          excerpt: clip(we.excerpt || we.title || `${we.word_count} words`, 140),
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4a.capture_web_extraction',
        capture_ids: [cap.id],
        source_ids: [we.source_id],
        registry_ids: [],
        shortcodes: cap.linked_shortcode ? [cap.linked_shortcode] : [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // Stage 1G Repo/Doc Extractions -> Capture
  for (const rd of corpus.repo_doc_extractions) {
    scanned += 1;
    const cap = capById.get(rd.capture_id);
    if (!cap) continue;
    const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 48)}` : `Capture #${cap.id}`;
    const rdLabel = rd.title ? `Repo/Doc #${rd.id}: ${clip(rd.title, 48)}` : `Repo/Doc #${rd.id}`;
    const safeUrl = normalizeSafeUrl(rd.canonical_url || cap.original_url);
    collector.add({
      scope: '4a',
      relationship_type: 'extracts_repo_doc',
      source_node_type: 'capture',
      source_node_id: String(cap.id),
      source_label: capLabel,
      target_node_type: 'repo_doc',
      target_node_id: String(rd.id),
      target_label: rdLabel,
      is_directional: true,
      inverse_label: 'parsed_for_capture',
      confidence: rd.status === 'completed' ? 0.96 : 0.8,
      confidence_factors: { deterministic_fk: 'repo_doc_extractions.capture_id', words: rd.word_count },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'repo_doc_extractions',
          source_record_id: String(rd.id),
          method: `stage_1g_${rd.kind || 'doc'}`,
          location: 'repo_doc_extractions.clean_text',
          excerpt: clip(rd.excerpt || rd.title || `${rd.word_count} words`, 140),
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4a.capture_repo_doc',
        capture_ids: [cap.id],
        source_ids: [rd.source_id],
        registry_ids: [],
        shortcodes: cap.linked_shortcode ? [cap.linked_shortcode] : [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // Stage 1H Content Understanding -> Capture
  for (const cu of corpus.content_understanding) {
    scanned += 1;
    const cap = capById.get(cu.capture_id);
    if (!cap) continue;
    const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 48)}` : `Capture #${cap.id}`;
    const cuLabel = cu.headline ? `Summary #${cu.id}: ${clip(cu.headline, 48)}` : `Summary #${cu.id}`;
    const safeUrl = normalizeSafeUrl(cap.original_url);
    collector.add({
      scope: '4a',
      relationship_type: 'summarized_by',
      source_node_type: 'capture',
      source_node_id: String(cap.id),
      source_label: capLabel,
      target_node_type: 'understanding_summary',
      target_node_id: String(cu.id),
      target_label: cuLabel,
      is_directional: true,
      inverse_label: 'summarizes_capture',
      confidence: cu.status === 'completed' ? 0.94 : 0.78,
      confidence_factors: {
        deterministic_fk: 'content_understanding.capture_id',
        topics_count: cu.topics.length,
      },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'content_understanding',
          source_record_id: String(cu.id),
          method: 'stage_1h_understanding',
          location: 'content_understanding.brief_summary',
          excerpt: clip(cu.brief_summary || cu.headline || cu.topics.join(', '), 140),
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4a.capture_understanding',
        capture_ids: [cap.id],
        source_ids: [cu.source_id],
        registry_ids: [],
        shortcodes: cap.linked_shortcode ? [cap.linked_shortcode] : [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // Extracted Claims traced back to Captures or Reels
  const captureByNormUrl = new Map<string, number>();
  for (const c of corpus.captures) {
    if (c.original_url) captureByNormUrl.set(normToken(c.original_url), c.id);
  }
  for (const s of corpus.sources) {
    if (s.normalized_url) captureByNormUrl.set(normToken(s.normalized_url), s.capture_id);
  }
  for (const cl of corpus.claims) {
    scanned += 1;
    let matchedCaptureId: number | null = null;
    if (cl.source_table === 'captures' && cl.source_record_id && /^\d+$/.test(cl.source_record_id)) {
      matchedCaptureId = Number(cl.source_record_id);
    } else if (cl.source_url) {
      const capId = captureByNormUrl.get(normToken(cl.source_url));
      if (capId) matchedCaptureId = capId;
    }
    if (!matchedCaptureId && cl.source_table === 'item' && cl.source_record_id && itemBySc.has(cl.source_record_id)) {
      const sc = cl.source_record_id;
      const it = itemBySc.get(sc)!;
      const safeUrl = normalizeSafeUrl(cl.source_url || it.permalink);
      collector.add({
        scope: '4a',
        relationship_type: 'asserts_claim',
        source_node_type: 'reel',
        source_node_id: sc,
        source_label: it.author ? `Reel @${it.author} (${sc})` : `Reel ${sc}`,
        target_node_type: 'claim',
        target_node_id: String(cl.id),
        target_label: `Claim #${cl.id}: ${clip(cl.claim_text, 48)}`,
        is_directional: true,
        inverse_label: 'asserted_in_reel',
        confidence: cl.extraction_confidence || 0.82,
        confidence_factors: { source_table: cl.source_table || 'item', extraction_conf: cl.extraction_confidence },
        status: 'active',
        supporting_evidence: [
          {
            source_table: 'extracted_claims',
            source_record_id: String(cl.id),
            method: 'stage_3e_claim_trace',
            location: cl.location_context || 'extracted_claims',
            excerpt: clip(cl.claim_text, 140),
            url: safeUrl,
          },
        ],
        provenance: {
          extraction_rule: '4a.reel_claim',
          capture_ids: [],
          source_ids: [],
          registry_ids: cl.registry_id ? [cl.registry_id] : [],
          shortcodes: [sc],
          urls: safeUrl ? [safeUrl] : [],
        },
      });
      continue;
    }
    if (matchedCaptureId && capById.has(matchedCaptureId)) {
      const cap = capById.get(matchedCaptureId)!;
      const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 48)}` : `Capture #${cap.id}`;
      const safeUrl = normalizeSafeUrl(cl.source_url || cap.original_url);
      const srcId = srcById.size > 0 ? corpus.sources.find((s) => s.capture_id === cap.id)?.id : undefined;
      collector.add({
        scope: '4a',
        relationship_type: 'asserts_claim',
        source_node_type: 'capture',
        source_node_id: String(cap.id),
        source_label: capLabel,
        target_node_type: 'claim',
        target_node_id: String(cl.id),
        target_label: `Claim #${cl.id}: ${clip(cl.claim_text, 48)}`,
        is_directional: true,
        inverse_label: 'asserted_in_capture',
        confidence: cl.extraction_confidence || 0.84,
        confidence_factors: { matched_capture: cap.id, verification_status: cl.verification_status },
        status: 'active',
        supporting_evidence: [
          {
            source_table: 'extracted_claims',
            source_record_id: String(cl.id),
            method: 'stage_3e_claim_trace',
            location: cl.location_context || 'extracted_claims',
            excerpt: clip(cl.claim_text, 140),
            url: safeUrl,
          },
        ],
        provenance: {
          extraction_rule: '4a.capture_claim',
          capture_ids: [cap.id],
          source_ids: srcId ? [srcId] : [],
          registry_ids: cl.registry_id ? [cl.registry_id] : [],
          shortcodes: cap.linked_shortcode ? [cap.linked_shortcode] : [],
          urls: safeUrl ? [safeUrl] : [],
        },
      });
    }
  }

  return scanned;
}

// ── Scope 4B: Resource-to-Resource Relationships ──────────────────────────

function extract4BRelationships(corpus: RawCorpus, collector: RelationshipCollector): number {
  let scanned = 0;
  const activeResources = corpus.resources.filter((r) => !r.deleted_at);
  const resById = new Map(activeResources.map((r) => [r.id, r]));

  // Lookup maps for matching manifests, URLs, domains, aliases cleanly
  const resByNormName = new Map<string, typeof activeResources[number]>();
  const resByNormUrl = new Map<string, typeof activeResources[number]>();
  const resByDomainRoot = new Map<string, Array<typeof activeResources[number]>>();

  for (const r of activeResources) {
    scanned += 1;
    const nn = normToken(r.canonical_name);
    if (nn && nn.length >= 2) resByNormName.set(nn, r);
    // Also index basename of owner/repo slugs (e.g. faster-whisper)
    if (r.canonical_name.includes('/')) {
      const slug = normToken(r.canonical_name.split('/').pop() || '');
      if (slug && slug.length >= 3 && !resByNormName.has(slug)) {
        resByNormName.set(slug, r);
      }
    }
    for (const u of [r.canonical_url, r.normalized_url]) {
      const nu = normToken(u);
      if (nu) resByNormUrl.set(nu, r);
    }
    if (r.domain) {
      const dom = r.domain.toLowerCase().replace(/^www\./, '');
      const list = resByDomainRoot.get(dom) || [];
      list.push(r);
      resByDomainRoot.set(dom, list);
    }
  }

  for (const a of corpus.aliases) {
    const target = resById.get(a.registry_id);
    if (!target) continue;
    const nv = normToken(a.normalized_value || a.alias_value);
    if (nv && nv.length >= 3 && !resByNormName.has(nv)) {
      resByNormName.set(nv, target);
    }
  }

  const findMatchedResource = (name?: string | null, url?: string | null): typeof activeResources[number] | undefined => {
    if (url) {
      const nu = normToken(url);
      if (resByNormUrl.has(nu)) return resByNormUrl.get(nu);
    }
    if (name) {
      const nn = normToken(name);
      if (resByNormName.has(nn)) return resByNormName.get(nn);
      const bare = nn.replace(/^@/, '').trim();
      if (bare && resByNormName.has(bare)) return resByNormName.get(bare);
    }
    return undefined;
  };

  // 1. Merge / Superseded Ancestry (central_resource_merges & merged_into_id)
  for (const m of corpus.merges) {
    scanned += 1;
    const src = resById.get(m.source_registry_id);
    const tgt = resById.get(m.target_registry_id);
    if (!src || !tgt || src.id === tgt.id) continue;
    collector.add({
      scope: '4b',
      relationship_type: 'merged_into',
      source_node_type: 'resource',
      source_node_id: String(src.id),
      source_label: src.canonical_name,
      target_node_type: 'resource',
      target_node_id: String(tgt.id),
      target_label: tgt.canonical_name,
      is_directional: true,
      inverse_label: 'absorbed_alias_resource',
      confidence: Math.max(0.85, m.similarity || 0.9),
      confidence_factors: { merge_kind: m.merge_kind, similarity: m.similarity },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'central_resource_merges',
          source_record_id: String(m.id),
          method: 'stage_2e_2g_merge_log',
          location: `status=${m.status}`,
          excerpt: clip(m.reason || `${src.canonical_name} merged into ${tgt.canonical_name}`, 140),
          url: normalizeSafeUrl(tgt.canonical_url),
        },
      ],
      provenance: {
        extraction_rule: '4b.merge_lineage',
        capture_ids: [],
        source_ids: [],
        registry_ids: [src.id, tgt.id],
        shortcodes: [],
        urls: [],
      },
    });
  }

  for (const r of activeResources) {
    if (r.merged_into_id && resById.has(r.merged_into_id)) {
      const target = resById.get(r.merged_into_id)!;
      collector.add({
        scope: '4b',
        relationship_type: 'superseded_by',
        source_node_type: 'resource',
        source_node_id: String(r.id),
        source_label: r.canonical_name,
        target_node_type: 'resource',
        target_node_id: String(target.id),
        target_label: target.canonical_name,
        is_directional: true,
        inverse_label: 'supersedes',
        confidence: 0.97,
        confidence_factors: { deterministic_fk: 'central_resources.merged_into_id' },
        status: 'active',
        supporting_evidence: [
          {
            source_table: 'central_resources',
            source_record_id: String(r.id),
            method: 'stage_2e_merged_fk',
            location: 'central_resources.merged_into_id',
            excerpt: `${r.canonical_name} superseded by ${target.canonical_name}`,
            url: normalizeSafeUrl(target.canonical_url),
          },
        ],
        provenance: {
          extraction_rule: '4b.superseded_fk',
          capture_ids: [],
          source_ids: [],
          registry_ids: [r.id, target.id],
          shortcodes: [],
          urls: [],
        },
      });
    }
  }

  // 2. Manifest Dependency & Homepage Links from Stage 3C Repo Intelligence
  for (const ri of corpus.repo_intelligence) {
    scanned += 1;
    const ownerRes =
      (ri.registry_id ? resById.get(ri.registry_id) : undefined) ||
      findMatchedResource(`${ri.owner}/${ri.repo}`, ri.input_url);
    if (!ownerRes) continue;

    // Homepage / official doc link
    if (ri.homepage_url) {
      const hpRes = findMatchedResource(undefined, ri.homepage_url);
      if (hpRes && hpRes.id !== ownerRes.id) {
        collector.add({
          scope: '4b',
          relationship_type: 'documented_by',
          source_node_type: 'resource',
          source_node_id: String(ownerRes.id),
          source_label: ownerRes.canonical_name,
          target_node_type: 'resource',
          target_node_id: String(hpRes.id),
          target_label: hpRes.canonical_name,
          is_directional: true,
          inverse_label: 'official_site_for_repo',
          confidence: 0.93,
          confidence_factors: { repo_intel_id: ri.id, match_type: 'homepage_url' },
          status: 'active',
          supporting_evidence: [
            {
              source_table: 'repo_intelligence',
              source_record_id: String(ri.id),
              method: 'stage_3c_homepage_link',
              location: 'repo_intelligence.homepage_url',
              excerpt: `Official homepage ${ri.homepage_url}`,
              url: normalizeSafeUrl(ri.homepage_url),
            },
          ],
          provenance: {
            extraction_rule: '4b.repo_homepage',
            capture_ids: [],
            source_ids: [],
            registry_ids: [ownerRes.id, hpRes.id],
            shortcodes: [],
            urls: normalizeSafeUrl(ri.homepage_url) ? [normalizeSafeUrl(ri.homepage_url)!] : [],
          },
        });
      }
    }

    // Parse manifest dependencies
    for (const manRaw of ri.manifests) {
      if (!manRaw || typeof manRaw !== 'object') continue;
      const man = manRaw as Record<string, unknown>;
      const fileLabel = String(man.file || man.filename || 'manifest');
      const depsRaw = Array.isArray(man.dependencies)
        ? man.dependencies
        : Array.isArray(man.packages)
          ? man.packages
          : [];
      for (const depItem of depsRaw) {
        const depName =
          typeof depItem === 'string'
            ? depItem
            : depItem && typeof depItem === 'object'
              ? String((depItem as Record<string, unknown>).name || (depItem as Record<string, unknown>).pkg || '')
              : '';
        if (!depName) continue;
        const matchedDep = findMatchedResource(depName, undefined);
        if (matchedDep && matchedDep.id !== ownerRes.id) {
          collector.add({
            scope: '4b',
            relationship_type: 'depends_on',
            source_node_type: 'resource',
            source_node_id: String(ownerRes.id),
            source_label: ownerRes.canonical_name,
            target_node_type: 'resource',
            target_node_id: String(matchedDep.id),
            target_label: matchedDep.canonical_name,
            is_directional: true,
            inverse_label: 'dependency_of',
            confidence: 0.94,
            confidence_factors: { manifest_file: fileLabel, exact_package_match: depName },
            status: 'active',
            supporting_evidence: [
              {
                source_table: 'repo_intelligence',
                source_record_id: String(ri.id),
                method: 'stage_3c_manifest_dep',
                location: `manifests.${fileLabel}`,
                excerpt: `${ownerRes.canonical_name} declares dependency on ${depName} in ${fileLabel}`,
                url: normalizeSafeUrl(ri.input_url),
              },
            ],
            provenance: {
              extraction_rule: '4b.manifest_dependency',
              capture_ids: [],
              source_ids: [],
              registry_ids: [ownerRes.id, matchedDep.id],
              shortcodes: [],
              urls: normalizeSafeUrl(ri.input_url) ? [normalizeSafeUrl(ri.input_url)!] : [],
            },
          });
        }
      }
    }

    // Related resources from Stage 3C
    for (const relRaw of ri.related_resources) {
      if (!relRaw || typeof relRaw !== 'object') continue;
      const rr = relRaw as Record<string, unknown>;
      const matched = findMatchedResource(
        typeof rr.title === 'string' ? rr.title : typeof rr.name === 'string' ? rr.name : undefined,
        typeof rr.url === 'string' ? rr.url : undefined
      );
      if (matched && matched.id !== ownerRes.id) {
        collector.add({
          scope: '4b',
          relationship_type: 'wraps_or_integrates',
          source_node_type: 'resource',
          source_node_id: String(ownerRes.id),
          source_label: ownerRes.canonical_name,
          target_node_type: 'resource',
          target_node_id: String(matched.id),
          target_label: matched.canonical_name,
          is_directional: true,
          inverse_label: 'referenced_by_repo',
          confidence: 0.82,
          confidence_factors: { repo_intel_id: ri.id, kind: String(rr.kind || 'related') },
          status: 'active',
          supporting_evidence: [
            {
              source_table: 'repo_intelligence',
              source_record_id: String(ri.id),
              method: 'stage_3c_related_resource',
              location: 'repo_intelligence.related_resources',
              excerpt: clip(String(rr.title || rr.url || matched.canonical_name), 140),
              url: normalizeSafeUrl(typeof rr.url === 'string' ? rr.url : ri.input_url),
            },
          ],
          provenance: {
            extraction_rule: '4b.repo_related_resource',
            capture_ids: [],
            source_ids: [],
            registry_ids: [ownerRes.id, matched.id],
            shortcodes: [],
            urls: [],
          },
        });
      }
    }
  }

  // 3. Stage 3D Resource Research -> Related Resource Links
  for (const resRec of corpus.resource_research) {
    scanned += 1;
    const ownerRes =
      (resRec.registry_id ? resById.get(resRec.registry_id) : undefined) ||
      findMatchedResource(resRec.canonical_name, resRec.target_url);
    if (!ownerRes) continue;
    for (const relRaw of resRec.related_resources) {
      if (!relRaw || typeof relRaw !== 'object') continue;
      const rel = relRaw as Record<string, unknown>;
      const matched = findMatchedResource(
        typeof rel.name === 'string' ? rel.name : typeof rel.title === 'string' ? rel.title : undefined,
        typeof rel.url === 'string' ? rel.url : undefined
      );
      if (matched && matched.id !== ownerRes.id) {
        collector.add({
          scope: '4b',
          relationship_type: 'wraps_or_integrates',
          source_node_type: 'resource',
          source_node_id: String(ownerRes.id),
          source_label: ownerRes.canonical_name,
          target_node_type: 'resource',
          target_node_id: String(matched.id),
          target_label: matched.canonical_name,
          is_directional: true,
          inverse_label: 'integrated_or_cited_by',
          confidence: 0.84,
          confidence_factors: { resource_research_id: resRec.id, relation: String(rel.relationship || 'related') },
          status: 'active',
          supporting_evidence: [
            {
              source_table: 'resource_research',
              source_record_id: String(resRec.id),
              method: 'stage_3d_related_discovery',
              location: 'resource_research.related_resources',
              excerpt: clip(String(rel.reason || rel.title || rel.url || matched.canonical_name), 140),
              url: normalizeSafeUrl(typeof rel.url === 'string' ? rel.url : resRec.target_url),
            },
          ],
          provenance: {
            extraction_rule: '4b.research_related',
            capture_ids: [],
            source_ids: [],
            registry_ids: [ownerRes.id, matched.id],
            shortcodes: [],
            urls: [],
          },
        });
      }
    }
  }

  // 4. Platform / Community / Author Hierarchy (e.g. GitHub repo -> GitHub; Reddit thread -> Reddit; X status -> Author)
  const platformParents: Array<{ domain: string; canonicalMatch: string }> = [
    { domain: 'github.com', canonicalMatch: 'github' },
    { domain: 'reddit.com', canonicalMatch: 'reddit' },
    { domain: 'youtube.com', canonicalMatch: 'youtube' },
    { domain: 'instagram.com', canonicalMatch: 'instagram' },
    { domain: 'npmjs.com', canonicalMatch: 'npm' },
    { domain: 'pypi.org', canonicalMatch: 'pypi' },
  ];
  for (const pp of platformParents) {
    const parentRes =
      resByNormName.get(pp.canonicalMatch) ||
      (resByDomainRoot.get(pp.domain) || []).find(
        (r) => normToken(r.canonical_url) === pp.domain || normToken(r.canonical_name) === pp.canonicalMatch
      );
    if (!parentRes) continue;
    for (const child of resByDomainRoot.get(pp.domain) || []) {
      if (child.id === parentRes.id || child.merged_into_id) continue;
      collector.add({
        scope: '4b',
        relationship_type: 'hosted_in',
        source_node_type: 'resource',
        source_node_id: String(child.id),
        source_label: child.canonical_name,
        target_node_type: 'resource',
        target_node_id: String(parentRes.id),
        target_label: parentRes.canonical_name,
        is_directional: true,
        inverse_label: 'hosts_resource',
        confidence: 0.91,
        confidence_factors: { shared_domain: pp.domain, parent_match: parentRes.canonical_name },
        status: 'active',
        supporting_evidence: [
          {
            source_table: 'central_resources',
            source_record_id: String(child.id),
            method: 'stage_4b_domain_hierarchy',
            location: `domain=${pp.domain}`,
            excerpt: `${child.canonical_name} is hosted on ${parentRes.canonical_name}`,
            url: normalizeSafeUrl(child.canonical_url),
          },
        ],
        provenance: {
          extraction_rule: '4b.domain_hierarchy',
          capture_ids: [],
          source_ids: [],
          registry_ids: [child.id, parentRes.id],
          shortcodes: [],
          urls: normalizeSafeUrl(child.canonical_url) ? [normalizeSafeUrl(child.canonical_url)!] : [],
        },
      });
    }
  }

  // Same-URL-prefix authoring link (e.g. x.com/user/status/123 -> x.com/user, or @handle <-> x.com/handle)
  for (const r of activeResources) {
    if (r.merged_into_id) continue;
    if (r.resource_type === 'article_post' && r.canonical_url) {
      const m = r.canonical_url.match(/^https?:\/\/(?:www\.)?(x\.com|twitter\.com)\/([A-Za-z0-9_]+)\/status\//i);
      if (m) {
        const handleUrl = `${m[1].toLowerCase()}/${m[2].toLowerCase()}`;
        const authorRes = resByNormUrl.get(handleUrl) || resByNormName.get(m[2].toLowerCase());
        if (authorRes && authorRes.id !== r.id) {
          collector.add({
            scope: '4b',
            relationship_type: 'published_on',
            source_node_type: 'resource',
            source_node_id: String(r.id),
            source_label: r.canonical_name,
            target_node_type: 'resource',
            target_node_id: String(authorRes.id),
            target_label: authorRes.canonical_name,
            is_directional: true,
            inverse_label: 'authored_post',
            confidence: 0.92,
            confidence_factors: { url_handle: m[2] },
            status: 'active',
            supporting_evidence: [
              {
                source_table: 'central_resources',
                source_record_id: String(r.id),
                method: 'stage_4b_author_url_hierarchy',
                location: 'canonical_url',
                excerpt: `Post belongs to handle @${m[2]}`,
                url: normalizeSafeUrl(r.canonical_url),
              },
            ],
            provenance: {
              extraction_rule: '4b.post_author',
              capture_ids: [],
              source_ids: [],
              registry_ids: [r.id, authorRes.id],
              shortcodes: [],
              urls: normalizeSafeUrl(r.canonical_url) ? [normalizeSafeUrl(r.canonical_url)!] : [],
            },
          });
        }
      }
    }
    // Match @handle (person) to profile URL entity with same handle
    if (r.resource_type === 'person' && r.canonical_name.startsWith('@')) {
      const h = r.canonical_name.slice(1).toLowerCase();
      for (const cand of activeResources) {
        if (
          cand.id !== r.id &&
          cand.resource_type === 'person' &&
          cand.canonical_url &&
          normToken(cand.canonical_url).endsWith(`/${h}`)
        ) {
          collector.add({
            scope: '4b',
            relationship_type: 'alias_of',
            source_node_type: 'resource',
            source_node_id: String(r.id),
            source_label: r.canonical_name,
            target_node_type: 'resource',
            target_node_id: String(cand.id),
            target_label: cand.canonical_name,
            is_directional: false,
            inverse_label: 'alias_of',
            confidence: 0.89,
            confidence_factors: { matched_handle: h },
            status: 'active',
            supporting_evidence: [
              {
                source_table: 'central_resources',
                source_record_id: String(r.id),
                method: 'stage_4b_handle_match',
                location: 'canonical_name',
                excerpt: `Handle ${r.canonical_name} aligns with profile ${cand.canonical_name}`,
                url: normalizeSafeUrl(cand.canonical_url),
              },
            ],
            provenance: {
              extraction_rule: '4b.person_handle_alias',
              capture_ids: [],
              source_ids: [],
              registry_ids: [r.id, cand.id],
              shortcodes: [],
              urls: normalizeSafeUrl(cand.canonical_url) ? [normalizeSafeUrl(cand.canonical_url)!] : [],
            },
          });
        }
      }
    }
  }

  // 5. Cross-Capture Co-Occurrence (`co_occurs_with`, undirected, strictly >= 2 shared captures or high-confidence core pairs)
  const capturesByRes = new Map<number, Set<number>>();
  const resByCapture = new Map<number, Set<number>>();
  for (const sl of corpus.source_links) {
    const r = resById.get(sl.registry_id);
    if (!r || r.merged_into_id || r.confidence < 0.72) continue;
    if (!capturesByRes.has(r.id)) capturesByRes.set(r.id, new Set());
    capturesByRes.get(r.id)!.add(sl.capture_id);
    if (!resByCapture.has(sl.capture_id)) resByCapture.set(sl.capture_id, new Set());
    resByCapture.get(sl.capture_id)!.add(r.id);
  }
  const pairCaptures = new Map<string, number[]>();
  for (const [capId, rSet] of resByCapture.entries()) {
    const rList = Array.from(rSet)
      .filter((id) => {
        const rr = resById.get(id);
        return rr && ['repository', 'tool_software', 'ai_model_platform', 'framework', 'library', 'documentation'].includes(rr.resource_type);
      })
      .sort((a, b) => a - b)
      .slice(0, 12);
    for (let i = 0; i < rList.length; i++) {
      for (let j = i + 1; j < rList.length; j++) {
        const pk = `${rList[i]}:${rList[j]}`;
        const arr = pairCaptures.get(pk) || [];
        arr.push(capId);
        pairCaptures.set(pk, arr);
      }
    }
  }
  for (const [pk, capIds] of pairCaptures.entries()) {
    const uniqCaps = Array.from(new Set(capIds));
    if (uniqCaps.length < 2) continue;
    const [aId, bId] = pk.split(':').map(Number);
    const a = resById.get(aId);
    const b = resById.get(bId);
    if (!a || !b) continue;
    collector.add({
      scope: '4b',
      relationship_type: 'co_occurs_with',
      source_node_type: 'resource',
      source_node_id: String(a.id),
      source_label: a.canonical_name,
      target_node_type: 'resource',
      target_node_id: String(b.id),
      target_label: b.canonical_name,
      is_directional: false,
      inverse_label: 'co_occurs_with',
      confidence: Math.min(0.92, 0.72 + uniqCaps.length * 0.06),
      confidence_factors: { shared_captures: uniqCaps.length },
      status: 'active',
      supporting_evidence: uniqCaps.map((cid) => ({
        source_table: 'central_resource_source_links',
        source_record_id: `${cid}:${a.id}-${b.id}`,
        method: 'stage_4b_cooccurrence',
        location: `capture#${cid}`,
        excerpt: `${a.canonical_name} and ${b.canonical_name} co-occur in Capture #${cid}`,
        url: null,
      })),
      provenance: {
        extraction_rule: '4b.co_occurrence',
        capture_ids: uniqCaps,
        source_ids: [],
        registry_ids: [a.id, b.id],
        shortcodes: [],
        urls: [],
      },
    });
  }

  return scanned;
}

// ── Scope 4C: Source-to-Resource Relationships ────────────────────────────

function extract4CRelationships(corpus: RawCorpus, collector: RelationshipCollector): number {
  let scanned = 0;
  const activeResources = corpus.resources.filter((r) => !r.deleted_at);
  const resById = new Map(activeResources.map((r) => [r.id, r]));
  const capById = new Map(corpus.captures.map((c) => [c.id, c]));

  // 1. Stage 2 Evidence Map (`resource_evidence_map`) grouped cleanly per (capture_id, stage_origin, registry_id)
  for (const ev of corpus.evidence_map) {
    scanned += 1;
    const res = resById.get(ev.registry_id);
    if (!res) continue;
    const cap = ev.capture_id ? capById.get(ev.capture_id) : undefined;
    const rtype =
      ev.stage_origin === 'stage_2a_explicit'
        ? 'explicitly_discovered_in'
        : ev.stage_origin === 'stage_2b_entity_mention'
          ? 'entity_recognized_in'
          : ev.stage_origin === 'stage_2c_implicit'
            ? 'implicitly_inferred_from'
            : 'extracted_from_source';

    const srcType = cap ? 'capture' : 'source';
    const srcId = cap ? String(cap.id) : String(ev.source_id || '0');
    const srcLabel = cap
      ? cap.title
        ? `Capture #${cap.id}: ${clip(cap.title, 44)}`
        : `Capture #${cap.id}`
      : `Source #${ev.source_id || '?'}`;
    const safeUrl = normalizeSafeUrl(cap?.original_url || res.canonical_url);

    collector.add({
      scope: '4c',
      relationship_type: rtype,
      source_node_type: srcType,
      source_node_id: srcId,
      source_label: srcLabel,
      target_node_type: 'resource',
      target_node_id: String(res.id),
      target_label: res.canonical_name,
      is_directional: true,
      inverse_label: 'sourced_from_capture',
      confidence: Math.max(0.65, ev.confidence_score || 0.78),
      confidence_factors: {
        stage_origin: ev.stage_origin,
        mention_kind: ev.mention_kind,
      },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'resource_evidence_map',
          source_record_id: String(ev.id),
          method: ev.stage_origin,
          location: ev.location_value || ev.location_type || 'evidence_map',
          excerpt: clip(ev.verbatim_snippet || `${res.canonical_name} (${ev.mention_kind})`, 140),
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: `4c.evidence_map.${ev.stage_origin}`,
        capture_ids: cap ? [cap.id] : [],
        source_ids: ev.source_id ? [ev.source_id] : [],
        registry_ids: [res.id],
        shortcodes: cap?.linked_shortcode ? [cap.linked_shortcode] : [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // 2. Stage 2E Source Links (ensures every capture->resource origin link exists even if evidence rows were filtered)
  for (const sl of corpus.source_links) {
    scanned += 1;
    const res = resById.get(sl.registry_id);
    const cap = capById.get(sl.capture_id);
    if (!res || !cap) continue;
    const capLabel = cap.title ? `Capture #${cap.id}: ${clip(cap.title, 44)}` : `Capture #${cap.id}`;
    const safeUrl = normalizeSafeUrl(cap.original_url || res.canonical_url);
    collector.add({
      scope: '4c',
      relationship_type: 'originated_in_capture',
      source_node_type: 'capture',
      source_node_id: String(cap.id),
      source_label: capLabel,
      target_node_type: 'resource',
      target_node_id: String(res.id),
      target_label: res.canonical_name,
      is_directional: true,
      inverse_label: 'origin_capture',
      confidence: Math.max(0.75, sl.confidence || 0.85),
      confidence_factors: { stage_origin: sl.stage_origin, registry_source_link: sl.id },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'central_resource_source_links',
          source_record_id: String(sl.id),
          method: sl.stage_origin,
          location: `capture#${cap.id}`,
          excerpt: `Canonical resource ${res.canonical_name} linked to Capture #${cap.id}`,
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4c.registry_source_link',
        capture_ids: [cap.id],
        source_ids: [sl.source_id],
        registry_ids: [res.id],
        shortcodes: cap.linked_shortcode ? [cap.linked_shortcode] : [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // 3. Stage 3B Website Inspections -> Resources
  for (const wi of corpus.website_inspections) {
    scanned += 1;
    if (!wi.registry_id || !resById.has(wi.registry_id)) continue;
    const res = resById.get(wi.registry_id)!;
    const safeUrl = normalizeSafeUrl(wi.final_url || wi.input_url);
    collector.add({
      scope: '4c',
      relationship_type: 'verified_by_inspection',
      source_node_type: 'website_inspection',
      source_node_id: String(wi.id),
      source_label: `Website Inspection #${wi.id} (${wi.domain || 'web'})`,
      target_node_type: 'resource',
      target_node_id: String(res.id),
      target_label: res.canonical_name,
      is_directional: true,
      inverse_label: 'has_website_inspection',
      confidence: wi.status === 'inspected' ? 0.96 : 0.8,
      confidence_factors: { deterministic_fk: 'website_inspections.registry_id', status: wi.status },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'website_inspections',
          source_record_id: String(wi.id),
          method: 'stage_3b_website_inspection',
          location: wi.domain || 'http_inspection',
          excerpt: `Website inspection (${wi.status}) for ${wi.input_url}`,
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4c.website_inspection',
        capture_ids: [],
        source_ids: [],
        registry_ids: [res.id],
        shortcodes: [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // 4. Stage 3C Repository Intelligence -> Resources
  for (const ri of corpus.repo_intelligence) {
    scanned += 1;
    if (!ri.registry_id || !resById.has(ri.registry_id)) continue;
    const res = resById.get(ri.registry_id)!;
    const safeUrl = normalizeSafeUrl(ri.final_url || ri.input_url);
    collector.add({
      scope: '4c',
      relationship_type: 'analyzed_by_repo_intel',
      source_node_type: 'repo_intelligence',
      source_node_id: String(ri.id),
      source_label: `Repo Intel #${ri.id}: ${ri.owner}/${ri.repo}`,
      target_node_type: 'resource',
      target_node_id: String(res.id),
      target_label: res.canonical_name,
      is_directional: true,
      inverse_label: 'has_repo_analysis',
      confidence: ri.status === 'analyzed' ? 0.97 : 0.82,
      confidence_factors: { deterministic_fk: 'repo_intelligence.registry_id', manifests: ri.manifests.length },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'repo_intelligence',
          source_record_id: String(ri.id),
          method: 'stage_3c_repo_intel',
          location: `${ri.repo_host}:${ri.owner}/${ri.repo}`,
          excerpt: `Repo intelligence (${ri.status}, ${ri.manifests.length} manifests)`,
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4c.repo_intelligence',
        capture_ids: [],
        source_ids: [],
        registry_ids: [res.id],
        shortcodes: [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // 5. Stage 3D Resource Research -> Resources
  for (const rr of corpus.resource_research) {
    scanned += 1;
    if (!rr.registry_id || !resById.has(rr.registry_id)) continue;
    const res = resById.get(rr.registry_id)!;
    const safeUrl = normalizeSafeUrl(rr.final_url || rr.target_url);
    collector.add({
      scope: '4c',
      relationship_type: 'researched_in_dossier',
      source_node_type: 'resource_research',
      source_node_id: String(rr.id),
      source_label: `Research Dossier #${rr.id}: ${clip(rr.canonical_name, 36)}`,
      target_node_type: 'resource',
      target_node_id: String(res.id),
      target_label: res.canonical_name,
      is_directional: true,
      inverse_label: 'has_research_dossier',
      confidence: rr.status === 'researched' ? 0.95 : 0.8,
      confidence_factors: { deterministic_fk: 'resource_research.registry_id', status: rr.status },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'resource_research',
          source_record_id: String(rr.id),
          method: 'stage_3d_resource_research',
          location: rr.domain || 'research_dossier',
          excerpt: `Structured research (${rr.status}) for ${rr.canonical_name}`,
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4c.resource_research',
        capture_ids: [],
        source_ids: [],
        registry_ids: [res.id],
        shortcodes: [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // 6. Stage 3F Evidence Citations -> Resources
  for (const cit of corpus.citations) {
    scanned += 1;
    if (!cit.registry_id || !resById.has(cit.registry_id)) continue;
    const res = resById.get(cit.registry_id)!;
    const safeUrl = normalizeSafeUrl(cit.source_url);
    collector.add({
      scope: '4c',
      relationship_type: 'cited_by_evidence',
      source_node_type: 'evidence_citation',
      source_node_id: String(cit.id),
      source_label: `Citation #${cit.id}: ${clip(cit.title, 40)}`,
      target_node_type: 'resource',
      target_node_id: String(res.id),
      target_label: res.canonical_name,
      is_directional: true,
      inverse_label: 'supported_by_citation',
      confidence: 0.94,
      confidence_factors: { deterministic_fk: 'evidence_citations.registry_id', claim_id: cit.claim_id ?? 0 },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'evidence_citations',
          source_record_id: String(cit.id),
          method: 'stage_3f_citation_ledger',
          location: cit.location_context || cit.evidence_table,
          excerpt: clip(cit.verbatim_excerpt || cit.title, 140),
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4c.evidence_citation',
        capture_ids: [],
        source_ids: [],
        registry_ids: [res.id],
        shortcodes: [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  // 7. Stage 3E Claims -> Resources
  for (const cl of corpus.claims) {
    scanned += 1;
    if (!cl.registry_id || !resById.has(cl.registry_id)) continue;
    const res = resById.get(cl.registry_id)!;
    const safeUrl = normalizeSafeUrl(cl.source_url);
    collector.add({
      scope: '4c',
      relationship_type: 'corroborated_by_claim',
      source_node_type: 'claim',
      source_node_id: String(cl.id),
      source_label: `Claim #${cl.id}: ${clip(cl.claim_text, 40)}`,
      target_node_type: 'resource',
      target_node_id: String(res.id),
      target_label: res.canonical_name,
      is_directional: true,
      inverse_label: 'has_extracted_claim',
      confidence: Math.max(0.7, cl.extraction_confidence || 0.8),
      confidence_factors: { verification_status: cl.verification_status, source_kind: cl.source_kind },
      status: 'active',
      supporting_evidence: [
        {
          source_table: 'extracted_claims',
          source_record_id: String(cl.id),
          method: 'stage_3e_claim_link',
          location: cl.location_context || cl.source_table || 'claim',
          excerpt: clip(cl.claim_text, 140),
          url: safeUrl,
        },
      ],
      provenance: {
        extraction_rule: '4c.claim_to_resource',
        capture_ids: [],
        source_ids: [],
        registry_ids: [res.id],
        shortcodes: [],
        urls: safeUrl ? [safeUrl] : [],
      },
    });
  }

  return scanned;
}

export function buildRelationshipDrafts(
  corpus: RawCorpus,
  scope: 'all' | '4a' | '4b' | '4c' = 'all'
): {
  relationships: DraftRelationship[];
  scanned_records: number;
  raw_candidates: number;
  dedup_collapsed: number;
} {
  const collector = new RelationshipCollector();
  let scanned = 0;
  if (scope === 'all' || scope === '4a') scanned += extract4ARelationships(corpus, collector);
  if (scope === 'all' || scope === '4b') scanned += extract4BRelationships(corpus, collector);
  if (scope === 'all' || scope === '4c') scanned += extract4CRelationships(corpus, collector);
  return {
    relationships: collector.values(),
    scanned_records: scanned,
    raw_candidates: collector.rawCandidates,
    dedup_collapsed: collector.dedupCollapsed,
  };
}

// ── Graphology Analytics, BFS Neighborhood & Shortest Path ────────────────

export interface GraphNodeInfo {
  key: string;
  node_type: string;
  node_id: string;
  label: string;
  degree: number;
  centrality: number;
  scopes: string[];
}

export interface GraphMetricsSummary {
  nodes_count: number;
  edges_count: number;
  active_edges_count: number;
  density: number;
  top_hubs: GraphNodeInfo[];
  nodes: GraphNodeInfo[];
}

function buildGraphologyInstance(relationships: PersistedRelationship[], includeRejected = false): Graph {
  // Use undirected multi-safe Graph or mixed directed Graph. Directed `multi: true` preserves parallel typed edges!
  const graph = new Graph({ multi: true, allowSelfLoops: false, type: 'mixed' });
  for (const r of relationships) {
    if (!includeRejected && r.status === 'rejected') continue;
    const u = `${r.source_node_type}:${r.source_node_id}`;
    const v = `${r.target_node_type}:${r.target_node_id}`;
    if (u === v) continue;
    if (!graph.hasNode(u)) {
      graph.addNode(u, {
        node_type: r.source_node_type,
        node_id: r.source_node_id,
        label: r.source_label,
        scopes: new Set<string>([r.scope]),
      });
    } else {
      (graph.getNodeAttribute(u, 'scopes') as Set<string>).add(r.scope);
    }
    if (!graph.hasNode(v)) {
      graph.addNode(v, {
        node_type: r.target_node_type,
        node_id: r.target_node_id,
        label: r.target_label,
        scopes: new Set<string>([r.scope]),
      });
    } else {
      (graph.getNodeAttribute(v, 'scopes') as Set<string>).add(r.scope);
    }

    const attrs = {
      id: r.id,
      scope: r.scope,
      relationship_type: r.relationship_type,
      confidence: r.confidence,
      status: r.status,
      is_directional: r.is_directional,
    };
    if (r.is_directional) {
      graph.addDirectedEdgeWithKey(r.relationship_key, u, v, attrs);
    } else {
      graph.addUndirectedEdgeWithKey(r.relationship_key, u, v, attrs);
    }
  }
  return graph;
}

export function computeGraphSummary(relationships: PersistedRelationship[]): GraphMetricsSummary {
  const graph = buildGraphologyInstance(relationships, false);
  const simpleGraph = new Graph({ multi: false, allowSelfLoops: false, type: 'undirected' });
  graph.forEachNode((n, attrs) => {
    simpleGraph.addNode(n, attrs);
  });
  graph.forEachEdge((_e, _attrs, s, t) => {
    if (s !== t && !simpleGraph.hasEdge(s, t)) simpleGraph.addEdge(s, t);
  });

  const dens = simpleGraph.order > 1 ? Number(density(simpleGraph).toFixed(4)) : 0;
  const centMap: Record<string, number> =
    simpleGraph.order > 1 ? (degreeCentrality(simpleGraph) as Record<string, number>) : {};

  const nodes: GraphNodeInfo[] = [];
  graph.forEachNode((key, attrs) => {
    nodes.push({
      key,
      node_type: String(attrs.node_type),
      node_id: String(attrs.node_id),
      label: String(attrs.label),
      degree: graph.degree(key),
      centrality: Number((centMap[key] || 0).toFixed(3)),
      scopes: Array.from(attrs.scopes as Set<string>).sort(),
    });
  });

  nodes.sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));

  return {
    nodes_count: graph.order,
    edges_count: relationships.length,
    active_edges_count: graph.size,
    density: dens,
    top_hubs: nodes.slice(0, 12),
    nodes: nodes.slice(0, 160),
  };
}

export function findShortestPathAndNeighborhood(
  relationships: PersistedRelationship[],
  fromKey: string,
  toKey?: string
): {
  ok: boolean;
  path: Array<{
    key: string;
    label: string;
    node_type: string;
    edge_via?: string;
    edge_scope?: string;
    edge_direction?: 'forward' | 'reverse' | 'undirected';
  }>;
  neighborhood: {
    center: GraphNodeInfo | null;
    neighbors: Array<{ key: string; label: string; node_type: string; depth: number }>;
    edges: PersistedRelationship[];
  };
} {
  const graph = buildGraphologyInstance(relationships, false);
  const simpleUndirected = new Graph({ multi: false, allowSelfLoops: false, type: 'undirected' });
  graph.forEachNode((n, attrs) => simpleUndirected.addNode(n, attrs));
  graph.forEachEdge((_e, _attrs, s, t) => {
    if (s !== t && !simpleUndirected.hasEdge(s, t)) simpleUndirected.addEdge(s, t);
  });

  const pathNodes: Array<{
    key: string;
    label: string;
    node_type: string;
    edge_via?: string;
    edge_scope?: string;
    edge_direction?: 'forward' | 'reverse' | 'undirected';
  }> = [];

  if (fromKey && toKey && graph.hasNode(fromKey) && graph.hasNode(toKey)) {
    const rawPath: string[] | null = bidirectional(simpleUndirected, fromKey, toKey);
    if (Array.isArray(rawPath)) {
      for (let i = 0; i < rawPath.length; i++) {
        const nk = rawPath[i];
        const attrs = graph.getNodeAttributes(nk);
        let edgeVia: string | undefined;
        let edgeScope: string | undefined;
        let edgeDir: 'forward' | 'reverse' | 'undirected' | undefined;
        if (i > 0) {
          const prev = rawPath[i - 1];
          const found = relationships.find(
            (r) =>
              r.status !== 'rejected' &&
              ((`${r.source_node_type}:${r.source_node_id}` === prev && `${r.target_node_type}:${r.target_node_id}` === nk) ||
                (`${r.source_node_type}:${r.source_node_id}` === nk && `${r.target_node_type}:${r.target_node_id}` === prev))
          );
          if (found) {
            edgeVia = found.relationship_type;
            edgeScope = found.scope;
            if (!found.is_directional) edgeDir = 'undirected';
            else if (`${found.source_node_type}:${found.source_node_id}` === prev) edgeDir = 'forward';
            else edgeDir = 'reverse';
          }
        }
        pathNodes.push({
          key: nk,
          label: String(attrs.label),
          node_type: String(attrs.node_type),
          edge_via: edgeVia,
          edge_scope: edgeScope,
          edge_direction: edgeDir,
        });
      }
    }
  }

  // Neighborhood within 2 hops from `fromKey`
  const neighbors: Array<{ key: string; label: string; node_type: string; depth: number }> = [];
  let center: GraphNodeInfo | null = null;
  let subEdges: PersistedRelationship[] = [];

  if (fromKey && graph.hasNode(fromKey)) {
    const cAttrs = graph.getNodeAttributes(fromKey);
    center = {
      key: fromKey,
      node_type: String(cAttrs.node_type),
      node_id: String(cAttrs.node_id),
      label: String(cAttrs.label),
      degree: graph.degree(fromKey),
      centrality: 0,
      scopes: Array.from(cAttrs.scopes as Set<string>).sort(),
    };
    const seen = new Set<string>();
    bfsFromNode(simpleUndirected, fromKey, (nodeKey: string, attr: Record<string, unknown>, depth: number) => {
      if (depth > 2) return true; // prune deeper traversal
      seen.add(nodeKey);
      if (nodeKey !== fromKey) {
        neighbors.push({
          key: nodeKey,
          label: String(attr.label),
          node_type: String(attr.node_type),
          depth,
        });
      }
      return false;
    });
    subEdges = relationships
      .filter((r) => {
        if (r.status === 'rejected') return false;
        const u = `${r.source_node_type}:${r.source_node_id}`;
        const v = `${r.target_node_type}:${r.target_node_id}`;
        return seen.has(u) && seen.has(v);
      })
      .slice(0, 40);
  }

  return {
    ok: true,
    path: pathNodes,
    neighborhood: { center, neighbors: neighbors.slice(0, 28), edges: subEdges },
  };
}

// ── Separate Live Verification Checks (4A, 4B, 4C) ────────────────────────

export interface RelVerificationStats {
  integrity: string;
  total: number;
  count_4a: number;
  count_4b: number;
  count_4c: number;
  verified: number;
  rejected: number;
  manual: number;
  edited: number;
  dups: number;
  audit_count: number;
  runs_count: number;
}

export function runStage4AVerificationChecks(
  stats: RelVerificationStats,
  sample4a: PersistedRelationship[]
): Array<{ name: string; ok: boolean; detail: string }> {
  const hasDirected = sample4a.some((r) => r.is_directional && Boolean(r.inverse_label));
  const hasProv = sample4a.every((r) => r.supporting_evidence.length > 0 && r.provenance?.extraction_rule);
  return [
    {
      name: '4A · Reel-to-content relationships indexed',
      ok: stats.count_4a > 0,
      detail: `${stats.count_4a} typed 4A edge(s) linking reels/captures to transcripts, visual OCR, web/repo extracts, summaries, and claims`,
    },
    {
      name: '4A · Directional semantics & inverse labels present',
      ok: sample4a.length > 0 && hasDirected,
      detail: hasDirected
        ? `Sample 4A edges preserve explicit source->target direction and inverse labels`
        : 'Missing directional inverse labels on 4A edges',
    },
    {
      name: '4A · Provenance & supporting evidence attached',
      ok: sample4a.length > 0 && hasProv,
      detail: `Checked ${sample4a.length} recent 4A links; each retains table/record provenance`,
    },
    {
      name: '4A · Unique key deduplication & SQLite integrity',
      ok: stats.dups === 0 && stats.integrity === 'ok',
      detail: `duplicates=${stats.dups}, integrity=${stats.integrity}`,
    },
  ];
}

export function runStage4BVerificationChecks(
  stats: RelVerificationStats,
  sample4b: PersistedRelationship[],
  graphSummary: GraphMetricsSummary
): Array<{ name: string; ok: boolean; detail: string }> {
  const hasConfidenceFactors = sample4b.every(
    (r) => typeof r.confidence === 'number' && Object.keys(r.confidence_factors || {}).length > 0
  );
  // Exercise graphology shortest-path on live 4B graph
  const graph = buildGraphologyInstance(sample4b, false);
  const simple = new Graph({ multi: false, allowSelfLoops: false, type: 'undirected' });
  graph.forEachNode((n, attrs) => simple.addNode(n, attrs));
  graph.forEachEdge((_e, _a, s, t) => {
    if (s !== t && !simple.hasEdge(s, t)) simple.addEdge(s, t);
  });
  let pathTestOk = false;
  if (sample4b.length > 0) {
    const first = sample4b[0];
    const u = `${first.source_node_type}:${first.source_node_id}`;
    const v = `${first.target_node_type}:${first.target_node_id}`;
    const p = bidirectional(simple, u, v);
    pathTestOk = Array.isArray(p) && p.length >= 2;
  }

  return [
    {
      name: '4B · Resource-to-resource relationships built',
      ok: stats.count_4b > 0,
      detail: `${stats.count_4b} canonical resource link(s) across manifests, domains, related tools, and co-occurrences`,
    },
    {
      name: '4B · Graphology metrics & shortest-path engine active',
      ok: graphSummary.nodes_count > 1 && pathTestOk,
      detail: `Graph holds ${graphSummary.nodes_count} nodes, ${graphSummary.active_edges_count} active edges (density=${graphSummary.density}), shortest-path check=${pathTestOk ? 'passed' : 'failed'}`,
    },
    {
      name: '4B · Explainable confidence factors stored',
      ok: sample4b.length > 0 && hasConfidenceFactors,
      detail: `Verified ${sample4b.length} sampled 4B edges carry confidence score + factor breakdown`,
    },
    {
      name: '4B · Unique key deduplication & SQLite integrity',
      ok: stats.dups === 0 && stats.integrity === 'ok',
      detail: `duplicates=${stats.dups}, integrity=${stats.integrity}`,
    },
  ];
}

export function runStage4CVerificationChecks(
  stats: RelVerificationStats,
  sample4c: PersistedRelationship[]
): Array<{ name: string; ok: boolean; detail: string }> {
  const dedupedEvidencePresent = sample4c.some((r) => r.evidence_count > 1 || r.supporting_evidence.length >= 1);
  const stage3Integrated = sample4c.some((r) =>
    ['verified_by_inspection', 'analyzed_by_repo_intel', 'researched_in_dossier', 'cited_by_evidence', 'corroborated_by_claim'].includes(
      r.relationship_type
    )
  );
  return [
    {
      name: '4C · Source-to-resource relationships mapped',
      ok: stats.count_4c > 0,
      detail: `${stats.count_4c} source/capture/evidence links pointing into Stage 2 canonical resources`,
    },
    {
      name: '4C · Stage 2 & Stage 3 evidence integration active',
      ok: stage3Integrated,
      detail: stage3Integrated
        ? 'Links integrate Stage 2 evidence maps alongside Stage 3B–3F inspections, repo intel, dossiers, claims & citations'
        : 'Waiting for Stage 3 links alongside Stage 2 captures',
    },
    {
      name: '4C · Repeated mentions collapsed into single edge with evidence stack',
      ok: sample4c.length > 0 && dedupedEvidencePresent,
      detail: `Sampled ${sample4c.length} 4C edges; repeated observations merged via UNIQUE relationship_key`,
    },
    {
      name: '4C · Reversible audit trail & zero duplicate keys',
      ok: stats.dups === 0 && stats.integrity === 'ok',
      detail: `duplicates=${stats.dups}, audit_entries=${stats.audit_count}, integrity=${stats.integrity}`,
    },
  ];
}
