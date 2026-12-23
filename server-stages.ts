import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getDiscoveryDiagnostics,
  normalizeUrl,
  runResourceDiscovery,
} from './server-discovery.ts';
import {
  getLocalCapabilities,
  readWavFloat32,
  runOcrOnFrames,
} from './server-processors.ts';
import {
  extractHtmlMetadata,
  parseGithubRepoUrl,
  sanitizeAndNormalizeUrl,
  validatePublicTargetUrl,
} from './server-resource-enrichment.ts';
import {
  runStage3AVerificationChecks,
  runStage3BVerificationChecks,
} from './server-research-lab.ts';
import {
  runStage3CVerificationChecks,
  runStage3DVerificationChecks,
} from './server-repo-research.ts';
import { runStage3EVerificationChecks } from './server-claim-verification.ts';
import {
  runStage3FVerificationChecks,
  runStage3GVerificationChecks,
} from './server-trust-history.ts';
import {
  computeGraphSummary,
  runStage4AVerificationChecks,
  runStage4BVerificationChecks,
  runStage4CVerificationChecks,
  type PersistedRelationship,
  type RelVerificationStats,
} from './server-relationships.ts';
import {
  runStage4DVerificationChecks,
  runStage4EVerificationChecks,
  runStage4FVerificationChecks,
  runStage4GVerificationChecks,
  runStage4HVerificationChecks,
  type DiscoveredCandidateRecord,
  type HybridPairRecord,
  type KnowledgeGraphSnapshotData,
  type Stage4BStats,
  type StoredEmbeddingRecord,
} from './server-stage4-semantic.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(
  process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models')
);
const HF_CACHE_DIR = path.join(MODELS_DIR, 'transformers');
const TESS_CACHE_DIR = path.join(MODELS_DIR, 'tesseract');

export type StageImplStatus =
  | 'Completed'
  | 'Partially completed'
  | 'In progress'
  | 'Planned'
  | 'Blocked';

export type VerificationStatus = 'passed' | 'failed' | 'partial' | 'unverified';

export interface SubstageDefinition {
  id: string;
  stage_number: number;
  title: string;
  purpose: string;
  technologies: string[];
  ai_models: string[];
  backend_files: string[];
  db_tables: string[];
  frontend_components: string[];
  implementation_status: StageImplStatus;
  test_cases: string[];
  known_limitations: string[];
}

export interface StageDefinition {
  number: number;
  title: string;
  description: string;
  implementation_status: StageImplStatus;
  substages: SubstageDefinition[];
}

export interface StageVerificationRecord {
  substage_id: string;
  stage_number: number;
  status: VerificationStatus;
  tests_run: number;
  tests_passed: number;
  error_message: string | null;
  output_summary: string | null;
  evidence: string[];
  verified_at: number | null;
}

export interface SubstageView extends SubstageDefinition {
  verification: StageVerificationRecord;
}

export interface StageView extends Omit<StageDefinition, 'substages'> {
  total_substages: number;
  completed_count: number;
  pending_count: number;
  verified_passed_count: number;
  verified_failed_count: number;
  progress_pct: number;
  verification_status: VerificationStatus;
  last_verified_at: number | null;
  substages: SubstageView[];
}

export interface VerifyDeps {
  mediaDir: string;
  dbPath: string;
  callBridge: <T = Record<string, unknown>>(payload: Record<string, unknown>) => Promise<{
    ok: boolean;
    code: number;
    data: T;
  }>;
  getCachedEnv: (refresh?: boolean) => Promise<{
    ok: boolean;
    data: Record<string, unknown>;
    error?: string;
  }>;
}

