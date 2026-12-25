import crypto from 'node:crypto';
import os from 'node:os';
import { z } from 'zod';

export type Stage1Code = '1A' | '1B' | '1C' | '1D' | '1E' | '1F' | '1G' | '1H' | '1I';

export type Stage1OutcomeKind =
  | 'failure'
  | 'partial'
  | 'blocked'
  | 'unavailable'
  | 'not_applicable'
  | 'recovered'
  | 'expected_control'
  | 'client_rejection';

export type Stage1ErrorSeverity = 'low' | 'medium' | 'high' | 'critical';

export type Stage1ResolutionStatus =
  | 'open'
  | 'retrying'
  | 'recovered'
  | 'ignored'
  | 'unresolved'
  | 'blocked_external'
  | 'not_applicable'
  | 'expected'
  | 'client_rejected';

export type Stage1ErrorCategory =
  | 'network'
  | 'dns'
  | 'http'
  | 'auth'
  | 'rate_limit'
  | 'bot_protection'
  | 'timeout'
  | 'cancelled'
  | 'malformed_response'
  | 'unsupported_format'
  | 'corrupted_file'
  | 'missing_dependency'
  | 'missing_model'
  | 'parse_error'
  | 'ocr_error'
  | 'transcription_error'
  | 'resource_limit'
  | 'database_error'
  | 'concurrency'
  | 'validation'
  | 'insufficient_content'
  | 'dependency_blocked'
  | 'silent_failure'
  | 'stuck_job'
  | 'false_success'
  | 'unexpected';

export function isExpectedControlOutcome(
  outcomeKind?: string | null,
  category?: string | null,
  resolutionStatus?: string | null
): boolean {
  return (
    outcomeKind === 'expected_control' ||
    resolutionStatus === 'expected' ||
    category === 'cancelled' ||
    category === 'concurrency'
  );
}

export interface ClassifiedStage1Error {
  stage: Stage1Code;
  module_name: string;
  operation: string;
  outcome_kind: Stage1OutcomeKind;
  error_code: string;
  category: Stage1ErrorCategory;
  root_cause: string;
  severity: Stage1ErrorSeverity;
  retryable: boolean;
  affected_output: string | null;
  original_message: string;
  stack_trace: string | null;
  actionable_hint: string;
  fallback_used: string | null;
  diagnostic_context: Record<string, unknown>;
  fingerprint: string;
  retry_after_ms?: number | null;
}

export interface Stage1ErrorEventInput {
  stage: Stage1Code;
  module_name: string;
  source_id?: number | null;
  capture_id?: number | null;
  run_id?: number | null;
  operation: string;
  error?: unknown;
  outcome_kind?: Stage1OutcomeKind;
  error_code?: string;
  category?: Stage1ErrorCategory;
  root_cause?: string;
  severity?: Stage1ErrorSeverity;
  retryable?: boolean;
  affected_output?: string | null;
  actionable_hint?: string;
  fallback_used?: string | null;
  diagnostic_context?: Record<string, unknown>;
  http_status?: number | null;
  headers?: Record<string, unknown> | Headers | null;
  url?: string | null;
  attempt_number?: number;
  resolution_status?: Stage1ResolutionStatus;
  is_synthetic?: boolean;
}

export interface Stage1ErrorRecord {
  id: number;
  fingerprint: string;
  stage: Stage1Code;
  module_name: string;
  source_id: number | null;
  capture_id: number | null;
  run_id: number | null;
  operation: string;
  outcome_kind: Stage1OutcomeKind;
  error_code: string;
  category: Stage1ErrorCategory;
  root_cause: string;
  severity: Stage1ErrorSeverity;
  retryable: boolean;
  affected_output: string | null;
  original_message: string;
  stack_trace: string | null;
  actionable_hint: string;
  fallback_used: string | null;
  diagnostic_context: Record<string, unknown>;
  attempt_number: number;
  resolution_status: Stage1ResolutionStatus;
  is_synthetic: boolean;
  occurred_at: number;
  resolved_at: number | null;
  recovery_actions?: Stage1RecoveryAction[];
}

export interface Stage1RecoveryAction {
  id: number;
  error_event_id: number;
  action_type: string;
  status: string;
  attempt_number: number;
  backoff_ms: number | null;
  detail: string | null;
  previous_resolution: string | null;
  new_resolution: string | null;
  created_at: number;
}

export interface BridgeLikeResult<T = Record<string, unknown>> {
  ok: boolean;
  code: number;
  data: T;
}

export type BridgeCaller = <T = Record<string, unknown>>(
  payload: Record<string, unknown>
) => Promise<BridgeLikeResult<T>>;

// ── Zod schemas for Observatory API ────────────────────────────────────────

export const ObservatoryStatusActionSchema = z.object({
  action: z.enum(['mark_resolved', 'mark_ignored', 'reopen']),
  detail: z.string().trim().max(500).optional(),
});

export const ObservatoryAuditSchema = z.object({
  stale_after_seconds: z.number().int().min(60).max(86400).default(300),
  auto_recover_stale: z.boolean().default(false),
});

export const ObservatoryInjectSchema = z.object({
  stages: z.array(z.enum(['1A', '1B', '1C', '1D', '1E', '1F', '1G', '1H', '1I'])).optional(),
  persist: z.boolean().default(true),
});

// ── Secret & sensitive header redaction ────────────────────────────────────

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-access-token)\s*[:=]\s*[^\s,;"'}\]]+/gi, '$1=[REDACTED]'],
  [/(bearer|basic)\s+[a-z0-9._\-+/=]{8,}/gi, '$1 [REDACTED]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bAIza[0-9A-Za-z\-_]{20,}\b/g, '[REDACTED_API_KEY]'],
  [/\bsk-[A-Za-z0-9\-_]{16,}\b/g, '[REDACTED_API_KEY]'],
  [/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b/g, '[REDACTED_JWT]'],
  [/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]:[REDACTED]@'],
  [/([?&](?:api_key|apikey|token|access_token|secret|client_secret|password|passwd|sig|signature|auth)=)[^&\s]+/gi, '$1[REDACTED]'],
];

const SENSITIVE_KEY_SET = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'api_key',
  'apikey',
  'token',
  'access_token',
  'refresh_token',
  'client_secret',
  'secret',
  'password',
  'passwd',
  'credential',
  'credentials',
  'private_key',
  'session',
  'sessionid',
]);

export function redactText(raw: unknown, maxLen = 2000): string {
  let out = String(raw ?? '');
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  if (out.length > maxLen) {
    out = `${out.slice(0, maxLen)}…[truncated]`;
  }
  return out;
}

export function redactUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.username) parsed.username = 'REDACTED';
    if (parsed.password) parsed.password = 'REDACTED';
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_KEY_SET.has(key.toLowerCase())) {
        parsed.searchParams.set(key, 'REDACTED');
      }
    }
    return redactText(parsed.toString(), 600);
  } catch {
    return redactText(raw, 600);
  }
}

export function redactHeaders(
  headers: Record<string, unknown> | Headers | null | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const entries: Array<[string, unknown]> =
    typeof (headers as Headers).forEach === 'function'
      ? (() => {
          const arr: Array<[string, unknown]> = [];
          (headers as Headers).forEach((v, k) => arr.push([k, v]));
          return arr;
        })()
      : Object.entries(headers as Record<string, unknown>);
  for (const [k, v] of entries.slice(0, 40)) {
    const key = String(k);
    if (SENSITIVE_KEY_SET.has(key.toLowerCase()) || key.toLowerCase().includes('secret') || key.toLowerCase().includes('token')) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactText(v, 240);
    }
  }
  return out;
}

export function redactObject(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[max_depth]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') return Number.isFinite(value as number) || typeof value === 'boolean' ? value : String(value);
  if (typeof value === 'string') return redactText(value, 1000);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactText(value.message, 800),
      code: (value as NodeJS.ErrnoException).code ?? undefined,
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactObject(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 60)) {
      const lower = k.toLowerCase();
      if (SENSITIVE_KEY_SET.has(lower) || lower === 'headers') {
        out[k] = lower === 'headers' ? redactHeaders(v as Record<string, unknown>) : '[REDACTED]';
      } else if (lower.includes('url') && typeof v === 'string') {
        out[k] = redactUrl(v);
      } else {
        out[k] = redactObject(v, depth + 1);
      }
    }
    return out;
  }
  return redactText(value, 400);
}

export function redactStack(stack: string | null | undefined): string | null {
  if (!stack) return null;
  return redactText(stack, 5000);
}

export function computeFingerprint(
  stage: Stage1Code,
  errorCode: string,
  category: Stage1ErrorCategory,
  rootCause: string,
  operation: string
): string {
  const norm = `${stage}|${errorCode.toUpperCase()}|${category}|${rootCause}|${operation}`;
  return crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 24);
}

// ── In-memory fallback ring buffer (protects telemetry if SQLite fails) ───

const MAX_FALLBACK_BUFFER = 100;
const fallbackErrorBuffer: Array<{ ts: number; stage: Stage1Code; error_code: string; message: string; reason: string }> = [];

export function getFallbackBufferSnapshot() {
  return {
    count: fallbackErrorBuffer.length,
    capacity: MAX_FALLBACK_BUFFER,
    recent: fallbackErrorBuffer.slice(-15).reverse(),
  };
}

// ── Concurrency locks & active cancellation registry ──────────────────────

const activeCaptureLocks = new Map<number, { runId: number; startedAt: number }>();
const activeRunControllers = new Map<number, AbortController>();

