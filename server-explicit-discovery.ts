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

export type ExplicitDiscoveryStatus = 'completed' | 'partial' | 'no_resources' | 'failed';

export type ExplicitResourceType =
  | 'repository'
  | 'website'
  | 'documentation'
  | 'article'
  | 'research'
  | 'package'
  | 'tool'
  | 'software'
  | 'ai_tool'
  | 'framework'
  | 'api'
  | 'company'
  | 'person'
  | 'community'
  | 'standard'
  | 'media';

export type SignalName =
  | 'capture'
  | 'metadata'
  | 'transcript'
  | 'ocr'
  | 'web_content'
  | 'repository'
  | 'document'
  | 'instagram_item'
  | 'understanding';

export interface ExplicitOccurrence {
  signal: SignalName;
  method: string;
  raw_value: string;
  excerpt: string;
  url: string | null;
  link_text: string | null;
  at_ms: number | null;
  frame_filename: string | null;
}

export interface ExplicitResourceDraft {
  canonical_key: string;
  resource_type: ExplicitResourceType;
  display_name: string;
  canonical_url: string | null;
  domain: string | null;
  identifier: string | null;
  extraction_method: string;
  confidence: number;
  primary_signal: SignalName;
  signals: SignalName[];
  occurrence_count: number;
  tracking_params_removed: number;
  status: 'discovered' | 'needs_review';
  occurrences: ExplicitOccurrence[];
}

export interface DiscoverySignalBundle {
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
  meta_canonical_url: string | null;
  transcript: string | null;
  media_segments: [number, number, string][];
  ocr_text: string | null;
  ocr_urls: string[];
  visual_frames: { index: number; frame_filename: string; at_ms: number; ocr_text: string; detected_urls: string[] }[];
  web_title: string | null;
  web_author: string | null;
  web_excerpt: string | null;
  web_clean_text: string | null;
  web_links: { url: string; text?: string; kind?: string }[];
  web_media_refs: { url: string; type?: string; alt?: string | null }[];
  web_social_meta: {
    platform?: string;
    handle?: string | null;
    subreddit?: string | null;
    external_link?: string | null;
  } | null;
  rd_kind: string | null;
  rd_title: string | null;
  rd_description: string | null;
  rd_owner_or_author: string | null;
  rd_canonical_url: string | null;
  rd_clean_text: string | null;
  rd_language: string | null;
  rd_homepage: string | null;
  rd_topics: string[];
  rd_languages: string[];
  rd_manifests: string[];
  rd_dependencies: string[];
  rd_links: { url: string; text?: string; kind?: string }[];
  rd_repo_full_name: string | null;
  ig_author: string | null;
  ig_author_name: string | null;
  ig_caption: string | null;
  ig_transcript: string | null;
  ig_ocr_text: string | null;
  ig_segments: [number, number, string][];
  ig_ocr_observations: { at_ms: number; text?: string; urls?: string[]; frame_path?: string | null }[];
  cu_mentioned_urls: string[];
  cu_code_and_tech: string[];
}

export interface PreviousExplicitDiscovery {
  status: ExplicitDiscoveryStatus;
  input_hash: string | null;
  resource_count: number;
  discovered_at: number | null;
}

export interface ExplicitDiscoveryDiagnostics {
  engine: string;
  deterministic_rules: string[];
  ner_model: string;
  ner_cached: boolean;
  ner_offline_only: boolean;
  transformers_available: boolean;
  external_apis_used: boolean;
  checked_at: number;
}

export interface ExplicitDiscoveryOutput {
  status: ExplicitDiscoveryStatus;
  input_hash: string;
  ner_used: boolean;
  ner_model: string | null;
  resource_count: number;
  occurrence_count: number;
  tracking_stripped_count: number;
  signal_counts: Record<string, number>;
  type_counts: Record<string, number>;
  warnings: string[];
  processing_ms: number;
  discovered_at: number;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  resources: ExplicitResourceDraft[];
}

let cachedNer: any = null;
let nerLoadError: string | null = null;

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_name',
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'igshid', 'igsh', 'mc_cid', 'mc_eid',
  'ref', 'ref_src', 'ref_url', 's', 't', 'si', 'spm', 'feature', 'mkt_tok', 'st', 'via',
]);

// Common file extensions that look like domains when scanned as bare text
const FILE_EXT_TLDS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'rs', 'go', 'java', 'kt', 'cs', 'cpp',
  'c', 'h', 'hpp', 'css', 'scss', 'less', 'html', 'htm', 'xml', 'svg', 'png', 'jpg', 'jpeg',
  'gif', 'webp', 'bmp', 'ico', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv',
  'tsv', 'txt', 'md', 'markdown', 'json', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
  'lock', 'log', 'sql', 'db', 'sqlite', 'sqlite3', 'sh', 'bash', 'zsh', 'bat', 'ps1', 'zip',
  'tar', 'gz', 'tgz', 'rar', '7z', 'mp3', 'wav', 'm4a', 'ogg', 'flac', 'mp4', 'mov', 'avi',
  'mkv', 'webm', 'wasm', 'onnx', 'bin', 'map', 'd', 'php', 'vue', 'svelte', 'astro', 'swift',
]);

const VALID_BARE_TLDS = new Set([
  'com', 'org', 'net', 'io', 'ai', 'dev', 'app', 'co', 'me', 'edu', 'gov', 'gg', 'xyz',
  'so', 'fm', 'ly', 'be', 'tv', 'uk', 'de', 'jp', 'in', 'cloud', 'tech', 'tools', 'info',
  'site', 'build', 'run', 'page', 'link', 'news', 'blog', 'wiki', 'codes', 'studio',
]);

const SHORTENER_DOMAINS = new Set([
  'bit.ly', 't.co', 'tinyurl.com', 'lnkd.in', 'shorturl.at', 'rebrand.ly',
  'is.gd', 'ow.ly', 'buff.ly', 'cutt.ly', 'rb.gy', 'goo.gl', 'youtu.be',
]);

const SOCIAL_DOMAINS = new Set([
  'x.com', 'twitter.com', 'youtube.com', 'youtu.be', 'linkedin.com', 'tiktok.com',
  'threads.net', 'reddit.com', 'discord.gg', 'discord.com', 'facebook.com', 'twitch.tv',
  'instagram.com', 'instagr.am', 'bsky.app', 'mastodon.social', 'news.ycombinator.com',
]);

const REPO_HOST_DOMAINS = new Set([
  'github.com', 'gitlab.com', 'codeberg.org', 'bitbucket.org', 'sr.ht',
]);

const PAPER_DOMAINS = new Set([
  'arxiv.org', 'paperswithcode.com', 'openreview.net', 'doi.org', 'dl.acm.org',
  'ieeexplore.ieee.org', 'nature.com', 'science.org', 'semanticscholar.org',
  'scholar.google.com', 'pubmed.ncbi.nlm.nih.gov', 'huggingface.co',
]);

const PACKAGE_REGISTRY_DOMAINS = new Set([
  'npmjs.com', 'pypi.org', 'crates.io', 'pkg.go.dev', 'rubygems.org', 'packagist.org',
  'nuget.org', 'hub.docker.com',
]);

const ARTICLE_DOMAINS = new Set([
  'medium.com', 'substack.com', 'dev.to', 'hashnode.com', 'wikipedia.org', 'en.wikipedia.org',
  'freecodecamp.org', 'smashingmagazine.com', 'css-tricks.com',
]);

const RESERVED_REPO_OWNERS = new Set([
  'features', 'pricing', 'topics', 'explore', 'about', 'marketplace', 'settings',
  'notifications', 'orgs', 'search', 'sponsors', 'login', 'signup', 'join', 'collections',
  'trending', 'events', 'enterprise', 'security', 'readme', 'customer-stories', 'solutions',
  'user-attachments', 'apps', 'advisories', 'site', 'education', 'partners', 'status',
]);

const RESERVED_REPO_NAMES = new Set([
  'docs', 'doc', 'wiki', 'issues', 'pulls', 'pull', 'actions', 'releases', 'release',
  'blob', 'tree', 'raw', 'archive', 'assets', 'license', 'licence', 'changelog',
  'contributing', 'security', 'code_of_conduct', 'notice', 'copying', 'readme', 'discussions',
  'projects', 'packages', 'commits', 'branches', 'tags', 'graphs', 'pulse', 'network',
]);

