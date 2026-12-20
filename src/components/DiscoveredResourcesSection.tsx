import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Compass,
  ExternalLink,
  Eye,
  Lightbulb,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { formatTimestampMs } from '../lib/share';
import {
  DISCOVERY_TYPE_LABELS,
  RESOURCE_CATEGORIES,
  type DiscoveredResource,
  type ReelResourcesResponse,
  type ResourceCandidate,
  type ResourceCategory,
} from '../types';

interface Props {
  shortcode: string;
  onSeek: (ms: number) => void;
  onOpenResource: (id: number) => void;
}

const STATUS_BADGE: Record<string, string> = {
  pending: 'border-[#332f29] bg-[#151412] text-[#847d73]',
  running: 'border-[#e87a3d]/40 bg-[#e87a3d]/10 text-[#e87a3d]',
  completed: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
};

const VERIFY_BADGE: Record<string, string> = {
  unverified: 'border-[#332f29] bg-[#151412] text-[#847d73]',
  needs_review: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  verified: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  rejected: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
};

export const DiscoveredResourcesSection: React.FC<Props> = ({
  shortcode,
  onSeek,
  onOpenResource,
}) => {
  const [data, setData] = useState<ReelResourcesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState<ResourceCategory>('Other');

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/resources`);
      if (!res.ok) {
        setError('Could not load discovered resources.');
        return;
      }
      setData((await res.json()) as ReelResourcesResponse);
    } catch (err) {
      setError(`Could not load discovered resources from built-in backend: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [shortcode]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (data?.status !== 'running') return;
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, [data?.status, load]);

  const runDiscovery = async () => {
    setRunning(true);
    setError('');
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/discover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Resource discovery failed.');
        return;
      }
      await load();
    } catch {
      setError('Failed to run local resource discovery.');
    } finally {
      setRunning(false);
    }
  };

  const setMentionStatus = async (mentionId: number, status: 'active' | 'rejected') => {
    await fetch(`/api/mentions/${mentionId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    void load();
  };

  const setCandidateStatus = async (id: number, status: 'candidate' | 'confirmed' | 'rejected') => {
    await fetch(`/api/candidates/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identification_status: status }),
    });
    void load();
  };

  const saveEdit = async (id: number) => {
    if (!editName.trim()) return;
    await fetch(`/api/resources/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: editName.trim(), category: editCategory }),
    });
    setEditingId(null);
    void load();
  };

  const groups = useMemo(() => {
    const active = (data?.resources || []).filter((r) => r.mention_status !== 'rejected');
    const explicit = active.filter(
      (r) => r.discovery_type === 'explicit_mention' && !r.is_concept && r.entity_type !== 'contextual_candidate'
    );
    const visual = active.filter(
      (r) =>
        (r.discovery_type === 'visible_url' ||
          r.discovery_type === 'visible_brand' ||
          r.discovery_type === 'visual_product_match') &&
        r.entity_type !== 'contextual_candidate'
    );
    const concepts = active.filter((r) => r.is_concept || r.discovery_type === 'inferred_concept');
    const rejected = (data?.resources || []).filter((r) => r.mention_status === 'rejected');
    return { explicit, visual, concepts, rejected };
  }, [data]);

  const candidates = (data?.candidates || []).filter((c) => c.identification_status !== 'rejected');

  const renderResourceCard = (r: DiscoveredResource) => {
    const isEditing = editingId === r.id;
    return (
      <div
        key={r.id}
        className="rounded-xl border border-[#332f29] bg-[#151412] p-3 text-xs transition hover:border-[#e87a3d]/50"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {isEditing ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="rounded border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                />
                <select
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value as ResourceCategory)}
                  className="rounded border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                >
                  {RESOURCE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void saveEdit(r.id)}
                  className="inline-flex items-center gap-1 rounded bg-[#4ea876]/20 px-2 py-1 text-[11px] font-medium text-[#4ea876]"
                >
                  <Check className="h-3 w-3" /> Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  className="rounded px-1.5 py-1 text-[11px] text-[#847d73] hover:text-[#f4f1ec]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onOpenResource(r.id)}
                  className="font-semibold text-[#f4f1ec] hover:text-[#e87a3d]"
                >
                  {r.name}
                </button>
                <span className="rounded bg-[#26231f] px-1.5 py-0.5 text-[10px] text-[#b9b2a7]">
                  {r.category}
                </span>
                <span className={`rounded border px-1.5 py-0.5 text-[10px] ${VERIFY_BADGE[r.verification_status] || VERIFY_BADGE.unverified}`}>
                  {r.verification_status.replace('_', ' ')}
                </span>
                {r.reel_count > 1 && (
                  <button
                    type="button"
                    onClick={() => onOpenResource(r.id)}
                    className="rounded border border-[#e87a3d]/30 bg-[#e87a3d]/10 px-1.5 py-0.5 text-[10px] text-[#e87a3d]"
                  >
                    {r.reel_count} reels
                  </button>
                )}
              </div>
            )}

            {(r.canonical_url || r.domain) && (
              <div className="mt-1 flex items-center gap-1.5 text-[11px]">
                {r.canonical_url ? (
                  <a
                    href={r.canonical_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex max-w-full items-center gap-1 truncate font-mono text-[#e87a3d] hover:underline"
                  >
                    <span className="truncate">{r.canonical_url}</span>
                    <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                  </a>
                ) : (
                  <span className="font-mono text-[#847d73]">{r.domain}</span>
                )}
              </div>
            )}

            {r.description && <p className="mt-1 text-[11px] leading-relaxed text-[#b9b2a7]">{r.description}</p>}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <span className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
              {Math.round(r.confidence * 100)}%
            </span>
            <button
              type="button"
              onClick={() => {
                setEditingId(r.id);
                setEditName(r.name);
                setEditCategory(r.category);
              }}
              className="rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
              title="Edit resource name or category"
            >
              <Pencil className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => void setMentionStatus(r.mention_id, 'rejected')}
              className="rounded p-1 text-[#847d73] hover:text-[#d45a4f]"
              title="Reject incorrect identification for this reel"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-[#847d73]">
          <span>{DISCOVERY_TYPE_LABELS[r.discovery_type] || r.discovery_type}</span>
          {r.discovery_method && <span className="font-mono">· {r.discovery_method}</span>}
        </div>

        {r.evidence.length > 0 && (
          <div className="mt-2 space-y-1 border-t border-[#332f29]/70 pt-2">
            {r.evidence.slice(0, 3).map((ev) => (
              <div key={ev.id} className="flex flex-wrap items-start gap-2 text-[11px] text-[#b9b2a7]">
                <span className="shrink-0 rounded bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#847d73]">
                  {ev.source_type}
                </span>
                {ev.at_ms !== null && (
                  <button
                    type="button"
                    onClick={() => onSeek(ev.at_ms!)}
                    className="shrink-0 font-mono text-[10px] text-[#e87a3d] hover:underline"
                  >
                    {formatTimestampMs(ev.at_ms)}
                  </button>
                )}
                <span className="min-w-0 flex-1 line-clamp-2">{ev.excerpt}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderCandidateCard = (c: ResourceCandidate) => (
    <div
      key={c.id}
      className="rounded-xl border border-[#d9a043]/35 bg-[#151412] p-3 text-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-[#f4f1ec]">{c.candidate_name}</span>
            <span className="rounded bg-[#26231f] px-1.5 py-0.5 text-[10px] text-[#b9b2a7]">
              {c.possible_type}
            </span>
            <span className="rounded border border-[#d9a043]/40 bg-[#d9a043]/10 px-1.5 py-0.5 text-[10px] text-[#d9a043]">
              Unverified · {c.identification_status}
            </span>
            {c.at_ms !== null && (
              <button
                type="button"
                onClick={() => onSeek(c.at_ms!)}
                className="font-mono text-[10px] text-[#e87a3d] hover:underline"
              >
                {formatTimestampMs(c.at_ms)}
              </button>
            )}
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-[#b9b2a7]">
            {c.functionality_description}
          </p>
          {c.supporting_ocr && (
            <p className="mt-1 text-[11px] text-[#847d73]">
              <span className="font-medium text-[#b9b2a7]">OCR clue: </span>
              {c.supporting_ocr}
            </p>
          )}
          {c.search_hypotheses.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {c.search_hypotheses.map((h) => (
                <span
                  key={h}
                  className="rounded border border-[#332f29] bg-[#1d1b18] px-2 py-0.5 font-mono text-[10px] text-[#b9b2a7]"
                >
                  ? {h}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
            {Math.round(c.confidence * 100)}%
          </span>
          {c.identification_status !== 'confirmed' && (
            <button
              type="button"
              onClick={() => void setCandidateStatus(c.id, 'confirmed')}
              className="rounded p-1 text-[#847d73] hover:text-[#4ea876]"
              title="Mark candidate as confirmed match"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void setCandidateStatus(c.id, 'rejected')}
            className="rounded p-1 text-[#847d73] hover:text-[#d45a4f]"
            title="Reject candidate"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  const status = data?.status || 'pending';
  const totalVisible =
    groups.explicit.length + groups.visual.length + candidates.length + groups.concepts.length;

  return (
    <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Compass className="h-4 w-4 text-[#e87a3d]" />
          <h3 className="text-sm font-semibold text-[#f4f1ec]">Section G · Discovered Resources</h3>
          <span
            className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${
              STATUS_BADGE[status] || STATUS_BADGE.pending
            }`}
          >
            {status}
          </span>
        </div>

        <button
          type="button"
          disabled={running || status === 'running'}
          onClick={() => void runDiscovery()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {running || status === 'running' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          {running || status === 'running' ? 'Discovering...' : 'Run Discovery'}
        </button>
      </div>

      {error && (
        <div className="mb-3 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3 py-2 text-xs text-[#d45a4f]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-xs text-[#847d73]">
          <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading discovered resources...
        </div>
      ) : totalVisible === 0 ? (
        <p className="text-xs leading-relaxed text-[#847d73]">
          {status === 'pending'
            ? 'Resource discovery has not run yet. Click Run Discovery to scan caption, transcript, OCR, and metadata locally.'
            : 'No identifiable websites, software, AI tools, people, or concepts were found in the available evidence.'}
        </p>
      ) : (
        <div className="space-y-4">
          {groups.explicit.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#b9b2a7]">
                <Sparkles className="h-3.5 w-3.5 text-[#e87a3d]" />
                Explicitly Discovered ({groups.explicit.length})
              </div>
              <div className="space-y-2">{groups.explicit.map(renderResourceCard)}</div>
            </div>
          )}

          {groups.visual.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#b9b2a7]">
                <Eye className="h-3.5 w-3.5 text-[#e87a3d]" />
                Visually Identified ({groups.visual.length})
              </div>
              <div className="space-y-2">{groups.visual.map(renderResourceCard)}</div>
            </div>
          )}

          {candidates.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#d9a043]">
                <Lightbulb className="h-3.5 w-3.5" />
                Contextually Inferred Candidates · Unverified ({candidates.length})
              </div>
              <div className="space-y-2">{candidates.map(renderCandidateCard)}</div>
            </div>
          )}

          {groups.concepts.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                General Concepts ({groups.concepts.length})
              </div>
              <div className="space-y-2">{groups.concepts.map(renderResourceCard)}</div>
            </div>
          )}
        </div>
      )}

      {groups.rejected.length > 0 && (
        <div className="mt-4 border-t border-[#332f29] pt-3">
          <div className="mb-2 text-[10px] uppercase tracking-wider text-[#847d73]">
            Rejected on this reel ({groups.rejected.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {groups.rejected.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => void setMentionStatus(r.mention_id, 'active')}
                className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[11px] text-[#847d73] hover:text-[#f4f1ec]"
                title="Restore identification"
              >
                <span className="line-through">{r.name}</span>
                <RotateCcw className="h-2.5 w-2.5" />
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