export function acquireCaptureLock(captureId: number, runId: number): { ok: true } | { ok: false; holderRunId: number; startedAt: number } {
  const existing = activeCaptureLocks.get(captureId);
  if (existing && existing.runId !== runId) {
    // Auto-expire locks older than 20 minutes to prevent permanent deadlocks.
    if (Date.now() - existing.startedAt < 20 * 60 * 1000) {
      return { ok: false, holderRunId: existing.runId, startedAt: existing.startedAt };
    }
  }
  activeCaptureLocks.set(captureId, { runId, startedAt: Date.now() });
  return { ok: true };
}

export function releaseCaptureLock(captureId: number, runId?: number): void {
  const existing = activeCaptureLocks.get(captureId);
  if (!existing) return;
  if (runId === undefined || existing.runId === runId) {
    activeCaptureLocks.delete(captureId);
  }
}

export function registerRunAbortController(runId: number): AbortController {
  const controller = new AbortController();
  activeRunControllers.set(runId, controller);
  return controller;
}

export function clearRunAbortController(runId: number): void {
  activeRunControllers.delete(runId);
}

export function cancelActiveRun(runId: number, reason = 'Cancelled by user.'): boolean {
  const controller = activeRunControllers.get(runId);
  if (!controller) return false;
  controller.abort(new Error(reason));
  return true;
}

export function getActiveRuntimeState() {
  return {
    active_locks: Array.from(activeCaptureLocks.entries()).map(([capture_id, info]) => ({
      capture_id,
      run_id: info.runId,
      elapsed_ms: Date.now() - info.startedAt,
    })),
    active_runs: Array.from(activeRunControllers.keys()),
  };
}

// ── Memory & resource pressure guard ──────────────────────────────────────

export interface ResourceBudgetStatus {
  ok: boolean;
  rss_mb: number;
  heap_used_mb: number;
  free_mem_mb: number;
  total_mem_mb: number;
  reason?: string;
}

export function checkResourceBudget(opts?: { maxRssMb?: number; minFreeMemMb?: number }): ResourceBudgetStatus {
  const mem = process.memoryUsage();
  const rssMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
  const heapUsedMb = Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10;
  const freeMemMb = Math.round((os.freemem() / (1024 * 1024)) * 10) / 10;
  const totalMemMb = Math.round((os.totalmem() / (1024 * 1024)) * 10) / 10;
  const maxRssMb = opts?.maxRssMb ?? Number(process.env.HIKIDASHI_MAX_RSS_MB || 2800);
  const minFreeMemMb = opts?.minFreeMemMb ?? Number(process.env.HIKIDASHI_MIN_FREE_MB || 128);

  if (rssMb > maxRssMb) {
    return {
      ok: false,
      rss_mb: rssMb,
      heap_used_mb: heapUsedMb,
      free_mem_mb: freeMemMb,
      total_mem_mb: totalMemMb,
      reason: `Process RSS (${rssMb} MB) exceeded safety budget (${maxRssMb} MB).`,
    };
  }
  if (freeMemMb < minFreeMemMb) {
    return {
      ok: false,
      rss_mb: rssMb,
      heap_used_mb: heapUsedMb,
      free_mem_mb: freeMemMb,
      total_mem_mb: totalMemMb,
      reason: `System free memory (${freeMemMb} MB) below safety floor (${minFreeMemMb} MB).`,
    };
  }
  return {
    ok: true,
    rss_mb: rssMb,
    heap_used_mb: heapUsedMb,
    free_mem_mb: freeMemMb,
    total_mem_mb: totalMemMb,
  };
}

// ── Safe fallback adapters catalog ────────────────────────────────────────

export interface FallbackStrategy {
  stage: Stage1Code;
  trigger: string;
  strategy: string;
  honest_status: Stage1OutcomeKind;
}

export const STAGE1_FALLBACK_STRATEGIES: FallbackStrategy[] = [
  { stage: '1A', trigger: 'URL invalid / blocked SSRF host', strategy: 'Reject strictly before any network call; prompt valid public HTTP/HTTPS URL.', honest_status: 'failure' },
  { stage: '1C', trigger: 'Primary oEmbed / API blocked (403/429)', strategy: 'Preserve previous valid metadata; fall back to local URL/file hints marked partial.', honest_status: 'partial' },
  { stage: '1D', trigger: 'yt-dlp blocked or login-walled', strategy: 'Record honestly as unavailable/blocked and offer manual MP4/audio upload fallback.', honest_status: 'blocked' },
  { stage: '1E', trigger: 'Missing video frames or OCR failure', strategy: 'Preserve prior valid frames/OCR; never mark completed with 0 frames.', honest_status: 'failure' },
  { stage: '1F', trigger: 'Remote webpage JS-walled / Cloudflare / 403', strategy: 'Stop after bounded retry; do not fabricate body text; mark blocked/partial honestly.', honest_status: 'blocked' },
  { stage: '1G', trigger: 'GitHub API rate limit or corrupt PDF/ZIP', strategy: 'Preserve prior valid extraction; surface Retry-After reset window.', honest_status: 'partial' },
  { stage: '1H', trigger: 'Ollama unreachable or invalid JSON; <45 words', strategy: 'Fall back to local Transformers.js DistilBART or verbatim excerpting without fabricating.', honest_status: 'partial' },
  { stage: '1I', trigger: 'Stuck running job / SQLite BUSY', strategy: 'Mark stale runs interrupted, back off exponentially on DB lock, and isolate per-capture locks.', honest_status: 'recovered' },
];

// ── Structured Error Classification Engine ────────────────────────────────

function extractRetryAfterMs(headers: Record<string, string>): number | null {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'retry-after') {
      const secs = Number(v);
      if (Number.isFinite(secs) && secs >= 0) return Math.min(60_000, Math.round(secs * 1000));
      const dt = Date.parse(v);
      if (!Number.isNaN(dt)) return Math.max(0, Math.min(60_000, dt - Date.now()));
    }
  }
  return null;
}