const BADGE_IMAGE_HOSTS = new Set([
  'img.shields.io', 'badgen.net', 'badge.fury.io', 'forthebadge.com',
]);

const IGNORED_HOSTS = new Set([
  'localhost', '127.0.0.1', '0.0.0.0', '169.254.169.254', '[::1]', '::1',
]);

const IGNORED_EXACT_HANDLES = new Set([
  'media', 'supports', 'keyframes', 'import', 'layer', 'charset', 'font-face', 'page',
  'param', 'return', 'override', 'deprecated', 'tailwind', 'custom-variant', 'theme',
  'apply', 'config', 'source', 'plugin', 'huggingface', 'types', 'vitejs', 'babel',
]);

const FULL_URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/gi;
const BARE_DOMAIN_RE =
  /(?<![/@\w.])(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.([a-z]{2,12})(?:\/[^\s<>"'`)\]}]*)?/gi;
const MENTION_RE = /(?<![A-Za-z0-9._/@])@([A-Za-z0-9_](?:[A-Za-z0-9_.]{0,28}[A-Za-z0-9_]))/g;
const SUBREDDIT_RE = /(?<![A-Za-z0-9_/])r\/([A-Za-z0-9_]{3,24})\b/g;
const ARXIV_RE = /\barXiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)\b/gi;
const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]{4,80})\b/g;
const RFC_RE = /\bRFC[\s-]?(\d{3,5})\b/gi;
const PKG_INSTALL_RE =
  /\b(?:npm\s+(?:install|i|add)|pnpm\s+add|yarn\s+add|bun\s+add|pip3?\s+install|uv\s+pip\s+install|cargo\s+add|brew\s+install|apt(?:-get)?\s+install)\s+(?:-[A-Za-z-]+\s+)*([@A-Za-z0-9][@A-Za-z0-9._/-]{1,64})/gi;
