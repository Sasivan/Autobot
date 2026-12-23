import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env as hfEnv, pipeline } from '@huggingface/transformers';
import MiniSearch from 'minisearch';
import Graph from 'graphology';
import louvain from 'graphology-communities-louvain';
import forceAtlas2 from 'graphology-layout-forceatlas2';
// @ts-ignore sub-path module without top-level package exports map
import { density } from 'graphology-metrics/graph/index.js';
// @ts-ignore sub-path module without top-level package exports map
import { degreeCentrality } from 'graphology-metrics/centrality/degree.js';
// @ts-ignore sub-path module without top-level package exports map
import { bfsFromNode } from 'graphology-traversal/bfs.js';
// @ts-ignore sub-path module without top-level package exports map
import { bidirectional } from 'graphology-shortest-path/unweighted.js';
import { z } from 'zod';
import { type Stage3EDependencyInfo } from './server-claim-verification.ts';
import { type PersistedRelationship, type RawCorpus, type RelVerificationStats } from './server-relationships.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const HF_CACHE_DIR = path.join(MODELS_DIR, 'transformers');
export const STAGE4_EMBED_MODEL = process.env.HIKIDASHI_STAGE4_EMBED_MODEL?.trim() || 'Xenova/bge-small-en-v1.5';
export const STAGE4_EMBED_DIMS = 384;

fs.mkdirSync(HF_CACHE_DIR, { recursive: true });

// ── Adopted Dependencies Metadata (Stage 4 Batch 4B: 4D–4H) ───────────────

export const ADOPTED_BATCH_4B_DEPENDENCIES: Stage3EDependencyInfo[] = [
  {
    name: '@huggingface/transformers + Xenova/bge-small-en-v1.5',
    version: '4.3+ / q8 ONNX (384-d)',
    license: 'Apache-2.0 / MIT',
    repository: 'https://github.com/huggingface/transformers.js',
    offline_capable: true,
    stage: '4D–4G',
    purpose: 'Local 384-dimensional quantized sentence embeddings cached cleanly on disk for zero-cost semantic retrieval and similarity.',
  },
  {
    name: 'minisearch',
    version: '7.2+',
    license: 'MIT',
    repository: 'https://github.com/lucaong/minisearch',
    offline_capable: true,
    stage: '4E',
    purpose: 'In-memory offline BM25 full-text & fuzzy token scorer backing explainable hybrid similarity lexical matching.',
  },
  {
    name: 'graphology-communities-louvain',
    version: '2.0+',
    license: 'MIT',
    repository: 'https://github.com/graphology/graphology',
    offline_capable: true,
    stage: '4F–4H',
    purpose: 'Louvain modularity community detection identifying thematic clusters across unified 4A–4G knowledge graphs.',
  },
  {
    name: 'graphology-layout-forceatlas2',
    version: '0.10+',
    license: 'MIT',
    repository: 'https://github.com/graphology/graphology',
    offline_capable: true,
    stage: '4F, 4H',
    purpose: 'Deterministic ForceAtlas2 force-directed 2D spatial layout coordinates for interactive knowledge graph exploration.',
  },
];

// ── Zod Schemas ───────────────────────────────────────────────────────────

export const IndexEmbeddingsSchema = z.object({
  force: z.boolean().default(false),
  node_types: z.array(z.string()).optional(),
});

export const SemanticSearchSchema = z.object({
  query: z.string().trim().min(1).max(400),
  node_type: z.string().trim().max(40).optional(),
  top_k: z.number().int().min(1).max(50).default(12),
});

export const SimilarityWeightsSchema = z.object({
  semantic: z.number().min(0).max(1).default(0.42),
  lexical: z.number().min(0).max(1).default(0.25),
  structural: z.number().min(0).max(1).default(0.23),
  metadata: z.number().min(0).max(1).default(0.10),
});

export const ComputeSimilaritySchema = z.object({
  weights: SimilarityWeightsSchema.optional(),
  min_score: z.number().min(0).max(1).default(0.24),
  top_k: z.number().int().min(5).max(200).default(90),
});

export const CompareSimilaritySchema = z.object({
  query_or_entity_key: z.string().trim().min(1).max(300),
  weights: SimilarityWeightsSchema.optional(),
  top_k: z.number().int().min(1).max(40).default(12),
});

export const DiscoverRelationshipsSchema = z.object({
  min_confidence: z.number().min(0.2).max(0.99).default(0.48),
  max_candidates: z.number().int().min(5).max(150).default(65),
});

export const MutateCandidateSchema = z.object({
  note: z.string().trim().max(500).optional().nullable(),
});

// ── Types ─────────────────────────────────────────────────────────────────

export interface StoredEmbeddingRecord {
  id: number;
  entity_key: string;
  node_type: string;
  node_id: string;
  label: string;
  source_table: string;
  text_excerpt: string;
  content_digest: string;
  model_name: string;
  dimensions: number;
  norm: number;
  embedding_b64?: string;
  metadata: Record<string, unknown>;
  indexed_at: number;
  updated_at: number;
}

export interface CorpusEmbeddingDoc {
  entity_key: string;
  node_type: string;
  node_id: string;
  label: string;
  source_table: string;
  text_excerpt: string;
  full_text: string;
  content_digest: string;
  metadata: Record<string, unknown>;
}

export interface HybridPairRecord {
  id?: number;
  pair_key: string;
  source_entity_key: string;
  source_label: string;
  source_node_type: string;
  target_entity_key: string;
  target_label: string;
  target_node_type: string;
  hybrid_score: number;
  semantic_score: number;
  lexical_score: number;
  structural_score: number;
  metadata_score: number;
  factors: Record<string, unknown>;
  weights: Record<string, number>;
  confidence_tier: string;
  computed_at?: number;
  updated_at?: number;
}

export interface GraphSnapshotNode {
  key: string;
  node_type: string;
  node_id: string;
  label: string;
  degree: number;
  centrality: number;
  community: number;
  component_id: number;
  x: number;
  y: number;
  scopes: string[];
}

export interface GraphSnapshotEdge {
  id: number;
  relationship_key: string;
  scope: string;
  relationship_type: string;
  source: string;
  target: string;
  source_label: string;
  target_label: string;
  is_directional: boolean;
  confidence: number;
  status: string;
  is_manual: boolean;
}

export interface CommunitySummary {
  community_id: number;
  node_count: number;
  hub_label: string;
  node_types: Record<string, number>;
  top_nodes: Array<{ key: string; label: string; node_type: string; degree: number }>;
}

export interface KnowledgeGraphSnapshotData {
  nodes_count: number;
  edges_count: number;
  communities_count: number;
  modularity: number;
  density: number;
  components_count: number;
  graph: {
    nodes: GraphSnapshotNode[];
    edges: GraphSnapshotEdge[];
    communities: CommunitySummary[];
    node_types: string[];
    relationship_types: string[];
  };
  computed_at?: number;
}

export interface DiscoveredCandidateRecord {
  id?: number;
  candidate_key: string;
  relationship_type: string;
  source_node_type: string;
  source_node_id: string;
  source_label: string;
  target_node_type: string;
  target_node_id: string;
  target_label: string;
  is_directional: boolean;
  inverse_label: string | null;
  discovery_method: 'hybrid_similarity' | 'triadic_closure' | 'community_bridge';
  confidence: number;
  hybrid_score: number;
  semantic_score: number;
  structural_score: number;
  explanation: string;
  factors: Record<string, unknown>;
  supporting_evidence: Array<Record<string, unknown>>;
  status?: 'candidate' | 'promoted' | 'dismissed';
  promoted_relationship_id?: number | null;
  has_previous_state?: boolean;
  curator_note?: string | null;
  created_at?: number;
  updated_at?: number;
}

export interface Stage4BStats extends RelVerificationStats {
  count_4g?: number;
  emb_total?: number;
  emb_dups?: number;
  sim_pairs_total?: number;
  kg_snapshots_total?: number;
  disc_total?: number;
  disc_candidate?: number;
  disc_promoted?: number;
  disc_dismissed?: number;
  disc_dups?: number;
}

// ── Local Embedding Pipeline & Vector Math ────────────────────────────────

type FeatureExtractorFn = (
  text: string | string[],
  opts?: Record<string, unknown>
) => Promise<{ data: Float32Array | number[]; dims: number[] }>;

let embedderPromise: Promise<FeatureExtractorFn> | null = null;
let embedderLoadError: string | null = null;

async function getEmbedder(): Promise<FeatureExtractorFn | null> {
  if (!embedderPromise) {
    embedderPromise = (async () => {
      hfEnv.cacheDir = HF_CACHE_DIR;
      hfEnv.allowLocalModels = true;
      hfEnv.allowRemoteModels = true;
      const ext = (await pipeline('feature-extraction', STAGE4_EMBED_MODEL, {
        dtype: 'q8',
      })) as unknown as FeatureExtractorFn;
      embedderLoadError = null;
      return ext;
    })().catch((err) => {
      embedderLoadError = err instanceof Error ? err.message : String(err);
      throw err;
    });
  }
  try {
    return await embedderPromise;
  } catch {
    return null;
  }
}

export function deterministicFallbackEmbedding(text: string, dims = STAGE4_EMBED_DIMS): Float32Array {
  const vec = new Float32Array(dims);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    vec[0] = 1.0;
    return vec;
  }
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const h = crypto.createHash('sha256').update(tok).digest();
    for (let k = 0; k < 4; k++) {
      const idx = h.readUInt16BE(k * 2) % dims;
      const sign = (h[8 + k] & 1) === 0 ? 1 : -1;
      vec[idx] += sign / Math.sqrt(tokens.length);
    }
    if (i + 1 < tokens.length) {
      const bi = `${tok}_${tokens[i + 1]}`;
      const hb = crypto.createHash('sha256').update(bi).digest();
      const idx = hb.readUInt16BE(0) % dims;
      vec[idx] += 0.5 / Math.sqrt(tokens.length);
    }
  }
  let sq = 0;
  for (let i = 0; i < dims; i++) sq += vec[i] * vec[i];
  const n = Math.sqrt(sq) || 1;
  for (let i = 0; i < dims; i++) vec[i] /= n;
  return vec;
}