export function classifyStage1Error(input: Stage1ErrorEventInput): ClassifiedStage1Error {
  const errObj = input.error;
  const errMsg =
    errObj instanceof Error
      ? errObj.message
      : typeof errObj === 'string'
        ? errObj
        : errObj != null
          ? JSON.stringify(redactObject(errObj))
          : input.root_cause || 'Unknown Stage 1 error';
  const errName = errObj instanceof Error ? errObj.name : '';
  const errCodeRaw =
    errObj && typeof errObj === 'object' && 'code' in errObj
      ? String((errObj as { code?: unknown }).code || '')
      : '';
  const errStack = errObj instanceof Error ? redactStack(errObj.stack) : null;
  const lower = `${errName} ${errCodeRaw} ${errMsg}`.toLowerCase();
  const inferredStatusMatch = errMsg.match(/\bHTTP\s+(\d{3})\b/i);
  const httpStatus =
    input.http_status ??
    (inferredStatusMatch ? Number(inferredStatusMatch[1]) : null);
  const safeHeaders = redactHeaders(input.headers);
  const retryAfterMs = extractRetryAfterMs(safeHeaders);

  let category: Stage1ErrorCategory = input.category || 'unexpected';
  let errorCode = input.error_code || '';
  let outcomeKind: Stage1OutcomeKind = input.outcome_kind || 'failure';
  let severity: Stage1ErrorSeverity = input.severity || 'medium';
  let retryable = input.retryable ?? false;
  let rootCause = input.root_cause || '';
  let actionableHint = input.actionable_hint || '';

  if (!input.category || !input.error_code) {
    // 1. Cancellation / Abort (expected control outcome)
    if (errName === 'AbortError' && !lower.includes('timeout') || lower.includes('cancelled by user') || lower.includes('run was cancelled')) {
      category = 'cancelled';
      errorCode = 'OPERATION_CANCELLED';
      outcomeKind = 'expected_control';
      severity = 'low';
      retryable = true;
      rootCause = rootCause || 'Operation was cancelled intentionally before completion.';
      actionableHint = actionableHint || 'Expected control outcome. Re-run the stage or pipeline whenever ready.';
    }
    // 2. Timeouts
    else if (
      errName === 'TimeoutError' ||
      errCodeRaw === 'ETIMEDOUT' ||
      errCodeRaw === 'UND_ERR_CONNECT_TIMEOUT' ||
      errCodeRaw === 'UND_ERR_HEADERS_TIMEOUT' ||
      lower.includes('timed out') ||
      lower.includes('timeout') ||
      httpStatus === 408 ||
      httpStatus === 504
    ) {
      category = 'timeout';
      errorCode = httpStatus ? `HTTP_${httpStatus}_TIMEOUT` : 'OPERATION_TIMEOUT';
      outcomeKind = 'failure';
      severity = 'medium';
      retryable = true;
      rootCause = rootCause || 'Upstream request or local extractor exceeded timeout budget.';
      actionableHint = actionableHint || 'Retry with exponential backoff; verify network responsiveness or input size.';
    }
    // 3. DNS failures
    else if (errCodeRaw === 'ENOTFOUND' || errCodeRaw === 'EAI_AGAIN' || lower.includes('enotfound') || lower.includes('getaddrinfo')) {
      category = 'dns';
      errorCode = errCodeRaw || 'DNS_LOOKUP_FAILED';
      outcomeKind = 'failure';
      severity = 'medium';
      retryable = errCodeRaw === 'EAI_AGAIN';
      rootCause = rootCause || 'Domain name could not be resolved (DNS failure or offline environment).';
      actionableHint = actionableHint || 'Verify URL spelling and local internet connectivity; cached results are preserved.';
    }
    // 4. Network connectivity
    else if (
      errCodeRaw === 'ECONNREFUSED' ||
      errCodeRaw === 'ECONNRESET' ||
      errCodeRaw === 'EPIPE' ||
      errCodeRaw === 'ENETUNREACH' ||
      errCodeRaw === 'EHOSTUNREACH' ||
      lower.includes('fetch failed') ||
      lower.includes('socket hang up') ||
      lower.includes('econnreset') ||
      lower.includes('econnrefused')
    ) {
      category = 'network';
      errorCode = errCodeRaw || 'NETWORK_ERROR';
      outcomeKind = 'failure';
      severity = 'medium';
      retryable = true;
      rootCause = rootCause || 'Network connection failed, reset, or was refused by remote host.';
      actionableHint = actionableHint || 'Check network access or retry automatically after short backoff.';
    }
    // 5. Rate limits
    else if (httpStatus === 429 || lower.includes('rate limit') || lower.includes('too many requests') || lower.includes('quota exceeded')) {
      category = 'rate_limit';
      errorCode = 'HTTP_429_RATE_LIMITED';
      outcomeKind = 'blocked';
      severity = 'medium';
      retryable = true;
      rootCause = rootCause || 'Remote API or platform rate-limited requests.';
      actionableHint = actionableHint || (retryAfterMs ? `Respect Retry-After (~${Math.ceil(retryAfterMs / 1000)}s) before retrying.` : 'Back off before retrying or inspect cached data.');
    }
    // 6. Bot protection / challenge pages
    else if (
      lower.includes('cloudflare') ||
      lower.includes('captcha') ||
      lower.includes('just a moment') ||
      lower.includes('bot detection') ||
      lower.includes('challenge') ||
      lower.includes('cf-ray') ||
      lower.includes('datadome') ||
      lower.includes('ddos-guard')
    ) {
      category = 'bot_protection';
      errorCode = 'BOT_PROTECTION_BLOCKED';
      outcomeKind = 'blocked';
      severity = 'medium';
      retryable = false;
      rootCause = rootCause || 'Source blocked automated retrieval behind bot/CAPTCHA protection.';
      actionableHint = actionableHint || 'Do not bypass protection. Upload a saved file/MP4 or capture notes manually.';
    }
    // 7. Authentication / login wall / platform access block (HTTP 401/403)
    else if (
      httpStatus === 401 ||
      httpStatus === 403 ||
      lower.includes('login required') ||
      lower.includes('sign in to confirm') ||
      lower.includes('private video') ||
      lower.includes('private account') ||
      lower.includes('unauthorized') ||
      lower.includes('forbidden') ||
      lower.includes('authentication required') ||
      lower.includes('access denied') ||
      lower.includes('platform blocked anonymous') ||
      lower.includes('redirected to the login page') ||
      lower.includes('only works when logged-in')
    ) {
      const isReddit = lower.includes('reddit');
      const isSocial = isReddit || lower.includes('instagram') || lower.includes('linkedin') || lower.includes('twitter') || lower.includes('tiktok');
      category = 'auth';
      errorCode = httpStatus
        ? `HTTP_${httpStatus}_AUTH_OR_FORBIDDEN`
        : isSocial
          ? 'PLATFORM_ACCESS_BLOCKED'
          : 'AUTH_REQUIRED';
      outcomeKind = 'blocked';
      severity = 'medium';
      retryable = false;
      rootCause =
        rootCause ||
        (isReddit && httpStatus === 403
          ? 'Reddit blocked anonymous public JSON/metadata access (HTTP 403).'
          : isSocial && httpStatus === 403
            ? 'Remote platform blocked automated anonymous retrieval (HTTP 403).'
            : httpStatus === 403
              ? 'Source denied access or blocked automated retrieval (HTTP 403).'
              : httpStatus === 401
                ? 'Source requires authentication or login (HTTP 401).'
                : 'Source requires authentication, login, or access permissions.');
      actionableHint =
        actionableHint ||
        (isReddit
          ? 'Reddit frequently blocks unauthenticated server requests. Export/save the post text or upload manually instead of retrying blindly.'
          : 'Provide a manual upload or public mirror; login-walled and 403-blocked sources are not bypassed.');
    }
    // 8. Database errors & SQLite locks
    else if (
      errCodeRaw.startsWith('SQLITE_') ||
      lower.includes('sqlite') ||
      lower.includes('database is locked') ||
      lower.includes('db_locked') ||
      lower.includes('no such table') ||
      lower.includes('no such column') ||
      lower.includes('constraint failed') ||
      lower.includes('disk i/o error')
    ) {
      const isLock = lower.includes('locked') || lower.includes('busy');
      category = 'database_error';
      errorCode = isLock ? 'SQLITE_BUSY' : errCodeRaw || 'SQLITE_ERROR';
      outcomeKind = 'failure';
      severity = isLock ? 'medium' : 'critical';
      retryable = isLock;
      rootCause = rootCause || (isLock ? 'SQLite write lock contention across concurrent operations.' : 'SQLite database error or schema/constraint failure.');
      actionableHint = actionableHint || (isLock ? 'Retry with exponential backoff; WAL mode serializes concurrent writers.' : 'Inspect PRAGMA integrity_check and table schema immediately.');
    }
    // 9. Concurrency protection (expected control outcome)
    else if (lower.includes('already running') || lower.includes('already being processed') || lower.includes('in flight') || lower.includes('concurrency') || errCodeRaw === 'CONCURRENCY_CONFLICT' || errCodeRaw === 'concurrency_conflict') {
      category = 'concurrency';
      errorCode = 'CONCURRENCY_CONFLICT';
      outcomeKind = 'expected_control';
      severity = 'low';
      retryable = true;
      rootCause = rootCause || 'Duplicate concurrent run prevented by per-capture lock.';
      actionableHint = actionableHint || 'Expected control outcome. Wait for the active run to finish or cancel it before retrying.';
    }
    // 10. Memory / Disk / Resource limits
    else if (
      errCodeRaw === 'ENOMEM' ||
      errCodeRaw === 'ENOSPC' ||
      errCodeRaw === 'EMFILE' ||
      lower.includes('out of memory') ||
      lower.includes('heap out of memory') ||
      lower.includes('exceeds safety limit') ||
      lower.includes('exceeded safety limit') ||
      lower.includes('exceeds safety budget') ||
      lower.includes('exceeded safety budget') ||
      lower.includes('safety floor') ||
      lower.includes('free memory') ||
      lower.includes('no space left') ||
      lower.includes('file_too_large') ||
      /exceeds\s+\d+(?:\.\d+)?\s*(?:mb|gb|kb)\s+size\s+limit/i.test(errMsg)
    ) {
      const isFileCap = /exceeds\s+\d+(?:\.\d+)?\s*(?:mb|gb|kb)\s+size\s+limit/i.test(errMsg) || lower.includes('file_too_large');
      category = 'resource_limit';
      errorCode = errCodeRaw === 'ENOSPC' ? 'DISK_FULL' : isFileCap ? 'FILE_SIZE_LIMIT_EXCEEDED' : 'RESOURCE_LIMIT_EXCEEDED';
      outcomeKind = isFileCap ? 'expected_control' : 'failure';
      severity = errCodeRaw === 'ENOSPC' ? 'critical' : isFileCap ? 'low' : 'high';
      retryable = false;
      rootCause = rootCause || (isFileCap ? 'Remote media file exceeds the configured download size limit.' : 'Operation hit memory, disk space, or payload size safety limit.');
      actionableHint = actionableHint || (isFileCap ? 'Open or download the large video directly from the external link in the Media tab.' : 'Reduce media/file size, free disk or RAM, and avoid concurrent heavy ML runs.');
    }
    // 11. Missing dependencies / binaries
    else if (
      errCodeRaw === 'ENOENT' ||
      /spawn\s+\S+\s+enoent/i.test(errMsg) ||
      lower.includes('cannot find module') ||
      lower.includes('binary missing') ||
      lower.includes('not installed') ||
      lower.includes('ffmpeg') && lower.includes('not found') ||
      lower.includes('yt-dlp') && lower.includes('not found')
    ) {
      category = 'missing_dependency';
      errorCode = 'MISSING_DEPENDENCY';
      outcomeKind = 'unavailable';
      severity = 'high';
      retryable = false;
      rootCause = rootCause || 'Required local binary, file, or npm dependency is unavailable.';
      actionableHint = actionableHint || 'Verify tool availability in Stage 1 diagnostics and local installation paths.';
    }
    // 12. Missing ML models
    else if (
      lower.includes('whisper') && (lower.includes('model') || lower.includes('download') || lower.includes('onnx')) ||
      lower.includes('distilbart') && (lower.includes('model') || lower.includes('download')) ||
      lower.includes('traineddata') ||
      lower.includes('onnxruntime')
    ) {
      category = 'missing_model';
      errorCode = 'LOCAL_MODEL_ERROR';
      outcomeKind = 'unavailable';
      severity = 'high';
      retryable = true;
      rootCause = rootCause || 'Local ONNX or Tesseract model weights failed to load or are missing from cache.';
      actionableHint = actionableHint || 'Ensure model files are cached in data/models and retry offline.';
    }
    // 13. OCR errors
    else if (input.stage === '1E' && (lower.includes('tesseract') || lower.includes('ocr') || lower.includes('recognize'))) {
      category = 'ocr_error';
      errorCode = 'OCR_ENGINE_ERROR';
      outcomeKind = 'failure';
      severity = 'medium';
      retryable = true;
      rootCause = rootCause || 'Local Tesseract.js OCR failed to process visual frame or image.';
      actionableHint = actionableHint || 'Verify frame PNG integrity and eng.traineddata cache.';
    }
    // 14. Transcription errors
    else if (input.stage === '1D' && (lower.includes('transcrib') || lower.includes('asr') || lower.includes('audio sample') || lower.includes('no audio'))) {
      category = 'transcription_error';
      errorCode = 'ASR_FAILURE';
      outcomeKind = lower.includes('no audio') ? 'not_applicable' : 'failure';
      severity = lower.includes('no audio') ? 'low' : 'medium';
      retryable = !lower.includes('no audio');
      rootCause = rootCause || 'Local speech-to-text transcription could not extract transcript.';
      actionableHint = actionableHint || 'Check WAV header/duration and audible speech energy.';
    }
    // 15. Corrupted / truncated files
    else if (
      lower.includes('corrupt') ||
      lower.includes('invalid wav') ||
      lower.includes('unsupported wav header') ||
      lower.includes('no audio data chunk') ||
      lower.includes('moov atom not found') ||
      lower.includes('bad zip') ||
      lower.includes('invalid pdf') ||
      lower.includes('truncated') ||
      lower.includes('empty file') ||
      lower.includes('zero bytes') ||
      lower.includes('missing stored')
    ) {
      category = 'corrupted_file';
      errorCode = 'CORRUPTED_OR_MISSING_FILE';
      outcomeKind = 'failure';
      severity = 'high';
      retryable = false;
      rootCause = rootCause || 'Input file is missing, empty, truncated, or structurally corrupted.';
      actionableHint = actionableHint || 'Re-upload a valid intact file; previous valid outputs are preserved.';
    }
    // 16. Unsupported formats / schemes / ineligible stages
    else if (
      /source type .+ is not eligible/i.test(errMsg) ||
      lower.includes('unsupported image url source') ||
      lower.includes('unsupported file type') ||
      lower.includes('unsupported scheme') ||
      lower.includes('blocked active mime') ||
      lower.includes('unsupported format') ||
      lower.includes('not a media stream') ||
      lower.includes('not supported')
    ) {
      category = 'unsupported_format';
      errorCode = /source type .+ is not eligible/i.test(errMsg)
        ? 'STAGE_NOT_APPLICABLE'
        : lower.includes('unsupported image url source')
          ? 'UNSUPPORTED_IMAGE_SOURCE'
          : 'UNSUPPORTED_FORMAT';
      outcomeKind = 'not_applicable';
      severity = 'low';
      retryable = false;
      rootCause = rootCause || 'Input format, MIME type, or URL scheme is not applicable for this Stage 1 extractor.';
      actionableHint = actionableHint || 'No action needed for non-applicable sources; convert or upload manually if visual/media processing is desired.';
    }
    // 16b. Partial metadata outcome (low-severity informational state, not an unexpected exception)
    else if (
      lower.includes('partial metadata via html_meta') ||
      lower.includes('partial metadata via ') ||
      lower.includes('reused cached metadata (partial')
    ) {
      category = 'insufficient_content';
      errorCode = 'PARTIAL_METADATA';
      outcomeKind = 'partial';
      severity = 'low';
      retryable = false;
      rootCause = rootCause || 'Only partial public metadata could be extracted from the target page.';
      actionableHint = actionableHint || 'Partial metadata was preserved cleanly; configure cloud fallback keys or import full text if needed.';
    }
    // 17a. Malformed client JSON request body (auditable client rejection, not a system failure)
    else if (lower.includes('malformed json request body') || errCodeRaw === 'invalid_json' || errCodeRaw === 'INVALID_JSON_BODY') {
      category = 'parse_error';
      errorCode = 'INVALID_JSON_BODY';
      outcomeKind = 'client_rejection';
      severity = 'low';
      retryable = false;
      rootCause = rootCause || 'Client request contained malformed JSON body (rejected cleanly before execution).';
      actionableHint = actionableHint || 'Ensure the request body is valid JSON with Content-Type: application/json.';
    }
    // 17b. Malformed response / parse error
    else if (
      errName === 'SyntaxError' ||
      lower.includes('unexpected token') ||
      lower.includes('json.parse') ||
      lower.includes('malformed') ||
      lower.includes('invalid json') ||
      lower.includes('parse error') ||
      lower.includes('too many redirects')
    ) {
      category = lower.includes('response') || lower.includes('redirect') || httpStatus ? 'malformed_response' : 'parse_error';
      errorCode = category === 'malformed_response' ? 'MALFORMED_RESPONSE' : 'PARSE_ERROR';
      outcomeKind = 'failure';
      severity = 'medium';
      retryable = category === 'malformed_response';
      rootCause = rootCause || 'Received malformed JSON/HTML/document payload that could not be parsed safely.';
      actionableHint = actionableHint || 'Inspect redacted response snippet; fall back to local verbatim or previous valid snapshot.';
    }
    // 18. Upstream dependency blocked
    else if (lower.includes('upstream stage') && lower.includes('blocked') || errCodeRaw === 'UPSTREAM_DEPENDENCY_BLOCKED') {
      category = 'dependency_blocked';
      errorCode = 'UPSTREAM_DEPENDENCY_BLOCKED';
      outcomeKind = 'blocked';
      severity = 'low';
      retryable = true;
      rootCause = rootCause || 'Stage could not proceed because a required upstream stage did not complete.';
      actionableHint = actionableHint || 'Resolve the blocked/failed upstream stage and retry.';
    }
    // 19. Insufficient extracted content (honest unavailable / not-applicable state, e.g., Stage 1H)
    else if (
      lower.includes('no accessible extracted text') ||
      lower.includes('insufficient extracted text') ||
      lower.includes('insufficient_content') ||
      lower.includes('insufficient content') ||
      lower.includes('signal bundle unavailable')
    ) {
      category = 'insufficient_content';
      errorCode = 'INSUFFICIENT_CONTENT';
      outcomeKind = 'unavailable';
      severity = 'low';
      retryable = false;
      rootCause = rootCause || 'Upstream stages have not produced enough readable text to summarize honestly.';
      actionableHint = actionableHint || 'Extract readable text, transcript, OCR, or document content in Stages 1D–1G before summarizing.';
    }
    // 19b. JS-rendered / minimal HTML fallback (public OG/JSON-LD metadata preserved honestly)
    else if (
      lower.includes('js-rendered') ||
      lower.includes('extracted public opengraph') ||
      lower.includes('minimal; extracted public') ||
      errCodeRaw === 'js_rendered_partial'
    ) {
      category = 'insufficient_content';
      errorCode = 'JS_RENDERED_PARTIAL';
      outcomeKind = 'partial';
      severity = 'low';
      retryable = false;
      rootCause = rootCause || 'Target page appears JS-rendered or minimal without headless rendering; public OpenGraph/JSON-LD metadata was preserved.';
      actionableHint = actionableHint || 'Use manual content import linked to this capture to supply full page text if needed.';
    }
    // 21. Validation / SSRF guard (checked before generic HTTP 400)
    else if (
      lower.includes('blocked_host') ||
      lower.includes('private, loopback') ||
      lower.includes('link-local ip') ||
      lower.includes('private') ||
      lower.includes('loopback') ||
      lower.includes('invalid url') ||
      lower.includes('invalid input') ||
      lower.includes('credentials_not_allowed') ||
      errCodeRaw === 'validation_error' ||
      errCodeRaw === 'invalid_input' ||
      lower.includes('validation')
    ) {
      category = 'validation';
      errorCode =
        errCodeRaw && errCodeRaw !== 'validation_error' && errCodeRaw !== 'invalid_input'
          ? errCodeRaw.toUpperCase()
          : lower.includes('loopback') || lower.includes('blocked_host')
            ? 'BLOCKED_HOST'
            : 'VALIDATION_REJECTED';
      const isSecurityHostBlock =
        errorCode === 'BLOCKED_HOST' ||
        lower.includes('private, loopback') ||
        lower.includes('link-local ip');
      outcomeKind = isSecurityHostBlock ? 'client_rejection' : 'failure';
      severity = 'low';
      retryable = false;
      rootCause =
        rootCause ||
        (isSecurityHostBlock
          ? 'Input URL rejected by private/loopback/link-local host safety check (security rejection).'
          : 'Input failed safety or format validation before execution.');
      actionableHint = actionableHint || 'Provide a valid public HTTP/HTTPS URL or supported file without embedded credentials.';
    }
    // 22. Generic HTTP 4xx/5xx or not_found
    else if ((httpStatus !== null && httpStatus >= 400) || errCodeRaw === 'not_found') {
      const codeNum = httpStatus ?? (errCodeRaw === 'not_found' ? 404 : 0);
      category = 'http';
      errorCode = codeNum === 404 ? 'HTTP_404_NOT_FOUND' : codeNum === 410 ? 'HTTP_410_GONE' : codeNum ? `HTTP_${codeNum}` : 'RESOURCE_NOT_FOUND';
      outcomeKind = codeNum === 404 || codeNum === 410 ? 'unavailable' : 'failure';
      severity = codeNum >= 500 ? 'high' : codeNum === 404 || codeNum === 410 ? 'low' : 'medium';
      retryable = codeNum >= 500;
      rootCause = rootCause || (codeNum === 404 ? 'Requested resource was not found (HTTP 404).' : `Server returned HTTP ${codeNum}.`);
      actionableHint = actionableHint || (codeNum >= 500 ? 'Transient upstream failure; safe to retry with backoff.' : 'Verify URL or resource ID exists and is publicly accessible.');
    }
    // 22b. Never classify skipped, not_applicable, or partial outcomes as UNEXPECTED_EXCEPTION
    else if (
      input.outcome_kind === 'not_applicable' ||
      input.outcome_kind === 'partial' ||
      lower.includes('(skipped)') ||
      lower.includes('skipped cleanly') ||
      lower.includes('no audio/video stream') ||
      lower.includes('no visual asset')
    ) {
      const isPartial = input.outcome_kind === 'partial';
      category = input.category || (isPartial ? 'insufficient_content' : 'unsupported_format');
      errorCode = input.error_code || (isPartial ? 'PARTIAL_OUTCOME' : 'STAGE_SKIPPED');
      outcomeKind = isPartial ? 'partial' : 'not_applicable';
      severity = 'low';
      retryable = false;
      rootCause = rootCause || redactText(errMsg, 220) || (isPartial ? 'Stage returned partial output.' : 'Stage skipped because no matching asset was present.');
      actionableHint = actionableHint || (isPartial ? 'Partial data was preserved cleanly.' : 'No action required.');
    }
    // 23. Fallback strictly reserved for genuinely unclassified exceptions
    else {
      category = input.category || 'unexpected';
      errorCode = input.error_code || 'UNEXPECTED_EXCEPTION';
      outcomeKind = input.outcome_kind || 'failure';
      severity = input.severity || 'high';
      retryable = input.retryable ?? false;
      rootCause = rootCause || redactText(errMsg, 220) || 'Unexpected runtime exception in Stage 1.';
      actionableHint = actionableHint || 'Inspect redacted stack trace and diagnostic context.';
    }
  } else {
    rootCause = rootCause || redactText(errMsg, 220);
    actionableHint = actionableHint || 'Inspect diagnostic context and retry if appropriate.';
  }

  const context: Record<string, unknown> = {
    ...(redactObject(input.diagnostic_context || {}) as Record<string, unknown>),
  };
  if (httpStatus !== null) context.http_status = httpStatus;
  if (input.url) context.url = redactUrl(input.url);
  if (Object.keys(safeHeaders).length > 0) context.headers = safeHeaders;
  if (errName) context.error_name = errName;
  if (errCodeRaw) context.native_code = errCodeRaw;
  if (retryAfterMs !== null) context.retry_after_ms = retryAfterMs;

  const finalErrorCode = (errorCode || 'UNEXPECTED_ERROR').toUpperCase().slice(0, 64);
  const finalRootCause = redactText(rootCause, 240);
  const fp = computeFingerprint(input.stage, finalErrorCode, category, finalRootCause, input.operation);

  return {
    stage: input.stage,
    module_name: input.module_name,
    operation: redactText(input.operation, 160),
    outcome_kind: outcomeKind,
    error_code: finalErrorCode,
    category,
    root_cause: finalRootCause,
    severity,
    retryable,
    affected_output: input.affected_output ? redactText(input.affected_output, 240) : null,
    original_message: redactText(errMsg, 2000),
    stack_trace: errStack,
    actionable_hint: redactText(actionableHint, 500),
    fallback_used: input.fallback_used ? redactText(input.fallback_used, 200) : null,
    diagnostic_context: context,
    fingerprint: fp,
    retry_after_ms: retryAfterMs,
  };
}

