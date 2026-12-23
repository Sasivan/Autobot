import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseTld } from 'tldts';
import nlp from 'compromise';
import { env as hfEnv, pipeline } from '@huggingface/transformers';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const HF_CACHE_DIR = path.join(MODELS_DIR, 'transformers');
const EMBED_MODEL = process.env.HIKIDASHI_CLASSIFIER_EMBED_MODEL?.trim() || 'Xenova/bge-small-en-v1.5';

fs.mkdirSync(HF_CACHE_DIR, { recursive: true });

export type UnifiedOriginKind = 'explicit' | 'implicit';

export type UnifiedResourceType =
  | 'repository'
  | 'documentation'
  | 'specification'
  | 'framework'
  | 'library_package'
  | 'tool_cli'
  | 'ai_model_platform'
  | 'database_storage'
  | 'website'
  | 'article_post'
  | 'research_paper'
  | 'organization'
  | 'person'
  | 'community'
  | 'media_creative'
  | 'architecture_pattern';

export type ClassificationMethod =
  | 'hybrid_rules_plus_bge'
  | 'deterministic_plus_tldts'
  | 'semantic_bge_fallback'
  | 'manual_override';

export type ClassificationRunStatus = 'completed' | 'partial' | 'no_resources' | 'failed';
export type ClassificationReviewStatus = 'auto_classified' | 'verified' | 'overridden';

export interface ClassificationEvidenceItem {
  signal_layer: 'domain_tldts' | 'url_path' | 'nlp_cues' | 'prior_discovery' | 'entity_context' | 'semantic_bge';
  rule_id: string;
  feature: string;
  weight: number;
  explanation: string;
}

export interface ClassificationAlternative {
  resource_type: UnifiedResourceType;
  category: string;
  subcategory: string;
  score: number;
}

export interface UnifiedResourceInput {
  origin_kind: UnifiedOriginKind;
  origin_record_id: number;
  source_id: number;
  capture_id: number;
  canonical_key: string;
  display_name: string;
  prior_type: string;
  canonical_url: string | null;
  domain: string | null;
  prior_confidence: number;
  signals: string[];
  inference_type: string | null;
  rationale: string | null;
  triggering_entities: string[];
  extraction_method: string | null;
  source_platform: string | null;
  source_type: string | null;
  source_title: string | null;
  context_topics: string[];
  context_keywords: string[];
  context_summary: string | null;
}

export interface ClassificationSourceBundle {
  source_id: number;
  capture_id: number;
  platform: string;
  source_type: string;
  original_input: string;
  capture_title: string | null;
  cu_category: string | null;
  cu_brief_summary: string | null;
  cu_topics: string[];
  cu_keywords: string[];
  explicit_items: UnifiedResourceInput[];
  implicit_items: UnifiedResourceInput[];
}

export interface PreviousClassificationRun {
  status: ClassificationRunStatus;
  input_hash: string | null;
  total_classified: number;
  classified_at: number | null;
}

export interface ResourceClassificationDraft {
  origin_kind: UnifiedOriginKind;
  origin_record_id: number;
  canonical_key: string;
  display_name: string;
  canonical_url: string | null;
  domain: string | null;
  prior_type: string;
  resource_type: UnifiedResourceType;
  category: string;
  subcategory: string;
  confidence: number;
  classification_method: ClassificationMethod;
  deterministic_score: number;
  semantic_score: number;
  semantic_model: string | null;
  evidence: ClassificationEvidenceItem[];
  alternatives: ClassificationAlternative[];
  signals: string[];
  triggering_entities: string[];
  rationale: string | null;
  input_hash: string;
}

export interface AdoptedDependencyInfo {
  name: string;
  version: string;
  license: string;
  repository: string;
  offline_capable: boolean;
  cached_locally: boolean;
  purpose: string;
}

export interface ClassificationDiagnostics {
  engine: string;
  embed_model: string;
  embed_cached: boolean;
  embed_offline_only: boolean;
  external_apis_used: boolean;
  taxonomy_categories: string[];
  taxonomy_resource_types: UnifiedResourceType[];
  adopted_dependencies: AdoptedDependencyInfo[];
  checked_at: number;
}

export interface ClassificationRunOutput {
  status: ClassificationRunStatus;
  input_hash: string;
  explicit_count: number;
  implicit_count: number;
  total_classified: number;
  model_used: string | null;
  type_counts: Record<string, number>;
  category_counts: Record<string, number>;
  warnings: string[];
  processing_ms: number;
  classified_at: number;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  classifications: ResourceClassificationDraft[];
}

interface TaxonomyPrototype {
  id: string;
  resource_type: UnifiedResourceType;
  category: string;
  subcategory: string;
  description: string;
  keywords: string[];
  domains: string[];
  urlPathCues: string[];
  subdomains: string[];
  priorTypes: string[];
}

