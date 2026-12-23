import crypto from 'node:crypto';
import fuzzysort from 'fuzzysort';
import { distance as levenshteinDistance } from 'fastest-levenshtein';
import { parse as parseDomain } from 'tldts';
import type {
  CentralResourceRecord,
  EvidenceMentionKind,
  EvidenceLocationType,
  EvidenceStatus,
  EvidenceConflictStatus,
  EvidenceItemRecord,
  EvidenceConflictRecord,
  EvidenceMappingSummary,
  EvidenceDiagnostics,
  AdoptedDependencyInfo,
} from './src/types';

export interface RawSourceItem {
  id: number;
  capture_id: number;
  platform: string;
  source_type: string;
  original_input: string;
  normalized_url: string | null;
  linked_shortcode: string | null;
  capture_title?: string | null;
  capture_notes?: string | null;
  capture_original_filename?: string | null;
  capture_mime_type?: string | null;
  capture_input_kind?: string | null;
}

export interface RawMetadataItem {
  id: number;
  source_id: number;
  title: string | null;
  description: string | null;
  author: string | null;
  site_name: string | null;
  canonical_url: string | null;
}

export interface RawMediaItem {
  source_id: number;
  transcript: string | null;
  segments: {
    start_ms: number;
    end_ms: number;
    text: string;
  }[];
  acquisition_method?: string | null;
  asr_status?: string | null;
}

export interface RawVisualItem {
  source_id: number;
  ocr_text: string | null;
  frames: {
    index: number;
    at_ms: number;
    frame_filename?: string;
    ocr_text?: string;
    detected_urls?: string[];
  }[];
  detected_urls: string[];
}

export interface RawWebItem {
  source_id: number;
  title: string | null;
  byline: string | null;
  excerpt: string | null;
  clean_text: string | null;
  links: { url: string; text?: string }[];
}

export interface RawRepoDocItem {
  source_id: number;
  kind: string;
  title: string | null;
  description: string | null;
  owner_or_author: string | null;
  canonical_url: string | null;
  clean_text: string | null;
  repo_metadata?: {
    full_name?: string;
    description?: string;
    homepage?: string;
    topics?: string[];
    manifests?: string[];
    dependencies?: string[];
  };
  links: { url: string; text?: string }[];
  doc_metadata?: Record<string, unknown>;
}

export interface RawUnderstandingItem {
  source_id: number;
  headline?: string | null;
  concise_summary?: string | null;
  detailed_summary?: string | null;
  topics?: string[];
  keywords?: string[];
  structured_insights?: {
    mentioned_urls?: string[];
    code_and_tech?: string[];
    frameworks?: string[];
    key_points?: string[];
  };
}

export interface RawExplicitResourceItem {
  id: number;
  source_id: number;
  capture_id: number;
  canonical_key: string;
  resource_type: string;
  display_name: string;
  canonical_url: string | null;
  domain: string | null;
  extraction_method: string;
  confidence: number;
  primary_signal: string;
  signals: string[];
  occurrences: {
    signal?: string;
    method?: string;
    raw_value?: string;
    excerpt?: string;
    url?: string;
    location?: string;
    line_number?: number;
    timestamp_ms?: number;
    frame_index?: number;
  }[];
}

export interface RawImplicitResourceItem {
  id: number;
  source_id: number;
  capture_id: number;
  canonical_key: string;
  display_name: string;
  resource_type: string;
  canonical_url: string | null;
  domain: string | null;
  confidence: number;
  rationale: string | null;
  evidence: {
    signal?: string;
    clue_type?: string;
    summary?: string;
    excerpt?: string;
  }[];
  signals: string[];
}

export interface RawClassificationItem {
  id: number;
  canonical_key: string;
  display_name: string;
  prior_type: string;
  resource_type: string;
  category: string;
  subcategory: string;
  confidence: number;
  alternatives: { resource_type: string; category: string; subcategory?: string; score: number }[];
  rationale?: string | null;
}

export interface RawRecognizedEntityItem {
  id: number;
  source_id: number;
  capture_id: number;
  canonical_entity_id: number | null;
  canonical_key: string;
  canonical_name: string;
  category: string;
  subcategory: string | null;
  primary_method: string | null;
  confidence: number;
  mention_count: number;
  surface_forms: string[];
  signals: string[];
  methods: string[];
  evidence: {
    signal?: string;
    method?: string;
    surface_form?: string;
    excerpt?: string;
    at_ms?: number | null;
    frame_filename?: string | null;
  }[];
}

export interface EvidenceSyncInputs {
  resources: CentralResourceRecord[];
  sources: RawSourceItem[];
  metadata: RawMetadataItem[];
  media: RawMediaItem[];
  visual: RawVisualItem[];
  web: RawWebItem[];
  repo_doc: RawRepoDocItem[];
  understanding: RawUnderstandingItem[];
  explicit_resources: RawExplicitResourceItem[];
  implicit_resources: RawImplicitResourceItem[];
  classifications?: RawClassificationItem[];
  recognized_entities?: RawRecognizedEntityItem[];
  existing_curations: Record<string, { status: EvidenceStatus; curator_note: string | null }>;
  existing_conflicts: Record<string, { status: EvidenceConflictStatus; resolution_choice: string | null; resolution_note: string | null }>;
  last_run_input_hash: string | null;
}

export interface EvidenceMappingPayload {
  evidence_items: Omit<EvidenceItemRecord, 'id' | 'created_at' | 'updated_at'>[];
  conflicts: Omit<EvidenceConflictRecord, 'id' | 'created_at'>[];
  summary: Partial<EvidenceMappingSummary>;
  warnings: string[];
  processing_ms: number;
}

export interface EvidenceMappingBuildResult {
  cached: boolean;
  input_hash: string;
  payload?: EvidenceMappingPayload;
}

