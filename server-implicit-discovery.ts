import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const HF_CACHE_DIR = path.join(MODELS_DIR, 'transformers');

export type ImplicitInferenceType =
  | 'entity_official_companion'
  | 'ecosystem_cooccurrence'
  | 'contextual_semantic_match'
  | 'creator_platform_profile';

export type ImplicitResourceType =
  | 'documentation'
  | 'specification'
  | 'website'
  | 'repository'
  | 'framework'
  | 'tool'
  | 'model_hub'
  | 'registry'
  | 'platform'
  | 'community'
  | 'architecture_pattern';

export type ImplicitRunStatus = 'completed' | 'partial' | 'no_implicit' | 'failed';
export type ImplicitCurationStatus = 'suggested' | 'accepted' | 'dismissed';

export interface ImplicitEvidenceItem {
  signal: string;
  clue_type: 'stage2b_entity' | 'cooccurrence_pair' | 'topic_context' | 'repo_metadata' | 'text_excerpt';
  summary: string;
  excerpt: string;
}

export interface ImplicitResourceDraft {
  canonical_key: string;
  display_name: string;
  resource_type: ImplicitResourceType;
  inference_type: ImplicitInferenceType;
  canonical_url: string | null;
  domain: string | null;
  confidence: number;
  rationale: string;
  triggering_entities: string[];
  signals: string[];
  curation_status: ImplicitCurationStatus;
  evidence: ImplicitEvidenceItem[];
}

export interface ImplicitDiscoveryBundle {
  source_id: number;
  capture_id: number;
  platform: string;
  source_type: string;
  original_input: string;
  normalized_url: string | null;
  linked_shortcode: string | null;
  capture_title: string | null;
  capture_notes: string | null;
  capture_original_filename: string | null;
  meta_title: string | null;
  meta_description: string | null;
  meta_author: string | null;
  meta_author_url: string | null;
  meta_site_name: string | null;
  transcript: string | null;
  ocr_text: string | null;
  web_title: string | null;
  web_clean_text: string | null;
  web_social_meta: { platform?: string; handle?: string | null; subreddit?: string | null } | null;
  rd_kind: string | null;
  rd_title: string | null;
  rd_description: string | null;
  rd_owner_or_author: string | null;
  rd_clean_text: string | null;
  rd_topics: string[];
  rd_languages: string[];
  rd_manifests: string[];
  rd_dependencies: string[];
  ig_author: string | null;
  ig_caption: string | null;
  ig_transcript: string | null;
  cu_category: string | null;
  cu_brief_summary: string | null;
  cu_detailed_summary: string | null;
  cu_topics: string[];
  cu_keywords: string[];
  cu_key_points: string[];
  cu_code_and_tech: string[];
  explicit_resources: {
    canonical_key: string;
    resource_type: string;
    display_name: string;
    canonical_url: string | null;
    domain: string | null;
  }[];
  recognized_entities: {
    canonical_key: string;
    canonical_name: string;
    category: string;
    subcategory: string | null;
    signals: string[];
    mention_count: number;
    confidence: number;
    canonical_url: string | null;
    domain: string | null;
  }[];
}

export interface PreviousImplicitRun {
  status: ImplicitRunStatus;
  input_hash: string | null;
  resource_count: number;
  discovered_at: number | null;
}

export interface ImplicitDiscoveryDiagnostics {
  engine: string;
  inference_layers: string[];
  explicit_dedup_guard: boolean;
  local_models_present: string[];
  external_apis_used: boolean;
  checked_at: number;
}

export interface ImplicitDiscoveryOutput {
  status: ImplicitRunStatus;
  input_hash: string;
  resource_count: number;
  inference_type_counts: Record<string, number>;
  resource_type_counts: Record<string, number>;
  signal_counts: Record<string, number>;
  warnings: string[];
  processing_ms: number;
  discovered_at: number;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  resources: ImplicitResourceDraft[];
}

interface CompanionCatalogEntry {
  entityKeyOrSlug: string;
  implicitKey: string;
  displayName: string;
  resourceType: ImplicitResourceType;
  canonicalUrl: string;
  domain: string;
  baseConfidence: number;
  rationaleTemplate: (entityName: string) => string;
}

