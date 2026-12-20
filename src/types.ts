export type ProcessingStage =
  | 'queued'
  | 'downloading'
  | 'media_unavailable'
  | 'extracting_audio'
  | 'extracting_frames'
  | 'transcribing'
  | 'ocr_processing'
  | 'analysing'
  | 'completed'
  | 'retrying'
  | 'failed'
  | 'dependency_unavailable';

export interface ToolDiagnostic {
  id: string;
  name: string;
  available: boolean;
  version: string | null;
  provider: string;
  stage: string;
  install_method: string;
  health_check: string;
  installable_here: boolean;
}

export interface EnvStatus {
  python: string;
  ffmpeg: boolean;
  ffprobe: boolean;
  yt_dlp: boolean;
  tesseract: boolean;
  faster_whisper: boolean;
  ollama: boolean;
  ollama_models?: string[];
  db_path: string;
  db_abs_path?: string;
  media_dir?: string;
  schema_source: string;
  tools?: ToolDiagnostic[];
  local_capabilities?: {
    yt_dlp: boolean;
    ffmpeg: boolean;
    ffprobe: boolean;
    asr: boolean;
    ocr: boolean;
    summary: boolean;
    asr_provider: string;
    ocr_provider: string;
    summary_provider: string;
  };
}

export interface RetryJobInfo {
  status: 'idle' | 'running' | 'blocked_dependency' | 'failed' | 'completed';
  stage: string | null;
  attempt: number;
  last_failure_reason: string | null;
  last_run_at: number | null;
  next_action: string | null;
  missing_dependency: string | null;
  active_lease_until: number | null;
  reused_assets: string[];
}

export interface RetryResponse {
  retry_started?: boolean;
  already_running?: boolean;
  already_completed?: boolean;
  blocked_dependency?: boolean;
  stage?: string | null;
  attempt?: number;
  next_action?: string | null;
  missing_dependency?: string | null;
  message?: string;
  error?: string;
  code?: string;
  item?: ReelDetail;
}

export interface ReelSummary {
  shortcode: string;
  permalink: string;
  author: string | null;
  author_name: string | null;
  caption: string | null;
  title: string | null;
  summary: string | null;
  saved_at: number | null;
  published_at: number | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  state: string;
  processing_stage: ProcessingStage;
  resource_discovery_status?: ResourceDiscoveryStatus;
  resource_count?: number;
  fail_stage: string | null;
  fail_reason: string | null;
  media_note: string | null;
  has_media: boolean;
  thumb: string | null;
  video: string | null;
  audio: string | null;
  primary_tag: string | null;
  user_tags: string[];
  collections: string[];
  hashtags: string[];
  keywords: string[];
  has_transcript: boolean;
  has_ocr: boolean;
  frame_count: number;
  attempts?: number;
}

export interface VisualObservation {
  at_ms: number;
  text: string | null;
  urls: string[];
  frame: string | null;
}

export interface ReelAnalysis {
  title?: string;
  brief_summary?: string;
  detailed_summary?: string;
  main_subject?: string;
  topics?: string[];
  categories?: string[];
  keywords?: string[];
  tools_and_apps?: string[];
  websites?: string[];
  people_and_orgs?: string[];
  instructions?: string[];
  important_timestamps?: { at_ms: number; note: string }[];
}

export interface ExtractedEntities {
  websites: string[];
  apps: string[];
  products: string[];
  people: string[];
  organizations: string[];
  concepts: string[];
  resources: string[];
}

export interface ReelDetail extends ReelSummary {
  added_via: string | null;
  transcript: string | null;
  segments: [number, number, string][];
  asr_language: string | null;
  ocr_text: string | null;
  ocr_observations: VisualObservation[];
  analysis: ReelAnalysis | null;
  entities: ExtractedEntities;
  attempts: number;
  job?: RetryJobInfo;
  env: EnvStatus;
}

export interface StageStep {
  stage: string;
  label: string;
  state: 'done' | 'running' | 'waiting' | 'off' | 'failed';
  reason: string | null;
}

export interface ProgressResponse {
  shortcode: string;
  processing_stage: ProcessingStage;
  stages: StageStep[];
  job?: RetryJobInfo;
}

export interface Facet {
  name: string;
  count: number;
}

