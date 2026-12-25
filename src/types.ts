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

export type DetectedModality =
  | 'article'
  | 'social_post'
  | 'product'
  | 'video'
  | 'audio'
  | 'images'
  | 'document'
  | 'repo'
  | 'links';

export interface ExternalMediaLink {
  url: string;
  kind: 'video' | 'hls' | 'audio' | 'original_post' | 'download';
  label: string;
  heavy_video?: boolean;
}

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
  // Enriched Extractor summary fields (optional)
  platform?: string | null;
  source_type?: SourceType | null;
  domain?: string | null;
  display_title?: string | null;
  summary?: string | null;
  thumbnail_url?: string | null;
  favicon_url?: string | null;
  detected_modalities?: DetectedModality[];
  external_media_links?: ExternalMediaLink[];
  word_count?: number;
  kept_frames_count?: number;
  has_audio?: boolean;
  has_video?: boolean;
  has_transcript?: boolean;
  has_product?: boolean;
  latest_run_id?: number | null;
  latest_run_status?: PipelineRunStatus | null;
  latest_run_stage?: PipelineStage | null;
  latest_run_at?: number | null;
  latest_run_error?: string | null;
  unresolved_errors_count?: number;
  deleted_at?: number | null;
}

export interface CapturesSummary {
  total_all: number;
  url_count: number;
  file_count: number;
  linked_instagram_count: number;
  duplicate_hits: number;
  recycle_bin_count?: number;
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

// =============================================================================
// Stage 1E: Frame-by-Frame Visual Intelligence (Visual Lab) types
// =============================================================================

export type VisualAnalysisStatus = 'completed' | 'partial' | 'unavailable' | 'failed';
export type VisualAcquisitionStatus = 'acquired' | 'reused_local' | 'unavailable' | 'failed';
export type FrameSampleReason = 'scene_change' | 'uniform' | 'image_source';
export type FrameKind = 'blank_or_solid' | 'text_heavy' | 'text_overlay' | 'visual_scene';

export interface VisualStageLogEntry {
  stage: 'acquire' | 'sample_frames' | 'analyze_frames' | 'ocr';
  status: 'ok' | 'skipped' | 'unavailable' | 'failed';
  duration_ms: number;
  detail: string;
}

export interface VisualFrameRecord {
  index: number;
  frame_filename: string;
  at_ms: number;
  sample_reason: FrameSampleReason;
  width: number | null;
  height: number | null;
  brightness: number;
  brightness_label: 'dark' | 'balanced' | 'bright';
  contrast: number;
  sharpness: number;
  sharpness_label: 'soft' | 'moderate' | 'sharp';
  is_blank: boolean;
  diff_from_prev: number | null;
  dominant_colors: string[];
  frame_kind: FrameKind;
  ocr_text: string;
  ocr_confidence: number | null;
  word_count: number;
  detected_urls: string[];
}

export interface VisualAnalysisSummaryMeta {
  avg_brightness: number | null;
  avg_sharpness: number | null;
  frames_with_text: number;
  total_words: number;
  blank_frames: number;
  dominant_palette: string[];
  text_density: 'none' | 'sparse' | 'moderate' | 'dense';
}

export interface VisualAnalysisRecord {
  id: number;
  source_id: number;
  capture_id: number;
  status: VisualAnalysisStatus;
  acquisition_status: VisualAcquisitionStatus;
  acquisition_method: string | null;
  media_rel_path: string | null;
  sampling_strategy: string;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  candidate_frames_count: number;
  kept_frames_count: number;
  dedup_dropped_count: number;
  scene_changes_detected: number;
  combined_ocr_text: string;
  detected_urls: string[];
  frames: VisualFrameRecord[];
  analysis_summary: VisualAnalysisSummaryMeta;
  ocr_engine: string | null;
  processing_ms: number;
  stage_log: VisualStageLogEntry[];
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

export interface VisualLabSummary {
  total_rows: number;
  eligible_total: number;
  pending_eligible: number;
  completed_count: number;
  partial_count: number;
  unavailable_count: number;
  failed_count: number;
  total_kept_frames: number;
  total_dedup_dropped: number;
  with_ocr_count: number;
  preserved_count: number;
}

export interface VisualLabDiagnostics {
  ffmpeg: { available: boolean; version: string | null };
  ffprobe: { available: boolean; version: string | null };
  yt_dlp: { available: boolean; path: string | null; version: string | null };
  tesseract: { available: boolean; version: string | null; lang_cached: boolean; cache_dir: string };
  visual_lab_dir_writable: boolean;
  checked_at: number;
}

export interface VisualLabEligibleItem {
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
  status: VisualAnalysisStatus | 'pending';
  acquisition_method: string | null;
  kept_frames_count: number;
  has_ocr: boolean;
  processed_at: number | null;
  last_error: string | null;
}

export interface VisualLabListResponse {
  ok: boolean;
  items: VisualAnalysisRecord[];
  total: number;
  summary: VisualLabSummary;
  diagnostics: VisualLabDiagnostics;
}

// =============================================================================
// Stage 1F: Webpage & Social Content Extraction (Web & Social Lab) types
// =============================================================================

export type WebExtractionStatus = 'extracted' | 'partial' | 'unavailable' | 'failed';

export interface WebHeading {
  level: 1 | 2 | 3;
  text: string;
}

export interface ProductDetails {
  asin?: string | null;
  isbn10?: string | null;
  isbn13?: string | null;
  title?: string | null;
  brand_or_author?: string | null;
  price?: string | null;
  currency?: string | null;
  availability?: string | null;
  rating?: number | null;
  review_count?: number | null;
  category?: string | null;
  image_url?: string | null;
  bullet_points?: string[];
  description?: string | null;
  specifications?: Record<string, string>;
}

export interface WebStructure {
  headings: WebHeading[];
  paragraph_count: number;
  list_item_count: number;
  code_block_count: number;
  table_count: number;
  product?: ProductDetails;
  media_manifest?: {
    hasVideo?: boolean;
    videoUrls?: string[];
    hasAudio?: boolean;
    audioUrls?: string[];
    hasImages?: boolean;
    imageUrls?: string[];
    hasDocument?: boolean;
    documentUrls?: string[];
  };
  [key: string]: unknown;
}

export interface WebExtractedLink {
  url: string;
  text: string;
  kind: 'internal' | 'external' | 'social' | 'repo';
}

export interface WebMediaRef {
  url: string;
  type: 'image' | 'video' | 'audio';
  alt: string | null;
}

export interface SocialComment {
  author: string;
  body: string;
  score: number | null;
  created_at: string | null;
}

export interface SocialMeta {
  platform: string;
  handle: string | null;
  subreddit: string | null;
  score: number | null;
  num_comments: number | null;
  external_link: string | null;
  comments: SocialComment[];
}

export interface WebExtractionRecord {
  id: number;
  source_id: number;
  capture_id: number;
  status: WebExtractionStatus;
  provider: string | null;
  title: string | null;
  author: string | null;
  site_name: string | null;
  canonical_url: string | null;
  published_at: string | null;
  language: string | null;
  excerpt: string | null;
  clean_text: string;
  word_count: number;
  reading_time_min: number;
  structure: WebStructure;
  links: WebExtractedLink[];
  media_refs: WebMediaRef[];
  social_meta: SocialMeta | null;
  provenance: Record<string, string>;
  http_status: number | null;
  final_url: string | null;
  cache_ttl_seconds: number;
  cached_until: number | null;
  extracted_at: number | null;
  last_checked_at: number;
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

export interface WebLabSummary {
  total_rows: number;
  eligible_total: number;
  pending_eligible: number;
  extracted_count: number;
  partial_count: number;
  unavailable_count: number;
  failed_count: number;
  total_words: number;
  preserved_count: number;
}

export interface WebLabEligibleItem {
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: SourceType;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode: string | null;
    capture_title: string | null;
  };
  status: WebExtractionStatus | 'pending';
  provider: string | null;
  word_count: number;
  extracted_at: number | null;
  last_error: string | null;
}

export interface WebLabListResponse {
  ok: boolean;
  items: WebExtractionRecord[];
  total: number;
  summary: WebLabSummary;
}

// =============================================================================
// Stage 1G: Repository & Document Extraction (Repo & Doc Lab) types
// =============================================================================

export type RepoDocKind = 'repository' | 'document';
export type RepoDocStatus = 'extracted' | 'partial' | 'unavailable' | 'failed';

export interface RepoDocHeading {
  level: 1 | 2 | 3;
  text: string;
}

export interface RepoDocStructure {
  headings: RepoDocHeading[];
  paragraph_count: number;
  list_item_count: number;
  code_block_count: number;
  table_count: number;
  code_languages: string[];
}

export interface RepoDocFileEntry {
  path: string;
  type: 'blob' | 'tree';
  size: number | null;
}

export interface RepoDocLink {
  url: string;
  text: string;
  kind: 'internal' | 'external' | 'social' | 'repo';
}

export interface RepoMeta {
  owner: string;
  repo: string;
  full_name: string;
  stars: number | null;
  forks: number | null;
  open_issues: number | null;
  watchers: number | null;
  archived: boolean;
  is_fork: boolean;
  homepage: string | null;
  topics: string[];
  languages: Record<string, number>;
  created_at: string | null;
  updated_at: string | null;
  pushed_at: string | null;
  readme_path: string | null;
  manifests: string[];
  dependencies: string[];
  tree_total_entries: number;
  tree_truncated: boolean;
  rate_limit_remaining: number | null;
}

export interface DocSheetSummary {
  name: string;
  row_count: number;
  col_count: number;
  sample_rows: string[][];
}

export interface DocMeta {
  mime_type: string | null;
  file_ext: string | null;
  creator: string | null;
  producer: string | null;
  subject: string | null;
  keywords: string[];
  created_at: string | null;
  modified_at: string | null;
  encrypted: boolean;
  has_text_layer: boolean;
  frontmatter: Record<string, string>;
  sheets: DocSheetSummary[];
  table_columns: string[];
  sample_rows: string[][];
  json_keys: string[];
}

export interface RepoDocExtractionRecord {
  id: number;
  source_id: number;
  capture_id: number;
  kind: RepoDocKind;
  status: RepoDocStatus;
  provider: string | null;
  title: string | null;
  description: string | null;
  owner_or_author: string | null;
  format_label: string | null;
  language: string | null;
  license: string | null;
  default_branch: string | null;
  canonical_url: string | null;
  clean_text: string;
  excerpt: string | null;
  word_count: number;
  char_count: number;
  line_count: number;
  page_count: number | null;
  reading_time_min: number;
  file_count: number;
  file_size_bytes: number | null;
  repo_meta: RepoMeta | null;
  doc_meta: DocMeta | null;
  structure: RepoDocStructure;
  file_tree: RepoDocFileEntry[];
  links: RepoDocLink[];
  provenance: Record<string, string>;
  http_status: number | null;
  final_url: string | null;
  cache_ttl_seconds: number;
  cached_until: number | null;
  extracted_at: number | null;
  last_checked_at: number;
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
  capture_input_kind?: CaptureInputKind | null;
  capture_original_filename?: string | null;
}

export interface RepoDocLabSummary {
  total_rows: number;
  eligible_total: number;
  pending_eligible: number;
  repo_count: number;
  doc_count: number;
  extracted_count: number;
  partial_count: number;
  unavailable_count: number;
  failed_count: number;
  total_words: number;
  total_files: number;
  preserved_count: number;
}

export interface RepoDocLabEligibleItem {
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: SourceType;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode: string | null;
    capture_input_kind: CaptureInputKind;
    capture_title: string | null;
    capture_original_filename: string | null;
    capture_mime_type: string | null;
  };
  status: RepoDocStatus | 'pending';
  kind: RepoDocKind;
  provider: string | null;
  format_label: string | null;
  word_count: number;
  file_count: number;
  extracted_at: number | null;
  last_error: string | null;
}

export interface RepoDocLabListResponse {
  ok: boolean;
  items: RepoDocExtractionRecord[];
  total: number;
  summary: RepoDocLabSummary;
}

// =============================================================================
// Stage 1H: Unified Content Understanding Lab types
// =============================================================================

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

export interface UnderstandingRecord {
  id: number;
  source_id: number;
  capture_id: number;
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
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  attempt_count: number;
  platform?: string | null;
  source_type?: SourceType | null;
  original_input?: string | null;
  normalized_url?: string | null;
  linked_shortcode?: string | null;
  capture_title?: string | null;
  capture_original_filename?: string | null;
}

export interface UnderstandingDiagnostics {
  summary_model: string;
  summary_cached: boolean;
  ner_model: string;
  ner_cached: boolean;
  transformers_available: boolean;
  checked_at: number;
}

export interface UnderstandingLabSummary {
  total_rows: number;
  eligible_total: number;
  pending_eligible: number;
  completed_count: number;
  partial_count: number;
  insufficient_count: number;
  failed_count: number;
  total_words: number;
  total_keywords: number;
  preserved_count: number;
  topics: { name: string; count: number }[];
}

export interface UnderstandingEligibleItem {
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: SourceType;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode: string | null;
    capture_title: string | null;
    capture_original_filename: string | null;
  };
  available_signals: string[];
  status: UnderstandingStatus | 'pending';
  total_input_words: number;
  summary_provider: string | null;
  analyzed_at: number | null;
  last_error: string | null;
}

