import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env as hfEnv, pipeline } from '@huggingface/transformers';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const HF_CACHE_DIR = path.join(MODELS_DIR, 'transformers');
const NER_MODEL = process.env.HIKIDASHI_NODE_NER_MODEL?.trim() || 'Xenova/bert-base-NER';

fs.mkdirSync(HF_CACHE_DIR, { recursive: true });

export type EntityCategory =
  | 'person'
  | 'organization'
  | 'technology'
  | 'product'
  | 'location'
  | 'other';

export type EntityRunStatus = 'completed' | 'partial' | 'no_entities' | 'failed';

export type SignalName =
  | 'capture'
  | 'metadata'
  | 'transcript'
  | 'ocr'
  | 'web_content'
  | 'repository'
  | 'document'
  | 'instagram_item'
  | 'understanding'
  | 'explicit_resource';

export interface EntityEvidenceItem {
  signal: SignalName;
  method: string;
  surface_form: string;
  excerpt: string;
  at_ms: number | null;
  frame_filename: string | null;
}

export interface DedupActionDraft {
  canonical_key: string;
  canonical_name: string;
  merged_surface_form: string;
  reason: 'alias_canonicalization' | 'case_and_punctuation' | 'corporate_suffix_strip' | 'handle_person_link' | 'cross_signal_dedup' | 'local_ner_resolution';
  signal: SignalName;
}

export interface RecognizedEntityDraft {
  canonical_key: string;
  canonical_name: string;
  category: EntityCategory;
  subcategory: string | null;
  normalized_form: string;
  surface_forms: string[];
  signals: SignalName[];
  methods: string[];
  primary_method: string;
  confidence: number;
  mention_count: number;
  canonical_url: string | null;
  domain: string | null;
  verification_status: 'auto_verified' | 'needs_review';
  evidence: EntityEvidenceItem[];
}

export interface EntityRecognitionBundle {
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
  media_segments: [number, number, string][];
  ocr_text: string | null;
  visual_frames: { index: number; frame_filename: string; at_ms: number; ocr_text: string }[];
  web_title: string | null;
  web_author: string | null;
  web_clean_text: string | null;
  web_social_meta: { platform?: string; handle?: string | null; subreddit?: string | null } | null;
  rd_kind: string | null;
  rd_title: string | null;
  rd_description: string | null;
  rd_owner_or_author: string | null;
  rd_clean_text: string | null;
  rd_license: string | null;
  rd_language: string | null;
  rd_topics: string[];
  rd_languages: string[];
  rd_dependencies: string[];
  rd_repo_full_name: string | null;
  ig_author: string | null;
  ig_author_name: string | null;
  ig_caption: string | null;
  ig_transcript: string | null;
  ig_ocr_text: string | null;
  ig_segments: [number, number, string][];
  ig_ocr_observations: { at_ms: number; text?: string; frame_path?: string | null }[];
  cu_entities: {
    people?: string[];
    organizations?: string[];
    locations?: string[];
    misc?: string[];
  };
  explicit_resources: {
    canonical_key: string;
    resource_type: string;
    display_name: string;
    canonical_url: string | null;
    domain: string | null;
    identifier: string | null;
    confidence: number;
  }[];
}

export interface PreviousEntityRun {
  status: EntityRunStatus;
  input_hash: string | null;
  entity_count: number;
  recognized_at: number | null;
}

export interface EntityRecognitionDiagnostics {
  engine: string;
  ner_model: string;
  ner_cached: boolean;
  ner_offline_only: boolean;
  transformers_available: boolean;
  supported_categories: EntityCategory[];
  dedup_strategies: string[];
  external_apis_used: boolean;
  checked_at: number;
}

export interface EntityRecognitionOutput {
  status: EntityRunStatus;
  input_hash: string;
  ner_used: boolean;
  ner_model: string | null;
  entity_count: number;
  raw_mentions_count: number;
  dedup_collapsed_count: number;
  category_counts: Record<string, number>;
  signal_counts: Record<string, number>;
  warnings: string[];
  processing_ms: number;
  recognized_at: number;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  entities: RecognizedEntityDraft[];
  dedup_actions: DedupActionDraft[];
}

let cachedNer: any = null;
let nerLoadError: string | null = null;

interface GazetteerEntry {
  canonical: string;
  category: EntityCategory;
  subcategory: string;
  aliases?: string[];
  url?: string;
  domain?: string;
  caseSensitive?: boolean;
}