export const STAGE_META: Record<ProcessingStage, { label: string; color: string; busy?: boolean }> = {
  queued: { label: 'Queued', color: 'text-[#d9a043] border-[#d9a043]/40 bg-[#d9a043]/10', busy: true },
  downloading: { label: 'Downloading', color: 'text-[#e87a3d] border-[#e87a3d]/40 bg-[#e87a3d]/10', busy: true },
  media_unavailable: { label: 'Media unavailable', color: 'text-[#d9a043] border-[#d9a043]/40 bg-[#d9a043]/10' },
  extracting_audio: { label: 'Extracting audio', color: 'text-[#e87a3d] border-[#e87a3d]/40 bg-[#e87a3d]/10', busy: true },
  extracting_frames: { label: 'Extracting frames', color: 'text-[#e87a3d] border-[#e87a3d]/40 bg-[#e87a3d]/10', busy: true },
  transcribing: { label: 'Transcribing', color: 'text-[#e87a3d] border-[#e87a3d]/40 bg-[#e87a3d]/10', busy: true },
  ocr_processing: { label: 'OCR processing', color: 'text-[#e87a3d] border-[#e87a3d]/40 bg-[#e87a3d]/10', busy: true },
  analysing: { label: 'Analysing', color: 'text-[#e87a3d] border-[#e87a3d]/40 bg-[#e87a3d]/10', busy: true },
  retrying: { label: 'Retrying', color: 'text-[#e87a3d] border-[#e87a3d]/40 bg-[#e87a3d]/10', busy: true },
  completed: { label: 'Completed', color: 'text-[#4ea876] border-[#4ea876]/40 bg-[#4ea876]/10' },
  failed: { label: 'Failed', color: 'text-[#d45a4f] border-[#d45a4f]/40 bg-[#d45a4f]/10' },
  dependency_unavailable: { label: 'Dependency unavailable', color: 'text-[#d9a043] border-[#d9a043]/40 bg-[#d9a043]/10' },
};

export const RETRYABLE_STAGES: ReadonlySet<ProcessingStage> = new Set([
  'media_unavailable',
  'failed',
  'dependency_unavailable',
]);

// =============================================================================
// Stage 2: Resource Discovery Intelligence types
// =============================================================================

export type ResourceDiscoveryStatus = 'pending' | 'running' | 'completed' | 'partial' | 'failed';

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

export type VerificationStatus = 'unverified' | 'verified' | 'rejected' | 'needs_review';

export const RESOURCE_CATEGORIES: ResourceCategory[] = [
  'Websites',
  'Software',
  'AI tools',
  'Products',
  'Repositories',
  'Frameworks',
  'APIs',
  'Companies',
  'People',
  'Research',
  'Articles',
  'Concepts',
  'Other',
];

export const DISCOVERY_TYPE_LABELS: Record<DiscoveryType, string> = {
  explicit_mention: 'Explicit mention',
  visible_brand: 'Visible brand',
  visible_url: 'Visible URL',
  visual_product_match: 'Visual match',
  contextual_candidate: 'Contextual candidate',
  inferred_concept: 'Inferred concept',
};

export interface ResourceEvidence {
  id: number;
  source_type: 'caption' | 'transcript' | 'ocr' | 'url' | 'metadata' | 'analysis' | 'summary';
  excerpt: string;
  url: string | null;
  domain: string | null;
  at_ms: number | null;
  frame: string | null;
}

export interface SourcePageRecord {
  id: number;
  entity_id: number | null;
  shortcode?: string;
  original_url: string;
  normalized_url: string;
  domain: string;
  host_platform: string | null;
  page_kind: string;
  tracking_removed: number;
  http_status?: number | null;
  final_url?: string | null;
  page_title?: string | null;
  meta_description?: string | null;
  canonical_url_meta?: string | null;
  favicon_url?: string | null;
  enrichment_error?: string | null;
  last_checked_at?: number | null;
}

export type ResourceEnrichmentStatus = 'enriched' | 'partial' | 'failed' | 'unavailable';

export interface ResourceEnrichment {
  status: ResourceEnrichmentStatus;
  official_title: string | null;
  site_or_repo_name: string | null;
  description: string | null;
  canonical_url: string | null;
  domain: string | null;
  resource_type: string;
  preview_image: string | null;
  favicon_url: string | null;
  repo_owner: string | null;
  repo_name: string | null;
  repo_description: string | null;
  http_status: number | null;
  final_url: string | null;
  source: 'github_api' | 'html_meta' | null;
  last_checked_at: number;
  last_success_at: number | null;
  last_error: string | null;
  preserved_previous: boolean;
  cached?: boolean;
}