export interface UnderstandingLabListResponse {
  ok: boolean;
  items: UnderstandingRecord[];
  total: number;
  summary: UnderstandingLabSummary;
  diagnostics: UnderstandingDiagnostics;
}

// =============================================================================
// Stage 1I: Unified Processing Pipeline Lab types
// =============================================================================

export type PipelineStage =
  | 'capture'
  | 'classify'
  | 'metadata'
  | 'media'
  | 'visual'
  | 'web'
  | 'repo_doc'
  | 'understanding';

export type PipelineRunStatus = 'queued' | 'running' | 'completed' | 'partial' | 'blocked' | 'failed' | 'cancelled';
export type PipelineStageStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'partial'
  | 'cached'
  | 'skipped'
  | 'blocked'
  | 'unavailable'
  | 'failed';

export interface PipelineStageDefinition {
  stage: PipelineStage;
  code: string;
  label: string;
  depends_on: PipelineStage[];
  max_retries: number;
}

export interface PipelineStageRunRecord {
  id: number;
  run_id: number;
  capture_id: number;
  source_id: number | null;
  stage: PipelineStage;
  depends_on: PipelineStage[];
  status: PipelineStageStatus;
  attempt_count: number;
  max_retries: number;
  is_applicable: boolean;
  input_hash: string | null;
  output_summary: string | null;
  error_message: string | null;
  duration_ms: number;
  started_at: number | null;
  finished_at: number | null;
  updated_at: number;
}

