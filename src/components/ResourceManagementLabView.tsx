import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  CheckCircle2,
  Database,
  Download,
  Edit3,
  ExternalLink,
  GitMerge,
  Globe,
  History,
  Layers,
  Loader2,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Undo2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ManagedResourceRecord,
  ManagementDiagnostics,
  ManagementEnrichPreviewResponse,
  ManagementLabResponse,
  ManagementResourceDetailResponse,
  ManagementSummary,
  ResourceAuditLogRecord,
  ResourceMaintenanceRunRecord,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
}

type MgmtTab = 'resources' | 'recycle' | 'maintenance' | 'audit';

const EMPTY_SUMMARY: ManagementSummary = {
  total_all: 0,
  active_count: 0,
  verified_count: 0,
  archived_count: 0,
  deleted_count: 0,
  pinned_count: 0,
  manual_count: 0,
  enriched_count: 0,
  missing_url_count: 0,
  alias_total: 0,
  audit_total: 0,
  evidence_total: 0,
  open_conflicts_total: 0,
};

const RESOURCE_TYPES = [
  'repository',
  'library',
  'framework',
  'tool',
  'model',
  'dataset',
  'paper',
  'article',
  'documentation',
  'tutorial',
  'video',
  'course',
  'product',
  'service',
  'platform',
  'api',
  'standard',
  'architecture_pattern',
  'concept',
  'website',
  'person',
  'organization',
  'other',
];

function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const p = new URL(url);
    return p.protocol === 'http:' || p.protocol === 'https:';
  } catch {
    return false;
  }
}

