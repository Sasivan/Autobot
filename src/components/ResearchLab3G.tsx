import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  GitCompare,
  History,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  WifiOff,
  XCircle,
} from 'lucide-react';

export interface DiffOperationRow {
  op: 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test';
  path: string;
  value?: unknown;
  from?: string;
}

export interface ResearchSnapshotRow {
  id: number;
  target_type: string;
  target_key: string;
  target_record_id: number | null;
  registry_id: number | null;
  target_label: string;
  version_number: number;
  content_digest: string;
  trigger_kind: string;
  status: string;
  snapshot: Record<string, unknown>;
  diff_patch: DiffOperationRow[];
  change_summary: string;
  changes_count: number;
  provenance: Record<string, unknown>;
  captured_at: number;
}

export interface RefreshScheduleRow {
  id: number;
  schedule_key: string;
  target_type: string;
  target_key: string;
  target_label: string;
  target_url: string | null;
  registry_id: number | null;
  cron_expr: string;
  cadence_label: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';
  enabled: boolean;
  offline_policy: 'preserve_cached_offline' | 'live_when_online_else_preserve';
  last_run_at: number | null;
  next_run_at: number;
  last_status: string;
  last_error: string | null;
  consecutive_failures: number;
  created_at: number;
  updated_at: number;
}

export interface HistoryOverviewPayload {
  ok: boolean;
  latest_targets: ResearchSnapshotRow[];
  recent_versions: ResearchSnapshotRow[];
  schedules: RefreshScheduleRow[];
  counts: {
    targets_tracked: number;
    total_versions: number;
    changed_versions: number;
    preserved_runs: number;
    schedules_total: number;
    schedules_enabled: number;
    schedules_due: number;
  };
}

interface VerifyCheckResult {
  substage: string;
  status: 'passed' | 'partial' | 'failed';
  passed: number;
  total: number;
  checks: { name: string; ok: boolean; detail: string }[];
}

interface ResearchLab3GPanelProps {
  verifying: boolean;
  verifyResult: VerifyCheckResult | null;
  onVerify: () => void;
  onReloadOverview: () => Promise<void>;
  showToast: (kind: 'ok' | 'warn' | 'err', text: string) => void;
}

