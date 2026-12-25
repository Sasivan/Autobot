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
hfEnv.cacheDir = HF_CACHE_DIR;
hfEnv.allowRemoteModels = true;

export type ResourceCategory =
  | 'Websites'
  | 'Software'
  | 'AI tools'
  | 'Products'
  | 'Repositories'
  | 'Frameworks'
  | 'APIs'
  | 'Companies'
  | 'People'
  | 'Research'
  | 'Articles'
  | 'Concepts'
  | 'Other';

export type DiscoveryType =
  | 'explicit_mention'
  | 'visible_brand'
  | 'visible_url'
  | 'visual_product_match'
  | 'contextual_candidate'
  | 'inferred_concept';

export type ResourceDiscoveryStatus = 'pending' | 'running' | 'completed' | 'partial' | 'failed';

export interface DiscoveryFrame {
  at_ms: number;
  text?: string | null;
  urls?: string[];
  frame_path?: string | null;
}

export interface DiscoveryInput {
  shortcode: string;
  permalink?: string | null;
  author?: string | null;
  author_name?: string | null;
  caption?: string | null;
  transcript?: string | null;
  segments?: [number, number, string][];
  ocr_text?: string | null;
  ocr_observations?: DiscoveryFrame[];
  summary?: string | null;
  hashtags?: string[];
  keywords?: string[];
  analysis?: Record<string, unknown> | null;
  existing_entities?: Record<string, unknown> | null;
}

export interface EvidenceDraft {
  source_type: 'caption' | 'transcript' | 'ocr' | 'url' | 'metadata' | 'analysis' | 'summary';
  excerpt: string;
  url: string | null;
  domain: string | null;
  at_ms: number | null;
  frame_path: string | null;
  metadata_json?: string | null;
}

export interface SourcePageDraft {
  original_url: string;
  normalized_url: string;
  domain: string;
  host_platform: string | null;
  page_kind: 'repository' | 'docs' | 'product' | 'social' | 'article' | 'paper' | 'shortened' | 'other';
  tracking_removed: number;
  entity_canonical_key: string;
}

export interface EntityDraft {
  canonical_key: string;
  name: string;
  category: ResourceCategory;
  entity_type: string;
  domain: string | null;
  canonical_url: string | null;
  description: string | null;
  discovery_type: DiscoveryType;
  discovery_method: string;
  confidence: number;
  is_concept: number;
  verification_status: 'unverified' | 'needs_review';
  evidence: EvidenceDraft[];
}

export interface CandidateDraft {
  candidate_name: string;
  possible_type: ResourceCategory;
  functionality_description: string;
  search_hypotheses: string[];
  supporting_transcript: string | null;
  supporting_ocr: string | null;
  discovery_method: DiscoveryType;
  confidence: number;
  identification_status: 'candidate';
  verification_status: 'unverified';
  at_ms: number | null;
  frame_path: string | null;
  entity_canonical_key: string;
}

export interface DiscoveryOutput {
  status: ResourceDiscoveryStatus;
  input_hash: string;
  ner_model: string | null;
  ner_used: boolean;
  ner_duration_ms: number;
  duration_ms: number;
  entities: EntityDraft[];
  source_pages: SourcePageDraft[];
  candidates: CandidateDraft[];
  warnings: string[];
}

let cachedNer: any = null;
let nerLoadError: string | null = null;

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'utm_name',
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'igshid',
  'igsh',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'ref_url',
  's',
  't',
  'si',
  'spm',
  'feature',
  'mkt_tok',
]);

const IGNORED_DOMAINS = new Set([
  'instagram.com',
  'www.instagram.com',
  'instagr.am',
  'l.instagram.com',
  'localhost',
  '127.0.0.1',
]);

const SHORTENER_DOMAINS = new Set([
  'bit.ly',
  't.co',
  'tinyurl.com',
  'lnkd.in',
  'shorturl.at',
  'rebrand.ly',
  'is.gd',
  'ow.ly',
  'buff.ly',
  'cutt.ly',
  'rb.gy',
  'goo.gl',
]);

const SOCIAL_DOMAINS = new Set([
  'x.com',
  'twitter.com',
  'youtube.com',
  'youtu.be',
  'linkedin.com',
  'tiktok.com',
  'threads.net',
  'threads.com',
  'reddit.com',
  'discord.gg',
  'discord.com',
  'facebook.com',
  'twitch.tv',
]);

const PAPER_DOMAINS = new Set([
  'arxiv.org',
  'paperswithcode.com',
  'openreview.net',
  'doi.org',
  'dl.acm.org',
  'ieeexplore.ieee.org',
  'nature.com',
  'science.org',
  'semanticscholar.org',
  'scholar.google.com',
]);

const ARTICLE_DOMAINS = new Set([
  'medium.com',
  'substack.com',
  'dev.to',
  'hashnode.com',
  'news.ycombinator.com',
  'wikipedia.org',
  'en.wikipedia.org',
]);