export interface PipelineEventRecord {
  id: number;
  run_id: number;
  stage: PipelineStage | null;
  level: 'info' | 'warn' | 'error';
  event_type: string;
  message: string;
  created_at: number;
}

export interface PipelineRunRecord {
  id: number;
  capture_id: number;
  source_id: number | null;
  idempotency_key: string | null;
  trigger: string;
  mode: 'normal' | 'force';
  status: PipelineRunStatus;
  current_stage: PipelineStage | null;
  stages_completed: number;
  stages_skipped: number;
  stages_failed: number;
  stages_total: number;
  attempt_count: number;
  retry_of_run_id: number | null;
  duration_ms: number;
  last_error: string | null;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
  updated_at: number;
  capture_title?: string | null;
  capture_original_url?: string | null;
  capture_original_filename?: string | null;
  capture_input_kind?: CaptureInputKind | null;
  platform?: string | null;
  source_type?: SourceType | null;
  linked_shortcode?: string | null;
  stages?: PipelineStageRunRecord[];
  events?: PipelineEventRecord[];
}

export interface PipelineCaptureMatrixItem {
  capture_id: number;
  input_kind: CaptureInputKind;
  title: string;
  original_url: string | null;
  original_filename: string | null;
  linked_shortcode: string | null;
  source_id: number | null;
  platform: string | null;
  source_type: SourceType | null;
  stage_states: Record<PipelineStage, string>;
  latest_run_id: number | null;
  latest_run_status: PipelineRunStatus | 'never_run';
  latest_run_duration_ms: number;
  latest_run_at: number | null;
}

export interface PipelineLabSummary {
  total_runs: number;
  captures_total: number;
  captures_covered: number;
  captures_pending: number;
  completed_runs: number;
  partial_runs: number;
  failed_runs: number;
  blocked_runs: number;
  running_runs: number;
  cached_or_skipped_stages: number;
  retried_stages: number;
  recovered_events: number;
}

export interface PipelineLabListResponse {
  ok: boolean;
  runs: PipelineRunRecord[];
  total: number;
  captures: PipelineCaptureMatrixItem[];
  summary: PipelineLabSummary;
  stage_definitions: PipelineStageDefinition[];
  active_capture_ids: number[];
}

// =============================================================================
// Stage 2A: Explicit Resource Discovery Lab types
// =============================================================================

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