// ── Silent Failure & False-Success Output Validator ───────────────────────

export interface OutputAnomaly {
  error_code: string;
  category: Stage1ErrorCategory;
  outcome_kind: Stage1OutcomeKind;
  severity: Stage1ErrorSeverity;
  root_cause: string;
  actionable_hint: string;
  affected_output: string;
  retryable: boolean;
}

export function validateStage1Output(
  stage: Stage1Code,
  status: string,
  payload: Record<string, unknown> | null | undefined
): { ok: true } | { ok: false; anomaly: OutputAnomaly } {
  const s = (status || '').toLowerCase();
  const isClaimedSuccess = s === 'completed' || s === 'extracted';
  if (!isClaimedSuccess) return { ok: true };

  if (!payload || typeof payload !== 'object') {
    return {
      ok: false,
      anomaly: {
        error_code: 'FALSE_SUCCESS_NULL_OUTPUT',
        category: 'false_success',
        outcome_kind: 'failure',
        severity: 'high',
        root_cause: `Stage ${stage} claimed "${status}" with a null or invalid output object.`,
        actionable_hint: 'Downgrade status to failed and inspect extractor return contract.',
        affected_output: `stage_${stage}_output`,
        retryable: true,
      },
    };
  }

  if (stage === '1B' && !payload.source_id && !payload.platform) {
    return {
      ok: false,
      anomaly: {
        error_code: 'FALSE_SUCCESS_MISSING_SOURCE',
        category: 'false_success',
        outcome_kind: 'failure',
        severity: 'high',
        root_cause: 'Classification marked completed without producing source_id or platform.',
        actionable_hint: 'Re-run Stage 1B classification.',
        affected_output: 'sources',
        retryable: true,
      },
    };
  }

  if (stage === '1C') {
    const hasCore = ['title', 'description', 'author', 'canonical_url', 'site_name'].some(
      (k) => typeof payload[k] === 'string' && String(payload[k]).trim().length > 0
    );
    if (!hasCore) {
      return {
        ok: false,
        anomaly: {
          error_code: 'FALSE_SUCCESS_EMPTY_METADATA',
          category: 'false_success',
          outcome_kind: 'partial',
          severity: 'medium',
          root_cause: 'Metadata marked extracted but all core fields (title, description, author, canonical_url, site_name) are empty.',
          actionable_hint: 'Downgrade to partial/unavailable or retry metadata extraction.',
          affected_output: 'source_metadata',
          retryable: true,
        },
      };
    }
  }

  if (stage === '1D') {
    const hasAudio = Boolean(payload.has_audio);
    const hasVideo = Boolean(payload.has_video);
    if (!hasAudio && !hasVideo) {
      return {
        ok: false,
        anomaly: {
          error_code: 'FALSE_SUCCESS_NO_MEDIA_STREAMS',
          category: 'silent_failure',
          outcome_kind: 'failure',
          severity: 'medium',
          root_cause: 'Media analysis marked completed but neither audio nor video streams were detected.',
          actionable_hint: 'Verify source media file is intact and contains streams.',
          affected_output: 'media_analysis',
          retryable: false,
        },
      };
    }
  }

  if (stage === '1E') {
    const kept = Number(payload.kept_frames_count ?? 0);
    if (!Number.isFinite(kept) || kept <= 0) {
      return {
        ok: false,
        anomaly: {
          error_code: 'FALSE_SUCCESS_ZERO_FRAMES',
          category: 'false_success',
          outcome_kind: 'failure',
          severity: 'medium',
          root_cause: 'Visual analysis marked completed with 0 kept frames.',
          actionable_hint: 'Verify video/image input and re-run frame extraction.',
          affected_output: 'visual_analysis',
          retryable: true,
        },
      };
    }
  }

  if (stage === '1F') {
    const cleanText = typeof payload.clean_text === 'string' ? payload.clean_text.trim() : '';
    const wc = Number(payload.word_count ?? 0);
    if (!cleanText || !Number.isFinite(wc) || wc <= 0) {
      return {
        ok: false,
        anomaly: {
          error_code: 'FALSE_SUCCESS_EMPTY_WEB_TEXT',
          category: 'false_success',
          outcome_kind: 'failure',
          severity: 'medium',
          root_cause: 'Web extraction marked extracted but clean_text is empty or word_count is 0.',
          actionable_hint: 'Mark as partial/unavailable if JS-rendered or bot-blocked.',
          affected_output: 'web_extractions',
          retryable: true,
        },
      };
    }
  }

  if (stage === '1G') {
    const cleanText = typeof payload.clean_text === 'string' ? payload.clean_text.trim() : '';
    const wc = Number(payload.word_count ?? 0);
    const fc = Number(payload.file_count ?? 0);
    if (!cleanText && wc <= 0 && fc <= 0) {
      return {
        ok: false,
        anomaly: {
          error_code: 'FALSE_SUCCESS_EMPTY_REPO_DOC',
          category: 'false_success',
          outcome_kind: 'failure',
          severity: 'medium',
          root_cause: 'Repo/Doc extraction marked extracted with zero text, zero words, and zero files.',
          actionable_hint: 'Verify document is not scanned/encrypted and repository is accessible.',
          affected_output: 'repo_doc_extractions',
          retryable: true,
        },
      };
    }
  }

  if (stage === '1H') {
    const brief = typeof payload.brief_summary === 'string' ? payload.brief_summary.trim() : '';
    const head = typeof payload.headline === 'string' ? payload.headline.trim() : '';
    if (!brief && !head) {
      return {
        ok: false,
        anomaly: {
          error_code: 'FALSE_SUCCESS_EMPTY_SUMMARY',
          category: 'false_success',
          outcome_kind: 'failure',
          severity: 'medium',
          root_cause: 'Understanding marked completed but both headline and brief_summary are empty.',
          actionable_hint: 'Mark honestly as insufficient_content instead of completed.',
          affected_output: 'content_understanding',
          retryable: true,
        },
      };
    }
  }

  return { ok: true };
}