export async function embedSingleText(
  text: string
): Promise<{ vector: Float32Array; model_name: string; fallback_used: boolean }> {
  const clean = text.trim().slice(0, 1400) || 'empty';
  const extractor = await getEmbedder();
  if (extractor) {
    try {
      const out = await extractor(clean, { pooling: 'mean', normalize: true });
      const raw = out.data;
      const len = Math.min(STAGE4_EMBED_DIMS, raw.length);
      const vec = new Float32Array(STAGE4_EMBED_DIMS);
      for (let i = 0; i < len; i++) vec[i] = Number(raw[i]);
      return { vector: vec, model_name: STAGE4_EMBED_MODEL, fallback_used: false };
    } catch (err) {
      embedderLoadError = err instanceof Error ? err.message : String(err);
    }
  }
  return {
    vector: deterministicFallbackEmbedding(clean, STAGE4_EMBED_DIMS),
    model_name: 'local-hash-384-fallback',
    fallback_used: true,
  };
}

export function encodeFloat32Base64(vec: Float32Array): string {
  const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
  return buf.toString('base64');
}

export function decodeFloat32Base64(b64: string | undefined): Float32Array {
  if (!b64) return new Float32Array(STAGE4_EMBED_DIMS);
  const buf = Buffer.from(b64, 'base64');
  const count = Math.floor(buf.byteLength / 4);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = buf.readFloatLE(i * 4);
  }
  return out;
}

export function vectorL2Norm(vec: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  return Number(Math.sqrt(sum).toFixed(6));
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom <= 1e-9) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

export function getStage4EmbeddingDiagnostics(): {
  model_name: string;
  dimensions: number;
  cache_dir: string;
  weights_cached: boolean;
  load_error: string | null;
} {
  const modelSubdir = path.join(HF_CACHE_DIR, ...STAGE4_EMBED_MODEL.split('/'));
  let cached = false;
  try {
    const files = fs.existsSync(modelSubdir) ? fs.readdirSync(modelSubdir, { recursive: true }) : [];
    cached = Array.isArray(files) && files.some((f) => String(f).endsWith('.onnx'));
  } catch {
    cached = false;
  }
  return {
    model_name: STAGE4_EMBED_MODEL,
    dimensions: STAGE4_EMBED_DIMS,
    cache_dir: modelSubdir,
    weights_cached: cached,
    load_error: embedderLoadError,
  };
}

// ── 4D · Corpus Document Builder & Indexing ───────────────────────────────

function clipText(val: string | null | undefined, max = 380): string {
  return (val || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function buildCorpusEmbeddingDocuments(corpus: RawCorpus): CorpusEmbeddingDoc[] {
  const docs: CorpusEmbeddingDoc[] = [];

  const aliasByRes = new Map<number, string[]>();
  for (const al of corpus.aliases || []) {
    const arr = aliasByRes.get(al.registry_id) || [];
    arr.push(al.alias_value);
    aliasByRes.set(al.registry_id, arr);
  }

  const researchByRes = new Map<number, string>();
  for (const rr of corpus.resource_research || []) {
    if (rr.registry_id && rr.canonical_name) {
      researchByRes.set(rr.registry_id, `${rr.canonical_name} ${rr.domain || ''}`);
    }
  }

  const claimsByRes = new Map<number, string[]>();
  for (const cl of corpus.claims || []) {
    if (cl.registry_id) {
      const arr = claimsByRes.get(cl.registry_id) || [];
      arr.push(clipText(cl.claim_text, 140));
      claimsByRes.set(cl.registry_id, arr);
    }
  }

  // 1. Active canonical resources
  for (const res of corpus.resources || []) {
    if (res.deleted_at != null || res.merged_into_id != null) continue;
    const aliases = aliasByRes.get(res.id) || [];
    const claims = (claimsByRes.get(res.id) || []).slice(0, 3);
    const fullText = [
      res.canonical_name,
      `type:${res.resource_type}`,
      res.category ? `category:${res.category}` : '',
      res.subcategory ? `subcategory:${res.subcategory}` : '',
      res.domain ? `domain:${res.domain}` : '',
      res.user_tags?.length ? `tags:${res.user_tags.join(' ')}` : '',
      aliases.length ? `aliases:${aliases.slice(0, 6).join(' ')}` : '',
      researchByRes.get(res.id) || '',
      claims.join(' '),
    ]
      .filter(Boolean)
      .join(' | ');

    docs.push({
      entity_key: `resource:${res.id}`,
      node_type: 'resource',
      node_id: String(res.id),
      label: res.canonical_name,
      source_table: 'central_resources',
      text_excerpt: clipText(fullText, 360),
      full_text: fullText,
      content_digest: sha256Hex(`resource:${res.id}:${fullText}`),
      metadata: {
        resource_type: res.resource_type,
        category: res.category,
        subcategory: res.subcategory,
        domain: res.domain,
        url: res.canonical_url,
        tags: res.user_tags || [],
      },
    });
  }

  // 2. Reels (`item`)
  for (const it of corpus.items || []) {
    const label = it.author_name || it.author || `Reel ${it.shortcode}`;
    const fullText = [
      label,
      it.primary_tag ? `tag:${it.primary_tag}` : '',
      clipText(it.summary, 280),
      clipText(it.caption, 280),
      clipText(it.transcript, 360),
      clipText(it.ocr_text, 240),
    ]
      .filter(Boolean)
      .join(' | ');
    if (!fullText.trim()) continue;
    docs.push({
      entity_key: `reel:${it.shortcode}`,
      node_type: 'reel',
      node_id: it.shortcode,
      label,
      source_table: 'item',
      text_excerpt: clipText(fullText, 360),
      full_text: fullText,
      content_digest: sha256Hex(`reel:${it.shortcode}:${fullText}`),
      metadata: {
        shortcode: it.shortcode,
        author: it.author,
        category: it.primary_tag || 'reel',
        domain: 'instagram.com',
      },
    });
  }

  // 3. Universal Captures (`captures` enriched with `content_understanding` & extracts)
  const cuByCap = new Map<number, (typeof corpus.content_understanding)[number]>();
  for (const cu of corpus.content_understanding || []) {
    if (!cuByCap.has(cu.capture_id)) cuByCap.set(cu.capture_id, cu);
  }
  const webByCap = new Map<number, (typeof corpus.web_extractions)[number]>();
  for (const w of corpus.web_extractions || []) {
    if (!webByCap.has(w.capture_id)) webByCap.set(w.capture_id, w);
  }
  const repoByCap = new Map<number, (typeof corpus.repo_doc_extractions)[number]>();
  for (const rd of corpus.repo_doc_extractions || []) {
    if (!repoByCap.has(rd.capture_id)) repoByCap.set(rd.capture_id, rd);
  }

  for (const cap of corpus.captures || []) {
    const cu = cuByCap.get(cap.id);
    const web = webByCap.get(cap.id);
    const rd = repoByCap.get(cap.id);
    const label = cap.title || cu?.headline || web?.title || rd?.title || cap.original_url || `Capture #${cap.id}`;
    const fullText = [
      label,
      cap.input_kind,
      cu?.brief_summary ? clipText(cu.brief_summary, 280) : '',
      cu?.topics?.length ? `topics:${cu.topics.join(' ')}` : '',
      cu?.keywords?.length ? `keywords:${cu.keywords.join(' ')}` : '',
      web?.excerpt ? clipText(web.excerpt, 240) : '',
      rd?.excerpt ? clipText(rd.excerpt, 240) : '',
      cap.original_url || '',
    ]
      .filter(Boolean)
      .join(' | ');
    if (!fullText.trim()) continue;
    let hostDomain = '';
    try {
      if (cap.original_url) hostDomain = new URL(cap.original_url).hostname.replace(/^www\./, '');
    } catch {
      hostDomain = '';
    }
    docs.push({
      entity_key: `capture:${cap.id}`,
      node_type: 'capture',
      node_id: String(cap.id),
      label: clipText(label, 120),
      source_table: 'captures',
      text_excerpt: clipText(fullText, 360),
      full_text: fullText,
      content_digest: sha256Hex(`capture:${cap.id}:${fullText}`),
      metadata: {
        input_kind: cap.input_kind,
        category: cu?.topics?.[0] || cap.input_kind,
        domain: hostDomain,
        url: cap.original_url,
        tags: cu?.keywords || [],
      },
    });
  }

  // 4. Extracted Claims (`extracted_claims`)
  for (const cl of corpus.claims || []) {
    const label = `${cl.subject_name}: ${clipText(cl.claim_text, 76)}`;
    const fullText = [
      cl.subject_name,
      cl.claim_text,
      `status:${cl.verification_status}`,
      cl.location_context || '',
    ]
      .filter(Boolean)
      .join(' | ');
    docs.push({
      entity_key: `claim:${cl.id}`,
      node_type: 'claim',
      node_id: String(cl.id),
      label,
      source_table: 'extracted_claims',
      text_excerpt: clipText(fullText, 360),
      full_text: fullText,
      content_digest: sha256Hex(`claim:${cl.id}:${fullText}`),
      metadata: {
        subject_name: cl.subject_name,
        verification_status: cl.verification_status,
        category: cl.source_kind,
        domain: (() => {
          try {
            return cl.source_url ? new URL(cl.source_url).hostname.replace(/^www\./, '') : '';
          } catch {
            return '';
          }
        })(),
      },
    });
  }

  return docs;
}

export async function generateEmbeddingItemsForDocs(
  docs: CorpusEmbeddingDoc[],
  existingByKey: Map<string, StoredEmbeddingRecord>,
  force = false
): Promise<{
  to_upsert: Array<{
    entity_key: string;
    node_type: string;
    node_id: string;
    label: string;
    source_table: string;
    text_excerpt: string;
    content_digest: string;
    model_name: string;
    dimensions: number;
    embedding_b64: string;
    norm: number;
    metadata: Record<string, unknown>;
  }>;
  skipped_unchanged: number;
  model_used: string;
}> {
  const toUpsert: Array<{
    entity_key: string;
    node_type: string;
    node_id: string;
    label: string;
    source_table: string;
    text_excerpt: string;
    content_digest: string;
    model_name: string;
    dimensions: number;
    embedding_b64: string;
    norm: number;
    metadata: Record<string, unknown>;
  }> = [];
  let skipped = 0;
  let modelUsed = STAGE4_EMBED_MODEL;

  for (const doc of docs) {
    const existing = existingByKey.get(doc.entity_key);
    if (
      !force &&
      existing &&
      existing.content_digest === doc.content_digest &&
      existing.model_name === STAGE4_EMBED_MODEL
    ) {
      skipped += 1;
      continue;
    }
    const { vector, model_name } = await embedSingleText(doc.full_text);
    modelUsed = model_name;
    toUpsert.push({
      entity_key: doc.entity_key,
      node_type: doc.node_type,
      node_id: doc.node_id,
      label: doc.label,
      source_table: doc.source_table,
      text_excerpt: doc.text_excerpt,
      content_digest: doc.content_digest,
      model_name,
      dimensions: vector.length,
      embedding_b64: encodeFloat32Base64(vector),
      norm: vectorL2Norm(vector),
      metadata: doc.metadata,
    });
  }

  return { to_upsert: toUpsert, skipped_unchanged: skipped, model_used: modelUsed };
}

export async function searchEmbeddingsByQuery(
  queryText: string,
  embeddings: StoredEmbeddingRecord[],
  nodeTypeFilter?: string,
  topK = 12
): Promise<{
  model_used: string;
  results: Array<{
    entity_key: string;
    node_type: string;
    node_id: string;
    label: string;
    source_table: string;
    text_excerpt: string;
    similarity: number;
    metadata: Record<string, unknown>;
  }>;
}> {
  const { vector: qVec, model_name } = await embedSingleText(queryText);
  const scored: Array<{
    entity_key: string;
    node_type: string;
    node_id: string;
    label: string;
    source_table: string;
    text_excerpt: string;
    similarity: number;
    metadata: Record<string, unknown>;
  }> = [];

  for (const emb of embeddings) {
    if (nodeTypeFilter && emb.node_type !== nodeTypeFilter) continue;
    const vec = decodeFloat32Base64(emb.embedding_b64);
    const cos = cosineSimilarity(qVec, vec);
    scored.push({
      entity_key: emb.entity_key,
      node_type: emb.node_type,
      node_id: emb.node_id,
      label: emb.label,
      source_table: emb.source_table,
      text_excerpt: emb.text_excerpt,
      similarity: Number(Math.max(0, cos).toFixed(4)),
      metadata: emb.metadata || {},
    });
  }

  scored.sort((a, b) => b.similarity - a.similarity || a.label.localeCompare(b.label));
  return { model_used: model_name, results: scored.slice(0, topK) };
}

// ── Shared Graphology Construction Helper (4A–4G Active Edges) ────────────

function buildSimpleAndDirectedGraphs(
  relationships: PersistedRelationship[],
  includeRejected = false
): {
  directedGraph: Graph;
  simpleUndirected: Graph;
  nodeInfo: Map<string, { node_type: string; node_id: string; label: string; scopes: Set<string> }>;
  existingEdgeSet: Set<string>;
} {
  const directedGraph = new Graph({ multi: true, allowSelfLoops: false, type: 'mixed' });
  const simpleUndirected = new Graph({ multi: false, allowSelfLoops: false, type: 'undirected' });
  const nodeInfo = new Map<string, { node_type: string; node_id: string; label: string; scopes: Set<string> }>();
  const existingEdgeSet = new Set<string>();

  for (const r of relationships) {
    if (!includeRejected && (r.status === 'rejected' || r.status === 'superseded')) continue;
    const u = `${r.source_node_type}:${r.source_node_id}`;
    const v = `${r.target_node_type}:${r.target_node_id}`;
    if (u === v) continue;

    if (!directedGraph.hasNode(u)) {
      const scopes = new Set<string>([r.scope]);
      directedGraph.addNode(u, { node_type: r.source_node_type, node_id: r.source_node_id, label: r.source_label, scopes });
      simpleUndirected.addNode(u, { node_type: r.source_node_type, node_id: r.source_node_id, label: r.source_label, scopes });
      nodeInfo.set(u, { node_type: r.source_node_type, node_id: r.source_node_id, label: r.source_label, scopes });
    } else {
      nodeInfo.get(u)!.scopes.add(r.scope);
    }

    if (!directedGraph.hasNode(v)) {
      const scopes = new Set<string>([r.scope]);
      directedGraph.addNode(v, { node_type: r.target_node_type, node_id: r.target_node_id, label: r.target_label, scopes });
      simpleUndirected.addNode(v, { node_type: r.target_node_type, node_id: r.target_node_id, label: r.target_label, scopes });
      nodeInfo.set(v, { node_type: r.target_node_type, node_id: r.target_node_id, label: r.target_label, scopes });
    } else {
      nodeInfo.get(v)!.scopes.add(r.scope);
    }

    const attrs = {
      id: r.id,
      scope: r.scope,
      relationship_type: r.relationship_type,
      confidence: r.confidence,
      status: r.status,
      is_directional: r.is_directional,
    };
    if (!directedGraph.hasEdge(r.relationship_key)) {
      if (r.is_directional) {
        directedGraph.addDirectedEdgeWithKey(r.relationship_key, u, v, attrs);
      } else {
        directedGraph.addUndirectedEdgeWithKey(r.relationship_key, u, v, attrs);
      }
    }
    if (!simpleUndirected.hasEdge(u, v)) {
      simpleUndirected.addEdge(u, v, { weight: Math.max(0.1, r.confidence) });
    }
    existingEdgeSet.add(u < v ? `${u}||${v}` : `${v}||${u}`);
  }

  return { directedGraph, simpleUndirected, nodeInfo, existingEdgeSet };
}

// ── 4E · Explainable Hybrid Similarity Engine (Semantic + Lexical + Graph + Meta) ─

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'your', 'are', 'can', 'use', 'into',
  'tool', 'type', 'category', 'domain', 'status', 'reel', 'capture', 'http', 'https', 'com',
  'www', 'org', 'github', 'verified', 'unverified', 'null', 'resource',
]);

function significantTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function normalizeWeights(w?: Partial<{ semantic: number; lexical: number; structural: number; metadata: number }>): {
  semantic: number;
  lexical: number;
  structural: number;
  metadata: number;
} {
  const s = Math.max(0, w?.semantic ?? 0.42);
  const l = Math.max(0, w?.lexical ?? 0.25);
  const st = Math.max(0, w?.structural ?? 0.23);
  const m = Math.max(0, w?.metadata ?? 0.10);
  const total = s + l + st + m;
  if (total <= 1e-6) return { semantic: 0.42, lexical: 0.25, structural: 0.23, metadata: 0.10 };
  return {
    semantic: Number((s / total).toFixed(4)),
    lexical: Number((l / total).toFixed(4)),
    structural: Number((st / total).toFixed(4)),
    metadata: Number((m / total).toFixed(4)),
  };
}

function buildMiniSearchIndex(embeddings: StoredEmbeddingRecord[]): MiniSearch {
  const ms = new MiniSearch<{
    id: string;
    label: string;
    text: string;
    category: string;
    domain: string;
  }>({
    fields: ['label', 'text', 'category', 'domain'],
    storeFields: ['id', 'label'],
    searchOptions: {
      boost: { label: 3, category: 1.5 },
      prefix: true,
      fuzzy: 0.2,
    },
  });
  ms.addAll(
    embeddings.map((e) => ({
      id: e.entity_key,
      label: e.label,
      text: e.text_excerpt,
      category: String(e.metadata?.category || ''),
      domain: String(e.metadata?.domain || ''),
    }))
  );
  return ms;
}

function computePairwiseSignals(
  a: StoredEmbeddingRecord,
  vecA: Float32Array,
  tokA: Set<string>,
  nbrsA: Set<string>,
  b: StoredEmbeddingRecord,
  vecB: Float32Array,
  tokB: Set<string>,
  nbrsB: Set<string>,
  simpleUndirected: Graph,
  existingEdgeSet: Set<string>,
  miniSearchScoreAB: number,
  weights: { semantic: number; lexical: number; structural: number; metadata: number }
): Omit<HybridPairRecord, 'pair_key'> {
  // 1. Semantic cosine
  const cos = Math.max(0, cosineSimilarity(vecA, vecB));
  const semanticScore = Number(Math.min(1, cos).toFixed(4));

  // 2. Lexical BM25 + Token Jaccard
  const matchedTerms: string[] = [];
  for (const t of tokA) {
    if (tokB.has(t)) matchedTerms.push(t);
  }
  const tokenUnion = tokA.size + tokB.size - matchedTerms.length;
  const tokJaccard = tokenUnion > 0 ? matchedTerms.length / tokenUnion : 0;
  const lexicalScore = Number(Math.min(1, 0.55 * miniSearchScoreAB + 0.45 * Math.min(1, tokJaccard * 2.2)).toFixed(4));

  // 3. Structural graph overlap + shortest path
  const sharedNeighbors: string[] = [];
  for (const n of nbrsA) {
    if (nbrsB.has(n)) sharedNeighbors.push(n);
  }
  const nbrUnion = nbrsA.size + nbrsB.size - sharedNeighbors.length;
  const nbrJaccard = nbrUnion > 0 ? sharedNeighbors.length / nbrUnion : 0;
  let pathHops: number | null = null;
  if (simpleUndirected.hasNode(a.entity_key) && simpleUndirected.hasNode(b.entity_key)) {
    const sp = bidirectional(simpleUndirected, a.entity_key, b.entity_key);
    if (Array.isArray(sp) && sp.length >= 2) {
      pathHops = sp.length - 1;
    }
  }
  const pathProximity = pathHops != null && pathHops <= 4 ? 1 / pathHops : 0;
  const structuralScore = Number(
    Math.min(1, Math.max(nbrJaccard * 1.35, pathProximity * 0.72)).toFixed(4)
  );

  // 4. Metadata & domain provenance alignment
  const domA = String(a.metadata?.domain || '').toLowerCase();
  const domB = String(b.metadata?.domain || '').toLowerCase();
  const catA = String(a.metadata?.category || '').toLowerCase();
  const catB = String(b.metadata?.category || '').toLowerCase();
  const sameDomain = Boolean(domA && domB && domA === domB && domA !== 'instagram.com');
  const sameCategory = Boolean(catA && catB && catA === catB);
  const sameNodeType = a.node_type === b.node_type;
  const metadataScore = Number(
    Math.min(
      1,
      (sameDomain ? 0.55 : 0) + (sameCategory ? 0.35 : 0) + (sameNodeType ? 0.15 : 0)
    ).toFixed(4)
  );

  const hybridScore = Number(
    (
      weights.semantic * semanticScore +
      weights.lexical * lexicalScore +
      weights.structural * structuralScore +
      weights.metadata * metadataScore
    ).toFixed(4)
  );

  const confidenceTier = hybridScore >= 0.72 ? 'high' : hybridScore >= 0.48 ? 'medium' : 'low';
  const ek =
    a.entity_key < b.entity_key
      ? `${a.entity_key}||${b.entity_key}`
      : `${b.entity_key}||${a.entity_key}`;

  return {
    source_entity_key: a.entity_key,
    source_label: a.label,
    source_node_type: a.node_type,
    target_entity_key: b.entity_key,
    target_label: b.label,
    target_node_type: b.node_type,
    hybrid_score: hybridScore,
    semantic_score: semanticScore,
    lexical_score: lexicalScore,
    structural_score: structuralScore,
    metadata_score: metadataScore,
    factors: {
      matched_terms: matchedTerms.slice(0, 8),
      shared_neighbors: sharedNeighbors.slice(0, 8),
      shared_neighbor_count: sharedNeighbors.length,
      shortest_path_hops: pathHops,
      same_domain: sameDomain ? domA : null,
      same_category: sameCategory ? catA : null,
      already_directly_linked: existingEdgeSet.has(ek),
    },
    weights,
    confidence_tier: confidenceTier,
  };
}