const URL_REGEX =
  /(?:https?:\/\/[^\s<>"')\]}]+|(?<![/@\w])(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|org|net|io|ai|dev|app|co|me|edu|gov|gg|xyz|sh|so|fm|ly|be|tv|to|uk|de|jp|in|cloud|tech|tools)(?:\/[^\s<>"')\]}]*)?)/gi;

const TRAILING_PUNCT_RE = /[.,;:!?"'’)\]}]+$/;
const MENTION_RE = /(?<![\w.])@([A-Za-z0-9_.]{2,30})/g;
const HASHTAG_RE = /(?<![\w&])#([A-Za-z0-9_]{2,60})/g;
const ARXIV_RE = /\barXiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)\b/gi;

interface CatalogEntry {
  name: string;
  aliases?: string[];
  category: ResourceCategory;
  entity_type: string;
  domain?: string;
  description: string;
}

const CATALOG: CatalogEntry[] = [
  // Software
  { name: 'Hikidashi', category: 'Software', entity_type: 'software', domain: 'github.com', description: 'Open-source local-first Instagram Reel knowledge library.' },
  { name: 'VS Code', aliases: ['Visual Studio Code', 'vscode'], category: 'Software', entity_type: 'software', domain: 'code.visualstudio.com', description: 'Source code editor.' },
  { name: 'Obsidian', category: 'Software', entity_type: 'software', domain: 'obsidian.md', description: 'Local-first markdown note-taking and knowledge base app.' },
  { name: 'Blender', category: 'Software', entity_type: 'software', domain: 'blender.org', description: 'Open-source 3D creation suite.' },
  { name: 'Figma', category: 'Software', entity_type: 'software', domain: 'figma.com', description: 'Collaborative interface design tool.' },
  { name: 'Notion', category: 'Software', entity_type: 'software', domain: 'notion.so', description: 'Workspace for notes, docs, and databases.' },
  { name: 'Linear', category: 'Software', entity_type: 'software', domain: 'linear.app', description: 'Issue tracking and project planning tool.' },
  { name: 'Raycast', category: 'Software', entity_type: 'software', domain: 'raycast.com', description: 'Launcher and productivity utility.' },
  { name: 'Slack', category: 'Software', entity_type: 'software', domain: 'slack.com', description: 'Team messaging software.' },
  { name: 'Discord', category: 'Software', entity_type: 'software', domain: 'discord.com', description: 'Voice and text community chat platform.' },
  { name: 'CapCut', category: 'Software', entity_type: 'software', domain: 'capcut.com', description: 'Video editing application.' },
  { name: 'Canva', category: 'Software', entity_type: 'software', domain: 'canva.com', description: 'Graphic design web app.' },
  { name: 'Photoshop', aliases: ['Adobe Photoshop'], category: 'Software', entity_type: 'software', description: 'Image editing software.' },
  { name: 'Lightroom', aliases: ['Adobe Lightroom'], category: 'Software', entity_type: 'software', description: 'Photo organization and editing software.' },
  { name: 'Premiere Pro', category: 'Software', entity_type: 'software', description: 'Video editing software.' },
  { name: 'DaVinci Resolve', category: 'Software', entity_type: 'software', description: 'Video editing and color grading suite.' },
  { name: 'Docker', category: 'Software', entity_type: 'software', domain: 'docker.com', description: 'Containerization platform.' },
  { name: 'FFmpeg', category: 'Software', entity_type: 'software', domain: 'ffmpeg.org', description: 'Open-source audio and video processing CLI.' },
  { name: 'Tesseract', aliases: ['Tesseract OCR', 'tesseract.js'], category: 'Software', entity_type: 'software', description: 'Open-source optical character recognition engine.' },
  { name: 'yt-dlp', category: 'Software', entity_type: 'software', description: 'Command-line video downloader.' },
  { name: 'SQLite', category: 'Software', entity_type: 'software', domain: 'sqlite.org', description: 'Embedded relational SQL database engine.' },
  { name: 'PostgreSQL', aliases: ['Postgres'], category: 'Software', entity_type: 'software', domain: 'postgresql.org', description: 'Open-source relational database.' },
  { name: 'Home Assistant', category: 'Software', entity_type: 'software', domain: 'home-assistant.io', description: 'Open-source local home automation software.' },
  { name: 'Mealie', category: 'Software', entity_type: 'software', description: 'Self-hosted recipe manager.' },
  { name: 'Tandoor', category: 'Software', entity_type: 'software', description: 'Self-hosted recipe management app.' },
  { name: 'Anki', category: 'Software', entity_type: 'software', description: 'Spaced-repetition flashcard app.' },
  { name: 'Zotero', category: 'Software', entity_type: 'software', domain: 'zotero.org', description: 'Open-source reference manager.' },
  { name: 'Raindrop', aliases: ['Raindrop.io'], category: 'Software', entity_type: 'software', domain: 'raindrop.io', description: 'Bookmark manager.' },
  { name: 'Excalidraw', category: 'Software', entity_type: 'software', domain: 'excalidraw.com', description: 'Browser whiteboard diagramming tool.' },
  { name: 'n8n', category: 'Software', entity_type: 'software', domain: 'n8n.io', description: 'Workflow automation software.' },
  { name: 'ReelVault', category: 'Software', entity_type: 'software', description: 'Instagram Reel capture and discovery workspace inside Hikidashi.' },

  // AI tools (longer phrases first so "Claude Code" beats "Claude")
  { name: 'Claude Code', category: 'AI tools', entity_type: 'ai_tool', description: 'Agentic coding tool by Anthropic.' },
  { name: 'OpenAI Codex', aliases: ['Codex'], category: 'AI tools', entity_type: 'ai_tool', description: 'AI coding agent by OpenAI.' },
  { name: 'GitHub Copilot', aliases: ['Copilot'], category: 'AI tools', entity_type: 'ai_tool', description: 'AI coding assistant.' },
  { name: 'ChatGPT', category: 'AI tools', entity_type: 'ai_tool', domain: 'chatgpt.com', description: 'Conversational AI assistant by OpenAI.' },
  { name: 'Claude', category: 'AI tools', entity_type: 'ai_tool', domain: 'claude.ai', description: 'AI assistant and model family by Anthropic.' },
  { name: 'Gemini', category: 'AI tools', entity_type: 'ai_tool', domain: 'gemini.google.com', description: 'Multimodal AI model family by Google.' },
  { name: 'Cursor', category: 'AI tools', entity_type: 'ai_tool', domain: 'cursor.com', description: 'AI-native code editor.' },
  { name: 'Windsurf', category: 'AI tools', entity_type: 'ai_tool', description: 'AI-assisted IDE.' },
  { name: 'Perplexity', category: 'AI tools', entity_type: 'ai_tool', domain: 'perplexity.ai', description: 'AI answer and search engine.' },
  { name: 'Midjourney', category: 'AI tools', entity_type: 'ai_tool', domain: 'midjourney.com', description: 'AI image generation tool.' },
  { name: 'Ollama', category: 'AI tools', entity_type: 'ai_tool', domain: 'ollama.com', description: 'Local LLM runner and model manager.' },
  { name: 'faster-whisper', category: 'AI tools', entity_type: 'ai_tool', description: 'Fast CTranslate2 implementation of Whisper speech recognition.' },
  { name: 'Whisper', category: 'AI tools', entity_type: 'ai_tool', description: 'Open-weight automatic speech recognition model.' },
  { name: 'DistilBART', aliases: ['distilbart-cnn-6-6'], category: 'AI tools', entity_type: 'ai_tool', description: 'Distilled sequence-to-sequence summarization model.' },
  { name: 'Transformers.js', aliases: ['@huggingface/transformers'], category: 'AI tools', entity_type: 'ai_tool', description: 'Local JavaScript/ONNX ML inference runtime by Hugging Face.' },
  { name: 'ComfyUI', category: 'AI tools', entity_type: 'ai_tool', description: 'Node-based workflow UI for generative models.' },
  { name: 'Stable Diffusion', category: 'AI tools', entity_type: 'ai_tool', description: 'Open-weight image generation model.' },
  { name: 'LangChain', category: 'AI tools', entity_type: 'ai_tool', description: 'LLM orchestration framework.' },
  { name: 'LlamaIndex', category: 'AI tools', entity_type: 'ai_tool', description: 'Data framework for LLM retrieval apps.' },
  { name: 'LM Studio', category: 'AI tools', entity_type: 'ai_tool', domain: 'lmstudio.ai', description: 'Desktop app for running local LLMs.' },
  { name: 'Open WebUI', category: 'AI tools', entity_type: 'ai_tool', description: 'Self-hosted web interface for local models.' },

  // Platforms / Websites
  { name: 'Google AI Studio', category: 'Websites', entity_type: 'platform', domain: 'aistudio.google.com', description: 'Browser-based app prototyping and model workbench.' },
  { name: 'GitHub', category: 'Websites', entity_type: 'platform', domain: 'github.com', description: 'Code hosting and collaboration platform.' },
  { name: 'GitLab', category: 'Websites', entity_type: 'platform', domain: 'gitlab.com', description: 'DevOps and Git repository platform.' },
  { name: 'Hugging Face', aliases: ['HuggingFace'], category: 'Websites', entity_type: 'platform', domain: 'huggingface.co', description: 'Open ML model and dataset hub.' },
  { name: 'Supabase', category: 'Websites', entity_type: 'platform', domain: 'supabase.com', description: 'Open-source Postgres backend platform.' },
  { name: 'Firebase', category: 'Websites', entity_type: 'platform', domain: 'firebase.google.com', description: 'App backend and hosting platform.' },
  { name: 'Vercel', category: 'Websites', entity_type: 'platform', domain: 'vercel.com', description: 'Frontend deployment platform.' },
  { name: 'Netlify', category: 'Websites', entity_type: 'platform', domain: 'netlify.com', description: 'Web hosting and deployment platform.' },
  { name: 'Cloudflare', category: 'Websites', entity_type: 'platform', domain: 'cloudflare.com', description: 'Edge network and developer platform.' },
  { name: 'YouTube', category: 'Websites', entity_type: 'platform', domain: 'youtube.com', description: 'Video hosting platform.' },
  { name: 'Reddit', category: 'Websites', entity_type: 'platform', domain: 'reddit.com', description: 'Community discussion platform.' },
  { name: 'Spotify', category: 'Websites', entity_type: 'platform', domain: 'spotify.com', description: 'Audio streaming service.' },
  { name: 'TikTok', category: 'Websites', entity_type: 'platform', domain: 'tiktok.com', description: 'Short-form video platform.' },
  { name: 'Instagram', category: 'Websites', entity_type: 'platform', domain: 'instagram.com', description: 'Social photo and Reel platform.' },

  // Companies
  { name: 'OpenAI', category: 'Companies', entity_type: 'company', domain: 'openai.com', description: 'AI research and product company.' },
  { name: 'Anthropic', category: 'Companies', entity_type: 'company', domain: 'anthropic.com', description: 'AI safety and research company behind Claude.' },
  { name: 'Google', category: 'Companies', entity_type: 'company', domain: 'google.com', description: 'Technology company.' },
  { name: 'Microsoft', category: 'Companies', entity_type: 'company', domain: 'microsoft.com', description: 'Technology company.' },
  { name: 'NVIDIA', category: 'Companies', entity_type: 'company', domain: 'nvidia.com', description: 'GPU and AI compute company.' },
  { name: 'Meta', category: 'Companies', entity_type: 'company', domain: 'meta.com', description: 'Technology company behind Instagram and Llama.' },
  { name: 'Apple', category: 'Companies', entity_type: 'company', domain: 'apple.com', description: 'Consumer hardware and software company.' },
  { name: 'Amazon', aliases: ['AWS'], category: 'Companies', entity_type: 'company', description: 'Technology and cloud company.' },
  { name: 'Mistral', category: 'Companies', entity_type: 'company', description: 'AI lab building open-weight models.' },
  { name: 'DeepSeek', category: 'Companies', entity_type: 'company', description: 'AI research lab.' },
  { name: 'Stripe', category: 'Companies', entity_type: 'company', domain: 'stripe.com', description: 'Payments infrastructure company.' },

  // Frameworks & Languages
  { name: 'React', aliases: ['React.js'], category: 'Frameworks', entity_type: 'framework', domain: 'react.dev', description: 'JavaScript UI library.' },
  { name: 'Next.js', aliases: ['NextJS'], category: 'Frameworks', entity_type: 'framework', domain: 'nextjs.org', description: 'Full-stack React framework.' },
  { name: 'SvelteKit', category: 'Frameworks', entity_type: 'framework', domain: 'svelte.dev', description: 'Full-stack Svelte web framework.' },
  { name: 'Svelte', category: 'Frameworks', entity_type: 'framework', domain: 'svelte.dev', description: 'Compiled UI framework.' },
  { name: 'Vue', aliases: ['Vue.js'], category: 'Frameworks', entity_type: 'framework', domain: 'vuejs.org', description: 'Progressive JavaScript UI framework.' },
  { name: 'Angular', category: 'Frameworks', entity_type: 'framework', domain: 'angular.dev', description: 'Web application framework.' },
  { name: 'Vite', category: 'Frameworks', entity_type: 'framework', domain: 'vite.dev', description: 'Frontend build tool and dev server.' },
  { name: 'Tailwind CSS', aliases: ['Tailwind'], category: 'Frameworks', entity_type: 'framework', domain: 'tailwindcss.com', description: 'Utility-first CSS framework.' },
  { name: 'FastAPI', category: 'Frameworks', entity_type: 'framework', domain: 'fastapi.tiangolo.com', description: 'Python web API framework.' },
  { name: 'Django', category: 'Frameworks', entity_type: 'framework', description: 'Python web framework.' },
  { name: 'Flask', category: 'Frameworks', entity_type: 'framework', description: 'Lightweight Python web framework.' },
  { name: 'Express', aliases: ['Express.js'], category: 'Frameworks', entity_type: 'framework', domain: 'expressjs.com', description: 'Node.js HTTP web framework.' },
  { name: 'Node.js', aliases: ['NodeJS'], category: 'Frameworks', entity_type: 'framework', domain: 'nodejs.org', description: 'JavaScript runtime.' },
  { name: 'TypeScript', category: 'Frameworks', entity_type: 'framework', domain: 'typescriptlang.org', description: 'Typed superset of JavaScript.' },
  { name: 'Python', category: 'Frameworks', entity_type: 'framework', domain: 'python.org', description: 'General-purpose programming language.' },
  { name: 'PyTorch', category: 'Frameworks', entity_type: 'framework', domain: 'pytorch.org', description: 'Machine learning framework.' },
  { name: 'TensorFlow', category: 'Frameworks', entity_type: 'framework', description: 'Machine learning framework.' },
  { name: 'ONNX Runtime', aliases: ['ONNX'], category: 'Frameworks', entity_type: 'framework', domain: 'onnxruntime.ai', description: 'Cross-platform ML inference runtime.' },
  { name: 'Three.js', aliases: ['ThreeJS'], category: 'Frameworks', entity_type: 'framework', domain: 'threejs.org', description: 'JavaScript 3D WebGL/WebGPU library.' },
  { name: 'Flutter', category: 'Frameworks', entity_type: 'framework', description: 'Cross-platform UI toolkit.' },
  { name: 'Tauri', category: 'Frameworks', entity_type: 'framework', description: 'Lightweight desktop app framework.' },
  { name: 'Electron', category: 'Frameworks', entity_type: 'framework', description: 'Desktop app framework using web technologies.' },

  // APIs & Protocols
  { name: 'MCP', aliases: ['Model Context Protocol'], category: 'APIs', entity_type: 'api', description: 'Open protocol connecting AI agents to tools and data sources.' },
  { name: 'REST API', aliases: ['RESTful API'], category: 'APIs', entity_type: 'api', description: 'HTTP-based architectural style for APIs.' },
  { name: 'GraphQL', category: 'APIs', entity_type: 'api', domain: 'graphql.org', description: 'Query language and runtime for APIs.' },
  { name: 'WebAssembly', aliases: ['WASM'], category: 'APIs', entity_type: 'api', description: 'Portable binary execution format for browsers and runtimes.' },
  { name: 'WebGPU', category: 'APIs', entity_type: 'api', description: 'Modern browser GPU compute and graphics API.' },
  { name: 'WebGL', category: 'APIs', entity_type: 'api', description: 'Browser 3D rendering API.' },
  { name: 'WebSocket', aliases: ['WebSockets'], category: 'APIs', entity_type: 'api', description: 'Full-duplex browser-server communication protocol.' },
  { name: 'OAuth', aliases: ['OAuth 2.0'], category: 'APIs', entity_type: 'api', description: 'Delegated authorization protocol.' },
  { name: 'OpenAPI', category: 'APIs', entity_type: 'api', description: 'Specification format for HTTP APIs.' },
  { name: 'gRPC', category: 'APIs', entity_type: 'api', description: 'High-performance RPC framework.' },
];

const CONCEPT_PATTERNS: Array<{ pattern: RegExp; name: string; description: string }> = [
  { pattern: /\blocal[- ]first\b/i, name: 'Local-first software', description: 'Software storing and processing data directly on the user’s device.' },
  { pattern: /\blocal\s+ai\b/i, name: 'Local AI', description: 'Running machine learning models locally without paid cloud APIs.' },
  { pattern: /\bagent\s+memory\b/i, name: 'Agent memory', description: 'Persistent context and recall mechanisms for AI agents.' },
  { pattern: /\bsemantic\s+search\b/i, name: 'Semantic search', description: 'Meaning-based retrieval using embeddings instead of exact keyword matching.' },
  { pattern: /\bvector\s+database\b/i, name: 'Vector database', description: 'Database optimized for storing and searching vector embeddings.' },
  { pattern: /\bknowledge\s+graph\b/i, name: 'Knowledge graph', description: 'Structured graph linking entities, concepts, and relationships.' },
  { pattern: /\bentity\s+recognition\b|\bnamed\s+entity\b|\bNER\b/i, name: 'Named Entity Recognition', description: 'Identifying named people, organizations, tools, and resources in text.' },
  { pattern: /\bRAG\b|\bretrieval[- ]augmented\b/i, name: 'Retrieval-Augmented Generation (RAG)', description: 'Grounding model outputs with retrieved source documents.' },
  { pattern: /\bspeech\s+recognition\b|\btranscription\b|\bASR\b/i, name: 'Speech recognition', description: 'Converting spoken audio into timestamped text.' },
  { pattern: /\bOCR\b|\boptical\s+character\s+recognition\b/i, name: 'Optical character recognition (OCR)', description: 'Extracting readable text from video frames or images.' },
  { pattern: /\bfine[- ]tun(?:e|ing)\b/i, name: 'Fine-tuning', description: 'Adapting a pretrained model on task-specific examples.' },
  { pattern: /\bquantiz(?:e|ation|ed)\b/i, name: 'Model quantization', description: 'Compressing neural network weights (e.g. INT8/Q8) for efficient inference.' },
  { pattern: /\bopen[- ]source\b/i, name: 'Open source', description: 'Software released with publicly inspectable and modifiable source code.' },
  { pattern: /\bself[- ]host(?:ed|ing)\b/i, name: 'Self-hosting', description: 'Running services on personal or private infrastructure.' },
  { pattern: /\bzero[- ]cost\b/i, name: 'Zero-cost architecture', description: 'System design avoiding paid API subscriptions and cloud billing.' },
  { pattern: /\bPWA\b|\bprogressive\s+web\s+app\b|\bshare\s+target\b/i, name: 'Progressive Web App (PWA)', description: 'Installable web application supporting offline caching and OS share targets.' },
  { pattern: /\bbrowser[- ]based\b|\bin\s+the\s+browser\b/i, name: 'Browser-based tooling', description: 'Interactive software running directly inside a web browser.' },
  { pattern: /\b3d\s+environments?\b|\binteractive\s+3d\b/i, name: 'Interactive 3D environments', description: 'Real-time 3D scenes rendered interactively for users.' },
  { pattern: /\bembeddings?\b/i, name: 'Embeddings', description: 'Dense numeric representations of text or media for similarity search.' },
  { pattern: /\bdeduplicat(?:e|ion)\b/i, name: 'Deduplication', description: 'Merging duplicate URLs or entities into a single canonical record.' },
  { pattern: /\bwebassembly\b/i, name: 'WebAssembly execution', description: 'Running compiled native libraries safely inside web and Node runtimes.' },
  { pattern: /\bworkflow\s+automation\b/i, name: 'Workflow automation', description: 'Automating multi-step tasks across tools and local pipelines.' },
];

const CONTEXTUAL_CUE_RULES: Array<{
  pattern: RegExp;
  possible_type: ResourceCategory;
  name_hint: string;
}> = [
  {
    pattern: /\b(?:this|a|an)\s+(?:free\s+|new\s+|open[- ]source\s+|amazing\s+|insane\s+|cool\s+)?(tool|app|application|software|platform|extension|plugin|editor|utility|library|framework|api)\s+(?:lets you|allows you to|helps you|can|turns|creates|generates|builds|runs|automates|converts|tracks|saves)\b/i,
    possible_type: 'Software',
    name_hint: 'Unnamed described tool',
  },
  {
    pattern: /\b(?:this|a|an)\s+(?:free\s+|new\s+|cool\s+|hidden\s+|secret\s+)?(website|web app|site)\s+(?:lets you|allows you to|helps you|creates|generates|turns|makes|gives you)\b/i,
    possible_type: 'Websites',
    name_hint: 'Unnamed described website',
  },
  {
    pattern: /\b(?:free|open[- ]source)\s+alternative\s+to\s+([A-Z][A-Za-z0-9.+-]{1,28})\b/,
    possible_type: 'Software',
    name_hint: 'Alternative software candidate',
  },
  {
    pattern: /\b(?:create|build|generate|design)\s+(?:interactive\s+)?3d\s+environments?\s+(?:directly\s+)?in\s+the\s+browser\b/i,
    possible_type: 'Products',
    name_hint: 'Browser 3D environment tool',
  },
  {
    pattern: /\bwithout\s+(?:any\s+)?(?:installation|installing|setup|coding|signing up|paying)\b/i,
    possible_type: 'Websites',
    name_hint: 'No-install web product candidate',
  },
];

const FUNCTION_STOP = new Set([
  'the', 'and', 'for', 'you', 'your', 'are', 'can', 'this', 'that', 'with', 'from', 'have',
  'about', 'into', 'more', 'when', 'will', 'what', 'they', 'their', 'been', 'also', 'just',
  'like', 'over', 'some', 'only', 'then', 'than', 'them', 'were', 'which', 'would', 'could',
  'should', 'using', 'used', 'make', 'here', 'there', 'very', 'lets', 'allows', 'helps',
  'really', 'thing', 'stuff', 'video', 'reel', 'check', 'link', 'without', 'directly',
]);

function normalizeKeyPart(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9./:_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function snippetAround(text: string, index: number, length: number, radius = 90): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  let out = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) out = `…${out}`;
  if (end < text.length) out = `${out}…`;
  return out.slice(0, 260);
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\r?\n+/g, '. ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
}

function findSegmentTime(segments: [number, number, string][] | undefined, needle: string): number | null {
  if (!segments || !segments.length || !needle) return null;
  const low = needle.toLowerCase();
  for (const [startMs, , segText] of segments) {
    if (segText.toLowerCase().includes(low)) return startMs;
  }
  const words = low.split(/\s+/).filter((w) => w.length >= 4);
  if (words.length >= 2) {
    for (const [startMs, , segText] of segments) {
      const segLow = segText.toLowerCase();
      const hits = words.filter((w) => segLow.includes(w)).length;
      if (hits >= Math.min(3, words.length)) return startMs;
    }
  }
  return null;
}

function findFrameMatch(
  frames: DiscoveryFrame[] | undefined,
  needle: string
): { at_ms: number; frame_path: string | null; text: string } | null {
  if (!frames || !frames.length || !needle) return null;
  const low = needle.toLowerCase();
  for (const f of frames) {
    const txt = (f.text || '').trim();
    if (txt && txt.toLowerCase().includes(low)) {
      return { at_ms: f.at_ms, frame_path: f.frame_path || null, text: txt };
    }
    if ((f.urls || []).some((u) => u.toLowerCase().includes(low))) {
      return { at_ms: f.at_ms, frame_path: f.frame_path || null, text: txt || (f.urls || []).join(' ') };
    }
  }
  return null;
}

export function normalizeUrl(raw: string): {
  original_url: string;
  normalized_url: string;
  domain: string;
  host_platform: string | null;
  page_kind: SourcePageDraft['page_kind'];
  category: ResourceCategory;
  name: string;
  description: string;
  canonical_key: string;
  tracking_removed: number;
  repo_slug: string | null;
} | null {
  const original = raw.trim().replace(TRAILING_PUNCT_RE, '');
  if (!original || original.split('/')[0].includes('@')) return null;

  let candidate = original;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost || !rawHost.includes('.') || IGNORED_DOMAINS.has(rawHost)) return null;

  const domain = rawHost.replace(/^www\./, '');
  if (IGNORED_DOMAINS.has(domain)) return null;

  // Strip safe tracking query parameters and hash fragments
  let trackingRemoved = 0;
  const cleanParams = new URLSearchParams();
  for (const [k, v] of parsed.searchParams.entries()) {
    const kl = k.toLowerCase();
    if (TRACKING_PARAMS.has(kl) || kl.startsWith('utm_')) {
      trackingRemoved += 1;
      continue;
    }
    cleanParams.append(k, v);
  }

  let pathname = parsed.pathname.replace(/\/{2,}/g, '/');
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  const queryStr = cleanParams.toString();
  const normalizedUrl = `https://${domain}${pathname}${queryStr ? `?${queryStr}` : ''}`;

  const pathParts = pathname.split('/').filter(Boolean);
  let pageKind: SourcePageDraft['page_kind'] = 'product';
  let hostPlatform: string | null = null;
  let category: ResourceCategory = 'Websites';
  let name = domain;
  let description = `Website discovered at ${domain}.`;
  let canonicalKey = `domain:${domain}`;
  let repoSlug: string | null = null;

  if (domain === 'github.com') {
    hostPlatform = 'GitHub';
    const reserved = new Set(['features', 'pricing', 'topics', 'explore', 'about', 'marketplace', 'settings', 'notifications', 'orgs', 'search']);
    if (pathParts.length >= 2 && !reserved.has(pathParts[0].toLowerCase())) {
      repoSlug = `${pathParts[0]}/${pathParts[1].replace(/\.git$/i, '')}`;
      pageKind = 'repository';
      category = 'Repositories';
      name = repoSlug;
      description = `GitHub repository hosted on github.com (${repoSlug}).`;
      canonicalKey = `repo:github:${repoSlug.toLowerCase()}`;
    } else if (pathParts.length === 1 && !reserved.has(pathParts[0].toLowerCase())) {
      pageKind = 'social';
      category = 'Other';
      name = `github.com/${pathParts[0]}`;
      description = `GitHub profile or organization page hosted on github.com.`;
      canonicalKey = `url:${normalizedUrl.toLowerCase()}`;
    } else {
      pageKind = 'other';
      category = 'Websites';
      name = 'GitHub';
      description = 'Code hosting and collaboration platform.';
      canonicalKey = 'entity:github';
    }
  } else if (SHORTENER_DOMAINS.has(domain)) {
    pageKind = 'shortened';
    category = 'Websites';
    name = `${domain}${pathname}`;
    description = `Shortened URL on ${domain} (destination not resolved offline).`;
    canonicalKey = `url:${normalizedUrl.toLowerCase()}`;
  } else if (PAPER_DOMAINS.has(domain)) {
    pageKind = 'paper';
    category = 'Research';
    name = pathParts.length >= 2 ? `${domain}/${pathParts.slice(0, 2).join('/')}` : domain;
    description = `Research publication link on ${domain}.`;
    canonicalKey = `url:${normalizedUrl.toLowerCase()}`;
  } else if (SOCIAL_DOMAINS.has(domain)) {
    pageKind = 'social';
    hostPlatform = domain;
    category = 'Websites';
    name = pathParts.length ? `${domain}/${pathParts[0]}` : domain;
    description = `Social or video platform link on ${domain}.`;
    canonicalKey = `url:${normalizedUrl.toLowerCase()}`;
  } else if (domain.startsWith('docs.') || domain.startsWith('developer.') || pathname.toLowerCase().includes('/docs') || domain.endsWith('readthedocs.io')) {
    pageKind = 'docs';
    category = 'Articles';
    name = `${domain}${pathname !== '/' ? pathname : ''}`.slice(0, 80);
    description = `Documentation page on ${domain}.`;
    canonicalKey = `url:${normalizedUrl.toLowerCase()}`;
  } else if (ARTICLE_DOMAINS.has(domain) || /\/(blog|article|posts?|guide)\b/i.test(pathname)) {
    pageKind = 'article';
    category = 'Articles';
    name = `${domain}${pathname !== '/' ? pathname : ''}`.slice(0, 80);
    description = `Article or guide referenced at ${domain}.`;
    canonicalKey = `url:${normalizedUrl.toLowerCase()}`;
  }

  return {
    original_url: original,
    normalized_url: normalizedUrl,
    domain,
    host_platform: hostPlatform,
    page_kind: pageKind,
    category,
    name,
    description,
    canonical_key: canonicalKey,
    tracking_removed: trackingRemoved,
    repo_slug: repoSlug,
  };
}