// ── Centralized Persistence Reporter ──────────────────────────────────────

export function defaultResolutionForClassified(
  outcomeKind: Stage1OutcomeKind,
  category: Stage1ErrorCategory,
  errorCode?: string
): Stage1ResolutionStatus {
  const code = (errorCode || '').toUpperCase();
  if (outcomeKind === 'recovered') return 'recovered';
  if (outcomeKind === 'client_rejection') return 'client_rejected';
  if (outcomeKind === 'expected_control' || category === 'cancelled' || category === 'concurrency') return 'expected';
  if (
    category === 'insufficient_content' ||
    outcomeKind === 'not_applicable' ||
    code === 'HTTP_404_NOT_FOUND' ||
    code === 'HTTP_410_GONE' ||
    code === 'RESOURCE_NOT_FOUND'
  ) {
    return 'not_applicable';
  }
  if (outcomeKind === 'blocked' || category === 'dependency_blocked') return 'blocked_external';
  return 'open';
}

export async function recordStage1Error(
  callBridge: BridgeCaller,
  input: Stage1ErrorEventInput
): Promise<Stage1ErrorRecord | null> {
  const classified = classifyStage1Error(input);
  const resStatus: Stage1ResolutionStatus =
    input.resolution_status ||
    defaultResolutionForClassified(classified.outcome_kind, classified.category, classified.error_code);
  try {
    const res = await callBridge<{ ok?: boolean; event?: Stage1ErrorRecord }>({
      op: 'err_log_event',
      fingerprint: classified.fingerprint,
      stage: classified.stage,
      module_name: classified.module_name,
      source_id: input.source_id ?? null,
      capture_id: input.capture_id ?? null,
      run_id: input.run_id ?? null,
      operation: classified.operation,
      outcome_kind: classified.outcome_kind,
      error_code: classified.error_code,
      category: classified.category,
      root_cause: classified.root_cause,
      severity: classified.severity,
      retryable: classified.retryable,
      affected_output: classified.affected_output,
      original_message: classified.original_message,
      stack_trace: classified.stack_trace,
      actionable_hint: classified.actionable_hint,
      fallback_used: classified.fallback_used,
      diagnostic_context: classified.diagnostic_context,
      attempt_number: input.attempt_number ?? 1,
      resolution_status: resStatus,
      is_synthetic: Boolean(input.is_synthetic),
    });
    if (res.ok && res.data.event) return res.data.event;
    fallbackErrorBuffer.push({
      ts: Math.floor(Date.now() / 1000),
      stage: classified.stage,
      error_code: classified.error_code,
      message: classified.original_message.slice(0, 300),
      reason: `bridge_status_${res.code}`,
    });
    if (fallbackErrorBuffer.length > MAX_FALLBACK_BUFFER) fallbackErrorBuffer.shift();
    return null;
  } catch (err) {
    fallbackErrorBuffer.push({
      ts: Math.floor(Date.now() / 1000),
      stage: classified.stage,
      error_code: classified.error_code,
      message: classified.original_message.slice(0, 300),
      reason: redactText(err instanceof Error ? err.message : String(err), 160),
    });
    if (fallbackErrorBuffer.length > MAX_FALLBACK_BUFFER) fallbackErrorBuffer.shift();
    return null;
  }
}