export interface ExplicitResourceOccurrence {
  signal: string;
  method: string;
  raw_value: string;
  excerpt: string;
  url: string | null;
  link_text: string | null;
  at_ms: number | null;
  frame_filename: string | null;
}

export interface ExplicitResourceItem {
  id: number;
  source_id: number;
  capture_id: number;
  canonical_key: string;
  resource_type: ExplicitResourceType;
  display_name: string;
  canonical_url: string | null;
  domain: string | null;
  identifier: string | null;
  extraction_method: string;
  confidence: number;
  primary_signal: string;
  signals: string[];
  occurrence_count: number;
  tracking_params_removed: number;
  status: 'discovered' | 'needs_review';
  occurrences: ExplicitResourceOccurrence[];
  created_at: number;
  updated_at: number;
  platform?: string | null;
  source_type?: SourceType | null;
  capture_title?: string | null;
  linked_shortcode?: string | null;
  cross_source_count?: number;
}

export interface ExplicitDiscoveryRunRecord {
  id: number;
  source_id: number;
  capture_id: number;
  status: ExplicitDiscoveryStatus;
  input_hash: string | null;
  ner_used: boolean;
  ner_model: string | null;
  resource_count: number;
  occurrence_count: number;
  tracking_stripped_count: number;
  signal_counts: Record<string, number>;
  type_counts: Record<string, number>;
  warnings: string[];
  processing_ms: number;
  discovered_at: number | null;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  attempt_count: number;
  platform?: string | null;
  source_type?: SourceType | null;
  original_input?: string | null;
  normalized_url?: string | null;
  linked_shortcode?: string | null;
  capture_title?: string | null;
  capture_original_filename?: string | null;
  resources: ExplicitResourceItem[];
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

export interface ExplicitDiscoverySummary {
  sources_total: number;
  sources_discovered: number;
  sources_pending: number;
  completed_count: number;
  partial_count: number;
  no_resources_count: number;
  failed_count: number;
  total_resources: number;
  unique_canonical: number;
  shared_across_sources: number;
  total_occurrences: number;
  total_tracking_stripped: number;
  by_type: { name: string; count: number }[];
  by_signal: { name: string; count: number }[];
  top_shared: {
    canonical_key: string;
    display_name: string;
    resource_type: ExplicitResourceType;
    canonical_url: string | null;
    source_count: number;
    total_occurrences: number;
  }[];
}

export interface ExplicitDiscoveryListResponse {
  ok: boolean;
  items: ExplicitDiscoveryRunRecord[];
  total: number;
  summary: ExplicitDiscoverySummary;
  diagnostics: ExplicitDiscoveryDiagnostics;
}

export interface ExplicitDiscoveryEligibleItem {
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: SourceType;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode: string | null;
    capture_title: string | null;
    capture_original_filename: string | null;
  };
  available_signals: string[];
  status: ExplicitDiscoveryStatus | 'pending';
  resource_count: number;
  discovered_at: number | null;
}

export interface ExplicitResourcesFlatResponse {
  ok: boolean;
  resources: ExplicitResourceItem[];
  total: number;
}

// =============================================================================
// Stage 2B: Entity Recognition, Normalization & Deduplication Lab types
// =============================================================================

export type EntityLabCategory = 'person' | 'organization' | 'technology' | 'product' | 'location' | 'other';
export type EntityRunStatus = 'completed' | 'partial' | 'no_entities' | 'failed';
export type EntityVerificationStatus = 'auto_verified' | 'verified' | 'needs_review' | 'rejected';

export interface EntityLabEvidenceItem {
  signal: string;
  method: string;
  surface_form: string;
  excerpt: string;
  at_ms: number | null;
  frame_filename: string | null;
}

export interface RecognizedEntityRecord {
  id: number;
  source_id: number;
  capture_id: number;
  canonical_entity_id: number | null;
  canonical_key: string;
  canonical_name: string;
  category: EntityLabCategory;
  subcategory: string | null;
  normalized_form: string;
  surface_forms: string[];
  signals: string[];
  methods: string[];
  primary_method: string;
  confidence: number;
  mention_count: number;
  canonical_url: string | null;
  domain: string | null;
  verification_status: EntityVerificationStatus;
  evidence: EntityLabEvidenceItem[];
  created_at: number;
  updated_at: number;
  platform?: string | null;
  source_type?: SourceType | null;
  capture_title?: string | null;
  linked_shortcode?: string | null;
}

export interface EntityDedupLogRecord {
  id: number;
  source_id: number | null;
  canonical_entity_id: number | null;
  canonical_key: string;
  canonical_name: string;
  merged_surface_form: string;
  reason: string;
  signal: string;
  created_at: number;
  capture_title?: string | null;
  platform?: string | null;
}

export interface CanonicalEntitySourceRef {
  source_id: number;
  platform: string;
  source_type: SourceType;
  linked_shortcode: string | null;
  capture_title: string | null;
  mention_count: number;
  confidence: number;
  surface_forms: string[];
  signals: string[];
  evidence: EntityLabEvidenceItem[];
}

export interface CanonicalEntityRecord {
  id: number;
  canonical_key: string;
  canonical_name: string;
  category: EntityLabCategory;
  subcategory: string | null;
  normalized_form: string;
  aliases: string[];
  signals: string[];
  methods: string[];
  source_count: number;
  total_mentions: number;
  confidence: number;
  canonical_url: string | null;
  domain: string | null;
  verification_status: EntityVerificationStatus;
  merged_into_id: number | null;
  created_at: number;
  updated_at: number;
  sources?: CanonicalEntitySourceRef[];
}