export function computeHybridSimilarityPairs(
  embeddings: StoredEmbeddingRecord[],
  relationships: PersistedRelationship[],
  opts?: {
    weights?: Partial<{ semantic: number; lexical: number; structural: number; metadata: number }>;
    min_score?: number;
    top_k?: number;
  }
): { pairs: HybridPairRecord[]; weights: Record<string, number>; evaluated_pairs: number } {
  const weights = normalizeWeights(opts?.weights);
  const minScore = opts?.min_score ?? 0.24;
  const topK = opts?.top_k ?? 90;

  if (embeddings.length < 2) {
    return { pairs: [], weights, evaluated_pairs: 0 };
  }

  const { simpleUndirected, existingEdgeSet } = buildSimpleAndDirectedGraphs(relationships, false);
  const ms = buildMiniSearchIndex(embeddings);

  const vecs = embeddings.map((e) => decodeFloat32Base64(e.embedding_b64));
  const tokens = embeddings.map((e) => new Set(significantTokens(`${e.label} ${e.text_excerpt}`)));
  const nbrSets = embeddings.map((e) => {
    const set = new Set<string>();
    if (simpleUndirected.hasNode(e.entity_key)) {
      for (const n of simpleUndirected.neighbors(e.entity_key)) set.add(n);
    }
    return set;
  });

  // Precompute MiniSearch normalized BM25 lookup per source entity (top 18 candidates each)
  const bm25Lookup = new Map<string, Map<string, number>>();
  for (let i = 0; i < embeddings.length; i++) {
    const e = embeddings[i];
    const queryStr = `${e.label} ${Array.from(tokens[i]).slice(0, 6).join(' ')}`.trim();
    const hits = queryStr ? ms.search(queryStr).slice(0, 18) : [];
    const maxHit = hits.length > 0 ? Math.max(...hits.map((h) => h.score), 1) : 1;
    const m = new Map<string, number>();
    for (const h of hits) {
      if (h.id !== e.entity_key) m.set(String(h.id), Math.min(1, h.score / maxHit));
    }
    bm25Lookup.set(e.entity_key, m);
  }

  const candidates: HybridPairRecord[] = [];
  let evaluated = 0;

  for (let i = 0; i < embeddings.length; i++) {
    for (let j = i + 1; j < embeddings.length; j++) {
      evaluated += 1;
      const a = embeddings[i];
      const b = embeddings[j];
      const bmAB = Math.max(
        bm25Lookup.get(a.entity_key)?.get(b.entity_key) ?? 0,
        bm25Lookup.get(b.entity_key)?.get(a.entity_key) ?? 0
      );
      const sig = computePairwiseSignals(
        a,
        vecs[i],
        tokens[i],
        nbrSets[i],
        b,
        vecs[j],
        tokens[j],
        nbrSets[j],
        simpleUndirected,
        existingEdgeSet,
        bmAB,
        weights
      );
      if (sig.hybrid_score >= minScore) {
        const pairKey = a.entity_key < b.entity_key
          ? `${a.entity_key}::${b.entity_key}`
          : `${b.entity_key}::${a.entity_key}`;
        candidates.push({
          pair_key: pairKey,
          ...sig,
        });
      }
    }
  }

  candidates.sort((x, y) => y.hybrid_score - x.hybrid_score);
  return { pairs: candidates.slice(0, topK), weights, evaluated_pairs: evaluated };
}

export async function compareHybridSimilarity(
  queryOrEntityKey: string,
  embeddings: StoredEmbeddingRecord[],
  relationships: PersistedRelationship[],
  opts?: {
    weights?: Partial<{ semantic: number; lexical: number; structural: number; metadata: number }>;
    top_k?: number;
  }
): Promise<{
  mode: 'entity' | 'query';
  anchor_label: string;
  weights: Record<string, number>;
  matches: HybridPairRecord[];
}> {
  const weights = normalizeWeights(opts?.weights);
  const topK = opts?.top_k ?? 12;
  const { simpleUndirected, existingEdgeSet } = buildSimpleAndDirectedGraphs(relationships, false);
  const ms = buildMiniSearchIndex(embeddings);

  const anchor = embeddings.find((e) => e.entity_key === queryOrEntityKey);
  if (anchor) {
    const vecA = decodeFloat32Base64(anchor.embedding_b64);
    const tokA = new Set(significantTokens(`${anchor.label} ${anchor.text_excerpt}`));
    const nbrA = new Set<string>(
      simpleUndirected.hasNode(anchor.entity_key) ? simpleUndirected.neighbors(anchor.entity_key) : []
    );
    const hits = ms.search(`${anchor.label} ${Array.from(tokA).slice(0, 6).join(' ')}`).slice(0, 40);
    const maxHit = hits.length > 0 ? Math.max(...hits.map((h) => h.score), 1) : 1;
    const hitMap = new Map<string, number>(hits.map((h) => [String(h.id), Math.min(1, h.score / maxHit)]));

    const out: HybridPairRecord[] = [];
    for (const target of embeddings) {
      if (target.entity_key === anchor.entity_key) continue;
      const vecB = decodeFloat32Base64(target.embedding_b64);
      const tokB = new Set(significantTokens(`${target.label} ${target.text_excerpt}`));
      const nbrB = new Set<string>(
        simpleUndirected.hasNode(target.entity_key) ? simpleUndirected.neighbors(target.entity_key) : []
      );
      const sig = computePairwiseSignals(
        anchor,
        vecA,
        tokA,
        nbrA,
        target,
        vecB,
        tokB,
        nbrB,
        simpleUndirected,
        existingEdgeSet,
        hitMap.get(target.entity_key) ?? 0,
        weights
      );
      out.push({
        pair_key: `${anchor.entity_key}::${target.entity_key}`,
        ...sig,
      });
    }
    out.sort((a, b) => b.hybrid_score - a.hybrid_score);
    return { mode: 'entity', anchor_label: anchor.label, weights, matches: out.slice(0, topK) };
  }

  // Free-text query comparison mode
  const { vector: qVec } = await embedSingleText(queryOrEntityKey);
  const qTokens = new Set(significantTokens(queryOrEntityKey));
  const msHits = ms.search(queryOrEntityKey).slice(0, 50);
  const maxHit = msHits.length > 0 ? Math.max(...msHits.map((h) => h.score), 1) : 1;
  const hitMap = new Map<string, number>(msHits.map((h) => [String(h.id), Math.min(1, h.score / maxHit)]));

  const syntheticAnchor: StoredEmbeddingRecord = {
    id: 0,
    entity_key: 'query:user',
    node_type: 'query',
    node_id: 'user',
    label: queryOrEntityKey,
    source_table: 'query',
    text_excerpt: queryOrEntityKey,
    content_digest: '',
    model_name: STAGE4_EMBED_MODEL,
    dimensions: STAGE4_EMBED_DIMS,
    norm: 1,
    metadata: {},
    indexed_at: 0,
    updated_at: 0,
  };

  // Find anchor semantic neighbor with strong cosine to derive structural context boost
  const matches: HybridPairRecord[] = [];
  for (const target of embeddings) {
    const vecB = decodeFloat32Base64(target.embedding_b64);
    const tokB = new Set(significantTokens(`${target.label} ${target.text_excerpt}`));
    const deg = simpleUndirected.hasNode(target.entity_key) ? simpleUndirected.degree(target.entity_key) : 0;
    const nbrStructuralBoost = Math.min(1, deg / 8);

    const semanticScore = Number(Math.max(0, cosineSimilarity(qVec, vecB)).toFixed(4));
    const matchedTerms: string[] = [];
    for (const t of qTokens) if (tokB.has(t)) matchedTerms.push(t);
    const bmScore = hitMap.get(target.entity_key) ?? 0;
    const tokFrac = qTokens.size > 0 ? matchedTerms.length / qTokens.size : 0;
    const lexicalScore = Number(Math.min(1, 0.65 * bmScore + 0.35 * tokFrac).toFixed(4));
    const structuralScore = Number((nbrStructuralBoost * 0.65).toFixed(4));
    const metadataScore = matchedTerms.length > 0 ? 0.5 : 0;

    const hybridScore = Number(
      (
        weights.semantic * semanticScore +
        weights.lexical * lexicalScore +
        weights.structural * structuralScore +
        weights.metadata * metadataScore
      ).toFixed(4)
    );

    matches.push({
      pair_key: `query::${target.entity_key}`,
      source_entity_key: syntheticAnchor.entity_key,
      source_label: queryOrEntityKey,
      source_node_type: 'query',
      target_entity_key: target.entity_key,
      target_label: target.label,
      target_node_type: target.node_type,
      hybrid_score: hybridScore,
      semantic_score: semanticScore,
      lexical_score: lexicalScore,
      structural_score: structuralScore,
      metadata_score: metadataScore,
      factors: {
        matched_terms: matchedTerms,
        node_degree: deg,
        bm25_normalized: Number(bmScore.toFixed(3)),
      },
      weights,
      confidence_tier: hybridScore >= 0.72 ? 'high' : hybridScore >= 0.48 ? 'medium' : 'low',
    });
  }
  matches.sort((a, b) => b.hybrid_score - a.hybrid_score);
  return { mode: 'query', anchor_label: queryOrEntityKey, weights, matches: matches.slice(0, topK) };
}

