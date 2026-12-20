import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Compass,
  ExternalLink,
  GitMerge,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { formatDate, formatTimestampMs } from '../lib/share';
import {
  DISCOVERY_TYPE_LABELS,
  RESOURCE_CATEGORIES,
  type ResourceCategory,
  type ResourceDetailResponse,
  type ResourceLibraryItem,
  type VerificationStatus,
} from '../types';

interface Props {
  selectedId?: number;
  onSelectResource: (id: number | null) => void;
  onOpenReel: (shortcode: string) => void;
}

const VERIFY_STYLE: Record<string, string> = {
  unverified: 'border-[#332f29] bg-[#151412] text-[#847d73]',
  needs_review: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  verified: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  rejected: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
};

const ENRICH_STYLE: Record<string, string> = {
  not_enriched: 'border-[#332f29] bg-[#151412] text-[#847d73]',
  enriched: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
  unavailable: 'border-[#332f29] bg-[#26231f] text-[#b9b2a7]',
};

const ENRICH_LABEL: Record<string, string> = {
  not_enriched: 'Not enriched',
  enriched: 'Enriched',
  partial: 'Partial metadata',
  failed: 'Enrichment failed',
  unavailable: 'Unavailable',
};

function isSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function formatCheckedAt(ts: number | null | undefined): string {
  if (!ts) return 'Never';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ResourcesView: React.FC<Props> = ({
  selectedId,
  onSelectResource,
  onOpenReel,
}) => {
  const [items, setItems] = useState<ResourceLibraryItem[]>([]);
  const [categories, setCategories] = useState<{ name: string; count: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [vstatus, setVstatus] = useState('');
  const [sort, setSort] = useState('recent');
  const [showRejected, setShowRejected] = useState(false);

  const [detail, setDetail] = useState<ResourceDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState<ResourceCategory>('Other');
  const [editUrl, setEditUrl] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editStatus, setEditStatus] = useState<VerificationStatus>('unverified');
  const [mergeTarget, setMergeTarget] = useState('');
  const [feedback, setFeedback] = useState('');
  const [enrichingId, setEnrichingId] = useState<number | null>(null);
  const [enrichNotice, setEnrichNotice] = useState<string>('');
  const [enrichError, setEnrichError] = useState<string>('');
  const [brokenImageUrl, setBrokenImageUrl] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (category) params.set('category', category);
      if (vstatus) params.set('verification_status', vstatus);
      if (sort) params.set('sort', sort);
      if (showRejected) params.set('include_rejected', 'true');
      const res = await fetch(`/api/resources?${params.toString()}`);
      if (res.ok) {
        const json = await res.json();
        setItems(json.resources || []);
        setCategories(json.categories || []);
      }
    } finally {
      setLoading(false);
    }
  }, [q, category, vstatus, sort, showRejected]);

  const loadDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    setEditing(false);
    setFeedback('');
    setEnrichNotice('');
    setEnrichError('');
    setBrokenImageUrl(null);
    try {
      const res = await fetch(`/api/resources/${id}`);
      if (res.ok) {
        const d = (await res.json()) as ResourceDetailResponse;
        setDetail(d);
        setEditName(d.name);
        setEditCategory(d.category);
        setEditUrl(d.canonical_url || '');
        setEditDesc(d.description || '');
        setEditStatus(d.verification_status);
      } else {
        setDetail(null);
      }
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const res = await fetch(`/api/resources/${detail.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: editName.trim(),
        category: editCategory,
        canonical_url: editUrl.trim() || null,
        description: editDesc.trim(),
        verification_status: editStatus,
      }),
    });
    if (res.ok) {
      setEditing(false);
      setFeedback('Resource updated.');
      void loadDetail(detail.id);
      void loadList();
    }
  };

  const handleMerge = async () => {
    if (!detail || !mergeTarget) return;
    const targetId = Number(mergeTarget);
    if (!Number.isFinite(targetId) || targetId === detail.id) return;
    const res = await fetch('/api/resources/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: detail.id, target_id: targetId }),
    });
    if (res.ok) {
      setMergeTarget('');
      onSelectResource(targetId);
      void loadList();
    }
  };

  const rejectResource = async (id: number) => {
    const res = await fetch(`/api/resources/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verification_status: 'rejected' }),
    });
    if (res.ok) {
      setFeedback('Resource marked as rejected.');
      void loadList();
      if (selectedId === id) void loadDetail(id);
    }
  };

  const handleEnrich = async (id: number, force: boolean) => {
    if (enrichingId !== null) return;
    setEnrichingId(id);
    setEnrichNotice('');
    setEnrichError('');
    setBrokenImageUrl(null);
    try {
      const res = await fetch(`/api/resources/${id}/enrich`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (selectedId === id) {
          setEnrichError(json?.error || 'Could not enrich resource metadata.');
        }
        return;
      }
      const updatedEnrichment = json.enrichment;
      if (json.resource && selectedId === id) {
        setDetail(json.resource as ResourceDetailResponse);
      } else if (selectedId === id && updatedEnrichment) {
        setDetail((prev) =>
          prev
            ? {
                ...prev,
                enrichment: updatedEnrichment,
                last_enriched_at: updatedEnrichment.last_success_at ?? prev.last_enriched_at,
              }
            : prev
        );
      }
      if (updatedEnrichment) {
        setItems((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  enrichment: updatedEnrichment,
                  last_enriched_at: updatedEnrichment.last_success_at ?? item.last_enriched_at,
                }
              : item
          )
        );
      }
      if (selectedId === id) {
        if (json.cached) {
          setEnrichNotice('Showing cached metadata (click Refresh metadata to re-check live).');
        } else if (updatedEnrichment?.status === 'failed') {
          setEnrichError(
            updatedEnrichment.preserved_previous
              ? `${updatedEnrichment.last_error || 'Enrichment failed.'} Previously extracted metadata was preserved.`
              : updatedEnrichment.last_error || 'Enrichment failed.'
          );
        } else if (updatedEnrichment?.status === 'unavailable') {
          setEnrichNotice(
            updatedEnrichment.last_error || 'No publicly accessible metadata available for this resource.'
          );
        } else {
          setEnrichNotice('Public metadata updated.');
        }
      }
    } catch {
      if (selectedId === id) {
        setEnrichError('Network error while requesting metadata enrichment.');
      }
    } finally {
      setEnrichingId(null);
    }
  };

  if (selectedId) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-6">
        <button
          type="button"
          onClick={() => onSelectResource(null)}
          className="mb-4 inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Resources
        </button>

        {detailLoading ? (
          <div className="flex items-center gap-2 py-16 text-sm text-[#847d73]">
            <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />
            Loading resource...
          </div>
        ) : !detail ? (
          <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-6 text-sm text-[#847d73]">
            Resource not found.
          </div>
        ) : (
          <div className="space-y-5">
            <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-xl font-semibold text-[#f4f1ec]">{detail.name}</h1>
                    <span className="rounded bg-[#26231f] px-2 py-0.5 text-xs text-[#b9b2a7]">
                      {detail.category}
                    </span>
                    <span className={`rounded border px-2 py-0.5 text-xs ${VERIFY_STYLE[detail.verification_status] || VERIFY_STYLE.unverified}`}>
                      {detail.verification_status.replace('_', ' ')}
                    </span>
                    <span className="font-mono text-xs text-[#e87a3d]">
                      {detail.reel_count} {detail.reel_count === 1 ? 'reel' : 'reels'}
                    </span>
                  </div>

                  {detail.canonical_url && (
                    <a
                      href={detail.canonical_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex items-center gap-1.5 font-mono text-xs text-[#e87a3d] hover:underline"
                    >
                      {detail.canonical_url}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {detail.description && (
                    <p className="mt-2 text-sm text-[#b9b2a7]">{detail.description}</p>
                  )}
                  <p className="mt-2 font-mono text-[11px] text-[#847d73]">
                    Key: {detail.canonical_key} · Confidence: {Math.round(detail.confidence * 100)}%
                    {detail.discovery_method ? ` · ${detail.discovery_method}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs text-[#f4f1ec] hover:border-[#e87a3d]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {editing ? 'Cancel' : 'Edit'}
                  </button>
                  {detail.verification_status !== 'rejected' && (
                    <button
                      type="button"
                      onClick={() => void rejectResource(detail.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs text-[#d45a4f] hover:border-[#d45a4f]/60"
                    >
                      <X className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  )}
                </div>
              </div>

              {feedback && (
                <div className="mt-3 rounded-lg border border-[#4ea876]/40 bg-[#4ea876]/10 px-3 py-2 text-xs text-[#4ea876]">
                  {feedback}
                </div>
              )}

              {editing && (
                <form onSubmit={saveEdit} className="mt-4 grid gap-3 border-t border-[#332f29] pt-4 sm:grid-cols-2">
                  <input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Resource name"
                    className="rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                  />
                  <select
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value as ResourceCategory)}
                    className="rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                  >
                    {RESOURCE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <input
                    value={editUrl}
                    onChange={(e) => setEditUrl(e.target.value)}
                    placeholder="Canonical URL (optional)"
                    className="rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                  />
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as VerificationStatus)}
                    className="rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                  >
                    <option value="unverified">unverified</option>
                    <option value="needs_review">needs review</option>
                    <option value="verified">verified</option>
                    <option value="rejected">rejected</option>
                  </select>
                  <textarea
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    rows={2}
                    placeholder="Short description"
                    className="rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d] sm:col-span-2"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] sm:col-span-2 sm:w-fit"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Save Changes
                  </button>
                </form>
              )}

              {/* Merge duplicate */}
              {items.length > 1 && (
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#332f29] pt-4 text-xs">
                  <GitMerge className="h-3.5 w-3.5 text-[#847d73]" />
                  <span className="text-[#847d73]">Merge duplicate into:</span>
                  <select
                    value={mergeTarget}
                    onChange={(e) => setMergeTarget(e.target.value)}
                    className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-xs text-[#f4f1ec] outline-none"
                  >
                    <option value="">Select target resource...</option>
                    {items
                      .filter((x) => x.id !== detail.id)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name} ({x.category})
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    disabled={!mergeTarget}
                    onClick={() => void handleMerge()}
                    className="rounded-lg border border-[#332f29] bg-[#26231f] px-3 py-1 text-xs text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-40"
                  >
                    Merge
                  </button>
                </div>
              )}
            </section>

            {/* Stage 3A: Public Metadata Enrichment */}
            {(() => {
              const enr = detail.enrichment || null;
              const enrStatus = enr?.status || 'not_enriched';
              const isBusy = enrichingId === detail.id;
              const safePreview =
                isSafeHttpUrl(enr?.preview_image) && enr?.preview_image !== brokenImageUrl
                  ? isSafeHttpUrl(enr?.preview_image)
                  : null;
              const safeCanonical = isSafeHttpUrl(enr?.canonical_url);
              const showRepoFields =
                detail.category === 'Repositories' ||
                Boolean(enr?.repo_owner || enr?.repo_name || enr?.repo_description);
              const actionLabel = isBusy
                ? 'Enriching...'
                : enrStatus === 'failed' || enrStatus === 'unavailable'
                  ? 'Retry enrichment'
                  : enrStatus === 'enriched' || enrStatus === 'partial'
                    ? 'Refresh metadata'
                    : 'Enrich metadata';

              const renderValue = (val: string | null | undefined) =>
                val ? (
                  <span className="text-[#f4f1ec]">{val}</span>
                ) : (
                  <span className="italic text-[#847d73]">Unavailable</span>
                );

              return (
                <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#f4f1ec]">
                          <Sparkles className="h-4 w-4 text-[#e87a3d]" />
                          Metadata Enrichment
                        </h2>
                        <span
                          className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                            ENRICH_STYLE[enrStatus] || ENRICH_STYLE.not_enriched
                          }`}
                        >
                          {ENRICH_LABEL[enrStatus] || enrStatus}
                        </span>
                        {enr?.source && (
                          <span className="rounded bg-[#26231f] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                            {enr.source === 'github_api' ? 'GitHub API' : 'HTML metadata'}
                          </span>
                        )}
                        {enr?.http_status && (
                          <span className="font-mono text-[10px] text-[#847d73]">
                            HTTP {enr.http_status}
                          </span>
                        )}
                        {enr?.cached && (
                          <span className="rounded bg-[#151412] px-1.5 py-0.5 text-[10px] text-[#847d73]">
                            Cached
                          </span>
                        )}
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-[#847d73]">
                        Last checked: {formatCheckedAt(enr?.last_checked_at)}
                        {enr?.last_success_at && enr.last_success_at !== enr.last_checked_at
                          ? ` · Last success: ${formatCheckedAt(enr.last_success_at)}`
                          : ''}
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void handleEnrich(
                          detail.id,
                          enrStatus === 'enriched' || enrStatus === 'partial' || enrStatus === 'failed' || enrStatus === 'unavailable'
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5 text-[#e87a3d]" />
                      )}
                      {actionLabel}
                    </button>
                  </div>

                  {enrichError && (
                    <div className="mt-3 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3 py-2 text-xs text-[#d45a4f]">
                      {enrichError}
                    </div>
                  )}
                  {!enrichError && enr?.status === 'failed' && enr.last_error && (
                    <div className="mt-3 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3 py-2 text-xs text-[#d45a4f]">
                      {enr.last_error}
                      {enr.preserved_previous && (
                        <span className="ml-1 text-[#b9b2a7]">
                          Previously extracted metadata is preserved below.
                        </span>
                      )}
                    </div>
                  )}
                  {enrichNotice && !enrichError && (
                    <div className="mt-3 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#b9b2a7]">
                      {enrichNotice}
                    </div>
                  )}

                  {!enr ? (
                    <p className="mt-3 text-xs text-[#847d73]">
                      No public metadata has been fetched yet. Click <span className="text-[#f4f1ec]">Enrich metadata</span> to collect available title, description, canonical URL, domain, and preview image.
                    </p>
                  ) : (
                    <div className="mt-4 flex flex-col gap-4 sm:flex-row">
                      {safePreview && (
                        <img
                          src={safePreview}
                          alt={enr.official_title || detail.name}
                          onError={() => setBrokenImageUrl(enr.preview_image)}
                          className="h-24 w-24 shrink-0 rounded-xl border border-[#332f29] bg-[#151412] object-cover"
                        />
                      )}
                      <div className="grid min-w-0 flex-1 grid-cols-1 gap-x-5 gap-y-2.5 text-xs sm:grid-cols-2">
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                            Official title
                          </div>
                          <div className="mt-0.5 break-words">{renderValue(enr.official_title)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                            {showRepoFields ? 'Repository name' : 'Website / source name'}
                          </div>
                          <div className="mt-0.5 break-words">{renderValue(enr.site_or_repo_name)}</div>
                        </div>
                        <div className="sm:col-span-2">
                          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                            Short description
                          </div>
                          <div className="mt-0.5 leading-relaxed">{renderValue(enr.description)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                            Canonical URL
                          </div>
                          <div className="mt-0.5 truncate">
                            {safeCanonical ? (
                              <a
                                href={safeCanonical}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex max-w-full items-center gap-1 font-mono text-[11px] text-[#e87a3d] hover:underline"
                              >
                                <span className="truncate">{safeCanonical}</span>
                                <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                              </a>
                            ) : (
                              <span className="italic text-[#847d73]">Unavailable</span>
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                            Domain / Type
                          </div>
                          <div className="mt-0.5 break-words">
                            {enr.domain ? (
                              <span className="font-mono text-[11px] text-[#f4f1ec]">{enr.domain}</span>
                            ) : (
                              <span className="italic text-[#847d73]">Unavailable</span>
                            )}
                            <span className="mx-1.5 text-[#332f29]">·</span>
                            <span className="text-[#b9b2a7]">{enr.resource_type || detail.category}</span>
                          </div>
                        </div>
                        {showRepoFields && (
                          <>
                            <div>
                              <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                                Repository owner
                              </div>
                              <div className="mt-0.5 font-mono text-[11px]">{renderValue(enr.repo_owner)}</div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                                Repository description
                              </div>
                              <div className="mt-0.5 break-words">{renderValue(enr.repo_description)}</div>
                            </div>
                          </>
                        )}
                        {!safePreview && (
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                              Preview image
                            </div>
                            <div className="mt-0.5 italic text-[#847d73]">Unavailable</div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              );
            })()}

            {/* Associated Reels & Evidence */}
            <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
              <h2 className="mb-3 text-sm font-semibold text-[#f4f1ec]">
                Reels Mentioning {detail.name} ({detail.reels.length})
              </h2>
              <div className="space-y-3">
                {detail.reels.map((rel) => (
                  <div
                    key={rel.mention_id}
                    className="rounded-xl border border-[#332f29] bg-[#151412] p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenReel(rel.shortcode)}
                        className="font-mono font-semibold text-[#e87a3d] hover:underline"
                      >
                        {rel.shortcode}
                      </button>
                      <div className="flex items-center gap-2 text-[11px] text-[#847d73]">
                        <span>{DISCOVERY_TYPE_LABELS[rel.discovery_type] || rel.discovery_type}</span>
                        <span>· {Math.round(rel.confidence * 100)}%</span>
                        {rel.saved_at && <span>· {formatDate(rel.saved_at)}</span>}
                      </div>
                    </div>
                    {rel.caption && (
                      <p className="mt-1.5 line-clamp-2 text-[#b9b2a7]">{rel.caption}</p>
                    )}
                    {rel.evidence.length > 0 && (
                      <div className="mt-2 space-y-1 border-t border-[#332f29]/70 pt-2">
                        {rel.evidence.map((ev) => (
                          <div key={ev.id} className="flex flex-wrap items-start gap-2 text-[11px] text-[#b9b2a7]">
                            <span className="rounded bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#847d73]">
                              {ev.source_type}
                            </span>
                            {ev.at_ms !== null && (
                              <span className="font-mono text-[10px] text-[#e87a3d]">
                                {formatTimestampMs(ev.at_ms)}
                              </span>
                            )}
                            <span className="min-w-0 flex-1">{ev.excerpt}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-[#f4f1ec]">
            <Compass className="h-5 w-5 text-[#e87a3d]" />
            Resource Library
          </h1>
          <p className="text-xs text-[#847d73]">
            Canonical deduplicated websites, tools, AI models, repositories, people, and concepts extracted across all saved reels.
          </p>
        </div>
        <span className="font-mono text-xs text-[#847d73]">{items.length} unique</span>
      </div>

      {/* Filters */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search resource name, domain, URL, description..."
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
          />
        </div>

        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All categories</option>
          {RESOURCE_CATEGORIES.map((c) => {
            const found = categories.find((x) => x.name === c);
            return (
              <option key={c} value={c}>
                {c}{found ? ` (${found.count})` : ''}
              </option>
            );
          })}
        </select>

        <select
          value={vstatus}
          onChange={(e) => setVstatus(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All verification states</option>
          <option value="unverified">Unverified</option>
          <option value="needs_review">Needs review</option>
          <option value="verified">Verified</option>
          <option value="rejected">Rejected</option>
        </select>

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="recent">Sort: Most recent</option>
          <option value="reels">Sort: Most reels</option>
          <option value="confidence">Sort: Highest confidence</option>
          <option value="name">Sort: A–Z</option>
        </select>

        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#b9b2a7]">
          <input
            type="checkbox"
            checked={showRejected}
            onChange={(e) => setShowRejected(e.target.checked)}
            className="accent-[#e87a3d]"
          />
          Show rejected
        </label>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20 text-sm text-[#847d73]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading resources...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 px-6 py-16 text-center">
          <p className="text-sm font-medium text-[#f4f1ec]">No resources found.</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[#847d73]">
            Capture and process reels to automatically build your deduplicated Resource Library.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((r) => (
            <article
              key={r.id}
              onClick={() => onSelectResource(r.id)}
              className="flex cursor-pointer flex-col gap-2 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 transition hover:border-[#e87a3d]/70"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-[#f4f1ec]">{r.name}</h3>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-[#26231f] px-1.5 py-0.5 text-[10px] text-[#b9b2a7]">
                      {r.category}
                    </span>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${VERIFY_STYLE[r.verification_status] || VERIFY_STYLE.unverified}`}>
                      {r.verification_status.replace('_', ' ')}
                    </span>
                  </div>
                </div>
                <span className="shrink-0 rounded-md border border-[#e87a3d]/30 bg-[#e87a3d]/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[#e87a3d]">
                  {r.reel_count} {r.reel_count === 1 ? 'reel' : 'reels'}
                </span>
              </div>

              {r.canonical_url && (
                <a
                  href={r.canonical_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex max-w-full items-center gap-1 truncate font-mono text-[11px] text-[#e87a3d] hover:underline"
                >
                  <span className="truncate">{r.canonical_url}</span>
                  <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                </a>
              )}

              {r.description && (
                <p className="line-clamp-2 text-xs leading-relaxed text-[#b9b2a7]">{r.description}</p>
              )}

              {/* Compact Stage 3A enrichment status */}
              {(() => {
                const enr = r.enrichment;
                const enrStatus = enr?.status || 'not_enriched';
                const cardBusy = enrichingId === r.id;
                const btnLabel = cardBusy
                  ? '...'
                  : enrStatus === 'failed' || enrStatus === 'unavailable'
                    ? 'Retry'
                    : enrStatus === 'enriched' || enrStatus === 'partial'
                      ? 'Refresh'
                      : 'Enrich';
                return (
                  <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-[#332f29]/70 bg-[#151412]/70 px-2.5 py-1.5 text-[10px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 ${
                          ENRICH_STYLE[enrStatus] || ENRICH_STYLE.not_enriched
                        }`}
                      >
                        {ENRICH_LABEL[enrStatus] || enrStatus}
                      </span>
                      {enr?.last_checked_at && (
                        <span className="truncate font-mono text-[#847d73]">
                          {formatCheckedAt(enr.last_checked_at)}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={cardBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleEnrich(
                          r.id,
                          enrStatus === 'failed' || enrStatus === 'unavailable' || enrStatus === 'enriched' || enrStatus === 'partial'
                        );
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 text-[10px] text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                    >
                      {cardBusy ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin text-[#e87a3d]" />
                      ) : (
                        <RefreshCw className="h-2.5 w-2.5 text-[#e87a3d]" />
                      )}
                      {btnLabel}
                    </button>
                  </div>
                );
              })()}

              <div className="mt-auto flex items-center justify-between border-t border-[#332f29]/70 pt-2 text-[10px] text-[#847d73]">
                <span>Confidence {Math.round(r.confidence * 100)}%</span>
                <span>{formatDate(r.updated_at)}</span>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