export interface EntityRecognitionRunRecord {
  id: number;
  source_id: number;
  capture_id: number;
  status: EntityRunStatus;
  input_hash: string | null;
  ner_used: boolean;
  ner_model: string | null;
  entity_count: number;
  raw_mentions_count: number;
  dedup_collapsed_count: number;
  category_counts: Record<string, number>;
  signal_counts: Record<string, number>;
  warnings: string[];
  processing_ms: number;
  recognized_at: number | null;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  attempt_count: number;
  platform?: string | null;
  source_type?: SourceType | null;
  original_input?: string | null;
  normalized_url?: string | null;
  linked_shortcode?: string | null;
  capture_title?: string | null;
  capture_original_filename?: string | null;
  entities: RecognizedEntityRecord[];
  dedup_logs: EntityDedupLogRecord[];
}

export interface EntityRecognitionDiagnostics {
  engine: string;
  ner_model: string;
  ner_cached: boolean;
  ner_offline_only: boolean;
  transformers_available: boolean;
  supported_categories: EntityLabCategory[];
  dedup_strategies: string[];
  external_apis_used: boolean;
  checked_at: number;
}

export interface EntityRecognitionSummary {
  sources_total: number;
  sources_recognized: number;
  sources_pending: number;
  completed_count: number;
  partial_count: number;
  no_entities_count: number;
  failed_count: number;
  total_source_entities: number;
  canonical_total: number;
  multi_source_canonical: number;
  merged_canonical: number;
  total_raw_mentions: number;
  total_dedup_collapsed: number;
  total_dedup_actions: number;
  by_category: { name: string; count: number }[];
  by_signal: { name: string; count: number }[];
  top_canonical: CanonicalEntityRecord[];
}

export interface EntityLabListResponse {
  ok: boolean;
  items: EntityRecognitionRunRecord[];
  total: number;
  summary: EntityRecognitionSummary;
  diagnostics: EntityRecognitionDiagnostics;
}

export interface EntityLabEligibleItem {
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: SourceType;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode: string | null;
    capture_title: string | null;
    capture_original_filename: string | null;
  };
  available_signals: string[];
  status: EntityRunStatus | 'pending';
  entity_count: number;
  recognized_at: number | null;
}

export interface CanonicalEntitiesListResponse {
  ok: boolean;
  entities: CanonicalEntityRecord[];
  total: number;
}

export interface EntityDedupLogsResponse {
  ok: boolean;
  logs: EntityDedupLogRecord[];
  total: number;
}

// =============================================================================
// Stage 2C: Implicit Resource Discovery Lab types
// =============================================================================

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

export interface ImplicitResourceRecord {
  id: number;
  source_id: number;
  capture_id: number;
  canonical_implicit_id: number | null;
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
  created_at: number;
  updated_at: number;
  platform?: string | null;
  source_type?: SourceType | null;
  capture_title?: string | null;
  linked_shortcode?: string | null;
}

export interface ImplicitCanonicalSourceRef {
  source_id: number;
  platform: string;
  source_type: SourceType;
  linked_shortcode: string | null;
  capture_title: string | null;
  confidence: number;
  rationale: string;
  triggering_entities: string[];
  signals: string[];
  evidence: ImplicitEvidenceItem[];
}

export interface ImplicitCanonicalResourceRecord {
  id: number;
  canonical_key: string;
  display_name: string;
  resource_type: ImplicitResourceType;
  inference_type: ImplicitInferenceType;
  canonical_url: string | null;
  domain: string | null;
  source_count: number;
  confidence: number;
  rationale: string;
  triggering_entities: string[];
  signals: string[];
  curation_status: ImplicitCurationStatus;
  created_at: number;
  updated_at: number;
  sources?: ImplicitCanonicalSourceRef[];
}

export interface ImplicitDiscoveryRunRecord {
  id: number;
  source_id: number;
  capture_id: number;
  status: ImplicitRunStatus;
  input_hash: string | null;
  resource_count: number;
  inference_type_counts: Record<string, number>;
  resource_type_counts: Record<string, number>;
  signal_counts: Record<string, number>;
  warnings: string[];
  processing_ms: number;
  discovered_at: number | null;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  attempt_count: number;
  platform?: string | null;
  source_type?: SourceType | null;
  original_input?: string | null;
  normalized_url?: string | null;
  linked_shortcode?: string | null;
  capture_title?: string | null;
  capture_original_filename?: string | null;
  resources: ImplicitResourceRecord[];
}

export interface ImplicitDiscoveryDiagnostics {
  engine: string;
  inference_layers: string[];
  explicit_dedup_guard: boolean;
  local_models_present: string[];
  external_apis_used: boolean;
  checked_at: number;
}

export interface ImplicitDiscoverySummary {
  sources_total: number;
  sources_discovered: number;
  sources_pending: number;
  completed_count: number;
  partial_count: number;
  no_implicit_count: number;
  failed_count: number;
  total_source_links: number;
  canonical_total: number;
  multi_source_canonical: number;
  accepted_count: number;
  dismissed_count: number;
  suggested_count: number;
  by_inference_type: { name: string; count: number }[];
  by_resource_type: { name: string; count: number }[];
  by_signal: { name: string; count: number }[];
}

export interface ImplicitLabListResponse {
  ok: boolean;
  items: ImplicitDiscoveryRunRecord[];
  total: number;
  summary: ImplicitDiscoverySummary;
  diagnostics: ImplicitDiscoveryDiagnostics;
}

export interface ImplicitLabEligibleItem {
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: SourceType;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode: string | null;
    capture_title: string | null;
    capture_original_filename: string | null;
  };
  available_signals: string[];
  entity_count: number;
  explicit_count: number;
  status: ImplicitRunStatus | 'pending';
  resource_count: number;
  discovered_at: number | null;
}

export interface ImplicitCanonicalListResponse {
  ok: boolean;
  resources: ImplicitCanonicalResourceRecord[];
  total: number;
}

// =============================================================================
// Stage 2D: Unified Resource Classification Lab types
// =============================================================================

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