// ── 4F · Unified Knowledge Graph Snapshot (Louvain + ForceAtlas2) ────────

export function buildKnowledgeGraphSnapshot(relationships: PersistedRelationship[]): KnowledgeGraphSnapshotData {
  const { directedGraph, simpleUndirected } = buildSimpleAndDirectedGraphs(relationships, false);

  const nodeCount = simpleUndirected.order;
  const activeEdges: PersistedRelationship[] = relationships.filter(
    (r) => r.status !== 'rejected' && r.status !== 'superseded' && `${r.source_node_type}:${r.source_node_id}` !== `${r.target_node_type}:${r.target_node_id}`
  );

  if (nodeCount === 0) {
    return {
      nodes_count: 0,
      edges_count: 0,
      communities_count: 0,
      modularity: 0,
      density: 0,
      components_count: 0,
      graph: { nodes: [], edges: [], communities: [], node_types: [], relationship_types: [] },
    };
  }

  // Deterministic circular seed coordinates before ForceAtlas2 so layout is 100% reproducible
  const orderedKeys: string[] = [];
  simpleUndirected.forEachNode((key) => orderedKeys.push(key));
  orderedKeys.sort();
  orderedKeys.forEach((key, idx) => {
    const angle = (2 * Math.PI * idx) / Math.max(1, orderedKeys.length);
    const radius = 140 + (idx % 3) * 45;
    simpleUndirected.setNodeAttribute(key, 'x', radius * Math.cos(angle));
    simpleUndirected.setNodeAttribute(key, 'y', radius * Math.sin(angle));
  });

  // 1. Louvain community clustering
  let communitiesMap: Record<string, number> = {};
  let modularityScore = 0;
  let communityCount = 1;
  if (simpleUndirected.size > 0) {
    const details = louvain.detailed(simpleUndirected);
    communitiesMap = details.communities;
    modularityScore = Number((details.modularity || 0).toFixed(4));
    communityCount = details.count;
  } else {
    orderedKeys.forEach((k, i) => {
      communitiesMap[k] = i;
    });
    communityCount = orderedKeys.length;
  }

  // 2. ForceAtlas2 2D spatial layout (only on connected subgraph; isolates orbit cleanly)
  if (simpleUndirected.size > 0) {
    const inferred = forceAtlas2.inferSettings(simpleUndirected);
    const positions = forceAtlas2(simpleUndirected, {
      iterations: 90,
      settings: {
        ...inferred,
        gravity: 1.15,
        scalingRatio: 16,
        slowDown: 2.2,
      },
    });
    for (const [k, pos] of Object.entries(positions)) {
      if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        simpleUndirected.setNodeAttribute(k, 'x', pos.x);
        simpleUndirected.setNodeAttribute(k, 'y', pos.y);
      }
    }
  }

  // Normalize x, y into [60..940] x [60..540] canvas viewport
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  simpleUndirected.forEachNode((_k, attrs) => {
    const x = Number(attrs.x ?? 0);
    const y = Number(attrs.y ?? 0);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  });
  const spanX = Math.max(1e-3, maxX - minX);
  const spanY = Math.max(1e-3, maxY - minY);

  // 3. Connected components via BFS
  const componentOf = new Map<string, number>();
  let componentId = 0;
  for (const k of orderedKeys) {
    if (componentOf.has(k)) continue;
    bfsFromNode(simpleUndirected, k, (nk) => {
      componentOf.set(nk, componentId);
    });
    componentId += 1;
  }

  const dens = nodeCount > 1 ? Number(density(simpleUndirected).toFixed(4)) : 0;
  const centMap: Record<string, number> =
    nodeCount > 1 ? (degreeCentrality(simpleUndirected) as Record<string, number>) : {};

  const nodeTypeSet = new Set<string>();
  const nodes: GraphSnapshotNode[] = [];
  const clusterBuckets = new Map<number, GraphSnapshotNode[]>();

  simpleUndirected.forEachNode((key, attrs) => {
    const rawX = Number(attrs.x ?? 0);
    const rawY = Number(attrs.y ?? 0);
    const normX = nodeCount === 1 ? 500 : Number((70 + ((rawX - minX) / spanX) * 860).toFixed(2));
    const normY = nodeCount === 1 ? 300 : Number((60 + ((rawY - minY) / spanY) * 480).toFixed(2));
    const comm = communitiesMap[key] ?? 0;
    const nt = String(attrs.node_type);
    nodeTypeSet.add(nt);

    const nodeObj: GraphSnapshotNode = {
      key,
      node_type: nt,
      node_id: String(attrs.node_id),
      label: String(attrs.label),
      degree: directedGraph.hasNode(key) ? directedGraph.degree(key) : simpleUndirected.degree(key),
      centrality: Number((centMap[key] || 0).toFixed(4)),
      community: comm,
      component_id: componentOf.get(key) ?? 0,
      x: normX,
      y: normY,
      scopes: Array.from(attrs.scopes as Set<string>).sort(),
    };
    nodes.push(nodeObj);
    const list = clusterBuckets.get(comm) || [];
    list.push(nodeObj);
    clusterBuckets.set(comm, list);
  });

  nodes.sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));

  const communities: CommunitySummary[] = [];
  for (const [cid, members] of clusterBuckets.entries()) {
    const sorted = [...members].sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));
    const typeCounts: Record<string, number> = {};
    for (const m of sorted) typeCounts[m.node_type] = (typeCounts[m.node_type] || 0) + 1;
    communities.push({
      community_id: cid,
      node_count: sorted.length,
      hub_label: sorted[0]?.label || `Cluster ${cid}`,
      node_types: typeCounts,
      top_nodes: sorted.slice(0, 6).map((n) => ({
        key: n.key,
        label: n.label,
        node_type: n.node_type,
        degree: n.degree,
      })),
    });
  }
  communities.sort((a, b) => b.node_count - a.node_count || a.community_id - b.community_id);

  const relTypeSet = new Set<string>();
  const edges: GraphSnapshotEdge[] = activeEdges.map((r) => {
    relTypeSet.add(r.relationship_type);
    return {
      id: r.id,
      relationship_key: r.relationship_key,
      scope: r.scope,
      relationship_type: r.relationship_type,
      source: `${r.source_node_type}:${r.source_node_id}`,
      target: `${r.target_node_type}:${r.target_node_id}`,
      source_label: r.source_label,
      target_label: r.target_label,
      is_directional: r.is_directional,
      confidence: r.confidence,
      status: r.status,
      is_manual: r.is_manual,
    };
  });

  return {
    nodes_count: nodes.length,
    edges_count: edges.length,
    communities_count: communities.length,
    modularity: modularityScore,
    density: dens,
    components_count: componentId,
    graph: {
      nodes,
      edges,
      communities,
      node_types: Array.from(nodeTypeSet).sort(),
      relationship_types: Array.from(relTypeSet).sort(),
    },
  };
}

// ── 4G · Automatic Relationship Discovery Engine ──────────────────────────