const ADOPTED_EVIDENCE_DEPENDENCIES: AdoptedDependencyInfo[] = [
  {
    name: 'fuzzysort',
    version: '3.x',
    license: 'MIT',
    repository: 'https://github.com/farzher/fuzzysort',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Zero-dependency fast fuzzy citation anchoring and W3C-style text-quote fallback matching across noisy OCR, transcript, and document text.',
  },
  {
    name: 'fastest-levenshtein',
    version: '1.x',
    license: 'MIT',
    repository: 'https://github.com/ka-weihe/fastest-levenshtein',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Deterministic edit-distance verification for fuzzy snippet anchors and duplicate evidence similarity guards.',
  },
  {
    name: 'tldts',
    version: '7.6.10',
    license: 'MIT',
    repository: 'https://github.com/remusao/tldts',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Public-suffix-aware domain parsing for authoritative cross-source citation checks and root-domain conflict detection.',
  },
  {
    name: 'node:crypto (SHA-256)',
    version: 'Node 22 stdlib',
    license: 'MIT',
    repository: 'https://github.com/nodejs/node',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Deterministic evidence_key generation, duplicate collapsing, and idempotent sync input hashing.',
  },
  {
    name: 'SQLite3 (WAL mode)',
    version: 'Python stdlib',
    license: 'Public Domain',
    repository: 'https://www.sqlite.org',
    offline_capable: true,
    cached_locally: true,
    purpose: 'Local transactional persistence with FK cascades, reversible curation updates, conflict resolution logs, and audit history.',
  },
];

export function getEvidenceDiagnostics(): EvidenceDiagnostics {
  return {
    engine: 'Hikidashi Deterministic Multi-Source Evidence Mapper v2.6',
    mapping_strategies: [
      'Exact Verbatim Mention & URL Anchoring (Stage 2A)',
      'Recognized Entity Mention Provenance (Stage 2B)',
      'Contextual Inference Clue Tracing (Stage 2C)',
      'Taxonomy Conflict & Ambiguity Auditing (Stage 2D)',
      'Frame-by-Frame OCR & Timestamp Windowing (Stage 1E)',
      'Whisper Speech Segment Alignment (Stage 1D)',
      'Repository Manifest & Document Attribution (Stage 1G)',
      'Web Clean Text Sentence Bounding & Fuzzysort Anchoring (Stage 1F)',
      'Content Understanding Takeaway Attribution (Stage 1H)',
      'Cross-Source Corroboration & Duplicate Citation Collapsing',
      'Reversible Curator Verification, Suppression & Conflict Resolution',
    ],
    offline_only: true,
    external_apis_used: false,
    adopted_dependencies: ADOPTED_EVIDENCE_DEPENDENCIES,
    checked_at: Date.now(),
  };
}