export interface DiscoveredResource {
  id: number;
  mention_id: number;
  canonical_key: string;
  name: string;
  category: ResourceCategory;
  entity_type: string;
  domain: string | null;
  canonical_url: string | null;
  description: string | null;
  discovery_type: DiscoveryType;
  discovery_method: string | null;
  confidence: number;
  verification_status: VerificationStatus;
  mention_status: 'active' | 'rejected';
  is_concept: boolean;
  notes: string | null;
  reel_count: number;
  evidence: ResourceEvidence[];
}

export interface ResourceCandidate {
  id: number;
  entity_id: number | null;
  candidate_name: string;
  possible_type: ResourceCategory;
  functionality_description: string;
  search_hypotheses: string[];
  supporting_transcript: string | null;
  supporting_ocr: string | null;
  discovery_method: DiscoveryType;
  confidence: number;
  identification_status: 'candidate' | 'confirmed' | 'rejected';
  verification_status: VerificationStatus;
  at_ms: number | null;
  frame: string | null;
}

export interface ReelResourcesResponse {
  shortcode: string;
  status: ResourceDiscoveryStatus;
  resources: DiscoveredResource[];
  candidates: ResourceCandidate[];
  source_pages: SourcePageRecord[];
}

export interface ResourceLibraryItem {
  id: number;
  canonical_key: string;
  name: string;
  category: ResourceCategory;
  entity_type: string;
  domain: string | null;
  canonical_url: string | null;
  description: string | null;
  discovery_method: string | null;
  confidence: number;
  verification_status: VerificationStatus;
  is_concept: boolean;
  notes: string | null;
  reel_count: number;
  created_at: number;
  updated_at: number;
  enrichment?: ResourceEnrichment | null;
  last_enriched_at?: number | null;
  reels: {
    shortcode: string;
    discovery_type: DiscoveryType;
    author: string | null;
    caption: string;
    thumb: string | null;
  }[];
}

export interface ResourceDetailResponse extends Omit<ResourceLibraryItem, 'reels'> {
  reels: {
    mention_id: number;
    shortcode: string;
    permalink: string;
    author: string | null;
    caption: string | null;
    summary: string | null;
    thumb: string | null;
    saved_at: number | null;
    discovery_type: DiscoveryType;
    confidence: number;
    status: 'active' | 'rejected';
    evidence: ResourceEvidence[];
  }[];
  source_pages: SourcePageRecord[];
}

// =============================================================================
// Health Diagnostics & Development Stages Dashboard types
// =============================================================================

export interface HealthResponse {
  ok: boolean;
  checked_at: number;
  last_ok_at: number | null;
  backend: {
    ok: boolean;
    runtime: string;
    pid: number;
    uptime_s: number;
  };
  python_bridge: {
    ok: boolean;
    binary: string;
    version: string | null;
    error: string | null;
  };
  sqlite: {
    ok: boolean;
    integrity: string;
    journal_mode?: string;
    db_path?: string;
    db_abs_path?: string;
    size_bytes?: number;
    counts?: Record<string, number>;
  };
  media_storage: {
    ok: boolean;
    readable: boolean;
    writable: boolean;
    media_dir?: string;
    media_abs_path?: string;
    video_files: number;
    thumb_files: number;
    audio_files: number;
    frame_files: number;
    orphaned_videos: string[];
  };
  resource_discovery: {
    ok: boolean;
    ner_model: string;
    ner_cached: boolean;
    load_error: string | null;
  };
  errors: string[];
}

export type StageImplStatus =
  | 'Completed'
  | 'Partially completed'
  | 'In progress'
  | 'Planned'
  | 'Blocked';

export type StageVerificationStatus = 'passed' | 'failed' | 'partial' | 'unverified';

export interface StageVerificationRecord {
  substage_id: string;
  stage_number: number;
  status: StageVerificationStatus;
  tests_run: number;
  tests_passed: number;
  error_message: string | null;
  output_summary: string | null;
  evidence: string[];
  verified_at: number | null;
}

export interface SubstageView {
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
  verification: StageVerificationRecord;
}

export interface StageView {
  number: number;
  title: string;
  description: string;
  implementation_status: StageImplStatus;
  total_substages: number;
  completed_count: number;
  pending_count: number;
  verified_passed_count: number;
  verified_failed_count: number;
  progress_pct: number;
  verification_status: StageVerificationStatus;
  last_verified_at: number | null;
  substages: SubstageView[];
}

export interface StagesApiResponse {
  stages: StageView[];
  totals: {
    total_stages: number;
    total_substages: number;
    implemented_substages: number;
    planned_substages: number;
    verified_passed: number;
    verified_failed: number;
  };
}