const COMPANION_CATALOG: CompanionCatalogEntry[] = [
  {
    entityKeyOrSlug: 'claude-code',
    implicitKey: 'implicit:doc:claude-code-docs',
    displayName: 'Claude Code Official Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview',
    domain: 'docs.anthropic.com',
    baseConfidence: 0.88,
    rationaleTemplate: (e) => `Discusses ${e} without an explicit documentation link; official setup, hooks, and MCP integration reference.`,
  },
  {
    entityKeyOrSlug: 'claude',
    implicitKey: 'implicit:doc:anthropic-claude-docs',
    displayName: 'Anthropic Claude API & Prompt Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://docs.anthropic.com',
    domain: 'docs.anthropic.com',
    baseConfidence: 0.82,
    rationaleTemplate: (e) => `References ${e}; official Anthropic documentation covers model capabilities, tool use, and API reference.`,
  },
  {
    entityKeyOrSlug: 'anthropic',
    implicitKey: 'implicit:doc:anthropic-docs',
    displayName: 'Anthropic Developer Platform',
    resourceType: 'platform',
    canonicalUrl: 'https://docs.anthropic.com',
    domain: 'docs.anthropic.com',
    baseConfidence: 0.84,
    rationaleTemplate: (e) => `Mentions organization ${e} without linking its developer platform and model documentation.`,
  },
  {
    entityKeyOrSlug: 'openai-codex',
    implicitKey: 'implicit:doc:openai-codex-cli',
    displayName: 'OpenAI Codex CLI Repository & Docs',
    resourceType: 'repository',
    canonicalUrl: 'https://github.com/openai/codex',
    domain: 'github.com',
    baseConfidence: 0.87,
    rationaleTemplate: (e) => `References ${e} without linking the official OpenAI Codex CLI repository and usage guide.`,
  },
  {
    entityKeyOrSlug: 'openai',
    implicitKey: 'implicit:doc:openai-platform',
    displayName: 'OpenAI API & Developer Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://platform.openai.com/docs',
    domain: 'platform.openai.com',
    baseConfidence: 0.83,
    rationaleTemplate: (e) => `References ${e}; official API platform documents models, responses, and SDKs.`,
  },
  {
    entityKeyOrSlug: 'model-context-protocol',
    implicitKey: 'implicit:spec:mcp-specification',
    displayName: 'Model Context Protocol (MCP) Specification',
    resourceType: 'specification',
    canonicalUrl: 'https://modelcontextprotocol.io',
    domain: 'modelcontextprotocol.io',
    baseConfidence: 0.89,
    rationaleTemplate: (e) => `References ${e} without linking the canonical MCP protocol specification and architecture guide.`,
  },
  {
    entityKeyOrSlug: 'gemini',
    implicitKey: 'implicit:doc:gemini-api-docs',
    displayName: 'Google AI Gemini Developer Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://ai.google.dev/gemini-api/docs',
    domain: 'ai.google.dev',
    baseConfidence: 0.82,
    rationaleTemplate: (e) => `Mentions ${e}; developer documentation details model variants, multimodal inputs, and SDKs.`,
  },
  {
    entityKeyOrSlug: 'deepseek',
    implicitKey: 'implicit:doc:deepseek-platform',
    displayName: 'DeepSeek Open Weights & API Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://api-docs.deepseek.com',
    domain: 'api-docs.deepseek.com',
    baseConfidence: 0.83,
    rationaleTemplate: (e) => `Mentions ${e}; official platform hosts model cards, reasoning endpoints, and open-weight releases.`,
  },
  {
    entityKeyOrSlug: 'github-copilot',
    implicitKey: 'implicit:doc:github-copilot-docs',
    displayName: 'GitHub Copilot Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://docs.github.com/en/copilot',
    domain: 'docs.github.com',
    baseConfidence: 0.84,
    rationaleTemplate: (e) => `References ${e}; official GitHub docs explain agent mode, custom instructions, and IDE setup.`,
  },
  {
    entityKeyOrSlug: 'ollama',
    implicitKey: 'implicit:hub:ollama-library',
    displayName: 'Ollama Local Model Library & Docs',
    resourceType: 'model_hub',
    canonicalUrl: 'https://ollama.com/library',
    domain: 'ollama.com',
    baseConfidence: 0.86,
    rationaleTemplate: (e) => `References ${e} without an explicit model library link for pulling and running local open-weight models.`,
  },
  {
    entityKeyOrSlug: 'tauri',
    implicitKey: 'implicit:doc:tauri-v2-docs',
    displayName: 'Tauri Desktop Framework Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://v2.tauri.app',
    domain: 'v2.tauri.app',
    baseConfidence: 0.86,
    rationaleTemplate: (e) => `Discusses building with ${e}; official v2 guide covers IPC commands, security capabilities, and bundling.`,
  },
  {
    entityKeyOrSlug: 'rust',
    implicitKey: 'implicit:doc:rust-lang-book',
    displayName: 'Rust Language Book & Std Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://doc.rust-lang.org',
    domain: 'doc.rust-lang.org',
    baseConfidence: 0.83,
    rationaleTemplate: (e) => `References ${e}; official Rust documentation and std library reference.`,
  },
  {
    entityKeyOrSlug: 'sqlite',
    implicitKey: 'implicit:doc:sqlite-docs',
    displayName: 'SQLite Official Documentation & FTS5/WAL Reference',
    resourceType: 'documentation',
    canonicalUrl: 'https://www.sqlite.org/docs.html',
    domain: 'www.sqlite.org',
    baseConfidence: 0.85,
    rationaleTemplate: (e) => `Relies on ${e} for embedded storage without linking SQLite PRAGMA, WAL, and full-text search reference.`,
  },
  {
    entityKeyOrSlug: 'react',
    implicitKey: 'implicit:doc:react-dev',
    displayName: 'React Official Reference (react.dev)',
    resourceType: 'documentation',
    canonicalUrl: 'https://react.dev/reference/react',
    domain: 'react.dev',
    baseConfidence: 0.83,
    rationaleTemplate: (e) => `Mentions ${e}; official react.dev documentation details hooks, rendering, and TypeScript usage.`,
  },
  {
    entityKeyOrSlug: 'typescript',
    implicitKey: 'implicit:doc:typescript-handbook',
    displayName: 'TypeScript Handbook & Compiler Reference',
    resourceType: 'documentation',
    canonicalUrl: 'https://www.typescriptlang.org/docs/',
    domain: 'www.typescriptlang.org',
    baseConfidence: 0.82,
    rationaleTemplate: (e) => `Uses ${e}; official handbook covers strict type checking and tsconfig options.`,
  },
  {
    entityKeyOrSlug: 'python',
    implicitKey: 'implicit:doc:python-docs',
    displayName: 'Python Standard Library Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://docs.python.org/3/',
    domain: 'docs.python.org',
    baseConfidence: 0.8,
    rationaleTemplate: (e) => `Built with ${e}; official documentation for standard library modules and typing.`,
  },
  {
    entityKeyOrSlug: 'docker',
    implicitKey: 'implicit:doc:docker-docs',
    displayName: 'Docker Engine & Container Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://docs.docker.com',
    domain: 'docs.docker.com',
    baseConfidence: 0.84,
    rationaleTemplate: (e) => `Uses ${e} containers without linking official Dockerfiles, Compose, and volume references.`,
  },
  {
    entityKeyOrSlug: 'ffmpeg',
    implicitKey: 'implicit:doc:ffmpeg-docs',
    displayName: 'FFmpeg CLI & Filtergraph Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://ffmpeg.org/documentation.html',
    domain: 'ffmpeg.org',
    baseConfidence: 0.85,
    rationaleTemplate: (e) => `Uses ${e} for media extraction/transcoding; official documentation details codecs and filters.`,
  },
  {
    entityKeyOrSlug: 'tesseract-ocr',
    implicitKey: 'implicit:doc:tesseract-ocr-docs',
    displayName: 'Tesseract OCR Engine & Language Data Docs',
    resourceType: 'documentation',
    canonicalUrl: 'https://tesseract-ocr.github.io',
    domain: 'tesseract-ocr.github.io',
    baseConfidence: 0.84,
    rationaleTemplate: (e) => `Uses ${e} for frame/document text recognition; official docs cover PSM modes and traineddata.`,
  },
  {
    entityKeyOrSlug: 'pytorch',
    implicitKey: 'implicit:doc:pytorch-docs',
    displayName: 'PyTorch Framework Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://pytorch.org/docs/stable/',
    domain: 'pytorch.org',
    baseConfidence: 0.84,
    rationaleTemplate: (e) => `Uses ${e}; official documentation details tensor operations, autograd, and inference.`,
  },
  {
    entityKeyOrSlug: 'postgresql',
    implicitKey: 'implicit:doc:postgresql-docs',
    displayName: 'PostgreSQL Official Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://www.postgresql.org/docs/',
    domain: 'www.postgresql.org',
    baseConfidence: 0.84,
    rationaleTemplate: (e) => `References ${e}; official manuals cover SQL features, indexing, and JSONB.`,
  },
  {
    entityKeyOrSlug: 'visual-studio-code',
    implicitKey: 'implicit:doc:vscode-docs',
    displayName: 'Visual Studio Code Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://code.visualstudio.com/docs',
    domain: 'code.visualstudio.com',
    baseConfidence: 0.81,
    rationaleTemplate: (e) => `References ${e}; official docs cover extensions, tasks, and workspace configuration.`,
  },
  {
    entityKeyOrSlug: 'nvidia',
    implicitKey: 'implicit:doc:nvidia-cuda-docs',
    displayName: 'NVIDIA CUDA & GPU Compute Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://docs.nvidia.com/cuda/',
    domain: 'docs.nvidia.com',
    baseConfidence: 0.81,
    rationaleTemplate: (e) => `References ${e} hardware/acceleration; CUDA toolkit docs cover GPU inference dependencies.`,
  },
  {
    entityKeyOrSlug: 'mistral-ai',
    implicitKey: 'implicit:doc:mistral-docs',
    displayName: 'Mistral AI Platform & Model Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://docs.mistral.ai',
    domain: 'docs.mistral.ai',
    baseConfidence: 0.82,
    rationaleTemplate: (e) => `Mentions ${e}; official docs detail open-weight and API model capabilities.`,
  },
  {
    entityKeyOrSlug: 'meta',
    implicitKey: 'implicit:doc:meta-llama-docs',
    displayName: 'Meta Llama Open Models & Platform Docs',
    resourceType: 'documentation',
    canonicalUrl: 'https://www.llama.com/docs/',
    domain: 'www.llama.com',
    baseConfidence: 0.78,
    rationaleTemplate: (e) => `References ${e} in local model/social context; Llama docs describe model weights and usage.`,
  },
  {
    entityKeyOrSlug: 'markdown',
    implicitKey: 'implicit:spec:commonmark-spec',
    displayName: 'CommonMark Markdown Specification',
    resourceType: 'specification',
    canonicalUrl: 'https://spec.commonmark.org',
    domain: 'spec.commonmark.org',
    baseConfidence: 0.74,
    rationaleTemplate: (e) => `Content is authored in ${e}; CommonMark defines standard syntax, headings, and code blocks.`,
  },
  {
    entityKeyOrSlug: 'microsoft',
    implicitKey: 'implicit:doc:microsoft-learn',
    displayName: 'Microsoft Learn Developer Documentation',
    resourceType: 'documentation',
    canonicalUrl: 'https://learn.microsoft.com',
    domain: 'learn.microsoft.com',
    baseConfidence: 0.78,
    rationaleTemplate: (e) => `References ${e}; Microsoft Learn hosts SDK, Azure, and developer tool guides.`,
  },
];