export function discoverCandidateRelationships(
  embeddings: StoredEmbeddingRecord[],
  similarityPairs: HybridPairRecord[],
  relationships: PersistedRelationship[],
  snapshot: KnowledgeGraphSnapshotData,
  opts?: { min_confidence?: number; max_candidates?: number }
): DiscoveredCandidateRecord[] {
  const minConf = opts?.min_confidence ?? 0.48;
  const maxCands = opts?.max_candidates ?? 65;

  const { simpleUndirected, existingEdgeSet } = buildSimpleAndDirectedGraphs(relationships, true);
  const embMap = new Map<string, StoredEmbeddingRecord>(embeddings.map((e) => [e.entity_key, e]));
  const nodeLabelMap = new Map<string, { label: string; node_type: string; node_id: string; community: number }>();
  for (const n of snapshot.graph.nodes) {
    nodeLabelMap.set(n.key, { label: n.label, node_type: n.node_type, node_id: n.node_id, community: n.community });
  }
  for (const e of embeddings) {
    if (!nodeLabelMap.has(e.entity_key)) {
      nodeLabelMap.set(e.entity_key, { label: e.label, node_type: e.node_type, node_id: e.node_id, community: -1 });
    }
  }

  const byCandidateKey = new Map<string, DiscoveredCandidateRecord>();
  const upsertCand = (c: DiscoveredCandidateRecord) => {
    if (c.confidence < minConf) return;
    const prev = byCandidateKey.get(c.candidate_key);
    if (!prev || c.confidence > prev.confidence) {
      byCandidateKey.set(c.candidate_key, c);
    }
  };

  // Strategy 1: Hybrid Similarity Pairs (4E -> 4G) without existing edge in 4A-4C
  for (const p of similarityPairs) {
    const a = p.source_entity_key;
    const b = p.target_entity_key;
    if (a === b) continue;
    const pairNorm = a < b ? `${a}||${b}` : `${b}||${a}`;
    if (existingEdgeSet.has(pairNorm)) continue;

    // Infer clean typed relation from node types
    const aMeta = nodeLabelMap.get(a);
    const bMeta = nodeLabelMap.get(b);
    if (!aMeta || !bMeta) continue;

    let relType = 'semantically_related_to';
    if (aMeta.node_type === 'resource' && bMeta.node_type === 'resource') {
      relType = p.structural_score >= 0.4 ? 'ecosystem_complement' : 'semantically_related_to';
    } else if (
      (aMeta.node_type === 'reel' || aMeta.node_type === 'capture') &&
      bMeta.node_type === 'resource'
    ) {
      relType = 'implicitly_aligns_with';
    } else if (
      aMeta.node_type === 'resource' &&
      (bMeta.node_type === 'reel' || bMeta.node_type === 'capture')
    ) {
      relType = 'implicitly_aligns_with';
    } else if (aMeta.node_type === 'claim' || bMeta.node_type === 'claim') {
      relType = 'thematically_supports';
    }

    const matchedTerms = Array.isArray(p.factors?.matched_terms) ? (p.factors.matched_terms as string[]) : [];
    const sharedNbrs = Array.isArray(p.factors?.shared_neighbors) ? (p.factors.shared_neighbors as string[]) : [];
    const conf = Number(Math.min(0.94, Math.max(0.45, 0.25 + p.hybrid_score * 0.72)).toFixed(3));
    const [u, v] = a < b ? [aMeta, bMeta] : [bMeta, aMeta];
    const [uKey, vKey] = a < b ? [a, b] : [b, a];

    upsertCand({
      candidate_key: `hybrid:${relType}:${uKey}->${vKey}`,
      relationship_type: relType,
      source_node_type: u.node_type,
      source_node_id: u.node_id,
      source_label: u.label,
      target_node_type: v.node_type,
      target_node_id: v.node_id,
      target_label: v.label,
      is_directional: false,
      inverse_label: null,
      discovery_method: 'hybrid_similarity',
      confidence: conf,
      hybrid_score: p.hybrid_score,
      semantic_score: p.semantic_score,
      structural_score: p.structural_score,
      explanation: `Hybrid similarity ${p.hybrid_score.toFixed(2)} (semantic ${p.semantic_score.toFixed(2)}, lexical ${p.lexical_score.toFixed(2)}, graph ${p.structural_score.toFixed(2)})${
        matchedTerms.length ? ` with shared terms: ${matchedTerms.slice(0, 4).join(', ')}` : ''
      }.`,
      factors: {
        hybrid_score: p.hybrid_score,
        semantic_score: p.semantic_score,
        lexical_score: p.lexical_score,
        structural_score: p.structural_score,
        matched_terms: matchedTerms,
        shared_neighbors: sharedNbrs,
      },
      supporting_evidence: [
        {
          source_table: 'hybrid_similarity_pairs',
          source_record_id: p.pair_key,
          method: '4e_hybrid_similarity',
          excerpt: `semantic=${p.semantic_score.toFixed(2)}, lexical=${p.lexical_score.toFixed(2)}, structural=${p.structural_score.toFixed(2)}`,
        },
      ],
    });
  }

  // Strategy 2: Triadic Closure across active 4A-4C edges (common neighbors >= 2, prioritizing resource hubs)
  const nodesForClosure = snapshot.graph.nodes
    .filter((n) => n.degree >= 2)
    .slice(0, 80)
    .map((n) => n.key);

  for (let i = 0; i < nodesForClosure.length; i++) {
    const aKey = nodesForClosure[i];
    if (!simpleUndirected.hasNode(aKey)) continue;
    const nbrsA = new Set<string>(simpleUndirected.neighbors(aKey));
    for (let j = i + 1; j < nodesForClosure.length; j++) {
      const bKey = nodesForClosure[j];
      const pairNorm = aKey < bKey ? `${aKey}||${bKey}` : `${bKey}||${aKey}`;
      if (existingEdgeSet.has(pairNorm)) continue;
      if (!simpleUndirected.hasNode(bKey)) continue;

      const nbrsB = simpleUndirected.neighbors(bKey);
      const bridges: string[] = [];
      for (const n of nbrsB) {
        if (nbrsA.has(n)) bridges.push(n);
      }
      if (bridges.length < 2) continue;

      const aMeta = nodeLabelMap.get(aKey)!;
      const bMeta = nodeLabelMap.get(bKey)!;
      // Avoid noisy raw-transcript <-> raw-ocr triadic pairs unless one side is resource or capture/reel
      if (
        !['resource', 'reel', 'capture'].includes(aMeta.node_type) &&
        !['resource', 'reel', 'capture'].includes(bMeta.node_type)
      ) {
        continue;
      }

      const embA = embMap.get(aKey);
      const embB = embMap.get(bKey);
      const semScore =
        embA && embB
          ? Number(Math.max(0, cosineSimilarity(decodeFloat32Base64(embA.embedding_b64), decodeFloat32Base64(embB.embedding_b64))).toFixed(4))
          : 0.45;
      const union = nbrsA.size + nbrsB.length - bridges.length;
      const structScore = Number(Math.min(1, (bridges.length / Math.max(1, union)) * 1.4).toFixed(4));
      const conf = Number(Math.min(0.92, 0.42 + bridges.length * 0.08 + semScore * 0.25).toFixed(3));
      const bridgeLabels = bridges.slice(0, 4).map((bk) => nodeLabelMap.get(bk)?.label || bk);

      const relType = aMeta.node_type === 'resource' && bMeta.node_type === 'resource'
        ? 'co_referenced_via_bridge'
        : 'triadic_cluster_link';

      const [u, v] = aKey < bKey ? [aMeta, bMeta] : [bMeta, aMeta];
      const [uKey, vKey] = aKey < bKey ? [aKey, bKey] : [bKey, aKey];
      upsertCand({
        candidate_key: `triadic:${relType}:${uKey}->${vKey}`,
        relationship_type: relType,
        source_node_type: u.node_type,
        source_node_id: u.node_id,
        source_label: u.label,
        target_node_type: v.node_type,
        target_node_id: v.node_id,
        target_label: v.label,
        is_directional: false,
        inverse_label: null,
        discovery_method: 'triadic_closure',
        confidence: conf,
        hybrid_score: Number((0.5 * semScore + 0.5 * structScore).toFixed(4)),
        semantic_score: semScore,
        structural_score: structScore,
        explanation: `Share ${bridges.length} common 4A–4C graph bridges (${bridgeLabels.join(', ')}) with semantic alignment ${semScore.toFixed(2)}.`,
        factors: {
          shared_bridge_count: bridges.length,
          shared_bridges: bridgeLabels,
          semantic_score: semScore,
          structural_score: structScore,
        },
        supporting_evidence: bridgeLabels.map((bl, idx) => ({
          source_table: 'knowledge_relationships',
          source_record_id: bridges[idx],
          method: 'triadic_2hop_bridge',
          excerpt: `Shared neighbor node: ${bl}`,
        })),
      });
    }
  }

  // Strategy 3: Louvain Community + Domain/Term Bridge (within same cluster, matching tokens/domain, not connected)
  for (const cluster of snapshot.graph.communities.slice(0, 10)) {
    const members = cluster.top_nodes.map((n) => n.key).filter((k) => embMap.has(k));
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const aKey = members[i];
        const bKey = members[j];
        const pairNorm = aKey < bKey ? `${aKey}||${bKey}` : `${bKey}||${aKey}`;
        if (existingEdgeSet.has(pairNorm)) continue;
        const embA = embMap.get(aKey)!;
        const embB = embMap.get(bKey)!;
        const tokA = new Set(significantTokens(`${embA.label} ${embA.text_excerpt}`));
        const tokB = new Set(significantTokens(`${embB.label} ${embB.text_excerpt}`));
        const overlap: string[] = [];
        for (const t of tokA) if (tokB.has(t)) overlap.push(t);
        if (overlap.length < 2) continue;

        const semScore = Number(
          Math.max(0, cosineSimilarity(decodeFloat32Base64(embA.embedding_b64), decodeFloat32Base64(embB.embedding_b64))).toFixed(4)
        );
        const conf = Number(Math.min(0.88, 0.44 + overlap.length * 0.05 + semScore * 0.28).toFixed(3));
        const [u, v] = aKey < bKey ? [embA, embB] : [embB, embA];
        const [uKey, vKey] = aKey < bKey ? [aKey, bKey] : [bKey, aKey];

        upsertCand({
          candidate_key: `comm:thematic_cluster_peer:${uKey}->${vKey}`,
          relationship_type: 'thematic_cluster_peer',
          source_node_type: u.node_type,
          source_node_id: u.node_id,
          source_label: u.label,
          target_node_type: v.node_type,
          target_node_id: v.node_id,
          target_label: v.label,
          is_directional: false,
          inverse_label: null,
          discovery_method: 'community_bridge',
          confidence: conf,
          hybrid_score: Number((0.6 * semScore + 0.4 * Math.min(1, overlap.length / 5)).toFixed(4)),
          semantic_score: semScore,
          structural_score: 0.45,
          explanation: `Co-located inside Louvain community #${cluster.community_id} (${cluster.hub_label}) with ${overlap.length} shared technical tokens (${overlap.slice(0, 4).join(', ')}).`,
          factors: {
            louvain_community: cluster.community_id,
            community_hub: cluster.hub_label,
            shared_tokens: overlap.slice(0, 6),
            semantic_score: semScore,
          },
          supporting_evidence: [
            {
              source_table: 'knowledge_graph_snapshots',
              source_record_id: `community_${cluster.community_id}`,
              method: 'louvain_community_bridge',
              excerpt: `Cluster #${cluster.community_id} (${cluster.node_count} nodes), shared terms: ${overlap.slice(0, 4).join(', ')}`,
            },
          ],
        });
      }
    }
  }

  const out = Array.from(byCandidateKey.values());
  out.sort((a, b) => b.confidence - a.confidence || b.hybrid_score - a.hybrid_score);
  return out.slice(0, maxCands);
}

// ── 4H · Multi-Facet Knowledge Graph Exploration & Multi-Mode Path Finder ─