const GAZETTEER: GazetteerEntry[] = [
  // People (well-known public tech/research figures often cited; metadata/BERT covers all arbitrary people)
  { canonical: 'Andrej Karpathy', category: 'person', subcategory: 'researcher', aliases: ['Karpathy'] },
  { canonical: 'Linus Torvalds', category: 'person', subcategory: 'engineer' },
  { canonical: 'Simon Willison', category: 'person', subcategory: 'engineer' },

  // Organizations (Companies, Labs, Foundations)
  { canonical: 'OpenAI', category: 'organization', subcategory: 'ai_lab', aliases: ['OpenAI Inc'], url: 'https://openai.com', domain: 'openai.com' },
  { canonical: 'Anthropic', category: 'organization', subcategory: 'ai_lab', aliases: ['Anthropic PBC'], url: 'https://anthropic.com', domain: 'anthropic.com' },
  { canonical: 'Google', category: 'organization', subcategory: 'company', aliases: ['Google LLC', 'Google DeepMind', 'DeepMind'], url: 'https://google.com', domain: 'google.com' },
  { canonical: 'Microsoft', category: 'organization', subcategory: 'company', aliases: ['Microsoft Corp', 'Microsoft Corporation'], url: 'https://microsoft.com', domain: 'microsoft.com' },
  { canonical: 'Meta', category: 'organization', subcategory: 'company', aliases: ['Meta Platforms', 'Meta AI'], url: 'https://meta.com', domain: 'meta.com' },
  { canonical: 'Apple', category: 'organization', subcategory: 'company', aliases: ['Apple Inc'], url: 'https://apple.com', domain: 'apple.com' },
  { canonical: 'NVIDIA', category: 'organization', subcategory: 'company', aliases: ['Nvidia Corp'], url: 'https://nvidia.com', domain: 'nvidia.com' },
  { canonical: 'Amazon', category: 'organization', subcategory: 'company', aliases: ['AWS', 'Amazon Web Services'], url: 'https://aws.amazon.com', domain: 'amazon.com' },
  { canonical: 'Hugging Face', category: 'organization', subcategory: 'ai_platform', aliases: ['HuggingFace', 'HF'], url: 'https://huggingface.co', domain: 'huggingface.co' },
  { canonical: 'Mistral AI', category: 'organization', subcategory: 'ai_lab', aliases: ['Mistral'] },
  { canonical: 'DeepSeek', category: 'organization', subcategory: 'ai_lab' },
  { canonical: 'Mozilla', category: 'organization', subcategory: 'foundation', url: 'https://mozilla.org', domain: 'mozilla.org' },
  { canonical: 'Vercel', category: 'organization', subcategory: 'company', url: 'https://vercel.com', domain: 'vercel.com' },
  { canonical: 'Cloudflare', category: 'organization', subcategory: 'company', url: 'https://cloudflare.com', domain: 'cloudflare.com' },
  { canonical: 'Supabase', category: 'organization', subcategory: 'company', url: 'https://supabase.com', domain: 'supabase.com' },
  { canonical: 'Stripe', category: 'organization', subcategory: 'company', url: 'https://stripe.com', domain: 'stripe.com' },
  { canonical: 'SYSTRAN', category: 'organization', subcategory: 'company', url: 'https://github.com/SYSTRAN', domain: 'github.com' },
  { canonical: 'GitHub', category: 'organization', subcategory: 'platform', url: 'https://github.com', domain: 'github.com' },
  { canonical: 'GitLab', category: 'organization', subcategory: 'platform', url: 'https://gitlab.com', domain: 'gitlab.com' },
  { canonical: 'Reddit', category: 'organization', subcategory: 'platform', url: 'https://reddit.com', domain: 'reddit.com' },
  { canonical: 'YouTube', category: 'organization', subcategory: 'platform', url: 'https://youtube.com', domain: 'youtube.com' },
  { canonical: 'Instagram', category: 'organization', subcategory: 'platform', url: 'https://instagram.com', domain: 'instagram.com' },
  { canonical: 'Spotify', category: 'organization', subcategory: 'platform', url: 'https://spotify.com', domain: 'spotify.com' },
  { canonical: 'TikTok', category: 'organization', subcategory: 'platform', url: 'https://tiktok.com', domain: 'tiktok.com' },

  // Products & AI Tools / Software Applications
  { canonical: 'Hikidashi', category: 'product', subcategory: 'local_app', url: 'https://github.com/spanthetree/hikidashi', domain: 'github.com' },
  { canonical: 'HiveDock', category: 'product', subcategory: 'ai_app', aliases: ['HiVDoc', 'hivedock'], url: 'https://github.com/Zafer-Liu/hivedock', domain: 'github.com' },
  { canonical: 'Visual Studio Code', category: 'product', subcategory: 'editor', aliases: ['VS Code', 'vscode', 'VSCode'], url: 'https://code.visualstudio.com', domain: 'code.visualstudio.com' },
  { canonical: 'Claude Code', category: 'product', subcategory: 'ai_tool', url: 'https://anthropic.com', domain: 'anthropic.com' },
  { canonical: 'OpenAI Codex', category: 'product', subcategory: 'ai_tool', aliases: ['Codex'], url: 'https://openai.com', domain: 'openai.com' },
  { canonical: 'GitHub Copilot', category: 'product', subcategory: 'ai_tool', aliases: ['Copilot'], url: 'https://github.com', domain: 'github.com' },
  { canonical: 'ChatGPT', category: 'product', subcategory: 'ai_tool', aliases: ['GPT-4', 'GPT-4o', 'GPT-5'], url: 'https://chatgpt.com', domain: 'chatgpt.com' },
  { canonical: 'Claude', category: 'product', subcategory: 'ai_tool', aliases: ['Claude Sonnet', 'Claude Opus', 'Claude Haiku'], url: 'https://claude.ai', domain: 'claude.ai' },
  { canonical: 'Gemini', category: 'product', subcategory: 'ai_tool', url: 'https://gemini.google.com', domain: 'gemini.google.com' },
  { canonical: 'Cursor', category: 'product', subcategory: 'ai_editor', url: 'https://cursor.com', domain: 'cursor.com' },
  { canonical: 'Windsurf', category: 'product', subcategory: 'ai_editor' },
  { canonical: 'Perplexity', category: 'product', subcategory: 'ai_search', url: 'https://perplexity.ai', domain: 'perplexity.ai' },
  { canonical: 'Midjourney', category: 'product', subcategory: 'ai_image', url: 'https://midjourney.com', domain: 'midjourney.com' },
  { canonical: 'Ollama', category: 'product', subcategory: 'local_ai_runner', url: 'https://ollama.com', domain: 'ollama.com' },
  { canonical: 'LM Studio', category: 'product', subcategory: 'local_ai_runner', url: 'https://lmstudio.ai', domain: 'lmstudio.ai' },
  { canonical: 'Open WebUI', category: 'product', subcategory: 'local_ai_ui' },
  { canonical: 'ComfyUI', category: 'product', subcategory: 'ai_workflow' },
  { canonical: 'Stable Diffusion', category: 'product', subcategory: 'ai_model' },
  { canonical: 'Whisper', category: 'product', subcategory: 'asr_model', aliases: ['whisper-tiny', 'whisper-base', 'whisper-small', 'whisper-medium', 'whisper-large'], url: 'https://openai.com', domain: 'openai.com' },
  { canonical: 'faster-whisper', category: 'product', subcategory: 'asr_engine', url: 'https://github.com/SYSTRAN/faster-whisper', domain: 'github.com' },
  { canonical: 'DistilBART', category: 'product', subcategory: 'nlp_model', aliases: ['distilbart-cnn-6-6'], url: 'https://huggingface.co', domain: 'huggingface.co' },
  { canonical: 'BERT NER', category: 'product', subcategory: 'nlp_model', aliases: ['bert-base-NER'], url: 'https://huggingface.co', domain: 'huggingface.co' },
  { canonical: 'Obsidian', category: 'product', subcategory: 'notes_app', url: 'https://obsidian.md', domain: 'obsidian.md' },
  { canonical: 'Notion', category: 'product', subcategory: 'workspace_app', url: 'https://notion.so', domain: 'notion.so' },
  { canonical: 'Figma', category: 'product', subcategory: 'design_app', url: 'https://figma.com', domain: 'figma.com' },
  { canonical: 'Linear', category: 'product', subcategory: 'project_app', url: 'https://linear.app', domain: 'linear.app' },
  { canonical: 'Blender', category: 'product', subcategory: '3d_app', url: 'https://blender.org', domain: 'blender.org' },
  { canonical: 'Raycast', category: 'product', subcategory: 'productivity_app', url: 'https://raycast.com', domain: 'raycast.com' },
  { canonical: 'Excalidraw', category: 'product', subcategory: 'diagram_app', url: 'https://excalidraw.com', domain: 'excalidraw.com' },
  { canonical: 'Mealie', category: 'product', subcategory: 'self_hosted_app', url: 'https://mealie.io', domain: 'mealie.io' },
  { canonical: 'Tandoor', category: 'product', subcategory: 'self_hosted_app' },
  { canonical: 'Home Assistant', category: 'product', subcategory: 'self_hosted_app', url: 'https://home-assistant.io', domain: 'home-assistant.io' },
  { canonical: 'Zotero', category: 'product', subcategory: 'reference_app', url: 'https://zotero.org', domain: 'zotero.org' },
  { canonical: 'Anki', category: 'product', subcategory: 'study_app' },
  { canonical: 'Raindrop.io', category: 'product', subcategory: 'bookmark_app', aliases: ['Raindrop'], url: 'https://raindrop.io', domain: 'raindrop.io' },
  { canonical: 'Discord', category: 'product', subcategory: 'chat_app', url: 'https://discord.com', domain: 'discord.com' },
  { canonical: 'Slack', category: 'product', subcategory: 'chat_app', url: 'https://slack.com', domain: 'slack.com' },
  { canonical: 'n8n', category: 'product', subcategory: 'automation_app', url: 'https://n8n.io', domain: 'n8n.io' },
  { canonical: 'Docker', category: 'product', subcategory: 'container_platform', url: 'https://docker.com', domain: 'docker.com' },
  { canonical: 'MacBook Pro', category: 'product', subcategory: 'hardware' },
  { canonical: 'iPhone', category: 'product', subcategory: 'hardware' },
  { canonical: 'Raspberry Pi', category: 'product', subcategory: 'hardware' },

  // Technologies (Languages, Frameworks, Engines, Databases, Protocols, Formats)
  { canonical: 'TypeScript', category: 'technology', subcategory: 'language', aliases: ['TS'], url: 'https://typescriptlang.org', domain: 'typescriptlang.org' },
  { canonical: 'JavaScript', category: 'technology', subcategory: 'language', aliases: ['JS'] },
  { canonical: 'Python', category: 'technology', subcategory: 'language', url: 'https://python.org', domain: 'python.org' },
  { canonical: 'Rust', category: 'technology', subcategory: 'language', url: 'https://rust-lang.org', domain: 'rust-lang.org' },
  { canonical: 'SQLite', category: 'technology', subcategory: 'database', url: 'https://sqlite.org', domain: 'sqlite.org' },
  { canonical: 'PostgreSQL', category: 'technology', subcategory: 'database', aliases: ['Postgres'], url: 'https://postgresql.org', domain: 'postgresql.org' },
  { canonical: 'Redis', category: 'technology', subcategory: 'database', url: 'https://redis.io', domain: 'redis.io' },
  { canonical: 'React', category: 'technology', subcategory: 'framework', aliases: ['React.js'], url: 'https://react.dev', domain: 'react.dev' },
  { canonical: 'React Native', category: 'technology', subcategory: 'framework', url: 'https://reactnative.dev', domain: 'reactnative.dev' },
  { canonical: 'Next.js', category: 'technology', subcategory: 'framework', aliases: ['NextJS'], url: 'https://nextjs.org', domain: 'nextjs.org' },
  { canonical: 'SvelteKit', category: 'technology', subcategory: 'framework', url: 'https://svelte.dev', domain: 'svelte.dev' },
  { canonical: 'Svelte', category: 'technology', subcategory: 'framework', url: 'https://svelte.dev', domain: 'svelte.dev' },
  { canonical: 'Vue.js', category: 'technology', subcategory: 'framework', aliases: ['Vue'], url: 'https://vuejs.org', domain: 'vuejs.org' },
  { canonical: 'Angular', category: 'technology', subcategory: 'framework', url: 'https://angular.dev', domain: 'angular.dev' },
  { canonical: 'Node.js', category: 'technology', subcategory: 'runtime', aliases: ['NodeJS'], url: 'https://nodejs.org', domain: 'nodejs.org' },
  { canonical: 'Express.js', category: 'technology', subcategory: 'framework', aliases: ['Express'], url: 'https://expressjs.com', domain: 'expressjs.com' },
  { canonical: 'FastAPI', category: 'technology', subcategory: 'framework', url: 'https://fastapi.tiangolo.com', domain: 'fastapi.tiangolo.com' },
  { canonical: 'Django', category: 'technology', subcategory: 'framework' },
  { canonical: 'Flask', category: 'technology', subcategory: 'framework' },
  { canonical: 'Vite', category: 'technology', subcategory: 'build_tool', url: 'https://vite.dev', domain: 'vite.dev' },
  { canonical: 'Tailwind CSS', category: 'technology', subcategory: 'styling', aliases: ['Tailwind'], url: 'https://tailwindcss.com', domain: 'tailwindcss.com' },
  { canonical: 'Tauri', category: 'technology', subcategory: 'desktop_framework', url: 'https://tauri.app', domain: 'tauri.app' },
  { canonical: 'Electron', category: 'technology', subcategory: 'desktop_framework' },
  { canonical: 'Flutter', category: 'technology', subcategory: 'mobile_framework' },
  { canonical: 'PyTorch', category: 'technology', subcategory: 'ml_framework', url: 'https://pytorch.org', domain: 'pytorch.org' },
  { canonical: 'TensorFlow', category: 'technology', subcategory: 'ml_framework', url: 'https://tensorflow.org', domain: 'tensorflow.org' },
  { canonical: 'ONNX Runtime', category: 'technology', subcategory: 'ml_runtime', aliases: ['ONNX'], url: 'https://onnxruntime.ai', domain: 'onnxruntime.ai' },
  { canonical: 'Transformers.js', category: 'technology', subcategory: 'ml_library', aliases: ['@huggingface/transformers'], url: 'https://huggingface.co', domain: 'huggingface.co' },
  { canonical: 'LangChain', category: 'technology', subcategory: 'ai_framework' },
  { canonical: 'LlamaIndex', category: 'technology', subcategory: 'ai_framework' },
  { canonical: 'Playwright', category: 'technology', subcategory: 'automation', url: 'https://playwright.dev', domain: 'playwright.dev' },
  { canonical: 'Three.js', category: 'technology', subcategory: 'graphics', aliases: ['ThreeJS'], url: 'https://threejs.org', domain: 'threejs.org' },
  { canonical: 'FFmpeg', category: 'technology', subcategory: 'media_cli', url: 'https://ffmpeg.org', domain: 'ffmpeg.org' },
  { canonical: 'FFprobe', category: 'technology', subcategory: 'media_cli', url: 'https://ffmpeg.org', domain: 'ffmpeg.org' },
  { canonical: 'Tesseract OCR', category: 'technology', subcategory: 'ocr_engine', aliases: ['Tesseract', 'tesseract.js'] },
  { canonical: 'yt-dlp', category: 'technology', subcategory: 'media_cli' },
  { canonical: 'Model Context Protocol', category: 'technology', subcategory: 'protocol', aliases: ['MCP'] },
  { canonical: 'WebAssembly', category: 'technology', subcategory: 'runtime', aliases: ['WASM'] },
  { canonical: 'WebGPU', category: 'technology', subcategory: 'api' },
  { canonical: 'WebGL', category: 'technology', subcategory: 'api' },
  { canonical: 'WebSocket', category: 'technology', subcategory: 'protocol', aliases: ['WebSockets'] },
  { canonical: 'REST API', category: 'technology', subcategory: 'protocol', aliases: ['RESTful API'] },
  { canonical: 'GraphQL', category: 'technology', subcategory: 'api' },
  { canonical: 'OAuth 2.0', category: 'technology', subcategory: 'protocol', aliases: ['OAuth'] },
  { canonical: 'OpenAPI', category: 'technology', subcategory: 'spec' },
  { canonical: 'gRPC', category: 'technology', subcategory: 'protocol' },
  { canonical: 'HTTP', category: 'technology', subcategory: 'protocol', aliases: ['HTTPS'], caseSensitive: true },
  { canonical: 'JSON', category: 'technology', subcategory: 'format', caseSensitive: true },
  { canonical: 'Markdown', category: 'technology', subcategory: 'format' },
  { canonical: 'HTML', category: 'technology', subcategory: 'format', caseSensitive: true },
  { canonical: 'CSS', category: 'technology', subcategory: 'format', caseSensitive: true },
  { canonical: 'CSV', category: 'technology', subcategory: 'format', caseSensitive: true },
  { canonical: 'NLP', category: 'technology', subcategory: 'field', caseSensitive: true },
  { canonical: 'NER', category: 'technology', subcategory: 'field', caseSensitive: true },
  { canonical: 'OCR', category: 'technology', subcategory: 'field', caseSensitive: true },
  { canonical: 'ASR', category: 'technology', subcategory: 'field', caseSensitive: true },

  // Locations (Cities, Regions, Countries commonly referenced — BERT LOC covers arbitrary places too)
  { canonical: 'San Francisco', category: 'location', subcategory: 'city', aliases: ['San Francisco, CA', 'SF'] },
  { canonical: 'New York', category: 'location', subcategory: 'city', aliases: ['New York City', 'NYC'] },
  { canonical: 'London', category: 'location', subcategory: 'city' },
  { canonical: 'Tokyo', category: 'location', subcategory: 'city' },
  { canonical: 'Seattle', category: 'location', subcategory: 'city' },
  { canonical: 'Berlin', category: 'location', subcategory: 'city' },
  { canonical: 'Paris', category: 'location', subcategory: 'city' },
  { canonical: 'Singapore', category: 'location', subcategory: 'city' },
  { canonical: 'California', category: 'location', subcategory: 'region' },
  { canonical: 'United States', category: 'location', subcategory: 'country', aliases: ['USA'] },
  { canonical: 'United Kingdom', category: 'location', subcategory: 'country' },
  { canonical: 'Japan', category: 'location', subcategory: 'country' },

  // Other (Licenses, Specs, Notable Classifications)
  { canonical: 'PolyForm Noncommercial', category: 'other', subcategory: 'license', aliases: ['PolyForm Noncommercial 1.0.0'] },
  { canonical: 'MIT License', category: 'other', subcategory: 'license' },
  { canonical: 'Apache License 2.0', category: 'other', subcategory: 'license', aliases: ['Apache 2.0', 'Apache-2.0'] },
  { canonical: 'GPL-3.0', category: 'other', subcategory: 'license' },
];