export interface ClassificationSourceLinkRef {
  source_id: number;
  origin_kind: UnifiedOriginKind;
  platform: string;
  source_type: SourceType;
  linked_shortcode: string | null;
  capture_title: string | null;
}

export interface ResourceClassificationRecord {
  id: number;
  origin_kind: UnifiedOriginKind;
  canonical_key: string;
  display_name: string;
  canonical_url: string | null;
  domain: string | null;
  prior_type: string;
  resource_type: UnifiedResourceType;
  category: string;
  subcategory: string;
  auto_resource_type: UnifiedResourceType;
  auto_category: string;
  auto_subcategory: string;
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
  review_status: ClassificationReviewStatus;
  override_type: string | null;
  override_category: string | null;
  override_subcategory: string | null;
  override_note: string | null;
  source_count: number;
  primary_source_id: number | null;
  implicit_canonical_id: number | null;
  created_at: number;
  updated_at: number;
  sources?: ClassificationSourceLinkRef[];
}

export interface ResourceClassificationRunRecord {
  id: number;
  source_id: number;
  capture_id: number;
  status: ClassificationRunStatus;
  input_hash: string | null;
  explicit_count: number;
  implicit_count: number;
  total_classified: number;
  model_used: string | null;
  type_counts: Record<string, number>;
  category_counts: Record<string, number>;
  warnings: string[];
  processing_ms: number;
  classified_at: number | null;
  last_checked_at: number;
  last_error: string | null;
  preserved_previous: boolean;
  attempt_count: number;
  platform?: string | null;
  source_type?: SourceType | null;
  original_input?: string | null;
  normalized_url?: string | null;
  linked_shortcode?: string | null;
  capture_title?: string | null;
  capture_original_filename?: string | null;
  classifications: ResourceClassificationRecord[];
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

export interface ResourceClassificationSummary {
  sources_total: number;
  sources_classified: number;
  sources_pending: number;
  completed_count: number;
  partial_count: number;
  no_resources_count: number;
  failed_count: number;
  total_classified: number;
  explicit_classified: number;
  implicit_classified: number;
  total_source_links: number;
  avg_confidence: number;
  verified_count: number;
  overridden_count: number;
  auto_classified_count: number;
  by_origin: { name: string; count: number }[];
  by_type: { name: string; count: number }[];
  by_category: { name: string; count: number }[];
  by_subcategory: { name: string; count: number }[];
  by_method: { name: string; count: number }[];
}

export interface ClassificationLabListResponse {
  ok: boolean;
  items: ResourceClassificationRunRecord[];
  total: number;
  summary: ResourceClassificationSummary;
  diagnostics: ClassificationDiagnostics;
}

export interface ClassificationLabEligibleItem {
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: SourceType;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode: string | null;
    capture_title: string | null;
    capture_original_filename: string | null;
  };
  explicit_count: number;
  implicit_count: number;
  total_resources: number;
  status: ClassificationRunStatus | 'pending';
  total_classified: number;
  classified_at: number | null;
}

export interface ClassifiedResourcesListResponse {
  ok: boolean;
  resources: ResourceClassificationRecord[];
  total: number;
}

// =============================================================================
// Stage 2E: Central Resource Registry Lab types
// =============================================================================

export type RegistryOriginScope = 'explicit' | 'implicit' | 'hybrid';
export type RegistryCurationStatus = 'active' | 'verified' | 'archived';

export interface CentralResourceAliasItem {
  id: number;
  alias_kind: 'canonical_key' | 'url' | 'name' | 'repo_slug';
  alias_value: string;
  normalized_value: string;
  stage_origin: string;
  is_primary: boolean;
  classification_id: number | null;
}

export interface CentralResourceSourceRef {
  source_id: number;
  capture_id: number;
  stage_origin: string;
  origin_record_id: number | null;
  confidence: number;
  platform: string;
  source_type: SourceType;
  linked_shortcode: string | null;
  capture_title: string | null;
  original_input: string | null;
}

export interface CentralResourceEntityRef {
  canonical_entity_id: number;
  match_reason: string;
  similarity: number;
  canonical_key: string;
  canonical_name: string;
  category: EntityLabCategory;
  subcategory: string | null;
  source_count: number;
  total_mentions: number;
}

export interface CentralResourceEvidenceSummary {
  triggering_entities?: string[];
  classification_methods?: string[];
  rationales?: string[];
  prior_keys?: string[];
  top_evidence?: ClassificationEvidenceItem[];
  alternatives?: ClassificationAlternative[];
}

export interface CentralResourceRecord {
  id: number;
  registry_key: string;
  canonical_name: string;
  canonical_url: string | null;
  normalized_url: string | null;
  domain: string | null;
  resource_type: string;
  category: string;
  subcategory: string;
  origin_scope: RegistryOriginScope;
  confidence: number;
  source_count: number;
  alias_count: number;
  entity_count: number;
  explicit_count: number;
  implicit_count: number;
  classification_count: number;
  evidence_summary: CentralResourceEvidenceSummary;
  signals: string[];
  curation_status: RegistryCurationStatus;
  merged_into_id: number | null;
  primary_classification_id: number | null;
  implicit_canonical_id: number | null;
  created_at: number;
  updated_at: number;
  aliases: CentralResourceAliasItem[];
  source_links: CentralResourceSourceRef[];
  entity_links: CentralResourceEntityRef[];
}

export interface CentralRegistryMergeCandidate {
  id: number;
  left_registry_id: number;
  right_registry_id: number;
  left_key: string;
  right_key: string;
  left_name: string;
  right_name: string;
  left_type: string;
  right_type: string;
  left_category: string;
  right_category: string;
  left_domain: string | null;
  right_domain: string | null;
  left_scope: RegistryOriginScope;
  right_scope: RegistryOriginScope;
  left_sources: number;
  right_sources: number;
  similarity: number;
  reason: string;
  shared_signals: string[];
  status: 'pending' | 'merged' | 'dismissed';
}