export function computeDiscoveryInputHash(input: DiscoveryInput): string {
  const canonical = JSON.stringify({
    v: 2,
    caption: (input.caption || '').trim(),
    transcript: (input.transcript || '').trim(),
    segments: input.segments || [],
    ocr_text: (input.ocr_text || '').trim(),
    ocr_observations: (input.ocr_observations || []).map((o) => ({
      at_ms: o.at_ms,
      text: o.text || '',
      urls: o.urls || [],
    })),
    summary: (input.summary || '').trim(),
    author: input.author || '',
    author_name: input.author_name || '',
    hashtags: [...(input.hashtags || [])].sort(),
    existing_websites: Array.isArray(input.existing_entities?.websites)
      ? [...(input.existing_entities!.websites as string[])].sort()
      : [],
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function getDiscoveryDiagnostics(): {
  ner_model: string;
  ner_cached: boolean;
  transformers_available: boolean;
  load_error: string | null;
} {
  const transformersAvailable = fs.existsSync(path.join(ROOT, 'node_modules', '@huggingface', 'transformers'));
  const nerCached = fs.existsSync(path.join(HF_CACHE_DIR, ...NER_MODEL.split('/')));
  return {
    ner_model: NER_MODEL,
    ner_cached: nerCached,
    transformers_available: transformersAvailable,
    load_error: nerLoadError,
  };
}

async function getNerPipeline(): Promise<any | null> {
  if (cachedNer) return cachedNer;
  if (nerLoadError) return null;
  try {
    cachedNer = await pipeline('token-classification', NER_MODEL, { dtype: 'q8' });
    return cachedNer;
  } catch (err) {
    nerLoadError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

function mergeEntity(
  map: Map<string, EntityDraft>,
  draft: EntityDraft
): EntityDraft {
  const existing = map.get(draft.canonical_key);
  if (!existing) {
    map.set(draft.canonical_key, draft);
    return draft;
  }
  // Upgrade confidence & prefer non-concept specific discovery types
  existing.confidence = Math.max(existing.confidence, draft.confidence);
  if (!existing.canonical_url && draft.canonical_url) existing.canonical_url = draft.canonical_url;
  if (!existing.domain && draft.domain) existing.domain = draft.domain;
  if (!existing.description && draft.description) existing.description = draft.description;

  const rank: Record<DiscoveryType, number> = {
    visible_url: 5,
    visible_brand: 4,
    explicit_mention: 4,
    visual_product_match: 3,
    contextual_candidate: 2,
    inferred_concept: 1,
  };
  if (rank[draft.discovery_type] > rank[existing.discovery_type]) {
    existing.discovery_type = draft.discovery_type;
    existing.discovery_method = draft.discovery_method;
  }

  for (const ev of draft.evidence) {
    const dup = existing.evidence.some(
      (e) =>
        e.source_type === ev.source_type &&
        e.excerpt === ev.excerpt &&
        e.url === ev.url &&
        e.at_ms === ev.at_ms
    );
    if (!dup) {
      existing.evidence.push(ev);
    }
  }
  return existing;
}

function extractUrlsWithEvidence(
  input: DiscoveryInput,
  entityMap: Map<string, EntityDraft>,
  sourcePages: Map<string, SourcePageDraft>
): void {
  const sources: Array<{
    source_type: EvidenceDraft['source_type'];
    text: string;
    at_ms?: number | null;
    frame_path?: string | null;
    is_ocr?: boolean;
  }> = [];

  if (input.caption?.trim()) {
    sources.push({ source_type: 'caption', text: input.caption });
  }
  if (input.transcript?.trim()) {
    sources.push({ source_type: 'transcript', text: input.transcript });
  }
  for (const frame of input.ocr_observations || []) {
    if (frame.text?.trim()) {
      sources.push({
        source_type: 'ocr',
        text: frame.text,
        at_ms: frame.at_ms,
        frame_path: frame.frame_path || null,
        is_ocr: true,
      });
    }
    for (const u of frame.urls || []) {
      if (u?.trim()) {
        sources.push({
          source_type: 'ocr',
          text: u,
          at_ms: frame.at_ms,
          frame_path: frame.frame_path || null,
          is_ocr: true,
        });
      }
    }
  }
  if (input.ocr_text?.trim() && !(input.ocr_observations || []).length) {
    sources.push({ source_type: 'ocr', text: input.ocr_text, is_ocr: true });
  }
  if (input.summary?.trim()) {
    sources.push({ source_type: 'summary', text: input.summary });
  }
  const existingUrls = Array.isArray(input.existing_entities?.websites)
    ? (input.existing_entities!.websites as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
  for (const u of existingUrls) {
    sources.push({ source_type: 'url', text: u });
  }

  for (const src of sources) {
    URL_REGEX.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = URL_REGEX.exec(src.text)) !== null) {
      const norm = normalizeUrl(m[0]);
      if (!norm) continue;

      const atMs =
        src.at_ms ??
        (src.source_type === 'transcript' ? findSegmentTime(input.segments, m[0]) : null);
      const excerpt = snippetAround(src.text, m.index, m[0].length);

      sourcePages.set(norm.normalized_url, {
        original_url: norm.original_url,
        normalized_url: norm.normalized_url,
        domain: norm.domain,
        host_platform: norm.host_platform,
        page_kind: norm.page_kind,
        tracking_removed: norm.tracking_removed,
        entity_canonical_key: norm.canonical_key,
      });

      mergeEntity(entityMap, {
        canonical_key: norm.canonical_key,
        name: norm.name,
        category: norm.category,
        entity_type: norm.page_kind === 'repository' ? 'repository' : norm.page_kind,
        domain: norm.domain,
        canonical_url: norm.normalized_url,
        description: norm.description,
        discovery_type: src.is_ocr ? 'visible_url' : 'explicit_mention',
        discovery_method: src.is_ocr ? 'ocr_url_extraction' : 'explicit_url_extraction',
        confidence: src.is_ocr ? 0.92 : 0.96,
        is_concept: 0,
        verification_status: 'unverified',
        evidence: [
          {
            source_type: src.source_type,
            excerpt,
            url: norm.normalized_url,
            domain: norm.domain,
            at_ms: atMs,
            frame_path: src.frame_path || null,
          },
        ],
      });

      // Keep GitHub hosting platform distinct from the specific repository product.
      if (norm.repo_slug && norm.host_platform === 'GitHub') {
        mergeEntity(entityMap, {
          canonical_key: 'entity:github',
          name: 'GitHub',
          category: 'Websites',
          entity_type: 'platform',
          domain: 'github.com',
          canonical_url: 'https://github.com',
          description: 'Hosting platform referenced by a repository URL.',
          discovery_type: src.is_ocr ? 'visible_brand' : 'explicit_mention',
          discovery_method: 'url_hosting_platform',
          confidence: 0.72,
          is_concept: 0,
          verification_status: 'unverified',
          evidence: [
            {
              source_type: src.source_type,
              excerpt: `Hosted on GitHub via ${norm.normalized_url}`,
              url: norm.normalized_url,
              domain: 'github.com',
              at_ms: atMs,
              frame_path: src.frame_path || null,
            },
          ],
        });
      }
    }
  }
}

function extractCatalogEntities(
  input: DiscoveryInput,
  entityMap: Map<string, EntityDraft>
): Set<string> {
  const matchedTerms = new Set<string>();
  const textSources: Array<{
    source_type: EvidenceDraft['source_type'];
    text: string;
    at_ms?: number | null;
    frame_path?: string | null;
    is_ocr?: boolean;
  }> = [];

  if (input.caption?.trim()) textSources.push({ source_type: 'caption', text: input.caption });
  if (input.transcript?.trim()) textSources.push({ source_type: 'transcript', text: input.transcript });
  for (const f of input.ocr_observations || []) {
    if (f.text?.trim()) {
      textSources.push({
        source_type: 'ocr',
        text: f.text,
        at_ms: f.at_ms,
        frame_path: f.frame_path || null,
        is_ocr: true,
      });
    }
  }
  if (input.ocr_text?.trim() && !(input.ocr_observations || []).length) {
    textSources.push({ source_type: 'ocr', text: input.ocr_text, is_ocr: true });
  }

  for (const entry of CATALOG) {
    const terms = [entry.name, ...(entry.aliases || [])];
    const key = `entity:${normalizeKeyPart(entry.name)}`;
    let entryMatched = false;

    for (const src of textSources) {
      for (const term of terms) {
        const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(term)}(?![A-Za-z0-9])`, 'gi');
        let m: RegExpExecArray | null;
        while ((m = re.exec(src.text)) !== null) {
          // Avoid matching "Claude" inside an already-matched "Claude Code" span
          const matchedText = m[0];
          if (entry.name === 'Claude' && /claude\s+code/i.test(src.text.slice(Math.max(0, m.index), m.index + 12))) {
            continue;
          }
          if (entry.name === 'Svelte' && /sveltekit/i.test(src.text.slice(Math.max(0, m.index), m.index + 10))) {
            continue;
          }
          if (entry.name === 'React' && /react\s+native/i.test(src.text.slice(Math.max(0, m.index), m.index + 13))) {
            continue;
          }
          if (entry.name === 'Whisper' && /faster-whisper/i.test(src.text.slice(Math.max(0, m.index - 7), m.index + 8))) {
            continue;
          }

          entryMatched = true;
          matchedTerms.add(entry.name.toLowerCase());
          matchedTerms.add(term.toLowerCase());
          matchedTerms.add(matchedText.toLowerCase());

          const atMs =
            src.at_ms ??
            (src.source_type === 'transcript' ? findSegmentTime(input.segments, matchedText) : null);

          mergeEntity(entityMap, {
            canonical_key: key,
            name: entry.name,
            category: entry.category,
            entity_type: entry.entity_type,
            domain: entry.domain || null,
            canonical_url: entry.domain ? `https://${entry.domain}` : null,
            description: entry.description,
            discovery_type: src.is_ocr ? 'visible_brand' : 'explicit_mention',
            discovery_method: src.is_ocr ? 'ocr_dictionary_match' : 'deterministic_dictionary',
            confidence: src.is_ocr ? 0.88 : 0.9,
            is_concept: 0,
            verification_status: 'unverified',
            evidence: [
              {
                source_type: src.source_type,
                excerpt: snippetAround(src.text, m.index, matchedText.length),
                url: null,
                domain: entry.domain || null,
                at_ms: atMs,
                frame_path: src.frame_path || null,
              },
            ],
          });
          break;
        }
        if (entryMatched) break;
      }
    }
  }

  return matchedTerms;
}