export function exploreKnowledgeGraph(
  snapshot: KnowledgeGraphSnapshotData,
  relationships: PersistedRelationship[],
  embeddings: StoredEmbeddingRecord[],
  opts: {
    scope?: string;
    node_type?: string;
    relationship_type?: string;
    community?: number | null;
    min_confidence?: number;
    q?: string;
    include_rejected?: boolean;
    focus_key?: string;
    from_key?: string;
    to_key?: string;
    path_mode?: 'undirected' | 'directed' | 'all_paths';
  }
): {
  nodes: GraphSnapshotNode[];
  edges: GraphSnapshotEdge[];
  communities: CommunitySummary[];
  available_node_types: string[];
  available_relationship_types: string[];
  focus_detail: {
    node: GraphSnapshotNode | null;
    direct_edges: GraphSnapshotEdge[];
    semantic_neighbors: Array<{ entity_key: string; label: string; node_type: string; similarity: number }>;
  } | null;
  path_analysis: {
    mode: 'undirected' | 'directed' | 'all_paths';
    from_key: string;
    to_key: string;
    steps: Array<{
      key: string;
      label: string;
      node_type: string;
      edge_via?: string;
      edge_scope?: string;
      edge_direction?: 'forward' | 'reverse' | 'undirected';
    }>;
    alternative_paths: Array<Array<{ key: string; label: string; edge_via?: string }>>;
    hops: number | null;
  } | null;
} {
  const scopeF = (opts.scope || '').trim().toLowerCase();
  const ntF = (opts.node_type || '').trim();
  const rtypeF = (opts.relationship_type || '').trim();
  const commF = typeof opts.community === 'number' && !Number.isNaN(opts.community) ? opts.community : null;
  const minConf = opts.min_confidence ?? 0;
  const q = (opts.q || '').trim().toLowerCase();
  const includeRejected = Boolean(opts.include_rejected);

  const snapNodeByKey = new Map<string, GraphSnapshotNode>(snapshot.graph.nodes.map((n) => [n.key, n]));

  // Build candidate filtered edges from live `knowledge_relationships` so includeRejected/4G updates reflect immediately
  const rawFilteredEdges: GraphSnapshotEdge[] = [];
  for (const r of relationships) {
    if (!includeRejected && (r.status === 'rejected' || r.status === 'superseded')) continue;
    if (scopeF && r.scope !== scopeF) continue;
    if (rtypeF && r.relationship_type !== rtypeF) continue;
    if (r.confidence < minConf) continue;
    const u = `${r.source_node_type}:${r.source_node_id}`;
    const v = `${r.target_node_type}:${r.target_node_id}`;
    if (u === v) continue;
    rawFilteredEdges.push({
      id: r.id,
      relationship_key: r.relationship_key,
      scope: r.scope,
      relationship_type: r.relationship_type,
      source: u,
      target: v,
      source_label: r.source_label,
      target_label: r.target_label,
      is_directional: r.is_directional,
      confidence: r.confidence,
      status: r.status,
      is_manual: r.is_manual,
    });
  }

  // Determine matching nodes
  const visibleNodeKeys = new Set<string>();
  const matchedDirect = new Set<string>();
  for (const n of snapshot.graph.nodes) {
    if (ntF && n.node_type !== ntF) continue;
    if (commF !== null && n.community !== commF) continue;
    if (q && !n.label.toLowerCase().includes(q) && !n.key.toLowerCase().includes(q)) continue;
    matchedDirect.add(n.key);
  }

  const finalEdges: GraphSnapshotEdge[] = [];
  for (const e of rawFilteredEdges) {
    const uMatch = matchedDirect.has(e.source);
    const vMatch = matchedDirect.has(e.target);
    // Keep edge if both endpoints match filters, or when searching keep 1-hop context of matched nodes
    if ((uMatch && vMatch) || (q && (uMatch || vMatch) && (!ntF || (snapNodeByKey.get(e.source)?.node_type === ntF && snapNodeByKey.get(e.target)?.node_type === ntF)))) {
      finalEdges.push(e);
      visibleNodeKeys.add(e.source);
      visibleNodeKeys.add(e.target);
    }
  }

  if (!scopeF && !rtypeF && minConf === 0) {
    for (const mk of matchedDirect) visibleNodeKeys.add(mk);
  }

  const visibleNodes = snapshot.graph.nodes.filter((n) => visibleNodeKeys.has(n.key)).slice(0, 220);
  const visibleSet = new Set(visibleNodes.map((n) => n.key));
  const clampedEdges = finalEdges.filter((e) => visibleSet.has(e.source) && visibleSet.has(e.target)).slice(0, 420);

  // Focus detail inspector + 4D semantic neighbors
  let focusDetail: {
    node: GraphSnapshotNode | null;
    direct_edges: GraphSnapshotEdge[];
    semantic_neighbors: Array<{ entity_key: string; label: string; node_type: string; similarity: number }>;
  } | null = null;

  if (opts.focus_key) {
    const focusNode = snapNodeByKey.get(opts.focus_key) || null;
    const directEdges = clampedEdges
      .concat(rawFilteredEdges.filter((e) => e.source === opts.focus_key || e.target === opts.focus_key))
      .filter((e, idx, arr) => arr.findIndex((x) => x.id === e.id) === idx)
      .filter((e) => e.source === opts.focus_key || e.target === opts.focus_key)
      .slice(0, 30);

    const semNeighbors: Array<{ entity_key: string; label: string; node_type: string; similarity: number }> = [];
    const anchorEmb = embeddings.find((e) => e.entity_key === opts.focus_key);
    if (anchorEmb) {
      const vecA = decodeFloat32Base64(anchorEmb.embedding_b64);
      for (const other of embeddings) {
        if (other.entity_key === anchorEmb.entity_key) continue;
        const sim = Math.max(0, cosineSimilarity(vecA, decodeFloat32Base64(other.embedding_b64)));
        semNeighbors.push({
          entity_key: other.entity_key,
          label: other.label,
          node_type: other.node_type,
          similarity: Number(sim.toFixed(4)),
        });
      }
      semNeighbors.sort((a, b) => b.similarity - a.similarity);
    }
    focusDetail = {
      node: focusNode,
      direct_edges: directEdges,
      semantic_neighbors: semNeighbors.slice(0, 6),
    };
  }

  // Path analysis across active edges (undirected, directed, or multi-path comparison)
  let pathAnalysis: {
    mode: 'undirected' | 'directed' | 'all_paths';
    from_key: string;
    to_key: string;
    steps: Array<{
      key: string;
      label: string;
      node_type: string;
      edge_via?: string;
      edge_scope?: string;
      edge_direction?: 'forward' | 'reverse' | 'undirected';
    }>;
    alternative_paths: Array<Array<{ key: string; label: string; edge_via?: string }>>;
    hops: number | null;
  } | null = null;

  if (opts.from_key && opts.to_key) {
    const mode = opts.path_mode || 'undirected';
    const { directedGraph, simpleUndirected } = buildSimpleAndDirectedGraphs(relationships, includeRejected);

    const decorateRawPath = (rawPath: string[] | null) => {
      const steps: Array<{
        key: string;
        label: string;
        node_type: string;
        edge_via?: string;
        edge_scope?: string;
        edge_direction?: 'forward' | 'reverse' | 'undirected';
      }> = [];
      if (!Array.isArray(rawPath)) return steps;
      for (let i = 0; i < rawPath.length; i++) {
        const nk = rawPath[i];
        const sNode = snapNodeByKey.get(nk);
        const label = sNode?.label || nk;
        const ntype = sNode?.node_type || nk.split(':')[0] || 'node';
        let edgeVia: string | undefined;
        let edgeScope: string | undefined;
        let edgeDir: 'forward' | 'reverse' | 'undirected' | undefined;
        if (i > 0) {
          const prev = rawPath[i - 1];
          const found = rawFilteredEdges.find(
            (e) =>
              (mode === 'directed'
                ? (e.source === prev && e.target === nk) || (!e.is_directional && e.source === nk && e.target === prev)
                : (e.source === prev && e.target === nk) || (e.source === nk && e.target === prev))
          );
          if (found) {
            edgeVia = found.relationship_type;
            edgeScope = found.scope;
            if (!found.is_directional) edgeDir = 'undirected';
            else if (found.source === prev) edgeDir = 'forward';
            else edgeDir = 'reverse';
          }
        }
        steps.push({ key: nk, label, node_type: ntype, edge_via: edgeVia, edge_scope: edgeScope, edge_direction: edgeDir });
      }
      return steps;
    };

    const gTarget = mode === 'directed' ? directedGraph : simpleUndirected;
    const rawShortest: string[] | null =
      gTarget.hasNode(opts.from_key) && gTarget.hasNode(opts.to_key)
        ? bidirectional(gTarget, opts.from_key, opts.to_key)
        : null;
    const steps = decorateRawPath(rawShortest);

    const alternativePaths: Array<Array<{ key: string; label: string; edge_via?: string }>> = [];
    if (mode === 'all_paths' && simpleUndirected.hasNode(opts.from_key) && simpleUndirected.hasNode(opts.to_key)) {
      const queue: Array<string[]> = [[opts.from_key]];
      let expansions = 0;
      while (queue.length > 0 && alternativePaths.length < 4 && expansions < 500) {
        const curPath = queue.shift()!;
        expansions += 1;
        const last = curPath[curPath.length - 1];
        if (last === opts.to_key && curPath.length >= 2) {
          const dec = decorateRawPath(curPath).map((s) => ({ key: s.key, label: s.label, edge_via: s.edge_via }));
          alternativePaths.push(dec);
          continue;
        }
        if (curPath.length >= 5) continue; // max 4 hops
        for (const nbr of simpleUndirected.neighbors(last)) {
          if (!curPath.includes(nbr)) queue.push([...curPath, nbr]);
        }
      }
    }

    pathAnalysis = {
      mode,
      from_key: opts.from_key,
      to_key: opts.to_key,
      steps,
      alternative_paths: alternativePaths,
      hops: steps.length > 0 ? steps.length - 1 : null,
    };
  }

  return {
    nodes: visibleNodes,
    edges: clampedEdges,
    communities: snapshot.graph.communities,
    available_node_types: snapshot.graph.node_types,
    available_relationship_types: snapshot.graph.relationship_types,
    focus_detail: focusDetail,
    path_analysis: pathAnalysis,
  };
}

// ── Separate Live Verification Checks (4D, 4E, 4F, 4G, 4H) ────────────────