export interface CentralRegistryMergeLog {
  id: number;
  merge_kind: 'auto_dedup' | 'manual_merge' | 'split_unmerge';
  target_registry_id: number | null;
  target_key: string;
  target_name: string;
  source_registry_id: number | null;
  source_key: string;
  source_name: string;
  similarity: number;
  reason: string;
  status: 'active' | 'reverted';
  created_at: number;
}

export interface CentralRegistryRunRecord {
  id: number;
  input_hash: string;
  trigger: string;
  status: string;
  input_classifications_count: number;
  input_explicit_count: number;
  input_implicit_count: number;
  input_entities_count: number;
  canonical_count: number;
  hybrid_count: number;
  aliases_collapsed: number;
  entity_links_count: number;
  source_links_count: number;
  merge_candidates_count: number;
  auto_merges_count: number;
  manual_merges_preserved: number;
  warnings: string[];
  processing_ms: number;
  created_at: number;
}

export interface CentralRegistrySummary {
  total_canonical: number;
  input_classifications: number;
  explicit_only: number;
  implicit_only: number;
  hybrid_count: number;
  verified_count: number;
  archived_count: number;
  total_aliases: number;
  aliases_collapsed: number;
  total_source_links: number;
  multi_source_count: number;
  total_entity_links: number;
  entity_linked_resources: number;
  pending_merge_candidates: number;
  total_merges: number;
  avg_confidence: number;
  last_synced_at: number | null;
  by_origin_scope: { name: string; count: number }[];
  by_type: { name: string; count: number }[];
  by_category: { name: string; count: number }[];
}

export interface CentralRegistryDiagnostics {
  engine: string;
  dedup_strategies: string[];
  offline_only: boolean;
  external_apis_used: boolean;
  adopted_dependencies: AdoptedDependencyInfo[];
  checked_at: number;
}

export interface CentralRegistryLabResponse {
  ok: boolean;
  items: CentralResourceRecord[];
  total: number;
  runs: CentralRegistryRunRecord[];
  merge_candidates: CentralRegistryMergeCandidate[];
  merge_logs: CentralRegistryMergeLog[];
  summary: CentralRegistrySummary;
  diagnostics?: CentralRegistryDiagnostics;
}

// ==========================================
// Stage 2F: Evidence Mapping Types
// ==========================================

export type EvidenceMentionKind =
  | 'verbatim_url'
  | 'verbatim_name'
  | 'alias_mention'
  | 'domain_citation'
  | 'ocr_frame'
  | 'audio_transcript'
  | 'repo_manifest'
  | 'repo_doc'
  | 'web_excerpt'
  | 'metadata'
  | 'content_takeaway'
  | 'entity_mention'
  | 'inference_clue';

export type EvidenceLocationType =
  | 'timestamp'
  | 'frame'
  | 'line'
  | 'section'
  | 'meta_tag'
  | 'inferential';

export type EvidenceQualityFlag =
  | 'corroborated'
  | 'single_source'
  | 'weak_context'
  | 'missing_verbatim'
  | 'inferred_only';

export type EvidenceStatus =
  | 'active'
  | 'verified'
  | 'pinned'
  | 'suppressed'
  | 'disputed';

export type EvidenceConflictType =
  | 'domain_mismatch'
  | 'type_mismatch'
  | 'url_mismatch'
  | 'author_mismatch';

export type EvidenceConflictSeverity = 'high' | 'medium' | 'low';

export type EvidenceConflictStatus = 'pending' | 'resolved' | 'dismissed';

export interface EvidenceItemRecord {
  id: number;
  registry_id: number;
  source_id: number;
  capture_id: number;
  evidence_key: string;
  stage_origin: string;
  mention_kind: EvidenceMentionKind;
  location_type: EvidenceLocationType;
  location_value: string;
  timestamp_ms: number | null;
  frame_index: number | null;
  frame_filename: string | null;
  line_number: number | null;
  verbatim_snippet: string;
  context_window: string;
  confidence_score: number;
  is_primary: boolean;
  is_corroborated: boolean;
  quality_flag: EvidenceQualityFlag;
  status: EvidenceStatus;
  occurrence_count: number;
  curator_note: string | null;
  created_at: number;
  updated_at: number;
  canonical_name?: string | null;
  resource_type?: string | null;
  category?: string | null;
  platform?: string | null;
  source_type?: string | null;
  capture_title?: string | null;
  linked_shortcode?: string | null;
}

export interface EvidenceConflictRecord {
  id: number;
  registry_id: number;
  conflict_type: EvidenceConflictType;
  severity: EvidenceConflictSeverity;
  left_evidence_id: number | null;
  right_evidence_id: number | null;
  left_value: string;
  right_value: string;
  explanation: string;
  status: EvidenceConflictStatus;
  resolution_choice: string | null;
  resolution_note: string | null;
  resolved_at: number | null;
  created_at: number;
  canonical_name?: string | null;
  resource_type?: string | null;
}

export interface EvidenceAuditLogRecord {
  id: number;
  evidence_id: number | null;
  conflict_id: number | null;
  registry_id: number;
  action: string;
  previous_status: string | null;
  new_status: string | null;
  reason: string | null;
  created_at: number;
  canonical_name?: string | null;
}

export interface EvidenceMappingRunRecord {
  id: number;
  input_hash: string;
  trigger: string;
  status: string;
  total_evidence_count: number;
  resources_covered: number;
  resources_total: number;
  coverage_rate: number;
  verbatim_count: number;
  corroborated_resources_count: number;
  conflicts_detected: number;
  suppressed_count: number;
  warnings: string[];
  processing_ms: number;
  created_at: number;
}