function extractHandlesAndConcepts(
  input: DiscoveryInput,
  entityMap: Map<string, EntityDraft>
): void {
  const sources: Array<{
    source_type: EvidenceDraft['source_type'];
    text: string;
    at_ms?: number | null;
    frame_path?: string | null;
  }> = [];
  if (input.caption?.trim()) sources.push({ source_type: 'caption', text: input.caption });
  if (input.transcript?.trim()) sources.push({ source_type: 'transcript', text: input.transcript });
  for (const f of input.ocr_observations || []) {
    if (f.text?.trim()) {
      sources.push({ source_type: 'ocr', text: f.text, at_ms: f.at_ms, frame_path: f.frame_path || null });
    }
  }
  if (input.ocr_text?.trim() && !(input.ocr_observations || []).length) {
    sources.push({ source_type: 'ocr', text: input.ocr_text });
  }

  // Creator metadata as People
  if (input.author?.trim()) {
    const handle = input.author.trim().replace(/^@/, '');
    const display = input.author_name?.trim() || `@${handle}`;
    mergeEntity(entityMap, {
      canonical_key: `person:@${handle.toLowerCase()}`,
      name: display.startsWith('@') ? display : `${display} (@${handle})`,
      category: 'People',
      entity_type: 'person',
      domain: null,
      canonical_url: null,
      description: 'Instagram Reel creator from reel metadata.',
      discovery_type: 'explicit_mention',
      discovery_method: 'reel_metadata',
      confidence: 0.95,
      is_concept: 0,
      verification_status: 'unverified',
      evidence: [
        {
          source_type: 'metadata',
          excerpt: `Reel author: @${handle}${input.author_name ? ` (${input.author_name})` : ''}`,
          url: null,
          domain: null,
          at_ms: null,
          frame_path: null,
        },
      ],
    });
  }

  // @mentions
  for (const src of sources) {
    MENTION_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MENTION_RE.exec(src.text)) !== null) {
      const handle = m[1].toLowerCase();
      mergeEntity(entityMap, {
        canonical_key: `person:@${handle}`,
        name: `@${m[1]}`,
        category: 'People',
        entity_type: 'person',
        domain: null,
        canonical_url: null,
        description: `Mentioned handle in ${src.source_type}.`,
        discovery_type: src.source_type === 'ocr' ? 'visible_brand' : 'explicit_mention',
        discovery_method: 'handle_mention',
        confidence: 0.85,
        is_concept: 0,
        verification_status: 'unverified',
        evidence: [
          {
            source_type: src.source_type,
            excerpt: snippetAround(src.text, m.index, m[0].length),
            url: null,
            domain: null,
            at_ms: src.at_ms ?? (src.source_type === 'transcript' ? findSegmentTime(input.segments, m[0]) : null),
            frame_path: src.frame_path || null,
          },
        ],
      });
    }

    // arXiv paper references
    ARXIV_RE.lastIndex = 0;
    while ((m = ARXIV_RE.exec(src.text)) !== null) {
      const paperId = m[1];
      const arxivUrl = `https://arxiv.org/abs/${paperId}`;
      mergeEntity(entityMap, {
        canonical_key: `research:arxiv:${paperId.toLowerCase()}`,
        name: `arXiv:${paperId}`,
        category: 'Research',
        entity_type: 'paper',
        domain: 'arxiv.org',
        canonical_url: arxivUrl,
        description: `Research paper referenced by arXiv identifier ${paperId}.`,
        discovery_type: src.source_type === 'ocr' ? 'visible_url' : 'explicit_mention',
        discovery_method: 'arxiv_identifier',
        confidence: 0.94,
        is_concept: 0,
        verification_status: 'unverified',
        evidence: [
          {
            source_type: src.source_type,
            excerpt: snippetAround(src.text, m.index, m[0].length),
            url: arxivUrl,
            domain: 'arxiv.org',
            at_ms: src.at_ms ?? (src.source_type === 'transcript' ? findSegmentTime(input.segments, m[0]) : null),
            frame_path: src.frame_path || null,
          },
        ],
      });
    }
  }

  // Technical concept patterns
  for (const cp of CONCEPT_PATTERNS) {
    for (const src of sources) {
      const m = cp.pattern.exec(src.text);
      if (!m) continue;
      mergeEntity(entityMap, {
        canonical_key: `concept:${normalizeKeyPart(cp.name)}`,
        name: cp.name,
        category: 'Concepts',
        entity_type: 'concept',
        domain: null,
        canonical_url: null,
        description: cp.description,
        discovery_type: 'inferred_concept',
        discovery_method: 'concept_pattern',
        confidence: 0.78,
        is_concept: 1,
        verification_status: 'unverified',
        evidence: [
          {
            source_type: src.source_type,
            excerpt: snippetAround(src.text, m.index, m[0].length),
            url: null,
            domain: null,
            at_ms: src.at_ms ?? (src.source_type === 'transcript' ? findSegmentTime(input.segments, m[0]) : null),
            frame_path: src.frame_path || null,
          },
        ],
      });
      break;
    }
  }

  // Hashtags as Concepts
  const tagSet = new Set<string>();
  for (const h of input.hashtags || []) {
    const clean = h.replace(/^#/, '').trim();
    if (clean.length >= 2) tagSet.add(clean);
  }
  for (const src of sources) {
    HASHTAG_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = HASHTAG_RE.exec(src.text)) !== null) {
      tagSet.add(m[1]);
    }
  }
  for (const tag of tagSet) {
    const lower = tag.toLowerCase();
    // Skip hashtags that duplicate an already-extracted software/platform/company
    if (entityMap.has(`entity:${normalizeKeyPart(lower)}`)) continue;
    const hitSource = sources.find((s) => s.text.toLowerCase().includes(`#${lower}`));
    mergeEntity(entityMap, {
      canonical_key: `concept:${normalizeKeyPart(lower)}`,
      name: `#${tag}`,
      category: 'Concepts',
      entity_type: 'concept',
      domain: null,
      canonical_url: null,
      description: 'Topic hashtag extracted from reel content.',
      discovery_type: 'inferred_concept',
      discovery_method: 'hashtag',
      confidence: 0.65,
      is_concept: 1,
      verification_status: 'unverified',
      evidence: [
        {
          source_type: hitSource ? hitSource.source_type : 'metadata',
          excerpt: hitSource ? snippetAround(hitSource.text, Math.max(0, hitSource.text.toLowerCase().indexOf(`#${lower}`)), tag.length + 1) : `Hashtag #${tag}`,
          url: null,
          domain: null,
          at_ms: hitSource?.at_ms ?? null,
          frame_path: hitSource?.frame_path || null,
        },
      ],
    });
  }
}