const TAXONOMY_PROTOTYPES: TaxonomyPrototype[] = [
  {
    id: 'ai_agentic_mcp',
    resource_type: 'specification',
    category: 'AI & Machine Learning',
    subcategory: 'Agentic Coding & Protocols',
    description:
      'Model Context Protocol MCP specification, agentic coding tools, Claude Code, OpenAI Codex CLI, GitHub Copilot, AI agent server registries, and cross-agent persistent memory protocols',
    keywords: ['mcp', 'model context protocol', 'claude code', 'codex', 'copilot', 'agent', 'agentic', 'prompt engineering', 'tool use', 'ai assistant'],
    domains: ['modelcontextprotocol.io', 'github.com/modelcontextprotocol', 'github.com/openai/codex'],
    urlPathCues: ['/claude-code', '/copilot', '/examples', '/mcp'],
    subdomains: [],
    priorTypes: ['specification', 'ai_tool'],
  },
  {
    id: 'ai_llm_platforms',
    resource_type: 'ai_model_platform',
    category: 'AI & Machine Learning',
    subcategory: 'LLM Platforms & Local Inference',
    description:
      'Large language model APIs, open-weight model platforms, local LLM runtimes, Ollama, Llama, Gemini, Anthropic Claude, OpenAI, Mistral, DeepSeek, Hugging Face model hub, and GPU CUDA inference engines',
    keywords: ['llm', 'ollama', 'llama', 'gemini', 'claude', 'anthropic', 'openai', 'mistral', 'deepseek', 'hugging face', 'huggingface', 'ctranslate2', 'whisper', 'cuda', 'local model', 'open weights', 'gpt', 'transformer', 'inference'],
    domains: ['ollama.com', 'llama.com', 'ai.google.dev', 'docs.anthropic.com', 'platform.openai.com', 'docs.mistral.ai', 'api-docs.deepseek.com', 'huggingface.co', 'docs.nvidia.com'],
    urlPathCues: ['/gemini-api', '/cuda', '/models', '/api-docs'],
    subdomains: ['api-docs', 'platform'],
    priorTypes: ['ai_tool', 'model_hub', 'platform'],
  },
  {
    id: 'data_vector_search',
    resource_type: 'database_storage',
    category: 'Data & Storage',
    subcategory: 'Vector Search & Embeddings',
    description:
      'Vector databases, embedding indexes, pgvector, sqlite-vec, semantic retrieval, similarity search, hybrid RAG indexing, and local vector extensions',
    keywords: ['vector', 'embedding', 'pgvector', 'sqlite-vec', 'faiss', 'qdrant', 'chroma', 'rag', 'semantic search', 'similarity'],
    domains: ['alexgarcia.xyz', 'github.com/pgvector', 'qdrant.tech'],
    urlPathCues: ['/sqlite-vec', '/pgvector'],
    subdomains: [],
    priorTypes: ['tool', 'package', 'library_package'],
  },
  {
    id: 'data_sql_engines',
    resource_type: 'database_storage',
    category: 'Data & Storage',
    subcategory: 'Relational & Embedded Databases',
    description:
      'SQL database engines, SQLite, PostgreSQL, WAL mode, FTS5 full-text search, rusqlite database drivers, relational schemas, and embedded local persistence',
    keywords: ['sqlite', 'postgresql', 'postgres', 'sql', 'fts5', 'wal', 'rusqlite', 'database', 'relational', 'persistence'],
    domains: ['sqlite.org', 'postgresql.org', 'docs.rs'],
    urlPathCues: ['/rusqlite', '/sqlite', '/postgres'],
    subdomains: [],
    priorTypes: ['software', 'documentation', 'repository'],
  },
  {
    id: 'dev_desktop_web_frameworks',
    resource_type: 'framework',
    category: 'Web & Application Engineering',
    subcategory: 'Frontend & Desktop Frameworks',
    description:
      'Frontend UI frameworks, React, SvelteKit, Tailwind CSS, TypeScript compiler, FastAPI web backend, and Tauri desktop application frameworks',
    keywords: ['react', 'svelte', 'sveltekit', 'tauri', 'fastapi', 'typescript', 'tailwind', 'vite', 'next.js', 'frontend', 'desktop framework', 'ui framework'],
    domains: ['react.dev', 'svelte.dev', 'tauri.app', 'fastapi.tiangolo.com', 'typescriptlang.org'],
    urlPathCues: ['/docs/kit', '/learn/typescript', '/reference/react'],
    subdomains: ['v2'],
    priorTypes: ['framework'],
  },
  {
    id: 'dev_rust_systems',
    resource_type: 'documentation',
    category: 'Systems & Languages',
    subcategory: 'Rust, Python & Language Runtimes',
    description:
      'Programming language references, Rust Language Book, Python standard library docs, Crates.io package registry, docs.rs crates, PyPI, npm registries, and systems programming',
    keywords: ['rust', 'crates.io', 'docs.rs', 'crate', 'cargo', 'python', 'standard library', 'pypi', 'npm', 'language book', 'compiler'],
    domains: ['rust-lang.org', 'crates.io', 'docs.rs', 'docs.python.org', 'pypi.org', 'npmjs.com'],
    urlPathCues: ['/3/', '/crates', '/reference'],
    subdomains: ['doc', 'crates'],
    priorTypes: ['registry', 'package', 'documentation'],
  },
  {
    id: 'dev_infra_containers_ocr',
    resource_type: 'tool_cli',
    category: 'Developer Infrastructure',
    subcategory: 'Containers, Media & CLI Tooling',
    description:
      'Docker containers, Docker Compose multi-service orchestration, FFmpeg audio/video processing, Tesseract OCR engine, build automation, and developer command-line utilities',
    keywords: ['docker', 'compose', 'container', 'ffmpeg', 'tesseract', 'ocr', 'cli', 'devops', 'orchestration', 'yt-dlp'],
    domains: ['docs.docker.com', 'docker.com', 'ffmpeg.org', 'tesseract-ocr.github.io'],
    urlPathCues: ['/compose', '/engine', '/ocr'],
    subdomains: ['docs'],
    priorTypes: ['tool', 'software'],
  },
  {
    id: 'doc_specs_architecture',
    resource_type: 'architecture_pattern',
    category: 'Documentation & Standards',
    subcategory: 'Specifications & Architecture Patterns',
    description:
      'Technical specifications, CommonMark Markdown spec, local-first software principles, software architecture patterns, standards RFCs, and system design essays',
    keywords: ['specification', 'commonmark', 'markdown', 'local-first', 'architecture', 'pattern', 'rfc', 'standard', 'inkandswitch', 'principles', 'persistent memory'],
    domains: ['commonmark.org', 'inkandswitch.com', 'w3.org', 'ietf.org'],
    urlPathCues: ['/local-first', '/spec', '/standard'],
    subdomains: ['spec'],
    priorTypes: ['specification', 'standard', 'architecture_pattern'],
  },
  {
    id: 'code_repositories',
    resource_type: 'repository',
    category: 'Software Engineering',
    subcategory: 'Open-Source Code Repositories',
    description:
      'GitHub and GitLab open-source repositories, source code trees, project READMEs, issue trackers, and maintainer codebases',
    keywords: ['repository', 'github', 'gitlab', 'source code', 'open source', 'tree', 'readme', 'commit'],
    domains: ['github.com', 'gitlab.com', 'codeberg.org'],
    urlPathCues: ['/spanthetree/', '/servers'],
    subdomains: [],
    priorTypes: ['repository'],
  },
  {
    id: 'docs_general_reference',
    resource_type: 'documentation',
    category: 'Documentation & Standards',
    subcategory: 'Developer Guides & API Docs',
    description:
      'Official developer documentation portals, API reference manuals, integration guides, SDK tutorials, and technical handbooks',
    keywords: ['documentation', 'docs', 'api reference', 'handbook', 'manual', 'guide', 'tutorial', 'reference'],
    domains: ['docs.github.com', 'developer.mozilla.org', 'readthedocs.io'],
    urlPathCues: ['/docs', '/guide', '/reference', '/handbook'],
    subdomains: ['docs', 'developer', 'developers', 'devdocs'],
    priorTypes: ['documentation', 'api'],
  },
  {
    id: 'research_papers',
    resource_type: 'research_paper',
    category: 'Research & Academia',
    subcategory: 'Preprints & Scientific Publications',
    description:
      'Academic papers, arXiv preprints, DOI research articles, benchmarks, whitepapers, and university technical publications',
    keywords: ['arxiv', 'paper', 'research', 'study', 'benchmark', 'doi', 'abstract', 'journal', 'academic'],
    domains: ['arxiv.org', 'semanticscholar.org', 'openreview.net', 'aclanthology.org', 'nature.com', 'ieee.org'],
    urlPathCues: ['/abs/', '/pdf/', '/papers/'],
    subdomains: [],
    priorTypes: ['research'],
  },
  {
    id: 'organizations_companies',
    resource_type: 'organization',
    category: 'Creators & Organizations',
    subcategory: 'Companies, Labs & Vendors',
    description:
      'Technology companies, AI research labs, open-source foundations, sports leagues, clubs, and corporate vendor entities',
    keywords: ['company', 'organization', 'vendor', 'inc', 'labs', 'foundation', 'club', 'league', 'premier league', 'arsenal', 'sunderland', 'meta', 'google', 'microsoft'],
    domains: ['premierleague.com', 'anthropic.com', 'openai.com', 'meta.com', 'google.com', 'github.com'],
    urlPathCues: ['/clubs/', '/about', '/company'],
    subdomains: [],
    priorTypes: ['company'],
  },
  {
    id: 'creators_people',
    resource_type: 'person',
    category: 'Creators & Organizations',
    subcategory: 'Creators, Authors & Maintainers',
    description:
      'Individual software engineers, repository authors, video creators, musicians, researchers, and public social handles',
    keywords: ['author', 'creator', 'maintainer', 'developer', 'artist', 'engineer', '@', 'profile', 'handle', 'discography'],
    domains: ['x.com', 'twitter.com', 'instagram.com', 'musicbrainz.org', 'linkedin.com'],
    urlPathCues: ['/artist/', '/spanthetree', '/reels/', '/u/'],
    subdomains: [],
    priorTypes: ['person'],
  },
  {
    id: 'community_discussions',
    resource_type: 'community',
    category: 'Community & Publishing',
    subcategory: 'Forums, Subreddits & Social Communities',
    description:
      'Developer communities, Reddit subreddits, Stack Overflow, Hacker News, Discord servers, and online discussion forums',
    keywords: ['reddit', 'subreddit', 'community', 'forum', 'discussion', 'hacker news', 'discord', 'r/'],
    domains: ['reddit.com', 'news.ycombinator.com', 'stackoverflow.com', 'discord.com'],
    urlPathCues: ['/r/', '/comments/', '/questions/'],
    subdomains: [],
    priorTypes: ['community'],
  },
  {
    id: 'media_creative_platforms',
    resource_type: 'media_creative',
    category: 'Media & Culture',
    subcategory: 'Video, Music & Entertainment',
    description:
      'Video streaming platforms, YouTube channels, music catalogs, audio tracks, Instagram Reels, sports broadcasts, and creative media',
    keywords: ['youtube', 'video', 'music', 'song', 'track', 'reel', 'instagram', 'spotify', 'podcast', 'match', 'highlights'],
    domains: ['youtube.com', 'youtu.be', 'instagram.com', 'spotify.com', 'vimeo.com', 'musicbrainz.org'],
    urlPathCues: ['/watch', '/reel/', '/artist/'],
    subdomains: [],
    priorTypes: ['media'],
  },
  {
    id: 'articles_and_websites',
    resource_type: 'article_post',
    category: 'Community & Publishing',
    subcategory: 'Articles, Blogs & Web Portals',
    description:
      'Editorial blog posts, news articles, changelogs, landing pages, and general informational websites',
    keywords: ['article', 'blog', 'post', 'news', 'guide', 'essay', 'website', 'portal', 'page'],
    domains: ['medium.com', 'substack.com', 'dev.to', 'wikipedia.org', 'bbc.com'],
    urlPathCues: ['/blog', '/article', '/post', '/news'],
    subdomains: ['blog', 'news'],
    priorTypes: ['article', 'website'],
  },
];