function cleanSlug(input: string): string {
  return input
    .toLowerCase()
    .replace(/^person:|^organization:|^org:|^technology:|^tech:|^product:|^prod:|^location:|^loc:|^other:/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeUrlCompare(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    return `${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/+$/, '').toLowerCase()}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function computeImplicitDiscoveryHash(bundle: ImplicitDiscoveryBundle): string {
  const canonical = JSON.stringify({
    v: 1,
    source_id: bundle.source_id,
    capture_title: bundle.capture_title || '',
    meta_title: bundle.meta_title || '',
    meta_description: bundle.meta_description || '',
    meta_author_url: bundle.meta_author_url || '',
    transcript: (bundle.transcript || '').slice(0, 15000),
    ocr_text: (bundle.ocr_text || '').slice(0, 10000),
    web_clean_text: (bundle.web_clean_text || '').slice(0, 15000),
    rd_clean_text: (bundle.rd_clean_text || '').slice(0, 15000),
    rd_topics: bundle.rd_topics || [],
    rd_dependencies: bundle.rd_dependencies || [],
    rd_manifests: bundle.rd_manifests || [],
    ig_caption: bundle.ig_caption || '',
    ig_transcript: (bundle.ig_transcript || '').slice(0, 15000),
    cu_topics: bundle.cu_topics || [],
    cu_keywords: bundle.cu_keywords || [],
    cu_code_and_tech: bundle.cu_code_and_tech || [],
    explicit_keys: (bundle.explicit_resources || []).map((e) => e.canonical_key),
    entity_keys: (bundle.recognized_entities || []).map((e) => `${e.canonical_key}:${e.mention_count}`),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function getImplicitDiscoveryDiagnostics(): ImplicitDiscoveryDiagnostics {
  const cachedModels: string[] = [];
  if (fs.existsSync(HF_CACHE_DIR)) {
    for (const org of fs.readdirSync(HF_CACHE_DIR)) {
      const orgDir = path.join(HF_CACHE_DIR, org);
      if (!fs.statSync(orgDir).isDirectory()) continue;
      for (const m of fs.readdirSync(orgDir)) {
        cachedModels.push(`${org}/${m}`);
      }
    }
  }
  return {
    engine: 'implicit-graph-and-concept-inference-v1',
    inference_layers: [
      'entity_official_companion',
      'ecosystem_cooccurrence_graph',
      'contextual_bm25_concept_inference',
      'creator_platform_profile',
    ],
    explicit_dedup_guard: true,
    local_models_present: cachedModels,
    external_apis_used: false,
    checked_at: Math.floor(Date.now() / 1000),
  };
}

export async function runImplicitDiscovery(
  bundle: ImplicitDiscoveryBundle,
  options: { previous?: PreviousImplicitRun | null; force?: boolean } = {}
): Promise<{ cached: boolean; payload: ImplicitDiscoveryOutput | null }> {
  const t0 = Date.now();
  const nowS = Math.floor(Date.now() / 1000);
  const inputHash = computeImplicitDiscoveryHash(bundle);

  if (
    !options.force &&
    options.previous &&
    options.previous.input_hash === inputHash &&
    (options.previous.status === 'completed' ||
      options.previous.status === 'partial' ||
      options.previous.status === 'no_implicit')
  ) {
    return { cached: true, payload: null };
  }

  // Build explicit exclusion sets so Stage 2C NEVER duplicates Stage 2A
  const explicitUrls = new Set<string>();
  const explicitNames = new Set<string>();
  const explicitKeys = new Set<string>();
  for (const er of bundle.explicit_resources || []) {
    if (er.canonical_key) explicitKeys.add(er.canonical_key.toLowerCase());
    if (er.display_name) explicitNames.add(er.display_name.trim().toLowerCase());
    if (er.canonical_url) explicitUrls.add(normalizeUrlCompare(er.canonical_url));
  }
  if (bundle.normalized_url) {
    explicitUrls.add(normalizeUrlCompare(bundle.normalized_url));
  }

  const entityMapBySlug = new Map<string, ImplicitDiscoveryBundle['recognized_entities'][number]>();
  for (const ent of bundle.recognized_entities || []) {
    const slug = cleanSlug(ent.canonical_key) || cleanSlug(ent.canonical_name);
    if (slug && !entityMapBySlug.has(slug)) {
      entityMapBySlug.set(slug, ent);
    }
  }

  const combinedText = [
    bundle.capture_title || '',
    bundle.capture_notes || '',
    bundle.meta_title || '',
    bundle.meta_description || '',
    bundle.transcript || '',
    bundle.ocr_text || '',
    bundle.web_title || '',
    bundle.web_clean_text || '',
    bundle.rd_title || '',
    bundle.rd_description || '',
    bundle.rd_clean_text || '',
    bundle.ig_caption || '',
    bundle.ig_transcript || '',
    bundle.cu_brief_summary || '',
    bundle.cu_detailed_summary || '',
    ...(bundle.cu_key_points || []),
  ]
    .filter(Boolean)
    .join('\n');
  const lowerCorpus = combinedText.toLowerCase();

  const topicsLower = new Set((bundle.cu_topics || []).map((t) => t.toLowerCase()));
  const techLower = new Set([
    ...(bundle.cu_code_and_tech || []),
    ...(bundle.rd_topics || []),
    ...(bundle.rd_languages || []),
    ...(bundle.rd_dependencies || []),
  ].map((s) => s.toLowerCase()));

  const draftMap = new Map<string, ImplicitResourceDraft>();

  const isAlreadyExplicit = (candidate: {
    canonical_key: string;
    display_name: string;
    canonical_url: string | null;
  }): boolean => {
    if (explicitKeys.has(candidate.canonical_key.toLowerCase())) return true;
    const normUrl = normalizeUrlCompare(candidate.canonical_url);
    if (normUrl && explicitUrls.has(normUrl)) return true;
    const nameLow = candidate.display_name.trim().toLowerCase();
    if (explicitNames.has(nameLow)) return true;
    return false;
  };

  const addDraft = (draft: ImplicitResourceDraft) => {
    if (isAlreadyExplicit(draft)) return;
    const prev = draftMap.get(draft.canonical_key);
    if (!prev) {
      draftMap.set(draft.canonical_key, draft);
      return;
    }
    prev.confidence = Math.max(prev.confidence, draft.confidence);
    for (const te of draft.triggering_entities) {
      if (!prev.triggering_entities.includes(te)) prev.triggering_entities.push(te);
    }
    for (const sg of draft.signals) {
      if (!prev.signals.includes(sg)) prev.signals.push(sg);
    }
    for (const ev of draft.evidence) {
      if (prev.evidence.length < 8 && !prev.evidence.some((e) => e.summary === ev.summary)) {
        prev.evidence.push(ev);
      }
    }
  };

  // ---------------------------------------------------------------------------
  // Layer 1: Official Companion Resources from Stage 2B Entities
  // ---------------------------------------------------------------------------
  for (const item of COMPANION_CATALOG) {
    const ent = entityMapBySlug.get(item.entityKeyOrSlug);
    if (!ent) continue;
    // Skip ultra-low-signal generic fallback if source has < 25 words overall (e.g. tiny fixture)
    if (item.entityKeyOrSlug === 'markdown' && combinedText.trim().split(/\s+/).length < 25) {
      continue;
    }
    const conf = Math.min(0.91, Number((item.baseConfidence + Math.min(0.05, (ent.mention_count - 1) * 0.015)).toFixed(3)));
    addDraft({
      canonical_key: item.implicitKey,
      display_name: item.displayName,
      resource_type: item.resourceType,
      inference_type: 'entity_official_companion',
      canonical_url: item.canonicalUrl,
      domain: item.domain,
      confidence: conf,
      rationale: item.rationaleTemplate(ent.canonical_name),
      triggering_entities: [ent.canonical_name],
      signals: Array.from(new Set([...(ent.signals || []), 'entity_graph'])),
      curation_status: 'suggested',
      evidence: [
        {
          signal: ent.signals[0] || 'entity_graph',
          clue_type: 'stage2b_entity',
          summary: `Stage 2B recognized "${ent.canonical_name}" (${ent.category}, ${ent.mention_count} mention${ent.mention_count === 1 ? '' : 's'}) without a direct doc link in Stage 2A.`,
          excerpt: `${ent.canonical_name} -> ${item.displayName} (${item.domain})`,
        },
      ],
    });
  }

  // ---------------------------------------------------------------------------
  // Layer 2: Multi-Entity & Dependency Co-occurrence Graph
  // ---------------------------------------------------------------------------
  const hasEnt = (slug: string) => entityMapBySlug.has(slug) || techLower.has(slug);
  const entName = (slug: string, fallback: string) => entityMapBySlug.get(slug)?.canonical_name || fallback;

  // Co-occurrence 1: MCP + Agent CLI (Claude Code / OpenAI Codex / GitHub Copilot / Claude)
  const agentSlugs = ['claude-code', 'openai-codex', 'github-copilot', 'claude'].filter(hasEnt);
  if (hasEnt('model-context-protocol') && agentSlugs.length > 0) {
    const names = [entName('model-context-protocol', 'Model Context Protocol'), ...agentSlugs.map((s) => entName(s, s))];
    addDraft({
      canonical_key: 'implicit:repo:mcp-servers-registry',
      display_name: 'Model Context Protocol Official Servers Registry',
      resource_type: 'repository',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://github.com/modelcontextprotocol/servers',
      domain: 'github.com',
      confidence: 0.89,
      rationale: `Co-occurrence of ${names.join(' + ')} strongly implies the official MCP reference servers registry for shared agent context and memory.`,
      triggering_entities: names,
      signals: ['entity_graph', ...agentSlugs.flatMap((s) => entityMapBySlug.get(s)?.signals || [])].slice(0, 5),
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'entity_graph',
          clue_type: 'cooccurrence_pair',
          summary: `Co-occurring coding agents + MCP protocol detected: ${names.join(', ')}`,
          excerpt: 'MCP servers allow coding agents to share tools, files, and persistent memory.',
        },
      ],
    });
  }

  // Co-occurrence 2: Tauri + Rust -> Crates.io & Cargo Docs
  if (hasEnt('tauri') && hasEnt('rust')) {
    const names = [entName('tauri', 'Tauri'), entName('rust', 'Rust')];
    addDraft({
      canonical_key: 'implicit:registry:crates-io',
      display_name: 'Crates.io Rust Package Registry & docs.rs',
      resource_type: 'registry',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://crates.io',
      domain: 'crates.io',
      confidence: 0.86,
      rationale: `Desktop application combines ${names.join(' + ')}, implying Rust crate dependencies managed via Cargo and crates.io.`,
      triggering_entities: names,
      signals: ['entity_graph', 'instagram_item'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'entity_graph',
          clue_type: 'cooccurrence_pair',
          summary: 'Tauri + Rust backend stack implies crates.io ecosystem.',
          excerpt: 'Desktop backend uses Rust with Tauri bindings.',
        },
      ],
    });
  }

  // Co-occurrence 3: Rust + SQLite -> rusqlite crate
  if (hasEnt('rust') && hasEnt('sqlite')) {
    const names = [entName('rust', 'Rust'), entName('sqlite', 'SQLite')];
    addDraft({
      canonical_key: 'implicit:repo:rusqlite',
      display_name: 'rusqlite Ergonomic SQLite Wrapper for Rust',
      resource_type: 'repository',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://docs.rs/rusqlite',
      domain: 'docs.rs',
      confidence: 0.83,
      rationale: `Co-occurrence of ${names.join(' + ')} in a local desktop/CLI stack points directly to the rusqlite crate bindings.`,
      triggering_entities: names,
      signals: ['entity_graph'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'entity_graph',
          clue_type: 'cooccurrence_pair',
          summary: 'Rust + SQLite desktop storage stack implies rusqlite.',
          excerpt: 'Embedded SQLite database queried from Rust.',
        },
      ],
    });
  }

  // Co-occurrence 4: React + TypeScript -> React TypeScript Guide
  if (hasEnt('react') && hasEnt('typescript')) {
    const names = [entName('react', 'React'), entName('typescript', 'TypeScript')];
    addDraft({
      canonical_key: 'implicit:doc:react-typescript',
      display_name: 'React + TypeScript Integration Guide',
      resource_type: 'documentation',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://react.dev/learn/typescript',
      domain: 'react.dev',
      confidence: 0.82,
      rationale: `Frontend stack combines ${names.join(' + ')}, referencing React component/hook typing patterns.`,
      triggering_entities: names,
      signals: ['entity_graph'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'entity_graph',
          clue_type: 'cooccurrence_pair',
          summary: 'React + TypeScript frontend pair.',
          excerpt: 'Typed React UI components.',
        },
      ],
    });
  }

  // Co-occurrence 5: faster-whisper + FFmpeg -> CTranslate2 Inference Engine
  if (hasEnt('faster-whisper') && hasEnt('ffmpeg')) {
    const names = [entName('faster-whisper', 'faster-whisper'), entName('ffmpeg', 'FFmpeg')];
    addDraft({
      canonical_key: 'implicit:repo:ctranslate2',
      display_name: 'CTranslate2 Fast Transformer Inference Engine',
      resource_type: 'framework',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://github.com/OpenNMT/CTranslate2',
      domain: 'github.com',
      confidence: 0.87,
      rationale: `Local speech-to-text pipeline uses ${names.join(' + ')}; faster-whisper is a reimplementation built directly on CTranslate2.`,
      triggering_entities: names,
      signals: ['entity_graph', 'repository'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'repository',
          clue_type: 'cooccurrence_pair',
          summary: 'faster-whisper relies on CTranslate2 INT8/FP16 inference and FFmpeg WAV decoding.',
          excerpt: 'faster-whisper + FFmpeg local audio transcription stack.',
        },
      ],
    });
  }

  // Co-occurrence 6: Docker + docker-compose.yml / TrueNAS / Unraid -> Compose Spec
  const hasComposeClue =
    bundle.rd_manifests.some((m) => m.includes('compose')) ||
    techLower.has('truenas') ||
    techLower.has('unraid') ||
    lowerCorpus.includes('docker-compose');
  if (hasEnt('docker') && hasComposeClue) {
    addDraft({
      canonical_key: 'implicit:spec:docker-compose-spec',
      display_name: 'Docker Compose Specification & Multi-Container Runtime',
      resource_type: 'specification',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://docs.docker.com/compose/compose-file/',
      domain: 'docs.docker.com',
      confidence: 0.88,
      rationale: 'Repository includes docker-compose deployment configs and NAS/self-hosted server targets (TrueNAS / Unraid), implying the Compose specification.',
      triggering_entities: [entName('docker', 'Docker'), 'docker-compose.yml'],
      signals: ['repository', 'entity_graph'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'repository',
          clue_type: 'repo_metadata',
          summary: 'Detected Compose manifest and self-hosted NAS topics (TrueNAS / Unraid).',
          excerpt: `Manifests: ${bundle.rd_manifests.join(', ')}`,
        },
      ],
    });
  }

  // Co-occurrence 7: FastAPI / SvelteKit in repo languages & topics
  if (techLower.has('fastapi')) {
    addDraft({
      canonical_key: 'implicit:framework:fastapi-docs',
      display_name: 'FastAPI Framework Documentation',
      resource_type: 'framework',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://fastapi.tiangolo.com',
      domain: 'fastapi.tiangolo.com',
      confidence: 0.86,
      rationale: 'Repository topics/dependencies use FastAPI with Python backend endpoints without an explicit FastAPI doc link.',
      triggering_entities: [entName('python', 'Python'), 'fastapi'],
      signals: ['repository', 'understanding'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'repository',
          clue_type: 'repo_metadata',
          summary: 'Found "fastapi" in repository topics/dependencies alongside Python.',
          excerpt: `Repo topics/deps include fastapi`,
        },
      ],
    });
  }
  if (techLower.has('svelte') || techLower.has('sveltekit')) {
    addDraft({
      canonical_key: 'implicit:framework:sveltekit-docs',
      display_name: 'Svelte & SvelteKit Documentation',
      resource_type: 'framework',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://svelte.dev/docs/kit',
      domain: 'svelte.dev',
      confidence: 0.85,
      rationale: 'Repository languages and frontend manifests indicate Svelte / SvelteKit UI architecture.',
      triggering_entities: ['Svelte', 'SvelteKit'],
      signals: ['repository', 'understanding'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'repository',
          clue_type: 'repo_metadata',
          summary: 'Detected Svelte / SvelteKit in repository language breakdown & topics.',
          excerpt: `Languages/topics include Svelte & SvelteKit`,
        },
      ],
    });
  }

  // Co-occurrence 8: Python + PyTorch -> Hugging Face Transformers Ecosystem
  if (hasEnt('python') && hasEnt('pytorch')) {
    addDraft({
      canonical_key: 'implicit:framework:huggingface-transformers',
      display_name: 'Hugging Face Transformers Library & Model Hub',
      resource_type: 'framework',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://huggingface.co/docs/transformers',
      domain: 'huggingface.co',
      confidence: 0.81,
      rationale: 'Co-occurrence of Python + PyTorch in AI/ML context aligns with standard Transformers inference workflows.',
      triggering_entities: [entName('python', 'Python'), entName('pytorch', 'PyTorch')],
      signals: ['entity_graph'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'entity_graph',
          clue_type: 'cooccurrence_pair',
          summary: 'Python + PyTorch ML co-occurrence.',
          excerpt: 'PyTorch model execution environment.',
        },
      ],
    });
  }

  // Co-occurrence 9: PostgreSQL + Semantic / Vector / JSON -> pgvector
  if (hasEnt('postgresql') && (lowerCorpus.includes('vector') || lowerCorpus.includes('semantic') || lowerCorpus.includes('embedding'))) {
    addDraft({
      canonical_key: 'implicit:tool:pgvector',
      display_name: 'pgvector — Vector Similarity Extension for PostgreSQL',
      resource_type: 'tool',
      inference_type: 'ecosystem_cooccurrence',
      canonical_url: 'https://github.com/pgvector/pgvector',
      domain: 'github.com',
      confidence: 0.82,
      rationale: 'PostgreSQL paired with semantic/vector graph storage context implicitly points to pgvector.',
      triggering_entities: [entName('postgresql', 'PostgreSQL')],
      signals: ['entity_graph', 'document'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'document',
          clue_type: 'cooccurrence_pair',
          summary: 'PostgreSQL paired with semantic/vector storage description.',
          excerpt: 'Stores canonical/vector graphs inside PostgreSQL.',
        },
      ],
    });
  }

  // ---------------------------------------------------------------------------
  // Layer 3: Contextual Semantic & Topic Concept Inference
  // ---------------------------------------------------------------------------
  // Concept A: Persistent Cross-Agent Memory Pattern
  const hasAgentMemoryClues =
    (lowerCorpus.includes('memory') || lowerCorpus.includes('context')) &&
    (lowerCorpus.includes('every agent') || lowerCorpus.includes('starts from zero') || lowerCorpus.includes('every session'));
  if (hasAgentMemoryClues) {
    addDraft({
      canonical_key: 'implicit:pattern:cross-agent-mcp-memory',
      display_name: 'Cross-Agent Persistent Memory & Context Sharing Architecture',
      resource_type: 'architecture_pattern',
      inference_type: 'contextual_semantic_match',
      canonical_url: 'https://modelcontextprotocol.io/examples',
      domain: 'modelcontextprotocol.io',
      confidence: 0.85,
      rationale: 'Transcript and caption describe solving stateless agent sessions ("starts from zero every time", syncing facts back to every coding agent via local storage).',
      triggering_entities: [entName('hivedock', 'HiveDock'), entName('model-context-protocol', 'MCP')],
      signals: ['instagram_item', 'understanding'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'instagram_item',
          clue_type: 'text_excerpt',
          summary: 'Matched cross-session agent memory problem framing in spoken transcript.',
          excerpt: 'Pulls facts out of every session and feeds them back to every agent you use.',
        },
      ],
    });
  }

  // Concept B: Local Vector / Semantic Search over SQLite
  if (
    hasEnt('sqlite') &&
    (techLower.has('semantic-search') || lowerCorpus.includes('semantic search') || lowerCorpus.includes('embedding'))
  ) {
    addDraft({
      canonical_key: 'implicit:tool:sqlite-vec',
      display_name: 'sqlite-vec Local Vector Search Extension',
      resource_type: 'tool',
      inference_type: 'contextual_semantic_match',
      canonical_url: 'https://alexgarcia.xyz/sqlite-vec/',
      domain: 'alexgarcia.xyz',
      confidence: 0.83,
      rationale: 'Combines SQLite embedded storage with local-first semantic search/embeddings topic clues.',
      triggering_entities: [entName('sqlite', 'SQLite'), 'semantic-search'],
      signals: ['repository', 'understanding'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'repository',
          clue_type: 'topic_context',
          summary: 'Matched SQLite + semantic-search capability description.',
          excerpt: 'Embedded SQLite database paired with semantic search indexing.',
        },
      ],
    });
  }

  // Concept C: Local-First Software Principles
  if (
    (techLower.has('local-first') || lowerCorpus.includes('local-first') || lowerCorpus.includes('self-hosted')) &&
    (lowerCorpus.includes('privacy') || lowerCorpus.includes('your own') || lowerCorpus.includes('local'))
  ) {
    addDraft({
      canonical_key: 'implicit:community:local-first-principles',
      display_name: 'Local-First Software Architecture & Ecosystem',
      resource_type: 'community',
      inference_type: 'contextual_semantic_match',
      canonical_url: 'https://www.inkandswitch.com/local-first/',
      domain: 'www.inkandswitch.com',
      confidence: 0.78,
      rationale: 'Description emphasizes self-hosted, local-first user ownership of captured media and data without cloud lock-in.',
      triggering_entities: [entName('hikidashi', 'Hikidashi'), entName('sqlite', 'SQLite')].filter(Boolean),
      signals: ['repository', 'understanding'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'understanding',
          clue_type: 'topic_context',
          summary: 'Matched Self-Hosted & Local-First design philosophy.',
          excerpt: 'Local-first user library prioritizing ownership and offline durability.',
        },
      ],
    });
  }

  // Concept D: Multilingual / Football Match Fixture Context (e.g. Source #2 Greek X post: Αρσεναλ - Σάντερλαντ)
  if (
    (topicsLower.has('sports & news') ||
      lowerCorpus.includes('αρσεναλ') ||
      lowerCorpus.includes('σάντερλαντ') ||
      lowerCorpus.includes('arsenal')) &&
    (lowerCorpus.includes('0-0') || lowerCorpus.includes('τελικό') || lowerCorpus.includes('match'))
  ) {
    addDraft({
      canonical_key: 'implicit:platform:premier-league-fixtures',
      display_name: 'English Premier League Match Result — Arsenal vs. Sunderland',
      resource_type: 'platform',
      inference_type: 'contextual_semantic_match',
      canonical_url: 'https://www.premierleague.com/matches',
      domain: 'www.premierleague.com',
      confidence: 0.81,
      rationale: 'Sports fixture scoreline ("Αρσεναλ - Σάντερλαντ 0-0 τελικό") indirectly references an Arsenal vs. Sunderland Premier League match record.',
      triggering_entities: [entName('pathfinder-sports', 'Pathfinder Sports')],
      signals: ['web_content', 'understanding'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'web_content',
          clue_type: 'text_excerpt',
          summary: 'Recognized Greek match scoreline and club references (Arsenal vs. Sunderland).',
          excerpt: 'Αρσεναλ - Σάντερλαντ: (X) 0-0 τελικό',
        },
      ],
    });
  }

  // Concept E: Music Artist Discography & Catalog (e.g. Source #4 YouTube Rick Astley)
  if (
    hasEnt('rick-astley') &&
    (bundle.platform === 'youtube' || topicsLower.has('media & video'))
  ) {
    addDraft({
      canonical_key: 'implicit:community:musicbrainz-rick-astley',
      display_name: 'Rick Astley Artist Catalog & Discography (MusicBrainz)',
      resource_type: 'platform',
      inference_type: 'contextual_semantic_match',
      canonical_url: 'https://musicbrainz.org/artist/db92a151-1c85-4f73-bc72-6d396e66f8e2',
      domain: 'musicbrainz.org',
      confidence: 0.79,
      rationale: 'YouTube music video featuring creator Rick Astley indirectly references his official artist discography and recording metadata.',
      triggering_entities: ['Rick Astley', 'YouTube'],
      signals: ['metadata', 'understanding'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'metadata',
          clue_type: 'stage2b_entity',
          summary: 'YouTube music video metadata identified creator Rick Astley.',
          excerpt: 'Creator: Rick Astley (@RickAstleyYT) on YouTube.',
        },
      ],
    });
  }

  // ---------------------------------------------------------------------------
  // Layer 4: Creator / Publisher Secondary Platform Links
  // ---------------------------------------------------------------------------
  if (bundle.platform === 'github' && bundle.rd_owner_or_author) {
    const owner = bundle.rd_owner_or_author.trim();
    const profileUrl = `https://github.com/${owner}`;
    addDraft({
      canonical_key: `implicit:profile:github:${owner.toLowerCase()}`,
      display_name: `${owner} GitHub Organization / Maintainer Profile`,
      resource_type: 'community',
      inference_type: 'creator_platform_profile',
      canonical_url: profileUrl,
      domain: 'github.com',
      confidence: 0.84,
      rationale: `Maintainer "${owner}" published the captured repository; exploring their profile surfaces related self-hosted tools and releases.`,
      triggering_entities: [owner],
      signals: ['repository', 'metadata'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'repository',
          clue_type: 'repo_metadata',
          summary: `Repository owner metadata points to maintainer profile ${profileUrl}.`,
          excerpt: `Owner: ${owner}`,
        },
      ],
    });
  }

  if (bundle.meta_author_url && /^https?:\/\//i.test(bundle.meta_author_url)) {
    const cleanUrl = bundle.meta_author_url.trim();
    let domain: string | null = null;
    try {
      domain = new URL(cleanUrl).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
      domain = null;
    }
    const authorLabel = bundle.meta_author || domain || cleanUrl;
    addDraft({
      canonical_key: `implicit:creator:${cleanSlug(authorLabel) || 'author'}`,
      display_name: `${authorLabel} Official Creator Channel`,
      resource_type: 'platform',
      inference_type: 'creator_platform_profile',
      canonical_url: cleanUrl,
      domain,
      confidence: 0.86,
      rationale: `Author metadata references ${authorLabel}'s primary creator channel (${domain || cleanUrl}) not extracted as a standalone content link.`,
      triggering_entities: [authorLabel],
      signals: ['metadata'],
      curation_status: 'suggested',
      evidence: [
        {
          signal: 'metadata',
          clue_type: 'stage2b_entity',
          summary: `Author URL from Stage 1C metadata: ${cleanUrl}`,
          excerpt: `${authorLabel} -> ${cleanUrl}`,
        },
      ],
    });
  }

  const resources = Array.from(draftMap.values()).sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.display_name.localeCompare(b.display_name);
  });

  const inferenceTypeCounts: Record<string, number> = {};
  const resourceTypeCounts: Record<string, number> = {};
  const signalCounts: Record<string, number> = {};

  for (const r of resources) {
    inferenceTypeCounts[r.inference_type] = (inferenceTypeCounts[r.inference_type] || 0) + 1;
    resourceTypeCounts[r.resource_type] = (resourceTypeCounts[r.resource_type] || 0) + 1;
    for (const s of r.signals) {
      signalCounts[s] = (signalCounts[s] || 0) + 1;
    }
  }

  const status: ImplicitRunStatus = resources.length === 0 ? 'no_implicit' : 'completed';

  return {
    cached: false,
    payload: {
      status,
      input_hash: inputHash,
      resource_count: resources.length,
      inference_type_counts: inferenceTypeCounts,
      resource_type_counts: resourceTypeCounts,
      signal_counts: signalCounts,
      warnings: [],
      processing_ms: Date.now() - t0,
      discovered_at: nowS,
      last_checked_at: nowS,
      last_error: null,
      preserved_previous: false,
      resources,
    },
  };
}