const TRAILING_PUNCT_RE = /[.,;:!?"'’)\]}]+$/;

interface CatalogEntry {
  name: string;
  aliases?: string[];
  type: ExplicitResourceType;
  domain?: string;
}

const CATALOG: CatalogEntry[] = [
  // AI Tools & Models (longer phrases first)
  { name: 'Claude Code', type: 'ai_tool', domain: 'anthropic.com' },
  { name: 'OpenAI Codex', aliases: ['Codex'], type: 'ai_tool', domain: 'openai.com' },
  { name: 'GitHub Copilot', type: 'ai_tool', domain: 'github.com' },
  { name: 'Transformers.js', aliases: ['@huggingface/transformers'], type: 'framework', domain: 'huggingface.co' },
  { name: 'faster-whisper', type: 'ai_tool', domain: 'github.com' },
  { name: 'Stable Diffusion', type: 'ai_tool' },
  { name: 'DistilBART', aliases: ['distilbart-cnn-6-6'], type: 'ai_tool', domain: 'huggingface.co' },
  { name: 'Open WebUI', type: 'ai_tool' },
  { name: 'LM Studio', type: 'ai_tool', domain: 'lmstudio.ai' },
  { name: 'ChatGPT', type: 'ai_tool', domain: 'chatgpt.com' },
  { name: 'Perplexity', type: 'ai_tool', domain: 'perplexity.ai' },
  { name: 'Midjourney', type: 'ai_tool', domain: 'midjourney.com' },
  { name: 'ComfyUI', type: 'ai_tool' },
  { name: 'LangChain', type: 'framework', domain: 'langchain.com' },
  { name: 'LlamaIndex', type: 'framework', domain: 'llamaindex.ai' },
  { name: 'Ollama', type: 'ai_tool', domain: 'ollama.com' },
  { name: 'Whisper', type: 'ai_tool', domain: 'openai.com' },
  { name: 'Claude', type: 'ai_tool', domain: 'claude.ai' },
  { name: 'Cursor', type: 'ai_tool', domain: 'cursor.com' },
  { name: 'Windsurf', type: 'ai_tool' },
  { name: 'Gemini', type: 'ai_tool', domain: 'gemini.google.com' },

  // Software & Local Tools
  { name: 'Visual Studio Code', aliases: ['VS Code', 'vscode'], type: 'software', domain: 'code.visualstudio.com' },
  { name: 'DaVinci Resolve', type: 'software' },
  { name: 'Home Assistant', type: 'software', domain: 'home-assistant.io' },
  { name: 'Tesseract OCR', aliases: ['Tesseract', 'tesseract.js'], type: 'tool', domain: 'github.com' },
  { name: 'PostgreSQL', aliases: ['Postgres'], type: 'software', domain: 'postgresql.org' },
  { name: 'Hikidashi', type: 'software' },
  { name: 'Obsidian', type: 'software', domain: 'obsidian.md' },
  { name: 'Excalidraw', type: 'software', domain: 'excalidraw.com' },
  { name: 'Blender', type: 'software', domain: 'blender.org' },
  { name: 'Figma', type: 'software', domain: 'figma.com' },
  { name: 'Notion', type: 'software', domain: 'notion.so' },
  { name: 'Linear', type: 'software', domain: 'linear.app' },
  { name: 'Raycast', type: 'software', domain: 'raycast.com' },
  { name: 'Docker', type: 'tool', domain: 'docker.com' },
  { name: 'FFmpeg', type: 'tool', domain: 'ffmpeg.org' },
  { name: 'FFprobe', type: 'tool', domain: 'ffmpeg.org' },
  { name: 'yt-dlp', type: 'tool', domain: 'github.com' },
  { name: 'SQLite', type: 'software', domain: 'sqlite.org' },
  { name: 'Redis', type: 'software', domain: 'redis.io' },
  { name: 'Mealie', type: 'software', domain: 'mealie.io' },
  { name: 'Tandoor', type: 'software' },
  { name: 'Zotero', type: 'software', domain: 'zotero.org' },
  { name: 'Anki', type: 'software', domain: 'apps.ankiweb.net' },
  { name: 'Raindrop.io', aliases: ['Raindrop'], type: 'software', domain: 'raindrop.io' },
  { name: 'Slack', type: 'software', domain: 'slack.com' },
  { name: 'Discord', type: 'software', domain: 'discord.com' },
  { name: 'CapCut', type: 'software', domain: 'capcut.com' },
  { name: 'Canva', type: 'software', domain: 'canva.com' },
  { name: 'n8n', type: 'software', domain: 'n8n.io' },
  { name: 'Git', type: 'tool', domain: 'git-scm.com' },
  { name: 'curl', type: 'tool', domain: 'curl.se' },
  { name: 'Nginx', type: 'software', domain: 'nginx.org' },
  { name: 'Caddy', type: 'software', domain: 'caddyserver.com' },

  // Frameworks, Libraries & Languages
  { name: 'ONNX Runtime', aliases: ['ONNX'], type: 'framework', domain: 'onnxruntime.ai' },
  { name: 'Tailwind CSS', aliases: ['Tailwind'], type: 'framework', domain: 'tailwindcss.com' },
  { name: 'Playwright', type: 'framework', domain: 'playwright.dev' },
  { name: 'TypeScript', type: 'framework', domain: 'typescriptlang.org' },
  { name: 'JavaScript', type: 'framework' },
  { name: 'SvelteKit', type: 'framework', domain: 'svelte.dev' },
  { name: 'Next.js', aliases: ['NextJS'], type: 'framework', domain: 'nextjs.org' },
  { name: 'Node.js', aliases: ['NodeJS'], type: 'framework', domain: 'nodejs.org' },
  { name: 'Express.js', aliases: ['Express'], type: 'framework', domain: 'expressjs.com' },
  { name: 'Three.js', aliases: ['ThreeJS'], type: 'framework', domain: 'threejs.org' },
  { name: 'React Native', type: 'framework', domain: 'reactnative.dev' },
  { name: 'React', aliases: ['React.js'], type: 'framework', domain: 'react.dev' },
  { name: 'Svelte', type: 'framework', domain: 'svelte.dev' },
  { name: 'Vue.js', aliases: ['Vue'], type: 'framework', domain: 'vuejs.org' },
  { name: 'Angular', type: 'framework', domain: 'angular.dev' },
  { name: 'Vite', type: 'framework', domain: 'vite.dev' },
  { name: 'FastAPI', type: 'framework', domain: 'fastapi.tiangolo.com' },
  { name: 'Django', type: 'framework', domain: 'djangoproject.com' },
  { name: 'Flask', type: 'framework', domain: 'flask.palletsprojects.com' },
  { name: 'PyTorch', type: 'framework', domain: 'pytorch.org' },
  { name: 'TensorFlow', type: 'framework', domain: 'tensorflow.org' },
  { name: 'Python', type: 'framework', domain: 'python.org' },
  { name: 'Rust', type: 'framework', domain: 'rust-lang.org' },
  { name: 'Flutter', type: 'framework', domain: 'flutter.dev' },
  { name: 'Tauri', type: 'framework', domain: 'tauri.app' },
  { name: 'Electron', type: 'framework', domain: 'electronjs.org' },
  { name: 'Readability', aliases: ['@mozilla/readability'], type: 'framework', domain: 'github.com' },
  { name: 'JSDOM', type: 'framework', domain: 'github.com' },
  { name: 'Markdown', type: 'standard' },
  { name: 'HTML', type: 'standard' },
  { name: 'CSS', type: 'standard' },
  { name: 'JSON', type: 'standard' },
  { name: 'CSV', type: 'standard' },

  // APIs & Protocols
  { name: 'Model Context Protocol', aliases: ['MCP'], type: 'api' },
  { name: 'WebAssembly', aliases: ['WASM'], type: 'api' },
  { name: 'REST API', aliases: ['RESTful API'], type: 'api' },
  { name: 'GraphQL', type: 'api', domain: 'graphql.org' },
  { name: 'WebGPU', type: 'api' },
  { name: 'WebGL', type: 'api' },
  { name: 'WebSocket', aliases: ['WebSockets'], type: 'api' },
  { name: 'OAuth 2.0', aliases: ['OAuth'], type: 'api' },
  { name: 'OpenAPI', type: 'api', domain: 'openapis.org' },
  { name: 'gRPC', type: 'api', domain: 'grpc.io' },
  { name: 'HTTP', type: 'standard' },
  { name: 'HTTPS', type: 'standard' },

  // Platforms / Websites
  { name: 'Hugging Face', aliases: ['HuggingFace'], type: 'website', domain: 'huggingface.co' },
  { name: 'GitHub', type: 'website', domain: 'github.com' },
  { name: 'GitLab', type: 'website', domain: 'gitlab.com' },
  { name: 'Supabase', type: 'website', domain: 'supabase.com' },
  { name: 'Firebase', type: 'website', domain: 'firebase.google.com' },
  { name: 'Vercel', type: 'website', domain: 'vercel.com' },
  { name: 'Netlify', type: 'website', domain: 'netlify.com' },
  { name: 'Cloudflare', type: 'website', domain: 'cloudflare.com' },
  { name: 'YouTube', type: 'website', domain: 'youtube.com' },
  { name: 'Reddit', type: 'website', domain: 'reddit.com' },
  { name: 'Instagram', type: 'website', domain: 'instagram.com' },
  { name: 'TikTok', type: 'website', domain: 'tiktok.com' },
  { name: 'Spotify', type: 'website', domain: 'spotify.com' },
  { name: 'Wikipedia', type: 'website', domain: 'wikipedia.org' },
  { name: 'Hacker News', type: 'website', domain: 'news.ycombinator.com' },
  { name: 'npmjs', aliases: ['npm'], type: 'website', domain: 'npmjs.com' },
  { name: 'PyPI', type: 'website', domain: 'pypi.org' },

  // Companies
  { name: 'OpenAI', type: 'company', domain: 'openai.com' },
  { name: 'Anthropic', type: 'company', domain: 'anthropic.com' },
  { name: 'Google', type: 'company', domain: 'google.com' },
  { name: 'Microsoft', type: 'company', domain: 'microsoft.com' },
  { name: 'NVIDIA', type: 'company', domain: 'nvidia.com' },
  { name: 'Mozilla', type: 'company', domain: 'mozilla.org' },
  { name: 'Meta', type: 'company', domain: 'meta.com' },
  { name: 'Apple', type: 'company', domain: 'apple.com' },
  { name: 'Amazon', aliases: ['AWS'], type: 'company' },
  { name: 'Mistral', type: 'company' },
  { name: 'DeepSeek', type: 'company' },
  { name: 'Stripe', type: 'company', domain: 'stripe.com' },
];

const OVERLAP_GUARDS: Record<string, RegExp> = {
  Claude: /claude\s+code/i,
  Svelte: /sveltekit/i,
  React: /react\s+native/i,
  Whisper: /faster-whisper/i,
  FFmpeg: /ffprobe/i,
  HTML: /html\d/i,
  Git: /github|gitlab|gitignore/i,
  JavaScript: /javascript:/i,
};

function normalizeKeyPart(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9./:_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function snippetAround(text: string, index: number, length: number, radius = 85): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  let out = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) out = `…${out}`;
  if (end < text.length) out = `${out}…`;
  return out.slice(0, 260);
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function isPrivateOrLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  if (IGNORED_HOSTS.has(h) || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function normalizeExplicitUrl(raw: string): {
  original_url: string;
  normalized_url: string;
  domain: string;
  resource_type: ExplicitResourceType;
  display_name: string;
  canonical_key: string;
  identifier: string | null;
  tracking_removed: number;
  repo_host: string | null;
} | null {
  let cleaned = decodeBasicEntities(String(raw || '').trim()).replace(TRAILING_PUNCT_RE, '');
  if (!cleaned) return null;
  if (/^(?:mailto|tel|javascript|data|vbscript|file|blob):/i.test(cleaned)) return null;
  if (cleaned.startsWith('/') || cleaned.startsWith('#') || cleaned.startsWith('.')) return null;

  // Reject email-like tokens
  const firstSeg = cleaned.replace(/^https?:\/\//i, '').split('/')[0];
  if (firstSeg.includes('@')) return null;

  let candidate = cleaned;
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
  if (parsed.username || parsed.password) return null;

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost || !rawHost.includes('.') || isPrivateOrLoopbackHost(rawHost)) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(rawHost)) return null;

  const domain = rawHost.replace(/^www\./, '');
  if (BADGE_IMAGE_HOSTS.has(domain)) return null;
  const tld = domain.split('.').pop() || '';
  if (!/^https?:\/\//i.test(cleaned)) {
    if (FILE_EXT_TLDS.has(tld) || !VALID_BARE_TLDS.has(tld)) return null;
  } else if (FILE_EXT_TLDS.has(tld) && !domain.includes('/') && !cleaned.includes('://')) {
    return null;
  }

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
  const normalizedUrl = `https://${domain}${pathname === '/' ? '' : pathname}${queryStr ? `?${queryStr}` : ''}`;
  const parts = pathname.split('/').filter(Boolean);

  let resourceType: ExplicitResourceType = 'website';
  let displayName = domain;
  let canonicalKey = `url:${normalizedUrl.toLowerCase()}`;
  let identifier: string | null = null;
  let repoHost: string | null = null;

  if (REPO_HOST_DOMAINS.has(domain)) {
    repoHost = domain;
    if (parts.length >= 2 && !RESERVED_REPO_OWNERS.has(parts[0].toLowerCase())) {
      const repoRaw = parts[1].replace(/\.git$/i, '');
      const repoLow = repoRaw.toLowerCase();
      // Ignore relative doc/asset paths accidentally resolved as owner/file
      const lastDot = repoLow.lastIndexOf('.');
      const repoExt = lastDot > 0 ? repoLow.slice(lastDot + 1) : '';
      if (RESERVED_REPO_NAMES.has(repoLow) || (repoExt && FILE_EXT_TLDS.has(repoExt))) {
        return null;
      }
      const slug = `${parts[0]}/${repoRaw}`;
      resourceType = 'repository';
      displayName = slug;
      identifier = slug;
      canonicalKey = `repo:${domain.split('.')[0]}:${slug.toLowerCase()}`;
    } else if (parts.length >= 2 && parts[0].toLowerCase() === 'user-attachments') {
      return null;
    } else if (parts.length === 1 && !RESERVED_REPO_OWNERS.has(parts[0].toLowerCase())) {
      resourceType = 'person';
      displayName = `${domain}/${parts[0]}`;
      identifier = parts[0];
      canonicalKey = `profile:${domain}:${parts[0].toLowerCase()}`;
    } else {
      resourceType = 'website';
      displayName = domain === 'github.com' ? 'GitHub' : domain === 'gitlab.com' ? 'GitLab' : domain;
      canonicalKey = `entity:${normalizeKeyPart(displayName)}`;
    }
  } else if (PAPER_DOMAINS.has(domain)) {
    if (domain === 'arxiv.org' && parts.length >= 2 && (parts[0] === 'abs' || parts[0] === 'pdf')) {
      const paperId = parts[1].replace(/\.pdf$/i, '');
      resourceType = 'research';
      displayName = `arXiv:${paperId}`;
      identifier = paperId;
      canonicalKey = `research:arxiv:${paperId.toLowerCase()}`;
    } else if (domain === 'doi.org' && parts.length >= 2) {
      const doi = parts.join('/');
      resourceType = 'research';
      displayName = `DOI:${doi}`;
      identifier = doi;
      canonicalKey = `research:doi:${doi.toLowerCase()}`;
    } else if (domain === 'huggingface.co') {
      resourceType = parts.length >= 2 ? 'ai_tool' : 'website';
      displayName = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : 'Hugging Face';
      identifier = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
      canonicalKey = parts.length >= 2 ? `hf:${parts[0].toLowerCase()}/${parts[1].toLowerCase()}` : 'entity:hugging-face';
    } else {
      resourceType = 'research';
      displayName = parts.length ? `${domain}/${parts.slice(0, 2).join('/')}` : domain;
      canonicalKey = `url:${normalizedUrl.toLowerCase()}`;
    }
  } else if (PACKAGE_REGISTRY_DOMAINS.has(domain)) {
    resourceType = 'package';
    if (domain === 'npmjs.com' && parts[0] === 'package' && parts[1]) {
      const pkg = parts[1].startsWith('@') && parts[2] ? `${parts[1]}/${parts[2]}` : parts[1];
      displayName = pkg;
      identifier = pkg;
      canonicalKey = `pkg:${pkg.toLowerCase()}`;
    } else if (domain === 'pypi.org' && parts[0] === 'project' && parts[1]) {
      displayName = parts[1];
      identifier = parts[1];
      canonicalKey = `pkg:${parts[1].toLowerCase()}`;
    } else if (domain === 'crates.io' && parts[0] === 'crates' && parts[1]) {
      displayName = parts[1];
      identifier = parts[1];
      canonicalKey = `pkg:${parts[1].toLowerCase()}`;
    } else {
      displayName = parts.length ? `${domain}/${parts.slice(0, 2).join('/')}` : domain;
    }
  } else if (domain === 'rfc-editor.org' && parts[0] === 'rfc' && parts[1]) {
    const rfcMatch = parts[1].match(/^rfc(\d+)/i);
    if (rfcMatch) {
      resourceType = 'standard';
      displayName = `RFC ${rfcMatch[1]}`;
      identifier = `RFC ${rfcMatch[1]}`;
      canonicalKey = `standard:rfc:${rfcMatch[1]}`;
    }
  } else if (
    domain.startsWith('docs.') ||
    domain.startsWith('developer.') ||
    domain.endsWith('readthedocs.io') ||
    /\/(docs|documentation|reference|wiki|manual)\b/i.test(pathname)
  ) {
    resourceType = 'documentation';
    displayName = `${domain}${pathname === '/' ? '' : pathname}`.slice(0, 90);
  } else if (domain === 'reddit.com' && parts[0] === 'r' && parts[1]) {
    if (parts.length === 2) {
      resourceType = 'community';
      displayName = `r/${parts[1]}`;
      identifier = `r/${parts[1]}`;
      canonicalKey = `community:r/${parts[1].toLowerCase()}`;
    } else {
      resourceType = 'article';
      displayName = `reddit.com/r/${parts[1]}/...`;
    }
  } else if ((domain === 'x.com' || domain === 'twitter.com') && parts[0] && parts[1] === 'status') {
    resourceType = 'article';
    displayName = `x.com/${parts[0]}/status/${parts[2] || ''}`.replace(/\/$/, '');
  } else if (domain === 'youtube.com' || domain === 'youtu.be') {
    resourceType = 'media';
    displayName = parts.length ? `${domain}/${parts.slice(0, 2).join('/')}` : 'YouTube';
    if (domain === 'youtube.com' && queryStr.includes('v=')) {
      const vid = parsed.searchParams.get('v');
      if (vid) {
        displayName = `YouTube video (${vid})`;
        identifier = vid;
        canonicalKey = `media:youtube:${vid}`;
      }
    } else if (domain === 'youtu.be' && parts[0]) {
      displayName = `YouTube video (${parts[0]})`;
      identifier = parts[0];
      canonicalKey = `media:youtube:${parts[0]}`;
    }
  } else if (SHORTENER_DOMAINS.has(domain)) {
    resourceType = 'website';
    displayName = `${domain}${pathname === '/' ? '' : pathname}`.slice(0, 80);
  } else if (SOCIAL_DOMAINS.has(domain)) {
    resourceType = 'website';
    displayName = parts.length ? `${domain}/${parts[0]}` : domain;
  } else if (ARTICLE_DOMAINS.has(domain) || /\/(blog|article|posts?|guide|tutorials?|release)\b/i.test(pathname)) {
    resourceType = 'article';
    displayName = `${domain}${pathname === '/' ? '' : pathname}`.slice(0, 90);
  } else if (/\.(?:png|jpe?g|gif|webp|mp4|webm|mp3|wav)$/i.test(pathname)) {
    resourceType = 'media';
    displayName = `${domain}/${parts[parts.length - 1]}`.slice(0, 90);
  } else {
    resourceType = 'website';
    displayName = parts.length === 0 ? domain : `${domain}${pathname}`.slice(0, 90);
    if (parts.length === 0) {
      canonicalKey = `domain:${domain}`;
    }
  }

  return {
    original_url: cleaned,
    normalized_url: normalizedUrl,
    domain,
    resource_type: resourceType,
    display_name: displayName,
    canonical_key: canonicalKey,
    identifier,
    tracking_removed: trackingRemoved,
    repo_host: repoHost,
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

export function getExplicitDiscoveryDiagnostics(): ExplicitDiscoveryDiagnostics {
  const transformersAvailable = fs.existsSync(path.join(ROOT, 'node_modules', '@huggingface', 'transformers'));
  const nerCached = fs.existsSync(path.join(HF_CACHE_DIR, ...NER_MODEL.split('/')));
  return {
    engine: 'deterministic-rules-v1 + optional-local-bert-ner',
    deterministic_rules: [
      'url_normalization_and_tracking_strip',
      'repository_and_profile_detection',
      'structured_links_and_homepage',
      'package_dependencies_and_install_cmds',
      'arxiv_doi_rfc_identifiers',
      'catalog_exact_phrase_matcher',
      'social_handles_and_subreddits',
    ],
    ner_model: NER_MODEL,
    ner_cached: nerCached,
    ner_offline_only: true,
    transformers_available: transformersAvailable,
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

export function computeExplicitDiscoveryHash(bundle: DiscoverySignalBundle): string {
  const canonical = JSON.stringify({
    v: 1,
    source_id: bundle.source_id,
    normalized_url: bundle.normalized_url || '',
    capture_title: bundle.capture_title || '',
    capture_notes: bundle.capture_notes || '',
    meta_title: bundle.meta_title || '',
    meta_description: bundle.meta_description || '',
    meta_author: bundle.meta_author || '',
    meta_author_url: bundle.meta_author_url || '',
    meta_canonical_url: bundle.meta_canonical_url || '',
    transcript: bundle.transcript || '',
    ocr_text: bundle.ocr_text || '',
    ocr_urls: bundle.ocr_urls || [],
    web_clean_text: bundle.web_clean_text || '',
    web_links: (bundle.web_links || []).map((l) => l.url).slice(0, 120),
    web_social_meta: bundle.web_social_meta || null,
    rd_clean_text: bundle.rd_clean_text || '',
    rd_homepage: bundle.rd_homepage || '',
    rd_repo_full_name: bundle.rd_repo_full_name || '',
    rd_dependencies: bundle.rd_dependencies || [],
    rd_links: (bundle.rd_links || []).map((l) => l.url).slice(0, 120),
    ig_author: bundle.ig_author || '',
    ig_caption: bundle.ig_caption || '',
    ig_transcript: bundle.ig_transcript || '',
    ig_ocr_text: bundle.ig_ocr_text || '',
    cu_mentioned_urls: bundle.cu_mentioned_urls || [],
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

interface TextUnit {
  signal: SignalName;
  text: string;
  at_ms?: number | null;
  frame_filename?: string | null;
  segments?: [number, number, string][];
}

function buildTextUnits(bundle: DiscoverySignalBundle): TextUnit[] {
  const units: TextUnit[] = [];
  if (bundle.capture_title?.trim()) units.push({ signal: 'capture', text: bundle.capture_title.trim() });
  if (bundle.capture_notes?.trim()) units.push({ signal: 'capture', text: bundle.capture_notes.trim() });
  if (bundle.meta_title?.trim()) units.push({ signal: 'metadata', text: bundle.meta_title.trim() });
  if (bundle.meta_description?.trim()) units.push({ signal: 'metadata', text: bundle.meta_description.trim() });

  if (bundle.transcript?.trim()) {
    units.push({
      signal: 'transcript',
      text: bundle.transcript.trim(),
      segments: bundle.media_segments,
    });
  }

  if (bundle.visual_frames && bundle.visual_frames.length > 0) {
    for (const f of bundle.visual_frames) {
      if (f.ocr_text?.trim()) {
        units.push({
          signal: 'ocr',
          text: f.ocr_text.trim(),
          at_ms: f.at_ms,
          frame_filename: f.frame_filename,
        });
      }
    }
  } else if (bundle.ocr_text?.trim()) {
    units.push({ signal: 'ocr', text: bundle.ocr_text.trim() });
  }

  if (bundle.web_title?.trim()) units.push({ signal: 'web_content', text: bundle.web_title.trim() });
  if (bundle.web_clean_text?.trim()) {
    units.push({ signal: 'web_content', text: bundle.web_clean_text.trim().slice(0, 40000) });
  }

  const rdSignal: SignalName = bundle.rd_kind === 'repository' ? 'repository' : 'document';
  if (bundle.rd_title?.trim()) units.push({ signal: rdSignal, text: bundle.rd_title.trim() });
  if (bundle.rd_description?.trim()) units.push({ signal: rdSignal, text: bundle.rd_description.trim() });
  if (bundle.rd_clean_text?.trim()) {
    units.push({ signal: rdSignal, text: bundle.rd_clean_text.trim().slice(0, 40000) });
  }

  if (bundle.ig_caption?.trim()) units.push({ signal: 'instagram_item', text: bundle.ig_caption.trim() });
  if (bundle.ig_transcript?.trim()) {
    units.push({
      signal: 'instagram_item',
      text: bundle.ig_transcript.trim(),
      segments: bundle.ig_segments,
    });
  }
  if (bundle.ig_ocr_observations && bundle.ig_ocr_observations.length > 0) {
    for (const obs of bundle.ig_ocr_observations) {
      if (obs.text?.trim()) {
        units.push({
          signal: 'instagram_item',
          text: obs.text.trim(),
          at_ms: obs.at_ms,
          frame_filename: obs.frame_path ? path.basename(obs.frame_path) : null,
        });
      }
    }
  } else if (bundle.ig_ocr_text?.trim()) {
    units.push({ signal: 'instagram_item', text: bundle.ig_ocr_text.trim() });
  }

  return units;
}

const METHOD_RANK: Record<string, number> = {
  repo_self_identity: 100,
  structured_url: 95,
  explicit_url_regex: 92,
  structured_link_href: 90,
  repo_homepage: 90,
  social_external_link: 90,
  arxiv_identifier: 90,
  doi_identifier: 90,
  rfc_identifier: 88,
  ocr_url_regex: 86,
  manifest_dependency: 84,
  package_install_command: 82,
  metadata_author: 82,
  social_handle_meta: 80,
  subreddit_mention: 80,
  catalog_exact_match: 78,
  handle_mention: 75,
  local_ner_bert: 60,
};

const TYPE_RANK: Record<ExplicitResourceType, number> = {
  repository: 10,
  research: 9,
  standard: 9,
  package: 8,
  documentation: 8,
  ai_tool: 8,
  framework: 7,
  software: 7,
  tool: 7,
  api: 7,
  company: 6,
  person: 6,
  community: 6,
  article: 5,
  media: 4,
  website: 3,
};

function addResourceOccurrence(
  map: Map<string, ExplicitResourceDraft>,
  item: {
    canonical_key: string;
    resource_type: ExplicitResourceType;
    display_name: string;
    canonical_url: string | null;
    domain: string | null;
    identifier: string | null;
    extraction_method: string;
    confidence: number;
    tracking_params_removed: number;
    status?: 'discovered' | 'needs_review';
    occurrence: ExplicitOccurrence;
  }
): void {
  const existing = map.get(item.canonical_key);
  if (!existing) {
    map.set(item.canonical_key, {
      canonical_key: item.canonical_key,
      resource_type: item.resource_type,
      display_name: item.display_name.slice(0, 120),
      canonical_url: item.canonical_url,
      domain: item.domain,
      identifier: item.identifier,
      extraction_method: item.extraction_method,
      confidence: Number(item.confidence.toFixed(3)),
      primary_signal: item.occurrence.signal,
      signals: [item.occurrence.signal],
      occurrence_count: 1,
      tracking_params_removed: item.tracking_params_removed,
      status: item.status || 'discovered',
      occurrences: [item.occurrence],
    });
    return;
  }

  existing.confidence = Math.max(existing.confidence, Number(item.confidence.toFixed(3)));
  existing.tracking_params_removed += item.tracking_params_removed;
  if (!existing.canonical_url && item.canonical_url) existing.canonical_url = item.canonical_url;
  if (!existing.domain && item.domain) existing.domain = item.domain;
  if (!existing.identifier && item.identifier) existing.identifier = item.identifier;
  if ((TYPE_RANK[item.resource_type] || 0) > (TYPE_RANK[existing.resource_type] || 0)) {
    existing.resource_type = item.resource_type;
  }
  if ((METHOD_RANK[item.extraction_method] || 0) > (METHOD_RANK[existing.extraction_method] || 0)) {
    existing.extraction_method = item.extraction_method;
    existing.primary_signal = item.occurrence.signal;
    if (item.display_name && item.display_name.length >= 2) {
      existing.display_name = item.display_name.slice(0, 120);
    }
  }
  if (existing.status === 'needs_review' && item.status !== 'needs_review') {
    existing.status = 'discovered';
  }
  if (!existing.signals.includes(item.occurrence.signal)) {
    existing.signals.push(item.occurrence.signal);
  }

  const occ = item.occurrence;
  const dup = existing.occurrences.some(
    (o) =>
      o.signal === occ.signal &&
      o.method === occ.method &&
      o.raw_value.toLowerCase() === occ.raw_value.toLowerCase() &&
      o.at_ms === occ.at_ms &&
      o.excerpt === occ.excerpt
  );
  if (!dup) {
    existing.occurrence_count += 1;
    if (existing.occurrences.length < 15) {
      existing.occurrences.push(occ);
    }
  }
}

export async function runExplicitResourceDiscovery(
  bundle: DiscoverySignalBundle,
  options: { previous?: PreviousExplicitDiscovery | null; force?: boolean; useLocalNer?: boolean } = {}
): Promise<{ cached: boolean; payload: ExplicitDiscoveryOutput | null }> {
  const t0 = Date.now();
  const nowS = Math.floor(Date.now() / 1000);
  const inputHash = computeExplicitDiscoveryHash(bundle);

  if (
    !options.force &&
    options.previous &&
    options.previous.input_hash === inputHash &&
    (options.previous.status === 'completed' ||
      options.previous.status === 'partial' ||
      options.previous.status === 'no_resources')
  ) {
    return { cached: true, payload: null };
  }

  const warnings: string[] = [];
  const map = new Map<string, ExplicitResourceDraft>();
  const matchedTerms = new Set<string>();
  const textUnits = buildTextUnits(bundle);

  const registerUrl = (
    rawUrl: string,
    signal: SignalName,
    method: string,
    excerpt: string,
    opts?: { confidence?: number; linkText?: string | null; atMs?: number | null; frameFilename?: string | null }
  ) => {
    const norm = normalizeExplicitUrl(rawUrl);
    if (!norm) return;
    addResourceOccurrence(map, {
      canonical_key: norm.canonical_key,
      resource_type: norm.resource_type,
      display_name: opts?.linkText && norm.resource_type === 'documentation'
        ? `${norm.domain} (${opts.linkText.slice(0, 40)})`
        : norm.display_name,
      canonical_url: norm.normalized_url,
      domain: norm.domain,
      identifier: norm.identifier,
      extraction_method: method,
      confidence: opts?.confidence ?? (method === 'ocr_url_regex' ? 0.9 : 0.96),
      tracking_params_removed: norm.tracking_removed,
      occurrence: {
        signal,
        method,
        raw_value: norm.original_url.slice(0, 240),
        excerpt: excerpt.slice(0, 260),
        url: norm.normalized_url,
        link_text: opts?.linkText ? opts.linkText.slice(0, 120) : null,
        at_ms: opts?.atMs ?? null,
        frame_filename: opts?.frameFilename ?? null,
      },
    });
  };

  // 1. Structured URLs directly attached to the source, metadata, repo, social & visual OCR
  if (bundle.normalized_url) {
    registerUrl(bundle.normalized_url, 'capture', 'structured_url', `Captured source URL: ${bundle.original_input}`, {
      confidence: 0.99,
    });
  }
  if (bundle.meta_canonical_url && bundle.meta_canonical_url !== bundle.normalized_url) {
    registerUrl(bundle.meta_canonical_url, 'metadata', 'structured_url', `Canonical metadata URL: ${bundle.meta_canonical_url}`, {
      confidence: 0.97,
    });
  }
  if (bundle.meta_author_url) {
    registerUrl(bundle.meta_author_url, 'metadata', 'structured_url', `Author URL from metadata: ${bundle.meta_author_url}`, {
      confidence: 0.94,
    });
  }

  // Repository self identity & metadata
  if (bundle.rd_kind === 'repository' && bundle.rd_repo_full_name) {
    const repoUrl = bundle.rd_canonical_url || `https://github.com/${bundle.rd_repo_full_name}`;
    const norm = normalizeExplicitUrl(repoUrl);
    if (norm) {
      addResourceOccurrence(map, {
        canonical_key: norm.canonical_key,
        resource_type: 'repository',
        display_name: bundle.rd_repo_full_name,
        canonical_url: norm.normalized_url,
        domain: norm.domain,
        identifier: bundle.rd_repo_full_name,
        extraction_method: 'repo_self_identity',
        confidence: 0.99,
        tracking_params_removed: norm.tracking_removed,
        occurrence: {
          signal: 'repository',
          method: 'repo_self_identity',
          raw_value: bundle.rd_repo_full_name,
          excerpt: bundle.rd_description?.slice(0, 220) || `GitHub repository ${bundle.rd_repo_full_name}`,
          url: norm.normalized_url,
          link_text: bundle.rd_title || bundle.rd_repo_full_name,
          at_ms: null,
          frame_filename: null,
        },
      });
    }
  }
  if (bundle.rd_homepage) {
    registerUrl(bundle.rd_homepage, 'repository', 'repo_homepage', `Repository homepage: ${bundle.rd_homepage}`, {
      confidence: 0.97,
    });
  }

  // Structured dependencies from manifests (Stage 1G)
  for (const dep of bundle.rd_dependencies || []) {
    const cleanDep = String(dep || '').trim();
    if (!cleanDep || cleanDep.length < 2 || cleanDep.length > 80) continue;
    // Skip obviously invalid tokens
    if (!/^[@A-Za-z0-9][@A-Za-z0-9._/-]*$/.test(cleanDep)) continue;
    matchedTerms.add(cleanDep.toLowerCase());
    const signal: SignalName = bundle.rd_kind === 'repository' ? 'repository' : 'document';
    addResourceOccurrence(map, {
      canonical_key: `pkg:${cleanDep.toLowerCase()}`,
      resource_type: 'package',
      display_name: cleanDep,
      canonical_url: null,
      domain: null,
      identifier: cleanDep,
      extraction_method: 'manifest_dependency',
      confidence: 0.95,
      tracking_params_removed: 0,
      occurrence: {
        signal,
        method: 'manifest_dependency',
        raw_value: cleanDep,
        excerpt: `Declared in repository manifest${bundle.rd_manifests?.length ? ` (${bundle.rd_manifests.join(', ')})` : ''}`,
        url: null,
        link_text: null,
        at_ms: null,
        frame_filename: null,
      },
    });
  }

  // Structured links from Stage 1F Web & Social Lab
  for (const l of bundle.web_links || []) {
    if (!l?.url) continue;
    const text = (l.text || '').trim();
    registerUrl(
      l.url,
      'web_content',
      'structured_link_href',
      text ? `Link "${text}" → ${l.url}` : `Extracted link: ${l.url}`,
      { confidence: 0.95, linkText: text || null }
    );
  }
  if (bundle.web_social_meta?.external_link) {
    registerUrl(
      bundle.web_social_meta.external_link,
      'web_content',
      'social_external_link',
      `External link referenced in ${bundle.web_social_meta.platform || 'social post'}: ${bundle.web_social_meta.external_link}`,
      { confidence: 0.96 }
    );
  }

  // Structured links from Stage 1G Repo & Doc Lab
  const rdSig: SignalName = bundle.rd_kind === 'repository' ? 'repository' : 'document';
  for (const l of bundle.rd_links || []) {
    if (!l?.url) continue;
    const text = (l.text || '').trim();
    registerUrl(
      l.url,
      rdSig,
      'structured_link_href',
      text ? `Link "${text}" → ${l.url}` : `Document/README link: ${l.url}`,
      { confidence: 0.95, linkText: text || null }
    );
  }

  // Structured OCR URLs from Visual Lab
  for (const frame of bundle.visual_frames || []) {
    for (const u of frame.detected_urls || []) {
      registerUrl(u, 'ocr', 'ocr_url_regex', `OCR frame ${frame.frame_filename}: ${u}`, {
        confidence: 0.9,
        atMs: frame.at_ms,
        frameFilename: frame.frame_filename,
      });
    }
  }
  if ((!bundle.visual_frames || !bundle.visual_frames.length) && bundle.ocr_urls?.length) {
    for (const u of bundle.ocr_urls) {
      registerUrl(u, 'ocr', 'ocr_url_regex', `OCR detected URL: ${u}`, { confidence: 0.89 });
    }
  }

  // Structured Instagram item OCR URLs
  for (const obs of bundle.ig_ocr_observations || []) {
    for (const u of obs.urls || []) {
      registerUrl(u, 'instagram_item', 'ocr_url_regex', `Instagram frame OCR URL: ${u}`, {
        confidence: 0.9,
        atMs: obs.at_ms,
        frameFilename: obs.frame_path ? path.basename(obs.frame_path) : null,
      });
    }
  }

  // Mentioned URLs carried forward by Stage 1H understanding
  for (const u of bundle.cu_mentioned_urls || []) {
    registerUrl(u, 'understanding', 'structured_url', `URL retained in Content Understanding: ${u}`, {
      confidence: 0.92,
    });
  }

  // Metadata/Social/Instagram explicit authors & handles
  const pushPerson = (rawAuthor: string, signal: SignalName, method: string, excerpt: string, url?: string | null) => {
    const clean = rawAuthor.trim();
    if (!clean || clean.length < 2) return;
    // If author looks like an organization/handle starting with @
    const handleMatch = clean.match(/@([A-Za-z0-9_][A-Za-z0-9_.]{1,29})/);
    const handle = handleMatch ? handleMatch[1].toLowerCase() : null;
    if (handle && IGNORED_EXACT_HANDLES.has(handle)) return;
    const key = handle ? `person:@${handle}` : `person:${normalizeKeyPart(clean)}`;
    const display = handle ? (clean.startsWith('@') ? clean : `${clean}`) : clean;
    addResourceOccurrence(map, {
      canonical_key: key,
      resource_type: 'person',
      display_name: display.slice(0, 80),
      canonical_url: url && normalizeExplicitUrl(url)?.normalized_url ? normalizeExplicitUrl(url)!.normalized_url : null,
      domain: null,
      identifier: handle ? `@${handle}` : clean,
      extraction_method: method,
      confidence: 0.93,
      tracking_params_removed: 0,
      occurrence: {
        signal,
        method,
        raw_value: clean.slice(0, 120),
        excerpt: excerpt.slice(0, 220),
        url: null,
        link_text: null,
        at_ms: null,
        frame_filename: null,
      },
    });
  };

  if (bundle.meta_author?.trim()) {
    pushPerson(
      bundle.meta_author,
      'metadata',
      'metadata_author',
      `Author from Stage 1C metadata: ${bundle.meta_author}`,
      bundle.meta_author_url
    );
  }
  if (bundle.web_social_meta?.handle?.trim()) {
    const h = bundle.web_social_meta.handle.trim().replace(/^@/, '');
    pushPerson(`@${h}`, 'web_content', 'social_handle_meta', `Social author handle (@${h}) from Stage 1F`);
  }
  if (bundle.web_social_meta?.subreddit?.trim()) {
    const sr = bundle.web_social_meta.subreddit.trim().replace(/^r\//i, '');
    addResourceOccurrence(map, {
      canonical_key: `community:r/${sr.toLowerCase()}`,
      resource_type: 'community',
      display_name: `r/${sr}`,
      canonical_url: `https://reddit.com/r/${sr}`,
      domain: 'reddit.com',
      identifier: `r/${sr}`,
      extraction_method: 'subreddit_mention',
      confidence: 0.95,
      tracking_params_removed: 0,
      occurrence: {
        signal: 'web_content',
        method: 'subreddit_mention',
        raw_value: `r/${sr}`,
        excerpt: `Subreddit metadata from Stage 1F: r/${sr}`,
        url: `https://reddit.com/r/${sr}`,
        link_text: null,
        at_ms: null,
        frame_filename: null,
      },
    });
  }
  if (bundle.ig_author?.trim()) {
    const h = bundle.ig_author.trim().replace(/^@/, '');
    const display = bundle.ig_author_name?.trim() ? `${bundle.ig_author_name.trim()} (@${h})` : `@${h}`;
    pushPerson(display, 'instagram_item', 'metadata_author', `Instagram creator from stored item: @${h}`);
  }

  // 2. Scan all text units deterministically
  for (const unit of textUnits) {
    const txt = unit.text;
    const isOcr = unit.signal === 'ocr';

    // 2a. Explicit http/https URLs
    FULL_URL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FULL_URL_RE.exec(txt)) !== null) {
      const atMs = unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, m[0]) : null);
      registerUrl(
        m[0],
        unit.signal,
        isOcr ? 'ocr_url_regex' : 'explicit_url_regex',
        snippetAround(txt, m.index, m[0].length),
        { atMs, frameFilename: unit.frame_filename || null }
      );
    }

    // 2b. Bare domains (strictly filtered against code filenames)
    BARE_DOMAIN_RE.lastIndex = 0;
    while ((m = BARE_DOMAIN_RE.exec(txt)) !== null) {
      const rawHit = m[0];
      const tld = (m[1] || '').toLowerCase();
      if (FILE_EXT_TLDS.has(tld) || !VALID_BARE_TLDS.has(tld)) continue;
      // Avoid matching inside full https:// URLs (already extracted above)
      if (m.index > 0 && /[:/@\w]$/.test(txt[m.index - 1])) continue;
      const before = txt.slice(Math.max(0, m.index - 10), m.index);
      if (/https?:\/\/$/i.test(before)) continue;
      const atMs = unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, rawHit) : null);
      registerUrl(
        rawHit,
        unit.signal,
        isOcr ? 'ocr_url_regex' : 'explicit_url_regex',
        snippetAround(txt, m.index, rawHit.length),
        { confidence: isOcr ? 0.87 : 0.91, atMs, frameFilename: unit.frame_filename || null }
      );
    }

    // 2c. arXiv IDs
    ARXIV_RE.lastIndex = 0;
    while ((m = ARXIV_RE.exec(txt)) !== null) {
      const paperId = m[1];
      const url = `https://arxiv.org/abs/${paperId}`;
      addResourceOccurrence(map, {
        canonical_key: `research:arxiv:${paperId.toLowerCase()}`,
        resource_type: 'research',
        display_name: `arXiv:${paperId}`,
        canonical_url: url,
        domain: 'arxiv.org',
        identifier: paperId,
        extraction_method: 'arxiv_identifier',
        confidence: 0.96,
        tracking_params_removed: 0,
        occurrence: {
          signal: unit.signal,
          method: 'arxiv_identifier',
          raw_value: m[0],
          excerpt: snippetAround(txt, m.index, m[0].length),
          url,
          link_text: null,
          at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, m[0]) : null),
          frame_filename: unit.frame_filename || null,
        },
      });
    }

    // 2d. DOI IDs
    DOI_RE.lastIndex = 0;
    while ((m = DOI_RE.exec(txt)) !== null) {
      const doi = m[1].replace(TRAILING_PUNCT_RE, '');
      const url = `https://doi.org/${doi}`;
      addResourceOccurrence(map, {
        canonical_key: `research:doi:${doi.toLowerCase()}`,
        resource_type: 'research',
        display_name: `DOI:${doi}`,
        canonical_url: url,
        domain: 'doi.org',
        identifier: doi,
        extraction_method: 'doi_identifier',
        confidence: 0.95,
        tracking_params_removed: 0,
        occurrence: {
          signal: unit.signal,
          method: 'doi_identifier',
          raw_value: doi,
          excerpt: snippetAround(txt, m.index, doi.length),
          url,
          link_text: null,
          at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, doi) : null),
          frame_filename: unit.frame_filename || null,
        },
      });
    }

    // 2e. RFC numbers
    RFC_RE.lastIndex = 0;
    while ((m = RFC_RE.exec(txt)) !== null) {
      const num = m[1];
      const url = `https://www.rfc-editor.org/rfc/rfc${num}`;
      addResourceOccurrence(map, {
        canonical_key: `standard:rfc:${num}`,
        resource_type: 'standard',
        display_name: `RFC ${num}`,
        canonical_url: url,
        domain: 'rfc-editor.org',
        identifier: `RFC ${num}`,
        extraction_method: 'rfc_identifier',
        confidence: 0.94,
        tracking_params_removed: 0,
        occurrence: {
          signal: unit.signal,
          method: 'rfc_identifier',
          raw_value: m[0],
          excerpt: snippetAround(txt, m.index, m[0].length),
          url,
          link_text: null,
          at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, m[0]) : null),
          frame_filename: unit.frame_filename || null,
        },
      });
    }

    // 2f. Package install commands
    PKG_INSTALL_RE.lastIndex = 0;
    while ((m = PKG_INSTALL_RE.exec(txt)) !== null) {
      const pkg = (m[1] || '').replace(TRAILING_PUNCT_RE, '').trim();
      if (!pkg || pkg.length < 2 || pkg.startsWith('-') || /^https?:/i.test(pkg)) continue;
      if (/^(?:requirements\.txt|-r|package\.json|\.|\/)$/i.test(pkg)) continue;
      if (pkg.endsWith('.txt') || pkg.endsWith('.toml') || pkg.endsWith('.lock')) continue;
      addResourceOccurrence(map, {
        canonical_key: `pkg:${pkg.toLowerCase()}`,
        resource_type: 'package',
        display_name: pkg,
        canonical_url: null,
        domain: null,
        identifier: pkg,
        extraction_method: 'package_install_command',
        confidence: 0.9,
        tracking_params_removed: 0,
        occurrence: {
          signal: unit.signal,
          method: 'package_install_command',
          raw_value: m[0].slice(0, 120),
          excerpt: snippetAround(txt, m.index, m[0].length),
          url: null,
          link_text: null,
          at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, pkg) : null),
          frame_filename: unit.frame_filename || null,
        },
      });
    }

    // 2g. Subreddit mentions
    SUBREDDIT_RE.lastIndex = 0;
    while ((m = SUBREDDIT_RE.exec(txt)) !== null) {
      const sr = m[1];
      addResourceOccurrence(map, {
        canonical_key: `community:r/${sr.toLowerCase()}`,
        resource_type: 'community',
        display_name: `r/${sr}`,
        canonical_url: `https://reddit.com/r/${sr}`,
        domain: 'reddit.com',
        identifier: `r/${sr}`,
        extraction_method: 'subreddit_mention',
        confidence: 0.92,
        tracking_params_removed: 0,
        occurrence: {
          signal: unit.signal,
          method: 'subreddit_mention',
          raw_value: m[0],
          excerpt: snippetAround(txt, m.index, m[0].length),
          url: `https://reddit.com/r/${sr}`,
          link_text: null,
          at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, m[0]) : null),
          frame_filename: unit.frame_filename || null,
        },
      });
    }

    // 2h. Explicit @handle mentions (excluding CSS decorators, emails, scoped npm packages)
    MENTION_RE.lastIndex = 0;
    while ((m = MENTION_RE.exec(txt)) !== null) {
      const handle = m[1];
      const low = handle.toLowerCase();
      if (IGNORED_EXACT_HANDLES.has(low) || low.length < 2) continue;
      // Exclude scoped npm packages like @types/node or @huggingface/transformers
      if (txt[m.index + m[0].length] === '/') continue;
      // Exclude pure digits
      if (/^\d+$/.test(handle)) continue;
      const before = txt.slice(Math.max(0, m.index - 1), m.index);
      if (before && /[A-Za-z0-9._-]/.test(before)) continue;
      addResourceOccurrence(map, {
        canonical_key: `person:@${low}`,
        resource_type: 'person',
        display_name: `@${handle}`,
        canonical_url: null,
        domain: null,
        identifier: `@${handle}`,
        extraction_method: 'handle_mention',
        confidence: isOcr ? 0.82 : 0.88,
        tracking_params_removed: 0,
        occurrence: {
          signal: unit.signal,
          method: 'handle_mention',
          raw_value: `@${handle}`,
          excerpt: snippetAround(txt, m.index, m[0].length),
          url: null,
          link_text: null,
          at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, m[0]) : null),
          frame_filename: unit.frame_filename || null,
        },
      });
    }

    // 2i. Deterministic domain catalog exact matches
    for (const entry of CATALOG) {
      const terms = [entry.name, ...(entry.aliases || [])];
      const key = `entity:${normalizeKeyPart(entry.name)}`;
      let matched = false;
      for (const term of terms) {
        const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(term)}(?![A-Za-z0-9])`, term.length <= 3 ? 'g' : 'gi');
        let cm: RegExpExecArray | null;
        while ((cm = re.exec(txt)) !== null) {
          const guard = OVERLAP_GUARDS[entry.name];
          if (guard) {
            const around = txt.slice(Math.max(0, cm.index - 10), Math.min(txt.length, cm.index + term.length + 12));
            if (guard.test(around)) continue;
          }
          // For short acronyms (<=3 chars), skip lowercase occurrences except known exact forms
          if (term.length <= 3 && !/^[A-Z0-9]+$/.test(term) && term !== 'n8n' && term !== 'npm' && term !== 'Git') {
            continue;
          }
          matched = true;
          matchedTerms.add(entry.name.toLowerCase());
          matchedTerms.add(term.toLowerCase());
          matchedTerms.add(cm[0].toLowerCase());
          addResourceOccurrence(map, {
            canonical_key: key,
            resource_type: entry.type,
            display_name: entry.name,
            canonical_url: entry.domain ? `https://${entry.domain}` : null,
            domain: entry.domain || null,
            identifier: entry.name,
            extraction_method: 'catalog_exact_match',
            confidence: isOcr ? 0.86 : 0.91,
            tracking_params_removed: 0,
            occurrence: {
              signal: unit.signal,
              method: 'catalog_exact_match',
              raw_value: cm[0],
              excerpt: snippetAround(txt, cm.index, cm[0].length),
              url: null,
              link_text: null,
              at_ms: unit.at_ms ?? (unit.segments ? findSegmentTime(unit.segments, cm[0]) : null),
              frame_filename: unit.frame_filename || null,
            },
          });
          break;
        }
        if (matched) break;
      }
    }
  }

  // 3. Optional local offline BERT NER (strictly cached local model only, no remote downloads)
  let nerUsed = false;
  if (options.useLocalNer !== false && textUnits.length > 0) {
    const ner = await getOfflineNerPipeline();
    if (ner) {
      try {
        nerUsed = true;
        const nerCandidates = textUnits.filter((u) => u.signal !== 'ocr' && u.text.length >= 25).slice(0, 4);
        for (const unit of nerCandidates) {
          const sample = unit.text.slice(0, 1400);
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
            if (group !== 'ORG' && group !== 'PER') continue;
            if (!word || word.length < 3 || word.includes('##') || /^[@#]/.test(word)) continue;
            if (score < (group === 'PER' ? 0.88 : 0.91)) continue;
            if (matchedTerms.has(word.toLowerCase())) continue;
            if (/^(?:the|and|for|http|www|https|com|org|readme|license|status|test|code|data|web|app|tool|json|html|css|http|error|page|node|file|line|api)$/i.test(word)) {
              continue;
            }
            if (
              Array.from(matchedTerms).some(
                (t) => t.includes(' ') && new RegExp(`\\b${escapeRegExp(word.toLowerCase())}\\b`).test(t)
              )
            ) {
              continue;
            }
            const wholeRe = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(word)}(?![A-Za-z0-9])`);
            const wm = wholeRe.exec(sample);
            if (!wm) continue;
            const normKey = normalizeKeyPart(word);
            const prefix = group === 'PER' ? 'person' : 'entity';
            if (
              map.has(`${prefix}:${normKey}`) ||
              map.has(`entity:${normKey}`) ||
              map.has(`person:${normKey}`) ||
              map.has(`person:@${normKey}`) ||
              Array.from(map.values()).some((ex) => ex.display_name.toLowerCase() === word.toLowerCase())
            ) {
              continue;
            }
            addResourceOccurrence(map, {
              canonical_key: `${prefix}:${normKey}`,
              resource_type: group === 'PER' ? 'person' : 'company',
              display_name: word,
              canonical_url: null,
              domain: null,
              identifier: word,
              extraction_method: 'local_ner_bert',
              confidence: Number(Math.min(0.86, score * 0.88).toFixed(3)),
              tracking_params_removed: 0,
              status: 'needs_review',
              occurrence: {
                signal: unit.signal,
                method: 'local_ner_bert',
                raw_value: word,
                excerpt: snippetAround(sample, wm.index, word.length),
                url: null,
                link_text: null,
                at_ms: unit.at_ms ?? null,
                frame_filename: unit.frame_filename || null,
              },
            });
          }
        }
      } catch (err) {
        warnings.push(`Local NER skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // Sort deterministically: highest confidence, then occurrence count, then name
  const resources = Array.from(map.values()).sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    if (b.occurrence_count !== a.occurrence_count) return b.occurrence_count - a.occurrence_count;
    return a.display_name.localeCompare(b.display_name);
  });

  const signalCounts: Record<string, number> = {};
  const typeCounts: Record<string, number> = {};
  let totalOccs = 0;
  let totalTrackingStripped = 0;

  for (const r of resources) {
    typeCounts[r.resource_type] = (typeCounts[r.resource_type] || 0) + 1;
    totalOccs += r.occurrence_count;
    totalTrackingStripped += r.tracking_params_removed;
    for (const s of r.signals) {
      signalCounts[s] = (signalCounts[s] || 0) + 1;
    }
  }

  const status: ExplicitDiscoveryStatus =
    warnings.length > 0 && resources.length > 0
      ? 'partial'
      : resources.length === 0
        ? 'no_resources'
        : 'completed';

  return {
    cached: false,
    payload: {
      status,
      input_hash: inputHash,
      ner_used: nerUsed,
      ner_model: nerUsed ? NER_MODEL : null,
      resource_count: resources.length,
      occurrence_count: totalOccs,
      tracking_stripped_count: totalTrackingStripped,
      signal_counts: signalCounts,
      type_counts: typeCounts,
      warnings,
      processing_ms: Date.now() - t0,
      discovered_at: nowS,
      last_checked_at: nowS,
      last_error: warnings.length > 0 ? warnings.join(' · ').slice(0, 400) : null,
      preserved_previous: false,
      resources,
    },
  };
}