async function augmentWithLocalNer(
  input: DiscoveryInput,
  entityMap: Map<string, EntityDraft>,
  matchedTerms: Set<string>,
  warnings: string[]
): Promise<{ used: boolean; durationMs: number }> {
  const combinedParts: Array<{ source_type: EvidenceDraft['source_type']; text: string }> = [];
  if (input.caption?.trim()) combinedParts.push({ source_type: 'caption', text: input.caption.trim() });
  if (input.transcript?.trim()) combinedParts.push({ source_type: 'transcript', text: input.transcript.trim() });
  if (input.ocr_text?.trim()) combinedParts.push({ source_type: 'ocr', text: input.ocr_text.trim() });

  if (!combinedParts.length) {
    return { used: false, durationMs: 0 };
  }

  const t0 = Date.now();
  const ner = await getNerPipeline();
  if (!ner) {
    warnings.push(`Local NER (${NER_MODEL}) unavailable: ${nerLoadError || 'failed to load'}`);
    return { used: false, durationMs: Date.now() - t0 };
  }

  try {
    for (const part of combinedParts) {
      const sample = part.text.slice(0, 1400);
      const raw = (await ner(sample, { aggregation_strategy: 'simple' })) as Array<{
        entity_group?: string;
        score?: number;
        word?: string;
      }>;
      if (!Array.isArray(raw)) continue;

      for (const hit of raw) {
        const group = String(hit.entity_group || '').toUpperCase();
        const score = Number(hit.score || 0);
        const word = String(hit.word || '').trim().replace(/\s+\./g, '.');

        // Generic BERT NER is noisy on subwords, URLs, and short fragments.
        if (!word || word.length < 3 || word.includes('##')) continue;
        if (score < (group === 'PER' ? 0.82 : group === 'ORG' ? 0.85 : 0.9)) continue;
        if (group === 'LOC') continue; // Locations are outside Stage 2 resource categories.
        if (matchedTerms.has(word.toLowerCase())) continue;
        // Skip single component words inside already-matched multi-word tools (e.g. "Code" from "VS Code" / "Claude Code")
        if (Array.from(matchedTerms).some((t) => t.includes(' ') && new RegExp(`\\b${escapeRegExp(word.toLowerCase())}\\b`).test(t))) {
          continue;
        }

        // Require exact whole-word presence in source text to discard broken token merges ("Next. j", "Hi")
        const wholeWordRe = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(word)}(?![A-Za-z0-9])`);
        const match = wholeWordRe.exec(sample);
        if (!match) continue;
        if (entityMap.has(`entity:${normalizeKeyPart(word)}`)) continue;
        if (entityMap.has(`person:${normalizeKeyPart(word)}`)) continue;
        if (/^(?:the|and|for|http|www|https|com|org|reel|instagram|test|ocr|code|studio|cloud|model|agent|app|tool|data|web)$/i.test(word)) continue;

        const category: ResourceCategory =
          group === 'PER' ? 'People' : group === 'ORG' ? 'Companies' : 'Other';
        const entityType =
          group === 'PER' ? 'person' : group === 'ORG' ? 'organization' : 'named_entity';
        const keyPrefix = group === 'PER' ? 'person' : 'entity';

        mergeEntity(entityMap, {
          canonical_key: `${keyPrefix}:${normalizeKeyPart(word)}`,
          name: word,
          category,
          entity_type: entityType,
          domain: null,
          canonical_url: null,
          description: `Candidate ${entityType.replace('_', ' ')} detected by local ${NER_MODEL} (generic NER — review recommended).`,
          discovery_type: part.source_type === 'ocr' ? 'visible_brand' : 'explicit_mention',
          discovery_method: `local_ner:${NER_MODEL}`,
          confidence: Number(Math.min(0.89, score * 0.9).toFixed(3)),
          is_concept: 0,
          verification_status: 'needs_review',
          evidence: [
            {
              source_type: part.source_type,
              excerpt: snippetAround(sample, match.index, word.length),
              url: null,
              domain: null,
              at_ms: part.source_type === 'transcript' ? findSegmentTime(input.segments, word) : null,
              frame_path: null,
            },
          ],
        });
      }
    }
    return { used: true, durationMs: Date.now() - t0 };
  } catch (err) {
    warnings.push(`Local NER inference error: ${err instanceof Error ? err.message : String(err)}`);
    return { used: false, durationMs: Date.now() - t0 };
  }
}

function buildSearchHypotheses(sentence: string, fallbackType: string): string[] {
  const tokens = (sentence.toLowerCase().match(/[a-z0-9][a-z0-9+-]{2,}/g) || []).filter(
    (w) => !FUNCTION_STOP.has(w)
  );
  const unique = Array.from(new Set(tokens)).slice(0, 8);
  if (unique.length < 2) return [];
  const q1 = unique.join(' ');
  const q2 = `${unique.slice(0, 5).join(' ')} ${fallbackType.toLowerCase()}`;
  return Array.from(new Set([q1, q2]));
}

function discoverContextualCandidates(
  input: DiscoveryInput,
  entityMap: Map<string, EntityDraft>
): CandidateDraft[] {
  const candidates: CandidateDraft[] = [];
  const seenSentences = new Set<string>();

  const textPool: Array<{ source_type: 'transcript' | 'caption'; text: string }> = [];
  if (input.transcript?.trim()) textPool.push({ source_type: 'transcript', text: input.transcript });
  if (input.caption?.trim()) textPool.push({ source_type: 'caption', text: input.caption });

  // Collect explicit domains/URLs/brands from OCR frames to cross-check visual clues
  const ocrClueFrames = (input.ocr_observations || []).filter(
    (f) => (f.text && f.text.trim().length > 0) || (f.urls && f.urls.length > 0)
  );

  for (const pool of textPool) {
    for (const sentence of splitSentences(pool.text)) {
      const sKey = sentence.toLowerCase();
      if (seenSentences.has(sKey)) continue;

      let matchedRule: (typeof CONTEXTUAL_CUE_RULES)[number] | null = null;
      let match: RegExpExecArray | null = null;
      for (const rule of CONTEXTUAL_CUE_RULES) {
        const m = rule.pattern.exec(sentence);
        if (m) {
          matchedRule = rule;
          match = m;
          break;
        }
      }
      if (!matchedRule || !match) continue;
      seenSentences.add(sKey);

      const hypotheses = buildSearchHypotheses(sentence, matchedRule.possible_type);
      if (!hypotheses.length) continue;

      const atMs =
        pool.source_type === 'transcript'
          ? findSegmentTime(input.segments, sentence.slice(0, 48))
          : null;

      // Look for visual OCR evidence near the same timestamp (or any URL/domain frame)
      let visualFrame: DiscoveryFrame | null = null;
      if (ocrClueFrames.length > 0) {
        if (atMs !== null) {
          visualFrame =
            ocrClueFrames.reduce<DiscoveryFrame | null>((best, f) => {
              if (!best) return f;
              return Math.abs(f.at_ms - atMs) < Math.abs(best.at_ms - atMs) ? f : best;
            }, null) || null;
        } else {
          visualFrame = ocrClueFrames.find((f) => (f.urls || []).length > 0) || ocrClueFrames[0];
        }
      }

      const ocrClueText = visualFrame
        ? [visualFrame.text, ...(visualFrame.urls || [])].filter(Boolean).join(' · ').slice(0, 220)
        : null;

      // Derive descriptive candidate label from functional cue without inventing a fake product name
      let candidateName = matchedRule.name_hint;
      if (match[1] && /alternative to/i.test(matchedRule.pattern.source)) {
        candidateName = `Unnamed alternative to ${match[1]}`;
      } else if (/3d\s+environments?/i.test(sentence)) {
        candidateName = 'Unnamed browser 3D environment tool';
      } else if (/this\s+(?:free\s+|new\s+|open[- ]source\s+)?(website|web app|site)/i.test(sentence)) {
        candidateName = 'Unnamed website referenced in reel';
      } else if (/this\s+(?:free\s+|new\s+|open[- ]source\s+)?(tool|app|application|software|platform|library|framework|api)/i.test(sentence)) {
        const noun = match[1]?.toLowerCase() || 'tool';
        candidateName = `Unnamed ${noun} described in reel`;
      }

      const hasVisualMatch = Boolean(ocrClueText && visualFrame);
      const discoveryMethod: DiscoveryType = hasVisualMatch ? 'visual_product_match' : 'contextual_candidate';
      const confidence = hasVisualMatch ? 0.58 : 0.46;

      // Stable per-reel candidate key so retries deduplicate cleanly
      const cHash = crypto.createHash('sha1').update(`${input.shortcode}:${sKey}`).digest('hex').slice(0, 10);
      const canonicalKey = `candidate:${input.shortcode.toLowerCase()}:${cHash}`;

      const evidence: EvidenceDraft[] = [
        {
          source_type: pool.source_type,
          excerpt: sentence.slice(0, 260),
          url: null,
          domain: null,
          at_ms: atMs,
          frame_path: null,
        },
      ];
      if (hasVisualMatch && ocrClueText) {
        evidence.push({
          source_type: 'ocr',
          excerpt: ocrClueText,
          url: (visualFrame?.urls || [])[0] || null,
          domain: null,
          at_ms: visualFrame?.at_ms ?? null,
          frame_path: visualFrame?.frame_path || null,
        });
      }

      mergeEntity(entityMap, {
        canonical_key: canonicalKey,
        name: candidateName,
        category: matchedRule.possible_type,
        entity_type: 'contextual_candidate',
        domain: null,
        canonical_url: null,
        description: `Unverified candidate inferred from functional description: "${sentence.slice(0, 180)}"`,
        discovery_type: discoveryMethod,
        discovery_method: hasVisualMatch ? 'contextual_cue+ocr_frame' : 'contextual_cue',
        confidence,
        is_concept: 0,
        verification_status: 'unverified',
        evidence,
      });

      candidates.push({
        candidate_name: candidateName,
        possible_type: matchedRule.possible_type,
        functionality_description: sentence.slice(0, 320),
        search_hypotheses: hypotheses,
        supporting_transcript: pool.source_type === 'transcript' ? sentence.slice(0, 320) : null,
        supporting_ocr: ocrClueText,
        discovery_method: discoveryMethod,
        confidence,
        identification_status: 'candidate',
        verification_status: 'unverified',
        at_ms: atMs ?? visualFrame?.at_ms ?? null,
        frame_path: visualFrame?.frame_path || null,
        entity_canonical_key: canonicalKey,
      });
    }
  }

  return candidates;
}

export async function runResourceDiscovery(input: DiscoveryInput): Promise<DiscoveryOutput> {
  const t0 = Date.now();
  const warnings: string[] = [];
  const entityMap = new Map<string, EntityDraft>();
  const sourcePages = new Map<string, SourcePageDraft>();
  const inputHash = computeDiscoveryInputHash(input);

  // Stage 2A: Explicit URL & Website Discovery
  extractUrlsWithEvidence(input, entityMap, sourcePages);

  // Stage 2B (Step 1): Deterministic domain dictionary + handles + arXiv + concepts
  const matchedTerms = extractCatalogEntities(input, entityMap);
  extractHandlesAndConcepts(input, entityMap);

  // Stage 2B (Step 2): Local BERT NER augmentation (strictly guarded for precision)
  const nerRes = await augmentWithLocalNer(input, entityMap, matchedTerms, warnings);

  // Stage 2C: Contextual & implicit product candidate discovery (always unverified)
  const candidates = discoverContextualCandidates(input, entityMap);

  // Check if any OCR frames had exact matches for existing entities so we keep frame_path linked
  for (const entity of entityMap.values()) {
    if (entity.is_concept || entity.entity_type === 'contextual_candidate') continue;
    const hit = findFrameMatch(input.ocr_observations, entity.name);
    if (hit && !entity.evidence.some((e) => e.source_type === 'ocr')) {
      entity.evidence.push({
        source_type: 'ocr',
        excerpt: hit.text.slice(0, 260),
        url: null,
        domain: entity.domain,
        at_ms: hit.at_ms,
        frame_path: hit.frame_path,
      });
      if (entity.discovery_type === 'explicit_mention') {
        entity.discovery_type = 'visible_brand';
      }
    }
  }

  const status: ResourceDiscoveryStatus = warnings.length > 0 ? 'partial' : 'completed';

  return {
    status,
    input_hash: inputHash,
    ner_model: NER_MODEL,
    ner_used: nerRes.used,
    ner_duration_ms: nerRes.durationMs,
    duration_ms: Date.now() - t0,
    entities: Array.from(entityMap.values()),
    source_pages: Array.from(sourcePages.values()),
    candidates,
    warnings,
  };
}