function fmtTime(sec: number | null | undefined): string {
  if (!sec) return '—';
  return new Date(sec * 1000).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function snapStatusColor(st: string): string {
  if (st === 'changed') return 'text-[#e87a3d]';
  if (st === 'recorded' || st === 'unchanged') return 'text-[#4ea876]';
  if (st === 'offline_preserved' || st === 'failed_preserved') return 'text-[#e2ae52]';
  return 'text-[#9d9589]';
}

export const ResearchLab3GPanel: React.FC<ResearchLab3GPanelProps> = ({
  verifying,
  verifyResult,
  onVerify,
  onReloadOverview,
  showToast,
}) => {
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const onReloadRef = useRef(onReloadOverview);
  onReloadRef.current = onReloadOverview;

  const [data, setData] = useState<HistoryOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [runningDue, setRunningDue] = useState(false);
  const [subTab, setSubTab] = useState<'history' | 'schedules'>('history');

  // Target version viewer state
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [selectedTarget, setSelectedTarget] = useState<{ target_type: string; target_key: string } | null>(null);
  const [targetVersions, setTargetVersions] = useState<ResearchSnapshotRow[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);

  // Schedule form state
  const [schedTargetChoice, setSchedTargetChoice] = useState<string>('custom');
  const [schedType, setSchedType] = useState<'repository' | 'resource_research' | 'inspection' | 'enrichment' | 'trust_reassess'>('repository');
  const [schedKey, setSchedKey] = useState('');
  const [schedLabel, setSchedLabel] = useState('');
  const [schedUrl, setSchedUrl] = useState('');
  const [schedCadence, setSchedCadence] = useState<'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom'>('weekly');
  const [schedCron, setSchedCron] = useState('0 2 * * 0');
  const [schedPolicy, setSchedPolicy] = useState<'preserve_cached_offline' | 'live_when_online_else_preserve'>('preserve_cached_offline');
  const [savingSched, setSavingSched] = useState(false);
  const [busySchedId, setBusySchedId] = useState<number | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/research-lab/3g');
      if (!res.ok) {
        showToastRef.current('err', `Could not load Stage 3G history overview (HTTP ${res.status}).`);
        return;
      }
      const json = (await res.json()) as HistoryOverviewPayload;
      setData(json);
      setSelectedTarget((prev) => {
        if (prev && json.latest_targets.some((t) => t.target_type === prev.target_type && t.target_key === prev.target_key)) {
          return prev;
        }
        const first = json.latest_targets[0];
        return first ? { target_type: first.target_type, target_key: first.target_key } : null;
      });
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : 'Failed to load 3G data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadTargetVersions = useCallback(async (target_type: string, target_key: string) => {
    setLoadingVersions(true);
    try {
      const res = await fetch(
        `/api/research-lab/3g/history/${encodeURIComponent(target_key)}?target_type=${encodeURIComponent(target_type)}`,
      );
      if (!res.ok) return;
      const json = (await res.json()) as { versions?: ResearchSnapshotRow[] };
      setTargetVersions(json.versions || []);
    } finally {
      setLoadingVersions(false);
    }
  }, []);

  useEffect(() => {
    if (selectedTarget) {
      void loadTargetVersions(selectedTarget.target_type, selectedTarget.target_key);
    } else {
      setTargetVersions([]);
    }
  }, [selectedTarget, loadTargetVersions]);

  const handleCaptureSnapshots = async () => {
    setCapturing(true);
    try {
      const res = await fetch('/api/research-lab/3g/capture-snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trigger_kind: 'manual' }),
      });
      const json = (await res.json()) as HistoryOverviewPayload & {
        created?: number;
        changed?: number;
        skipped_unchanged?: number;
        error?: string;
      };
      if (!res.ok) {
        showToastRef.current('err', json.error || `Snapshot capture failed (HTTP ${res.status}).`);
        return;
      }
      setData(json);
      if (!selectedTarget && json.latest_targets?.length) {
        setSelectedTarget({ target_type: json.latest_targets[0].target_type, target_key: json.latest_targets[0].target_key });
      } else if (selectedTarget) {
        void loadTargetVersions(selectedTarget.target_type, selectedTarget.target_key);
      }
      showToastRef.current(
        'ok',
        `Snapshots synced: ${json.created ?? 0} saved (${json.changed ?? 0} changed, ${json.skipped_unchanged ?? 0} unchanged).`,
      );
      await onReloadRef.current();
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : 'Snapshot capture error.');
    } finally {
      setCapturing(false);
    }
  };

  const handleRunDueSchedules = async () => {
    setRunningDue(true);
    try {
      const res = await fetch('/api/research-lab/3g/run-due', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_all_enabled: true }),
      });
      const json = (await res.json()) as HistoryOverviewPayload & { executed_count?: number; error?: string };
      if (!res.ok) {
        showToastRef.current('err', json.error || `Scheduled check failed (HTTP ${res.status}).`);
        return;
      }
      setData(json);
      if (selectedTarget) void loadTargetVersions(selectedTarget.target_type, selectedTarget.target_key);
      showToastRef.current('ok', `Evaluated ${json.executed_count ?? 0} active schedule(s) against vault state.`);
      await onReloadRef.current();
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : 'Schedule run failed.');
    } finally {
      setRunningDue(false);
    }
  };

  const applyTargetPreset = (composite: string) => {
    setSchedTargetChoice(composite);
    if (composite === 'custom') return;
    const found = data?.latest_targets.find((t) => `${t.target_type}|${t.target_key}` === composite);
    if (!found) return;
    const allowedTypes = ['repository', 'resource_research', 'inspection', 'enrichment', 'trust_reassess'] as const;
    const mappedType = allowedTypes.includes(found.target_type as (typeof allowedTypes)[number])
      ? (found.target_type as (typeof allowedTypes)[number])
      : 'trust_reassess';
    setSchedType(mappedType);
    setSchedKey(found.target_key);
    setSchedLabel(found.target_label);
    const provUrl =
      (typeof found.provenance?.source_url === 'string' && found.provenance.source_url) ||
      (typeof found.provenance?.target_url === 'string' && found.provenance.target_url) ||
      '';
    setSchedUrl(provUrl);
  };

  const handleCadenceChange = (cad: typeof schedCadence) => {
    setSchedCadence(cad);
    if (cad === 'hourly') setSchedCron('0 * * * *');
    else if (cad === 'daily') setSchedCron('0 2 * * *');
    else if (cad === 'weekly') setSchedCron('0 2 * * 0');
    else if (cad === 'monthly') setSchedCron('0 3 1 * *');
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedKey.trim() || !schedLabel.trim()) {
      showToastRef.current('warn', 'Provide both target key and readable target label.');
      return;
    }
    setSavingSched(true);
    try {
      const res = await fetch('/api/research-lab/3g/schedules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_type: schedType,
          target_key: schedKey.trim(),
          target_label: schedLabel.trim(),
          target_url: schedUrl.trim() || null,
          cadence_label: schedCadence,
          cron_expr: schedCron.trim(),
          offline_policy: schedPolicy,
          enabled: true,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; schedule?: RefreshScheduleRow; error?: string };
      if (!res.ok) {
        showToastRef.current('err', json.error || `Could not save schedule (HTTP ${res.status}).`);
        return;
      }
      showToastRef.current('ok', `Saved ${schedCadence} schedule (${schedCron}) for ${schedLabel.trim()}.`);
      await loadData(true);
      await onReloadRef.current();
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : 'Failed to create schedule.');
    } finally {
      setSavingSched(false);
    }
  };

  const handleToggleSchedule = async (s: RefreshScheduleRow) => {
    setBusySchedId(s.id);
    try {
      const res = await fetch(`/api/research-lab/3g/schedules/${s.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !s.enabled }),
      });
      if (!res.ok) {
        showToastRef.current('err', `Could not update schedule (HTTP ${res.status}).`);
        return;
      }
      await loadData(true);
    } finally {
      setBusySchedId(null);
    }
  };

  const handleRunOneSchedule = async (s: RefreshScheduleRow, mode: 'auto' | 'offline_preserve') => {
    setBusySchedId(s.id);
    try {
      const res = await fetch(`/api/research-lab/3g/schedules/${s.id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const json = (await res.json()) as { run_status?: string; error?: string };
      if (!res.ok) {
        showToastRef.current('err', json.error || `Schedule run failed (HTTP ${res.status}).`);
        return;
      }
      showToastRef.current('ok', `Schedule "${s.target_label}" finished: ${json.run_status || 'done'}.`);
      await loadData(true);
      if (selectedTarget) void loadTargetVersions(selectedTarget.target_type, selectedTarget.target_key);
      await onReloadRef.current();
    } finally {
      setBusySchedId(null);
    }
  };

  const handleDeleteSchedule = async (s: RefreshScheduleRow) => {
    setBusySchedId(s.id);
    try {
      const res = await fetch(`/api/research-lab/3g/schedules/${s.id}`, { method: 'DELETE' });
      if (!res.ok) return;
      showToastRef.current('ok', `Removed schedule "${s.target_label}".`);
      await loadData(true);
      await onReloadRef.current();
    } finally {
      setBusySchedId(null);
    }
  };

  const filteredTargets = useMemo(() => {
    const list = data?.latest_targets || [];
    if (typeFilter === 'all') return list;
    return list.filter((t) => t.target_type === typeFilter);
  }, [data, typeFilter]);

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-8 text-xs text-[#9d9589]">
        <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />
        Loading Stage 3G versioned research history &amp; refresh schedules...
      </div>
    );
  }

  const counts = data?.counts;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-[#e87a3d]" />
            <h2 className="text-sm font-semibold text-[#f4f1ec]">
              Stage 3G · Versioned Research History, RFC 6902 Diffs &amp; Refresh Scheduling
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-[#9d9589]">
            Content-hashed snapshots with fast-json-patch structural diffs, croner offline schedule validation, and prior-snapshot preservation when offline.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCaptureSnapshots()}
            disabled={capturing}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-medium text-[#161412] hover:bg-[#f08b53] disabled:opacity-50"
          >
            {capturing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitCompare className="h-3.5 w-3.5" />}
            Capture Baseline Snapshots
          </button>
          <button
            type="button"
            onClick={() => void handleRunDueSchedules()}
            disabled={runningDue}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-[#3a352e] bg-[#24211c] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#534b41] disabled:opacity-50"
          >
            {runningDue ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" /> : <RefreshCw className="h-3.5 w-3.5 text-[#d9a043]" />}
            Run Active Schedules
          </button>
          <button
            type="button"
            onClick={onVerify}
            disabled={verifying}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-[#3a352e] bg-[#24211c] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#534b41] disabled:opacity-50"
          >
            {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" /> : <ShieldCheck className="h-3.5 w-3.5 text-[#4ea876]" />}
            Verify 3G
          </button>
        </div>
      </div>

      {/* Stage 3G Dedicated Verification Result */}
      {verifyResult && (
        <section
          aria-label="Stage 3G verification results"
          className="rounded-xl border border-[#2d2923] bg-[#191714] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#26221d] pb-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#f4f1ec]">
              {verifyResult.status === 'passed' ? (
                <CheckCircle2 className="h-4 w-4 text-[#4ea876]" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-[#e2ae52]" />
              )}
              <span>
                Stage 3G Verification: {verifyResult.passed}/{verifyResult.total} checks passed ({verifyResult.status})
              </span>
            </div>
            <span className="font-mono text-[11px] text-[#847d73]">croner + fast-json-patch + SQLite</span>
          </div>
          <ul className="mt-2.5 divide-y divide-[#24211c] text-xs">
            {verifyResult.checks.map((ck) => (
              <li key={ck.name} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span className="flex items-center gap-2 text-[#e6e0d6]">
                  {ck.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
                  )}
                  {ck.name}
                </span>
                <span className="font-mono text-[11px] text-[#9d9589]">{ck.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Targets Tracked</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {counts?.targets_tracked ?? 0}
          </div>
          <div className="text-[11px] text-[#9d9589]">Across 3A–3F modules</div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Snapshot Versions</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {counts?.total_versions ?? 0}
          </div>
          <div className="text-[11px] text-[#9d9589]">
            <span className="text-[#e87a3d]">{counts?.changed_versions ?? 0}</span> diffs recorded
          </div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Offline Preserved Runs</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">
            {counts?.preserved_runs ?? 0}
          </div>
          <div className="text-[11px] text-[#9d9589]">Zero-loss failure guard</div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Refresh Schedules</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {counts?.schedules_enabled ?? 0}
            <span className="text-xs font-normal text-[#847d73]"> / {counts?.schedules_total ?? 0}</span>
          </div>
          <div className="text-[11px] text-[#9d9589]">{counts?.schedules_due ?? 0} currently due</div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1 border-b border-[#2d2923] pb-2" role="tablist" aria-label="Stage 3G sections">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'history'}
          onClick={() => setSubTab('history')}
          className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
            subTab === 'history' ? 'bg-[#e87a3d] text-[#161412]' : 'text-[#b9b2a7] hover:bg-[#24211c] hover:text-[#f4f1ec]'
          }`}
        >
          Version History &amp; Diffs ({data?.latest_targets.length ?? 0})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'schedules'}
          onClick={() => setSubTab('schedules')}
          className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
            subTab === 'schedules' ? 'bg-[#e87a3d] text-[#161412]' : 'text-[#b9b2a7] hover:bg-[#24211c] hover:text-[#f4f1ec]'
          }`}
        >
          Refresh Schedules ({data?.schedules.length ?? 0})
        </button>
      </div>

      {/* SUBTAB 1: VERSION HISTORY & RFC 6902 DIFF TIMELINE */}
      {subTab === 'history' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#f4f1ec]">Tracked Targets</span>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                aria-label="Filter targets by type"
                className="rounded-lg border border-[#332e27] bg-[#141210] px-2.5 py-1 text-xs text-[#d8d1c7]"
              >
                <option value="all">All types</option>
                <option value="repository">Repositories (3C)</option>
                <option value="resource_research">Resource research (3D)</option>
                <option value="inspection">Web inspections (3B)</option>
                <option value="enrichment">Enrichments (3A)</option>
                <option value="trust_assessment">Trust scores (3F)</option>
              </select>
            </div>

            {filteredTargets.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#847d73]">
                No snapshots recorded yet. Click <span className="text-[#f4f1ec]">Capture Baseline Snapshots</span> to record version 1 for all vault research targets.
              </div>
            ) : (
              <ul className="mt-3 max-h-[540px] divide-y divide-[#26221d] overflow-y-auto pr-1">
                {filteredTargets.map((t) => {
                  const active =
                    selectedTarget?.target_type === t.target_type && selectedTarget?.target_key === t.target_key;
                  return (
                    <li key={`${t.target_type}:${t.target_key}`}>
                      <button
                        type="button"
                        onClick={() => setSelectedTarget({ target_type: t.target_type, target_key: t.target_key })}
                        className={`flex w-full items-center justify-between gap-2 px-2.5 py-2.5 text-left transition-colors ${
                          active ? 'bg-[#28231d]' : 'hover:bg-[#221f1a]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-[#f4f1ec]">{t.target_label}</div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-[#847d73]">
                            {t.target_type} · #{t.content_digest.slice(0, 10)}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-xs font-semibold text-[#f4f1ec]">v{t.version_number}</div>
                          <div className={`font-mono text-[10px] ${snapStatusColor(t.status)}`}>{t.status}</div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
            {selectedTarget ? (
              <div className="space-y-3">
                <div className="border-b border-[#26221d] pb-2.5">
                  <div className="text-sm font-semibold text-[#f4f1ec]">
                    {targetVersions[0]?.target_label || selectedTarget.target_key}
                  </div>
                  <div className="font-mono text-[11px] text-[#847d73]">
                    {selectedTarget.target_type} · {selectedTarget.target_key}
                  </div>
                </div>

                {loadingVersions ? (
                  <div className="flex items-center gap-2 py-8 text-xs text-[#9d9589]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" /> Loading version history...
                  </div>
                ) : targetVersions.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[#847d73]">No saved versions for this target.</div>
                ) : (
                  <div className="max-h-[520px] space-y-3 overflow-y-auto pr-1">
                    {targetVersions.map((ver) => (
                      <div key={ver.id} className="rounded-lg border border-[#2b2722] bg-[#161411] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-[#f4f1ec]">v{ver.version_number}</span>
                            <span className={`font-mono text-[11px] ${snapStatusColor(ver.status)}`}>{ver.status}</span>
                            <span className="font-mono text-[11px] text-[#847d73]">trigger:{ver.trigger_kind}</span>
                          </div>
                          <span className="font-mono text-[11px] text-[#9d9589]">{fmtTime(ver.captured_at)}</span>
                        </div>
                        <div className="mt-1 text-xs text-[#d8d1c7]">{ver.change_summary}</div>
                        <div className="mt-1 font-mono text-[10px] text-[#736c63]">digest: {ver.content_digest}</div>

                        {ver.diff_patch.length > 0 && (
                          <div className="mt-2 rounded border border-[#2a2620] bg-[#12100e] p-2">
                            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#e87a3d]">
                              RFC 6902 Field Diffs
                            </div>
                            <ul className="space-y-1 font-mono text-[11px]">
                              {ver.diff_patch.map((op, i) => (
                                <li key={i} className="break-all text-[#e6e0d6]">
                                  <span className="text-[#e87a3d]">{op.op}</span>{' '}
                                  <span className="text-[#9d9589]">{op.path}</span>
                                  {op.value !== undefined ? (
                                    <span className="text-[#4ea876]"> → {JSON.stringify(op.value)}</span>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <details className="mt-2 text-[11px]">
                          <summary className="cursor-pointer text-[#847d73] hover:text-[#f4f1ec]">
                            Normalized state &amp; provenance JSON
                          </summary>
                          <pre className="mt-1.5 max-h-[160px] overflow-auto rounded border border-[#2a2620] bg-[#110f0d] p-2 font-mono text-[10px] text-[#b9b2a7]">
                            {JSON.stringify({ snapshot: ver.snapshot, provenance: ver.provenance }, null, 2)}
                          </pre>
                        </details>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="py-12 text-center text-xs text-[#847d73]">
                Select a target on the left to inspect its version timeline and RFC 6902 field diffs.
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 2: REFRESH SCHEDULES (CRONER) */}
      {subTab === 'schedules' && (
        <div className="space-y-4">
          <form
            onSubmit={handleCreateSchedule}
            className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5"
          >
            <div className="mb-3 flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-[#e87a3d]" />
              <h3 className="text-xs font-semibold text-[#f4f1ec]">Configure Refresh Schedule (croner offline validation)</h3>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-[#847d73]">Pick tracked target (optional)</label>
                <select
                  value={schedTargetChoice}
                  onChange={(e) => applyTargetPreset(e.target.value)}
                  className="w-full rounded-lg border border-[#332e27] bg-[#141210] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
                >
                  <option value="custom">Custom / manual target</option>
                  {(data?.latest_targets || []).map((t) => (
                    <option key={`${t.target_type}|${t.target_key}`} value={`${t.target_type}|${t.target_key}`}>
                      [{t.target_type}] {t.target_label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#847d73]">Target type</label>
                <select
                  value={schedType}
                  onChange={(e) => setSchedType(e.target.value as typeof schedType)}
                  className="w-full rounded-lg border border-[#332e27] bg-[#141210] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
                >
                  <option value="repository">repository (3C)</option>
                  <option value="resource_research">resource_research (3D)</option>
                  <option value="inspection">inspection (3B)</option>
                  <option value="enrichment">enrichment (3A)</option>
                  <option value="trust_reassess">trust_reassess (3F)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#847d73]">Target key</label>
                <input
                  type="text"
                  value={schedKey}
                  onChange={(e) => setSchedKey(e.target.value)}
                  placeholder="e.g. github:systran/faster-whisper"
                  className="w-full rounded-lg border border-[#332e27] bg-[#141210] px-2.5 py-1.5 text-xs text-[#f4f1ec] placeholder-[#6f685f]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#847d73]">Target label</label>
                <input
                  type="text"
                  value={schedLabel}
                  onChange={(e) => setSchedLabel(e.target.value)}
                  placeholder="Readable label"
                  className="w-full rounded-lg border border-[#332e27] bg-[#141210] px-2.5 py-1.5 text-xs text-[#f4f1ec] placeholder-[#6f685f]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#847d73]">Optional public http(s) URL</label>
                <input
                  type="text"
                  value={schedUrl}
                  onChange={(e) => setSchedUrl(e.target.value)}
                  placeholder="https://github.com/..."
                  className="w-full rounded-lg border border-[#332e27] bg-[#141210] px-2.5 py-1.5 text-xs text-[#f4f1ec] placeholder-[#6f685f]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[#847d73]">Cadence</label>
                  <select
                    value={schedCadence}
                    onChange={(e) => handleCadenceChange(e.target.value as typeof schedCadence)}
                    className="w-full rounded-lg border border-[#332e27] bg-[#141210] px-2 py-1.5 text-xs text-[#f4f1ec]"
                  >
                    <option value="hourly">Hourly</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                    <option value="custom">Custom cron</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#847d73]">Cron expression</label>
                  <input
                    type="text"
                    value={schedCron}
                    onChange={(e) => {
                      setSchedCron(e.target.value);
                      setSchedCadence('custom');
                    }}
                    className="w-full rounded-lg border border-[#332e27] bg-[#141210] px-2 py-1.5 font-mono text-xs text-[#f4f1ec]"
                  />
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#26221d] pt-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[#847d73]">Offline policy:</span>
                <select
                  value={schedPolicy}
                  onChange={(e) => setSchedPolicy(e.target.value as typeof schedPolicy)}
                  className="rounded-lg border border-[#332e27] bg-[#141210] px-2.5 py-1 text-xs text-[#d8d1c7]"
                >
                  <option value="preserve_cached_offline">Preserve cached snapshot when offline (recommended)</option>
                  <option value="live_when_online_else_preserve">Refresh live when online, else preserve cached</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={savingSched}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-medium text-[#161412] hover:bg-[#f08b53] disabled:opacity-50"
              >
                {savingSched ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                Save Schedule
              </button>
            </div>
          </form>

          <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
            <h3 className="mb-3 text-xs font-semibold text-[#f4f1ec]">Configured Schedules</h3>
            {(data?.schedules.length ?? 0) === 0 ? (
              <div className="py-8 text-center text-xs text-[#847d73]">
                No refresh schedules configured yet. Add one above using standard cron expressions validated by <span className="font-mono text-[#e87a3d]">croner</span>.
              </div>
            ) : (
              <div className="space-y-2.5">
                {data?.schedules.map((s) => {
                  const busy = busySchedId === s.id;
                  return (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#2b2722] bg-[#161411] p-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-[#f4f1ec]">{s.target_label}</span>
                          <span className="font-mono text-[11px] text-[#e87a3d]">{s.cron_expr}</span>
                          <span className="font-mono text-[11px] text-[#847d73]">
                            ({s.cadence_label}) · {s.enabled ? 'active' : 'paused'}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-[#9d9589]">
                          <span>key: {s.target_key}</span>
                          <span>next: {fmtTime(s.next_run_at)}</span>
                          <span>last: {s.last_run_at ? fmtTime(s.last_run_at) : 'never'} ({s.last_status})</span>
                          {s.consecutive_failures > 0 && (
                            <span className="text-[#e06a5f]">failures: {s.consecutive_failures}</span>
                          )}
                        </div>
                        {s.last_error && (
                          <div className="mt-1 text-[11px] text-[#e2ae52]">Note: {s.last_error}</div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRunOneSchedule(s, 'auto')}
                          className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded border border-[#3a352e] bg-[#24211c] px-2.5 py-1 text-[11px] text-[#f4f1ec] hover:border-[#4ea876] disabled:opacity-50"
                        >
                          <Play className="h-3 w-3 text-[#4ea876]" /> Check State
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRunOneSchedule(s, 'offline_preserve')}
                          className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded border border-[#3a352e] bg-[#24211c] px-2.5 py-1 text-[11px] text-[#e2ae52] hover:border-[#e2ae52] disabled:opacity-50"
                        >
                          <WifiOff className="h-3 w-3" /> Offline Preserve
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleToggleSchedule(s)}
                          aria-label={s.enabled ? `Pause schedule ${s.target_label}` : `Resume schedule ${s.target_label}`}
                          className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded border border-[#3a352e] bg-[#24211c] px-2 py-1 text-[11px] text-[#d8d1c7] hover:border-[#e87a3d] disabled:opacity-50"
                        >
                          {s.enabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteSchedule(s)}
                          aria-label={`Delete schedule ${s.target_label}`}
                          className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded border border-[#3a352e] bg-[#24211c] px-2 py-1 text-[11px] text-[#d45a4f] hover:border-[#d45a4f] disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