const OVERLAP_GUARDS: Record<string, RegExp> = {
  Claude: /claude\s+code/i,
  Svelte: /sveltekit/i,
  React: /react\s+native/i,
  Whisper: /faster-whisper/i,
  FFmpeg: /ffprobe/i,
  HTML: /html\d/i,
  HTTP: /https?:\/\//i,
};

// Reverse alias lookup built once for O(1) canonicalization of BERT/metadata/explicit-resource labels
interface CanonicalLookupTarget {
  canonical: string;
  category: EntityCategory;
  subcategory: string;
  url: string | null;
  domain: string | null;
  isExactAlias: boolean;
}

const ALIAS_LOOKUP = new Map<string, CanonicalLookupTarget>();

function stripCorpSuffixes(s: string): string {
  return s
    .replace(/[’']s\b/gi, '')
    .replace(/,?\s+\b(?:Inc\.?|Incorporated|Corp\.?|Corporation|LLC|Ltd\.?|Limited|Co\.?|GmbH|PBC|Labs)\b\.?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLookupKey(raw: string): string {
  return stripCorpSuffixes(raw)
    .toLowerCase()
    .replace(/[^a-z0-9+.#-]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-');
}

for (const g of GAZETTEER) {
  const target: CanonicalLookupTarget = {
    canonical: g.canonical,
    category: g.category,
    subcategory: g.subcategory,
    url: g.url || null,
    domain: g.domain || null,
    isExactAlias: true,
  };
  ALIAS_LOOKUP.set(normalizeLookupKey(g.canonical), target);
  ALIAS_LOOKUP.set(g.canonical.toLowerCase().replace(/[^a-z0-9]+/g, ''), target);
  for (const a of g.aliases || []) {
    ALIAS_LOOKUP.set(normalizeLookupKey(a), target);
    ALIAS_LOOKUP.set(a.toLowerCase().replace(/[^a-z0-9]+/g, ''), target);
  }
}

const NER_NOISE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'here', 'there', 'http', 'https',
  'www', 'com', 'org', 'net', 'io', 'readme', 'license', 'changelog', 'contributing',
  'security', 'status', 'code', 'data', 'web', 'app', 'tool', 'file', 'page', 'line',
  'test', 'tests', 'release', 'releases', 'documentation', 'docs', 'faq', 'getting',
  'started', 'english', 'copyright', 'example', 'fixture', 'link', 'links', 'memory',
  'catch', 'install', 'system', 'usage', 'analytics', 'music', 'video', 'audio', 'reel',
  'reels', 'post', 'posts', 'user', 'users', 'admin', 'server', 'client', 'local',
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&nbsp;/gi, ' ');
}

function snippetAround(text: string, index: number, length: number, radius = 85): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  let out = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) out = `…${out}`;
  if (end < text.length) out = `${out}…`;
  return out.slice(0, 260);
}

function cleanOcrTextForNer(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (t.length < 4) continue;
    const words = t.match(/[A-Za-z0-9]{2,}/g) || [];
    const alphaChars = (t.match(/[A-Za-z0-9]/g) || []).length;
    if (words.length < 2 || alphaChars / Math.max(1, t.length) < 0.45) continue;
    kept.push(t);
  }
  return kept.join('\n').trim();
}

function isReadableName(raw: string): boolean {
  const s = raw.trim();
  if (s.length < 2 || s.length > 90) return false;
  if (/^[\d\W_]+$/.test(s)) return false;
  // Must contain at least two letters (Latin or Unicode letters)
  const letters = s.match(/\p{L}/gu) || [];
  if (letters.length < 2) return false;
  const low = s.toLowerCase();
  if (NER_NOISE_STOPWORDS.has(low)) return false;
  if (/^(?:https?:\/\/|www\.)/i.test(s)) return false;
  return true;
}

function canonicalKeyFor(category: EntityCategory, normalizedSlug: string): string {
  const prefix: Record<EntityCategory, string> = {
    person: 'person',
    organization: 'org',
    technology: 'tech',
    product: 'prod',
    location: 'loc',
    other: 'other',
  };
  return `${prefix[category]}:${normalizedSlug.slice(0, 120)}`;
}

export function normalizeEntityCandidate(
  rawSurface: string,
  suggestedCategory: EntityCategory,
  suggestedSubcategory: string | null = null,
  suggestedUrl: string | null = null,
  suggestedDomain: string | null = null
): {
  canonical_key: string;
  canonical_name: string;
  category: EntityCategory;
  subcategory: string | null;
  normalized_form: string;
  canonical_url: string | null;
  domain: string | null;
  dedup_reason: DedupActionDraft['reason'] | null;
} {
  const cleanedSurface = decodeHtml(rawSurface)
    .replace(/\s+/g, ' ')
    .replace(/^[.,;:!?"'([{]+|[.,;:!?"')\]}]+$/g, '')
    .trim();

  // Check handle formatting (@pathfinderSport -> handle vs display)
  const strippedCorp = stripCorpSuffixes(cleanedSurface);
  const corpWasStripped = strippedCorp !== cleanedSurface && strippedCorp.length >= 2;
  const lookup1 = normalizeLookupKey(cleanedSurface);
  const lookup2 = cleanedSurface.toLowerCase().replace(/[^a-z0-9]+/g, '');

  const gazMatch = ALIAS_LOOKUP.get(lookup1) || ALIAS_LOOKUP.get(lookup2);
  if (gazMatch) {
    const slug = normalizeLookupKey(gazMatch.canonical);
    const dedupReason: DedupActionDraft['reason'] | null =
      cleanedSurface === gazMatch.canonical
        ? null
        : corpWasStripped
          ? 'corporate_suffix_strip'
          : cleanedSurface.toLowerCase() === gazMatch.canonical.toLowerCase()
            ? 'case_and_punctuation'
            : 'alias_canonicalization';
    return {
      canonical_key: canonicalKeyFor(gazMatch.category, slug),
      canonical_name: gazMatch.canonical,
      category: gazMatch.category,
      subcategory: gazMatch.subcategory,
      normalized_form: slug,
      canonical_url: suggestedUrl || gazMatch.url,
      domain: suggestedDomain || gazMatch.domain,
      dedup_reason: dedupReason,
    };
  }

  // Handle "Display Name (@handle)" composite strings cleanly
  const compositeMatch = cleanedSurface.match(/^(.+?)\s*\(@([A-Za-z0-9_.]{2,30})\)$/);
  if (compositeMatch) {
    const display = compositeMatch[1].trim();
    const slug = normalizeLookupKey(display) || `@${compositeMatch[2].toLowerCase()}`;
    return {
      canonical_key: canonicalKeyFor('person', slug),
      canonical_name: display,
      category: 'person',
      subcategory: suggestedSubcategory || 'creator',
      normalized_form: slug,
      canonical_url: suggestedUrl,
      domain: suggestedDomain,
      dedup_reason: 'handle_person_link',
    };
  }

  // General normalized fallback (handles Unicode names like Αρσεναλ or 日本語 cleanly too)
  let baseName = strippedCorp || cleanedSurface;
  let slug = normalizeLookupKey(baseName);
  if (!slug) {
    // Non-ASCII fallback (Greek, Japanese, etc.) -> deterministic short hex slug + lowercase name
    slug = `u-${crypto.createHash('sha1').update(baseName.toLowerCase()).digest('hex').slice(0, 10)}`;
  }

  let reason: DedupActionDraft['reason'] | null = null;
  if (corpWasStripped) reason = 'corporate_suffix_strip';
  else if (cleanedSurface !== baseName) reason = 'case_and_punctuation';

  return {
    canonical_key: canonicalKeyFor(suggestedCategory, slug),
    canonical_name: baseName.slice(0, 120),
    category: suggestedCategory,
    subcategory: suggestedSubcategory,
    normalized_form: slug,
    canonical_url: suggestedUrl,
    domain: suggestedDomain,
    dedup_reason: reason,
  };
}

function findSegmentTime(segments: [number, number, string][] | undefined, needle: string): number | null {
  if (!segments || !segments.length || !needle) return null;
  const low = needle.toLowerCase();
  for (const [startMs, , txt] of segments) {
    if (txt.toLowerCase().includes(low)) return startMs;
  }
  return null;
}

export function getEntityRecognitionDiagnostics(): EntityRecognitionDiagnostics {
  const transformersAvailable = fs.existsSync(path.join(ROOT, 'node_modules', '@huggingface', 'transformers'));
  const nerCached = fs.existsSync(path.join(HF_CACHE_DIR, ...NER_MODEL.split('/')));
  return {
    engine: 'local-bert-ner + gazetteer-normalizer-v1',
    ner_model: NER_MODEL,
    ner_cached: nerCached,
    ner_offline_only: true,
    transformers_available: transformersAvailable,
    supported_categories: ['person', 'organization', 'technology', 'product', 'location', 'other'],
    dedup_strategies: [
      'alias_canonicalization',
      'case_and_punctuation_folding',
      'corporate_suffix_stripping',
      'handle_to_person_resolution',
      'cross_signal_merging',
      'global_canonical_registry',
    ],
    external_apis_used: false,
    checked_at: Math.floor(Date.now() / 1000),
  };
}

async function getOfflineNerPipeline(): Promise<any | null> {
  if (cachedNer) return cachedNer;
  if (nerLoadError) return null;
  const nerCached = fs.existsSync(path.join(HF_CACHE_DIR, ...NER_MODEL.split('/')));
  if (!nerCached) return null;
  try {
    hfEnv.cacheDir = HF_CACHE_DIR;
    hfEnv.allowRemoteModels = false;
    cachedNer = await pipeline('token-classification', NER_MODEL, { dtype: 'q8', local_files_only: true });
    return cachedNer;
  } catch (err) {
    nerLoadError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

export function computeEntityRecognitionHash(bundle: EntityRecognitionBundle): string {
  const canonical = JSON.stringify({
    v: 1,
    source_id: bundle.source_id,
    capture_title: bundle.capture_title || '',
    capture_notes: bundle.capture_notes || '',
    meta_title: bundle.meta_title || '',
    meta_description: bundle.meta_description || '',
    meta_author: bundle.meta_author || '',
    meta_site_name: bundle.meta_site_name || '',
    transcript: bundle.transcript || '',
    ocr_text: bundle.ocr_text || '',
    web_title: bundle.web_title || '',
    web_author: bundle.web_author || '',
    web_clean_text: (bundle.web_clean_text || '').slice(0, 25000),
    web_social_meta: bundle.web_social_meta || null,
    rd_title: bundle.rd_title || '',
    rd_description: bundle.rd_description || '',
    rd_owner_or_author: bundle.rd_owner_or_author || '',
    rd_clean_text: (bundle.rd_clean_text || '').slice(0, 25000),
    rd_dependencies: bundle.rd_dependencies || [],
    ig_author: bundle.ig_author || '',
    ig_author_name: bundle.ig_author_name || '',
    ig_caption: bundle.ig_caption || '',
    ig_transcript: bundle.ig_transcript || '',
    ig_ocr_text: bundle.ig_ocr_text || '',
    cu_entities: bundle.cu_entities || {},
    explicit_keys: (bundle.explicit_resources || []).map((e) => e.canonical_key),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

interface SignalTextUnit {
  signal: SignalName;
  text: string;
  at_ms?: number | null;
  frame_filename?: string | null;
  segments?: [number, number, string][];
}

function buildSignalUnits(bundle: EntityRecognitionBundle): SignalTextUnit[] {
  const units: SignalTextUnit[] = [];
  if (bundle.capture_title?.trim()) units.push({ signal: 'capture', text: decodeHtml(bundle.capture_title.trim()) });
  if (bundle.capture_notes?.trim()) units.push({ signal: 'capture', text: decodeHtml(bundle.capture_notes.trim()) });
  if (bundle.meta_title?.trim()) units.push({ signal: 'metadata', text: decodeHtml(bundle.meta_title.trim()) });
  if (bundle.meta_description?.trim()) units.push({ signal: 'metadata', text: decodeHtml(bundle.meta_description.trim()) });
  if (bundle.transcript?.trim()) {
    units.push({ signal: 'transcript', text: decodeHtml(bundle.transcript.trim()), segments: bundle.media_segments });
  }
  if (bundle.visual_frames && bundle.visual_frames.length > 0) {
    for (const f of bundle.visual_frames) {
      const cleaned = cleanOcrTextForNer(f.ocr_text || '');
      if (cleaned) {
        units.push({ signal: 'ocr', text: cleaned, at_ms: f.at_ms, frame_filename: f.frame_filename });
      }
    }
  } else if (bundle.ocr_text?.trim()) {
    const cleaned = cleanOcrTextForNer(bundle.ocr_text);
    if (cleaned) units.push({ signal: 'ocr', text: cleaned });
  }
  if (bundle.web_title?.trim()) units.push({ signal: 'web_content', text: decodeHtml(bundle.web_title.trim()) });
  if (bundle.web_clean_text?.trim()) {
    units.push({ signal: 'web_content', text: decodeHtml(bundle.web_clean_text.trim().slice(0, 35000)) });
  }
  const rdSig: SignalName = bundle.rd_kind === 'repository' ? 'repository' : 'document';
  if (bundle.rd_title?.trim()) units.push({ signal: rdSig, text: decodeHtml(bundle.rd_title.trim()) });
  if (bundle.rd_description?.trim()) units.push({ signal: rdSig, text: decodeHtml(bundle.rd_description.trim()) });
  if (bundle.rd_clean_text?.trim()) {
    units.push({ signal: rdSig, text: decodeHtml(bundle.rd_clean_text.trim().slice(0, 35000)) });
  }
  if (bundle.ig_caption?.trim()) units.push({ signal: 'instagram_item', text: decodeHtml(bundle.ig_caption.trim()) });
  if (bundle.ig_transcript?.trim()) {
    units.push({ signal: 'instagram_item', text: decodeHtml(bundle.ig_transcript.trim()), segments: bundle.ig_segments });
  }
  if (bundle.ig_ocr_observations && bundle.ig_ocr_observations.length > 0) {
    for (const obs of bundle.ig_ocr_observations) {
      const cleaned = cleanOcrTextForNer(obs.text || '');
      if (cleaned) {
        units.push({
          signal: 'instagram_item',
          text: cleaned,
          at_ms: obs.at_ms,
          frame_filename: obs.frame_path ? path.basename(obs.frame_path) : null,
        });
      }
    }
  } else if (bundle.ig_ocr_text?.trim()) {
    const cleaned = cleanOcrTextForNer(bundle.ig_ocr_text);
    if (cleaned) units.push({ signal: 'instagram_item', text: cleaned });
  }
  return units;
}

const METHOD_PRIORITY: Record<string, number> = {
  metadata_author: 100,
  repo_owner_meta: 98,
  web_author_meta: 96,
  gazetteer_exact: 94,
  explicit_resource_link: 92,
  handle_person_resolution: 88,
  repo_dependency: 86,
  local_bert_ner: 80,
  understanding_carryover: 72,
};

function chunkTextForNer(text: string, maxChars = 1150, overlap = 120): string[] {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean.length >= 16 ? [clean] : [];
  const chunks: string[] = [];
  let pos = 0;
  while (pos < clean.length && chunks.length < 8) {
    let end = Math.min(clean.length, pos + maxChars);
    if (end < clean.length) {
      const slice = clean.slice(pos, end);
      const breakIdx = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('\n'), slice.lastIndexOf(' '));
      if (breakIdx > maxChars * 0.6) end = pos + breakIdx + 1;
    }
    const piece = clean.slice(pos, end).trim();
    if (piece.length >= 16) chunks.push(piece);
    if (end >= clean.length) break;
    pos = Math.max(end - overlap, pos + 200);
  }
  return chunks;
}

export async function runEntityRecognition(
  bundle: EntityRecognitionBundle,
  options: { previous?: PreviousEntityRun | null; force?: boolean } = {}
): Promise<{ cached: boolean; payload: EntityRecognitionOutput | null }> {
  const t0 = Date.now();
  const nowS = Math.floor(Date.now() / 1000);
  const inputHash = computeEntityRecognitionHash(bundle);

  if (
    !options.force &&
    options.previous &&
    options.previous.input_hash === inputHash &&
    (options.previous.status === 'completed' ||
      options.previous.status === 'partial' ||
      options.previous.status === 'no_entities')
  ) {
    return { cached: true, payload: null };
  }

  const warnings: string[] = [];
  const entityMap = new Map<string, RecognizedEntityDraft>();
  const dedupActions: DedupActionDraft[] = [];
  const handleAliasToCanonicalKey = new Map<string, string>();
  let rawMentionsCount = 0;

  const recordMention = (opts: {
    surface: string;
    category: EntityCategory;
    subcategory?: string | null;
    signal: SignalName;
    method: string;
    confidence: number;
    excerpt: string;
    url?: string | null;
    domain?: string | null;
    at_ms?: number | null;
    frame_filename?: string | null;
    needsReview?: boolean;
    overrideKey?: string;
    overrideCanonicalName?: string;
  }) => {
    const surfaceClean = decodeHtml(opts.surface).replace(/\s+/g, ' ').trim();
    if (!isReadableName(surfaceClean)) return;
    rawMentionsCount += 1;

    const norm = normalizeEntityCandidate(
      surfaceClean,
      opts.category,
      opts.subcategory || null,
      opts.url || null,
      opts.domain || null
    );
    let key = opts.overrideKey || norm.canonical_key;
    let canonicalName = opts.overrideCanonicalName || norm.canonical_name;

    // Cross-category resolution: if a local NER or carryover candidate matches an existing
    // curated/metadata/explicit entity with the same normalized_form, unify into the existing entity!
    if (!entityMap.has(key) && (opts.method === 'local_bert_ner' || opts.method === 'understanding_carryover')) {
      for (const ex of entityMap.values()) {
        if (
          ex.normalized_form === norm.normalized_form ||
          ex.canonical_name.toLowerCase() === canonicalName.toLowerCase()
        ) {
          key = ex.canonical_key;
          canonicalName = ex.canonical_name;
          dedupActions.push({
            canonical_key: key,
            canonical_name: canonicalName,
            merged_surface_form: surfaceClean,
            reason: 'local_ner_resolution',
            signal: opts.signal,
          });
          break;
        }
      }
    }

    if (norm.dedup_reason) {
      dedupActions.push({
        canonical_key: key,
        canonical_name: canonicalName,
        merged_surface_form: surfaceClean,
        reason: norm.dedup_reason,
        signal: opts.signal,
      });
    }

    const existing = entityMap.get(key);
    const ev: EntityEvidenceItem = {
      signal: opts.signal,
      method: opts.method,
      surface_form: surfaceClean.slice(0, 120),
      excerpt: opts.excerpt.slice(0, 260),
      at_ms: opts.at_ms ?? null,
      frame_filename: opts.frame_filename ?? null,
    };

    if (!existing) {
      entityMap.set(key, {
        canonical_key: key,
        canonical_name: canonicalName,
        category: norm.category,
        subcategory: norm.subcategory || opts.subcategory || null,
        normalized_form: norm.normalized_form,
        surface_forms: [surfaceClean],
        signals: [opts.signal],
        methods: [opts.method],
        primary_method: opts.method,
        confidence: Number(opts.confidence.toFixed(3)),
        mention_count: 1,
        canonical_url: norm.canonical_url,
        domain: norm.domain,
        verification_status: opts.needsReview ? 'needs_review' : 'auto_verified',
        evidence: [ev],
      });
      return;
    }

    // Track cross-signal / alias dedup
    if (!existing.surface_forms.some((sf) => sf === surfaceClean)) {
      existing.surface_forms.push(surfaceClean);
      if (!norm.dedup_reason) {
        dedupActions.push({
          canonical_key: key,
          canonical_name: existing.canonical_name,
          merged_surface_form: surfaceClean,
          reason: existing.signals.includes(opts.signal) ? 'alias_canonicalization' : 'cross_signal_dedup',
          signal: opts.signal,
        });
      }
    } else if (!existing.signals.includes(opts.signal)) {
      dedupActions.push({
        canonical_key: key,
        canonical_name: existing.canonical_name,
        merged_surface_form: surfaceClean,
        reason: 'cross_signal_dedup',
        signal: opts.signal,
      });
    }

    existing.confidence = Math.max(existing.confidence, Number(opts.confidence.toFixed(3)));
    if (!existing.canonical_url && norm.canonical_url) existing.canonical_url = norm.canonical_url;
    if (!existing.domain && norm.domain) existing.domain = norm.domain;
    if (!existing.signals.includes(opts.signal)) existing.signals.push(opts.signal);
    if (!existing.methods.includes(opts.method)) existing.methods.push(opts.method);
    if ((METHOD_PRIORITY[opts.method] || 0) > (METHOD_PRIORITY[existing.primary_method] || 0)) {
      existing.primary_method = opts.method;
      if (norm.category !== 'other') existing.category = norm.category;
    }
    if (existing.verification_status === 'needs_review' && !opts.needsReview) {
      existing.verification_status = 'auto_verified';
    }

    const dupEv = existing.evidence.some(
      (e) =>
        e.signal === ev.signal &&
        e.surface_form.toLowerCase() === ev.surface_form.toLowerCase() &&
        e.at_ms === ev.at_ms &&
        e.excerpt === ev.excerpt
    );
    if (!dupEv) {
      existing.mention_count += 1;
      if (existing.evidence.length < 15) existing.evidence.push(ev);
    }
  };

  // 1. Metadata & Structured Author / Owner Entities (plus handle unification!)
  const metaHandles: string[] = [];
  if (bundle.web_social_meta?.handle) metaHandles.push(bundle.web_social_meta.handle.replace(/^@/, ''));
  if (bundle.ig_author) metaHandles.push(bundle.ig_author.replace(/^@/, ''));

  const registerAuthorComposite = (raw: string | null, signal: SignalName, method: string, url?: string | null) => {
    if (!raw?.trim()) return;
    const clean = decodeHtml(raw.trim());
    const handleMatch = clean.match(/@([A-Za-z0-9_.]{2,30})/);
    const urlHandleMatch = url?.match(/(?:x\.com|twitter\.com|instagram\.com|github\.com)\/([A-Za-z0-9_.-]{2,30})\/?$/i);
    const displayPart = clean.replace(/\s*\(@[A-Za-z0-9_.]+\)/, '').trim();
    const norm = normalizeEntityCandidate(displayPart || clean, 'person', 'creator', url || null, null);
    if (handleMatch) {
      handleAliasToCanonicalKey.set(`@${handleMatch[1].toLowerCase()}`, norm.canonical_key);
    }
    if (urlHandleMatch && displayPart && !displayPart.startsWith('@')) {
      handleAliasToCanonicalKey.set(`@${urlHandleMatch[1].toLowerCase()}`, norm.canonical_key);
    }
    for (const h of metaHandles) {
      if (displayPart && !displayPart.startsWith('@')) {
        handleAliasToCanonicalKey.set(`@${h.toLowerCase()}`, norm.canonical_key);
      }
    }
    recordMention({
      surface: clean,
      category: 'person',
      subcategory: 'creator',
      signal,
      method,
      confidence: 0.96,
      excerpt: `Creator/author metadata: ${clean}`,
      url: url || null,
    });
  };

  registerAuthorComposite(bundle.meta_author, 'metadata', 'metadata_author', bundle.meta_author_url);
  if (bundle.web_author && bundle.web_author !== bundle.meta_author) {
    registerAuthorComposite(bundle.web_author, 'web_content', 'web_author_meta', null);
  }
  if (bundle.rd_owner_or_author && bundle.rd_owner_or_author !== bundle.meta_author) {
    registerAuthorComposite(bundle.rd_owner_or_author, bundle.rd_kind === 'repository' ? 'repository' : 'document', 'repo_owner_meta', null);
  }
  if (bundle.ig_author?.trim()) {
    const h = bundle.ig_author.trim().replace(/^@/, '');
    const comp = bundle.ig_author_name?.trim() ? `${bundle.ig_author_name.trim()} (@${h})` : `@${h}`;
    registerAuthorComposite(comp, 'instagram_item', 'metadata_author', null);
  }
  if (bundle.meta_site_name?.trim()) {
    recordMention({
      surface: bundle.meta_site_name,
      category: 'organization',
      subcategory: 'platform',
      signal: 'metadata',
      method: 'metadata_author',
      confidence: 0.93,
      excerpt: `Publisher / site metadata: ${bundle.meta_site_name}`,
    });
  }
  if (bundle.rd_license?.trim() && !/^(none|other|noassertion|unknown)$/i.test(bundle.rd_license.trim())) {
    recordMention({
      surface: bundle.rd_license.trim(),
      category: 'other',
      subcategory: 'license',
      signal: 'repository',
      method: 'explicit_resource_link',
      confidence: 0.95,
      excerpt: `Repository license: ${bundle.rd_license.trim()}`,
    });
  }

  // 2. Link relevant Stage 2A explicit resources (technologies, AI tools, repos/products, companies, handles)
  for (const er of bundle.explicit_resources || []) {
    const name = (er.display_name || '').trim();
    if (!name || er.resource_type === 'website' || er.resource_type === 'article' || er.resource_type === 'documentation') {
      continue;
    }
    const mapCat: Record<string, EntityCategory> = {
      repository: 'product',
      package: 'technology',
      tool: 'technology',
      software: 'product',
      ai_tool: 'product',
      framework: 'technology',
      api: 'technology',
      standard: 'technology',
      company: 'organization',
      person: 'person',
      community: 'other',
      research: 'other',
    };
    const cat = mapCat[er.resource_type];
    if (!cat) continue;
    let surface = name;
    // Extract bare handle from profile path resources (e.g., github.com/spanthetree -> spanthetree)
    if (er.resource_type === 'person') {
      const profMatch = surface.match(/^(?:https?:\/\/)?(?:www\.)?(?:github\.com|x\.com|twitter\.com|instagram\.com)\/([A-Za-z0-9_.-]{2,40})\/?$/i);
      if (profMatch) {
        surface = profMatch[1];
      }
    }
    // If explicit resource is a bare @handle already mapped to a full person name, unify!
    const handleKeyLower = (surface.startsWith('@') ? surface : `@${surface}`).toLowerCase();
    const handleOverride =
      handleAliasToCanonicalKey.get(handleKeyLower) ||
      (surface.startsWith('@') ? handleAliasToCanonicalKey.get(surface.toLowerCase()) : undefined);
    // If repository slug is owner/repo (e.g., SYSTRAN/faster-whisper), extract product name cleanly if cataloged
    if (er.resource_type === 'repository' && surface.includes('/')) {
      const [owner, repo] = surface.split('/');
      if (ALIAS_LOOKUP.has(normalizeLookupKey(repo))) {
        surface = repo;
      } else if (ALIAS_LOOKUP.has(normalizeLookupKey(owner))) {
        recordMention({
          surface: owner,
          category: 'organization',
          subcategory: 'repo_owner',
          signal: 'explicit_resource',
          method: 'explicit_resource_link',
          confidence: Math.min(0.92, er.confidence),
          excerpt: `Repository owner from Stage 2A: ${name}`,
          url: er.canonical_url,
          domain: er.domain,
        });
      }
    }
    recordMention({
      surface,
      category: cat,
      subcategory: er.resource_type,
      signal: 'explicit_resource',
      method: 'explicit_resource_link',
      confidence: er.confidence,
      excerpt: `Linked from Stage 2A (${er.resource_type}): ${name}`,
      url: er.canonical_url,
      domain: er.domain,
      overrideKey: handleOverride,
      overrideCanonicalName: handleOverride ? entityMap.get(handleOverride)?.canonical_name : undefined,
    });
  }

  // 3. Gazetteer & Normalized Entity Scanning across all text units
  const units = buildSignalUnits(bundle);
  for (const unit of units) {
    const txt = unit.text;
    for (const g of GAZETTEER) {
      const terms = [g.canonical, ...(g.aliases || [])];
      for (const term of terms) {
        const flags = g.caseSensitive ? 'g' : 'gi';
        const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(term)}(?![A-Za-z0-9])`, flags);
        const m = re.exec(txt);
        if (!m) continue;
        const guard = OVERLAP_GUARDS[g.canonical];
        if (guard) {
          const around = txt.slice(Math.max(0, m.index - 10), Math.min(txt.length, m.index + m[0].length + 12));
          if (guard.test(around)) continue;
        }
        recordMention({
          surface: m[0],
          category: g.category,
          subcategory: g.subcategory,
          signal: unit.signal,
          method: 'gazetteer_exact',
          confidence: unit.signal === 'ocr' ? 0.87 : 0.93,
          excerpt: snippetAround(txt, m.index, m[0].length),
          url: g.url || null,
          domain: g.domain || null,
          at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, m[0]) : null),
          frame_filename: unit.frame_filename || null,
        });
        break;
      }
    }
  }

  // 4. Local Offline Transformer NER (Xenova/bert-base-NER) across chunked signal windows
  let nerUsed = false;
  const ner = await getOfflineNerPipeline();
  if (!ner) {
    warnings.push(`Local NER (${NER_MODEL}) unavailable locally: ${nerLoadError || 'not cached'}`);
  } else if (units.length > 0) {
    nerUsed = true;
    const nerUnits = units
      .filter((u) => u.signal !== 'capture' && u.text.length >= 20)
      .slice(0, 8);

    for (const unit of nerUnits) {
      const chunks = chunkTextForNer(unit.text, 1150, 120);
      for (const chunk of chunks) {
        try {
          const rawHits = (await ner(chunk, { aggregation_strategy: 'simple' })) as Array<{
            entity_group?: string;
            score?: number;
            word?: string;
          }>;
          if (!Array.isArray(rawHits)) continue;

          // Merge adjacent LOC pairs like "San Francisco" + "CA"
          const mergedHits: Array<{ entity_group: string; score: number; word: string }> = [];
          for (let i = 0; i < rawHits.length; i += 1) {
            const cur = rawHits[i];
            const group = String(cur.entity_group || '').toUpperCase();
            const score = Number(cur.score || 0);
            const word = String(cur.word || '').trim().replace(/\s+\./g, '.');
            if (!word) continue;

            if (group === 'LOC' && i + 1 < rawHits.length) {
              const nxt = rawHits[i + 1];
              const nxtGroup = String(nxt.entity_group || '').toUpperCase();
              const nxtWord = String(nxt.word || '').trim();
              const combined = `${word}, ${nxtWord}`;
              if (nxtGroup === 'LOC' && nxtWord.length <= 14 && chunk.includes(combined)) {
                mergedHits.push({
                  entity_group: 'LOC',
                  score: (score + Number(nxt.score || 0)) / 2,
                  word: combined,
                });
                i += 1;
                continue;
              }
            }
            mergedHits.push({ entity_group: group, score, word });
          }

          for (const hit of mergedHits) {
            const group = hit.entity_group;
            const score = hit.score;
            const word = hit.word;

            if (!word || word.length < 3 || word.includes('##') || /^[@#]/.test(word)) continue;
            if (/\b([A-Za-z0-9]+)\s+\1\b/i.test(word)) continue;
            if (
              /^(in|on|at|to|for|of|by|with|from|the|and|or|this|that|how|why|what|when|here|there|your|my|we|you|it|all|any|new|use|other|none|null|true|false)$/i.test(
                word
              )
            ) {
              continue;
            }
            const minConf = group === 'PER' ? 0.84 : group === 'LOC' ? 0.84 : group === 'ORG' ? 0.86 : 0.89;
            if (score < minConf) continue;
            if (!isReadableName(word)) continue;

            // Validate whole-word existence in the chunk (recover right-truncated trailing subwords if unambiguous, reject left-truncated fragments like "j Karpathy")
            const exactWholeRe = new RegExp(`(?<![\\p{L}0-9])${escapeRegExp(word)}(?![\\p{L}0-9])`, 'u');
            let resolvedWord = word;
            let wm = exactWholeRe.exec(chunk);
            if (!wm && word.includes(' ')) {
              const expandRe = new RegExp(`(?<![\\p{L}0-9])${escapeRegExp(word)}\\p{L}{1,4}(?![\\p{L}0-9])`, 'u');
              const exm = expandRe.exec(chunk);
              if (exm) {
                resolvedWord = exm[0];
                wm = exm;
              }
            }
            if (!wm) continue;

            // Skip single words that are fragments of known multi-word names already matched in this chunk
            if (!resolvedWord.includes(' ') && resolvedWord.length <= 5 && /^[a-z]/.test(resolvedWord)) continue;

            const mappedCat: EntityCategory =
              group === 'PER'
                ? 'person'
                : group === 'ORG'
                  ? 'organization'
                  : group === 'LOC'
                    ? 'location'
                    : 'other';

            const subcat =
              group === 'PER'
                ? 'person_ner'
                : group === 'ORG'
                  ? 'organization_ner'
                  : group === 'LOC'
                    ? 'location_ner'
                    : 'misc_ner';

            const normCheck = normalizeEntityCandidate(resolvedWord, mappedCat, subcat);
            const alreadyKnown = entityMap.has(normCheck.canonical_key);

            if (alreadyKnown && normCheck.category !== mappedCat) {
              // e.g., BERT said PyTorch=ORG, SQLite=MISC -> Gazetteer resolved to technology/product!
              dedupActions.push({
                canonical_key: normCheck.canonical_key,
                canonical_name: normCheck.canonical_name,
                merged_surface_form: resolvedWord,
                reason: 'local_ner_resolution',
                signal: unit.signal,
              });
            }

            recordMention({
              surface: resolvedWord,
              category: mappedCat,
              subcategory: subcat,
              signal: unit.signal,
              method: 'local_bert_ner',
              confidence: Number(Math.min(0.94, score * 0.94).toFixed(3)),
              excerpt: snippetAround(chunk, wm.index, resolvedWord.length),
              at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, resolvedWord) : null),
              frame_filename: unit.frame_filename || null,
              needsReview: !alreadyKnown && score < 0.93,
            });
          }
        } catch (err) {
          warnings.push(`BERT NER chunk failed (${unit.signal}): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  // 5. Carry forward clean non-empty Stage 1H entities if missed by text chunk limits
  const cuPairs: Array<[string[] | undefined, EntityCategory, string]> = [
    [bundle.cu_entities?.people, 'person', 'understanding_person'],
    [bundle.cu_entities?.organizations, 'organization', 'understanding_org'],
    [bundle.cu_entities?.locations, 'location', 'understanding_loc'],
  ];
  for (const [arr, cat, subcat] of cuPairs) {
    for (const rawName of arr || []) {
      const clean = String(rawName || '').trim();
      if (!isReadableName(clean) || clean.includes('##')) continue;
      // Reject subword fragments carried over from Stage 1H (must match whole word in extracted signals)
      const cuWholeRe = new RegExp(`(?<![\\p{L}0-9])${escapeRegExp(clean)}(?![\\p{L}0-9])`, 'iu');
      if (!units.some((u) => cuWholeRe.test(u.text))) continue;
      const norm = normalizeEntityCandidate(clean, cat, subcat);
      // Only carry over if not already discovered OR to add understanding signal provenance if exact match
      if (entityMap.has(norm.canonical_key) || !clean.includes(' ')) {
        if (entityMap.has(norm.canonical_key)) {
          recordMention({
            surface: clean,
            category: cat,
            subcategory: subcat,
            signal: 'understanding',
            method: 'understanding_carryover',
            confidence: 0.85,
            excerpt: `Confirmed in Stage 1H Content Understanding: ${clean}`,
          });
        }
        continue;
      }
      recordMention({
        surface: clean,
        category: cat,
        subcategory: subcat,
        signal: 'understanding',
        method: 'understanding_carryover',
        confidence: 0.83,
        excerpt: `Recognized in Stage 1H Content Understanding: ${clean}`,
        needsReview: true,
      });
    }
  }

  // 6. Collapse duplicate person handles where a full name exists for the same handle
  for (const [handleKey, targetKey] of handleAliasToCanonicalKey.entries()) {
    const cleanHandleSlug = normalizeLookupKey(handleKey.replace(/^@/, ''));
    const candidateKeys = [
      `person:${handleKey}`,
      `person:${handleKey.replace(/^@/, '')}`,
      `person:${cleanHandleSlug}`,
    ];
    for (const bareHandleKey of candidateKeys) {
      if (bareHandleKey !== targetKey && entityMap.has(bareHandleKey) && entityMap.has(targetKey)) {
        const srcEnt = entityMap.get(bareHandleKey)!;
        const dstEnt = entityMap.get(targetKey)!;
        for (const sf of srcEnt.surface_forms) {
          if (!dstEnt.surface_forms.includes(sf)) dstEnt.surface_forms.push(sf);
        }
        for (const sig of srcEnt.signals) {
          if (!dstEnt.signals.includes(sig)) dstEnt.signals.push(sig);
        }
        for (const ev of srcEnt.evidence) {
          if (dstEnt.evidence.length < 15) dstEnt.evidence.push(ev);
        }
        dstEnt.mention_count += srcEnt.mention_count;
        entityMap.delete(bareHandleKey);
        dedupActions.push({
          canonical_key: dstEnt.canonical_key,
          canonical_name: dstEnt.canonical_name,
          merged_surface_form: srcEnt.canonical_name,
          reason: 'handle_person_link',
          signal: srcEnt.signals[0] || 'metadata',
        });
      }
    }
  }

  const entities = Array.from(entityMap.values()).sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    if (b.mention_count !== a.mention_count) return b.mention_count - a.mention_count;
    return a.canonical_name.localeCompare(b.canonical_name);
  });

  // Deduplicate the dedup action log
  const uniqueDedupMap = new Map<string, DedupActionDraft>();
  for (const da of dedupActions) {
    const dk = `${da.canonical_key}|${da.merged_surface_form.toLowerCase()}|${da.reason}`;
    if (!uniqueDedupMap.has(dk)) uniqueDedupMap.set(dk, da);
  }
  const uniqueDedupActions = Array.from(uniqueDedupMap.values());

  const categoryCounts: Record<string, number> = {};
  const signalCounts: Record<string, number> = {};
  let totalMentions = 0;
  for (const ent of entities) {
    categoryCounts[ent.category] = (categoryCounts[ent.category] || 0) + 1;
    totalMentions += ent.mention_count;
    for (const s of ent.signals) {
      signalCounts[s] = (signalCounts[s] || 0) + 1;
    }
  }

  const dedupCollapsedCount = Math.max(0, rawMentionsCount - entities.length);
  const status: EntityRunStatus =
    warnings.length > 0 && entities.length > 0
      ? 'partial'
      : entities.length === 0
        ? 'no_entities'
        : 'completed';

  return {
    cached: false,
    payload: {
      status,
      input_hash: inputHash,
      ner_used: nerUsed,
      ner_model: nerUsed ? NER_MODEL : null,
      entity_count: entities.length,
      raw_mentions_count: Math.max(rawMentionsCount, totalMentions),
      dedup_collapsed_count: dedupCollapsedCount,
      category_counts: categoryCounts,
      signal_counts: signalCounts,
      warnings,
      processing_ms: Date.now() - t0,
      recognized_at: nowS,
      last_checked_at: nowS,
      last_error: warnings.length > 0 ? warnings.join(' · ').slice(0, 400) : null,
      preserved_previous: false,
      entities,
      dedup_actions: uniqueDedupActions,
    },
  };
}