// =============================================================================
// Stage 1A: Universal Input Capture types
// =============================================================================

export type CaptureInputKind = 'url' | 'file';
export type CaptureStatus = 'captured' | 'linked_instagram';

export interface CaptureRecord {
  id: number;
  capture_key: string;
  input_kind: CaptureInputKind;
  original_url: string | null;
  original_filename: string | null;
  stored_filename: string | null;
  storage_rel_path: string | null;
  mime_type: string | null;
  file_ext: string | null;
  file_size_bytes: number | null;
  file_sha256: string | null;
  title: string | null;
  notes: string | null;
  capture_source: 'web_form' | 'api' | 'share_target';
  status: CaptureStatus;
  linked_shortcode: string | null;
  duplicate_count: number;
  created_at: number;
  updated_at: number;
}

export interface CapturesSummary {
  total_all: number;
  url_count: number;
  file_count: number;
  linked_instagram_count: number;
  duplicate_hits: number;
}

export interface CapturesListResponse {
  ok: boolean;
  captures: CaptureRecord[];
  total: number;
  summary: CapturesSummary;
}

export interface CaptureSubmitResponse {
  ok: boolean;
  added?: boolean;
  duplicate?: boolean;
  capture?: CaptureRecord;
  instagram_linked?: boolean;
  instagram_added?: boolean;
  error?: string;
  code?: string;
}

// =============================================================================
// Stage 1B: Source Identification & Normalization types
// =============================================================================

export type SourceType =
  | 'video'
  | 'social_post'
  | 'social_profile'
  | 'website'
  | 'article'
  | 'repository'
  | 'image'
  | 'document'
  | 'audio'
  | 'other';

export type SourceSupportStatus = 'supported' | 'limited' | 'unsupported';

export interface SourceCapabilities {
  supports_metadata: boolean;
  supports_media: boolean;
  supports_web_extract: boolean;
  supports_repo_extract: boolean;
  supports_doc_extract: boolean;
  supports_ocr: boolean;
  supports_transcription: boolean;
}

export interface SourceRecord {
  id: number;
  capture_id: number;
  canonical_key: string;
  original_input: string;
  platform: string;
  source_type: SourceType;
  normalized_url: string | null;
  canonical_url_hint: string | null;
  classification_method: string;
  confidence: number;
  uncertainty_note: string | null;
  support_status: SourceSupportStatus;
  is_supported: boolean;
  capabilities: SourceCapabilities;
  source_meta: Record<string, unknown>;
  tracking_params_removed: string[];
  linked_shortcode: string | null;
  classified_at: number;
  updated_at: number;
  capture_input_kind?: CaptureInputKind | null;
  capture_title?: string | null;
  capture_original_url?: string | null;
  capture_original_filename?: string | null;
  capture_status?: CaptureStatus | null;
}

export interface SourcesSummary {
  total_classified: number;
  pending_captures: number;
  supported_count: number;
  limited_count: number;
  unsupported_count: number;
  platform_count: number;
  unique_canonical_count: number;
  duplicate_canonical_groups: number;
  platforms: { name: string; count: number }[];
  source_types: { name: string; count: number }[];
}

export interface SourcesListResponse {
  ok: boolean;
  sources: SourceRecord[];
  total: number;
  summary: SourcesSummary;
}

export interface SourcePreviewResult {
  canonical_key: string;
  original_input: string;
  platform: string;
  source_type: SourceType;
  normalized_url: string | null;
  canonical_url_hint: string | null;
  classification_method: string;
  confidence: number;
  uncertainty_note: string | null;
  support_status: SourceSupportStatus;
  is_supported: boolean;
  capabilities: SourceCapabilities;
  source_meta: Record<string, unknown>;
  tracking_params_removed: string[];
}

// =============================================================================
// Stage 1C: Universal Metadata Extraction types
// =============================================================================

export type MetadataStatus = 'extracted' | 'partial' | 'unavailable' | 'failed';

export interface SourceMetadataRecord {
  id: number;
  source_id: number;
  capture_id: number;
  status: MetadataStatus;
  provider: string | null;
  title: string | null;
  description: string | null;
  author: string | null;
  author_url: string | null;
  site_name: string | null;
  canonical_url: string | null;
  published_at: string | null;
  language: string | null;
  thumbnail_url: string | null;
  favicon_url: string | null;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  http_status: number | null;
  final_url: string | null;
  extra: Record<string, unknown>;
  provenance: Record<string, string>;
  cache_key: string | null;
  cache_ttl_seconds: number;
  cached_until: number | null;
  extracted_at: number | null;
  last_checked_at: number;
  last_success_at: number | null;
  last_error: string | null;
  preserved_previous: boolean;
  attempt_count: number;
  platform?: string | null;
  source_type?: SourceType | null;
  original_input?: string | null;
  normalized_url?: string | null;
  canonical_key?: string | null;
  linked_shortcode?: string | null;
  capture_title?: string | null;
}