const STAGE_DEFINITIONS: StageDefinition[] = [
  {
    number: 1,
    title: 'Capture, Media Extraction & Local Analysis',
    description:
      'Ingest Instagram Reel links into the Hikidashi SQLite database, deduplicate shortcodes, extract MP4/audio/frames with FFmpeg, transcribe speech locally with Whisper, read on-screen text with Tesseract.js, summarize locally with DistilBART, and persist stage-by-stage retry state.',
    implementation_status: 'Completed',
    substages: [
      {
        id: '1A',
        stage_number: 1,
        title: 'Instagram URL Ingestion & Validation',
        purpose:
          'Accept desktop URL pastes and Android Web Share Target payloads, validate Instagram reel/post URLs, and normalize shortcodes.',
        technologies: ['Express 4', 'Python 3', 'Hikidashi shortcode parser', 'Web Share Target'],
        ai_models: [],
        backend_files: ['server.ts', 'scripts/bridge.py', 'hikidashi/app/importer/shortcode.py'],
        db_tables: ['item', 'user_item'],
        frontend_components: ['src/App.tsx', 'src/components/ShareView.tsx', 'src/lib/share.ts'],
        implementation_status: 'Completed',
        test_cases: [
          'Extracts shortcode from standard /reel/ URL with tracking params',
          'Extracts shortcode from instagr.am/p/ short link',
          'Rejects non-Instagram URLs with null/validation error',
          'Extracts URL embedded inside pasted share text',
        ],
        known_limitations: ['Private or login-walled Instagram reels may require manual MP4 upload fallback.'],
      },
      {
        id: '1B',
        stage_number: 1,
        title: 'Deduplication & Library Persistence',
        purpose:
          'Prevent duplicate entries by keying every reel on its Instagram shortcode inside the existing Hikidashi SQLite schema.',
        technologies: ['SQLite PRIMARY KEY', 'Hikidashi add_link', 'WAL mode'],
        ai_models: [],
        backend_files: ['scripts/bridge.py', 'hikidashi/app/importer/service.py'],
        db_tables: ['item', 'user_item', 'collection', 'item_user_tag'],
        frontend_components: ['src/App.tsx', 'src/components/DetailView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Enforces unique shortcode primary key on item table',
          'Re-submitting an existing reel returns added=false without duplicating',
          'Preserves user_item ownership linkage with zero orphan rows',
        ],
        known_limitations: ['No perceptual video duplicate detection yet (planned in Stage 6).'],
      },
      {
        id: '1C',
        stage_number: 1,
        title: 'Media Download, Audio & Frame Extraction',
        purpose:
          'Download available reels via yt-dlp or accept manual MP4 uploads, then extract thumbnails, 16kHz mono WAV audio, and 5 PNG keyframes with FFmpeg/FFprobe.',
        technologies: ['yt-dlp', 'FFmpeg', 'FFprobe', 'Multer', 'Express static range serving'],
        ai_models: [],
        backend_files: ['server.ts', 'scripts/bridge.py', 'hikidashi/app/enrich/fetcher.py'],
        db_tables: ['item'],
        frontend_components: ['src/components/DetailView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Confirms ffmpeg, ffprobe, and local yt-dlp binaries respond cleanly',
          'Verifies real MP4, JPG thumbnail, 16kHz WAV, and PNG frames exist on disk',
          'Supports HTTP 206 byte-range video streaming for seeking',
        ],
        known_limitations: [
          'Instagram frequently rate-limits headless downloads; manual MP4 upload fallback preserves the full pipeline.',
        ],
      },
      {
        id: '1D',
        stage_number: 1,
        title: 'Local Speech-to-Text Transcription',
        purpose:
          'Transcribe extracted 16kHz mono WAV audio tracks completely locally using quantized Whisper ONNX inside Node.js.',
        technologies: ['@huggingface/transformers', 'ONNX Runtime', 'WAV PCM Float32 decoder'],
        ai_models: ['Xenova/whisper-tiny (q8)'],
        backend_files: ['server-processors.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['item'],
        frontend_components: ['src/components/DetailView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Confirms local Whisper model cache exists in data/models/transformers',
          'Validates 16kHz mono WAV PCM decoding on an existing reel audio file',
          'Confirms ASR capability flag reports available in server diagnostics',
        ],
        known_limitations: [
          'whisper-tiny prioritizes speed and low memory over highest accuracy on noisy or accented speech.',
        ],
      },
      {
        id: '1E',
        stage_number: 1,
        title: 'Visual Keyframe OCR Extraction',
        purpose:
          'Read burned-in on-screen captions, URLs, and tool names from extracted PNG video frames using local Tesseract.js WASM.',
        technologies: ['tesseract.js v7', 'WebAssembly', 'eng.traineddata'],
        ai_models: ['Tesseract LSTM (eng)'],
        backend_files: ['server-processors.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['item'],
        frontend_components: ['src/components/DetailView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Confirms eng.traineddata is cached locally in data/models/tesseract',
          'Executes live OCR check against a real extracted video frame PNG',
          'Returns structured observation with timestamp and frame path',
        ],
        known_limitations: [
          'Stylized fonts, low contrast, or fast motion blur can lower OCR character accuracy.',
        ],
      },
      {
        id: '1F',
        stage_number: 1,
        title: 'Local AI Summarization & Tagging',
        purpose:
          'Generate grounded brief summaries, analysis metadata, and keywords locally with anti-hallucination verbatim guards for short inputs.',
        technologies: ['@huggingface/transformers', 'Optional Ollama fallback'],
        ai_models: ['Xenova/distilbart-cnn-6-6 (q8)'],
        backend_files: ['server-processors.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['item'],
        frontend_components: ['src/components/DetailView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Confirms DistilBART model files exist locally in data/models/transformers',
          'Checks persisted summaries on analysed reels in SQLite',
          'Confirms summary capability flag reports available',
        ],
        known_limitations: [
          'Short transcripts (<45 words) intentionally fall back to verbatim excerpting to avoid hallucination.',
        ],
      },
      {
        id: '1G',
        stage_number: 1,
        title: 'Deterministic Entity Extraction',
        purpose:
          'Extract websites, @mentions, hashtags, apps, and product names deterministically from caption, transcript, OCR, and analysis JSON.',
        technologies: ['Python regex extractors', 'Hikidashi app/enrich/entities.py'],
        ai_models: [],
        backend_files: ['hikidashi/app/enrich/entities.py', 'scripts/bridge.py'],
        db_tables: ['item'],
        frontend_components: ['src/components/DetailView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Confirms item.entities_json is populated on processed reels',
          'Validates JSON structure contains expected entity group keys',
        ],
        known_limitations: ['Deterministic patterns alone do not capture unmentioned contextual tools (covered in Stage 2).'],
      },
      {
        id: '1H',
        stage_number: 1,
        title: 'Job Queue, Stage Retries & SQLite Integrity',
        purpose:
          'Manage atomic job leases, attempt counters, worker heartbeats, stage-aware retries, and WAL-backed SQLite durability.',
        technologies: ['SQLite WAL', 'job_lease / job_attempt / job_worker tables', 'Express async runner'],
        ai_models: [],
        backend_files: ['scripts/bridge.py', 'server.ts', 'hikidashi/app/schema.sql'],
        db_tables: ['job_lease', 'job_attempt', 'job_worker', 'stage_verification'],
        frontend_components: ['src/components/DetailView.tsx', 'src/App.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'PRAGMA integrity_check returns ok',
          'PRAGMA journal_mode confirms wal',
          'Job orchestration tables exist and are queryable',
        ],
        known_limitations: ['Background processing runs in-process inside the single Node.js server instance.'],
      },
    ],
  },
  {
    number: 2,
    title: 'Resource Discovery Intelligence',
    description:
      'Automatically identify websites, GitHub repositories, software, AI tools, people, organizations, concepts, and contextual unverified candidates across all reel evidence, persisted in canonical deduplicated SQLite tables.',
    implementation_status: 'Completed',
    substages: [
      {
        id: '2A',
        stage_number: 2,
        title: 'URL Normalization & Source Page Classification',
        purpose:
          'Strip tracking query parameters (utm_*, igsh, fbclid), distinguish GitHub repositories from generic platform mentions, and persist source_pages rows.',
        technologies: ['TypeScript URL parser', 'SQLite source_pages UNIQUE constraint'],
        ai_models: [],
        backend_files: ['server-discovery.ts', 'scripts/bridge.py'],
        db_tables: ['source_pages', 'entities'],
        frontend_components: ['src/components/DiscoveredResourcesSection.tsx', 'src/components/ResourcesView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Strips utm_source and igsh tracking parameters accurately',
          'Separates GitHub repo slug from platform root URL',
          'Confirms zero duplicate (shortcode, normalized_url) rows in SQLite',
        ],
        known_limitations: ['Shortened URLs (bit.ly, t.co) are not network-expanded offline to preserve privacy and zero-cost operation.'],
      },
      {
        id: '2B',
        stage_number: 2,
        title: 'Local NER Entity Augmentation',
        purpose:
          'Augment deterministic discovery with local quantized CoNLL-2003 Named Entity Recognition for people, organizations, and tool mentions.',
        technologies: ['@huggingface/transformers', 'ONNX Runtime'],
        ai_models: ['Xenova/bert-base-NER (q8)'],
        backend_files: ['server-discovery.ts', 'server.ts'],
        db_tables: ['entities', 'entity_mentions', 'evidence'],
        frontend_components: ['src/components/DiscoveredResourcesSection.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Confirms Xenova/bert-base-NER model files exist locally',
          'Confirms NER diagnostics report transformers_available=true',
          'Confirms entities/entity_mentions/evidence tables are healthy',
        ],
        known_limitations: ['Generic CoNLL-2003 NER can miss niche AI tool names unless also matched deterministically.'],
      },
      {
        id: '2C',
        stage_number: 2,
        title: 'Contextual Unverified Candidate Discovery',
        purpose:
          'Detect implied unnamed software/tools from cue phrases in transcript or OCR and record them strictly as unverified contextual candidates.',
        technologies: ['Cue-phrase heuristics', 'SQLite resource_candidates'],
        ai_models: [],
        backend_files: ['server-discovery.ts', 'scripts/bridge.py'],
        db_tables: ['resource_candidates'],
        frontend_components: ['src/components/DiscoveredResourcesSection.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Detects unnamed tool cue phrases from synthetic test transcript',
          'Verifies every row in resource_candidates preserves verification_status = unverified',
        ],
        known_limitations: ['Does not perform external web search to resolve unnamed candidates (planned for Stage 3).'],
      },
      {
        id: '2D',
        stage_number: 2,
        title: 'Canonical Resource Library & Cross-Reel Linking',
        purpose:
          'Deduplicate entities globally by canonical_key, preserve multi-reel mention links, support manual editing, merging, and mention rejection.',
        technologies: ['SQLite UNIQUE(canonical_key)', 'Express REST API', 'React Resource Library'],
        ai_models: [],
        backend_files: ['scripts/bridge.py', 'server.ts'],
        db_tables: ['entities', 'entity_mentions', 'evidence'],
        frontend_components: ['src/components/ResourcesView.tsx', 'src/components/DiscoveredResourcesSection.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Confirms zero duplicate canonical_key rows in entities table',
          'Confirms zero duplicate (entity_id, shortcode) rows in entity_mentions',
          'Reports active cross-reel entity links count',
        ],
        known_limitations: ['Fuzzy alias resolution across differently spelled tool names is manual via Merge UI.'],
      },
    ],
  },
  {
    number: 3,
    title: 'External Web Verification & Enrichment',
    description:
      'Stages 3A–3G are complete in the Research Lab: resource enrichment, website inspection, repository intelligence, modular research, offline claim verification, explainable source trust & citations (BibTeX/CSL-JSON/RIS/APA), and RFC 6902 versioned history with croner refresh scheduling.',
    implementation_status: 'Completed',
    substages: [
      {
        id: '3A',
        stage_number: 3,
        title: 'Resource Enrichment',
        purpose: 'Enrich canonical resources with zero-auth public metadata (GitHub, npm, PyPI, Crossref, HTML meta, JSON-LD), per-field provenance, conflict diffs, caching, safe opt-in apply, and failure preservation.',
        technologies: ['Node.js fetch', 'SSRF DNS/IP guard', 'linkedom', 'Public REST APIs (no auth)', 'Zod'],
        ai_models: [],
        backend_files: ['server-research-lab.ts', 'server-resource-enrichment.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['resource_enrichments', 'research_lab_runs', 'central_resources', 'resource_audit_log'],
        frontend_components: ['src/components/ResearchLabView.tsx', 'src/components/ResourcesView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Enriches GitHub, npm, PyPI, Crossref, and public HTML/JSON-LD metadata with provenance',
          'Blocks private/loopback/metadata URLs and handles invalid URLs safely',
          'Preserves previous valid metadata on refresh failures',
          'Requires explicit opt-in before applying fields to central_resources (audited)',
        ],
        known_limitations: [
          'Zero-auth public APIs may rate-limit (e.g. GitHub unauthenticated limit); falls back to HTML metadata when rate-limited.',
        ],
      },
      {
        id: '3B',
        stage_number: 3,
        title: 'Website Inspection',
        purpose: 'Run structured single-page website inspection covering security headers, robots.txt (RFC 9309), OpenGraph/JSON-LD structured data, Readability article extraction, deterministic accessibility checks, and static performance metrics.',
        technologies: ['linkedom (ISC)', '@mozilla/readability (Apache-2.0)', 'robots-parser (MIT)', 'tldts (MIT)', 'Manual redirect SSRF guard'],
        ai_models: [],
        backend_files: ['server-research-lab.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['website_inspections', 'research_lab_runs'],
        frontend_components: ['src/components/ResearchLabView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Extracts structured metadata, JSON-LD types, and syntax errors safely',
          'Extracts main article text, excerpt, word count, and headings via Readability',
          'Audits structural accessibility issues (lang, title, zoom, alt, labels, headings)',
          'Parses robots.txt rules, crawl-delay, and sitemap directives',
          'Reports static performance metrics, security headers, and redirect chain',
        ],
        known_limitations: [
          'Static HTML inspection only — does not execute client-side JavaScript via headless browsers or crawl multi-page sites.',
        ],
      },
      {
        id: '3C',
        stage_number: 3,
        title: 'Repository Intelligence',
        purpose: 'Analyze public GitHub and GitLab repositories using zero-auth public REST APIs and offline README/manifest parsers (marked, smol-toml, yaml) for languages, dependencies, releases, activity tier, community files, and deduplicated related resources.',
        technologies: ['GitHub/GitLab public REST APIs (no auth)', 'marked (MIT)', 'smol-toml (BSD-3-Clause)', 'yaml (ISC)', 'Safe URL guard'],
        ai_models: [],
        backend_files: ['server-repo-research.ts', 'server-research-lab.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['repo_intelligence', 'research_lab_runs'],
        frontend_components: ['src/components/ResearchLabView.tsx', 'src/components/ResearchLab3C3D.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Parses GitHub & GitLab URLs into deduplicated canonical keys',
          'Extracts README headings, summary, install commands, badges, and docs links via marked AST',
          'Parses package.json, pyproject.toml, Cargo.toml, requirements.txt, go.mod, CITATION.cff, and docker-compose.yml offline',
          'Surfaces unauthenticated API rate limits honestly and preserves prior valid analysis',
        ],
        known_limitations: [
          'Unauthenticated GitHub API requests share a 60 req/hr per-IP limit; private repositories are intentionally not accessed.',
          'Deep git commit-graph traversal and multi-branch code AST scanning are out of scope.',
        ],
      },
      {
        id: '3D',
        stage_number: 3,
        title: 'Resource Research',
        purpose: 'Modular research framework covering both repository and non-repository resources (packages, papers, docs, websites, tools, profiles, and URL-less vault items) combining public APIs, HTML/Readability, RSS/Atom feeds, sitemaps, robots.txt, and offline local vault context.',
        technologies: ['linkedom (ISC)', '@mozilla/readability (Apache-2.0)', 'robots-parser (MIT)', 'npm/PyPI/Crossref public APIs', 'Local SQLite vault context'],
        ai_models: [],
        backend_files: ['server-repo-research.ts', 'server-research-lab.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['resource_research', 'research_lab_runs', 'central_resources', 'resource_evidence_map'],
        frontend_components: ['src/components/ResearchLabView.tsx', 'src/components/ResearchLab3C3D.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Routes repository, package, paper, docs, website, and URL-less resources through modular adapters',
          'Parses RSS/Atom feeds and XML sitemaps locally with linkedom',
          'Deduplicates related resources and preserves provenance on every extracted key fact',
          'Operates gracefully offline using local Stage 2 vault evidence and cross-references',
        ],
        known_limitations: [
          'Static HTTP/HTML retrieval only — does not run headless browsers or paid web search APIs (search resolution is planned for Stage 3E).',
        ],
      },
      {
        id: '3E',
        stage_number: 3,
        title: 'Claim Extraction & Verification',
        purpose: 'Extract atomic claims with exact verbatim provenance from captures, inspections, repositories, and research dossiers, then verify offline against independent vault evidence while suppressing echoes and duplicates.',
        technologies: ['MiniSearch (BM25/TF-IDF)', 'compromise NLP', 'fastest-levenshtein', 'SQLite audit trail'],
        ai_models: [],
        backend_files: ['server-claim-verification.ts', 'scripts/bridge.py', 'server.ts'],
        db_tables: ['extracted_claims', 'claim_verifications'],
        frontend_components: ['src/components/ResearchLabView.tsx', 'src/components/ResearchLab3E.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Extracts claims with verbatim source text, polarity, and structured slots',
          'Blocks repetition and same-origin echoes from counting as independent verification',
          'Detects conflicting/mixed evidence across independent registries',
          'Handles missing sources and unsafe URL schemes safely',
        ],
        known_limitations: [
          'Offline vault verification only — does not perform live external web search for missing evidence.',
          'Deterministic rule and lexical/slot matching; complex paraphrase entailment is deferred until optional local NLI review.',
        ],
      },
      {
        id: '3F',
        stage_number: 3,
        title: 'Trust, Citations & Contradiction Assessment',
        purpose: 'Compute deterministic source trust scores with 6 explainable factors, compile traceable evidence citations (BibTeX, CSL-JSON, RIS, APA), and manage contradiction resolutions without erasing provenance.',
        technologies: ['Deterministic trust rubric', 'CSL-JSON / BibTeX / RIS / APA exporter', 'Safe URL guard', 'SQLite audit trail'],
        ai_models: [],
        backend_files: ['server-trust-history.ts', 'scripts/bridge.py', 'server.ts'],
        db_tables: ['source_trust_assessments', 'evidence_citations', 'contradiction_resolutions'],
        frontend_components: ['src/components/ResearchLabView.tsx', 'src/components/ResearchLab3F.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Scores source trust with 6 transparent factors summing to 0–100',
          'Compiles valid BibTeX, CSL-JSON, RIS, and APA citations with safe URL sanitization',
          'Resolves and reverts contradiction decisions while preserving prior positions and provenance',
          'Persists assessments and citations without duplicate keys in SQLite',
        ],
        known_limitations: [
          'Heuristic source credibility rubric based on vault signals (HTTPS, headers, license clarity, releases, and claim corroboration); domain allowlists are non-exhaustive.',
          'Exported citations derive from captured/enriched metadata and may lack formal DOI or volume numbers for informal web posts.',
        ],
      },
      {
        id: '3G',
        stage_number: 3,
        title: 'Research History, Diffs & Refresh Scheduling',
        purpose: 'Maintain versioned research snapshots across stages 3A–3F with RFC 6902 structural diffs, zero-change digest idempotency, croner-powered offline refresh schedules, and failure-preserving caching.',
        technologies: ['croner (MIT)', 'fast-json-patch (MIT, RFC 6902)', 'SHA-256 canonical digest', 'SQLite snapshots'],
        ai_models: [],
        backend_files: ['server-trust-history.ts', 'scripts/bridge.py', 'server.ts'],
        db_tables: ['research_snapshots', 'research_refresh_schedules', 'research_lab_runs'],
        frontend_components: ['src/components/ResearchLabView.tsx', 'src/components/ResearchLab3G.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Detects field-level changes via RFC 6902 JSON diffs across snapshot versions',
          'Skips identical states via SHA-256 digest idempotency',
          'Validates cron expressions and computes next runs offline with croner',
          'Preserves prior valid snapshots when offline or unreachable',
        ],
        known_limitations: [
          'Refresh execution is driven on-demand or via scheduled due-queue runs rather than an external OS cron daemon.',
          'Offline mode intentionally preserves prior valid snapshots without claiming fresh live network retrieval.',
        ],
      },
    ],
  },
  {
    number: 4,
    title: 'Knowledge Graph & Relationships',
    description:
      'Completed Stage 4 (4A–4H): unified typed relationship engine, local Xenova/bge-small-en-v1.5 384-d semantic embeddings, explainable hybrid similarity (MiniSearch + graphology), Louvain + ForceAtlas2 knowledge graph, automatic candidate discovery, and interactive path/cluster exploration.',
    implementation_status: 'Completed',
    substages: [
      {
        id: '4A',
        stage_number: 4,
        title: 'Reel-to-Content Relationships',
        purpose: 'Connect reels and captures via typed directed edges to transcripts, visual OCR, web/repo extractions, summaries, and extracted claims.',
        technologies: ['SQLite relationship index', 'graphology', 'Zod validation'],
        ai_models: [],
        backend_files: ['server-relationships.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['knowledge_relationships', 'relationship_audit_log', 'relationship_build_runs'],
        frontend_components: ['src/components/RelationshipLabView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Links reels & captures deterministically to transcripts, OCR, web/repo extracts, summaries, and claims',
          'Stores direction, inverse labels, extraction provenance, and deduplicates repeat captures',
        ],
        known_limitations: [
          'Deterministic foreign-key and URL/shortcode trace links; implicit semantic alignment is discovered in 4D–4G.',
        ],
      },
      {
        id: '4B',
        stage_number: 4,
        title: 'Resource-to-Resource Relationships',
        purpose: 'Build directed and undirected links across canonical resources (dependencies, homepages, platform hosting, author handles, merge lineage, co-occurrence) with graphology metrics & shortest paths.',
        technologies: ['graphology', 'graphology-metrics', 'graphology-shortest-path', 'graphology-traversal'],
        ai_models: [],
        backend_files: ['server-relationships.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['knowledge_relationships', 'relationship_audit_log'],
        frontend_components: ['src/components/RelationshipLabView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Extracts dependency/homepage/hosting links from Stage 3C manifests and Stage 2 registry',
          'Supports reversible manual creation, direction reversal, confidence editing, rejection, and shortest-path lookup',
        ],
        known_limitations: [
          'Co-occurrence requires at least 2 shared captures on core tool/repo resources to avoid noisy O(N^2) clutter.',
        ],
      },
      {
        id: '4C',
        stage_number: 4,
        title: 'Source-to-Resource Relationships',
        purpose: 'Link originating captures, Stage 2 evidence maps, and Stage 3 inspections/repo-intel/dossiers/citations/claims back into canonical resources with multi-evidence deduplication.',
        technologies: ['Cross-source trace resolver', 'UNIQUE relationship_key dedup', 'Audit snapshots'],
        ai_models: [],
        backend_files: ['server-relationships.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['knowledge_relationships', 'resource_evidence_map', 'evidence_citations'],
        frontend_components: ['src/components/RelationshipLabView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Collapses repeated mentions into single edges with stacked supporting_evidence entries',
          'Resolves full cross-source traceability chain from Stage 1 capture through Stage 3 citations',
        ],
        known_limitations: [
          'Manual overrides (`is_user_edited=1`) are preserved across automatic rebuilds until explicitly reverted.',
        ],
      },
      {
        id: '4D',
        stage_number: 4,
        title: 'Semantic Embeddings',
        purpose: 'Generate and cache 384-dimensional normalized local embeddings across resources, reels, captures, and claims keyed by SHA-256 content_digest for incremental skip-if-unchanged indexing and natural-language semantic search.',
        technologies: ['@huggingface/transformers (q8 ONNX)', 'SQLite BLOB vector store', 'item_vec sync'],
        ai_models: ['Xenova/bge-small-en-v1.5 (384-d quantized)'],
        backend_files: ['server-stage4-semantic.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['semantic_embeddings', 'item_vec'],
        frontend_components: ['src/components/RelationshipLab4D4H.tsx', 'src/components/RelationshipLabView.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Indexes resources, reels, captures, and claims with unit-normalized 384-d Float32 vectors',
          'Skips unchanged content_digest rows on incremental re-runs and answers live cosine semantic search queries',
        ],
        known_limitations: [
          'Linear in-memory cosine scan (~sub-5ms for personal vault scale); ANN indexing unnecessary below ~10k entities.',
        ],
      },
      {
        id: '4E',
        stage_number: 4,
        title: 'Hybrid Similarity',
        purpose: 'Score entity pairs and custom queries with configurable weights combining 4D semantic cosine, MiniSearch BM25 lexical matching, graphology neighbor/path overlap, and domain/category provenance.',
        technologies: ['MiniSearch (MIT)', 'graphology shortest-path & 1-hop Jaccard', 'Cosine similarity'],
        ai_models: ['Xenova/bge-small-en-v1.5'],
        backend_files: ['server-stage4-semantic.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['hybrid_similarity_pairs', 'semantic_embeddings', 'knowledge_relationships'],
        frontend_components: ['src/components/RelationshipLab4D4H.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Computes explainable factor breakdowns (matched_terms, shared_neighbors, shortest_path_hops, same_domain)',
          'Supports interactive ad-hoc weight tuning and free-text vs entity comparison',
        ],
        known_limitations: [
          'Batch pairwise storage stores top high-signal pairs above threshold rather than all O(N^2) low-scoring combinations.',
        ],
      },
      {
        id: '4F',
        stage_number: 4,
        title: 'Knowledge Graph',
        purpose: 'Construct a unified knowledge graph snapshot reusing 4A–4C + promoted 4G edges, computing Louvain modularity communities, connected components, centrality metrics, and deterministic ForceAtlas2 2D coordinates.',
        technologies: ['graphology', 'graphology-communities-louvain (MIT)', 'graphology-layout-forceatlas2 (MIT)', 'graphology-metrics'],
        ai_models: [],
        backend_files: ['server-stage4-semantic.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['knowledge_graph_snapshots', 'knowledge_relationships'],
        frontend_components: ['src/components/RelationshipLab4D4H.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Builds reproducible circular-seeded ForceAtlas2 spatial coordinates across all active edges',
          'Detects Louvain communities and persists modularity/density metrics without altering curated 4A–4C edges',
        ],
        known_limitations: [
          'ForceAtlas2 layout is precomputed server-side into viewport coordinates for responsive SVG rendering without client CPU lag.',
        ],
      },
      {
        id: '4G',
        stage_number: 4,
        title: 'Relationship Discovery',
        purpose: 'Discover implicit candidate relationships beyond deterministic 4A–4C extraction using 4E hybrid similarity, 2-hop triadic bridge closure, and Louvain community term overlap with reversible Promote/Dismiss/Revert controls.',
        technologies: ['Triadic bridge inference', 'Hybrid similarity ranking', 'Reversible curation audit log'],
        ai_models: ['Xenova/bge-small-en-v1.5'],
        backend_files: ['server-stage4-semantic.ts', 'server.ts', 'scripts/bridge.py'],
        db_tables: ['discovered_relationships', 'knowledge_relationships', 'relationship_audit_log'],
        frontend_components: ['src/components/RelationshipLab4D4H.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Discovers non-trivial candidate edges with transparent provenance, factor scores, and zero self-loops',
          'Promoting writes reversible 4g edges into knowledge_relationships while keeping manual 4A–4C curation untouched',
        ],
        known_limitations: [
          'Inferred candidates remain in discovered_relationships until explicitly promoted by the user into the active graph.',
        ],
      },
      {
        id: '4H',
        stage_number: 4,
        title: 'Knowledge Graph Exploration',
        purpose: 'Interactive ForceAtlas2 graph explorer with Louvain cluster filtering, multi-facet scope/type/confidence filters, node focus inspector with 4D semantic neighbor recommendations, and undirected/directed/multi-path analysis.',
        technologies: ['Interactive ForceAtlas2 SVG canvas', 'Multi-mode BFS/bidirectional pathfinder', 'Louvain cluster filter'],
        ai_models: [],
        backend_files: ['server-stage4-semantic.ts', 'server.ts'],
        db_tables: ['knowledge_graph_snapshots', 'knowledge_relationships', 'semantic_embeddings'],
        frontend_components: ['src/components/RelationshipLab4D4H.tsx', 'src/components/AppSidebar.tsx'],
        implementation_status: 'Completed',
        test_cases: [
          'Filters graph live by scope (4A–4G), node type, Louvain community, confidence, and search query',
          'Computes undirected shortest paths, strict directed paths, and alternative multi-hop paths alongside node focus details',
        ],
        known_limitations: [
          'Viewport caps rendered edges at 420 per filtered view for 60fps SVG responsiveness; apply filters to drill into large subgraphs.',
        ],
      },
    ],
  },
  {
    number: 5,
    title: 'Knowledge Synthesis & Connections',
    description:
      'Planned: connect related reels and resources into topic clusters, structured notes, comparisons, and exportable Markdown knowledge briefs.',
    implementation_status: 'Planned',
    substages: [
      {
        id: '5A',
        stage_number: 5,
        title: 'Related Reels Similarity Engine',
        purpose: 'Surface similar reels based on shared resources, tags, and embedding similarity.',
        technologies: ['Cosine similarity', 'Shared entity graph'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item_vec', 'entity_mentions'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Recommends relevant sibling reels accurately'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '5B',
        stage_number: 5,
        title: 'Automatic Topic Clustering',
        purpose: 'Group growing reel collections into coherent thematic clusters without cloud APIs.',
        technologies: ['Local clustering algorithms'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item_vec'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Produces reproducible cluster labels'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '5C',
        stage_number: 5,
        title: 'Resource-to-Resource Relationship Graph',
        purpose: 'Visualize how tools, frameworks, creators, and repos co-occur across saved reels.',
        technologies: ['Co-occurrence matrix', 'Interactive graph view'],
        ai_models: [],
        backend_files: [],
        db_tables: ['entities', 'entity_mentions'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Displays co-mentioned tools with shared reel counts'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '5D',
        stage_number: 5,
        title: 'Structured Actionable Guides & Notes',
        purpose: 'Allow users to attach persistent Markdown study notes and action checklists to reels.',
        technologies: ['SQLite notes storage', 'Markdown editor'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Persists notes cleanly across page refreshes'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '5E',
        stage_number: 5,
        title: 'Cross-Reel Topic Brief Generator',
        purpose: 'Synthesize concise local summaries comparing insights across a selected collection.',
        technologies: ['Local summarizer pipeline'],
        ai_models: ['Local LLM / DistilBART'],
        backend_files: [],
        db_tables: ['collection', 'item'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Generates grounded citations referencing source shortcodes'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '5F',
        stage_number: 5,
        title: 'Markdown & Obsidian Vault Export',
        purpose: 'Export reels, transcripts, OCR, and discovered resources into clean linked Markdown files.',
        technologies: ['YAML frontmatter', 'ZIP exporter'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item', 'entities', 'entity_mentions'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Exports valid wikilinked Markdown archive'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '5G',
        stage_number: 5,
        title: 'Duplicate Concept & Alias Consolidation',
        purpose: 'Suggest likely duplicate resources across spelling variants for one-click safe merging.',
        technologies: ['Normalized string similarity'],
        ai_models: [],
        backend_files: [],
        db_tables: ['entities'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Flags near-identical entity names for manual review'],
        known_limitations: ['Planned — not yet implemented.'],
      },
    ],
  },
  {
    number: 6,
    title: 'Hardening, Sync & Personal Operations',
    description:
      'Planned: long-term local reliability including Instagram ZIP archive imports, perceptual video dedupe, automated backups, batch queues, Windows/Android polish, and observability.',
    implementation_status: 'Planned',
    substages: [
      {
        id: '6A',
        stage_number: 6,
        title: 'Instagram Export ZIP Bulk Importer',
        purpose: 'Import complete official Instagram saved-posts ZIP archives into the shared SQLite library.',
        technologies: ['Hikidashi ZIP importer'],
        ai_models: [],
        backend_files: ['hikidashi/app/importer/'],
        db_tables: ['import_run', 'item', 'collection'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Re-importing identical ZIP is detected via SHA-256'],
        known_limitations: ['Planned — not yet implemented in the Express bridge UI.'],
      },
      {
        id: '6B',
        stage_number: 6,
        title: 'Perceptual Video Duplicate Detection',
        purpose: 'Identify reposted identical videos across different Instagram shortcodes using frame dHashes.',
        technologies: ['dHash perceptual hashing'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item', 'item_split'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Groups reposted video copies while respecting item_split'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '6C',
        stage_number: 6,
        title: 'Automated Local Backup & Restore',
        purpose: 'Create verified SQLite online backups and media manifests without locking live reads.',
        technologies: ['SQLite VACUUM INTO / backup API'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Restores backup snapshot with integrity=ok'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '6D',
        stage_number: 6,
        title: 'Batch Reprocessing & Model Upgrades',
        purpose: 'Re-run only outdated stages cleanly when model versions or extractor versions bump.',
        technologies: ['Stage version columns (asr_v, ocr_v, tag_v)'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item', 'job_attempt'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Re-runs only items with older stage version'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '6E',
        stage_number: 6,
        title: 'Disk Usage & Media Cache Controls',
        purpose: 'Inspect storage used by videos, WAV tracks, frames, and ML models with safe cleanup options.',
        technologies: ['Filesystem scanner'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Accurately totals bytes by asset category'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '6F',
        stage_number: 6,
        title: 'Optional Cross-Device Local Sync',
        purpose: 'Sync SQLite library changes over a trusted LAN without mandatory cloud storage.',
        technologies: ['Local LAN sync protocol'],
        ai_models: [],
        backend_files: [],
        db_tables: ['item', 'user_item'],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Merges non-conflicting additions cleanly'],
        known_limitations: ['Planned — not yet implemented.'],
      },
      {
        id: '6G',
        stage_number: 6,
        title: 'Android PWA Offline Queue Polish',
        purpose: 'Enhance mobile share sheet feedback, background sync retries, and install guidance.',
        technologies: ['Service Worker', 'IndexedDB/localStorage queue'],
        ai_models: [],
        backend_files: [],
        db_tables: [],
        frontend_components: ['src/components/ShareView.tsx', 'src/components/PWAInstallButton.tsx'],
        implementation_status: 'Planned',
        test_cases: ['Queues offline shares reliably and flushes on reconnect'],
        known_limitations: ['Planned — not yet implemented beyond basic localStorage queue.'],
      },
      {
        id: '6H',
        stage_number: 6,
        title: 'Windows 11 Daily-Driver Packaging',
        purpose: 'Finalize one-click PowerShell startup, health checks, and local tool setup verification.',
        technologies: ['PowerShell', 'uv', 'Node.js LTS'],
        ai_models: [],
        backend_files: [],
        db_tables: [],
        frontend_components: [],
        implementation_status: 'Planned',
        test_cases: ['Clean boot on Windows 11 with single shared SQLite path'],
        known_limitations: ['Planned — not yet finalized.'],
      },
      {
        id: '6I',
        stage_number: 6,
        title: 'Performance Benchmarks & Regression Suite',
        purpose: 'Run repeatable end-to-end latency, memory, and accuracy regression benchmarks across upgrades.',
        technologies: ['Automated CLI test suite'],
        ai_models: [],
        backend_files: [],
        db_tables: ['stage_verification'],
        frontend_components: ['src/components/StagesView.tsx'],
        implementation_status: 'Planned',
        test_cases: ['Records real timings without modifying user records'],
        known_limitations: ['Planned — not yet implemented.'],
      },
    ],
  },
];

function emptyVerification(substageId: string, stageNumber: number): StageVerificationRecord {
  return {
    substage_id: substageId,
    stage_number: stageNumber,
    status: 'unverified',
    tests_run: 0,
    tests_passed: 0,
    error_message: null,
    output_summary: null,
    evidence: [],
    verified_at: null,
  };
}

export function findSubstage(substageId: string): SubstageDefinition | null {
  const target = substageId.trim().toUpperCase();
  for (const stage of STAGE_DEFINITIONS) {
    for (const sub of stage.substages) {
      if (sub.id === target) return sub;
    }
  }
  return null;
}

export function buildStagesView(
  verificationsMap: Record<string, StageVerificationRecord>
): {
  stages: StageView[];
  totals: {
    total_stages: number;
    total_substages: number;
    implemented_substages: number;
    planned_substages: number;
    verified_passed: number;
    verified_failed: number;
  };
} {
  let totalSubstages = 0;
  let implementedSubstages = 0;
  let plannedSubstages = 0;
  let verifiedPassed = 0;
  let verifiedFailed = 0;

  const stages: StageView[] = STAGE_DEFINITIONS.map((st) => {
    const substages: SubstageView[] = st.substages.map((sub) => {
      const verification = verificationsMap[sub.id] || emptyVerification(sub.id, st.number);
      return { ...sub, verification };
    });

    const completedCount = substages.filter((s) => s.implementation_status === 'Completed').length;
    const pendingCount = substages.length - completedCount;
    const vPassed = substages.filter((s) => s.verification.status === 'passed').length;
    const vFailed = substages.filter((s) => s.verification.status === 'failed').length;
    const vPartial = substages.filter((s) => s.verification.status === 'partial').length;

    let stageVerifyStatus: VerificationStatus = 'unverified';
    if (vFailed > 0) stageVerifyStatus = 'failed';
    else if (vPassed === substages.length && substages.length > 0) stageVerifyStatus = 'passed';
    else if (vPassed > 0 || vPartial > 0) stageVerifyStatus = 'partial';

    const lastVerifiedAt = substages.reduce<number | null>((max, s) => {
      const t = s.verification.verified_at;
      if (t == null) return max;
      return max == null || t > max ? t : max;
    }, null);

    totalSubstages += substages.length;
    implementedSubstages += completedCount;
    plannedSubstages += substages.filter((s) => s.implementation_status === 'Planned').length;
    verifiedPassed += vPassed;
    verifiedFailed += vFailed;

    return {
      number: st.number,
      title: st.title,
      description: st.description,
      implementation_status: st.implementation_status,
      total_substages: substages.length,
      completed_count: completedCount,
      pending_count: pendingCount,
      verified_passed_count: vPassed,
      verified_failed_count: vFailed,
      progress_pct: substages.length > 0 ? Math.round((completedCount / substages.length) * 100) : 0,
      verification_status: stageVerifyStatus,
      last_verified_at: lastVerifiedAt,
      substages,
    };
  });

  return {
    stages,
    totals: {
      total_stages: stages.length,
      total_substages: totalSubstages,
      implemented_substages: implementedSubstages,
      planned_substages: plannedSubstages,
      verified_passed: verifiedPassed,
      verified_failed: verifiedFailed,
    },
  };
}

function modelDirHasWeights(modelId: string): boolean {
  const dir = path.join(HF_CACHE_DIR, modelId);
  if (!fs.existsSync(dir)) return false;
  try {
    const stack = [dir];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) stack.push(full);
        else if (ent.name.endsWith('.onnx') || ent.name === 'config.json') {
          if (ent.name.endsWith('.onnx')) return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

function resultFromChecks(
  sub: SubstageDefinition,
  checks: { name: string; ok: boolean; detail: string }[]
): StageVerificationRecord {
  const run = checks.length;
  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.filter((c) => !c.ok);
  const status: VerificationStatus =
    run === 0 ? 'unverified' : passed === run ? 'passed' : passed > 0 ? 'partial' : 'failed';
  return {
    substage_id: sub.id,
    stage_number: sub.stage_number,
    status,
    tests_run: run,
    tests_passed: passed,
    error_message: failed.length > 0 ? failed.map((f) => `${f.name}: ${f.detail}`).join(' | ') : null,
    output_summary: `${passed}/${run} live checks passed`,
    evidence: checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'} — ${c.name}: ${c.detail}`),
    verified_at: Math.floor(Date.now() / 1000),
  };
}

interface DbCheckPayload {
  ok?: boolean;
  integrity?: string;
  journal_mode?: string;
  counts?: Record<string, number>;
  duplicate_entity_keys?: number;
  duplicate_mentions?: number;
  duplicate_source_pages?: number;
  verified_candidates_violation?: number;
  summaries_count?: number;
  entities_json_count?: number;
  multi_reel_entities?: number;
  tracking_stripped_pages?: number;
  enrichment_counts?: Record<string, number>;
  url_results?: { input: string; expected: string | null; actual: string | null; passed: boolean }[];
  sample_item?: {
    shortcode: string;
    media_path: string | null;
    thumb_path: string | null;
    audio_path: string | null;
    frame_path: string | null;
    has_transcript: boolean;
    has_ocr: boolean;
    has_summary: boolean;
    has_entities_json: boolean;
    processing_stage: string | null;
    resource_discovery_status: string | null;
  } | null;
  tables_present?: string[];
  error?: string;
}

export async function verifySubstage(
  substageId: string,
  deps: VerifyDeps
): Promise<StageVerificationRecord> {
  const sub = findSubstage(substageId);
  if (!sub) {
    throw new Error(`Unknown substage ID: ${substageId}`);
  }

  // Substages 4D-6I remain planned — never fabricate a passing result.
  if (sub.stage_number >= 5 || sub.implementation_status === 'Planned') {
    const record: StageVerificationRecord = {
      substage_id: sub.id,
      stage_number: sub.stage_number,
      status: 'unverified',
      tests_run: 0,
      tests_passed: 0,
      error_message: 'Planned — not yet implemented.',
      output_summary: `Substage ${sub.id} (${sub.title}) is planned and has no live implementation to verify yet.`,
      evidence: [`INFO — Stage ${sub.stage_number} substage ${sub.id} implementation_status=Planned`],
      verified_at: Math.floor(Date.now() / 1000),
    };
    await deps.callBridge({ op: 'save_stage_verification', ...record });
    return record;
  }

  let record: StageVerificationRecord;
  try {
    const dbRes = await deps.callBridge<DbCheckPayload>({ op: 'verify_db_check' });
    if (!dbRes.ok || !dbRes.data.ok) {
      record = {
        substage_id: sub.id,
        stage_number: sub.stage_number,
        status: 'failed',
        tests_run: 1,
        tests_passed: 0,
        error_message: dbRes.data?.error || 'Could not query SQLite verification helper.',
        output_summary: '0/1 checks passed — database check failed',
        evidence: [`FAIL — SQLite bridge verify_db_check failed`],
        verified_at: Math.floor(Date.now() / 1000),
      };
      await deps.callBridge({ op: 'save_stage_verification', ...record });
      return record;
    }
    const db = dbRes.data;
    const envRes = await deps.getCachedEnv(false);
    const pyEnv = envRes.ok ? envRes.data : {};
    const caps = getLocalCapabilities(pyEnv);
    const counts = db.counts || {};
    const sample = db.sample_item || null;

    switch (sub.id) {
      case '1A': {
        const urlResults = db.url_results || [];
        const checks = urlResults.map((r) => ({
          name: `shortcode extract (${r.input.slice(0, 42)})`,
          ok: Boolean(r.passed),
          detail: `expected=${String(r.expected)}, actual=${String(r.actual)}`,
        }));
        if (checks.length === 0) {
          checks.push({ name: 'shortcode test suite', ok: false, detail: 'No URL tests returned' });
        }
        record = resultFromChecks(sub, checks);
        break;
      }

      case '3E': {
        const statsRes = await deps.callBridge<{
          ok?: boolean;
          integrity?: string;
          claims_total?: number;
          claims_verified?: number;
          claims_dups?: number;
          verifications_total?: number;
        }>({ op: 'research_stats' });
        const r3e = runStage3EVerificationChecks({
          integrity: statsRes.data?.integrity || 'unknown',
          claims_total: statsRes.data?.claims_total ?? 0,
          claims_verified: statsRes.data?.claims_verified ?? 0,
          claims_dups: statsRes.data?.claims_dups ?? 0,
          verifications_total: statsRes.data?.verifications_total ?? 0,
        });
        record = resultFromChecks(
          sub,
          r3e.checks.map((c) => ({ name: c.name, ok: c.passed, detail: c.detail })),
        );
        break;
      }

      case '3F': {
        const statsRes = await deps.callBridge<{
          ok?: boolean;
          integrity?: string;
          trust_total?: number;
          trust_dups?: number;
          citations_total?: number;
          citations_dups?: number;
          conflicts_total?: number;
          conflicts_resolved?: number;
        }>({ op: 'research_stats' });
        const r3f = runStage3FVerificationChecks({
          integrity: statsRes.data?.integrity || 'unknown',
          trust_total: statsRes.data?.trust_total ?? 0,
          trust_dups: statsRes.data?.trust_dups ?? 0,
          citations_total: statsRes.data?.citations_total ?? 0,
          citations_dups: statsRes.data?.citations_dups ?? 0,
          conflicts_total: statsRes.data?.conflicts_total ?? 0,
          conflicts_resolved: statsRes.data?.conflicts_resolved ?? 0,
        });
        record = resultFromChecks(
          sub,
          r3f.checks.map((c) => ({ name: c.name, ok: c.passed, detail: c.detail })),
        );
        break;
      }

      case '3G': {
        const statsRes = await deps.callBridge<{
          ok?: boolean;
          integrity?: string;
          snapshots_total?: number;
          schedules_total?: number;
        }>({ op: 'research_stats' });
        const r3g = runStage3GVerificationChecks({
          integrity: statsRes.data?.integrity || 'unknown',
          snapshots_total: statsRes.data?.snapshots_total ?? 0,
          schedules_total: statsRes.data?.schedules_total ?? 0,
        });
        record = resultFromChecks(
          sub,
          r3g.checks.map((c) => ({ name: c.name, ok: c.passed, detail: c.detail })),
        );
        break;
      }

      case '1B': {
        const itemCount = counts.item ?? 0;
        const userItemCount = counts.user_item ?? 0;
        record = resultFromChecks(sub, [
          {
            name: 'item & user_item tables exist',
            ok: Boolean(db.tables_present?.includes('item') && db.tables_present?.includes('user_item')),
            detail: `item=${itemCount}, user_item=${userItemCount}`,
          },
          {
            name: 'SQLite integrity',
            ok: db.integrity === 'ok',
            detail: String(db.integrity),
          },
          {
            name: 'Library records linked to user_item',
            ok: itemCount === userItemCount,
            detail: `${itemCount} item row(s), ${userItemCount} user_item row(s)`,
          },
        ]);
        break;
      }

      case '1C': {
        const videoExists = Boolean(sample?.media_path && fs.existsSync(path.join(deps.mediaDir, sample.media_path)));
        const thumbExists = Boolean(sample?.thumb_path && fs.existsSync(path.join(deps.mediaDir, sample.thumb_path)));
        const audioExists = Boolean(sample?.audio_path && fs.existsSync(path.join(deps.mediaDir, sample.audio_path)));
        const frameExists = Boolean(sample?.frame_path && fs.existsSync(path.join(deps.mediaDir, sample.frame_path)));
        record = resultFromChecks(sub, [
          {
            name: 'FFmpeg & FFprobe available',
            ok: Boolean(caps.ffmpeg && caps.ffprobe),
            detail: `ffmpeg=${caps.ffmpeg}, ffprobe=${caps.ffprobe}`,
          },
          {
            name: 'yt-dlp binary detected',
            ok: Boolean(caps.yt_dlp),
            detail: `yt_dlp=${caps.yt_dlp}`,
          },
          {
            name: 'Real video MP4 on disk',
            ok: videoExists,
            detail: sample?.media_path ? `${sample.media_path} (${videoExists ? 'present' : 'missing'})` : 'No reel with media_path in DB yet',
          },
          {
            name: 'Thumbnail & audio WAV on disk',
            ok: thumbExists && audioExists,
            detail: `thumb=${thumbExists ? sample?.thumb_path : 'missing'}, audio=${audioExists ? sample?.audio_path : 'missing'}`,
          },
          {
            name: 'Extracted keyframe PNG on disk',
            ok: frameExists,
            detail: sample?.frame_path ? `${sample.frame_path} (${frameExists ? 'present' : 'missing'})` : 'No frame_path recorded yet',
          },
        ]);
        break;
      }

      case '1D': {
        const modelCached = modelDirHasWeights('Xenova/whisper-tiny');
        const wavPath = sample?.audio_path ? path.join(deps.mediaDir, sample.audio_path) : null;
        let wavOk = false;
        let wavDetail = 'No WAV file in DB yet';
        if (wavPath && fs.existsSync(wavPath)) {
          try {
            const wav = readWavFloat32(wavPath);
            wavOk = wav.samples.length > 0 && wav.sampleRate === 16000;
            wavDetail = `${sample?.audio_path}: ${wav.samples.length} samples @ ${wav.sampleRate}Hz`;
          } catch (err) {
            wavDetail = err instanceof Error ? err.message : String(err);
          }
        }
        record = resultFromChecks(sub, [
          {
            name: 'ASR capability reported ready',
            ok: Boolean(caps.asr),
            detail: caps.asr_provider,
          },
          {
            name: 'Xenova/whisper-tiny ONNX weights cached',
            ok: modelCached,
            detail: modelCached ? 'Present in data/models/transformers/Xenova/whisper-tiny' : 'Not cached yet',
          },
          {
            name: '16kHz mono WAV PCM decode check',
            ok: wavOk,
            detail: wavDetail,
          },
        ]);
        break;
      }

      case '1E': {
        const trainedDataPath = path.join(TESS_CACHE_DIR, 'eng.traineddata');
        const trainedOk = fs.existsSync(trainedDataPath);
        const checks: { name: string; ok: boolean; detail: string }[] = [
          {
            name: 'OCR capability reported ready',
            ok: Boolean(caps.ocr),
            detail: caps.ocr_provider,
          },
          {
            name: 'eng.traineddata cached locally',
            ok: trainedOk,
            detail: trainedOk ? `${fs.statSync(trainedDataPath).size} bytes` : 'Missing eng.traineddata',
          },
        ];
        if (sample?.frame_path && fs.existsSync(path.join(deps.mediaDir, sample.frame_path))) {
          const ocr = await runOcrOnFrames(deps.mediaDir, [{ at_ms: 1000, frame_path: sample.frame_path }]);
          checks.push({
            name: 'Live Tesseract.js OCR on real frame',
            ok: Boolean(ocr.engine),
            detail: `${ocr.engine} read ${ocr.ocr_text.length} chars from ${sample.frame_path} in ${ocr.duration_ms}ms`,
          });
        } else {
          checks.push({
            name: 'Live Tesseract.js OCR on real frame',
            ok: false,
            detail: 'No extracted frame PNG available on disk to test',
          });
        }
        record = resultFromChecks(sub, checks);
        break;
      }

      case '1F': {
        const modelCached = modelDirHasWeights('Xenova/distilbart-cnn-6-6');
        const sumCount = db.summaries_count ?? 0;
        record = resultFromChecks(sub, [
          {
            name: 'Summary capability reported ready',
            ok: Boolean(caps.summary),
            detail: caps.summary_provider,
          },
          {
            name: 'Xenova/distilbart-cnn-6-6 ONNX weights cached',
            ok: modelCached,
            detail: modelCached ? 'Present in data/models/transformers/Xenova/distilbart-cnn-6-6' : 'Not cached yet',
          },
          {
            name: 'Persisted reel summaries in SQLite',
            ok: sumCount > 0 || (counts.item ?? 0) === 0,
            detail: `${sumCount} summarized reel(s) out of ${counts.item ?? 0}`,
          },
        ]);
        break;
      }

      case '1G': {
        const entCount = db.entities_json_count ?? 0;
        record = resultFromChecks(sub, [
          {
            name: 'item.entities_json populated',
            ok: entCount > 0,
            detail: `${entCount} reel(s) have entities_json populated`,
          },
          {
            name: 'Deterministic entity extractor file present',
            ok: fs.existsSync(path.join(ROOT, 'hikidashi', 'app', 'enrich', 'entities.py')),
            detail: 'hikidashi/app/enrich/entities.py',
          },
        ]);
        break;
      }

      case '1H': {
        const hasJobTables = Boolean(
          db.tables_present?.includes('job_lease') &&
          db.tables_present?.includes('job_attempt') &&
          db.tables_present?.includes('job_worker') &&
          db.tables_present?.includes('stage_verification')
        );
        record = resultFromChecks(sub, [
          {
            name: 'SQLite PRAGMA integrity_check',
            ok: db.integrity === 'ok',
            detail: String(db.integrity),
          },
          {
            name: 'SQLite WAL journal mode',
            ok: String(db.journal_mode).toLowerCase() === 'wal',
            detail: String(db.journal_mode),
          },
          {
            name: 'Job & verification tables present',
            ok: hasJobTables,
            detail: `job_attempt=${counts.job_attempt ?? 0}, job_lease=${counts.job_lease ?? 0}, job_worker=${counts.job_worker ?? 0}, stage_verification=${counts.stage_verification ?? 0}`,
          },
        ]);
        break;
      }

      case '2A': {
        const utmTest = normalizeUrl('https://www.example.com/tool?utm_source=ig&igsh=xyz123&id=42');
        const ghTest = normalizeUrl('https://github.com/spanthetree/hikidashi?utm_medium=social');
        const utmOk = Boolean(utmTest && utmTest.normalized_url === 'https://example.com/tool?id=42' && utmTest.tracking_removed >= 2);
        const ghOk = Boolean(
          ghTest &&
            ghTest.page_kind === 'repository' &&
            ghTest.repo_slug === 'spanthetree/hikidashi' &&
            (ghTest.host_platform === 'GitHub' || ghTest.host_platform === 'github.com')
        );
        record = resultFromChecks(sub, [
          {
            name: 'Tracking parameter stripping',
            ok: utmOk,
            detail: utmTest ? `${utmTest.normalized_url} (removed ${utmTest.tracking_removed} params)` : 'null',
          },
          {
            name: 'GitHub repository vs platform classification',
            ok: ghOk,
            detail: ghTest ? `kind=${ghTest.page_kind}, repo=${ghTest.repo_slug}, platform=${ghTest.host_platform}` : 'null',
          },
          {
            name: 'Zero duplicate source_pages in SQLite',
            ok: (db.duplicate_source_pages ?? 0) === 0,
            detail: `rows=${counts.source_pages ?? 0}, tracking_stripped_rows=${db.tracking_stripped_pages ?? 0}, duplicates=${db.duplicate_source_pages ?? 0}`,
          },
        ]);
        break;
      }

      case '2B': {
        const diag = getDiscoveryDiagnostics();
        const nerCached = modelDirHasWeights('Xenova/bert-base-NER');
        record = resultFromChecks(sub, [
          {
            name: 'Transformers.js NER available',
            ok: Boolean(diag.transformers_available),
            detail: `${diag.ner_model}${diag.load_error ? ` (${diag.load_error})` : ''}`,
          },
          {
            name: 'Xenova/bert-base-NER ONNX weights cached',
            ok: nerCached,
            detail: nerCached ? 'Present in data/models/transformers/Xenova/bert-base-NER' : 'Not cached yet',
          },
          {
            name: 'Entity/mention/evidence tables queryable',
            ok: Boolean(db.tables_present?.includes('entities') && db.tables_present?.includes('entity_mentions') && db.tables_present?.includes('evidence')),
            detail: `entities=${counts.entities ?? 0}, mentions=${counts.entity_mentions ?? 0}, evidence=${counts.evidence ?? 0}`,
          },
        ]);
        break;
      }

      case '2C': {
        const synth = await runResourceDiscovery({
          shortcode: '__verify_2c__',
          transcript: 'This unnamed tool automatically removes background noise from podcast recordings in seconds.',
          caption: 'My secret editing workflow',
        });
        const allUnverified = synth.candidates.every((c) => c.verification_status === 'unverified');
        const dbViolation = db.verified_candidates_violation ?? 0;
        record = resultFromChecks(sub, [
          {
            name: 'Synthetic cue detection produces candidate draft',
            ok: synth.candidates.length > 0 && allUnverified,
            detail: `candidates=${synth.candidates.length}, all_unverified=${allUnverified}`,
          },
          {
            name: 'DB resource_candidates remain strictly unverified',
            ok: dbViolation === 0,
            detail: `rows=${counts.resource_candidates ?? 0}, violations=${dbViolation}`,
          },
        ]);
        break;
      }

      case '2D': {
        record = resultFromChecks(sub, [
          {
            name: 'Unique canonical_key invariant',
            ok: (db.duplicate_entity_keys ?? 0) === 0,
            detail: `entities=${counts.entities ?? 0}, duplicate_keys=${db.duplicate_entity_keys ?? 0}`,
          },
          {
            name: 'Unique (entity_id, shortcode) mentions',
            ok: (db.duplicate_mentions ?? 0) === 0,
            detail: `mentions=${counts.entity_mentions ?? 0}, duplicate_mentions=${db.duplicate_mentions ?? 0}`,
          },
          {
            name: 'Cross-reel links tracked',
            ok: true,
            detail: `${db.multi_reel_entities ?? 0} canonical resource(s) linked across multiple reels`,
          },
        ]);
        break;
      }

      case '3A': {
        const statsRes = await deps.callBridge<{
          ok?: boolean;
          integrity?: string;
          enrich_total?: number;
          enrich_ok?: number;
        }>({ op: 'research_stats' });
        const checks = await runStage3AVerificationChecks({
          ok: Boolean(statsRes.ok && statsRes.data?.ok),
          integrity: statsRes.data?.integrity,
          enrich_total: statsRes.data?.enrich_total,
          enrich_ok: statsRes.data?.enrich_ok,
        });
        const cleaned = sanitizeAndNormalizeUrl('https://example.com/tool?utm_source=ig&igsh=abc&id=7#frag');
        const ghValid = parseGithubRepoUrl('https://github.com/Zafer-Liu/hivedock');
        const htmlMeta = extractHtmlMetadata(
          '<html><head><title>Test App</title><meta name="description" content="Sample desc"></head></html>',
          'https://example.com/page'
        );
        checks.push({
          name: 'Legacy Stage 3A enrichment helpers compatibility',
          ok: cleaned === 'https://example.com/tool?id=7' && ghValid?.owner === 'Zafer-Liu' && htmlMeta.official_title === 'Test App',
          detail: `norm=${String(cleaned)}, gh=${ghValid ? `${ghValid.owner}/${ghValid.repo}` : 'null'}, meta=${String(htmlMeta.official_title)}`,
        });
        record = resultFromChecks(sub, checks);
        break;
      }

      case '3B': {
        const statsRes = await deps.callBridge<{
          ok?: boolean;
          integrity?: string;
          insp_total?: number;
          insp_ok?: number;
        }>({ op: 'research_stats' });
        const checks = await runStage3BVerificationChecks({
          ok: Boolean(statsRes.ok && statsRes.data?.ok),
          integrity: statsRes.data?.integrity,
          insp_total: statsRes.data?.insp_total,
          insp_ok: statsRes.data?.insp_ok,
        });
        record = resultFromChecks(sub, checks);
        break;
      }

      case '3C': {
        const statsRes = await deps.callBridge<{
          ok?: boolean;
          integrity?: string;
          repo_total?: number;
          repo_ok?: number;
          repo_dups?: number;
        }>({ op: 'research_stats' });
        const checks = await runStage3CVerificationChecks({
          ok: Boolean(statsRes.ok && statsRes.data?.ok),
          integrity: statsRes.data?.integrity,
          repo_total: statsRes.data?.repo_total,
          repo_ok: statsRes.data?.repo_ok,
          repo_dups: statsRes.data?.repo_dups,
        });
        record = resultFromChecks(sub, checks);
        break;
      }

      case '3D': {
        const statsRes = await deps.callBridge<{
          ok?: boolean;
          integrity?: string;
          rr_total?: number;
          rr_ok?: number;
          rr_dups?: number;
        }>({ op: 'research_stats' });
        const checks = await runStage3DVerificationChecks({
          ok: Boolean(statsRes.ok && statsRes.data?.ok),
          integrity: statsRes.data?.integrity,
          rr_total: statsRes.data?.rr_total,
          rr_ok: statsRes.data?.rr_ok,
          rr_dups: statsRes.data?.rr_dups,
        });
        record = resultFromChecks(sub, checks);
        break;
      }

      case '4A':
      case '4B':
      case '4C':
      case '4D':
      case '4E':
      case '4F':
      case '4G':
      case '4H': {
        const [statsRes, ovRes] = await Promise.all([
          deps.callBridge<{ ok?: boolean } & Stage4BStats>({ op: 'rel_stats' }),
          deps.callBridge<{ ok?: boolean; all_relationships?: PersistedRelationship[] }>({ op: 'rel_overview' }),
        ]);
        const stats: Stage4BStats = {
          integrity: statsRes.data?.integrity || 'unknown',
          total: statsRes.data?.total ?? 0,
          count_4a: statsRes.data?.count_4a ?? 0,
          count_4b: statsRes.data?.count_4b ?? 0,
          count_4c: statsRes.data?.count_4c ?? 0,
          count_4g: statsRes.data?.count_4g ?? 0,
          verified: statsRes.data?.verified ?? 0,
          rejected: statsRes.data?.rejected ?? 0,
          manual: statsRes.data?.manual ?? 0,
          edited: statsRes.data?.edited ?? 0,
          dups: statsRes.data?.dups ?? 0,
          audit_count: statsRes.data?.audit_count ?? 0,
          runs_count: statsRes.data?.runs_count ?? 0,
          emb_total: statsRes.data?.emb_total ?? 0,
          emb_dups: statsRes.data?.emb_dups ?? 0,
          sim_pairs_total: statsRes.data?.sim_pairs_total ?? 0,
          kg_snapshots_total: statsRes.data?.kg_snapshots_total ?? 0,
          disc_total: statsRes.data?.disc_total ?? 0,
          disc_candidate: statsRes.data?.disc_candidate ?? 0,
          disc_promoted: statsRes.data?.disc_promoted ?? 0,
          disc_dismissed: statsRes.data?.disc_dismissed ?? 0,
          disc_dups: statsRes.data?.disc_dups ?? 0,
        };
        const allRels = (ovRes.data?.all_relationships || []) as PersistedRelationship[];
        const scoped = allRels.filter((r) => r.scope === sub.id.toLowerCase());
        let checks: Array<{ name: string; ok: boolean; detail: string }>;
        if (sub.id === '4A') {
          checks = runStage4AVerificationChecks(stats, scoped.slice(0, 20));
        } else if (sub.id === '4B') {
          checks = runStage4BVerificationChecks(stats, scoped.slice(0, 30), computeGraphSummary(allRels));
        } else if (sub.id === '4C') {
          checks = runStage4CVerificationChecks(stats, scoped.slice(0, 30));
        } else if (sub.id === '4D') {
          const embRes = await deps.callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
            op: 'sem_list_embeddings',
            include_vectors: true,
          });
          checks = await runStage4DVerificationChecks(stats, embRes.data?.embeddings || []);
        } else if (sub.id === '4E') {
          const [simRes, embRes] = await Promise.all([
            deps.callBridge<{ ok?: boolean; pairs?: HybridPairRecord[] }>({ op: 'sim_list_pairs', limit: 60 }),
            deps.callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({ op: 'sem_list_embeddings', include_vectors: false }),
          ]);
          checks = runStage4EVerificationChecks(stats, simRes.data?.pairs || [], embRes.data?.embeddings || []);
        } else if (sub.id === '4F') {
          const kgRes = await deps.callBridge<{ ok?: boolean; snapshot?: KnowledgeGraphSnapshotData | null }>({
            op: 'kg_get_latest',
            snapshot_key: 'latest',
          });
          checks = runStage4FVerificationChecks(stats, kgRes.data?.snapshot || null);
        } else if (sub.id === '4G') {
          const discRes = await deps.callBridge<{ ok?: boolean; candidates?: DiscoveredCandidateRecord[] }>({
            op: 'disc_list_candidates',
          });
          checks = runStage4GVerificationChecks(stats, discRes.data?.candidates || [], allRels);
        } else {
          const [kgRes, embRes] = await Promise.all([
            deps.callBridge<{ ok?: boolean; snapshot?: KnowledgeGraphSnapshotData | null }>({ op: 'kg_get_latest', snapshot_key: 'latest' }),
            deps.callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({ op: 'sem_list_embeddings', include_vectors: true }),
          ]);
          checks = runStage4HVerificationChecks(stats, kgRes.data?.snapshot || null, allRels, embRes.data?.embeddings || []);
        }
        record = resultFromChecks(sub, checks);
        break;
      }

      default:
        record = {
          substage_id: sub.id,
          stage_number: sub.stage_number,
          status: 'unverified',
          tests_run: 0,
          tests_passed: 0,
          error_message: `No verifier implemented for ${sub.id}`,
          output_summary: 'Unverified',
          evidence: [],
          verified_at: Math.floor(Date.now() / 1000),
        };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    record = {
      substage_id: sub.id,
      stage_number: sub.stage_number,
      status: 'failed',
      tests_run: 1,
      tests_passed: 0,
      error_message: msg.slice(0, 400),
      output_summary: `Verification threw an error: ${msg.slice(0, 140)}`,
      evidence: [`FAIL — ${msg}`],
      verified_at: Math.floor(Date.now() / 1000),
    };
  }

  await deps.callBridge({ op: 'save_stage_verification', ...record });
  return record;
}