export interface EvidenceMappingSummary {
  total_evidence_count: number;
  resources_covered: number;
  resources_total: number;
  coverage_rate: number;
  verbatim_count: number;
  corroborated_resources_count: number;
  duplicates_collapsed?: number;
  missing_verbatim_count?: number;
  conflicts_detected: number;
  unresolved_conflicts: number;
  suppressed_count: number;
  verified_count: number;
  pinned_count: number;
  by_stage: { name: string; count: number }[];
  by_kind: { name: string; count: number }[];
  by_quality: { name: string; count: number }[];
}

export interface EvidenceDiagnostics {
  engine: string;
  mapping_strategies: string[];
  offline_only: boolean;
  external_apis_used: boolean;
  adopted_dependencies: AdoptedDependencyInfo[];
  checked_at: number;
}

export interface EvidenceLabResponse {
  ok: boolean;
  items: EvidenceItemRecord[];
  total: number;
  summary: EvidenceMappingSummary;
  conflicts: EvidenceConflictRecord[];
  audit_logs: EvidenceAuditLogRecord[];
  runs: EvidenceMappingRunRecord[];
  diagnostics?: EvidenceDiagnostics;
}

export interface EvidenceResourceDetailResponse {
  ok: boolean;
  resource: CentralResourceRecord;
  evidence: EvidenceItemRecord[];
  conflicts: EvidenceConflictRecord[];
  audit_logs: EvidenceAuditLogRecord[];
}

// Stage 2G: Resource Management Lab types
export interface ManagedResourceRecord extends CentralResourceRecord {
  deleted_at?: number | null;
  deleted_reason?: string | null;
  archived_at?: number | null;
  is_pinned?: boolean;
  curator_notes?: string | null;
  user_tags?: string[];
  created_by?: 'pipeline' | 'manual' | 'import' | string;
  external_metadata?: Record<string, unknown> | null;
  external_enriched_at?: number | null;
  version?: number;
  evidence_count?: number;
  open_conflict_count?: number;
}

export interface JsonPatchOperation {
  op: string;
  path: string;
  value?: unknown;
  from?: string;
}

export interface ResourceAuditLogRecord {
  id: number;
  registry_id: number | null;
  canonical_name?: string | null;
  action: string;
  actor: string;
  summary: string;
  patch: JsonPatchOperation[];
  previous_snapshot?: Record<string, unknown> | null;
  new_snapshot?: Record<string, unknown> | null;
  can_rollback: boolean;
  batch_id?: string | null;
  created_at: number;
}

export interface ResourceMaintenanceRunRecord {
  id: number;
  action: string;
  findings: Record<string, unknown>;
  fixes_applied: number;
  duration_ms: number;
  created_at: number;
}

export interface ManagementSummary {
  total_all: number;
  active_count: number;
  verified_count: number;
  archived_count: number;
  deleted_count: number;
  pinned_count: number;
  manual_count: number;
  enriched_count: number;
  missing_url_count: number;
  alias_total: number;
  audit_total: number;
  evidence_total: number;
  open_conflicts_total: number;
}

export interface ManagementDiagnostics {
  engine: string;
  offline_only: boolean;
  paid_apis_used: boolean;
  public_enrichment_interfaces: {
    id: string;
    name: string;
    auth_required: boolean;
    docs: string;
    rate_limit: string;
  }[];
  safeguards: string[];
  adopted_dependencies: AdoptedDependencyInfo[];
  checked_at: number;
}

export interface ManagementLabResponse {
  ok: boolean;
  items: ManagedResourceRecord[];
  total: number;
  summary: ManagementSummary;
  facets: {
    categories: string[];
    resource_types: string[];
    tags: string[];
  };
  audit_logs: ResourceAuditLogRecord[];
  maintenance_runs: ResourceMaintenanceRunRecord[];
  merges: {
    id: number;
    merge_kind: string;
    target_registry_id: number | null;
    target_key: string;
    target_name: string;
    source_registry_id: number | null;
    source_key: string;
    source_name: string;
    similarity: number;
    reason: string;
    status: string;
    created_at: number;
  }[];
  diagnostics?: ManagementDiagnostics;
}

export interface ManagementResourceDetailResponse {
  ok: boolean;
  item: ManagedResourceRecord;
  evidence: EvidenceItemRecord[];
  conflicts: EvidenceConflictRecord[];
  audit_logs: ResourceAuditLogRecord[];
  merges: {
    id: number;
    merge_kind: string;
    target_registry_id: number | null;
    target_name: string;
    source_registry_id: number | null;
    source_name: string;
    reason: string;
    status: string;
    created_at: number;
  }[];
}

export interface ManagementEnrichPreviewResponse {
  ok: boolean;
  supported: boolean;
  provider?: 'github' | 'npm' | 'pypi' | 'crossref';
  endpoint?: string;
  fetched_at?: number;
  offline_fallback?: boolean;
  message?: string;
  metadata?: Record<string, unknown>;
  suggested_updates?: {
    canonical_name?: string;
    canonical_url?: string;
    category?: string;
    subcategory?: string;
    curator_notes?: string;
    user_tags?: string[];
  };
}

export interface CaptureFullPayload {
  ok?: boolean;
  capture: CaptureRecord;
  source: SourceRecord | null;
  metadata: SourceMetadataRecord | null;
  media: MediaAnalysisRecord | null;
  universal_media?: Record<string, unknown> | null;
  visual: VisualAnalysisRecord | null;
  web: WebExtractionRecord | null;
  repo_doc: RepoDocExtractionRecord | null;
  understanding: UnderstandingRecord | null;
  pipeline_runs: PipelineRunRecord[];
  errors: Record<string, unknown>[];
  errors_total: number;
  detected_modalities?: DetectedModality[];
  external_media_links?: ExternalMediaLink[];
  stage2?: Record<string, unknown>;
}






