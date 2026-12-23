import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Download,
  EyeOff,
  FlaskConical,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';

interface RecoveryAction {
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

interface ErrorEvent {
  id: number;
  fingerprint: string;
  stage: string;
  module_name: string;
  source_id: number | null;
  capture_id: number | null;
  run_id: number | null;
  operation: string;
  outcome_kind: 'failure' | 'partial' | 'blocked' | 'unavailable' | 'not_applicable' | 'recovered' | 'expected_control' | 'client_rejection';
  error_code: string;
  category: string;
  root_cause: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  retryable: boolean;
  affected_output: string | null;
  original_message: string;
  stack_trace: string | null;
  actionable_hint: string;
  fallback_used: string | null;
  diagnostic_context: Record<string, unknown>;
  attempt_number: number;
  resolution_status: string;
  is_synthetic: boolean;
  occurred_at: number;
  resolved_at: number | null;
  recovery_actions?: RecoveryAction[];
}

interface RootCauseGroup {
  fingerprint: string;
  stage: string;
  error_code: string;
  category: string;
  root_cause: string;
  severity: string;
  outcome_kind: string;
  retryable: boolean;
  actionable_hint: string;
  count: number;
  real_count?: number;
  synthetic_count?: number;
  open_count: number;
  recovered_count: number;
  expected_count?: number;
  client_rejected_count?: number;
  latest_at: number;
  latest_event_id: number;
  sample_message: string;
  affected_captures: number[];
  affected_sources: number[];
}

interface ProductionHealth {
  status: 'healthy' | 'degraded' | 'attention';
  open_operational_failures: number;
  critical_high_open: number;
  unexpected_open: number;
  recovered_count: number;
  blocked_external_count: number;
  expected_control_count: number;
  client_rejected_count?: number;
  not_applicable_count: number;
  partial_unavailable_open: number;
  ignored_count: number;
}

interface SyntheticSummary {
  total: number;
  recovered_count: number;
  expected_control_count: number;
  client_rejected_count?: number;
  blocked_or_na_count: number;
  unresolved_count: number;
}

interface SummaryData {
  integrity: string;
  total: number;
  total_all?: number;
  real_count: number;
  synthetic_count: number;
  by_stage: Record<string, number>;
  by_stage_real?: Record<string, number>;
  by_category: Record<string, number>;
  by_severity: Record<string, number>;
  by_outcome: Record<string, number>;
  by_resolution: Record<string, number>;
  production_health?: ProductionHealth;
  synthetic_summary?: SyntheticSummary;
  recovery_actions_total: number;
  recovery_actions_succeeded: number;
  recovery_actions_synthetic_total?: number;
  root_cause_groups: RootCauseGroup[];
}

interface FallbackStrategy {
  stage: string;
  trigger: string;
  strategy: string;
  honest_status: string;
}

interface ResourceBudget {
  ok: boolean;
  rss_mb: number;
  heap_used_mb: number;
  free_mem_mb: number;
  total_mem_mb: number;
  reason?: string;
}

interface InjectionResult {
  id: string;
  stage: string;
  label: string;
  detected: boolean;
  classification_match: boolean;
  secret_redacted: boolean;
  recovered: boolean;
  outcome_kind: string;
  category: string;
  error_code: string;
  event_id: number | null;
  root_cause: string;
  false_positive: boolean;
  unresolved: boolean;
}

interface InjectionReport {
  ok: boolean;
  total_injected: number;
  detected_count: number;
  classification_matched: number;
  secrets_redacted_ok: boolean;
  recovered_count: number;
  expected_control_count?: number;
  blocked_or_na_count: number;
  unresolved_count: number;
  false_positives: number;
  by_stage: Record<string, { total: number; detected: number; matched: number; recovered: number }>;
  results: InjectionResult[];
}

interface AuditReport {
  ok: boolean;
  findings_total: number;
  newly_logged: number;
  stuck_runs_found: number;
  missing_files_found: number;
  stale_recovery?: { recovered_count: number; recovered_run_ids: number[] } | null;
}

const STAGE_CODES = ['1A', '1B', '1C', '1D', '1E', '1F', '1G', '1H', '1I'] as const;

const OUTCOME_STYLE: Record<string, string> = {
  failure: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#f08b82]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#e8ba6c]',
  blocked: 'border-[#e87a3d]/40 bg-[#e87a3d]/10 text-[#f29f70]',
  unavailable: 'border-[#5a534a] bg-[#24211d] text-[#c7c0b5]',
  not_applicable: 'border-[#3a352e] bg-[#1a1815] text-[#8f887d]',
  expected_control: 'border-[#4b6f8a]/40 bg-[#1a2630] text-[#8fc0e5]',
  client_rejection: 'border-[#7c6a4a]/45 bg-[#262118] text-[#d9c095]',
  recovered: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#6fd099]',
};

const SEVERITY_STYLE: Record<string, string> = {
  critical: 'text-[#ff786e] font-semibold',
  high: 'text-[#f08b82]',
  medium: 'text-[#e8ba6c]',
  low: 'text-[#9e978c]',
};

const RESOLUTION_STYLE: Record<string, string> = {
  open: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#f08b82]',
  unresolved: 'border-[#d45a4f]/50 bg-[#d45a4f]/15 text-[#ff9188]',
  retrying: 'border-[#e87a3d]/40 bg-[#e87a3d]/10 text-[#f29f70]',
  recovered: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#6fd099]',
  blocked_external: 'border-[#e87a3d]/35 bg-[#e87a3d]/10 text-[#e8a47f]',
  expected: 'border-[#4b6f8a]/40 bg-[#1a2630] text-[#8fc0e5]',
  client_rejected: 'border-[#7c6a4a]/45 bg-[#262118] text-[#d9c095]',
  not_applicable: 'border-[#3a352e] bg-[#1a1815] text-[#8f887d]',
  ignored: 'border-[#3a352e] bg-[#1a1815] text-[#7a7369]',
};

function fmtTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const ErrorObservatoryView: React.FC = () => {
  const [tab, setTab] = useState<'log' | 'groups' | 'injection'>('log');
  const [events, setEvents] = useState<ErrorEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [fallbacks, setFallbacks] = useState<FallbackStrategy[]>([]);
  const [budget, setBudget] = useState<ResourceBudget | null>(null);
  const [activeLocksCount, setActiveLocksCount] = useState(0);
  const [bufferCount, setBufferCount] = useState(0);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [injectionReport, setInjectionReport] = useState<InjectionReport | null>(null);
  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);

