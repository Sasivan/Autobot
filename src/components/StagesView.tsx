import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Cpu,
  Database,
  Layout,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  StageImplStatus,
  StagesApiResponse,
  StageVerificationStatus,
  StageView,
  SubstageView,
} from '../types';

const IMPL_BADGE: Record<StageImplStatus, string> = {
  Completed: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  'Partially completed': 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  'In progress': 'border-[#e87a3d]/40 bg-[#e87a3d]/10 text-[#e87a3d]',
  Planned: 'border-[#332f29] bg-[#151412] text-[#847d73]',
  Blocked: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
};

const VERIFY_BADGE: Record<StageVerificationStatus, string> = {
  passed: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
  unverified: 'border-[#332f29] bg-[#151412] text-[#847d73]',
};

function formatTime(unixSec: number | null): string {
  if (!unixSec) return 'Not verified yet';
  return new Date(unixSec * 1000).toLocaleString();
}

export const StagesView: React.FC = () => {
  const [data, setData] = useState<StagesApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expandedStage, setExpandedStage] = useState<number>(1);
  const [selectedSubstageId, setSelectedSubstageId] = useState<string>('1A');
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verifyingStage, setVerifyingStage] = useState<number | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch('/api/stages');
      if (!res.ok || !(res.headers.get('content-type') || '').includes('application/json')) {
        setError(`Could not load development stages (HTTP ${res.status}).`);
        return;
      }
      const json = (await res.json()) as StagesApiResponse;
      setData(json);
    } catch (err) {
      setError(`Backend request failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const verifyOne = async (substageId: string) => {
    if (verifyingId || verifyingStage !== null) return;
    setVerifyingId(substageId);
    setError('');
    try {
      const res = await fetch(`/api/stages/${encodeURIComponent(substageId)}/verify`, {
        method: 'POST',
      });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('application/json')) {
        setError(`Verification request failed for ${substageId} (HTTP ${res.status}).`);
        return;
      }
      const json = (await res.json()) as StagesApiResponse;
      setData({ stages: json.stages, totals: json.totals });
    } catch (err) {
      setError(`Verification error for ${substageId}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setVerifyingId(null);
    }
  };

  const verifyStage = async (stage: StageView) => {
    if (verifyingId || verifyingStage !== null) return;
    setVerifyingStage(stage.number);
    setError('');
    try {
      for (const sub of stage.substages) {
        setVerifyingId(sub.id);
        const res = await fetch(`/api/stages/${encodeURIComponent(sub.id)}/verify`, {
          method: 'POST',
        });
        if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
          const json = (await res.json()) as StagesApiResponse;
          setData({ stages: json.stages, totals: json.totals });
        }
      }
    } catch (err) {
      setError(`Stage ${stage.number} verification interrupted: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setVerifyingId(null);
      setVerifyingStage(null);
    }
  };

  const selectedSubstage: SubstageView | null = useMemo(() => {
    if (!data) return null;
    for (const st of data.stages) {
      for (const sub of st.substages) {
        if (sub.id === selectedSubstageId) return sub;
      }
    }
    return data.stages[0]?.substages[0] || null;
  }, [data, selectedSubstageId]);

  if (loading) {
    return (
      <div className="mx-auto flex max-w-6xl items-center justify-center py-24 text-sm text-[#847d73]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
        Loading development stages...
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Header & Totals */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#e87a3d]" />
            <h1 className="text-lg font-semibold text-[#f4f1ec]">Development Stages Dashboard</h1>
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[#847d73]">
            Inspect all 6 implementation stages and run live verification checks against the running Express backend,
            Python bridge, local ML model caches, real media files, and SQLite database. Planned stages (3–6) are
            never marked as passing until implemented.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data && (
            <div className="flex flex-wrap gap-2 text-[11px]">
              <span className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 font-mono text-[#b9b2a7]">
                {data.totals.implemented_substages} implemented
              </span>
              <span className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 font-mono text-[#847d73]">
                {data.totals.planned_substages} planned
              </span>
              <span className="rounded-lg border border-[#4ea876]/40 bg-[#4ea876]/10 px-2.5 py-1.5 font-mono text-[#4ea876]">
                {data.totals.verified_passed} passed
              </span>
              {data.totals.verified_failed > 0 && (
                <span className="rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2.5 py-1.5 font-mono text-[#d45a4f]">
                  {data.totals.verified_failed} failed
                </span>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-4 py-3 text-xs text-[#f4f1ec]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="shrink-0 rounded border border-[#d45a4f]/50 px-2.5 py-1 font-medium text-[#d45a4f] hover:bg-[#d45a4f]/10"
          >
            Retry Connection
          </button>
        </div>
      )}

      {data && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
          {/* Left: Stage Cards + Expandable Substages */}
          <div className="min-w-0 space-y-3">
            {data.stages.map((stage) => {
              const isOpen = expandedStage === stage.number;
              const isPlanned = stage.implementation_status === 'Planned';
              return (
                <section
                  key={stage.number}
                  className={`overflow-hidden rounded-2xl border transition ${
                    isOpen
                      ? 'border-[#e87a3d]/60 bg-[#1d1b18]'
                      : 'border-[#332f29] bg-[#1d1b18]/80 hover:border-[#332f29]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setExpandedStage(isOpen ? 0 : stage.number);
                      if (!isOpen && stage.substages[0]) {
                        setSelectedSubstageId(stage.substages[0].id);
                      }
                    }}
                    className="w-full p-4 text-left"
                  >
                    <div className="flex flex-col items-start gap-2.5 sm:flex-row sm:justify-between sm:gap-3">
                      <div className="w-full min-w-0 sm:flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {isOpen ? (
                            <ChevronDown className="h-4 w-4 shrink-0 text-[#e87a3d]" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 text-[#847d73]" />
                          )}
                          <span className="font-mono text-xs font-semibold text-[#e87a3d]">
                            Stage {stage.number}
                          </span>
                          <h2 className="text-sm font-semibold text-[#f4f1ec]">{stage.title}</h2>
                        </div>
                        <p className="mt-1.5 pl-6 text-xs leading-relaxed text-[#847d73]">
                          {stage.description}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-6 sm:pl-0">
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-medium ${IMPL_BADGE[stage.implementation_status]}`}>
                          {stage.implementation_status}
                        </span>
                        <span className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${VERIFY_BADGE[stage.verification_status]}`}>
                          {stage.verification_status}
                        </span>
                      </div>
                    </div>

                    <div className="mt-3 pl-6">
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#847d73]">
                        <span>
                          {stage.completed_count}/{stage.total_substages} substages implemented ·{' '}
                          {stage.pending_count} pending · {stage.verified_passed_count} verified passing
                        </span>
                        <span className="font-mono">
                          {stage.last_verified_at ? formatTime(stage.last_verified_at) : 'Unverified'}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#151412]">
                        <div
                          className={`h-full transition-all ${isPlanned ? 'bg-[#332f29]' : 'bg-[#4ea876]'}`}
                          style={{ width: `${stage.progress_pct}%` }}
                        />
                      </div>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="border-t border-[#332f29] bg-[#151412]/70 p-3">
                      <div className="mb-2.5 flex items-center justify-between px-1">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                          Substages ({stage.substages.length})
                        </span>
                        {!isPlanned && (
                          <button
                            type="button"
                            disabled={verifyingId !== null}
                            onClick={() => void verifyStage(stage)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                          >
                            {verifyingStage === stage.number ? (
                              <Loader2 className="h-3 w-3 animate-spin text-[#e87a3d]" />
                            ) : (
                              <Play className="h-3 w-3 text-[#e87a3d]" />
                            )}
                            Verify Stage {stage.number}
                          </button>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        {stage.substages.map((sub) => {
                          const selected = selectedSubstage?.id === sub.id;
                          const isBusy = verifyingId === sub.id;
                          return (
                            <div
                              key={sub.id}
                              onClick={() => setSelectedSubstageId(sub.id)}
                              className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                                selected
                                  ? 'border-[#e87a3d] bg-[#1d1b18]'
                                  : 'border-[#332f29]/70 bg-[#1d1b18]/50 hover:border-[#332f29]'
                              }`}
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2">
                                {sub.verification.status === 'passed' ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                                ) : sub.verification.status === 'failed' ? (
                                  <XCircle className="h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
                                ) : sub.verification.status === 'partial' ? (
                                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#d9a043]" />
                                ) : (
                                  <Clock className="h-3.5 w-3.5 shrink-0 text-[#847d73]" />
                                )}
                                <span className="shrink-0 font-mono text-[11px] font-semibold text-[#e87a3d]">
                                  {sub.id}
                                </span>
                                <span className="truncate font-medium text-[#f4f1ec]">{sub.title}</span>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <span className={`hidden rounded border px-1.5 py-0.5 text-[10px] sm:inline ${IMPL_BADGE[sub.implementation_status]}`}>
                                  {sub.implementation_status}
                                </span>
                                <button
                                  type="button"
                                  disabled={verifyingId !== null}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedSubstageId(sub.id);
                                    void verifyOne(sub.id);
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[10px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                                >
                                  {isBusy && <Loader2 className="h-2.5 w-2.5 animate-spin text-[#e87a3d]" />}
                                  Verify
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          {/* Right: Selected Substage Detail & Live Evidence */}
          <aside className="min-w-0 lg:sticky lg:top-20 lg:self-start">
            {selectedSubstage ? (
              <div className="space-y-4 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 text-xs">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-[#e87a3d]/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#e87a3d]">
                        {selectedSubstage.id}
                      </span>
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-medium ${IMPL_BADGE[selectedSubstage.implementation_status]}`}>
                        {selectedSubstage.implementation_status}
                      </span>
                    </div>
                    <h3 className="mt-2 text-base font-semibold text-[#f4f1ec]">
                      {selectedSubstage.title}
                    </h3>
                  </div>

                  <button
                    type="button"
                    disabled={verifyingId !== null}
                    onClick={() => void verifyOne(selectedSubstage.id)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                  >
                    {verifyingId === selectedSubstage.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    Verify
                  </button>
                </div>

                <p className="leading-relaxed text-[#b9b2a7]">{selectedSubstage.purpose}</p>

                {/* Live Verification Status Box */}
                <div className="rounded-xl border border-[#332f29] bg-[#151412] p-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                      Live Verification Result
                    </span>
                    <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${VERIFY_BADGE[selectedSubstage.verification.status]}`}>
                      {selectedSubstage.verification.status}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div>
                      <span className="text-[#847d73]">Checks: </span>
                      <span className="font-mono text-[#f4f1ec]">
                        {selectedSubstage.verification.tests_passed}/{selectedSubstage.verification.tests_run}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#847d73]">Ran: </span>
                      <span className="font-mono text-[#b9b2a7]">
                        {formatTime(selectedSubstage.verification.verified_at)}
                      </span>
                    </div>
                  </div>
                  {selectedSubstage.verification.output_summary && (
                    <p className="mt-2 text-[11px] text-[#f4f1ec]">
                      {selectedSubstage.verification.output_summary}
                    </p>
                  )}
                  {selectedSubstage.verification.error_message && (
                    <p className="mt-1.5 text-[11px] text-[#d9a043]">
                      {selectedSubstage.verification.error_message}
                    </p>
                  )}
                  {selectedSubstage.verification.evidence.length > 0 && (
                    <ul className="mt-2.5 space-y-1 overflow-hidden border-t border-[#332f29]/70 pt-2 font-mono text-[10px] leading-relaxed text-[#b9b2a7]">
                      {selectedSubstage.verification.evidence.map((ev, i) => (
                        <li
                          key={i}
                          className={`break-words ${
                            ev.startsWith('PASS')
                              ? 'text-[#4ea876]'
                              : ev.startsWith('FAIL')
                                ? 'text-[#d45a4f]'
                                : 'text-[#847d73]'
                          }`}
                        >
                          {ev}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Metadata sections */}
                {selectedSubstage.technologies.length > 0 && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                      <Cpu className="h-3 w-3" /> Technologies
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {selectedSubstage.technologies.map((t) => (
                        <span key={t} className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[11px] text-[#b9b2a7]">
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {selectedSubstage.ai_models.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                      Local AI Models
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {selectedSubstage.ai_models.map((m) => (
                        <span key={m} className="rounded border border-[#e87a3d]/30 bg-[#e87a3d]/10 px-2 py-0.5 font-mono text-[11px] text-[#e87a3d]">
                          {m}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {selectedSubstage.backend_files.length > 0 && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                      <Code2 className="h-3 w-3" /> Backend Files
                    </div>
                    <div className="space-y-1 font-mono text-[11px] text-[#b9b2a7]">
                      {selectedSubstage.backend_files.map((f) => (
                        <div key={f}>{f}</div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedSubstage.db_tables.length > 0 && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                      <Database className="h-3 w-3" /> Database Tables
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {selectedSubstage.db_tables.map((t) => (
                        <span key={t} className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 font-mono text-[11px] text-[#f4f1ec]">
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {selectedSubstage.frontend_components.length > 0 && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                      <Layout className="h-3 w-3" /> Frontend Components
                    </div>
                    <div className="space-y-1 font-mono text-[11px] text-[#b9b2a7]">
                      {selectedSubstage.frontend_components.map((c) => (
                        <div key={c}>{c}</div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                    Test Cases
                  </div>
                  <ul className="list-inside list-disc space-y-1 text-[11px] text-[#b9b2a7]">
                    {selectedSubstage.test_cases.map((tc) => (
                      <li key={tc}>{tc}</li>
                    ))}
                  </ul>
                </div>

                {selectedSubstage.known_limitations.length > 0 && (
                  <div className="border-t border-[#332f29] pt-3">
                    <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                      Known Limitations
                    </div>
                    <ul className="space-y-1 text-[11px] text-[#847d73]">
                      {selectedSubstage.known_limitations.map((lim) => (
                        <li key={lim}>• {lim}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : null}
          </aside>
        </div>
      )}
    </div>
  );
};
