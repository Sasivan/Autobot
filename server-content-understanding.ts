import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env as hfEnv, pipeline } from '@huggingface/transformers';
import { sanitizeAndNormalizeUrl } from './server-resource-enrichment.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const HF_CACHE_DIR = path.join(MODELS_DIR, 'transformers');
const SUMMARY_MODEL = process.env.HIKIDASHI_NODE_SUMMARY_MODEL?.trim() || 'Xenova/distilbart-cnn-6-6';
const NER_MODEL = process.env.HIKIDASHI_NODE_NER_MODEL?.trim() || 'Xenova/bert-base-NER';

fs.mkdirSync(HF_CACHE_DIR, { recursive: true });
hfEnv.cacheDir = HF_CACHE_DIR;
hfEnv.allowRemoteModels = true;

let cachedSummarizer: any = null;
let summarizerLoadPromise: Promise<any> | null = null;
let cachedNer: any = null;
let nerLoadPromise: Promise<any> | null = null;

// Serialize ONNX Runtime CPU calls so parallel pipelines never double-load or thrash CPU/RAM.
let understandingOnnxChain: Promise<void> = Promise.resolve();

function withUnderstandingOnnxMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = understandingOnnxChain.then(fn, fn);
  understandingOnnxChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function withSoftTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms.`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

async function getSummarizerPipeline(): Promise<any> {
  if (cachedSummarizer) return cachedSummarizer;
  if (!summarizerLoadPromise) {
    summarizerLoadPromise = pipeline('summarization', SUMMARY_MODEL, { dtype: 'q8' })
      .then((m) => {
        cachedSummarizer = m;
        return m;
      })
      .finally(() => {
        summarizerLoadPromise = null;
      });
  }
  return summarizerLoadPromise;
}

async function getNerPipeline(): Promise<any> {
  if (cachedNer) return cachedNer;
  if (!nerLoadPromise) {
    nerLoadPromise = pipeline('token-classification', NER_MODEL, { dtype: 'q8' })
      .then((m) => {
        cachedNer = m;
        return m;
      })
      .finally(() => {
        nerLoadPromise = null;
      });
  }
  return nerLoadPromise;
}

export type UnderstandingStatus = 'completed' | 'partial' | 'insufficient_content' | 'failed';

export interface SignalContribution {
  signal: 'capture' | 'metadata' | 'transcript' | 'ocr' | 'web_content' | 'repository' | 'document' | 'instagram_item';
  chars: number;
  words: number;
  used: boolean;
  note: string | null;
}

export interface TopicScore {
  topic: string;
  score: number;
  matched_terms: string[];
}

export interface KeywordItem {
  term: string;
  score: number;
  count: number;
  is_phrase: boolean;
}

export interface EntityGroup {
  people: string[];
  organizations: string[];
  locations: string[];
  misc: string[];
}

export interface ReadabilityMetrics {
  word_count: number;
  unique_word_ratio: number;
  sentence_count: number;
  avg_sentence_length: number;
  estimated_reading_min: number;
  repetition_detected: boolean;
}

export interface StructuredInsights {
  content_category: string;
  tone: string;
  key_points: string[];
  actionable_items: string[];
  questions_raised: string[];
  mentioned_urls: string[];
  code_and_tech: string[];
  headings_used: string[];
  readability: ReadabilityMetrics;
}

export interface SourceSignalsBundle {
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
  meta_site_name: string | null;
  transcript: string | null;
  ocr_text: string | null;
  ocr_urls: string[];
  web_title: string | null;
  web_excerpt: string | null;
  web_clean_text: string | null;
  web_headings: string[];
  web_links: string[];
  rd_kind: string | null;
  rd_title: string | null;
  rd_description: string | null;
  rd_clean_text: string | null;
  rd_language: string | null;
  rd_topics: string[];
  rd_languages: string[];
  rd_manifests: string[];
  rd_dependencies: string[];
  rd_headings: string[];
  rd_links: string[];
  ig_author: string | null;
  ig_caption: string | null;
  ig_transcript: string | null;
  ig_ocr_text: string | null;
}

export interface PreviousUnderstanding {
  status: UnderstandingStatus;
  input_hash: string | null;
  summary_provider: string | null;
  ner_provider: string | null;
  headline: string | null;
  brief_summary: string | null;
  detailed_summary: string | null;
  topics: TopicScore[];
  keywords: KeywordItem[];
  entities: EntityGroup;
  insights: StructuredInsights;
  signals: SignalContribution[];
  provenance: Record<string, string>;
  total_input_chars: number;
  total_input_words: number;
  processing_ms: number;
  analyzed_at: number | null;
  last_error: string | null;
}

export interface UnderstandingPayload {
  status: UnderstandingStatus;
  input_hash: string;
  summary_provider: string | null;
  ner_provider: string | null;
  headline: string | null;
  brief_summary: string | null;
  detailed_summary: string | null;
  topics_json: TopicScore[];
  keywords_json: KeywordItem[];
  entities_json: EntityGroup;
  insights_json: StructuredInsights;
  signals_json: SignalContribution[];
  provenance_json: Record<string, string>;
  total_input_chars: number;
  total_input_words: number;
  processing_ms: number;
  analyzed_at: number | null;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
}

export interface UnderstandingDiagnostics {
  summary_model: string;
  summary_cached: boolean;
  ner_model: string;
  ner_cached: boolean;
  transformers_available: boolean;
  checked_at: number;
}

const STOPWORDS = new Set([
  'the', 'be', 'to', 'of', 'and', 'a', 'in', 'that', 'have', 'it', 'for', 'not', 'on', 'with',
  'he', 'as', 'you', 'do', 'at', 'this', 'but', 'his', 'by', 'from', 'they', 'we', 'say', 'her',
  'she', 'or', 'an', 'will', 'my', 'one', 'all', 'would', 'there', 'their', 'what', 'so', 'up',
  'out', 'if', 'about', 'who', 'get', 'which', 'go', 'me', 'when', 'make', 'can', 'like', 'time',
  'no', 'just', 'him', 'know', 'take', 'into', 'your', 'good', 'some', 'could', 'them', 'see',
  'other', 'than', 'then', 'now', 'look', 'only', 'come', 'its', 'over', 'think', 'also', 'back',
  'after', 'use', 'two', 'how', 'our', 'work', 'first', 'well', 'way', 'even', 'new', 'want',
  'because', 'any', 'these', 'give', 'most', 'us', 'is', 'are', 'was', 'were', 'been', 'being',
  'has', 'had', 'did', 'does', 'more', 'very', 'much', 'such', 'each', 'many', 'may', 'might',
  'should', 'must', 'here', 'where', 'why', 'both', 'few', 'those', 'same', 'own', 'while',
  'through', 'between', 'under', 'before', 'without', 'within', 'using', 'used', 'uses', 'need',
  'needs', 'still', 'every', 'never', 'always', 'down', 'off', 'let', 'put', 'run', 'set',
  'file', 'page', 'http', 'https', 'www', 'com', 'org', 'net', 'io', 'gonna', 'wanna', 'yeah',
  'don', 'didn', 'isn', 'aren', 'won', 'll', 've', 're', 'im', 'really', 'just', 'thing',
  'things', 'something', 'anything', 'everything', 'nothing', 'lot', 'lots', 'get', 'got',
  'going', 'make', 'making', 'made', 'part', 'keep', 'tell', 'told', 'say', 'said', 'let',
]);

const TOPIC_TAXONOMY: { topic: string; terms: string[] }[] = [
  {
    topic: 'Software & Engineering',
    terms: ['code', 'software', 'api', 'backend', 'frontend', 'docker', 'container', 'cli', 'server', 'database', 'sqlite', 'postgres', 'git', 'github', 'repo', 'repository', 'python', 'typescript', 'javascript', 'svelte', 'react', 'node', 'rust', 'go', 'deploy', 'self-hosted', 'architecture', 'library', 'framework', 'sdk', 'script', 'testing', 'build', 'compile', 'package', 'install'],
  },
  {
    topic: 'AI & Machine Learning',
    terms: ['ai', 'llm', 'model', 'models', 'whisper', 'ocr', 'tesseract', 'embedding', 'embeddings', 'neural', 'transformer', 'transformers', 'nlp', 'asr', 'transcription', 'summarization', 'inference', 'ollama', 'huggingface', 'machine', 'learning', 'vision', 'prompt', 'agent', 'ner', 'rag', 'local'],
  },
  {
    topic: 'Web & Protocols',
    terms: ['http', 'https', 'html', 'css', 'browser', 'url', 'website', 'webpage', 'web', 'rest', 'json', 'header', 'headers', 'proxy', 'client', 'request', 'response', 'status', 'cookie', 'cache', 'dns', 'tls', 'ssl', 'oauth', 'cors', 'endpoint'],
  },
  {
    topic: 'Self-Hosted & Tools',
    terms: ['self-hosted', 'archive', 'vault', 'backup', 'export', 'obsidian', 'mealie', 'tandoor', 'local-first', 'privacy', 'offline', 'homelab', 'tool', 'utility', 'workflow', 'automation', 'sync', 'open-source', 'opensource', 'dashboard'],
  },
  {
    topic: 'Media & Video',
    terms: ['video', 'audio', 'reel', 'reels', 'instagram', 'youtube', 'music', 'song', 'sing', 'lyrics', 'frame', 'frames', 'ffmpeg', 'media', 'podcast', 'stream', 'camera', 'clip', 'caption', 'subtitle', 'transcript'],
  },
  {
    topic: 'Productivity & Knowledge',
    terms: ['notes', 'knowledge', 'bookmark', 'bookmarks', 'search', 'searchable', 'organize', 'saved', 'saves', 'library', 'tag', 'tags', 'collection', 'collections', 'study', 'research', 'summary', 'guide', 'tutorial', 'learn', 'checklist', 'recipe', 'recipes'],
  },
  {
    topic: 'Data & Documents',
    terms: ['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'markdown', 'document', 'documents', 'spreadsheet', 'table', 'schema', 'report', 'metadata', 'extract', 'extraction', 'parser', 'parsing', 'structured', 'analytics', 'dataset'],
  },
  {
    topic: 'Social & Commentary',
    terms: ['reddit', 'twitter', 'post', 'tweet', 'thread', 'comment', 'comments', 'community', 'discussion', 'opinion', 'review', 'follow', 'share', 'viral', 'creator'],
  },
  {
    topic: 'Sports & News',
    terms: ['match', 'game', 'score', 'final', 'goal', 'team', 'league', 'arsenal', 'sunderland', 'football', 'soccer', 'nba', 'nfl', 'sport', 'sports', 'news', 'breaking', 'αρσεναλ', 'σάντερλαντ', 'τελικό'],
  },
  {
    topic: 'Design & Visual',
    terms: ['design', 'ui', 'ux', 'layout', 'color', 'palette', 'typography', 'image', 'photo', 'graphic', 'visual', 'contrast', 'sharpness', 'screenshot', 'interface', 'theme'],
  },
];

const URL_RE = /https?:\/\/[^\s<>'"\)\]]+/gi;
const EMPTY_ENTITIES: EntityGroup = { people: [], organizations: [], locations: [], misc: [] };

export function getUnderstandingDiagnostics(): UnderstandingDiagnostics {
  const transformersAvailable = fs.existsSync(path.join(ROOT, 'node_modules', '@huggingface', 'transformers'));
  const summaryCached = fs.existsSync(path.join(HF_CACHE_DIR, ...SUMMARY_MODEL.split('/')));
  const nerCached = fs.existsSync(path.join(HF_CACHE_DIR, ...NER_MODEL.split('/')));
  return {
    summary_model: SUMMARY_MODEL,
    summary_cached: summaryCached,
    ner_model: NER_MODEL,
    ner_cached: nerCached,
    transformers_available: transformersAvailable,
    checked_at: Math.floor(Date.now() / 1000),
  };
}

function wordCount(text: string): number {
  const m = text.match(/[\p{L}\p{N}_'-]+/gu);
  return m ? m.length : 0;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function cleanOcrNoise(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    const nonSpace = trimmed.replace(/\s+/g, '');
    if (nonSpace.length < 4) continue;
    const alnum = (nonSpace.match(/[\p{L}\p{N}]/gu) || []).length;
    const symbols = (nonSpace.match(/[|=\\\/~^`<>[\]{}_;:"'.,!?*()+-]/g) || []).length;
    const hardSymbols = (nonSpace.match(/[|=\\\/~^`<>[\]{}_]/g) || []).length;
    // Skip obvious OCR symbol-soup lines (e.g. "sy | l= 1 & | | 5% = ar—")
    if (alnum / nonSpace.length < 0.65 || hardSymbols >= 2 || symbols >= 5) continue;
    // Reject fragmented short-token OCR debris (e.g. "ai nt", "ne S v Ey", "Lom E", "1 fi", "B- A |")
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    const realWords = tokens.filter((t) => {
      const stripped = t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      return stripped.length >= 3 && /\p{L}{3,}/u.test(stripped);
    });
    const tinyTokens = tokens.filter((t) => t.replace(/[^\p{L}\p{N}]/gu, '').length <= 2);
    if (realWords.length === 0) continue;
    if (tokens.length >= 2 && tinyTokens.length / tokens.length >= 0.5 && realWords.length < 3) continue;
    kept.push(trimmed);
  }
  return kept.join('\n').trim();
}

function stripInlineMarkdown(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function trimToCompleteSentence(text: string): string {
  const clean = text.trim();
  if (!clean) return clean;
  if (/[.!?]["')\]]*$/.test(clean)) return clean;
  const lastEnd = Math.max(clean.lastIndexOf('. '), clean.lastIndexOf('! '), clean.lastIndexOf('? '), clean.lastIndexOf('.'));
  if (lastEnd >= Math.floor(clean.length * 0.45)) {
    return clean.slice(0, lastEnd + 1).trim();
  }
  return clean;
}

/**
 * Deduplicate repetitive lines/sentences (handles Whisper music-tail loops
 * and boilerplate repeats without inventing or altering original wording).
 */
function deduplicateRepetitiveText(raw: string): { text: string; repetitionDetected: boolean } {
  const normalized = decodeHtmlEntities(raw).replace(/\r\n/g, '\n').trim();
  if (!normalized) return { text: '', repetitionDetected: false };

  // Check sentence/clause repetition
  const parts = normalized
    .split(/(?<=[.!?;\n])\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const seen = new Map<string, number>();
  const kept: string[] = [];
  let dropped = 0;

  for (const part of parts) {
    const key = part.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '').replace(/\s+/g, ' ').trim();
    if (key.length >= 12) {
      const cnt = (seen.get(key) || 0) + 1;
      seen.set(key, cnt);
      if (cnt > 2) {
        dropped += 1;
        continue;
      }
    }
    kept.push(part);
  }

  let result = kept.join(' ').replace(/\s{2,}/g, ' ').trim();

  // Also collapse extreme repeated 3-word phrases inside a single sentence
  let repeatedPhraseFlag = dropped >= 2;
  const words = result.split(/\s+/);
  if (words.length >= 40) {
    const ngramCounts = new Map<string, number>();
    for (let i = 0; i <= words.length - 4; i++) {
      const ng = words.slice(i, i + 4).join(' ').toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '');
      if (ng.length >= 10) {
        const c = (ngramCounts.get(ng) || 0) + 1;
        ngramCounts.set(ng, c);
        if (c >= 6) {
          repeatedPhraseFlag = true;
          break;
        }
      }
    }
    if (repeatedPhraseFlag) {
      // Collapse consecutive repeated windows of 2..6 words
      const outWords: string[] = [];
      for (const w of words) {
        outWords.push(w);
        const n = outWords.length;
        for (let k = 6; k >= 2; k--) {
          if (n >= k * 3) {
            const a = outWords.slice(n - k).join(' ').toLowerCase();
            const b = outWords.slice(n - k * 2, n - k).join(' ').toLowerCase();
            const c = outWords.slice(n - k * 3, n - k * 2).join(' ').toLowerCase();
            if (a === b && b === c) {
              outWords.splice(n - k, k);
              break;
            }
          }
        }
      }
      result = outWords.join(' ');
    }
  }

  return { text: result, repetitionDetected: repeatedPhraseFlag };
}

function extractKeywordsAndPhrases(text: string, boostTerms: string[]): KeywordItem[] {
  const clean = text.replace(URL_RE, ' ');
  const tokens = clean
    .split(/[^\p{L}\p{N}_+#.-]+/gu)
    .map((t) => t.replace(/^[-_.]+|[-_.]+$/g, ''))
    .filter((t) => t.length >= 2 && t.length <= 36);

  const uniCounts = new Map<string, { display: string; count: number; score: number }>();
  const biCounts = new Map<string, { display: string; count: number; score: number }>();
  const boostSet = new Set(boostTerms.map((t) => t.toLowerCase()));

  const goodTokens: string[] = [];
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (/^\d+$/.test(low)) continue;
    if (STOPWORDS.has(low) || low.length < 3) {
      goodTokens.push('');
      continue;
    }
    goodTokens.push(low);
    const cur = uniCounts.get(low);
    if (cur) {
      cur.count += 1;
      cur.score += 1;
    } else {
      uniCounts.set(low, { display: tok.length <= 18 ? tok : low, count: 1, score: boostSet.has(low) ? 3.5 : 1 });
    }
  }

  // Boost terms explicitly found in headings/topics/languages
  for (const bt of boostTerms) {
    const low = bt.toLowerCase().trim();
    if (low.length < 2 || STOPWORDS.has(low)) continue;
    const cur = uniCounts.get(low);
    if (cur) cur.score += 2.5;
    else uniCounts.set(low, { display: bt.trim(), count: 1, score: 2.5 });
  }

  // Bigrams from consecutive non-stopword tokens
  for (let i = 0; i < goodTokens.length - 1; i++) {
    const a = goodTokens[i];
    const b = goodTokens[i + 1];
    if (!a || !b || a === b) continue;
    const phrase = `${a} ${b}`;
    const cur = biCounts.get(phrase);
    if (cur) {
      cur.count += 1;
      cur.score += 1.4;
    } else {
      biCounts.set(phrase, { display: phrase, count: 1, score: 1.4 });
    }
  }

  const combined: KeywordItem[] = [];
  for (const v of uniCounts.values()) {
    combined.push({ term: v.display, score: Math.round(v.score * 10) / 10, count: v.count, is_phrase: false });
  }
  for (const v of biCounts.values()) {
    if (v.count >= 2) {
      combined.push({ term: v.display, score: Math.round(v.score * 10) / 10, count: v.count, is_phrase: true });
    }
  }

  combined.sort((a, b) => b.score - a.score || b.count - a.count || a.term.localeCompare(b.term));
  return combined.slice(0, 18);
}

function classifyTopics(text: string, extraTerms: string[]): TopicScore[] {
  const hayTokens = new Set(
    `${text} ${extraTerms.join(' ')}`
      .toLowerCase()
      .split(/[^\p{L}\p{N}_-]+/gu)
      .filter((t) => t.length >= 2)
  );
  const scores: TopicScore[] = [];
  for (const cat of TOPIC_TAXONOMY) {
    const matched: string[] = [];
    for (const term of cat.terms) {
      if (hayTokens.has(term.toLowerCase())) {
        matched.push(term);
      }
    }
    if (matched.length >= 2 || (matched.length === 1 && text.length < 180)) {
      const score = Math.min(0.99, Math.round((matched.length / Math.max(4, Math.min(7, cat.terms.length / 4))) * 100) / 100);
      scores.push({ topic: cat.topic, score, matched_terms: matched.slice(0, 8) });
    }
  }
  scores.sort((a, b) => b.score - a.score || b.matched_terms.length - a.matched_terms.length);
  return scores.slice(0, 5);
}

function extractKeyPoints(text: string, headings: string[], keywords: KeywordItem[]): string[] {
  const sentences = text
    .replace(/\r\n/g, '\n')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => stripInlineMarkdown(s.replace(/^[-*•\d.)]+\s*/, '').trim()))
    .filter((s) => s.length >= 24 && s.length <= 260 && !/^https?:\/\/\S+$/.test(s));

  const kwSet = new Set(keywords.slice(0, 12).map((k) => k.term.toLowerCase()));
  const scored: { s: string; score: number }[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    const key = s.toLowerCase().slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);

    const tokens = s.toLowerCase().split(/[^\p{L}\p{N}_-]+/gu);
    let hits = 0;
    for (const t of tokens) {
      if (kwSet.has(t)) hits += 1;
    }
    const posBonus = i < 4 ? 1.5 : i < 10 ? 0.6 : 0;
    const lenBonus = s.length >= 50 && s.length <= 180 ? 1.0 : 0.2;
    const score = hits * 1.1 + posBonus + lenBonus;
    scored.push({ s, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const picks = scored.slice(0, 5).map((x) => x.s);

  // If text has very few full sentences, fall back to distinct headings
  if (picks.length < 2 && headings.length > 0) {
    for (const h of headings) {
      const clean = h.trim();
      if (clean.length >= 4 && !picks.includes(clean)) {
        picks.push(clean);
        if (picks.length >= 5) break;
      }
    }
  }
  return picks.slice(0, 6);
}

function extractActionableItems(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n|(?<=[.!?])\s+/);

  for (const raw of lines) {
    const s = stripInlineMarkdown(raw.replace(/^[-*•\d.)]+\s*/, '').trim());
    if (s.length < 8 || s.length > 180) continue;
    const isCmd = /^(?:npm|npx|pip|pip3|uv|docker|git|curl|brew|apt|pnpm|yarn|python|python3|make|cargo)\s+/i.test(s);
    const isAction = /^(?:install|run|clone|open|copy|start|configure|create|export|import|set up|deploy|download|enable|disable|build|use|check|follow|add|paste|visit|search)\b/i.test(s);
    if (isCmd || isAction) {
      const key = s.toLowerCase().slice(0, 60);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(s);
        if (out.length >= 8) break;
      }
    }
  }
  return out;
}

function extractQuestions(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  for (const raw of sentences) {
    const s = raw.trim();
    if (s.endsWith('?') && s.length >= 12 && s.length <= 200) {
      const key = s.toLowerCase().slice(0, 60);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(s);
        if (out.length >= 6) break;
      }
    }
  }
  return out;
}

function inferCategory(bundle: SourceSignalsBundle, totalWords: number): string {
  if (totalWords === 0) return 'insufficient_content';
  if (bundle.source_type === 'repository' || bundle.rd_kind === 'repository') return 'code_repository';
  if (bundle.source_type === 'document' || bundle.rd_kind === 'document') return 'document';
  if (bundle.source_type === 'video' && (bundle.transcript || bundle.ig_transcript)) return 'video_transcript';
  if (bundle.source_type === 'social_post' || bundle.source_type === 'social_profile') return 'social_post';
  if (bundle.source_type === 'article' || bundle.web_headings.length >= 3) return 'article';
  return 'webpage';
}

function inferTone(text: string, actionableCount: number, questionCount: number, category: string): string {
  if (!text.trim()) return 'unknown';
  if (category === 'code_repository') return 'technical';
  if (actionableCount >= 3) return 'instructional';
  if (questionCount >= 2) return 'conversational';
  const low = text.toLowerCase();
  if (/(buy|discount|promo|subscribe|limited time|offer|free trial)/i.test(low)) return 'promotional';
  if (/(api|schema|protocol|docker|database|endpoint|algorithm|server|python|typescript)/i.test(low)) return 'technical';
  return 'informational';
}

function computeReadability(text: string, repetitionDetected: boolean): ReadabilityMetrics {
  const words = text.match(/[\p{L}\p{N}_'-]+/gu) || [];
  const wc = words.length;
  const unique = new Set(words.map((w) => w.toLowerCase())).size;
  const sentences = text.split(/[.!?]+/).map((s) => s.trim()).filter((s) => s.length >= 5);
  const sc = Math.max(wc > 0 ? 1 : 0, sentences.length);
  return {
    word_count: wc,
    unique_word_ratio: wc > 0 ? Math.round((unique / wc) * 100) / 100 : 0,
    sentence_count: sc,
    avg_sentence_length: sc > 0 ? Math.round((wc / sc) * 10) / 10 : 0,
    estimated_reading_min: wc > 0 ? Math.max(1, Math.round(wc / 220)) : 0,
    repetition_detected: repetitionDetected,
  };
}

async function runLocalDistilbart(cleanText: string): Promise<{ ok: boolean; summary: string; error?: string }> {
  try {
    const out: any = await withUnderstandingOnnxMutex<any>(async () => {
      const summarizer = await withSoftTimeout<any>(getSummarizerPipeline(), 25_000, 'DistilBART model load');
      const input = cleanText.slice(0, 3200);
      const wc = wordCount(input);
      const maxTokens = Math.min(140, Math.max(40, Math.round(wc * 0.55)));
      const minTokens = Math.min(30, Math.max(14, Math.floor(maxTokens * 0.3)));
      return withSoftTimeout<any>(
        summarizer(input, {
          max_new_tokens: maxTokens,
          min_new_tokens: minTokens,
          do_sample: false,
        }),
        35_000,
        'DistilBART summarization'
      );
    });
    const rawText = String(Array.isArray(out) ? out[0]?.summary_text : out?.summary_text || '').trim();
    const text = trimToCompleteSentence(decodeHtmlEntities(rawText));
    if (!text) return { ok: false, summary: '', error: 'Empty summary returned by local DistilBART.' };
    return { ok: true, summary: text };
  } catch (err) {
    return { ok: false, summary: '', error: err instanceof Error ? err.message.slice(0, 160) : String(err) };
  }
}

function dedupeEntityList(items: string[]): string[] {
  const sorted = [...new Set(items)].sort((a, b) => a.length - b.length);
  const kept: string[] = [];
  for (const cand of sorted) {
    const low = cand.toLowerCase();
    // Skip noisy single-char tail duplicates like "Pathfinder SportsS" when "Pathfinder Sports" exists
    const isTinySuffixDup = kept.some((k) => {
      const kl = k.toLowerCase();
      return low.startsWith(kl) && low.length - kl.length === 1 && /[a-z]/i.test(low[low.length - 1]);
    });
    if (!isTinySuffixDup) kept.push(cand);
  }
  return kept.slice(0, 15);
}

async function runLocalNer(cleanText: string): Promise<{ ok: boolean; entities: EntityGroup; error?: string }> {
  try {
    const out: any = await withUnderstandingOnnxMutex<any>(async () => {
      const ner = await withSoftTimeout<any>(getNerPipeline(), 20_000, 'NER model load');
      const sample = cleanText.slice(0, 2200);
      return withSoftTimeout<any>(
        ner(sample, { aggregation_strategy: 'simple' }),
        20_000,
        'NER inference'
      );
    });
    const rows = Array.isArray(out) ? out : [];
    const sets = {
      people: new Set<string>(),
      organizations: new Set<string>(),
      locations: new Set<string>(),
      misc: new Set<string>(),
    };
    for (const r of rows) {
      const score = Number(r?.score ?? 0);
      const grp = String(r?.entity_group || r?.entity || '').toUpperCase();
      const rawWord = String(r?.word || '').replace(/^##/, '').replace(/\s+/g, ' ').trim();
      if (score < 0.72 || rawWord.length < 2 || rawWord.length > 60) continue;
      if (/^[\W_]+$/.test(rawWord)) continue;
      // Drop obvious truncated trailing-single-letter artifacts like "Gemini C"
      if (/\s[A-Za-z]$/.test(rawWord)) continue;
      if (grp.includes('PER')) sets.people.add(rawWord);
      else if (grp.includes('ORG')) sets.organizations.add(rawWord);
      else if (grp.includes('LOC')) sets.locations.add(rawWord);
      else if (grp.includes('MISC')) sets.misc.add(rawWord);
    }
    return {
      ok: true,
      entities: {
        people: dedupeEntityList([...sets.people]),
        organizations: dedupeEntityList([...sets.organizations]),
        locations: dedupeEntityList([...sets.locations]),
        misc: dedupeEntityList([...sets.misc]),
      },
    };
  } catch (err) {
    return { ok: false, entities: EMPTY_ENTITIES, error: err instanceof Error ? err.message.slice(0, 160) : String(err) };
  }
}

function buildSignals(bundle: SourceSignalsBundle): {
  signals: SignalContribution[];
  unifiedText: string;
  primaryTitle: string | null;
  headings: string[];
  urls: string[];
  techTerms: string[];
  hash: string;
} {
  const signals: SignalContribution[] = [];
  const textChunks: string[] = [];
  const headings: string[] = [];
  const urls = new Set<string>();
  const techTerms = new Set<string>();

  const pushUrl = (raw: string | null | undefined) => {
    const u = sanitizeAndNormalizeUrl(raw || undefined);
    if (u && urls.size < 40) urls.add(u);
  };

  // Capture
  const capText = [bundle.capture_title, bundle.capture_notes].filter((s) => s && s.trim()).join(' — ');
  signals.push({
    signal: 'capture',
    chars: capText.length,
    words: wordCount(capText),
    used: capText.length > 0,
    note: bundle.capture_original_filename || null,
  });

  // Metadata
  const metaText = [bundle.meta_title, bundle.meta_description].filter((s) => s && s.trim()).join('. ');
  signals.push({
    signal: 'metadata',
    chars: metaText.length,
    words: wordCount(metaText),
    used: metaText.length > 0,
    note: bundle.meta_site_name || null,
  });
  if (metaText.trim()) textChunks.push(metaText.trim());

  // Transcript (Stage 1D or linked item)
  const trRaw = (bundle.transcript || bundle.ig_transcript || '').trim();
  signals.push({
    signal: 'transcript',
    chars: trRaw.length,
    words: wordCount(trRaw),
    used: trRaw.length > 0,
    note: trRaw ? (bundle.transcript ? 'Stage 1D media_analysis' : 'Linked reel item') : null,
  });
  if (trRaw) textChunks.push(trRaw);

  // OCR (Stage 1E or linked item) — filter symbol-soup lines before fusion
  const ocrRaw = (bundle.ocr_text || bundle.ig_ocr_text || '').trim();
  const ocrClean = ocrRaw ? cleanOcrNoise(ocrRaw) : '';
  signals.push({
    signal: 'ocr',
    chars: ocrRaw.length,
    words: wordCount(ocrRaw),
    used: ocrClean.length > 0,
    note: ocrRaw
      ? ocrClean.length > 0
        ? (bundle.ocr_text ? 'Stage 1E visual_analysis' : 'Linked reel item')
        : 'Filtered noisy OCR lines'
      : null,
  });
  if (ocrClean) textChunks.push(ocrClean);
  for (const u of bundle.ocr_urls || []) pushUrl(u);

  // Web & Social (Stage 1F)
  const webRaw = (bundle.web_clean_text || bundle.web_excerpt || '').trim();
  signals.push({
    signal: 'web_content',
    chars: webRaw.length,
    words: wordCount(webRaw),
    used: webRaw.length > 0,
    note: bundle.web_headings.length > 0 ? `${bundle.web_headings.length} headings` : null,
  });
  if (webRaw) textChunks.push(webRaw);
  for (const h of bundle.web_headings || []) headings.push(h);
  for (const u of bundle.web_links || []) pushUrl(u);

  // Repository or Document (Stage 1G)
  const rdRaw = [bundle.rd_description, bundle.rd_clean_text].filter((s) => s && s.trim()).join('\n\n').trim();
  if (bundle.rd_kind === 'repository') {
    signals.push({
      signal: 'repository',
      chars: rdRaw.length,
      words: wordCount(rdRaw),
      used: rdRaw.length > 0,
      note: bundle.rd_language ? `${bundle.rd_language} · ${bundle.rd_languages.length} langs` : null,
    });
    if (rdRaw) textChunks.push(rdRaw);
    for (const h of bundle.rd_headings || []) headings.push(h);
    for (const u of bundle.rd_links || []) pushUrl(u);
    if (bundle.rd_language) techTerms.add(bundle.rd_language);
    for (const l of bundle.rd_languages || []) techTerms.add(l);
    for (const t of bundle.rd_topics || []) techTerms.add(t);
    for (const d of bundle.rd_dependencies || []) techTerms.add(d);
    for (const m of bundle.rd_manifests || []) techTerms.add(m);
  } else {
    signals.push({
      signal: 'document',
      chars: rdRaw.length,
      words: wordCount(rdRaw),
      used: rdRaw.length > 0,
      note: bundle.rd_headings.length > 0 ? `${bundle.rd_headings.length} headings` : null,
    });
    if (rdRaw) textChunks.push(rdRaw);
    for (const h of bundle.rd_headings || []) headings.push(h);
    for (const u of bundle.rd_links || []) pushUrl(u);
  }

  // Linked Instagram caption
  const igCap = (bundle.ig_caption || '').trim();
  signals.push({
    signal: 'instagram_item',
    chars: igCap.length,
    words: wordCount(igCap),
    used: igCap.length > 0,
    note: bundle.ig_author ? `@${bundle.ig_author}` : null,
  });
  if (igCap) textChunks.push(igCap);

  // Deduplicate identical chunks (e.g. metadata title/description mirroring document body)
  const normKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const dedupChunks: string[] = [];
  const chunkNorms = new Set<string>();
  for (const raw of textChunks) {
    const cleaned = decodeHtmlEntities(raw).trim();
    if (!cleaned) continue;
    const nk = normKey(cleaned);
    if (!nk) continue;
    if (chunkNorms.has(nk)) continue;
    chunkNorms.add(nk);
    dedupChunks.push(cleaned);
  }
  // If metadata chunk is fully contained inside a longer body chunk, drop the shorter duplicate
  const filteredChunks = dedupChunks.filter((c, i) => {
    const nk = normKey(c);
    if (i === 0 && dedupChunks.length > 1 && nk.length <= 240) {
      return !dedupChunks.slice(1).some((other) => normKey(other).includes(nk));
    }
    return true;
  });
  const unifiedText = filteredChunks.join('\n\n').trim();
  for (const m of unifiedText.match(URL_RE) || []) pushUrl(m.replace(/[.,;:!?]+$/, ''));

  const primaryTitle =
    bundle.rd_title ||
    bundle.web_title ||
    bundle.meta_title ||
    bundle.capture_title ||
    bundle.capture_original_filename ||
    bundle.normalized_url ||
    bundle.original_input ||
    null;

  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ t: primaryTitle, u: unifiedText.slice(0, 20000), h: headings.slice(0, 30), tech: [...techTerms].sort() }))
    .digest('hex')
    .slice(0, 24);

  return {
    signals,
    unifiedText,
    primaryTitle,
    headings: headings.slice(0, 25),
    urls: [...urls].slice(0, 40),
    techTerms: [...techTerms].slice(0, 30),
    hash,
  };
}

export async function analyzeContentUnderstanding(
  bundle: SourceSignalsBundle,
  options: { previous?: PreviousUnderstanding | null; force?: boolean } = {}
): Promise<{ cached: boolean; payload: UnderstandingPayload }> {
  const t0 = Date.now();
  const checkedAt = Math.floor(Date.now() / 1000);
  const previous = options.previous || null;
  const built = buildSignals(bundle);

  // Return cached result when input_hash matches and not forced
  if (
    !options.force &&
    previous &&
    previous.input_hash === built.hash &&
    (previous.status === 'completed' || previous.status === 'partial' || previous.status === 'insufficient_content')
  ) {
    return {
      cached: true,
      payload: {
        status: previous.status,
        input_hash: built.hash,
        summary_provider: previous.summary_provider,
        ner_provider: previous.ner_provider,
        headline: previous.headline,
        brief_summary: previous.brief_summary,
        detailed_summary: previous.detailed_summary,
        topics_json: previous.topics,
        keywords_json: previous.keywords,
        entities_json: previous.entities,
        insights_json: previous.insights,
        signals_json: previous.signals,
        provenance_json: previous.provenance,
        total_input_chars: previous.total_input_chars,
        total_input_words: previous.total_input_words,
        processing_ms: previous.processing_ms,
        analyzed_at: previous.analyzed_at,
        last_checked_at: checkedAt,
        last_error: previous.last_error,
        preserved_previous: false,
      },
    };
  }

  const deduped = deduplicateRepetitiveText(built.unifiedText);
  const cleanForAnalysis = deduped.text;
  const totalChars = built.unifiedText.length;
  const totalWords = wordCount(cleanForAnalysis);

  // Handle sources with zero usable extracted text honestly (no hallucination!)
  if (totalWords < 3) {
    return {
      cached: false,
      payload: {
        status: 'insufficient_content',
        input_hash: built.hash,
        summary_provider: null,
        ner_provider: null,
        headline: built.primaryTitle,
        brief_summary: null,
        detailed_summary: null,
        topics_json: [],
        keywords_json: [],
        entities_json: EMPTY_ENTITIES,
        insights_json: {
          content_category: 'insufficient_content',
          tone: 'unknown',
          key_points: [],
          actionable_items: [],
          questions_raised: [],
          mentioned_urls: built.urls,
          code_and_tech: built.techTerms,
          headings_used: built.headings,
          readability: computeReadability('', false),
        },
        signals_json: built.signals,
        provenance_json: { status: 'no_extracted_text_available' },
        total_input_chars: totalChars,
        total_input_words: totalWords,
        processing_ms: Date.now() - t0,
        analyzed_at: checkedAt,
        last_checked_at: checkedAt,
        last_error: 'No accessible extracted text, transcript, OCR, or document content is available yet for this source.',
        preserved_previous: false,
      },
    };
  }

  const boostTerms = [
    ...built.techTerms,
    ...built.headings.flatMap((h) => h.split(/[^\p{L}\p{N}_-]+/gu)).filter((t) => t.length >= 3),
  ];
  const keywords = extractKeywordsAndPhrases(cleanForAnalysis, boostTerms);
  const topics = classifyTopics(cleanForAnalysis, boostTerms);
  const keyPoints = extractKeyPoints(cleanForAnalysis, built.headings, keywords);
  const actionable = extractActionableItems(built.unifiedText);
  const questions = extractQuestions(built.unifiedText);
  const category = inferCategory(bundle, totalWords);
  const tone = inferTone(cleanForAnalysis, actionable.length, questions.length, category);
  const readability = computeReadability(cleanForAnalysis, deduped.repetitionDetected);

  const provenance: Record<string, string> = {
    keywords: 'local_tf_bigram_extractor',
    topics: 'local_taxonomy_matcher',
    key_points: 'local_sentence_ranker',
    actionable_items: 'local_command_action_rules',
    readability: 'local_readability_metrics',
  };

  // Summarization: use local cached DistilBART on meaningful text (>= 45 words, non-degenerate),
  // otherwise honest verbatim / extractive summary to prevent hallucination.
  let briefSummary: string;
  let detailedSummary: string;
  let summaryProvider: string;
  const warnings: string[] = [];

  if (totalWords < 45) {
    briefSummary = cleanForAnalysis.slice(0, 320);
    detailedSummary = cleanForAnalysis;
    summaryProvider = `local-verbatim (under 45 words; ${SUMMARY_MODEL} skipped)`;
    provenance.summary = 'local_verbatim';
  } else if (deduped.repetitionDetected && readability.unique_word_ratio < 0.25) {
    // Heavily repetitive audio transcript (e.g. music lyrics or repeated ASR chorus loop).
    // Build a clean, honest summary using real metadata title + non-repetitive deduplicated excerpts
    // instead of leaking repeated phrases or raw ASR noise into the headline summary.
    const cleanSentences = keyPoints.filter((kp) => {
      const words = kp.split(/\s+/).filter(Boolean);
      if (words.length < 4) return false;
      const uniq = new Set(words.map((w) => w.toLowerCase())).size;
      return uniq / words.length >= 0.45;
    });
    const uniqueWordsSample = [...new Set(
      (cleanForAnalysis.match(/[\p{L}][\p{L}'-]{2,}/gu) || []).map((w) => w.toLowerCase())
    )].slice(0, 14);
    const metaLabel = (bundle.meta_title || built.primaryTitle || '').trim();
    const authorLabel = (bundle.meta_author || '').trim();
    const cleanLead = metaLabel
      ? `${metaLabel}${authorLabel && !metaLabel.toLowerCase().includes(authorLabel.toLowerCase()) ? ` by ${authorLabel}` : ''}`
      : '';
    const firstClean = cleanSentences[0] && cleanSentences[0].length <= 220 ? cleanSentences[0] : '';
    const transcriptWords = wordCount(bundle.transcript || bundle.ig_transcript || '');
    const repetitionNote = transcriptWords > 0
      ? `Transcript (${transcriptWords} words) contains high lyric/phrase repetition (unique ratio ${readability.unique_word_ratio}); neural summarization was skipped to prevent drift.`
      : `Extracted content (${totalWords} words) contains high boilerplate/phrase repetition (unique ratio ${readability.unique_word_ratio}); neural summarization was skipped to prevent drift.`;

    if (cleanLead) {
      briefSummary = firstClean && !firstClean.toLowerCase().includes(cleanLead.toLowerCase()) && firstClean.length <= 160
        ? `${cleanLead}. ${repetitionNote} Distinct lines include: "${firstClean}"`
        : `${cleanLead}. ${repetitionNote}`;
    } else if (firstClean) {
      briefSummary = `${firstClean}. ${repetitionNote}`;
    } else {
      briefSummary = `${repetitionNote} Distinct terms: ${uniqueWordsSample.join(', ')}.`;
    }
    detailedSummary = [
      cleanLead ? `Title: ${cleanLead}` : '',
      repetitionNote,
      cleanSentences.length > 0 ? `Representative deduplicated excerpts:\n${cleanSentences.slice(0, 3).map((s) => `• ${s}`).join('\n')}` : '',
      uniqueWordsSample.length > 0 ? `Distinct vocabulary sample: ${uniqueWordsSample.join(', ')}` : '',
    ].filter(Boolean).join('\n\n');
    summaryProvider = 'local-extractive (deduplicated; high repetition)';
    provenance.summary = 'local_extractive_dedup';
  } else {
    const sumRes = await runLocalDistilbart(cleanForAnalysis);
    if (sumRes.ok) {
      briefSummary = sumRes.summary;
      detailedSummary = keyPoints.length > 0
        ? `${sumRes.summary}\n\nKey highlights:\n${keyPoints.slice(0, 4).map((p) => `• ${p}`).join('\n')}`
        : sumRes.summary;
      summaryProvider = `transformers.js (${SUMMARY_MODEL})`;
      provenance.summary = `transformers.js:${SUMMARY_MODEL}`;
    } else {
      briefSummary = keyPoints[0] || cleanForAnalysis.slice(0, 320);
      detailedSummary = keyPoints.join(' ') || cleanForAnalysis.slice(0, 800);
      summaryProvider = 'local-extractive (model fallback)';
      provenance.summary = 'local_extractive_fallback';
      if (sumRes.error) warnings.push(`DistilBART fallback: ${sumRes.error}`);
    }
  }

  // Named Entity Recognition using local cached bert-base-NER
  let entities = EMPTY_ENTITIES;
  let nerProvider: string | null = null;
  if (totalWords >= 8) {
    const nerRes = await runLocalNer(cleanForAnalysis);
    if (nerRes.ok) {
      entities = nerRes.entities;
      nerProvider = `transformers.js (${NER_MODEL})`;
      provenance.entities = `transformers.js:${NER_MODEL}`;
    } else if (nerRes.error) {
      warnings.push(`NER skipped: ${nerRes.error}`);
    }
  } else {
    nerProvider = `skipped (under 8 words)`;
  }

  const status: UnderstandingStatus = warnings.length > 0 && !summaryProvider.includes('transformers.js')
    ? 'partial'
    : 'completed';

  return {
    cached: false,
    payload: {
      status,
      input_hash: built.hash,
      summary_provider: summaryProvider,
      ner_provider: nerProvider,
      headline: built.primaryTitle,
      brief_summary: briefSummary,
      detailed_summary: detailedSummary,
      topics_json: topics,
      keywords_json: keywords,
      entities_json: entities,
      insights_json: {
        content_category: category,
        tone,
        key_points: keyPoints,
        actionable_items: actionable,
        questions_raised: questions,
        mentioned_urls: built.urls,
        code_and_tech: built.techTerms,
        headings_used: built.headings,
        readability,
      },
      signals_json: built.signals,
      provenance_json: provenance,
      total_input_chars: totalChars,
      total_input_words: totalWords,
      processing_ms: Date.now() - t0,
      analyzed_at: checkedAt,
      last_checked_at: checkedAt,
      last_error: warnings.length > 0 ? warnings.join(' · ') : null,
      preserved_previous: false,
    },
  };
}