function formatTs(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusColor(status: string, deleted?: boolean): string {
  if (deleted) return 'text-[#e05d5d]';
  if (status === 'verified') return 'text-[#4ea876]';
  if (status === 'archived') return 'text-[#847d73]';
  return 'text-[#67b2d9]';
}

export function ResourceManagementLabView({ onOpenReel }: Props) {
  const [tab, setTab] = useState<MgmtTab>('resources');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [items, setItems] = useState<ManagedResourceRecord[]>([]);
  const [recycleItems, setRecycleItems] = useState<ManagedResourceRecord[]>([]);
  const [summary, setSummary] = useState<ManagementSummary>(EMPTY_SUMMARY);
  const [facets, setFacets] = useState<{ categories: string[]; resource_types: string[]; tags: string[] }>({
    categories: [],
    resource_types: [],
    tags: [],
  });
  const [auditLogs, setAuditLogs] = useState<ResourceAuditLogRecord[]>([]);
  const [maintenanceRuns, setMaintenanceRuns] = useState<ResourceMaintenanceRunRecord[]>([]);
  const [merges, setMerges] = useState<ManagementLabResponse['merges']>([]);
  const [diagnostics, setDiagnostics] = useState<ManagementDiagnostics | null>(null);
  const [showDeps, setShowDeps] = useState(false);

  // Filters
  const [lifecycle, setLifecycle] = useState<'all' | 'active' | 'verified' | 'archived' | 'pinned'>('all');
  const [typeFilter, setTypeFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [originFilter, setOriginFilter] = useState('');
  const [sortBy, setSortBy] = useState('updated_desc');
  const [q, setQ] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState('');

  // Multi-select & bulk bar
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [bulkValue, setBulkValue] = useState('');
  const [bulkActionType, setBulkActionType] = useState<'verify' | 'activate' | 'archive' | 'pin' | 'unpin' | 'set_category' | 'set_type' | 'add_tag' | 'remove_tag' | 'soft_delete'>('verify');

  // Modals
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [importSkipDups, setImportSkipDups] = useState(true);
  const [createForm, setCreateForm] = useState({
    canonical_name: '',
    canonical_url: '',
    resource_type: 'tool',
    category: 'Software Engineering',
    subcategory: 'General',
    curator_notes: '',
    user_tags: '',
    aliases: '',
    is_pinned: false,
  });
  const [dupWarning, setDupWarning] = useState<{ message: string; matches: { id: number; canonical_name: string; similarity: number }[] } | null>(null);

  // Inspector detail modal
  const [detail, setDetail] = useState<ManagementResourceDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editForm, setEditForm] = useState({
    canonical_name: '',
    canonical_url: '',
    resource_type: 'tool',
    category: '',
    subcategory: '',
    curation_status: 'active' as 'active' | 'verified' | 'archived',
    confidence: 0.85,
    is_pinned: false,
    curator_notes: '',
    user_tags: '',
  });
  const [newAliasVal, setNewAliasVal] = useState('');
  const [newAliasKind, setNewAliasKind] = useState<'name' | 'url' | 'domain' | 'slug' | 'acronym' | 'handle' | 'doi'>('name');
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [enrichPreview, setEnrichPreview] = useState<ManagementEnrichPreviewResponse | null>(null);
  const [enrichFields, setEnrichFields] = useState<Set<string>>(() => new Set(['curator_notes', 'user_tags']));
  const [enrichLoading, setEnrichLoading] = useState(false);

  // Permanent delete confirmation modal
  const [permDeleteTarget, setPermDeleteTarget] = useState<ManagedResourceRecord | null>(null);
  const [permDeleteChecked, setPermDeleteChecked] = useState(false);
  const [permForcePipeline, setPermForcePipeline] = useState(false);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    setError('');
    setTimeout(() => setNotice((prev) => (prev === msg ? '' : prev)), 5000);
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      params.set('lifecycle', lifecycle);
      if (typeFilter) params.set('resource_type', typeFilter);
      if (catFilter) params.set('category', catFilter);
      if (tagFilter) params.set('tag', tagFilter);
      if (originFilter) params.set('created_by', originFilter);
      if (sortBy) params.set('sort', sortBy);
      if (q.trim()) params.set('q', q.trim());

      const [mainResp, delResp] = await Promise.all([
        fetch(`/api/management-lab?${params.toString()}`),
        fetch('/api/management-lab?lifecycle=deleted'),
      ]);
      const mainJson = (await mainResp.json()) as ManagementLabResponse & { error?: string };
      const delJson = (await delResp.json()) as ManagementLabResponse;
      if (!mainResp.ok) throw new Error(mainJson.error || `HTTP ${mainResp.status}`);
      setItems(mainJson.items || []);
      setSummary(mainJson.summary || EMPTY_SUMMARY);
      setFacets(mainJson.facets || { categories: [], resource_types: [], tags: [] });
      setAuditLogs(mainJson.audit_logs || []);
      setMaintenanceRuns(mainJson.maintenance_runs || []);
      setMerges(mainJson.merges || []);
      setDiagnostics(mainJson.diagnostics || null);
      if (delResp.ok) setRecycleItems(delJson.items || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load Resource Management Lab.');
    } finally {
      setLoading(false);
    }
  }, [lifecycle, typeFilter, catFilter, tagFilter, originFilter, sortBy, q]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Escape closes modals
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (permDeleteTarget) setPermDeleteTarget(null);
        else if (detail) setDetail(null);
        else if (showCreate) setShowCreate(false);
        else if (showImport) setShowImport(false);
        else if (showDeps) setShowDeps(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [permDeleteTarget, detail, showCreate, showImport, showDeps]);

  const openDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    setEnrichPreview(null);
    setError('');
    try {
      const resp = await fetch(`/api/management-lab/resources/${id}`);
      const json = (await resp.json()) as ManagementResourceDetailResponse & { error?: string };
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      setDetail(json);
      const it = json.item;
      setEditForm({
        canonical_name: it.canonical_name || '',
        canonical_url: it.canonical_url || '',
        resource_type: it.resource_type || 'tool',
        category: it.category || '',
        subcategory: it.subcategory || '',
        curation_status: (it.curation_status as 'active' | 'verified' | 'archived') || 'active',
        confidence: Number(it.confidence ?? 0.85),
        is_pinned: Boolean(it.is_pinned),
        curator_notes: it.curator_notes || '',
        user_tags: (it.user_tags || []).join(', '),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load resource details.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const handleCreate = async (forceDuplicate = false) => {
    setBusy(true);
    setError('');
    try {
      const resp = await fetch('/api/management-lab/resources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          canonical_name: createForm.canonical_name.trim(),
          canonical_url: createForm.canonical_url.trim() || null,
          resource_type: createForm.resource_type,
          category: createForm.category.trim() || 'Software Engineering',
          subcategory: createForm.subcategory.trim() || 'General',
          curator_notes: createForm.curator_notes.trim() || null,
          user_tags: createForm.user_tags.split(',').map((s) => s.trim()).filter(Boolean),
          aliases: createForm.aliases.split(',').map((s) => s.trim()).filter(Boolean),
          is_pinned: createForm.is_pinned,
          force_duplicate: forceDuplicate,
        }),
      });
      const json = await resp.json();
      if (resp.status === 409 && json.code === 'duplicate_warning') {
        setDupWarning({ message: json.error, matches: json.duplicates || [] });
        return;
      }
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      setDupWarning(null);
      setShowCreate(false);
      setCreateForm({
        canonical_name: '',
        canonical_url: '',
        resource_type: 'tool',
        category: 'Software Engineering',
        subcategory: 'General',
        curator_notes: '',
        user_tags: '',
        aliases: '',
        is_pinned: false,
      });
      flashNotice(`Created "${json.item?.canonical_name}".`);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create resource.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!detail) return;
    setBusy(true);
    setError('');
    try {
      const resp = await fetch(`/api/management-lab/resources/${detail.item.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          canonical_name: editForm.canonical_name.trim(),
          canonical_url: editForm.canonical_url.trim() || null,
          resource_type: editForm.resource_type,
          category: editForm.category.trim(),
          subcategory: editForm.subcategory.trim(),
          curation_status: editForm.curation_status,
          confidence: Number(editForm.confidence),
          is_pinned: editForm.is_pinned,
          curator_notes: editForm.curator_notes.trim() || null,
          user_tags: editForm.user_tags.split(',').map((s) => s.trim()).filter(Boolean),
          expected_version: detail.item.version,
          reason: 'Updated via Resource Management Lab inspector',
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(`Saved changes (v${json.item?.version}).`);
      await Promise.all([openDetail(detail.item.id), loadData()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save changes.');
    } finally {
      setBusy(false);
    }
  };

  const quickTogglePin = async (item: ManagedResourceRecord) => {
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/resources/${item.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_pinned: !item.is_pinned, reason: !item.is_pinned ? 'Pinned resource' : 'Unpinned resource' }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(!item.is_pinned ? `Pinned "${item.canonical_name}".` : `Unpinned "${item.canonical_name}".`);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Pin update failed.');
    } finally {
      setBusy(false);
    }
  };

  const quickArchive = async (item: ManagedResourceRecord, archived: boolean) => {
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/resources/${item.id}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(archived ? `Archived "${item.canonical_name}".` : `Unarchived "${item.canonical_name}".`);
      if (detail?.item.id === item.id) await openDetail(item.id);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Archive toggle failed.');
    } finally {
      setBusy(false);
    }
  };

  const quickSoftDelete = async (item: ManagedResourceRecord) => {
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/resources/${item.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Moved to Recycle Bin from Management Lab' }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(`Moved "${item.canonical_name}" to Recycle Bin (recoverable).`);
      if (detail?.item.id === item.id) setDetail(null);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Soft delete failed.');
    } finally {
      setBusy(false);
    }
  };

  const quickRestore = async (item: ManagedResourceRecord) => {
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/resources/${item.id}/restore`, { method: 'POST' });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(`Restored "${item.canonical_name}".`);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Restore failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePermanentDelete = async () => {
    if (!permDeleteTarget || !permDeleteChecked) return;
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/resources/${permDeleteTarget.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          permanent: true,
          confirm_permanent: true,
          force_permanent: permForcePipeline,
          reason: 'Explicit permanent removal from Recycle Bin',
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(`Permanently removed "${permDeleteTarget.canonical_name}".`);
      setPermDeleteTarget(null);
      setPermDeleteChecked(false);
      setPermForcePipeline(false);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Permanent deletion failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkRun = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const resp = await fetch('/api/management-lab/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids,
          action: bulkActionType,
          value: bulkValue.trim() || undefined,
          reason: `Bulk ${bulkActionType} on ${ids.length} items`,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(`Bulk ${bulkActionType} applied to ${json.updated_count} resource(s).`);
      setSelectedIds(new Set());
      setBulkValue('');
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Bulk action failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddAlias = async () => {
    if (!detail || !newAliasVal.trim()) return;
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/resources/${detail.item.id}/aliases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias_value: newAliasVal.trim(), alias_kind: newAliasKind }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      setNewAliasVal('');
      flashNotice('Alias added.');
      await Promise.all([openDetail(detail.item.id), loadData()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to add alias.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveAlias = async (aliasId: number) => {
    if (!detail) return;
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/aliases/${aliasId}`, { method: 'DELETE' });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice('Alias removed.');
      await Promise.all([openDetail(detail.item.id), loadData()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to remove alias.');
    } finally {
      setBusy(false);
    }
  };

  const handlePromoteAlias = async (aliasId: number) => {
    if (!detail) return;
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/aliases/${aliasId}/primary`, { method: 'POST' });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice('Alias promoted to primary.');
      await Promise.all([openDetail(detail.item.id), loadData()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to promote alias.');
    } finally {
      setBusy(false);
    }
  };

  const handleMergeIntoCurrent = async () => {
    if (!detail || !mergeTargetId) return;
    const srcId = Number(mergeTargetId);
    if (!Number.isInteger(srcId) || srcId <= 0 || srcId === detail.item.id) return;
    setBusy(true);
    try {
      const resp = await fetch('/api/management-lab/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_id: detail.item.id,
          source_ids: [srcId],
          reason: 'Merged via Resource Management Lab',
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      setMergeTargetId('');
      flashNotice(`Merged resource #${srcId} into "${detail.item.canonical_name}" preserving evidence & provenance.`);
      await Promise.all([openDetail(detail.item.id), loadData()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Merge failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async (auditId: number) => {
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/audit/${auditId}/rollback`, { method: 'POST' });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(`Rolled back using audit entry #${auditId}.`);
      if (detail?.item.id) await openDetail(detail.item.id);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Rollback failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleMaintenance = async (action: 'scan' | 'recompute_counts' | 'normalize_aliases' | 'integrity') => {
    setBusy(true);
    setError('');
    try {
      const resp = await fetch('/api/management-lab/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(`Maintenance "${action}" completed (${json.run?.fixes_applied ?? 0} updates, ${json.run?.duration_ms ?? 0} ms).`);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Maintenance failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleEnrichPreview = async () => {
    if (!detail) return;
    setEnrichLoading(true);
    setEnrichPreview(null);
    try {
      const resp = await fetch(`/api/management-lab/resources/${detail.item.id}/enrich-preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: editForm.canonical_url.trim() || detail.item.canonical_url }),
      });
      const json = (await resp.json()) as ManagementEnrichPreviewResponse;
      setEnrichPreview(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Metadata preview failed.');
    } finally {
      setEnrichLoading(false);
    }
  };

  const handleEnrichApply = async () => {
    if (!detail || !enrichPreview?.provider || !enrichPreview.metadata) return;
    setBusy(true);
    try {
      const resp = await fetch(`/api/management-lab/resources/${detail.item.id}/enrich-apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: enrichPreview.provider,
          metadata: enrichPreview.metadata,
          apply_fields: Array.from(enrichFields),
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      flashNotice(`Saved ${enrichPreview.provider} public metadata.`);
      setEnrichPreview(null);
      await Promise.all([openDetail(detail.item.id), loadData()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to apply enrichment.');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    setBusy(true);
    setError('');
    try {
      const parsed = JSON.parse(importJson);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : null;
      if (!list) throw new Error('Expected a JSON array or object with an "items" array.');
      const resp = await fetch('/api/management-lab/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: list, skip_duplicates: importSkipDups }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      setShowImport(false);
      setImportJson('');
      flashNotice(`Imported ${json.created_count} resource(s) (${json.skipped?.length || 0} skipped).`);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid import JSON.');
    } finally {
      setBusy(false);
    }
  };

  const filteredAudits = useMemo(() => {
    if (!auditActionFilter) return auditLogs;
    return auditLogs.filter((a) => a.action === auditActionFilter);
  }, [auditLogs, auditActionFilter]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allVisibleSelected = items.length > 0 && items.every((i) => selectedIds.has(i.id));

  return (
    <div className="min-w-0 space-y-5 overflow-hidden">
      {/* Header */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#2b2722] bg-[#181613] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Wrench className="h-5 w-5 shrink-0 text-[#e87a3d]" />
            <h1 className="text-lg font-semibold text-[#f4f1ec] sm:text-xl">Resource Management Lab</h1>
            <span className="rounded border border-[#3a332b] bg-[#211e1a] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[#d9a043]">
              Stage 2G
            </span>
          </div>
          <p className="mt-1 text-xs text-[#b9b2a7] [overflow-wrap:anywhere]">
            Full resource lifecycle curation, aliases, bulk actions, Recycle Bin recovery, RFC 6902 audit rollback, safe exports, and registry maintenance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setDupWarning(null);
              setShowCreate(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-medium text-[#12110f] transition hover:bg-[#f08b54]"
          >
            <Plus className="h-3.5 w-3.5" />
            New Resource
          </button>
          <a
            href="/api/management-lab/export?format=json"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60"
          >
            <Download className="h-3.5 w-3.5" />
            JSON
          </a>
          <a
            href="/api/management-lab/export?format=csv"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </a>
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60"
          >
            <Upload className="h-3.5 w-3.5" />
            Import
          </button>
          <button
            type="button"
            onClick={() => setShowDeps((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              showDeps
                ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Dependencies
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
            aria-label="Refresh resource management data"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {error && (
        <div role="alert" className="flex items-start justify-between gap-2 rounded-lg border border-[#e05d5d]/40 bg-[#e05d5d]/10 px-3 py-2 text-xs text-[#f6a5a5]">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="[overflow-wrap:anywhere]">{error}</span>
          </div>
          <button type="button" onClick={() => setError('')} aria-label="Dismiss error">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-lg border border-[#4ea876]/40 bg-[#4ea876]/10 px-3 py-2 text-xs text-[#8de0b2]">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
          <button type="button" onClick={() => setNotice('')} aria-label="Dismiss notice">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Dependencies & Public APIs Drawer */}
      {showDeps && diagnostics && (
        <div className="rounded-xl border border-[#332f29] bg-[#181613] p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#f4f1ec]">Adopted Open-Source Dependencies & Safeguards</h2>
            <button type="button" onClick={() => setShowDeps(false)} aria-label="Close dependencies panel" className="text-[#847d73] hover:text-[#f4f1ec]">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {diagnostics.adopted_dependencies.map((dep) => (
              <div key={dep.name} className="rounded-lg border border-[#2b2722] bg-[#131210] p-3">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[#f4f1ec]">{dep.name}</span>
                  <span className="text-[10px] text-[#4ea876]">{dep.license}</span>
                </div>
                <div className="mt-0.5 text-[10px] text-[#847d73]">{dep.version} · offline</div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[#b9b2a7]">{dep.purpose}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-[#2b2722] bg-[#131210] p-3">
              <h3 className="text-xs font-semibold text-[#f4f1ec]">Opt-in Zero-Auth Public Metadata Interfaces</h3>
              <ul className="mt-2 space-y-1.5 text-[11px] text-[#b9b2a7]">
                {diagnostics.public_enrichment_interfaces.map((api) => (
                  <li key={api.id} className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-medium text-[#f4f1ec]">{api.name}</span>
                    <span className="text-[10px] text-[#67b2d9]">{api.rate_limit}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-lg border border-[#2b2722] bg-[#131210] p-3">
              <h3 className="text-xs font-semibold text-[#f4f1ec]">Verified Safeguards</h3>
              <ul className="mt-2 space-y-1 text-[11px] text-[#b9b2a7]">
                {diagnostics.safeguards.map((s) => (
                  <li key={s} className="flex items-start gap-1.5">
                    <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-[#4ea876]" />
                    <span>{s}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        {[
          { label: 'Active', val: summary.active_count, color: 'text-[#67b2d9]', onClick: () => { setTab('resources'); setLifecycle('active'); } },
          { label: 'Verified', val: summary.verified_count, color: 'text-[#4ea876]', onClick: () => { setTab('resources'); setLifecycle('verified'); } },
          { label: 'Archived', val: summary.archived_count, color: 'text-[#b9b2a7]', onClick: () => { setTab('resources'); setLifecycle('archived'); } },
          { label: 'Recycle Bin', val: summary.deleted_count, color: 'text-[#e05d5d]', onClick: () => setTab('recycle') },
          { label: 'Pinned', val: summary.pinned_count, color: 'text-[#e87a3d]', onClick: () => { setTab('resources'); setLifecycle('pinned'); } },
          { label: 'Audit Entries', val: summary.audit_total, color: 'text-[#f4f1ec]', onClick: () => setTab('audit') },
        ].map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={card.onClick}
            className="rounded-xl border border-[#2b2722] bg-[#181613] p-3 text-left transition hover:border-[#e87a3d]/50"
          >
            <div className="text-[11px] text-[#847d73]">{card.label}</div>
            <div className={`mt-1 text-xl font-semibold tabular-nums ${card.color}`}>{card.val}</div>
          </button>
        ))}
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-[#2b2722] pb-2">
        {[
          { id: 'resources' as MgmtTab, label: 'Resources', count: summary.total_all - summary.deleted_count, icon: Database },
          { id: 'recycle' as MgmtTab, label: 'Recycle Bin', count: summary.deleted_count, icon: Trash2 },
          { id: 'maintenance' as MgmtTab, label: 'Maintenance', count: maintenanceRuns.length, icon: Wrench },
          { id: 'audit' as MgmtTab, label: 'Audit Log', count: summary.audit_total, icon: History },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? 'bg-[#e87a3d]/15 text-[#e87a3d] border border-[#e87a3d]/50'
                  : 'text-[#b9b2a7] border border-transparent hover:bg-[#1d1b18] hover:text-[#f4f1ec]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
              <span className="ml-0.5 text-[10px] opacity-75 tabular-nums">{t.count}</span>
            </button>
          );
        })}
      </div>

      {/* RESOURCES TAB */}
      {tab === 'resources' && (
        <div className="space-y-3">
          {/* Filters */}
          <div className="grid gap-2 rounded-xl border border-[#2b2722] bg-[#181613] p-3 sm:grid-cols-2 lg:grid-cols-6">
            <div className="relative lg:col-span-2">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#847d73]" />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search name, alias, URL, tag, note..."
                aria-label="Search resources"
                className="w-full rounded-lg border border-[#332f29] bg-[#131210] py-1.5 pl-8 pr-2 text-xs text-[#f4f1ec] placeholder-[#6e675e] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>
            <select value={lifecycle} onChange={(e) => setLifecycle(e.target.value as any)} aria-label="Filter by lifecycle status" className="rounded-lg border border-[#332f29] bg-[#131210] px-2 py-1.5 text-xs text-[#f4f1ec]">
              <option value="all">All Live</option>
              <option value="active">Active</option>
              <option value="verified">Verified</option>
              <option value="archived">Archived</option>
              <option value="pinned">Pinned</option>
            </select>
            <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Filter by resource type" className="rounded-lg border border-[#332f29] bg-[#131210] px-2 py-1.5 text-xs text-[#f4f1ec]">
              <option value="">All Types</option>
              {facets.resource_types.map((rt) => (
                <option key={rt} value={rt}>{rt}</option>
              ))}
            </select>
            <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="Filter by category" className="rounded-lg border border-[#332f29] bg-[#131210] px-2 py-1.5 text-xs text-[#f4f1ec]">
              <option value="">All Categories</option>
              {facets.categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} aria-label="Sort resources" className="rounded-lg border border-[#332f29] bg-[#131210] px-2 py-1.5 text-xs text-[#f4f1ec]">
              <option value="updated_desc">Recently Updated</option>
              <option value="pinned_first">Pinned First</option>
              <option value="name_asc">Name (A–Z)</option>
              <option value="name_desc">Name (Z–A)</option>
              <option value="evidence_desc">Most Evidence</option>
              <option value="conflicts_desc">Most Conflicts</option>
              <option value="confidence_desc">Highest Confidence</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-[#847d73]">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={() => {
                  if (allVisibleSelected) setSelectedIds(new Set());
                  else setSelectedIds(new Set(items.map((i) => i.id)));
                }}
                className="accent-[#e87a3d]"
              />
              Select all visible ({items.length})
            </label>
            <select value={originFilter} onChange={(e) => setOriginFilter(e.target.value)} aria-label="Filter by creator" className="rounded border border-[#332f29] bg-[#131210] px-2 py-1 text-[11px] text-[#f4f1ec]">
              <option value="">All Origins</option>
              <option value="pipeline">Pipeline</option>
              <option value="manual">Manual</option>
              <option value="import">Imported</option>
            </select>
            {facets.tags.length > 0 && (
              <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} aria-label="Filter by tag" className="rounded border border-[#332f29] bg-[#131210] px-2 py-1 text-[11px] text-[#f4f1ec]">
                <option value="">All Tags</option>
                {facets.tags.map((tg) => (
                  <option key={tg} value={tg}>#{tg}</option>
                ))}
              </select>
            )}
          </div>

          {/* Bulk Operations Bar */}
          {selectedIds.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#e87a3d]/50 bg-[#e87a3d]/10 p-3">
              <span className="text-xs font-semibold text-[#f4f1ec]">{selectedIds.size} selected</span>
              <select
                value={bulkActionType}
                onChange={(e) => setBulkActionType(e.target.value as any)}
                aria-label="Bulk action"
                className="rounded-lg border border-[#332f29] bg-[#131210] px-2 py-1 text-xs text-[#f4f1ec]"
              >
                <option value="verify">Mark Verified</option>
                <option value="activate">Set Active</option>
                <option value="archive">Archive</option>
                <option value="pin">Pin</option>
                <option value="unpin">Unpin</option>
                <option value="set_category">Set Category</option>
                <option value="set_type">Set Type</option>
                <option value="add_tag">Add Tag</option>
                <option value="remove_tag">Remove Tag</option>
                <option value="soft_delete">Move to Recycle Bin</option>
              </select>
              {['set_category', 'set_type', 'add_tag', 'remove_tag'].includes(bulkActionType) && (
                <input
                  type="text"
                  value={bulkValue}
                  onChange={(e) => setBulkValue(e.target.value)}
                  placeholder={bulkActionType === 'set_category' ? 'Category name' : bulkActionType === 'set_type' ? 'Resource type' : 'Tag value'}
                  className="rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1 text-xs text-[#f4f1ec]"
                />
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleBulkRun()}
                className="rounded-lg bg-[#e87a3d] px-3 py-1 text-xs font-medium text-[#12110f] hover:bg-[#f08b54]"
              >
                Apply Bulk Action
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                Clear
              </button>
            </div>
          )}

          {/* Resource Rows */}
          {loading ? (
            <div className="flex items-center justify-center py-14 text-xs text-[#847d73]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading managed resources...
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-[#2b2722] bg-[#181613] py-12 text-center text-xs text-[#847d73]">
              No resources match these filters.
            </div>
          ) : (
            <div className="space-y-2">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="min-w-0 rounded-xl border border-[#2b2722] bg-[#181613] p-3.5 transition hover:border-[#3e3831]"
                >
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(item.id)}
                        onChange={() => toggleSelect(item.id)}
                        aria-label={`Select ${item.canonical_name}`}
                        className="mt-1 shrink-0 accent-[#e87a3d]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <button
                            type="button"
                            onClick={() => void openDetail(item.id)}
                            className="text-left text-sm font-semibold text-[#f4f1ec] hover:text-[#e87a3d] [overflow-wrap:anywhere]"
                          >
                            {item.canonical_name}
                          </button>
                          <span className={`text-[11px] font-medium ${statusColor(item.curation_status)}`}>
                            {item.curation_status}
                          </span>
                          {item.is_pinned && <Pin className="h-3 w-3 text-[#e87a3d]" aria-label="Pinned" />}
                          <span className="text-[10px] text-[#847d73]">v{item.version || 1}</span>
                          <span className="text-[10px] uppercase text-[#847d73]">{item.created_by || 'pipeline'}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#b9b2a7]">
                          <span>{item.resource_type}</span>
                          <span className="text-[#847d73]">·</span>
                          <span>{item.category} / {item.subcategory}</span>
                          {item.canonical_url && isSafeHttpUrl(item.canonical_url) && (
                            <>
                              <span className="text-[#847d73]">·</span>
                              <a
                                href={item.canonical_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex max-w-xs items-center gap-1 truncate text-[#67b2d9] hover:underline"
                              >
                                {item.domain || item.canonical_url}
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            </>
                          )}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#847d73]">
                          <span>{item.source_count} sources</span>
                          <span>{item.alias_count} aliases</span>
                          <span>{item.evidence_count || 0} evidence</span>
                          {(item.open_conflict_count || 0) > 0 && (
                            <span className="text-[#d9a043]">{item.open_conflict_count} conflicts</span>
                          )}
                          <span>conf {Math.round(Number(item.confidence || 0) * 100)}%</span>
                          <span>updated {formatTs(item.updated_at)}</span>
                        </div>
                        {(item.user_tags || []).length > 0 && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {(item.user_tags || []).map((tg) => (
                              <span key={tg} className="inline-flex items-center gap-0.5 text-[10px] text-[#e87a3d]">
                                <Tag className="h-2.5 w-2.5" />
                                {tg}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void openDetail(item.id)}
                        className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[11px] text-[#f4f1ec] hover:border-[#e87a3d]"
                      >
                        <Edit3 className="h-3 w-3" /> Manage
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void quickTogglePin(item)}
                        aria-label={item.is_pinned ? `Unpin ${item.canonical_name}` : `Pin ${item.canonical_name}`}
                        className="rounded border border-[#332f29] bg-[#1d1b18] p-1 text-[#b9b2a7] hover:text-[#e87a3d]"
                      >
                        {item.is_pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void quickArchive(item, item.curation_status !== 'archived')}
                        aria-label={item.curation_status === 'archived' ? `Unarchive ${item.canonical_name}` : `Archive ${item.canonical_name}`}
                        className="rounded border border-[#332f29] bg-[#1d1b18] p-1 text-[#b9b2a7] hover:text-[#f4f1ec]"
                      >
                        {item.curation_status === 'archived' ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void quickSoftDelete(item)}
                        aria-label={`Move ${item.canonical_name} to Recycle Bin`}
                        className="rounded border border-[#332f29] bg-[#1d1b18] p-1 text-[#b9b2a7] hover:text-[#e05d5d]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* RECYCLE BIN TAB */}
      {tab === 'recycle' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-[#2b2722] bg-[#181613] p-3 text-xs text-[#b9b2a7]">
            Soft-deleted resources remain fully intact with their aliases, Stage 2E links, and Stage 2F evidence. Restore anytime or permanently remove with explicit confirmation.
          </div>
          {recycleItems.length === 0 ? (
            <div className="rounded-xl border border-[#2b2722] bg-[#181613] py-12 text-center text-xs text-[#847d73]">
              Recycle Bin is empty.
            </div>
          ) : (
            <div className="space-y-2">
              {recycleItems.map((item) => (
                <div key={item.id} className="flex flex-col gap-2 rounded-xl border border-[#e05d5d]/25 bg-[#181613] p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#f4f1ec] [overflow-wrap:anywhere]">{item.canonical_name}</span>
                      <span className="text-[10px] uppercase text-[#847d73]">{item.created_by || 'pipeline'}</span>
                      <span className="text-[10px] text-[#e05d5d]">deleted {formatTs(item.deleted_at)}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[#b9b2a7]">
                      Reason: {item.deleted_reason || '—'} · {item.evidence_count || 0} evidence preserved · {item.alias_count} aliases
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void quickRestore(item)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#4ea876]/50 bg-[#4ea876]/10 px-2.5 py-1 text-xs text-[#8de0b2] hover:bg-[#4ea876]/20"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Restore
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setPermDeleteTarget(item);
                        setPermDeleteChecked(false);
                        setPermForcePipeline(false);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#e05d5d]/40 bg-[#e05d5d]/10 px-2.5 py-1 text-xs text-[#f6a5a5] hover:bg-[#e05d5d]/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete Forever
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MAINTENANCE TAB */}
      {tab === 'maintenance' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 rounded-xl border border-[#2b2722] bg-[#181613] p-4">
            <button type="button" disabled={busy} onClick={() => void handleMaintenance('scan')} className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-medium text-[#12110f] hover:bg-[#f08b54]">
              <Search className="h-3.5 w-3.5" /> Run Full Health Scan
            </button>
            <button type="button" disabled={busy} onClick={() => void handleMaintenance('recompute_counts')} className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] hover:border-[#e87a3d]">
              <RefreshCw className="h-3.5 w-3.5" /> Recompute Counts
            </button>
            <button type="button" disabled={busy} onClick={() => void handleMaintenance('normalize_aliases')} className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] hover:border-[#e87a3d]">
              <Layers className="h-3.5 w-3.5" /> Normalize Aliases
            </button>
            <button type="button" disabled={busy} onClick={() => void handleMaintenance('integrity')} className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] hover:border-[#e87a3d]">
              <ShieldCheck className="h-3.5 w-3.5" /> Verify SQLite Integrity
            </button>
          </div>

          {maintenanceRuns.length === 0 ? (
            <div className="rounded-xl border border-[#2b2722] bg-[#181613] py-10 text-center text-xs text-[#847d73]">
              No maintenance runs recorded yet. Click "Run Full Health Scan" above.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#2b2722] bg-[#181613]">
              <table className="w-full min-w-[600px] text-left text-xs">
                <thead className="border-b border-[#2b2722] text-[10px] uppercase text-[#847d73]">
                  <tr>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2">Fixes</th>
                    <th className="px-3 py-2">Duration</th>
                    <th className="px-3 py-2">Findings</th>
                    <th className="px-3 py-2">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#25211d]">
                  {maintenanceRuns.map((run) => (
                    <tr key={run.id} className="align-top">
                      <td className="px-3 py-2 font-medium text-[#f4f1ec]">{run.action}</td>
                      <td className="px-3 py-2 tabular-nums text-[#4ea876]">{run.fixes_applied}</td>
                      <td className="px-3 py-2 tabular-nums text-[#b9b2a7]">{run.duration_ms} ms</td>
                      <td className="px-3 py-2">
                        <pre className="max-w-lg overflow-x-auto whitespace-pre-wrap text-[10px] text-[#b9b2a7]">{JSON.stringify(run.findings, null, 2)}</pre>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-[#847d73]">{formatTs(run.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {merges.length > 0 && (
            <div className="rounded-xl border border-[#2b2722] bg-[#181613] p-4">
              <h3 className="text-xs font-semibold text-[#f4f1ec]">Recent Merge / Split Provenance</h3>
              <div className="mt-2 space-y-1.5 text-[11px] text-[#b9b2a7]">
                {merges.slice(0, 10).map((m) => (
                  <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#24201c] pb-1.5">
                    <span>
                      <GitMerge className="mr-1 inline h-3 w-3 text-[#e87a3d]" />
                      <strong className="text-[#f4f1ec]">{m.source_name}</strong> → <strong className="text-[#f4f1ec]">{m.target_name}</strong> ({m.merge_kind}, {m.status})
                    </span>
                    <span className="text-[10px] text-[#847d73]">{formatTs(m.created_at)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* AUDIT LOG TAB */}
      {tab === 'audit' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <select value={auditActionFilter} onChange={(e) => setAuditActionFilter(e.target.value)} aria-label="Filter audit actions" className="rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]">
              <option value="">All Actions</option>
              {['create', 'import', 'update', 'archive', 'unarchive', 'soft_delete', 'restore', 'permanent_delete', 'pin', 'unpin', 'alias_add', 'alias_remove', 'alias_primary', 'merge', 'split', 'bulk_action', 'enrich', 'maintenance', 'rollback'].map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
            <span className="text-xs text-[#847d73]">{filteredAudits.length} entries shown</span>
          </div>

          {filteredAudits.length === 0 ? (
            <div className="rounded-xl border border-[#2b2722] bg-[#181613] py-10 text-center text-xs text-[#847d73]">
              No audit log entries yet. Every create, edit, bulk change, archive, soft delete, alias update, enrichment, and rollback is recorded here.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredAudits.map((a) => (
                <div key={a.id} className="rounded-xl border border-[#2b2722] bg-[#181613] p-3 text-xs">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold uppercase tracking-wide text-[#e87a3d] text-[10px]">{a.action}</span>
                        {a.canonical_name && <span className="font-medium text-[#f4f1ec]">{a.canonical_name}</span>}
                        {a.batch_id && <span className="text-[10px] text-[#67b2d9]">{a.batch_id}</span>}
                        <span className="text-[10px] text-[#847d73]">{formatTs(a.created_at)}</span>
                      </div>
                      <p className="mt-1 text-[#b9b2a7] [overflow-wrap:anywhere]">{a.summary}</p>
                      {a.patch && a.patch.length > 0 && (
                        <pre className="mt-2 max-h-28 overflow-auto rounded bg-[#12110f] p-2 text-[10px] text-[#9b948a]">
                          {JSON.stringify(a.patch, null, 2)}
                        </pre>
                      )}
                    </div>
                    {a.can_rollback && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRollback(a.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[11px] text-[#f4f1ec] hover:border-[#e87a3d]"
                      >
                        <Undo2 className="h-3 w-3" /> Rollback
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* CREATE RESOURCE MODAL */}
      {showCreate && (
        <div role="dialog" aria-modal="true" aria-label="Create new resource" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#332f29] bg-[#181613] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#f4f1ec]">Create Canonical Resource</h2>
              <button type="button" onClick={() => setShowCreate(false)} aria-label="Close modal" className="text-[#847d73] hover:text-[#f4f1ec]">
                <X className="h-4 w-4" />
              </button>
            </div>
            {dupWarning && (
              <div className="rounded-lg border border-[#d9a043]/50 bg-[#d9a043]/10 p-3 text-xs text-[#f2cf88] space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p>{dupWarning.message}</p>
                    <ul className="mt-1 list-disc pl-4">
                      {dupWarning.matches.map((m) => (
                        <li key={m.id}>{m.canonical_name} (#{m.id}, {Math.round(m.similarity * 100)}%)</li>
                      ))}
                    </ul>
                  </div>
                </div>
                <button type="button" disabled={busy} onClick={() => void handleCreate(true)} className="rounded bg-[#d9a043] px-2.5 py-1 text-[11px] font-medium text-[#12110f]">
                  Create Anyway
                </button>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs text-[#b9b2a7] sm:col-span-2">
                Name *
                <input value={createForm.canonical_name} onChange={(e) => setCreateForm((f) => ({ ...f, canonical_name: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
              </label>
              <label className="block text-xs text-[#b9b2a7] sm:col-span-2">
                Canonical URL (http/https)
                <input value={createForm.canonical_url} onChange={(e) => setCreateForm((f) => ({ ...f, canonical_url: e.target.value }))} placeholder="https://github.com/owner/repo" className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
              </label>
              <label className="block text-xs text-[#b9b2a7]">
                Type
                <select value={createForm.resource_type} onChange={(e) => setCreateForm((f) => ({ ...f, resource_type: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2 py-1.5 text-xs text-[#f4f1ec]">
                  {RESOURCE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
              <label className="block text-xs text-[#b9b2a7]">
                Category
                <input value={createForm.category} onChange={(e) => setCreateForm((f) => ({ ...f, category: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
              </label>
              <label className="block text-xs text-[#b9b2a7]">
                Subcategory
                <input value={createForm.subcategory} onChange={(e) => setCreateForm((f) => ({ ...f, subcategory: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
              </label>
              <label className="block text-xs text-[#b9b2a7]">
                Tags (comma-separated)
                <input value={createForm.user_tags} onChange={(e) => setCreateForm((f) => ({ ...f, user_tags: e.target.value }))} placeholder="offline, favorite" className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
              </label>
              <label className="block text-xs text-[#b9b2a7] sm:col-span-2">
                Aliases (comma-separated)
                <input value={createForm.aliases} onChange={(e) => setCreateForm((f) => ({ ...f, aliases: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
              </label>
              <label className="block text-xs text-[#b9b2a7] sm:col-span-2">
                Curator Notes
                <textarea rows={2} value={createForm.curator_notes} onChange={(e) => setCreateForm((f) => ({ ...f, curator_notes: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-[#332f29] px-3 py-1.5 text-xs text-[#b9b2a7]">Cancel</button>
              <button type="button" disabled={busy || !createForm.canonical_name.trim()} onClick={() => void handleCreate(false)} className="rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-medium text-[#12110f] disabled:opacity-50">
                Create Resource
              </button>
            </div>
          </div>
        </div>
      )}

      {/* IMPORT MODAL */}
      {showImport && (
        <div role="dialog" aria-modal="true" aria-label="Import resources JSON" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-xl border border-[#332f29] bg-[#181613] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#f4f1ec]">Import Resources (JSON)</h2>
              <button type="button" onClick={() => setShowImport(false)} aria-label="Close import modal" className="text-[#847d73] hover:text-[#f4f1ec]"><X className="h-4 w-4" /></button>
            </div>
            <textarea
              rows={8}
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
              placeholder='[{"canonical_name":"My Tool","canonical_url":"https://example.com","resource_type":"tool","user_tags":["imported"]}]'
              className="w-full rounded-lg border border-[#332f29] bg-[#131210] p-2.5 font-mono text-[11px] text-[#f4f1ec]"
            />
            <label className="inline-flex items-center gap-2 text-xs text-[#b9b2a7]">
              <input type="checkbox" checked={importSkipDups} onChange={(e) => setImportSkipDups(e.target.checked)} className="accent-[#e87a3d]" />
              Skip near-duplicates automatically (&ge; 92% match)
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowImport(false)} className="rounded-lg border border-[#332f29] px-3 py-1.5 text-xs text-[#b9b2a7]">Cancel</button>
              <button type="button" disabled={busy || !importJson.trim()} onClick={() => void handleImport()} className="rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-medium text-[#12110f] disabled:opacity-50">
                Import Batch
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PERMANENT DELETE CONFIRMATION MODAL */}
      {permDeleteTarget && (
        <div role="dialog" aria-modal="true" aria-label="Confirm permanent deletion" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#e05d5d]/50 bg-[#181613] p-5 space-y-3">
            <h2 className="text-base font-semibold text-[#f6a5a5]">Permanently Delete Resource</h2>
            <p className="text-xs text-[#b9b2a7]">
              This irreversibly removes <strong className="text-[#f4f1ec]">{permDeleteTarget.canonical_name}</strong> (#{permDeleteTarget.id}) and its linked rows.
            </p>
            <label className="flex items-start gap-2 text-xs text-[#f4f1ec]">
              <input type="checkbox" checked={permDeleteChecked} onChange={(e) => setPermDeleteChecked(e.target.checked)} className="mt-0.5 accent-[#e05d5d]" />
              <span>I understand this action cannot be undone.</span>
            </label>
            {(permDeleteTarget.created_by || 'pipeline') === 'pipeline' && (
              <label className="flex items-start gap-2 text-xs text-[#d9a043]">
                <input type="checkbox" checked={permForcePipeline} onChange={(e) => setPermForcePipeline(e.target.checked)} className="mt-0.5 accent-[#d9a043]" />
                <span>Override provenance protection for this pipeline-derived resource.</span>
              </label>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPermDeleteTarget(null)} className="rounded-lg border border-[#332f29] px-3 py-1.5 text-xs text-[#b9b2a7]">Cancel</button>
              <button
                type="button"
                disabled={busy || !permDeleteChecked || ((permDeleteTarget.created_by || 'pipeline') === 'pipeline' && !permForcePipeline)}
                onClick={() => void handlePermanentDelete()}
                className="rounded-lg bg-[#e05d5d] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                Delete Forever
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RESOURCE INSPECTOR MODAL */}
      {(detail || detailLoading) && (
        <div role="dialog" aria-modal="true" aria-label="Manage resource details" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5">
          <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-[#332f29] bg-[#181613] p-5 space-y-5">
            {detailLoading && !detail ? (
              <div className="flex items-center justify-center py-12 text-xs text-[#847d73]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading resource inspector...
              </div>
            ) : detail ? (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-[#2b2722] pb-3">
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold text-[#f4f1ec] [overflow-wrap:anywhere]">{detail.item.canonical_name}</h2>
                    <p className="text-[11px] text-[#847d73]">
                      #{detail.item.id} · {detail.item.registry_key} · v{detail.item.version || 1} · created by {detail.item.created_by || 'pipeline'}
                    </p>
                  </div>
                  <button type="button" onClick={() => setDetail(null)} aria-label="Close inspector" className="text-[#847d73] hover:text-[#f4f1ec]">
                    <X className="h-5 w-5" />
                  </button>
                </div>

                {/* Edit Metadata */}
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#e87a3d]">Lifecycle & Metadata</h3>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <label className="block text-xs text-[#b9b2a7] lg:col-span-2">
                      Canonical Name
                      <input value={editForm.canonical_name} onChange={(e) => setEditForm((f) => ({ ...f, canonical_name: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
                    </label>
                    <label className="block text-xs text-[#b9b2a7]">
                      Curation Status
                      <select value={editForm.curation_status} onChange={(e) => setEditForm((f) => ({ ...f, curation_status: e.target.value as any }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2 py-1.5 text-xs text-[#f4f1ec]">
                        <option value="active">Active</option>
                        <option value="verified">Verified</option>
                        <option value="archived">Archived</option>
                      </select>
                    </label>
                    <label className="block text-xs text-[#b9b2a7] lg:col-span-2">
                      Canonical URL
                      <input value={editForm.canonical_url} onChange={(e) => setEditForm((f) => ({ ...f, canonical_url: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
                    </label>
                    <label className="block text-xs text-[#b9b2a7]">
                      Resource Type
                      <select value={editForm.resource_type} onChange={(e) => setEditForm((f) => ({ ...f, resource_type: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2 py-1.5 text-xs text-[#f4f1ec]">
                        {RESOURCE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                      </select>
                    </label>
                    <label className="block text-xs text-[#b9b2a7]">
                      Category
                      <input value={editForm.category} onChange={(e) => setEditForm((f) => ({ ...f, category: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
                    </label>
                    <label className="block text-xs text-[#b9b2a7]">
                      Subcategory
                      <input value={editForm.subcategory} onChange={(e) => setEditForm((f) => ({ ...f, subcategory: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
                    </label>
                    <label className="block text-xs text-[#b9b2a7]">
                      Confidence (0–1)
                      <input type="number" step="0.01" min="0" max="1" value={editForm.confidence} onChange={(e) => setEditForm((f) => ({ ...f, confidence: Number(e.target.value) }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
                    </label>
                    <label className="block text-xs text-[#b9b2a7] lg:col-span-3">
                      User Tags (comma-separated)
                      <input value={editForm.user_tags} onChange={(e) => setEditForm((f) => ({ ...f, user_tags: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
                    </label>
                    <label className="block text-xs text-[#b9b2a7] lg:col-span-3">
                      Curator Notes
                      <textarea rows={2} value={editForm.curator_notes} onChange={(e) => setEditForm((f) => ({ ...f, curator_notes: e.target.value }))} className="mt-1 w-full rounded-lg border border-[#332f29] bg-[#131210] px-2.5 py-1.5 text-xs text-[#f4f1ec]" />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs text-[#f4f1ec]">
                      <input type="checkbox" checked={editForm.is_pinned} onChange={(e) => setEditForm((f) => ({ ...f, is_pinned: e.target.checked }))} className="accent-[#e87a3d]" />
                      Pin resource
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" disabled={enrichLoading} onClick={() => void handleEnrichPreview()} className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#67b2d9] hover:border-[#67b2d9]">
                        {enrichLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe className="h-3.5 w-3.5" />}
                        Preview Public API Metadata
                      </button>
                      <button type="button" disabled={busy} onClick={() => void handleSaveEdit()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-medium text-[#12110f] hover:bg-[#f08b54]">
                        <Sparkles className="h-3.5 w-3.5" /> Save Changes
                      </button>
                    </div>
                  </div>
                </div>

                {/* Public API Metadata Preview */}
                {enrichPreview && (
                  <div className="rounded-lg border border-[#67b2d9]/40 bg-[#67b2d9]/5 p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#67b2d9]">
                        {enrichPreview.provider ? `${enrichPreview.provider.toUpperCase()} Public Metadata` : 'Public API Preview'}
                      </span>
                      <button type="button" onClick={() => setEnrichPreview(null)} className="text-[#847d73] hover:text-[#f4f1ec]"><X className="h-3.5 w-3.5" /></button>
                    </div>
                    {enrichPreview.message && <p className="text-[#b9b2a7]">{enrichPreview.message}</p>}
                    {enrichPreview.metadata && (
                      <>
                        <pre className="max-h-36 overflow-auto rounded bg-[#12110f] p-2 text-[10px] text-[#b9b2a7]">{JSON.stringify(enrichPreview.metadata, null, 2)}</pre>
                        <div className="flex flex-wrap items-center gap-3">
                          {['curator_notes', 'user_tags', 'canonical_name', 'canonical_url'].map((fld) => (
                            <label key={fld} className="inline-flex items-center gap-1 text-[11px] text-[#f4f1ec]">
                              <input
                                type="checkbox"
                                checked={enrichFields.has(fld)}
                                onChange={() => setEnrichFields((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(fld)) next.delete(fld);
                                  else next.add(fld);
                                  return next;
                                })}
                                className="accent-[#67b2d9]"
                              />
                              Apply {fld}
                            </label>
                          ))}
                          <button type="button" disabled={busy} onClick={() => void handleEnrichApply()} className="rounded bg-[#67b2d9] px-2.5 py-1 text-[11px] font-medium text-[#12110f]">
                            Save Selected Fields
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Aliases */}
                <div className="space-y-2 border-t border-[#2b2722] pt-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#e87a3d]">Aliases ({detail.item.aliases?.length || 0})</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {(detail.item.aliases || []).map((al) => (
                      <div key={al.id} className="inline-flex items-center gap-1.5 rounded border border-[#332f29] bg-[#131210] px-2 py-1 text-[11px]">
                        <span className="text-[#847d73]">{al.alias_kind}:</span>
                        <span className={`[overflow-wrap:anywhere] ${al.is_primary ? 'font-semibold text-[#4ea876]' : 'text-[#f4f1ec]'}`}>{al.alias_value}</span>
                        {!al.is_primary && (
                          <button type="button" disabled={busy} onClick={() => void handlePromoteAlias(al.id)} title="Promote to primary" className="text-[#847d73] hover:text-[#4ea876]">★</button>
                        )}
                        <button type="button" disabled={busy} onClick={() => void handleRemoveAlias(al.id)} aria-label={`Remove alias ${al.alias_value}`} className="text-[#847d73] hover:text-[#e05d5d]">
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <select value={newAliasKind} onChange={(e) => setNewAliasKind(e.target.value as any)} className="rounded border border-[#332f29] bg-[#131210] px-2 py-1 text-xs text-[#f4f1ec]">
                      {['name', 'url', 'domain', 'slug', 'acronym', 'handle', 'doi'].map((k) => <option key={k} value={k}>{k}</option>)}
                    </select>
                    <input value={newAliasVal} onChange={(e) => setNewAliasVal(e.target.value)} placeholder="Add alias value..." className="flex-1 min-w-[160px] rounded border border-[#332f29] bg-[#131210] px-2.5 py-1 text-xs text-[#f4f1ec]" />
                    <button type="button" disabled={busy || !newAliasVal.trim()} onClick={() => void handleAddAlias()} className="rounded bg-[#332f29] px-2.5 py-1 text-xs text-[#f4f1ec] hover:bg-[#e87a3d] hover:text-[#12110f]">
                      Add Alias
                    </button>
                  </div>
                </div>

                {/* Safe Merge */}
                <div className="space-y-2 border-t border-[#2b2722] pt-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#e87a3d]">Safe Merge (Preserves Evidence & Provenance)</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <select value={mergeTargetId} onChange={(e) => setMergeTargetId(e.target.value)} className="flex-1 min-w-[200px] rounded border border-[#332f29] bg-[#131210] px-2 py-1 text-xs text-[#f4f1ec]">
                      <option value="">Select another resource to merge into this one...</option>
                      {items.filter((i) => i.id !== detail.item.id).map((i) => (
                        <option key={i.id} value={String(i.id)}>#{i.id} — {i.canonical_name} ({i.evidence_count || 0} ev)</option>
                      ))}
                    </select>
                    <button type="button" disabled={busy || !mergeTargetId} onClick={() => void handleMergeIntoCurrent()} className="inline-flex items-center gap-1 rounded bg-[#332f29] px-3 py-1 text-xs text-[#f4f1ec] hover:bg-[#e87a3d] hover:text-[#12110f] disabled:opacity-40">
                      <GitMerge className="h-3.5 w-3.5" /> Merge Into This
                    </button>
                  </div>
                </div>

                {/* Connected Evidence */}
                <div className="space-y-2 border-t border-[#2b2722] pt-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#e87a3d]">
                    Preserved Evidence ({detail.evidence.length}) & Conflicts ({detail.conflicts.length})
                  </h3>
                  {detail.evidence.length === 0 ? (
                    <p className="text-xs text-[#847d73]">No Stage 2F evidence items attached yet.</p>
                  ) : (
                    <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                      {detail.evidence.slice(0, 20).map((ev) => (
                        <div key={ev.id} className="rounded border border-[#2b2722] bg-[#131210] p-2 text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-1 text-[#847d73]">
                            <span>{ev.stage_origin} · {ev.mention_kind} · {ev.quality_flag}</span>
                            {ev.linked_shortcode && (
                              <button type="button" onClick={() => { setDetail(null); onOpenReel(ev.linked_shortcode!); }} className="text-[#67b2d9] hover:underline">
                                Open Reel
                              </button>
                            )}
                          </div>
                          <p className="mt-1 text-[#f4f1ec] [overflow-wrap:anywhere]">{ev.verbatim_snippet}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Resource Audit History */}
                <div className="space-y-2 border-t border-[#2b2722] pt-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#e87a3d]">Change History ({detail.audit_logs.length})</h3>
                  {detail.audit_logs.length === 0 ? (
                    <p className="text-xs text-[#847d73]">No manual lifecycle changes recorded for this resource yet.</p>
                  ) : (
                    <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                      {detail.audit_logs.map((al) => (
                        <div key={al.id} className="flex items-start justify-between gap-2 rounded border border-[#2b2722] bg-[#131210] p-2 text-[11px]">
                          <div className="min-w-0">
                            <span className="font-semibold uppercase text-[#e87a3d] text-[10px]">{al.action}</span>{' '}
                            <span className="text-[#b9b2a7]">{al.summary}</span>
                            <div className="text-[10px] text-[#847d73]">{formatTs(al.created_at)}</div>
                          </div>
                          {al.can_rollback && (
                            <button type="button" disabled={busy} onClick={() => void handleRollback(al.id)} className="shrink-0 rounded border border-[#332f29] px-2 py-0.5 text-[10px] text-[#f4f1ec] hover:border-[#e87a3d]">
                              Rollback
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