export interface MetadataSummary {
  total_rows: number;
  pending_sources: number;
  extracted_count: number;
  partial_count: number;
  unavailable_count: number;
  failed_count: number;
  preserved_count: number;
  providers: { name: string; count: number }[];
  platforms: { name: string; count: number }[];
}

export interface MetadataListResponse {
  ok: boolean;
  items: SourceMetadataRecord[];
  total: number;
  summary: MetadataSummary;
}

// =============================================================================
// Stage 1D: Video & Audio Intelligence (Media Lab) types
// =============================================================================

export type MediaAnalysisStatus = 'completed' | 'partial' | 'unavailable' | 'failed';
export type MediaAcquisitionStatus = 'acquired' | 'reused_local' | 'unavailable' | 'failed';
export type MediaAsrStatus = 'transcribed' | 'no_speech_detected' | 'no_audio_track' | 'skipped' | 'failed';

export interface MediaStageLogEntry {
  stage: 'acquire' | 'ffprobe' | 'extract_audio' | 'transcribe';
  status: 'ok' | 'skipped' | 'unavailable' | 'failed';
  duration_ms: number;
  detail: string;
}

export interface MediaProbeInfo {
  format_name: string | null;
  format_long_name: string | null;
  duration_seconds: number | null;
  bit_rate: number | null;
  size_bytes: number | null;
  has_video: boolean;
  has_audio: boolean;
  video_codec: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  audio_codec: string | null;
  sample_rate: number | null;
  channels: number | null;
  stream_count: number;
  tags: Record<string, string>;
}

export interface MediaAnalysisRecord {
  id: number;
  source_id: number;
  capture_id: number;
  status: MediaAnalysisStatus;
  acquisition_status: MediaAcquisitionStatus;
  acquisition_method: string | null;
  media_rel_path: string | null;
  audio_rel_path: string | null;
  media_size_bytes: number | null;
  audio_size_bytes: number | null;
  probe: MediaProbeInfo | null;
  duration_seconds: number | null;
  has_video: boolean;
  has_audio: boolean;
  width: number | null;
  height: number | null;
  transcript: string | null;
  segments: [number, number, string][];
  language: string | null;
  asr_model: string | null;
  asr_status: MediaAsrStatus;
  processing_ms: number;
  stage_log: MediaStageLogEntry[];
  last_error: string | null;
  preserved_previous: boolean;
  attempt_count: number;
  processed_at: number | null;
  last_checked_at: number;
  platform?: string | null;
  source_type?: SourceType | null;
  original_input?: string | null;
  normalized_url?: string | null;
  canonical_key?: string | null;
  linked_shortcode?: string | null;
  capture_title?: string | null;
  capture_input_kind?: CaptureInputKind | null;
  capture_original_filename?: string | null;
}

export interface MediaLabSummary {
  total_rows: number;
  eligible_total: number;
  pending_eligible: number;
  completed_count: number;
  partial_count: number;
  unavailable_count: number;
  failed_count: number;
  transcribed_count: number;
  with_audio_count: number;
  preserved_count: number;
}

export interface MediaLabDiagnostics {
  ffmpeg: { available: boolean; path: string | null; version: string | null };
  ffprobe: { available: boolean; path: string | null; version: string | null };
  yt_dlp: { available: boolean; path: string | null; version: string | null };
  whisper: { model: string; cached: boolean; cache_dir: string; engine: string };
  media_lab_dir_writable: boolean;
  checked_at: number;
}

export interface MediaLabEligibleItem {
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: SourceType;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode: string | null;
    capture_input_kind: CaptureInputKind;
    capture_original_filename: string | null;
    capture_mime_type: string | null;
    capture_title: string | null;
  };
  status: MediaAnalysisStatus | 'pending';
  acquisition_method: string | null;
  asr_status: MediaAsrStatus | null;
  has_audio_wav: boolean;
  processed_at: number | null;
  last_error: string | null;
}

export interface MediaLabListResponse {
  ok: boolean;
  items: MediaAnalysisRecord[];
  total: number;
  summary: MediaLabSummary;
  diagnostics: MediaLabDiagnostics;
}