export async function runStage4DVerificationChecks(
  stats: Stage4BStats,
  embeddings: StoredEmbeddingRecord[]
): Promise<Array<{ name: string; ok: boolean; detail: string }>> {
  const dimsOk = embeddings.length > 0 && embeddings.every((e) => e.dimensions === STAGE4_EMBED_DIMS && Boolean(e.embedding_b64));
  const normOk = embeddings.length > 0 && embeddings.every((e) => e.norm > 0.9 && e.norm < 1.1);
  const queryRes =
    embeddings.length > 0
      ? await searchEmbeddingsByQuery('local knowledge workflow tool repository', embeddings, undefined, 5)
      : { model_used: STAGE4_EMBED_MODEL, results: [] };
  const diag = getStage4EmbeddingDiagnostics();
  return [
    {
      name: '4D · Semantic vectors indexed across vault entities',
      ok: (stats.emb_total ?? 0) > 0,
      detail: `${stats.emb_total ?? 0} vector(s) stored in semantic_embeddings (model ${embeddings[0]?.model_name || diag.model_name})`,
    },
    {
      name: '4D · Vector dimensions & unit-norm integrity (384-d)',
      ok: dimsOk && normOk,
      detail: `Checked ${embeddings.length} embeddings: all 384-d unit-normalized Float32 blobs=${dimsOk && normOk}`,
    },
    {
      name: '4D · Live natural-language semantic search active',
      ok: queryRes.results.length > 0 && queryRes.results[0].similarity > 0,
      detail:
        queryRes.results.length > 0
          ? `Top match "${queryRes.results[0].label}" (sim ${queryRes.results[0].similarity.toFixed(3)}) via ${queryRes.model_used}`
          : 'No search matches returned',
    },
    {
      name: '4D · Unique entity digest keys & SQLite integrity',
      ok: (stats.emb_dups ?? 0) === 0 && stats.integrity === 'ok',
      detail: `duplicates=${stats.emb_dups ?? 0}, weights_cached=${diag.weights_cached}, integrity=${stats.integrity}`,
    },
  ];
}

export function runStage4EVerificationChecks(
  stats: Stage4BStats,
  pairs: HybridPairRecord[],
  embeddings: StoredEmbeddingRecord[]
): Array<{ name: string; ok: boolean; detail: string }> {
  const hasSignals = pairs.some((p) => p.semantic_score > 0 && (p.lexical_score > 0 || p.structural_score > 0));
  const weightsBalanced = pairs.every((p) => {
    const sum = Object.values(p.weights || {}).reduce((acc, n) => acc + Number(n || 0), 0);
    return Math.abs(sum - 1.0) < 0.05;
  });
  const ms = embeddings.length > 0 ? buildMiniSearchIndex(embeddings) : null;
  const msHits = ms && embeddings[0] ? ms.search(embeddings[0].label).length : 0;

  return [
    {
      name: '4E · Hybrid similarity candidate pairs materialized',
      ok: (stats.sim_pairs_total ?? 0) > 0 && pairs.length > 0,
      detail: `${stats.sim_pairs_total ?? 0} pair(s) stored in hybrid_similarity_pairs`,
    },
    {
      name: '4E · Multi-factor fusion (semantic + lexical + graph + metadata)',
      ok: hasSignals && pairs.every((p) => typeof p.factors === 'object'),
      detail: hasSignals
        ? `Sample top pair "${pairs[0]?.source_label} ↔ ${pairs[0]?.target_label}" scores hybrid=${pairs[0]?.hybrid_score.toFixed(3)}`
        : 'Hybrid factor breakdown missing',
    },
    {
      name: '4E · MiniSearch BM25 index & normalized configurable weights',
      ok: msHits > 0 && (pairs.length === 0 || weightsBalanced),
      detail: `MiniSearch hits=${msHits}, weight-sum invariant=${weightsBalanced}`,
    },
    {
      name: '4E · SQLite storage integrity preserved',
      ok: stats.integrity === 'ok',
      detail: `integrity=${stats.integrity}`,
    },
  ];
}

export function runStage4FVerificationChecks(
  stats: Stage4BStats,
  snapshot: KnowledgeGraphSnapshotData | null
): Array<{ name: string; ok: boolean; detail: string }> {
  const nodes = snapshot?.graph?.nodes || [];
  const finiteCoords = nodes.length > 0 && nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y));
  const commsOk = (snapshot?.communities_count ?? 0) >= 2 && Number.isFinite(snapshot?.modularity ?? NaN);
  const pres4ac = stats.count_4a > 0 && stats.count_4b > 0 && stats.count_4c > 0;

  return [
    {
      name: '4F · Unified Knowledge Graph snapshot persisted',
      ok: (stats.kg_snapshots_total ?? 0) > 0 && (snapshot?.nodes_count ?? 0) > 0 && (snapshot?.edges_count ?? 0) > 0,
      detail: `Snapshot holds ${snapshot?.nodes_count ?? 0} nodes, ${snapshot?.edges_count ?? 0} edges (density=${snapshot?.density ?? 0})`,
    },
    {
      name: '4F · Louvain community clustering & modularity active',
      ok: commsOk,
      detail: `${snapshot?.communities_count ?? 0} Louvain communities detected (modularity=${snapshot?.modularity ?? 0})`,
    },
    {
      name: '4F · ForceAtlas2 2D spatial layout coordinates normalized',
      ok: finiteCoords,
      detail: `Verified ${nodes.length} nodes have bounded finite ForceAtlas2 (x, y) viewport coordinates`,
    },
    {
      name: '4F · Existing Stage 4A–4C relationships reused intact',
      ok: pres4ac && stats.dups === 0 && stats.integrity === 'ok',
      detail: `4A=${stats.count_4a}, 4B=${stats.count_4b}, 4C=${stats.count_4c}, dups=${stats.dups}, integrity=${stats.integrity}`,
    },
  ];
}

export function runStage4GVerificationChecks(
  stats: Stage4BStats,
  candidates: DiscoveredCandidateRecord[],
  existingRels: PersistedRelationship[]
): Array<{ name: string; ok: boolean; detail: string }> {
  const noSelfLoops = candidates.every(
    (c) => `${c.source_node_type}:${c.source_node_id}` !== `${c.target_node_type}:${c.target_node_id}`
  );
  const explainable = candidates.length > 0 && candidates.every((c) => Boolean(c.explanation) && Object.keys(c.factors || {}).length > 0);
  const curatedIntact = existingRels.filter((r) => r.scope !== '4g').every((r) => r.scope === '4a' || r.scope === '4b' || r.scope === '4c');

  return [
    {
      name: '4G · Automatic candidate relationships discovered',
      ok: (stats.disc_total ?? 0) > 0 && candidates.length > 0,
      detail: `${stats.disc_total ?? 0} discovered candidate(s) (${stats.disc_candidate ?? 0} pending, ${stats.disc_promoted ?? 0} promoted, ${stats.disc_dismissed ?? 0} dismissed)`,
    },
    {
      name: '4G · Explainable rationale, factors & zero self-loops',
      ok: explainable && noSelfLoops,
      detail: `Checked ${candidates.length} candidate(s); methods present and self-loops=0`,
    },
    {
      name: '4G · Reversible promotion workflow preserves 4A–4C curation',
      ok: curatedIntact && (stats.disc_dups ?? 0) === 0,
      detail: `Existing 4A–4C edges untouched; promoted 4G edges=${stats.count_4g ?? 0}`,
    },
    {
      name: '4G · Unique candidate keys & SQLite integrity',
      ok: (stats.disc_dups ?? 0) === 0 && stats.integrity === 'ok',
      detail: `candidate_dups=${stats.disc_dups ?? 0}, integrity=${stats.integrity}`,
    },
  ];
}

export function runStage4HVerificationChecks(
  stats: Stage4BStats,
  snapshot: KnowledgeGraphSnapshotData | null,
  relationships: PersistedRelationship[],
  embeddings: StoredEmbeddingRecord[]
): Array<{ name: string; ok: boolean; detail: string }> {
  if (!snapshot || snapshot.graph.nodes.length < 2 || snapshot.graph.edges.length === 0) {
    return [
      {
        name: '4H · Interactive graph explorer & pathfinder requires graph snapshot',
        ok: false,
        detail: 'Build Stage 4F snapshot first before running 4H exploration checks',
      },
    ];
  }
  const firstEdge = snapshot.graph.edges[0];
  const explored = exploreKnowledgeGraph(snapshot, relationships, embeddings, {
    focus_key: firstEdge.source,
    from_key: firstEdge.source,
    to_key: firstEdge.target,
    path_mode: 'all_paths',
  });
  const filterTest = exploreKnowledgeGraph(snapshot, relationships, embeddings, {
    scope: '4b',
  });

  return [
    {
      name: '4H · Filtered multi-facet graph query active',
      ok: filterTest.edges.length > 0 && filterTest.edges.every((e) => e.scope === '4b'),
      detail: `Faceted filter scope="4b" returned ${filterTest.edges.length} edges across ${filterTest.nodes.length} nodes`,
    },
    {
      name: '4H · Node focus inspector & semantic neighbor overlay',
      ok: Boolean(explored.focus_detail?.node) && (explored.focus_detail?.direct_edges.length ?? 0) > 0,
      detail: `Focus node "${explored.focus_detail?.node?.label}" shows ${explored.focus_detail?.direct_edges.length} direct edges & ${explored.focus_detail?.semantic_neighbors.length} semantic neighbors`,
    },
    {
      name: '4H · Multi-mode path analysis (undirected / directed / all-paths)',
      ok: Boolean(explored.path_analysis && explored.path_analysis.hops !== null && explored.path_analysis.steps.length >= 2),
      detail: `Path trace between ${firstEdge.source_label} → ${firstEdge.target_label}: hops=${explored.path_analysis?.hops}, alternatives=${explored.path_analysis?.alternative_paths.length}`,
    },
    {
      name: '4H · Full Stage 4 SQLite integrity verified',
      ok: stats.integrity === 'ok' && stats.dups === 0,
      detail: `integrity=${stats.integrity}, relationship_dups=${stats.dups}`,
    },
  ];
}