function cleanText(val: string | null | undefined): string {
  if (!val) return '';
  return val.replace(/\s+/g, ' ').trim();
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const remMs = Math.floor((ms % 1000) / 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${remMs}`;
}

function extractContextWindow(fullText: string, matchIndex: number, matchLength: number, windowRadius = 115): string {
  if (!fullText) return '';
  const start = Math.max(0, matchIndex - windowRadius);
  const end = Math.min(fullText.length, matchIndex + matchLength + windowRadius);
  let snippet = fullText.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) snippet = '...' + snippet;
  if (end < fullText.length) snippet = snippet + '...';
  return snippet;
}

function normalizeSnippetKey(text: string): string {
  return cleanText(text).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Anchors a resource term in text via exact word-boundary regex first,
 * falling back to MIT `fuzzysort` + `fastest-levenshtein` validation on
 * chunked sentences when OCR/transcription introduces minor noise.
 */
function anchorTermInText(
  text: string,
  terms: Set<string>
): { matched: string; context: string; fuzzy: boolean } | null {
  if (!text) return null;

  for (const term of terms) {
    if (term.length < 3) continue;
    const re = new RegExp(`\\b${escapeRegex(term)}\\b`, 'i');
    const m = re.exec(text);
    if (m) {
      return {
        matched: m[0],
        context: extractContextWindow(text, m.index, m[0].length, 125),
        fuzzy: false,
      };
    }
  }

  // Fuzzy fallback using fuzzysort + Levenshtein distance guard
  const sentences = text
    .split(/(?<=[.!?;\n])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6 && s.length <= 420);
  if (sentences.length === 0) return null;

  for (const term of terms) {
    if (term.length < 5 || term.includes(' ')) continue;
    const results = fuzzysort.go(term, sentences, { limit: 1, threshold: -50 });
    if (results.length > 0 && results[0].score > -20) {
      const target = results[0].target;
      const words = target.split(/\s+/);
      let bestWord = '';
      let bestDist = Infinity;
      for (const w of words) {
        const cleaned = w.replace(/[^a-zA-Z0-9._-]/g, '');
        if (cleaned.length < 4) continue;
        const d = levenshteinDistance(term.toLowerCase(), cleaned.toLowerCase());
        if (d < bestDist) {
          bestDist = d;
          bestWord = cleaned;
        }
      }
      const maxAllowed = term.length >= 8 ? 2 : 1;
      if (bestWord && bestDist <= maxAllowed) {
        const idx = target.toLowerCase().indexOf(bestWord.toLowerCase());
        return {
          matched: bestWord,
          context: extractContextWindow(target, Math.max(0, idx), bestWord.length, 125),
          fuzzy: true,
        };
      }
    }
  }

  return null;
}

export function computeEvidenceInputHash(inputs: EvidenceSyncInputs): string {
  const h = crypto.createHash('sha256');
  for (const r of inputs.resources) {
    h.update(`${r.id}:${r.registry_key}:${r.canonical_name}:${r.canonical_url}:${r.resource_type};`);
  }
  h.update(`s:${inputs.sources.length};`);
  h.update(`exp:${inputs.explicit_resources.length};`);
  h.update(`imp:${inputs.implicit_resources.length};`);
  h.update(`cls:${(inputs.classifications || []).length};`);
  h.update(`ent:${(inputs.recognized_entities || []).length};`);
  h.update(`med:${inputs.media.length};`);
  h.update(`vis:${inputs.visual.length};`);
  h.update(`web:${inputs.web.length};`);
  h.update(`rep:${inputs.repo_doc.length};`);
  h.update(`und:${inputs.understanding.length};`);
  for (const [k, v] of Object.entries(inputs.existing_curations).sort()) {
    h.update(`c:${k}:${v.status}:${v.curator_note};`);
  }
  for (const [k, v] of Object.entries(inputs.existing_conflicts).sort()) {
    h.update(`conf:${k}:${v.status}:${v.resolution_choice};`);
  }
  return h.digest('hex');
}

export function buildEvidenceMapping(
  inputs: EvidenceSyncInputs,
  options: { force?: boolean } = {}
): EvidenceMappingBuildResult {
  const startTime = Date.now();
  const inputHash = computeEvidenceInputHash(inputs);

  if (!options.force && inputs.last_run_input_hash && inputs.last_run_input_hash === inputHash) {
    return {
      cached: true,
      input_hash: inputHash,
    };
  }

  const sourcesById = new Map<number, RawSourceItem>();
  for (const s of inputs.sources) sourcesById.set(s.id, s);

  const metadataBySource = new Map<number, RawMetadataItem>();
  for (const m of inputs.metadata) metadataBySource.set(m.source_id, m);

  const mediaBySource = new Map<number, RawMediaItem>();
  for (const m of inputs.media) mediaBySource.set(m.source_id, m);

  const visualBySource = new Map<number, RawVisualItem>();
  for (const v of inputs.visual) visualBySource.set(v.source_id, v);

  const webBySource = new Map<number, RawWebItem>();
  for (const w of inputs.web) webBySource.set(w.source_id, w);

  const repoDocBySource = new Map<number, RawRepoDocItem>();
  for (const rd of inputs.repo_doc) repoDocBySource.set(rd.source_id, rd);

  const understandingBySource = new Map<number, RawUnderstandingItem>();
  for (const u of inputs.understanding) understandingBySource.set(u.source_id, u);

  const classificationById = new Map<number, RawClassificationItem>();
  const classificationByName = new Map<string, RawClassificationItem>();
  for (const c of inputs.classifications || []) {
    classificationById.set(c.id, c);
    classificationByName.set(c.display_name.toLowerCase().trim(), c);
  }

  const recEntitiesByCanonicalId = new Map<number, RawRecognizedEntityItem[]>();
  for (const reItem of inputs.recognized_entities || []) {
    if (reItem.canonical_entity_id !== null) {
      const list = recEntitiesByCanonicalId.get(reItem.canonical_entity_id) || [];
      list.push(reItem);
      recEntitiesByCanonicalId.set(reItem.canonical_entity_id, list);
    }
  }

  type CandidateEvidence = Omit<EvidenceItemRecord, 'id' | 'created_at' | 'updated_at'>;
  const rawEvidenceList: CandidateEvidence[] = [];
  const warnings: string[] = [];
  let duplicatesCollapsed = 0;

  for (const resource of inputs.resources) {
    if (resource.merged_into_id !== null) continue;

    const resourceEvidence: CandidateEvidence[] = [];
    const resourceSources = new Set<number>();
    for (const sl of resource.source_links || []) {
      resourceSources.add(sl.source_id);
    }

    const searchTerms = new Set<string>();
    const nameClean = cleanText(resource.canonical_name);
    if (nameClean && nameClean.length >= 2) searchTerms.add(nameClean);

    for (const alias of resource.aliases || []) {
      const aVal = cleanText(alias.alias_value);
      if (aVal && aVal.length >= 2 && !aVal.startsWith('http://') && !aVal.startsWith('https://')) {
        searchTerms.add(aVal);
      }
    }

    const domain = resource.domain?.toLowerCase();
    const canonUrl = resource.canonical_url;

    // A. Stage 2A Explicit Discovery Occurrences
    for (const er of inputs.explicit_resources) {
      const match =
        er.canonical_key === resource.registry_key ||
        (canonUrl && er.canonical_url && canonUrl === er.canonical_url) ||
        (domain && er.domain && domain === er.domain) ||
        (nameClean && er.display_name && nameClean.toLowerCase() === er.display_name.toLowerCase());

      if (!match) continue;
      const s = sourcesById.get(er.source_id);
      if (!s) continue;
      resourceSources.add(er.source_id);

      for (const occ of er.occurrences || []) {
        const snippet = cleanText(occ.excerpt || occ.raw_value || er.display_name);
        if (!snippet) continue;
        const loc = occ.location || occ.signal || 'explicit_extraction';
        const kind: EvidenceMentionKind =
          occ.url || occ.signal === 'capture'
            ? 'verbatim_url'
            : occ.signal === 'meta'
            ? 'metadata'
            : occ.signal === 'frame'
            ? 'ocr_frame'
            : occ.signal === 'asr'
            ? 'audio_transcript'
            : occ.signal === 'manifest'
            ? 'repo_manifest'
            : 'verbatim_name';

        const locType: EvidenceLocationType =
          occ.timestamp_ms !== undefined
            ? 'timestamp'
            : occ.frame_index !== undefined
            ? 'frame'
            : occ.line_number !== undefined
            ? 'line'
            : 'section';

        const key = crypto
          .createHash('sha256')
          .update(`exp:${resource.id}:${er.source_id}:${kind}:${normalizeSnippetKey(snippet)}`)
          .digest('hex')
          .slice(0, 32);

        resourceEvidence.push({
          registry_id: resource.id,
          source_id: er.source_id,
          capture_id: er.capture_id,
          evidence_key: key,
          stage_origin: 'stage_2a_explicit',
          mention_kind: kind,
          location_type: locType,
          location_value: loc,
          timestamp_ms: occ.timestamp_ms ?? null,
          frame_index: occ.frame_index ?? null,
          frame_filename: occ.frame_index !== undefined ? `frame_${String(occ.frame_index).padStart(2, '0')}.jpg` : null,
          line_number: occ.line_number ?? null,
          verbatim_snippet: snippet.slice(0, 220),
          context_window: occ.method ? `[${occ.method}] ${snippet}` : snippet,
          confidence_score: Math.min(1.0, Math.max(0.7, er.confidence)),
          is_primary: false,
          is_corroborated: false,
          quality_flag: 'single_source',
          status: 'active',
          occurrence_count: 1,
          curator_note: null,
          canonical_name: resource.canonical_name,
          resource_type: resource.resource_type,
          category: resource.category,
          platform: s.platform,
          source_type: s.source_type,
          capture_title: s.capture_title,
          linked_shortcode: s.linked_shortcode,
        });
      }
    }

    // B. Stage 2B Recognized Entity Mentions (linked via central_resource_entity_links)
    for (const entLink of resource.entity_links || []) {
      const recItems = recEntitiesByCanonicalId.get(entLink.canonical_entity_id) || [];
      for (const reItem of recItems) {
        const s = sourcesById.get(reItem.source_id);
        if (!s) continue;
        resourceSources.add(reItem.source_id);

        for (const ev of reItem.evidence || []) {
          const surface = cleanText(ev.surface_form || reItem.canonical_name);
          const excerpt = cleanText(ev.excerpt || `${reItem.canonical_name} (${reItem.category})`);
          if (!excerpt) continue;
          const method = ev.method || reItem.primary_method || 'entity_recognition';
          const sig = ev.signal || 'entity';
          const locLabel = ev.frame_filename
            ? `Frame (${ev.frame_filename})`
            : ev.at_ms !== null && ev.at_ms !== undefined
            ? `@ ${formatTime(ev.at_ms)}`
            : `${sig} · ${method}`;
          const locType: EvidenceLocationType = ev.frame_filename
            ? 'frame'
            : ev.at_ms !== null && ev.at_ms !== undefined
            ? 'timestamp'
            : 'section';

          const key = crypto
            .createHash('sha256')
            .update(`ent:${resource.id}:${reItem.source_id}:${method}:${normalizeSnippetKey(excerpt)}`)
            .digest('hex')
            .slice(0, 32);

          resourceEvidence.push({
            registry_id: resource.id,
            source_id: reItem.source_id,
            capture_id: reItem.capture_id,
            evidence_key: key,
            stage_origin: 'stage_2b_entity_mention',
            mention_kind: 'entity_mention',
            location_type: locType,
            location_value: locLabel,
            timestamp_ms: ev.at_ms ?? null,
            frame_index: null,
            frame_filename: ev.frame_filename ?? null,
            line_number: null,
            verbatim_snippet: surface.slice(0, 220),
            context_window: `[${method} · ${reItem.category}] ${excerpt}`,
            confidence_score: Math.min(0.99, Math.max(0.65, reItem.confidence * (entLink.similarity || 1))),
            is_primary: false,
            is_corroborated: false,
            quality_flag: 'single_source',
            status: 'active',
            occurrence_count: 1,
            curator_note: null,
            canonical_name: resource.canonical_name,
            resource_type: resource.resource_type,
            category: resource.category,
            platform: s.platform,
            source_type: s.source_type,
            capture_title: s.capture_title,
            linked_shortcode: s.linked_shortcode,
          });
        }
      }
    }

    // C. Stage 2C Implicit Discovery Evidence
    for (const ir of inputs.implicit_resources) {
      const match =
        ir.canonical_key === resource.registry_key ||
        (canonUrl && ir.canonical_url && canonUrl === ir.canonical_url) ||
        (nameClean && ir.display_name && nameClean.toLowerCase() === ir.display_name.toLowerCase());

      if (!match) continue;
      const s = sourcesById.get(ir.source_id);
      if (!s) continue;
      resourceSources.add(ir.source_id);

      for (const ev of ir.evidence || []) {
        const snippet = cleanText(ev.excerpt || ev.summary || ir.rationale || ir.display_name);
        if (!snippet) continue;
        const key = crypto
          .createHash('sha256')
          .update(`imp:${resource.id}:${ir.source_id}:${ev.clue_type}:${normalizeSnippetKey(snippet)}`)
          .digest('hex')
          .slice(0, 32);

        resourceEvidence.push({
          registry_id: resource.id,
          source_id: ir.source_id,
          capture_id: ir.capture_id,
          evidence_key: key,
          stage_origin: 'stage_2c_implicit',
          mention_kind: 'inference_clue',
          location_type: 'inferential',
          location_value: ev.clue_type ? `Contextual clue (${ev.clue_type})` : 'Contextual inference',
          timestamp_ms: null,
          frame_index: null,
          frame_filename: null,
          line_number: null,
          verbatim_snippet: snippet.slice(0, 220),
          context_window: (ir.rationale ? `${ir.rationale} — ` : '') + snippet,
          confidence_score: Math.min(0.92, Math.max(0.65, ir.confidence)),
          is_primary: false,
          is_corroborated: false,
          quality_flag: 'inferred_only',
          status: 'active',
          occurrence_count: 1,
          curator_note: null,
          canonical_name: resource.canonical_name,
          resource_type: resource.resource_type,
          category: resource.category,
          platform: s.platform,
          source_type: s.source_type,
          capture_title: s.capture_title,
          linked_shortcode: s.linked_shortcode,
        });
      }
    }

    // D. Deep-Scan Upstream Stage 1 Sources (Media, Visual, Repo/Doc, Web, Metadata, Understanding)
    for (const sourceId of resourceSources) {
      const s = sourcesById.get(sourceId);
      if (!s) continue;

      // 1. Media Audio Transcript Segments (Stage 1D)
      const media = mediaBySource.get(sourceId);
      if (media && media.segments && media.segments.length > 0) {
        for (const seg of media.segments) {
          const hit = anchorTermInText(seg.text || '', searchTerms);
          if (!hit) continue;
          const key = crypto
            .createHash('sha256')
            .update(`media:${resource.id}:${sourceId}:${normalizeSnippetKey(hit.matched)}`)
            .digest('hex')
            .slice(0, 32);

          resourceEvidence.push({
            registry_id: resource.id,
            source_id: sourceId,
            capture_id: s.capture_id,
            evidence_key: key,
            stage_origin: 'stage_1d_media_asr',
            mention_kind: 'audio_transcript',
            location_type: 'timestamp',
            location_value: `${formatTime(seg.start_ms)} - ${formatTime(seg.end_ms)}${hit.fuzzy ? ' (fuzzy)' : ''}`,
            timestamp_ms: seg.start_ms,
            frame_index: null,
            frame_filename: null,
            line_number: null,
            verbatim_snippet: hit.matched,
            context_window: hit.context,
            confidence_score: hit.fuzzy ? 0.78 : 0.88,
            is_primary: false,
            is_corroborated: false,
            quality_flag: 'single_source',
            status: 'active',
            occurrence_count: 1,
            curator_note: null,
            canonical_name: resource.canonical_name,
            resource_type: resource.resource_type,
            category: resource.category,
            platform: s.platform,
            source_type: s.source_type,
            capture_title: s.capture_title,
            linked_shortcode: s.linked_shortcode,
          });
        }
      }

      // 2. Visual OCR Frames (Stage 1E)
      const visual = visualBySource.get(sourceId);
      if (visual && visual.frames && visual.frames.length > 0) {
        for (const frame of visual.frames) {
          let frameMatched = false;

          for (const u of frame.detected_urls || []) {
            if ((canonUrl && u.includes(canonUrl)) || (domain && u.includes(domain))) {
              const key = crypto
                .createHash('sha256')
                .update(`visual_url:${resource.id}:${sourceId}:${normalizeSnippetKey(u)}`)
                .digest('hex')
                .slice(0, 32);

              resourceEvidence.push({
                registry_id: resource.id,
                source_id: sourceId,
                capture_id: s.capture_id,
                evidence_key: key,
                stage_origin: 'stage_1e_visual_ocr',
                mention_kind: 'verbatim_url',
                location_type: 'frame',
                location_value: `Frame #${frame.index + 1} @ ${formatTime(frame.at_ms)}`,
                timestamp_ms: frame.at_ms,
                frame_index: frame.index,
                frame_filename: frame.frame_filename || `frame_${String(frame.index).padStart(2, '0')}.jpg`,
                line_number: null,
                verbatim_snippet: u,
                context_window: `On-screen URL detected: ${u} (at ${formatTime(frame.at_ms)})`,
                confidence_score: 0.95,
                is_primary: false,
                is_corroborated: false,
                quality_flag: 'single_source',
                status: 'active',
                occurrence_count: 1,
                curator_note: null,
                canonical_name: resource.canonical_name,
                resource_type: resource.resource_type,
                category: resource.category,
                platform: s.platform,
                source_type: s.source_type,
                capture_title: s.capture_title,
                linked_shortcode: s.linked_shortcode,
              });
              frameMatched = true;
              break;
            }
          }

          if (!frameMatched && frame.ocr_text) {
            const hit = anchorTermInText(frame.ocr_text, searchTerms);
            if (hit) {
              const key = crypto
                .createHash('sha256')
                .update(`visual_ocr:${resource.id}:${sourceId}:${normalizeSnippetKey(hit.matched)}`)
                .digest('hex')
                .slice(0, 32);

              resourceEvidence.push({
                registry_id: resource.id,
                source_id: sourceId,
                capture_id: s.capture_id,
                evidence_key: key,
                stage_origin: 'stage_1e_visual_ocr',
                mention_kind: 'ocr_frame',
                location_type: 'frame',
                location_value: `Frame #${frame.index + 1} @ ${formatTime(frame.at_ms)}${hit.fuzzy ? ' (fuzzy)' : ''}`,
                timestamp_ms: frame.at_ms,
                frame_index: frame.index,
                frame_filename: frame.frame_filename || `frame_${String(frame.index).padStart(2, '0')}.jpg`,
                line_number: null,
                verbatim_snippet: hit.matched,
                context_window: hit.context,
                confidence_score: hit.fuzzy ? 0.8 : 0.91,
                is_primary: false,
                is_corroborated: false,
                quality_flag: 'single_source',
                status: 'active',
                occurrence_count: 1,
                curator_note: null,
                canonical_name: resource.canonical_name,
                resource_type: resource.resource_type,
                category: resource.category,
                platform: s.platform,
                source_type: s.source_type,
                capture_title: s.capture_title,
                linked_shortcode: s.linked_shortcode,
              });
            }
          }
        }
      }

      // 3. Repository Manifests & Document Text (Stage 1G)
      const repoDoc = repoDocBySource.get(sourceId);
      if (repoDoc) {
        const repoMeta = repoDoc.repo_metadata || {};
        const manifests = repoMeta.manifests || [];
        const dependencies = repoMeta.dependencies || [];
        const cleanDoc = cleanText(repoDoc.clean_text);

        for (const dep of dependencies) {
          for (const term of searchTerms) {
            if (dep.toLowerCase() === term.toLowerCase() || (term.length >= 4 && dep.toLowerCase().includes(term.toLowerCase()))) {
              const key = crypto
                .createHash('sha256')
                .update(`repo_dep:${resource.id}:${sourceId}:${normalizeSnippetKey(dep)}`)
                .digest('hex')
                .slice(0, 32);

              resourceEvidence.push({
                registry_id: resource.id,
                source_id: sourceId,
                capture_id: s.capture_id,
                evidence_key: key,
                stage_origin: 'stage_1g_repo_doc',
                mention_kind: 'repo_manifest',
                location_type: 'line',
                location_value: manifests.length > 0 ? `Manifest (${manifests.join(', ')})` : 'Dependency list',
                timestamp_ms: null,
                frame_index: null,
                frame_filename: null,
                line_number: 1,
                verbatim_snippet: dep,
                context_window: `Project dependency declared in repository: "${dep}"`,
                confidence_score: 0.96,
                is_primary: false,
                is_corroborated: false,
                quality_flag: 'single_source',
                status: 'active',
                occurrence_count: 1,
                curator_note: null,
                canonical_name: resource.canonical_name,
                resource_type: resource.resource_type,
                category: resource.category,
                platform: s.platform,
                source_type: s.source_type,
                capture_title: s.capture_title,
                linked_shortcode: s.linked_shortcode,
              });
              break;
            }
          }
        }

        if (cleanDoc) {
          const hit = anchorTermInText(cleanDoc, searchTerms);
          if (hit) {
            const key = crypto
              .createHash('sha256')
              .update(`repo_doc_text:${resource.id}:${sourceId}:${normalizeSnippetKey(hit.matched)}`)
              .digest('hex')
              .slice(0, 32);

            resourceEvidence.push({
              registry_id: resource.id,
              source_id: sourceId,
              capture_id: s.capture_id,
              evidence_key: key,
              stage_origin: 'stage_1g_repo_doc',
              mention_kind: 'repo_doc',
              location_type: 'section',
              location_value: `${repoDoc.title ? `Document (${repoDoc.title.slice(0, 40)})` : 'Repository Document'}${hit.fuzzy ? ' (fuzzy)' : ''}`,
              timestamp_ms: null,
              frame_index: null,
              frame_filename: null,
              line_number: null,
              verbatim_snippet: hit.matched,
              context_window: hit.context,
              confidence_score: hit.fuzzy ? 0.82 : 0.93,
              is_primary: false,
              is_corroborated: false,
              quality_flag: 'single_source',
              status: 'active',
              occurrence_count: 1,
              curator_note: null,
              canonical_name: resource.canonical_name,
              resource_type: resource.resource_type,
              category: resource.category,
              platform: s.platform,
              source_type: s.source_type,
              capture_title: s.capture_title,
              linked_shortcode: s.linked_shortcode,
            });
          }
        }
      }

      // 4. Web Article Clean Text (Stage 1F)
      const web = webBySource.get(sourceId);
      if (web) {
        const cleanWeb = cleanText(web.clean_text || web.excerpt);
        const hit = anchorTermInText(cleanWeb, searchTerms);
        if (hit) {
          const key = crypto
            .createHash('sha256')
            .update(`web_text:${resource.id}:${sourceId}:${normalizeSnippetKey(hit.matched)}`)
            .digest('hex')
            .slice(0, 32);

          resourceEvidence.push({
            registry_id: resource.id,
            source_id: sourceId,
            capture_id: s.capture_id,
            evidence_key: key,
            stage_origin: 'stage_1f_web_content',
            mention_kind: 'web_excerpt',
            location_type: 'section',
            location_value: `${web.title ? `Web Article (${web.title.slice(0, 40)})` : 'Web Page Content'}${hit.fuzzy ? ' (fuzzy)' : ''}`,
            timestamp_ms: null,
            frame_index: null,
            frame_filename: null,
            line_number: null,
            verbatim_snippet: hit.matched,
            context_window: hit.context,
            confidence_score: hit.fuzzy ? 0.79 : 0.89,
            is_primary: false,
            is_corroborated: false,
            quality_flag: 'single_source',
            status: 'active',
            occurrence_count: 1,
            curator_note: null,
            canonical_name: resource.canonical_name,
            resource_type: resource.resource_type,
            category: resource.category,
            platform: s.platform,
            source_type: s.source_type,
            capture_title: s.capture_title,
            linked_shortcode: s.linked_shortcode,
          });
        }
      }

      // 5. Source Metadata (Stage 1C)
      const meta = metadataBySource.get(sourceId);
      if (meta) {
        const metaText = cleanText(`${meta.title || ''} ${meta.description || ''}`);
        const hit = anchorTermInText(metaText, searchTerms);
        if (hit) {
          const key = crypto
            .createHash('sha256')
            .update(`metadata:${resource.id}:${sourceId}:${normalizeSnippetKey(hit.matched)}`)
            .digest('hex')
            .slice(0, 32);

          resourceEvidence.push({
            registry_id: resource.id,
            source_id: sourceId,
            capture_id: s.capture_id,
            evidence_key: key,
            stage_origin: 'stage_1c_metadata',
            mention_kind: 'metadata',
            location_type: 'meta_tag',
            location_value: meta.title?.toLowerCase().includes(hit.matched.toLowerCase()) ? 'meta:title' : 'meta:description',
            timestamp_ms: null,
            frame_index: null,
            frame_filename: null,
            line_number: null,
            verbatim_snippet: hit.matched,
            context_window: hit.context,
            confidence_score: 0.85,
            is_primary: false,
            is_corroborated: false,
            quality_flag: 'single_source',
            status: 'active',
            occurrence_count: 1,
            curator_note: null,
            canonical_name: resource.canonical_name,
            resource_type: resource.resource_type,
            category: resource.category,
            platform: s.platform,
            source_type: s.source_type,
            capture_title: s.capture_title,
            linked_shortcode: s.linked_shortcode,
          });
        }
      }

      // 6. Content Understanding Takeaways (Stage 1H)
      const under = understandingBySource.get(sourceId);
      if (under) {
        const underText = cleanText(
          `${under.headline || ''} ${under.concise_summary || ''} ${(under.topics || []).join(' ')} ${(under.keywords || []).join(' ')}`
        );
        const hit = anchorTermInText(underText, searchTerms);
        if (hit) {
          const key = crypto
            .createHash('sha256')
            .update(`understanding:${resource.id}:${sourceId}:${normalizeSnippetKey(hit.matched)}`)
            .digest('hex')
            .slice(0, 32);

          resourceEvidence.push({
            registry_id: resource.id,
            source_id: sourceId,
            capture_id: s.capture_id,
            evidence_key: key,
            stage_origin: 'stage_1h_content_understanding',
            mention_kind: 'content_takeaway',
            location_type: 'section',
            location_value: `Structured Takeaway / Topic${hit.fuzzy ? ' (fuzzy)' : ''}`,
            timestamp_ms: null,
            frame_index: null,
            frame_filename: null,
            line_number: null,
            verbatim_snippet: hit.matched,
            context_window: hit.context,
            confidence_score: hit.fuzzy ? 0.75 : 0.81,
            is_primary: false,
            is_corroborated: false,
            quality_flag: 'single_source',
            status: 'active',
            occurrence_count: 1,
            curator_note: null,
            canonical_name: resource.canonical_name,
            resource_type: resource.resource_type,
            category: resource.category,
            platform: s.platform,
            source_type: s.source_type,
            capture_title: s.capture_title,
            linked_shortcode: s.linked_shortcode,
          });
        }
      }
    }

    // Deduplicate & collapse repeated citations into occurrence_count
    const dedupedMap = new Map<string, CandidateEvidence>();
    for (const item of resourceEvidence) {
      if (dedupedMap.has(item.evidence_key)) {
        const existing = dedupedMap.get(item.evidence_key)!;
        existing.occurrence_count += 1;
        duplicatesCollapsed += 1;
        if (item.location_value && !existing.location_value.includes(item.location_value)) {
          existing.location_value = `${existing.location_value}, ${item.location_value}`.slice(0, 200);
        }
      } else {
        dedupedMap.set(item.evidence_key, { ...item });
      }
    }
    const dedupedList = Array.from(dedupedMap.values());

    // Missing evidence fallback (never silently drop a canonical resource)
    if (dedupedList.length === 0) {
      const fallbackSourceId = resource.source_links?.[0]?.source_id ?? inputs.sources[0]?.id ?? 1;
      const s = sourcesById.get(fallbackSourceId);
      const fallbackKey = crypto
        .createHash('sha256')
        .update(`fallback:${resource.id}:${fallbackSourceId}`)
        .digest('hex')
        .slice(0, 32);

      warnings.push(`Resource "${resource.canonical_name}" (#${resource.id}) has no verbatim excerpt — flagged missing_verbatim.`);

      dedupedList.push({
        registry_id: resource.id,
        source_id: fallbackSourceId,
        capture_id: s?.capture_id ?? 1,
        evidence_key: fallbackKey,
        stage_origin: resource.origin_scope === 'implicit' ? 'stage_2c_implicit' : 'stage_2a_explicit',
        mention_kind: resource.origin_scope === 'implicit' ? 'inference_clue' : 'verbatim_name',
        location_type: 'inferential',
        location_value: 'Canonical resource register index (no verbatim match)',
        timestamp_ms: null,
        frame_index: null,
        frame_filename: null,
        line_number: null,
        verbatim_snippet: resource.canonical_name,
        context_window: `Indexed canonical resource without direct verbatim quote: ${resource.canonical_name} (${resource.category} / ${resource.resource_type})`,
        confidence_score: Math.min(0.6, resource.confidence),
        is_primary: true,
        is_corroborated: false,
        quality_flag: 'missing_verbatim',
        status: 'active',
        occurrence_count: 1,
        curator_note: null,
        canonical_name: resource.canonical_name,
        resource_type: resource.resource_type,
        category: resource.category,
        platform: s?.platform,
        source_type: s?.source_type,
        capture_title: s?.capture_title,
        linked_shortcode: s?.linked_shortcode,
      });
    }

    const distinctSources = new Set(dedupedList.map((d) => d.source_id));
    const isCorroborated = distinctSources.size >= 2;

    dedupedList.sort((a, b) => {
      const aVerbatim = a.mention_kind !== 'inference_clue' ? 1 : 0;
      const bVerbatim = b.mention_kind !== 'inference_clue' ? 1 : 0;
      if (aVerbatim !== bVerbatim) return bVerbatim - aVerbatim;
      return b.confidence_score - a.confidence_score;
    });

    if (dedupedList.length > 0) {
      dedupedList[0].is_primary = true;
    }

    for (const item of dedupedList) {
      item.is_corroborated = isCorroborated;

      if (item.quality_flag !== 'inferred_only' && item.quality_flag !== 'missing_verbatim') {
        if (isCorroborated) {
          item.quality_flag = 'corroborated';
        } else if (item.context_window.length < 25) {
          item.quality_flag = 'weak_context';
        } else {
          item.quality_flag = 'single_source';
        }
      }

      if (inputs.existing_curations[item.evidence_key]) {
        const cur = inputs.existing_curations[item.evidence_key];
        item.status = cur.status;
        item.curator_note = cur.curator_note;
      }

      rawEvidenceList.push(item);
    }
  }

  // Conflict Detection (Domain mismatches + Taxonomy disputes)
  type CandidateConflict = Omit<EvidenceConflictRecord, 'id' | 'created_at'>;
  const conflictsList: CandidateConflict[] = [];

  const evidenceByResource = new Map<number, CandidateEvidence[]>();
  for (const ev of rawEvidenceList) {
    const list = evidenceByResource.get(ev.registry_id) || [];
    list.push(ev);
    evidenceByResource.set(ev.registry_id, list);
  }

  const GENERIC_HOSTS = new Set([
    'github.com',
    'instagram.com',
    'youtube.com',
    'reddit.com',
    'x.com',
    'twitter.com',
    'npmjs.com',
    'pypi.org',
  ]);

  for (const resource of inputs.resources) {
    if (resource.merged_into_id !== null) continue;
    const items = evidenceByResource.get(resource.id) || [];
    if (items.length === 0) continue;

    // 1. Conflicting root domains cited across evidence URLs
    const domainsFound = new Map<string, CandidateEvidence>();
    for (const item of items) {
      const urlMatch =
        item.verbatim_snippet.match(/https?:\/\/[^\s"'<>]+/i) ||
        item.context_window.match(/https?:\/\/[^\s"'<>]+/i);
      if (urlMatch) {
        const p = parseDomain(urlMatch[0]);
        const rootDomain = p.domain ? p.domain.toLowerCase() : null;
        if (rootDomain && !GENERIC_HOSTS.has(rootDomain)) {
          domainsFound.set(rootDomain, item);
        }
      }
    }

    if (domainsFound.size >= 2) {
      const domainEntries = Array.from(domainsFound.entries());
      const [domA] = domainEntries[0];
      const [domB] = domainEntries[1];
      const confKey = `${resource.id}:domain_mismatch:${domA}:${domB}`;
      const prev = inputs.existing_conflicts[confKey];

      conflictsList.push({
        registry_id: resource.id,
        conflict_type: 'domain_mismatch',
        severity: 'high',
        left_evidence_id: null,
        right_evidence_id: null,
        left_value: domA,
        right_value: domB,
        explanation: `Conflicting authoritative root domains discovered for "${resource.canonical_name}": "${domA}" vs "${domB}".`,
        status: prev?.status ?? 'pending',
        resolution_choice: prev?.resolution_choice ?? null,
        resolution_note: prev?.resolution_note ?? null,
        resolved_at: prev?.status && prev.status !== 'pending' ? Date.now() : null,
        canonical_name: resource.canonical_name,
        resource_type: resource.resource_type,
      });
    }

    // 2. Resource Type & Taxonomy Disputes
    const cls =
      (resource.primary_classification_id ? classificationById.get(resource.primary_classification_id) : null) ||
      classificationByName.get(resource.canonical_name.toLowerCase().trim());
    if (cls) {
      if (
        cls.prior_type &&
        cls.resource_type &&
        cls.prior_type !== cls.resource_type &&
        cls.prior_type !== 'website' &&
        cls.prior_type !== 'other'
      ) {
        const confKey = `${resource.id}:type_mismatch:${cls.prior_type}:${cls.resource_type}`;
        const prev = inputs.existing_conflicts[confKey];

        conflictsList.push({
          registry_id: resource.id,
          conflict_type: 'type_mismatch',
          severity: 'medium',
          left_evidence_id: null,
          right_evidence_id: null,
          left_value: cls.prior_type,
          right_value: cls.resource_type,
          explanation: `Disputed taxonomy for "${resource.canonical_name}": initially discovered as "${cls.prior_type}" but unified classification resolved to "${cls.resource_type}".`,
          status: prev?.status ?? 'pending',
          resolution_choice: prev?.resolution_choice ?? null,
          resolution_note: prev?.resolution_note ?? null,
          resolved_at: prev?.status && prev.status !== 'pending' ? Date.now() : null,
          canonical_name: resource.canonical_name,
          resource_type: resource.resource_type,
        });
      }

      for (const alt of cls.alternatives || []) {
        if (alt.score >= 0.42 && alt.resource_type !== cls.resource_type) {
          const confKey = `${resource.id}:type_mismatch:${cls.resource_type}:${alt.resource_type}`;
          const prev = inputs.existing_conflicts[confKey];

          conflictsList.push({
            registry_id: resource.id,
            conflict_type: 'type_mismatch',
            severity: 'low',
            left_evidence_id: null,
            right_evidence_id: null,
            left_value: cls.resource_type,
            right_value: alt.resource_type,
            explanation: `Close taxonomy ambiguity for "${resource.canonical_name}": classified as "${cls.resource_type}" (${(cls.confidence * 100).toFixed(0)}%), with competitive alternative "${alt.resource_type}" (${(alt.score * 100).toFixed(0)}%).`,
            status: prev?.status ?? 'pending',
            resolution_choice: prev?.resolution_choice ?? null,
            resolution_note: prev?.resolution_note ?? null,
            resolved_at: prev?.status && prev.status !== 'pending' ? Date.now() : null,
            canonical_name: resource.canonical_name,
            resource_type: resource.resource_type,
          });
          break;
        }
      }
    }
  }

  const coveredResources = new Set(rawEvidenceList.filter((e) => e.status !== 'suppressed').map((e) => e.registry_id));
  const corroboratedResources = new Set(rawEvidenceList.filter((e) => e.is_corroborated && e.status !== 'suppressed').map((e) => e.registry_id));
  const VERBATIM_KINDS = new Set<string>([
    'verbatim_url',
    'verbatim_name',
    'domain_citation',
    'ocr_frame',
    'audio_transcript',
    'repo_manifest',
    'repo_doc',
    'web_excerpt',
    'entity_mention',
  ]);
  const verbatimItems = rawEvidenceList.filter(
    (e) =>
      VERBATIM_KINDS.has(e.mention_kind) &&
      e.quality_flag !== 'missing_verbatim' &&
      e.status !== 'suppressed'
  );
  const suppressedItems = rawEvidenceList.filter((e) => e.status === 'suppressed');
  const missingVerbatimResources = new Set(rawEvidenceList.filter((e) => e.quality_flag === 'missing_verbatim').map((e) => e.registry_id));

  const processingMs = Date.now() - startTime;
  const coverageRate = inputs.resources.length > 0 ? Number((coveredResources.size / inputs.resources.length).toFixed(3)) : 0;

  return {
    cached: false,
    input_hash: inputHash,
    payload: {
      evidence_items: rawEvidenceList,
      conflicts: conflictsList,
      summary: {
        total_evidence_count: rawEvidenceList.length,
        resources_covered: coveredResources.size,
        resources_total: inputs.resources.length,
        coverage_rate: coverageRate,
        verbatim_count: verbatimItems.length,
        corroborated_resources_count: corroboratedResources.size,
        duplicates_collapsed: duplicatesCollapsed,
        missing_verbatim_count: missingVerbatimResources.size,
        conflicts_detected: conflictsList.length,
        suppressed_count: suppressedItems.length,
      },
      warnings,
      processing_ms: processingMs,
    },
  };
}