  // Filters
  const [q, setQ] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [resolutionFilter, setResolutionFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [includeSynthetic, setIncludeSynthetic] = useState(false);

  // Inspector
  const [selected, setSelected] = useState<ErrorEvent | null>(null);

  const loadObservatory = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (stageFilter) params.set('stage', stageFilter);
      if (outcomeFilter) params.set('outcome_kind', outcomeFilter);
      if (resolutionFilter) params.set('resolution_status', resolutionFilter);
      if (severityFilter) params.set('severity', severityFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      params.set('include_synthetic', includeSynthetic ? '1' : '0');
      params.set('limit', '150');

      const res = await fetch(`/api/error-observatory?${params.toString()}`);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ kind: 'err', text: data.error || `Failed to load Error Observatory (HTTP ${res.status}).` });
        return;
      }
      setEvents(data.events || []);
      setTotal(Number(data.total || 0));
      setSummary(data.summary || null);
      setFallbacks(data.fallback_strategies || []);
      setBudget(data.resource_budget || null);
      setActiveLocksCount(Array.isArray(data.runtime?.active_locks) ? data.runtime.active_locks.length : 0);
      setBufferCount(Number(data.fallback_buffer?.count || 0));

      if (selected) {
        const refreshed = (data.events || []).find((e: ErrorEvent) => e.id === selected.id);
        if (refreshed) setSelected(refreshed);
      }
    } catch (err) {
      setBanner({ kind: 'err', text: `Could not reach Error Observatory API: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, stageFilter, outcomeFilter, resolutionFilter, severityFilter, categoryFilter, includeSynthetic, selected?.id]);

  useEffect(() => {
    void loadObservatory();
  }, [loadObservatory]);

  const handleAudit = async () => {
    setBusyAction('audit');
    setBanner(null);
    try {
      const res = await fetch('/api/error-observatory/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stale_after_seconds: 300, auto_recover_stale: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ kind: 'err', text: data.error || 'Silent/stuck job audit failed.' });
        return;
      }
      setAuditReport(data as AuditReport);
      setBanner({
        kind: data.findings_total > 0 ? 'warn' : 'ok',
        text: `Audit finished: ${data.findings_total} finding(s) detected (${data.newly_logged} newly logged, ${data.stuck_runs_found} stuck run(s), ${data.missing_files_found} missing file(s)).`,
      });
      await loadObservatory(true);
    } catch (err) {
      setBanner({ kind: 'err', text: `Audit error: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  };

  const handleInjectSuite = async () => {
    setBusyAction('inject');
    setBanner(null);
    try {
      const res = await fetch('/api/error-observatory/inject-tests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ persist: true }),
      });
      const data = (await res.json()) as InjectionReport;
      if (!res.ok) {
        setBanner({ kind: 'err', text: 'Fault-injection suite failed to execute.' });
        return;
      }
      setInjectionReport(data);
      setTab('injection');
      setBanner({
        kind: data.ok ? 'ok' : 'warn',
        text: `1A–1I fault injection: ${data.detected_count}/${data.total_injected} detected, ${data.classification_matched}/${data.total_injected} classified accurately, ${data.recovered_count} recovered, ${data.false_positives} false positives, secrets redacted=${data.secrets_redacted_ok ? 'yes' : 'no'}.`,
      });
      await loadObservatory(true);
    } catch (err) {
      setBanner({ kind: 'err', text: `Injection error: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearSynthetic = async () => {
    setBusyAction('clear');
    setBanner(null);
    try {
      const res = await fetch('/api/error-observatory/synthetic', { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ kind: 'err', text: data.error || 'Could not clear synthetic test events.' });
        return;
      }
      setBanner({ kind: 'ok', text: `Cleared ${data.deleted || 0} synthetic test event(s). All real errors and Stage 1–6 data remain untouched.` });
      if (selected?.is_synthetic) setSelected(null);
      await loadObservatory(true);
    } catch (err) {
      setBanner({ kind: 'err', text: `Clear failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryEvent = async (ev: ErrorEvent, force = false) => {
    setBusyAction(`retry:${ev.id}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/error-observatory/${ev.id}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ kind: 'err', text: data.error || `Retry failed (HTTP ${res.status}).` });
        return;
      }
      setBanner({
        kind: 'ok',
        text: data.simulated
          ? `Simulated retry completed for #${ev.id} (${data.event?.resolution_status || 'updated'}).`
          : `Retry triggered for #${ev.id} (status: ${data.event?.resolution_status || 'updated'}).`,
      });
      if (data.event) setSelected(data.event);
      await loadObservatory(true);
    } catch (err) {
      setBanner({ kind: 'err', text: `Retry failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStatusAction = async (ev: ErrorEvent, action: 'mark_resolved' | 'mark_ignored' | 'reopen') => {
    setBusyAction(`status:${ev.id}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/error-observatory/${ev.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ kind: 'err', text: data.error || 'Could not update status.' });
        return;
      }
      if (data.event) setSelected(data.event);
      await loadObservatory(true);
    } catch (err) {
      setBanner({ kind: 'err', text: `Status update failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  };

  const prodHealth = summary?.production_health;
  const synthSum = summary?.synthetic_summary;
  const healthStatus = prodHealth?.status || 'healthy';
  const openCount = prodHealth?.open_operational_failures ?? 0;
  const recoveredCount = prodHealth?.recovered_count ?? 0;
  const blockedCount = prodHealth?.blocked_external_count ?? 0;
  const expectedCount = prodHealth?.expected_control_count ?? 0;
  const clientRejectedCount = prodHealth?.client_rejected_count ?? 0;
  const naCount = prodHealth?.not_applicable_count ?? 0;
  const critHighOpenCount = prodHealth?.critical_high_open ?? 0;
  const unexpectedOpenCount = prodHealth?.unexpected_open ?? 0;
  const categoryOptions = Object.keys(summary?.by_category || {}).sort();

  const handleExport = async (format: 'json' | 'csv') => {
    setBusyAction(`export:${format}`);
    setBanner(null);
    try {
      const params = new URLSearchParams();
      params.set('format', format);
      if (q.trim()) params.set('q', q.trim());
      if (stageFilter) params.set('stage', stageFilter);
      if (outcomeFilter) params.set('outcome_kind', outcomeFilter);
      if (resolutionFilter) params.set('resolution_status', resolutionFilter);
      if (severityFilter) params.set('severity', severityFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      params.set('include_synthetic', includeSynthetic ? '1' : '0');

      const res = await fetch(`/api/error-observatory/export?${params.toString()}`);
      if (!res.ok) {
        setBanner({ kind: 'err', text: `Export failed (HTTP ${res.status}).` });
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const nameMatch = disp.match(/filename="([^"]+)"/);
      const filename = nameMatch ? nameMatch[1] : `stage1-error-observatory.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBanner({
        kind: 'ok',
        text: `Exported ${events.length} visible filtered event(s) (redacted) as ${format.toUpperCase()}.`,
      });
    } catch (err) {
      setBanner({ kind: 'err', text: `Export error: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReclassify = async () => {
    setBusyAction('reclassify');
    setBanner(null);
    try {
      const res = await fetch('/api/error-observatory/reclassify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ include_synthetic: false }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ kind: 'err', text: data.error || 'Failed to reclassify events.' });
        return;
      }
      setBanner({
        kind: 'ok',
        text: `Evidence-based reclassification scanned ${data.scanned} real event(s): ${data.reclassified_count} updated with full audit trail, ${data.unchanged_count} already accurate.`,
      });
      await loadObservatory(true);
    } catch (err) {
      setBanner({ kind: 'err', text: `Reclassification error: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="min-w-0 space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#2c2823] bg-[#1a1815] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert className="h-5 w-5 shrink-0 text-[#e87a3d]" />
            <h1 className="truncate text-lg font-semibold text-[#f1ede6]">Stage 1 Error Observatory</h1>
            <span className="shrink-0 rounded border border-[#3a352e] bg-[#24211d] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[#b9b2a7]">
              1A–1I
            </span>
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${
                healthStatus === 'healthy'
                  ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#6fd099]'
                  : healthStatus === 'degraded'
                    ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#e8ba6c]'
                    : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#f08b82]'
              }`}
            >
              Real Health: {healthStatus}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#9e978c]">
            Production health reflects only real Stage 1 operational failures — synthetic tests, recovered incidents, blocked external sources, and expected control outcomes are tracked separately.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleExport('json')}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a352e] bg-[#24211d] px-2.5 py-1.5 text-xs font-medium text-[#e5dfd6] hover:bg-[#2f2b25] disabled:opacity-50"
          >
            {busyAction === 'export:json' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5 text-[#6fd099]" />}
            Export JSON
          </button>
          <button
            type="button"
            onClick={() => void handleExport('csv')}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a352e] bg-[#24211d] px-2.5 py-1.5 text-xs font-medium text-[#e5dfd6] hover:bg-[#2f2b25] disabled:opacity-50"
          >
            {busyAction === 'export:csv' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5 text-[#e8ba6c]" />}
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void handleReclassify()}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a352e] bg-[#24211d] px-3 py-1.5 text-xs font-medium text-[#e5dfd6] hover:bg-[#2f2b25] disabled:opacity-50"
          >
            {busyAction === 'reclassify' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wrench className="h-3.5 w-3.5 text-[#8fc0e5]" />}
            Reclassify Real Events
          </button>
          <button
            type="button"
            onClick={() => void handleAudit()}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a352e] bg-[#24211d] px-3 py-1.5 text-xs font-medium text-[#e5dfd6] hover:bg-[#2f2b25] disabled:opacity-50"
          >
            {busyAction === 'audit' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5 text-[#d9a043]" />}
            Scan Silent / Stuck
          </button>
          <button
            type="button"
            onClick={() => void handleInjectSuite()}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e87a3d]/40 bg-[#e87a3d]/15 px-3 py-1.5 text-xs font-medium text-[#f5a476] hover:bg-[#e87a3d]/25 disabled:opacity-50"
          >
            {busyAction === 'inject' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical className="h-3.5 w-3.5" />}
            Run 1A–1I Injection Suite
          </button>
          {(summary?.synthetic_count || 0) > 0 && (
            <button
              type="button"
              onClick={() => void handleClearSynthetic()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a352e] bg-[#1a1815] px-2.5 py-1.5 text-xs text-[#b9b2a7] hover:border-[#d45a4f]/40 hover:text-[#f08b82] disabled:opacity-50"
            >
              {busyAction === 'clear' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              Clear Synthetic ({summary?.synthetic_count})
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadObservatory()}
            disabled={loading}
            aria-label="Refresh Error Observatory"
            className="inline-flex items-center justify-center rounded-lg border border-[#3a352e] bg-[#24211d] p-1.5 text-[#b9b2a7] hover:text-[#f1ede6]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${
            banner.kind === 'ok'
              ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#9ce0b9]'
              : banner.kind === 'warn'
                ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#f0ce92]'
                : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#f59f98]'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} aria-label="Dismiss message">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Production Health KPI Strip (strictly real system failures separated from rejections/blocks/synthetic) */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-lg border border-[#2c2823] bg-[#1a1815] p-3">
          <div className="text-[11px] text-[#8f887d]">Real Open Failures</div>
          <div className={`mt-1 text-xl font-semibold ${openCount > 0 ? 'text-[#f08b82]' : 'text-[#4ea876]'}`}>
            {openCount}
          </div>
          <div className="mt-0.5 text-[10px] text-[#7a7369]">
            {critHighOpenCount} high/crit · {unexpectedOpenCount} unexpected
          </div>
        </div>
        <div className="rounded-lg border border-[#2c2823] bg-[#1a1815] p-3">
          <div className="text-[11px] text-[#8f887d]">Blocked External</div>
          <div className="mt-1 text-xl font-semibold text-[#f29f70]">{blockedCount}</div>
          <div className="mt-0.5 text-[10px] text-[#7a7369]">401/403, 429, bot walls</div>
        </div>
        <div className="rounded-lg border border-[#2c2823] bg-[#1a1815] p-3">
          <div className="text-[11px] text-[#8f887d]">Client / Security</div>
          <div className="mt-1 text-xl font-semibold text-[#d9c095]">{clientRejectedCount}</div>
          <div className="mt-0.5 text-[10px] text-[#7a7369]">Bad JSON, blocked hosts</div>
        </div>
        <div className="rounded-lg border border-[#2c2823] bg-[#1a1815] p-3">
          <div className="text-[11px] text-[#8f887d]">Not Applicable</div>
          <div className="mt-1 text-xl font-semibold text-[#c7c0b5]">{naCount}</div>
          <div className="mt-0.5 text-[10px] text-[#7a7369]">No-content / unsupported</div>
        </div>
        <div className="rounded-lg border border-[#2c2823] bg-[#1a1815] p-3">
          <div className="text-[11px] text-[#8f887d]">Recovered / Control</div>
          <div className="mt-1 text-xl font-semibold text-[#6fd099]">
            {recoveredCount} <span className="text-sm font-normal text-[#8fc0e5]">/ {expectedCount}</span>
          </div>
          <div className="mt-0.5 text-[10px] text-[#7a7369]">
            {summary?.recovery_actions_succeeded ?? 0}/{summary?.recovery_actions_total ?? 0} real audit ops
          </div>
        </div>
        <div className="rounded-lg border border-[#3a3550] bg-[#191722] p-3">
          <div className="text-[11px] text-[#b9abef]">Synthetic Tests</div>
          <div className="mt-1 text-xl font-semibold text-[#d3c8ff]">{synthSum?.total ?? summary?.synthetic_count ?? 0}</div>
          <div className="mt-0.5 text-[10px] text-[#9b8ec9]">
            {synthSum?.recovered_count ?? 0} rec · {synthSum?.expected_control_count ?? 0} ctrl (isolated)
          </div>
        </div>
      </div>

      {/* Stage 1 Coverage Strip (real open operational failures vs total shown) */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#2c2823] bg-[#171512] p-2.5">
        <span className="mr-1 text-[10px] font-medium uppercase tracking-wider text-[#847d73]">Stage 1 (Real Open):</span>
        <button
          type="button"
          onClick={() => setStageFilter('')}
          className={`rounded px-2 py-1 text-[11px] font-medium transition ${
            stageFilter === '' ? 'bg-[#e87a3d] text-[#151412]' : 'bg-[#24211d] text-[#b9b2a7] hover:text-[#f1ede6]'
          }`}
        >
          All ({summary?.real_count ?? 0} real)
        </button>
        {STAGE_CODES.map((code) => {
          const openReal = summary?.by_stage_real?.[code] ?? 0;
          const totalInView = summary?.by_stage?.[code] ?? 0;
          const active = stageFilter === code;
          return (
            <button
              key={code}
              type="button"
              onClick={() => setStageFilter(active ? '' : code)}
              title={`${openReal} real open failure(s), ${totalInView} event(s) in current filter`}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
                active
                  ? 'bg-[#e87a3d] text-[#151412]'
                  : openReal > 0
                    ? 'border border-[#d45a4f]/40 bg-[#24211d] text-[#f1ede6] hover:border-[#e87a3d]/50'
                    : 'bg-[#1d1b18] text-[#8f887d] hover:text-[#f1ede6]'
              }`}
            >
              <span>{code}</span>
              <span className={`text-[10px] ${active ? 'text-[#151412]/80' : openReal > 0 ? 'text-[#f08b82]' : 'text-[#5a534a]'}`}>
                {openReal}
              </span>
            </button>
          );
        })}
        <span className="ml-auto hidden text-[10px] text-[#7a7369] sm:inline">
          Locks: {activeLocksCount} · RSS: {budget?.rss_mb ?? 0} MB · DB: {summary?.integrity ?? 'ok'} · Buffer: {bufferCount}
        </span>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#2c2823] pb-2">
        {[
          { id: 'log', label: `Error Log (${total})` },
          { id: 'groups', label: `Root-Cause Groups (${summary?.root_cause_groups?.length ?? 0})` },
          { id: 'injection', label: 'Injection Report & Fallbacks' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as 'log' | 'groups' | 'injection')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === t.id
                ? 'border border-[#e87a3d]/40 bg-[#e87a3d]/15 text-[#f5a476]'
                : 'text-[#9e978c] hover:bg-[#24211d] hover:text-[#f1ede6]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: ERROR LOG */}
      {tab === 'log' && (
        <div className="space-y-3">
          {/* Search & Filters */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
            <div className="relative lg:col-span-2">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#7a7369]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search message, code, root cause, op…"
                className="w-full rounded-lg border border-[#332f29] bg-[#151412] py-1.5 pl-8 pr-3 text-xs text-[#f1ede6] placeholder:text-[#6c655c] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>
            <select
              value={outcomeFilter}
              onChange={(e) => setOutcomeFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#d6d0c6] focus:border-[#e87a3d] focus:outline-none"
            >
              <option value="">All Outcomes</option>
              <option value="failure">Failure</option>
              <option value="partial">Partial</option>
              <option value="blocked">Blocked</option>
              <option value="unavailable">Unavailable</option>
              <option value="not_applicable">Not Applicable</option>
              <option value="client_rejection">Client / Security Rejection</option>
              <option value="expected_control">Expected Control</option>
              <option value="recovered">Recovered</option>
            </select>
            <select
              value={resolutionFilter}
              onChange={(e) => setResolutionFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#d6d0c6] focus:border-[#e87a3d] focus:outline-none"
            >
              <option value="">All Resolutions</option>
              <option value="open">Open</option>
              <option value="retrying">Retrying</option>
              <option value="unresolved">Unresolved</option>
              <option value="recovered">Recovered</option>
              <option value="blocked_external">Blocked External</option>
              <option value="client_rejected">Client / Security Rejected</option>
              <option value="expected">Expected Control</option>
              <option value="not_applicable">Not Applicable</option>
              <option value="ignored">Ignored</option>
            </select>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#d6d0c6] focus:border-[#e87a3d] focus:outline-none"
            >
              <option value="">All Categories</option>
              {categoryOptions.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#d6d0c6] focus:border-[#e87a3d] focus:outline-none"
            >
              <option value="">All Severities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#9e978c]">
            <input
              type="checkbox"
              checked={includeSynthetic}
              onChange={(e) => setIncludeSynthetic(e.target.checked)}
              className="rounded border-[#3a352e] bg-[#151412] accent-[#e87a3d]"
            />
            Include synthetic fault-injection test events
          </label>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            {/* List */}
            <div className={`${selected ? 'lg:col-span-7' : 'lg:col-span-12'} min-w-0 space-y-2`}>
              {loading && events.length === 0 ? (
                <div className="flex items-center justify-center gap-2 rounded-xl border border-[#2c2823] bg-[#1a1815] py-12 text-xs text-[#9e978c]">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading error events…
                </div>
              ) : events.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-[#2c2823] bg-[#1a1815] px-4 py-12 text-center">
                  <ShieldCheck className="h-8 w-8 text-[#4ea876]" />
                  <p className="mt-2 text-sm font-medium text-[#f1ede6]">No matching Stage 1 errors</p>
                  <p className="mt-1 max-w-md text-xs text-[#8f887d]">
                    Click <strong className="text-[#d6d0c6]">Scan Silent / Stuck</strong> to inspect SQLite for anomalies or run the <strong className="text-[#d6d0c6]">1A–1I Injection Suite</strong> to test detection and recovery.
                  </p>
                </div>
              ) : (
                events.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setSelected(ev)}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      selected?.id === ev.id
                        ? 'border-[#e87a3d]/60 bg-[#24201b]'
                        : 'border-[#2c2823] bg-[#1a1815] hover:border-[#423c34] hover:bg-[#1f1c18]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-[#2a2620] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#f1ede6]">
                          {ev.stage}
                        </span>
                        <span className="font-mono text-[11px] text-[#f5a476]">{ev.error_code}</span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${OUTCOME_STYLE[ev.outcome_kind] || OUTCOME_STYLE.unavailable}`}>
                          {ev.outcome_kind.replace('_', ' ')}
                        </span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] ${RESOLUTION_STYLE[ev.resolution_status] || RESOLUTION_STYLE.open}`}>
                          {ev.resolution_status.replace('_', ' ')}
                        </span>
                        {ev.is_synthetic && (
                          <span className="rounded border border-[#4a4268] bg-[#252136] px-1.5 py-0.5 text-[10px] text-[#b9abef]">
                            synthetic
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[10px] text-[#847d73]">
                        <span className={SEVERITY_STYLE[ev.severity]}>{ev.severity}</span>
                        <span>{fmtTime(ev.occurred_at)}</span>
                      </div>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs text-[#e5dfd6]">{ev.root_cause}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#847d73]">
                      <span>op: {ev.operation}</span>
                      <span>category: {ev.category}</span>
                      {ev.capture_id !== null && <span>capture #{ev.capture_id}</span>}
                      {ev.source_id !== null && <span>source #{ev.source_id}</span>}
                      {ev.run_id !== null && <span>run #{ev.run_id}</span>}
                      <span>attempts: {ev.attempt_number}</span>
                    </div>
                  </button>
                ))
              )}
            </div>

            {/* Inspector */}
            {selected && (
              <div className="min-w-0 rounded-xl border border-[#3a352e] bg-[#1a1815] p-4 lg:col-span-5">
                <div className="flex items-start justify-between gap-2 border-b border-[#2c2823] pb-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-[#2a2620] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#f1ede6]">
                        {selected.stage} · {selected.module_name}
                      </span>
                      <span className="font-mono text-xs text-[#f5a476]">{selected.error_code}</span>
                    </div>
                    <div className="mt-1 text-[10px] text-[#847d73]">
                      Event #{selected.id} · fingerprint {selected.fingerprint}
                    </div>
                  </div>
                  <button type="button" onClick={() => setSelected(null)} aria-label="Close inspector" className="text-[#847d73] hover:text-[#f1ede6]">
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Actions */}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleRetryEvent(selected, false)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#e87a3d]/40 bg-[#e87a3d]/15 px-2.5 py-1.5 text-[11px] font-medium text-[#f5a476] hover:bg-[#e87a3d]/25 disabled:opacity-50"
                  >
                    {busyAction === `retry:${selected.id}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                    {selected.is_synthetic ? 'Simulate Retry' : 'Retry Stage / Run'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleStatusAction(selected, 'mark_resolved')}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#4ea876]/40 bg-[#4ea876]/10 px-2.5 py-1.5 text-[11px] text-[#7ed6a4] hover:bg-[#4ea876]/20 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3 w-3" /> Resolved
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleStatusAction(selected, 'mark_ignored')}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#3a352e] bg-[#24211d] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:text-[#f1ede6] disabled:opacity-50"
                  >
                    <EyeOff className="h-3 w-3" /> Ignore
                  </button>
                  {selected.resolution_status !== 'open' && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleStatusAction(selected, 'reopen')}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#3a352e] bg-[#24211d] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:text-[#f1ede6] disabled:opacity-50"
                    >
                      <Ban className="h-3 w-3" /> Reopen
                    </button>
                  )}
                </div>

                <div className="mt-4 space-y-3 text-xs">
                  <div>
                    <div className="text-[10px] font-medium uppercase tracking-wider text-[#847d73]">Root Cause</div>
                    <p className="mt-0.5 text-[#f1ede6]">{selected.root_cause}</p>
                  </div>
                  <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                    <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-[#d9a043]">
                      <Wrench className="h-3 w-3" /> Actionable Guidance
                    </div>
                    <p className="mt-1 text-[#d6d0c6]">{selected.actionable_hint}</p>
                  </div>
                  <div>
                    <div className="text-[10px] font-medium uppercase tracking-wider text-[#847d73]">Redacted Original Message</div>
                    <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded border border-[#2c2823] bg-[#12110f] p-2 font-mono text-[11px] text-[#c7c0b5]">
                      {selected.original_message}
                    </pre>
                  </div>
                  {selected.stack_trace && (
                    <div>
                      <div className="text-[10px] font-medium uppercase tracking-wider text-[#847d73]">Redacted Stack Trace</div>
                      <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded border border-[#2c2823] bg-[#12110f] p-2 font-mono text-[10px] text-[#9e978c]">
                        {selected.stack_trace}
                      </pre>
                    </div>
                  )}
                  <div>
                    <div className="text-[10px] font-medium uppercase tracking-wider text-[#847d73]">Diagnostic Context (Redacted)</div>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-[#2c2823] bg-[#12110f] p-2 font-mono text-[10px] text-[#9e978c]">
                      {JSON.stringify(selected.diagnostic_context || {}, null, 2)}
                    </pre>
                  </div>

                  {/* Recovery Timeline */}
                  <div>
                    <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-[#847d73]">
                      <History className="h-3 w-3" /> Recovery History ({selected.recovery_actions?.length || 0})
                    </div>
                    {(!selected.recovery_actions || selected.recovery_actions.length === 0) ? (
                      <p className="mt-1 text-[11px] text-[#6c655c]">No recovery actions recorded yet.</p>
                    ) : (
                      <div className="mt-1.5 space-y-1.5">
                        {selected.recovery_actions.map((ra) => (
                          <div key={ra.id} className="rounded border border-[#2c2823] bg-[#151412] p-2 text-[11px]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-[#e5dfd6]">{ra.action_type}</span>
                              <span className={ra.status === 'succeeded' ? 'text-[#6fd099]' : ra.status === 'failed' ? 'text-[#f08b82]' : 'text-[#e8ba6c]'}>
                                {ra.status}
                              </span>
                            </div>
                            {ra.detail && <p className="mt-0.5 text-[#9e978c]">{ra.detail}</p>}
                            <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-[#6c655c]">
                              <span>attempt #{ra.attempt_number}</span>
                              {ra.backoff_ms !== null && <span>backoff {ra.backoff_ms}ms</span>}
                              <span>{ra.previous_resolution} → {ra.new_resolution}</span>
                              <span>{fmtTime(ra.created_at)}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ROOT-CAUSE GROUPS */}
      {tab === 'groups' && (
        <div className="space-y-2">
          {(summary?.root_cause_groups?.length || 0) === 0 ? (
            <div className="rounded-xl border border-[#2c2823] bg-[#1a1815] py-10 text-center text-xs text-[#8f887d]">
              No grouped root causes yet.
            </div>
          ) : (
            (summary?.root_cause_groups || []).map((g) => (
              <div key={g.fingerprint} className="rounded-xl border border-[#2c2823] bg-[#1a1815] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-[#2a2620] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#f1ede6]">
                      {g.stage}
                    </span>
                    <span className="font-mono text-xs text-[#f5a476]">{g.error_code}</span>
                    <span className="text-[11px] text-[#8f887d]">{g.category}</span>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${OUTCOME_STYLE[g.outcome_kind] || OUTCOME_STYLE.unavailable}`}>
                      {g.outcome_kind}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px]">
                    <span className="text-[#f1ede6]">{g.real_count ?? g.count} real</span>
                    {(g.synthetic_count || 0) > 0 && <span className="text-[#b9abef]">{g.synthetic_count} synthetic</span>}
                    <span className="text-[#f08b82]">{g.open_count} open</span>
                    {(g.client_rejected_count || 0) > 0 && <span className="text-[#d9c095]">{g.client_rejected_count} rejected</span>}
                    {(g.expected_count || 0) > 0 && <span className="text-[#8fc0e5]">{g.expected_count} expected</span>}
                    <span className="text-[#6fd099]">{g.recovered_count} recovered</span>
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-[#e5dfd6]">{g.root_cause}</p>
                <p className="mt-1 text-[11px] text-[#9e978c]">Hint: {g.actionable_hint}</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#7a7369]">
                  <span>
                    Latest: {fmtTime(g.latest_at)}
                    {g.affected_captures.length > 0 ? ` · captures: ${g.affected_captures.slice(0, 6).map((c) => `#${c}`).join(', ')}` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setStageFilter(g.stage);
                      setCategoryFilter(g.category);
                      setTab('log');
                    }}
                    className="text-[#f5a476] hover:underline"
                  >
                    Filter events →
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 3: INJECTION REPORT & FALLBACKS */}
      {tab === 'injection' && (
        <div className="space-y-4">
          {auditReport && (
            <div className="rounded-xl border border-[#332f29] bg-[#1a1815] p-3.5 text-xs">
              <div className="flex items-center gap-2 font-medium text-[#f1ede6]">
                <Clock className="h-4 w-4 text-[#d9a043]" />
                Latest Silent-Failure & Stuck-Job Audit
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded border border-[#2c2823] bg-[#151412] p-2">
                  <div className="text-[10px] text-[#847d73]">Total Findings</div>
                  <div className="text-sm font-semibold text-[#f1ede6]">{auditReport.findings_total}</div>
                </div>
                <div className="rounded border border-[#2c2823] bg-[#151412] p-2">
                  <div className="text-[10px] text-[#847d73]">Newly Logged</div>
                  <div className="text-sm font-semibold text-[#e8ba6c]">{auditReport.newly_logged}</div>
                </div>
                <div className="rounded border border-[#2c2823] bg-[#151412] p-2">
                  <div className="text-[10px] text-[#847d73]">Stuck Runs Found</div>
                  <div className="text-sm font-semibold text-[#f08b82]">{auditReport.stuck_runs_found}</div>
                </div>
                <div className="rounded border border-[#2c2823] bg-[#151412] p-2">
                  <div className="text-[10px] text-[#847d73]">Missing Files Found</div>
                  <div className="text-sm font-semibold text-[#f08b82]">{auditReport.missing_files_found}</div>
                </div>
              </div>
            </div>
          )}

          {injectionReport ? (
            <div className="rounded-xl border border-[#332f29] bg-[#1a1815] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {injectionReport.ok ? (
                    <CheckCircle2 className="h-4 w-4 text-[#4ea876]" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-[#d9a043]" />
                  )}
                  <h2 className="text-sm font-semibold text-[#f1ede6]">Stage 1A–1I Fault-Injection Verification Report</h2>
                </div>
                <span className="text-xs text-[#9e978c]">
                  {injectionReport.detected_count}/{injectionReport.total_injected} detected · {injectionReport.recovered_count} recovered · {injectionReport.expected_control_count ?? 0} expected control · {injectionReport.false_positives} false positives · {injectionReport.unresolved_count} unresolved
                </span>
              </div>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-[#2c2823] text-[#847d73]">
                      <th className="py-1.5 pr-2">Stage</th>
                      <th className="py-1.5 pr-2">Scenario</th>
                      <th className="py-1.5 pr-2">Category</th>
                      <th className="py-1.5 pr-2">Outcome</th>
                      <th className="py-1.5 pr-2">Detected</th>
                      <th className="py-1.5 pr-2">Redacted</th>
                      <th className="py-1.5">State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {injectionReport.results.map((r) => (
                      <tr key={r.id} className="border-b border-[#24211d] text-[#d6d0c6]">
                        <td className="py-1.5 pr-2 font-mono">{r.stage}</td>
                        <td className="py-1.5 pr-2">{r.label}</td>
                        <td className="py-1.5 pr-2 font-mono text-[10px] text-[#b9b2a7]">{r.category}</td>
                        <td className="py-1.5 pr-2">
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${OUTCOME_STYLE[r.outcome_kind] || OUTCOME_STYLE.unavailable}`}>
                            {r.outcome_kind.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="py-1.5 pr-2">{r.detected && r.classification_match ? <span className="text-[#6fd099]">PASS</span> : <span className="text-[#f08b82]">FAIL</span>}</td>
                        <td className="py-1.5 pr-2">{r.secret_redacted ? <span className="text-[#6fd099]">OK</span> : <span className="text-[#f08b82]">LEAK</span>}</td>
                        <td className="py-1.5">
                          {r.recovered ? (
                            <span className="text-[#6fd099]">recovered</span>
                          ) : r.outcome_kind === 'client_rejection' ? (
                            <span className="text-[#d9c095]">client/security rejection</span>
                          ) : r.outcome_kind === 'expected_control' ? (
                            <span className="text-[#8fc0e5]">expected control</span>
                          ) : r.outcome_kind === 'blocked' || r.outcome_kind === 'not_applicable' ? (
                            <span className="text-[#e8ba6c]">{r.outcome_kind.replace('_', ' ')}</span>
                          ) : (
                            <span className="text-[#9e978c]">unresolved (expected)</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-xl border border-[#2c2823] bg-[#1a1815] py-8 text-center text-xs text-[#8f887d]">
              <AlertCircle className="h-6 w-6 text-[#7a7369]" />
              <p className="mt-2">Click <strong className="text-[#e5dfd6]">Run 1A–1I Injection Suite</strong> above to run synthetic fault-injection tests without touching real data.</p>
            </div>
          )}

          {/* Safe Fallback Strategies Reference */}
          <div className="rounded-xl border border-[#2c2823] bg-[#1a1815] p-4">
            <h2 className="text-sm font-semibold text-[#f1ede6]">Stage 1 Safe Fallback Adapters (Local-First, ₹0)</h2>
            <p className="mt-0.5 text-[11px] text-[#8f887d]">
              Never fabricates extraction results or turns unresolved failures into success.
            </p>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {fallbacks.map((fb, idx) => (
                <div key={`${fb.stage}-${idx}`} className="rounded-lg border border-[#2c2823] bg-[#151412] p-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-[#f5a476]">{fb.stage} · {fb.trigger}</span>
                    <span className={`rounded border px-1.5 py-0.5 text-[9px] uppercase ${OUTCOME_STYLE[fb.honest_status] || OUTCOME_STYLE.unavailable}`}>
                      {fb.honest_status}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#b9b2a7]">{fb.strategy}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