let cachedEmbedder: any = null;
let cachedEmbedStatus: 'unloaded' | 'loaded' | 'unavailable' = 'unloaded';
let cachedPrototypeEmbeddings: Map<string, number[]> | null = null;

function cosineSim(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na <= 0 || nb <= 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function isEmbedModelCachedLocally(): boolean {
  try {
    const modelDir = path.join(HF_CACHE_DIR, ...EMBED_MODEL.split('/'));
    if (!fs.existsSync(modelDir)) return false;
    const onnxDir = path.join(modelDir, 'onnx');
    return fs.existsSync(onnxDir) && fs.readdirSync(onnxDir).some((f) => f.endsWith('.onnx'));
  } catch {
    return false;
  }
}

async function getLocalEmbedder(): Promise<{ embedder: any | null; cachedLocally: boolean; warning: string | null }> {
  const cachedLocally = isEmbedModelCachedLocally();
  if (cachedEmbedder) {
    return { embedder: cachedEmbedder, cachedLocally: true, warning: null };
  }
  if (cachedEmbedStatus === 'unavailable') {
    return { embedder: null, cachedLocally, warning: 'Local BGE embedding model unavailable; using deterministic + tldts + compromise engine.' };
  }
  try {
    hfEnv.cacheDir = HF_CACHE_DIR;
    hfEnv.allowRemoteModels = !cachedLocally;
    const extractor = await pipeline('feature-extraction', EMBED_MODEL, {
      dtype: 'q8',
      local_files_only: cachedLocally,
    });
    cachedEmbedder = extractor;
    cachedEmbedStatus = 'loaded';
    return { embedder: extractor, cachedLocally: true, warning: null };
  } catch (err) {
    cachedEmbedStatus = 'unavailable';
    return {
      embedder: null,
      cachedLocally,
      warning: `Local semantic model (${EMBED_MODEL}) skipped: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function ensurePrototypeEmbeddings(embedder: any): Promise<Map<string, number[]> | null> {
  if (cachedPrototypeEmbeddings) return cachedPrototypeEmbeddings;
  if (!embedder) return null;
  try {
    const texts = TAXONOMY_PROTOTYPES.map(
      (p) => `${p.category} — ${p.subcategory} (${p.resource_type}): ${p.description}`,
    );
    const tensor = await embedder(texts, { pooling: 'mean', normalize: true });
    const dims = tensor.dims as number[];
    const dim = dims[1] || 384;
    const data = tensor.data as Float32Array;
    const map = new Map<string, number[]>();
    for (let i = 0; i < TAXONOMY_PROTOTYPES.length; i++) {
      const slice = Array.from(data.slice(i * dim, (i + 1) * dim));
      map.set(TAXONOMY_PROTOTYPES[i].id, slice);
    }
    cachedPrototypeEmbeddings = map;
    return map;
  } catch {
    return null;
  }
}

function normalizeUrlInfo(rawUrl: string | null, rawDomain: string | null): {
  host: string | null;
  registrableDomain: string | null;
  subdomain: string | null;
  publicSuffix: string | null;
  pathname: string;
} {
  const target = rawUrl || (rawDomain ? `https://${rawDomain}` : '');
  if (!target) {
    return { host: null, registrableDomain: null, subdomain: null, publicSuffix: null, pathname: '' };
  }
  let pathname = '';
  try {
    const u = new URL(target);
    pathname = u.pathname.toLowerCase();
  } catch {
    pathname = '';
  }
  const parsed = parseTld(target);
  return {
    host: parsed.hostname || rawDomain || null,
    registrableDomain: parsed.domain || rawDomain || null,
    subdomain: parsed.subdomain || null,
    publicSuffix: parsed.publicSuffix || null,
    pathname,
  };
}

function extractNlpCues(text: string): {
  nouns: string[];
  verbs: string[];
  orgs: string[];
  people: string[];
  cueLabels: string[];
} {
  if (!text.trim()) {
    return { nouns: [], verbs: [], orgs: [], people: [], cueLabels: [] };
  }
  const doc = nlp(text.slice(0, 800));
  const nouns = (doc.nouns().out('array') as string[]).slice(0, 12).map((s) => s.toLowerCase());
  const verbs = (doc.verbs().out('array') as string[]).slice(0, 8).map((s) => s.toLowerCase());
  const orgs = (doc.organizations().out('array') as string[]).slice(0, 6);
  const people = (doc.people().out('array') as string[]).slice(0, 6);

  const cueLabels: string[] = [];
  if (/\b(docs?|documentation|handbook|manual|reference|guide|tutorial)\b/i.test(text)) cueLabels.push('documentation_cue');
  if (/\b(spec|specification|protocol|rfc|standard|commonmark)\b/i.test(text)) cueLabels.push('specification_cue');
  if (/\b(repo|repository|codebase|open[- ]source|wrapper|cli)\b/i.test(text)) cueLabels.push('repository_cue');
  if (/\b(framework|library|sdk|runtime|engine|extension|package|registry|crate)\b/i.test(text)) cueLabels.push('software_library_cue');
  if (/\b(database|sql|sqlite|postgres|vector|embedding|storage)\b/i.test(text)) cueLabels.push('database_storage_cue');
  if (/\b(model|llm|ai|neural|ocr|inference|cuda|gpu)\b/i.test(text)) cueLabels.push('ai_compute_cue');
  if (/\b(architecture|pattern|principle|local[- ]first|persistent memory)\b/i.test(text)) cueLabels.push('architecture_cue');
  if (/\b(discography|artist|video|music|match|club|league)\b/i.test(text)) cueLabels.push('media_culture_cue');

  return { nouns, verbs, orgs, people, cueLabels };
}

export function computeBundleInputHash(bundle: ClassificationSourceBundle): string {
  const payload = {
    source_id: bundle.source_id,
    cu_category: bundle.cu_category,
    explicit: bundle.explicit_items.map((x) => [x.canonical_key, x.prior_type, x.display_name, x.canonical_url]),
    implicit: bundle.implicit_items.map((x) => [x.canonical_key, x.prior_type, x.display_name, x.canonical_url, x.inference_type]),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
}

export function computeResourceInputHash(item: UnifiedResourceInput): string {
  const payload = {
    origin_kind: item.origin_kind,
    canonical_key: item.canonical_key,
    display_name: item.display_name,
    prior_type: item.prior_type,
    canonical_url: item.canonical_url,
    rationale: item.rationale,
    triggering_entities: item.triggering_entities,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24);
}

export function getClassificationDiagnostics(): ClassificationDiagnostics {
  const pkgPath = path.join(ROOT, 'package.json');
  let tldtsVer = '7.6.10';
  let compromiseVer = '14.22.0';
  let hfVer = '4.3.2';
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    tldtsVer = pkg.dependencies?.tldts || tldtsVer;
    compromiseVer = pkg.dependencies?.compromise || compromiseVer;
    hfVer = pkg.dependencies?.['@huggingface/transformers'] || hfVer;
  } catch {
    // defaults ok
  }
  const embedCached = isEmbedModelCachedLocally();
  const categories = Array.from(new Set(TAXONOMY_PROTOTYPES.map((p) => p.category)));
  const rtypes = Array.from(new Set(TAXONOMY_PROTOTYPES.map((p) => p.resource_type)));
  return {
    engine: 'Stage 2D Hybrid Classifier (Deterministic Rules + tldts PSL + compromise NLP + Local BGE Embeddings)',
    embed_model: EMBED_MODEL,
    embed_cached: embedCached,
    embed_offline_only: embedCached,
    external_apis_used: false,
    taxonomy_categories: categories,
    taxonomy_resource_types: rtypes,
    adopted_dependencies: [
      {
        name: 'tldts',
        version: tldtsVer,
        license: 'MIT',
        repository: 'https://github.com/remusao/tldts',
        offline_capable: true,
        cached_locally: true,
        purpose: 'Offline Mozilla Public Suffix List URL, registrable domain, and subdomain classification',
      },
      {
        name: 'compromise',
        version: compromiseVer,
        license: 'MIT',
        repository: 'https://github.com/spencermountain/compromise',
        offline_capable: true,
        cached_locally: true,
        purpose: 'Offline morphological tokenization, POS tagging, and entity/intent cue extraction',
      },
      {
        name: '@huggingface/transformers',
        version: hfVer,
        license: 'Apache-2.0',
        repository: 'https://github.com/huggingface/transformers.js',
        offline_capable: true,
        cached_locally: true,
        purpose: 'Local ONNX runtime executing cached neural embedding inference cleanly in Node.js',
      },
      {
        name: EMBED_MODEL,
        version: 'q8 ONNX (384-d)',
        license: 'MIT',
        repository: 'https://huggingface.co/Xenova/bge-small-en-v1.5',
        offline_capable: true,
        cached_locally: embedCached,
        purpose: '33M-param offline semantic embedding scorer matching resources against taxonomy prototypes',
      },
    ],
    checked_at: Math.floor(Date.now() / 1000),
  };
}

export async function runResourceClassification(
  bundle: ClassificationSourceBundle,
  options: { previous?: PreviousClassificationRun | null; force?: boolean } = {},
): Promise<{ cached: boolean; payload?: ClassificationRunOutput }> {
  const t0 = Date.now();
  const nowSec = Math.floor(t0 / 1000);
  const inputHash = computeBundleInputHash(bundle);

  if (
    !options.force &&
    options.previous &&
    options.previous.input_hash === inputHash &&
    (options.previous.status === 'completed' || options.previous.status === 'no_resources')
  ) {
    return { cached: true };
  }

  const allInputs: UnifiedResourceInput[] = [
    ...(bundle.explicit_items || []),
    ...(bundle.implicit_items || []),
  ];

  if (allInputs.length === 0) {
    return {
      cached: false,
      payload: {
        status: 'no_resources',
        input_hash: inputHash,
        explicit_count: 0,
        implicit_count: 0,
        total_classified: 0,
        model_used: null,
        type_counts: {},
        category_counts: {},
        warnings: [],
        processing_ms: Date.now() - t0,
        classified_at: nowSec,
        last_checked_at: nowSec,
        last_error: null,
        preserved_previous: false,
        classifications: [],
      },
    };
  }

  const warnings: string[] = [];
  const { embedder, warning: modelWarn } = await getLocalEmbedder();
  if (modelWarn) warnings.push(modelWarn);
  const protoEmbeddings = embedder ? await ensurePrototypeEmbeddings(embedder) : null;

  // Batch embed all resource contexts in one local ONNX pass
  let resourceEmbeddings: number[][] | null = null;
  if (embedder && protoEmbeddings) {
    try {
      const contexts = allInputs.map((item) => {
        const parts = [
          item.display_name,
          item.prior_type ? `type:${item.prior_type}` : '',
          item.domain || '',
          item.rationale || '',
          item.triggering_entities.slice(0, 5).join(', '),
          bundle.cu_topics.slice(0, 4).join(', '),
        ].filter(Boolean);
        return parts.join(' | ');
      });
      const tensor = await embedder(contexts, { pooling: 'mean', normalize: true });
      const dims = tensor.dims as number[];
      const dim = dims[1] || 384;
      const data = tensor.data as Float32Array;
      resourceEmbeddings = [];
      for (let i = 0; i < allInputs.length; i++) {
        resourceEmbeddings.push(Array.from(data.slice(i * dim, (i + 1) * dim)));
      }
    } catch (err) {
      warnings.push(`Local batch embedding failed; deterministic rules applied: ${err instanceof Error ? err.message : String(err)}`);
      resourceEmbeddings = null;
    }
  }

  const classifications: ResourceClassificationDraft[] = [];
  const typeCounts: Record<string, number> = {};
  const categoryCounts: Record<string, number> = {};

  for (let idx = 0; idx < allInputs.length; idx++) {
    const item = allInputs[idx];
    const urlInfo = normalizeUrlInfo(item.canonical_url, item.domain);
    const fullText = [
      item.display_name,
      item.canonical_url || '',
      item.domain || '',
      item.prior_type,
      item.rationale || '',
      item.triggering_entities.join(' '),
      item.context_topics.join(' '),
    ]
      .join(' ')
      .toLowerCase();
    const nlpCues = extractNlpCues(`${item.display_name}. ${item.rationale || ''}`);
    const vec = resourceEmbeddings ? resourceEmbeddings[idx] : null;

    const scoredPrototypes: {
      proto: TaxonomyPrototype;
      detScore: number;
      semScore: number;
      combined: number;
      evidence: ClassificationEvidenceItem[];
    }[] = [];

    for (const proto of TAXONOMY_PROTOTYPES) {
      let detScore = 0;
      const ev: ClassificationEvidenceItem[] = [];

      // 1. Domain & PSL subdomain match via tldts
      const regDom = (urlInfo.registrableDomain || '').toLowerCase();
      const host = (urlInfo.host || '').toLowerCase();
      const sub = (urlInfo.subdomain || '').toLowerCase();
      if (regDom && proto.domains.some((d) => regDom === d || host.startsWith(d) || host.endsWith(`.${d}`))) {
        detScore += 0.42;
        ev.push({
          signal_layer: 'domain_tldts',
          rule_id: `tldts_domain_${proto.id}`,
          feature: host || regDom,
          weight: 0.42,
          explanation: `Registrable domain "${regDom}" via tldts PSL matches ${proto.subcategory}.`,
        });
      } else if (sub && proto.subdomains.some((sd) => sub === sd || sub.startsWith(`${sd}.`))) {
        detScore += 0.24;
        ev.push({
          signal_layer: 'domain_tldts',
          rule_id: `tldts_subdomain_${proto.id}`,
          feature: `${sub}.${regDom}`,
          weight: 0.24,
          explanation: `Subdomain prefix "${sub}" strongly indicates ${proto.resource_type.replace('_', ' ')}.`,
        });
      }

      // 2. URL path signal
      if (urlInfo.pathname) {
        const matchedPath = proto.urlPathCues.find((cue) => urlInfo.pathname.includes(cue));
        if (matchedPath) {
          detScore += 0.22;
          ev.push({
            signal_layer: 'url_path',
            rule_id: `url_path_${proto.id}`,
            feature: matchedPath,
            weight: 0.22,
            explanation: `URL path segment "${matchedPath}" maps to ${proto.subcategory}.`,
          });
        }
      }

      // 3. Prior Stage 2A / 2C resource_type alignment
      const priorNorm = (item.prior_type || '').toLowerCase();
      if (priorNorm && proto.priorTypes.includes(priorNorm)) {
        detScore += 0.2;
        ev.push({
          signal_layer: 'prior_discovery',
          rule_id: `prior_${item.origin_kind}_${proto.id}`,
          feature: `${item.origin_kind}:${priorNorm}`,
          weight: 0.2,
          explanation: `Prior ${item.origin_kind === 'explicit' ? 'Stage 2A' : 'Stage 2C'} type "${priorNorm}" aligns with ${proto.resource_type}.`,
        });
      }

      // 4. Lexical keyword & entity context matches
      const matchedKeywords = proto.keywords.filter((kw) => fullText.includes(kw));
      if (matchedKeywords.length > 0) {
        const kwWeight = Math.min(0.45, 0.14 + matchedKeywords.length * 0.08);
        detScore += kwWeight;
        ev.push({
          signal_layer: 'entity_context',
          rule_id: `kw_match_${proto.id}`,
          feature: matchedKeywords.slice(0, 4).join(', '),
          weight: Number(kwWeight.toFixed(3)),
          explanation: `Matched ${matchedKeywords.length} domain signal(s) (${matchedKeywords.slice(0, 4).join(', ')}) in title, rationale, or entities.`,
        });
      }

      // 5. Offline compromise NLP cue boost
      let nlpHit = '';
      if (proto.id === 'creators_people' && (nlpCues.people.length > 0 || item.display_name.startsWith('@'))) {
        nlpHit = nlpCues.people[0] || item.display_name;
      } else if (proto.id === 'organizations_companies' && nlpCues.orgs.length > 0) {
        nlpHit = nlpCues.orgs[0];
      } else if (proto.id === 'docs_general_reference' && nlpCues.cueLabels.includes('documentation_cue')) {
        nlpHit = 'documentation cue';
      } else if (proto.id === 'doc_specs_architecture' && (nlpCues.cueLabels.includes('specification_cue') || nlpCues.cueLabels.includes('architecture_cue'))) {
        nlpHit = 'specification/architecture cue';
      } else if (proto.id === 'data_sql_engines' && nlpCues.cueLabels.includes('database_storage_cue')) {
        nlpHit = 'database/SQL cue';
      } else if (proto.id === 'ai_llm_platforms' && nlpCues.cueLabels.includes('ai_compute_cue')) {
        nlpHit = 'AI/ML cue';
      }
      if (nlpHit) {
        detScore += 0.12;
        ev.push({
          signal_layer: 'nlp_cues',
          rule_id: `compromise_nlp_${proto.id}`,
          feature: nlpHit,
          weight: 0.12,
          explanation: `Offline compromise NLP analysis detected "${nlpHit}" cue.`,
        });
      }

      const clampedDet = Math.min(0.98, detScore);

      // 6. Local BGE neural cosine similarity
      let semScore = 0;
      if (vec && protoEmbeddings) {
        const pVec = protoEmbeddings.get(proto.id);
        if (pVec) {
          // Rescale typical BGE cosine [0.45..0.85] -> [0..1]
          const rawSim = cosineSim(vec, pVec);
          semScore = Math.max(0, Math.min(0.98, (rawSim - 0.35) / 0.55));
        }
      }

      const combined = vec
        ? Number((clampedDet * 0.72 + semScore * 0.28).toFixed(4))
        : Number(clampedDet.toFixed(4));

      scoredPrototypes.push({
        proto,
        detScore: Number(clampedDet.toFixed(3)),
        semScore: Number(semScore.toFixed(3)),
        combined,
        evidence: ev,
      });
    }

    scoredPrototypes.sort((a, b) => b.combined - a.combined || b.detScore - a.detScore);
    const best = scoredPrototypes[0];
    const alternatives: ClassificationAlternative[] = scoredPrototypes.slice(1, 3).map((alt) => ({
      resource_type: alt.proto.resource_type,
      category: alt.proto.category,
      subcategory: alt.proto.subcategory,
      score: Number(Math.min(0.99, alt.combined).toFixed(3)),
    }));

    const finalEvidence = [...best.evidence];
    if (best.semScore > 0) {
      finalEvidence.push({
        signal_layer: 'semantic_bge',
        rule_id: `bge_embed_${best.proto.id}`,
        feature: `${EMBED_MODEL} (${Math.round(best.semScore * 100)}%)`,
        weight: Number((best.semScore * 0.28).toFixed(3)),
        explanation: `Local ${EMBED_MODEL} neural embedding scored ${Math.round(best.semScore * 100)}% semantic alignment with "${best.proto.category} · ${best.proto.subcategory}".`,
      });
    }

    let method: ClassificationMethod = 'deterministic_plus_tldts';
    if (embedder && best.detScore >= 0.2) method = 'hybrid_rules_plus_bge';
    else if (embedder && best.detScore < 0.2) method = 'semantic_bge_fallback';

    // Calibrated confidence bounded [0.45..0.99]
    const rawConf = Math.max(best.combined, best.detScore * 0.88 + (item.prior_confidence || 0.7) * 0.12);
    const confidence = Number(Math.min(0.99, Math.max(0.45, rawConf + (finalEvidence.length >= 3 ? 0.08 : 0.03))).toFixed(3));

    typeCounts[best.proto.resource_type] = (typeCounts[best.proto.resource_type] || 0) + 1;
    categoryCounts[best.proto.category] = (categoryCounts[best.proto.category] || 0) + 1;

    classifications.push({
      origin_kind: item.origin_kind,
      origin_record_id: item.origin_record_id,
      canonical_key: item.canonical_key,
      display_name: item.display_name,
      canonical_url: item.canonical_url,
      domain: urlInfo.host || item.domain,
      prior_type: item.prior_type,
      resource_type: best.proto.resource_type,
      category: best.proto.category,
      subcategory: best.proto.subcategory,
      confidence,
      classification_method: method,
      deterministic_score: best.detScore,
      semantic_score: best.semScore,
      semantic_model: embedder ? EMBED_MODEL : null,
      evidence: finalEvidence.sort((a, b) => b.weight - a.weight),
      alternatives,
      signals: item.signals,
      triggering_entities: item.triggering_entities,
      rationale: item.rationale,
      input_hash: computeResourceInputHash(item),
    });
  }

  return {
    cached: false,
    payload: {
      status: warnings.length > 0 && !embedder ? 'partial' : 'completed',
      input_hash: inputHash,
      explicit_count: bundle.explicit_items.length,
      implicit_count: bundle.implicit_items.length,
      total_classified: classifications.length,
      model_used: embedder ? EMBED_MODEL : null,
      type_counts: typeCounts,
      category_counts: categoryCounts,
      warnings,
      processing_ms: Date.now() - t0,
      classified_at: nowSec,
      last_checked_at: nowSec,
      last_error: null,
      preserved_previous: false,
      classifications,
    },
  };
}