export async function recordStage1Recovery(
  callBridge: BridgeCaller,
  params: {
    error_event_id: number;
    action_type: 'auto_retry' | 'manual_retry' | 'fallback_adapter' | 'stale_job_recover' | 'mark_resolved' | 'mark_ignored' | 'cancel' | 'reopen';
    status: 'attempted' | 'succeeded' | 'failed' | 'skipped';
    attempt_number?: number;
    backoff_ms?: number | null;
    detail?: string;
    new_resolution?: Stage1ResolutionStatus;
  }
): Promise<Stage1ErrorRecord | null> {
  try {
    const res = await callBridge<{ ok?: boolean; event?: Stage1ErrorRecord }>({
      op: 'err_record_recovery',
      error_event_id: params.error_event_id,
      action_type: params.action_type,
      status: params.status,
      attempt_number: params.attempt_number ?? 1,
      backoff_ms: params.backoff_ms ?? null,
      detail: params.detail ? redactText(params.detail, 900) : '',
      new_resolution: params.new_resolution,
    });
    return res.ok && res.data.event ? res.data.event : null;
  } catch {
    return null;
  }
}

// ── Bounded Retry + Exponential Backoff + Timeout + Cancellation ──────────

export async function withTimeoutAndAbort<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort(parentSignal?.reason || new Error('Operation cancelled.'));

  if (parentSignal) {
    if (parentSignal.aborted) {
      throw parentSignal.reason instanceof Error ? parentSignal.reason : Object.assign(new Error('Operation cancelled.'), { name: 'AbortError' });
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    const timeoutErr = Object.assign(new Error(`Operation timed out after ${timeoutMs}ms.`), {
      name: 'TimeoutError',
      code: 'ETIMEDOUT',
    });
    controller.abort(timeoutErr);
  }, timeoutMs);

  try {
    return await new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        if (timedOut) {
          reject(Object.assign(new Error(`Operation timed out after ${timeoutMs}ms.`), { name: 'TimeoutError', code: 'ETIMEDOUT' }));
        } else {
          const reason = controller.signal.reason;
          reject(reason instanceof Error ? reason : Object.assign(new Error('Operation cancelled.'), { name: 'AbortError' }));
        }
      };
      controller.signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve()
        .then(() => fn(controller.signal))
        .then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
  }
}

export function computeBackoffMs(attempt: number, baseMs = 250, maxMs = 8000, retryAfterMs?: number | null): number {
  if (retryAfterMs && retryAfterMs > 0) return Math.min(maxMs, retryAfterMs);
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.round(exp * 0.2 * Math.random());
  return Math.min(maxMs, exp + jitter);
}

// ── Controlled Stage 1A–1I Error Injection & Recovery Verification Suite ──

interface InjectionScenario {
  id: string;
  stage: Stage1Code;
  module_name: string;
  operation: string;
  label: string;
  expected_category: Stage1ErrorCategory;
  expected_outcome: Stage1OutcomeKind;
  expect_retryable: boolean;
  simulate: () => {
    error?: unknown;
    http_status?: number;
    headers?: Record<string, string>;
    url?: string;
    output_validation?: { status: string; payload: Record<string, unknown> | null };
    secret_check?: string;
    resource_check?: { maxRssMb: number };
    auto_recover_demo?: boolean;
    concurrency_demo?: boolean;
  };
}

const INJECTION_SCENARIOS: InjectionScenario[] = [
  // 1A Universal Capture
  {
    id: '1a_ssrf_blocked',
    stage: '1A',
    module_name: 'capture',
    operation: 'validate_capture_url',
    label: 'Blocked loopback/private SSRF URL',
    expected_category: 'validation',
    expected_outcome: 'client_rejection',
    expect_retryable: false,
    simulate: () => ({ error: Object.assign(new Error('Private, loopback, or link-local IP addresses cannot be captured.'), { code: 'blocked_host' }), url: 'http://127.0.0.1:8080/admin?api_key=supersecret123' }),
  },
  {
    id: '1a_corrupt_empty_file',
    stage: '1A',
    module_name: 'capture',
    operation: 'verify_capture_file',
    label: 'Empty or missing uploaded capture file',
    expected_category: 'corrupted_file',
    expected_outcome: 'failure',
    expect_retryable: false,
    simulate: () => ({ error: new Error('Uploaded file is empty (zero bytes).') }),
  },
  {
    id: '1a_unsupported_ext',
    stage: '1A',
    module_name: 'capture',
    operation: 'validate_file_meta',
    label: 'Unsupported executable file format',
    expected_category: 'unsupported_format',
    expected_outcome: 'not_applicable',
    expect_retryable: false,
    simulate: () => ({ error: new Error('Unsupported file type (.exe).') }),
  },
  // 1B Source Classification
  {
    id: '1b_false_success_source',
    stage: '1B',
    module_name: 'classify',
    operation: 'validate_classification_output',
    label: 'False-success classification missing source_id & platform',
    expected_category: 'false_success',
    expected_outcome: 'failure',
    expect_retryable: true,
    simulate: () => ({ output_validation: { status: 'completed', payload: {} } }),
  },
  {
    id: '1b_invalid_url',
    stage: '1B',
    module_name: 'classify',
    operation: 'classify_capture_record',
    label: 'Malformed input URL rejected by classifier',
    expected_category: 'validation',
    expected_outcome: 'failure',
    expect_retryable: false,
    simulate: () => ({ error: new Error('Invalid URL syntax for classification.') }),
  },
  // 1C Metadata
  {
    id: '1c_dns_failure',
    stage: '1C',
    module_name: 'metadata',
    operation: 'fetch_oembed_metadata',
    label: 'DNS lookup failure (ENOTFOUND)',
    expected_category: 'dns',
    expected_outcome: 'failure',
    expect_retryable: false,
    simulate: () => ({ error: Object.assign(new Error('getaddrinfo ENOTFOUND nonexistent.example.invalid'), { code: 'ENOTFOUND' }) }),
  },
  {
    id: '1c_rate_limit_429',
    stage: '1C',
    module_name: 'metadata',
    operation: 'fetch_github_metadata',
    label: 'HTTP 429 rate limit with Retry-After + secret header redaction',
    expected_category: 'rate_limit',
    expected_outcome: 'blocked',
    expect_retryable: true,
    simulate: () => ({
      error: new Error('Too Many Requests — Authorization: Bearer ghp_1234567890abcdefghijklmnop'),
      http_status: 429,
      headers: { 'Retry-After': '2', Authorization: 'Bearer ghp_1234567890abcdefghijklmnop', Cookie: 'session=topsecretcookie' },
      secret_check: 'ghp_1234567890abcdefghijklmnop',
    }),
  },
  {
    id: '1c_timeout',
    stage: '1C',
    module_name: 'metadata',
    operation: 'fetch_html_metadata',
    label: 'Upstream metadata fetch timeout (ETIMEDOUT)',
    expected_category: 'timeout',
    expected_outcome: 'failure',
    expect_retryable: true,
    simulate: () => ({ error: Object.assign(new Error('Operation timed out after 8000ms.'), { name: 'TimeoutError', code: 'ETIMEDOUT' }) }),
  },
  // 1D Media & ASR
  {
    id: '1d_corrupt_wav',
    stage: '1D',
    module_name: 'media',
    operation: 'read_wav_float32',
    label: 'Corrupted WAV header / invalid audio container',
    expected_category: 'corrupted_file',
    expected_outcome: 'failure',
    expect_retryable: false,
    simulate: () => ({ error: new Error('Unsupported WAV header (expected RIFF/WAVE).') }),
  },
  {
    id: '1d_missing_whisper_model',
    stage: '1D',
    module_name: 'media',
    operation: 'run_whisper_asr',
    label: 'Missing local Whisper ONNX weights',
    expected_category: 'missing_model',
    expected_outcome: 'unavailable',
    expect_retryable: true,
    simulate: () => ({ error: new Error('Could not load local Xenova/whisper-tiny ONNX model cache.') }),
  },
  {
    id: '1d_resource_budget',
    stage: '1D',
    module_name: 'media',
    operation: 'check_resource_budget',
    label: 'Memory pressure safety budget guard',
    expected_category: 'resource_limit',
    expected_outcome: 'failure',
    expect_retryable: false,
    simulate: () => ({ resource_check: { maxRssMb: 1 } }),
  },
  // 1E Visual & OCR
  {
    id: '1e_zero_frames_false_success',
    stage: '1E',
    module_name: 'visual',
    operation: 'validate_visual_output',
    label: 'False-success visual run with 0 extracted frames',
    expected_category: 'false_success',
    expected_outcome: 'failure',
    expect_retryable: true,
    simulate: () => ({ output_validation: { status: 'completed', payload: { kept_frames_count: 0 } } }),
  },
  {
    id: '1e_tesseract_ocr_error',
    stage: '1E',
    module_name: 'visual',
    operation: 'run_tesseract_ocr',
    label: 'Tesseract WASM OCR failure on malformed PNG',
    expected_category: 'ocr_error',
    expected_outcome: 'failure',
    expect_retryable: true,
    simulate: () => ({ error: new Error('Tesseract recognize failed on frame_01.png') }),
  },
  // 1F Web & Social
  {
    id: '1f_bot_protection',
    stage: '1F',
    module_name: 'web',
    operation: 'fetch_webpage_html',
    label: 'Cloudflare bot challenge blocks automated retrieval',
    expected_category: 'bot_protection',
    expected_outcome: 'blocked',
    expect_retryable: false,
    simulate: () => ({ error: new Error('Just a moment... Cloudflare challenge detected (cf-ray).'), http_status: 403 }),
  },
  {
    id: '1f_auth_wall',
    stage: '1F',
    module_name: 'web',
    operation: 'fetch_social_post',
    label: 'Private / login-walled post (HTTP 401)',
    expected_category: 'auth',
    expected_outcome: 'blocked',
    expect_retryable: false,
    simulate: () => ({ error: new Error('Authentication required / login required to view post.'), http_status: 401 }),
  },
  {
    id: '1f_transient_503_recovered',
    stage: '1F',
    module_name: 'web',
    operation: 'fetch_webpage_html',
    label: 'Transient HTTP 503 recovered via exponential backoff retry',
    expected_category: 'http',
    expected_outcome: 'failure',
    expect_retryable: true,
    simulate: () => ({ error: new Error('Service Unavailable'), http_status: 503, auto_recover_demo: true }),
  },
  // 1G Repo & Doc
  {
    id: '1g_malformed_json',
    stage: '1G',
    module_name: 'repo_doc',
    operation: 'parse_github_manifest',
    label: 'Malformed JSON manifest parse failure',
    expected_category: 'parse_error',
    expected_outcome: 'failure',
    expect_retryable: false,
    simulate: () => {
      try {
        JSON.parse('{broken json');
        return {};
      } catch (err) {
        return { error: err };
      }
    },
  },
  {
    id: '1g_corrupt_pdf',
    stage: '1G',
    module_name: 'repo_doc',
    operation: 'extract_pdf_text',
    label: 'Corrupted PDF structure rejected safely',
    expected_category: 'corrupted_file',
    expected_outcome: 'failure',
    expect_retryable: false,
    simulate: () => ({ error: new Error('Invalid PDF structure: truncated xref table.') }),
  },
  // 1H Content Understanding
  {
    id: '1h_empty_summary_false_success',
    stage: '1H',
    module_name: 'understanding',
    operation: 'validate_understanding_output',
    label: 'False-success understanding with empty headline & summary',
    expected_category: 'false_success',
    expected_outcome: 'failure',
    expect_retryable: true,
    simulate: () => ({ output_validation: { status: 'completed', payload: { brief_summary: '', headline: '' } } }),
  },
  {
    id: '1h_missing_model',
    stage: '1H',
    module_name: 'understanding',
    operation: 'run_distilbart_summary',
    label: 'Missing DistilBART ONNX model cache',
    expected_category: 'missing_model',
    expected_outcome: 'unavailable',
    expect_retryable: true,
    simulate: () => ({ error: new Error('Failed to load Xenova/distilbart-cnn-6-6 model weights.') }),
  },
  // 1I Pipeline & SQLite
  {
    id: '1i_sqlite_busy_recovered',
    stage: '1I',
    module_name: 'db',
    operation: 'upsert_pipeline_stage',
    label: 'SQLite BUSY lock contention recovered via retry',
    expected_category: 'database_error',
    expected_outcome: 'failure',
    expect_retryable: true,
    simulate: () => ({ error: Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' }), auto_recover_demo: true }),
  },
  {
    id: '1i_concurrency_conflict',
    stage: '1I',
    module_name: 'pipeline',
    operation: 'acquire_capture_lock',
    label: 'Duplicate concurrent run blocked by capture lock',
    expected_category: 'concurrency',
    expected_outcome: 'expected_control',
    expect_retryable: true,
    simulate: () => ({ concurrency_demo: true }),
  },
  {
    id: '1i_cancelled_run',
    stage: '1I',
    module_name: 'pipeline',
    operation: 'execute_stage_with_abort',
    label: 'Mid-flight AbortSignal cancellation handled honestly',
    expected_category: 'cancelled',
    expected_outcome: 'expected_control',
    expect_retryable: true,
    simulate: () => ({ error: Object.assign(new Error('Run cancelled by user.'), { name: 'AbortError' }) }),
  },
  {
    id: '1i_unexpected_redacted',
    stage: '1I',
    module_name: 'pipeline',
    operation: 'unhandled_stage_exception',
    label: 'Unexpected exception with secret redaction in message & stack',
    expected_category: 'unexpected',
    expected_outcome: 'failure',
    expect_retryable: false,
    simulate: () => ({
      error: new Error('Boom calling endpoint with key sk-proj-9999999999999999999999'),
      secret_check: 'sk-proj-9999999999999999999999',
    }),
  },
];

export async function runStage1ErrorInjectionSuite(
  callBridge: BridgeCaller,
  options?: { stages?: Stage1Code[]; persist?: boolean }
) {
  const allowed = options?.stages && options.stages.length > 0 ? new Set(options.stages) : null;
  const persist = options?.persist !== false;
  const scenarios = INJECTION_SCENARIOS.filter((s) => !allowed || allowed.has(s.stage));

  const results: Array<{
    id: string;
    stage: Stage1Code;
    label: string;
    detected: boolean;
    classification_match: boolean;
    secret_redacted: boolean;
    recovered: boolean;
    outcome_kind: Stage1OutcomeKind;
    category: Stage1ErrorCategory;
    error_code: string;
    event_id: number | null;
    root_cause: string;
    false_positive: boolean;
    unresolved: boolean;
  }> = [];

  for (const sc of scenarios) {
    const sim = sc.simulate();
    let classified: ClassifiedStage1Error | null = null;
    let recovered = false;

    if (sim.output_validation) {
      const val = validateStage1Output(sc.stage, sim.output_validation.status, sim.output_validation.payload);
      if (!val.ok) {
        classified = classifyStage1Error({
          stage: sc.stage,
          module_name: sc.module_name,
          operation: sc.operation,
          error: val.anomaly.root_cause,
          error_code: val.anomaly.error_code,
          category: val.anomaly.category,
          outcome_kind: val.anomaly.outcome_kind,
          severity: val.anomaly.severity,
          retryable: val.anomaly.retryable,
          root_cause: val.anomaly.root_cause,
          actionable_hint: val.anomaly.actionable_hint,
          affected_output: val.anomaly.affected_output,
        });
      }
    } else if (sim.resource_check) {
      const budget = checkResourceBudget({ maxRssMb: sim.resource_check.maxRssMb });
      if (!budget.ok) {
        classified = classifyStage1Error({
          stage: sc.stage,
          module_name: sc.module_name,
          operation: sc.operation,
          error: budget.reason || 'Resource budget exceeded',
          diagnostic_context: { rss_mb: budget.rss_mb, free_mem_mb: budget.free_mem_mb },
        });
      }
    } else if (sim.concurrency_demo) {
      const testCaptureId = -999999;
      acquireCaptureLock(testCaptureId, 1001);
      const conflict = acquireCaptureLock(testCaptureId, 1002);
      releaseCaptureLock(testCaptureId, 1001);
      if (!conflict.ok) {
        classified = classifyStage1Error({
          stage: sc.stage,
          module_name: sc.module_name,
          operation: sc.operation,
          error: Object.assign(new Error(`Capture already running in run #${conflict.holderRunId}.`), { code: 'CONCURRENCY_CONFLICT' }),
        });
      }
    } else {
      classified = classifyStage1Error({
        stage: sc.stage,
        module_name: sc.module_name,
        operation: sc.operation,
        error: sim.error,
        http_status: sim.http_status ?? null,
        headers: sim.headers ?? null,
        url: sim.url ?? null,
      });
    }

    const detected = classified !== null;
    const match = Boolean(
      classified &&
        classified.category === sc.expected_category &&
        classified.outcome_kind === sc.expected_outcome &&
        classified.retryable === sc.expect_retryable
    );
    const leakedSecret = Boolean(
      sim.secret_check &&
        classified &&
        (classified.original_message.includes(sim.secret_check) ||
          (classified.stack_trace || '').includes(sim.secret_check) ||
          JSON.stringify(classified.diagnostic_context).includes(sim.secret_check))
    );

    let eventId: number | null = null;
    if (persist && classified) {
      const rec = await recordStage1Error(callBridge, {
        stage: sc.stage,
        module_name: sc.module_name,
        operation: sc.operation,
        error: sim.error ?? classified.original_message,
        error_code: classified.error_code,
        category: classified.category,
        outcome_kind: classified.outcome_kind,
        severity: classified.severity,
        retryable: classified.retryable,
        root_cause: classified.root_cause,
        actionable_hint: classified.actionable_hint,
        affected_output: classified.affected_output,
        diagnostic_context: { ...classified.diagnostic_context, scenario_id: sc.id, synthetic_injection: true },
        http_status: sim.http_status ?? null,
        headers: sim.headers ?? null,
        url: sim.url ?? null,
        is_synthetic: true,
      });
      eventId = rec?.id ?? null;

      if (sim.auto_recover_demo && eventId !== null) {
        const backoff = computeBackoffMs(1, 50, 200);
        await recordStage1Recovery(callBridge, {
          error_event_id: eventId,
          action_type: 'auto_retry',
          status: 'succeeded',
          attempt_number: 2,
          backoff_ms: backoff,
          detail: `Simulated transient failure auto-recovered on attempt 2 after ${backoff}ms exponential backoff.`,
          new_resolution: 'recovered',
        });
        recovered = true;
      }
    } else if (sim.auto_recover_demo && detected) {
      recovered = true;
    }

    const isBlockedOrNA = classified?.outcome_kind === 'blocked' || classified?.outcome_kind === 'not_applicable';
    const isClientRejection = classified?.outcome_kind === 'client_rejection';
    const isExpected = isExpectedControlOutcome(classified?.outcome_kind, classified?.category, null);
    results.push({
      id: sc.id,
      stage: sc.stage,
      label: sc.label,
      detected,
      classification_match: match,
      secret_redacted: !leakedSecret,
      recovered,
      outcome_kind: classified?.outcome_kind || 'failure',
      category: classified?.category || 'unexpected',
      error_code: classified?.error_code || 'NOT_DETECTED',
      event_id: eventId,
      root_cause: classified?.root_cause || 'Not detected',
      false_positive: false,
      unresolved: !recovered && !isBlockedOrNA && !isExpected && !isClientRejection,
    });
  }

  // Also test false-positive resistance on a VALID output
  const fpCheckValidMeta = validateStage1Output('1C', 'extracted', { title: 'Valid Resource', canonical_url: 'https://example.com' });
  const fpCheckValidWeb = validateStage1Output('1F', 'extracted', { clean_text: 'Real article text here.', word_count: 4 });
  const fpCheckValidSummary = validateStage1Output('1H', 'completed', { headline: 'Clean headline', brief_summary: 'Summary text.' });
  const falsePositives = [!fpCheckValidMeta.ok, !fpCheckValidWeb.ok, !fpCheckValidSummary.ok].filter(Boolean).length;

  const byStage: Record<string, { total: number; detected: number; matched: number; recovered: number }> = {};
  for (const r of results) {
    byStage[r.stage] = byStage[r.stage] || { total: 0, detected: 0, matched: 0, recovered: 0 };
    byStage[r.stage].total += 1;
    if (r.detected) byStage[r.stage].detected += 1;
    if (r.classification_match) byStage[r.stage].matched += 1;
    if (r.recovered) byStage[r.stage].recovered += 1;
  }

  return {
    ok: results.every((r) => r.detected && r.classification_match && r.secret_redacted) && falsePositives === 0,
    total_injected: results.length,
    detected_count: results.filter((r) => r.detected).length,
    classification_matched: results.filter((r) => r.classification_match).length,
    secrets_redacted_ok: results.every((r) => r.secret_redacted),
    recovered_count: results.filter((r) => r.recovered).length,
    expected_control_count: results.filter((r) => r.outcome_kind === 'expected_control').length,
    client_rejection_count: results.filter((r) => r.outcome_kind === 'client_rejection').length,
    blocked_or_na_count: results.filter((r) => r.outcome_kind === 'blocked' || r.outcome_kind === 'not_applicable').length,
    unresolved_count: results.filter((r) => r.unresolved).length,
    false_positives: falsePositives,
    by_stage: byStage,
    results,
  };
}

// ── Evidence-based reclassification of existing real events (audit-safe) ───

export async function reclassifyExistingStage1Events(
  callBridge: BridgeCaller,
  options?: { include_synthetic?: boolean }
): Promise<{
  ok: boolean;
  scanned: number;
  reclassified_count: number;
  unchanged_count: number;
  changes: Array<{
    id: number;
    stage: Stage1Code;
    previous: { error_code: string; category: string; outcome_kind: string; severity: string; resolution_status: string };
    next: { error_code: string; category: string; outcome_kind: string; severity: string; resolution_status: string; root_cause: string };
  }>;
}> {
  const listRes = await callBridge<{ ok?: boolean; events?: Stage1ErrorRecord[] }>({
    op: 'err_list_events',
    include_synthetic: Boolean(options?.include_synthetic),
    limit: 300,
    offset: 0,
  });
  if (!listRes.ok || !Array.isArray(listRes.data.events)) {
    return { ok: false, scanned: 0, reclassified_count: 0, unchanged_count: 0, changes: [] };
  }

  const changes: Array<{
    id: number;
    stage: Stage1Code;
    previous: { error_code: string; category: string; outcome_kind: string; severity: string; resolution_status: string };
    next: { error_code: string; category: string; outcome_kind: string; severity: string; resolution_status: string; root_cause: string };
  }> = [];
  let unchangedCount = 0;

  for (const ev of listRes.data.events) {
    // Never overwrite manually ignored or recovered events' resolution status
    const preserveManualResolution = ev.resolution_status === 'recovered' || ev.resolution_status === 'ignored';
    const ctx = (ev.diagnostic_context && typeof ev.diagnostic_context === 'object') ? ev.diagnostic_context : {};
    const rawHttpStatus =
      typeof ctx.http_status === 'number'
        ? ctx.http_status
        : typeof ctx.status_code === 'number'
          ? ctx.status_code
          : null;
    const rawNativeCode =
      typeof ctx.native_code === 'string' && ctx.native_code
        ? ctx.native_code
        : typeof ctx.response_code === 'string' && ctx.response_code
          ? ctx.response_code
          : undefined;
    const rawErrName = typeof ctx.error_name === 'string' ? ctx.error_name : undefined;
    const errObj = Object.assign(new Error(ev.original_message || ev.root_cause), {
      ...(rawErrName ? { name: rawErrName } : {}),
      ...(rawNativeCode ? { code: rawNativeCode } : {}),
    });

    const classified = classifyStage1Error({
      stage: ev.stage,
      module_name: ev.module_name,
      operation: ev.operation,
      error: errObj,
      http_status: rawHttpStatus,
      affected_output: ev.affected_output,
      diagnostic_context: { ...ctx },
    });

    const nextResolution: Stage1ResolutionStatus = preserveManualResolution
      ? ev.resolution_status
      : defaultResolutionForClassified(classified.outcome_kind, classified.category, classified.error_code);

    const changed =
      ev.error_code !== classified.error_code ||
      ev.category !== classified.category ||
      ev.outcome_kind !== classified.outcome_kind ||
      ev.severity !== classified.severity ||
      ev.resolution_status !== nextResolution ||
      ev.retryable !== classified.retryable ||
      ev.root_cause !== classified.root_cause;

    if (!changed) {
      unchangedCount += 1;
      continue;
    }

    const reason = `Reclassified from ${ev.error_code}/${ev.category}/${ev.outcome_kind}/${ev.resolution_status} to ${classified.error_code}/${classified.category}/${classified.outcome_kind}/${nextResolution} based on preserved diagnostic evidence (original message, HTTP status, and error code).`;
    const upRes = await callBridge<{ ok?: boolean }>({
      op: 'err_reclassify_event',
      id: ev.id,
      fingerprint: classified.fingerprint,
      error_code: classified.error_code,
      category: classified.category,
      outcome_kind: classified.outcome_kind,
      severity: classified.severity,
      retryable: classified.retryable,
      root_cause: classified.root_cause,
      actionable_hint: classified.actionable_hint,
      resolution_status: nextResolution,
      reason,
    });
    if (upRes.ok) {
      changes.push({
        id: ev.id,
        stage: ev.stage,
        previous: {
          error_code: ev.error_code,
          category: ev.category,
          outcome_kind: ev.outcome_kind,
          severity: ev.severity,
          resolution_status: ev.resolution_status,
        },
        next: {
          error_code: classified.error_code,
          category: classified.category,
          outcome_kind: classified.outcome_kind,
          severity: classified.severity,
          resolution_status: nextResolution,
          root_cause: classified.root_cause,
        },
      });
    }
  }

  return {
    ok: true,
    scanned: listRes.data.events.length,
    reclassified_count: changes.length,
    unchanged_count: unchangedCount,
    changes,
  };
}
