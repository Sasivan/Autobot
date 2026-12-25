import React, { useEffect, useMemo, useState } from 'react';
import * as Collapsible from '@radix-ui/react-collapsible';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import {
  AudioLines,
  Brain,
  ChevronDown,
  ChevronRight,
  Compass,
  Database,
  Eye,
  FileSearch,
  FolderGit2,
  GitBranch,
  Globe,
  History,
  Inbox,
  Layers,
  LayoutDashboard,
  Lightbulb,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Radar,
  Scale,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tags,
  Trash2,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';

export type AppViewKey =
  | 'library'
  | 'extractor'
  | 'extractor-detail'
  | 'recycle-bin'
  | 'capture'
  | 'capture-detail'
  | 'sources'
  | 'metadata'
  | 'media-lab'
  | 'visual-lab'
  | 'web-lab'
  | 'repo-doc-lab'
  | 'understanding-lab'
  | 'pipeline-lab'
  | 'error-observatory'
  | 'discovery-lab'
  | 'entity-lab'
  | 'implicit-lab'
  | 'classification-lab'
  | 'registry-lab'
  | 'evidence-lab'
  | 'management-lab'
  | 'research-lab'
  | 'relationship-lab'
  | 'share'
  | 'detail'
  | 'resources'
  | 'stages';

interface NavItem {
  id: string;
  label: string;
  path: string;
  code?: string;
  icon: React.ComponentType<{ className?: string }>;
  views: AppViewKey[];
  description?: string;
}

interface StageSection {
  id: string;
  code: string;
  title: string;
  shortTitle: string;
  icon: React.ComponentType<{ className?: string }>;
  planned?: boolean;
  items?: NavItem[];
  placeholders?: string[];
}

export const PRIMARY_NAV_ITEMS: NavItem[] = [
  {
    id: 'overview',
    label: 'Overview',
    path: '/stages',
    icon: LayoutDashboard,
    views: ['stages'],
    description: 'Development stages & verification dashboard',
  },
  {
    id: 'library',
    label: 'Knowledge Library',
    path: '/',
    icon: Layers,
    views: ['library', 'detail'],
    description: 'Saved reels & knowledge items',
  },
  {
    id: 'resources',
    label: 'Resource Library',
    path: '/resources',
    icon: Compass,
    views: ['resources'],
    description: 'Canonical browsable resources',
  },
];

export const STAGE_SECTIONS: StageSection[] = [
  {
    id: 'stage-1',
    code: '1',
    title: 'Stage 1 · Content Extraction',
    shortTitle: 'Stage 1',
    icon: Inbox,
    items: [
      {
        id: 's1-extractor',
        label: 'Extractor',
        path: '/extractor',
        icon: Inbox,
        views: ['extractor', 'extractor-detail', 'capture-detail', 'capture', 'sources', 'metadata', 'media-lab', 'visual-lab', 'web-lab', 'repo-doc-lab', 'understanding-lab'],
      },
    ],
  },
  {
    id: 'stage-2',
    code: '2',
    title: 'Stage 2 · Resource Intelligence',
    shortTitle: 'Stage 2',
    icon: Database,
    items: [
      { id: 's2a', code: '2A', label: 'Resource Discovery', path: '/discovery-lab', icon: Radar, views: ['discovery-lab'] },
      { id: 's2b', code: '2B', label: 'Entity Recognition', path: '/entity-lab', icon: Network, views: ['entity-lab'] },
      { id: 's2c', code: '2C', label: 'Implicit Discovery', path: '/implicit-lab', icon: Lightbulb, views: ['implicit-lab'] },
      { id: 's2d', code: '2D', label: 'Classification', path: '/classification-lab', icon: Tags, views: ['classification-lab'] },
      { id: 's2e', code: '2E', label: 'Resource Registry', path: '/registry-lab', icon: Database, views: ['registry-lab'] },
      { id: 's2f', code: '2F', label: 'Evidence Mapping', path: '/evidence-lab', icon: FileSearch, views: ['evidence-lab'] },
      { id: 's2g', code: '2G', label: 'Resource Management', path: '/management-lab', icon: Wrench, views: ['management-lab'] },
    ],
  },
  {
    id: 'stage-3',
    code: '3',
    title: 'Stage 3 · Web Verification',
    shortTitle: 'Stage 3',
    icon: ShieldCheck,
    items: [
      { id: 's3a', code: '3A', label: 'Resource Enrichment', path: '/research-lab?tab=3a', icon: Sparkles, views: ['research-lab'] },
      { id: 's3b', code: '3B', label: 'Website Inspection', path: '/research-lab?tab=3b', icon: Globe, views: ['research-lab'] },
      { id: 's3c', code: '3C', label: 'Repository Intelligence', path: '/research-lab?tab=3c', icon: FolderGit2, views: ['research-lab'] },
      { id: 's3d', code: '3D', label: 'Resource Research', path: '/research-lab?tab=3d', icon: FileSearch, views: ['research-lab'] },
      { id: 's3e', code: '3E', label: 'Claim Verification', path: '/research-lab?tab=3e', icon: ShieldCheck, views: ['research-lab'] },
      { id: 's3f', code: '3F', label: 'Trust & Citations', path: '/research-lab?tab=3f', icon: Scale, views: ['research-lab'] },
      { id: 's3g', code: '3G', label: 'History & Refresh', path: '/research-lab?tab=3g', icon: History, views: ['research-lab'] },
    ],
  },
  {
    id: 'stage-4',
    code: '4',
    title: 'Stage 4 · Relationships',
    shortTitle: 'Stage 4',
    icon: Network,
    items: [
      { id: 's4a', code: '4A', label: 'Reel-to-Content', path: '/relationship-lab?tab=4a', icon: Workflow, views: ['relationship-lab'] },
      { id: 's4b', code: '4B', label: 'Resource Links', path: '/relationship-lab?tab=4b', icon: Network, views: ['relationship-lab'] },
      { id: 's4c', code: '4C', label: 'Source-to-Resource', path: '/relationship-lab?tab=4c', icon: GitBranch, views: ['relationship-lab'] },
      { id: 's4d', code: '4D', label: 'Semantic Embeddings', path: '/relationship-lab?tab=4d', icon: Brain, views: ['relationship-lab'] },
      { id: 's4e', code: '4E', label: 'Hybrid Similarity', path: '/relationship-lab?tab=4e', icon: SlidersHorizontal, views: ['relationship-lab'] },
      { id: 's4f', code: '4F', label: 'Knowledge Graph', path: '/relationship-lab?tab=4f', icon: Layers, views: ['relationship-lab'] },
      { id: 's4g', code: '4G', label: 'Discovery Engine', path: '/relationship-lab?tab=4g', icon: Sparkles, views: ['relationship-lab'] },
      { id: 's4h', code: '4H', label: 'Graph Explorer', path: '/relationship-lab?tab=4h', icon: Compass, views: ['relationship-lab'] },
    ],
  },
  {
    id: 'stage-5',
    code: '5',
    title: 'Stage 5 · Synthesis & Graph',
    shortTitle: 'Stage 5',
    icon: Sparkles,
    planned: true,
    placeholders: [
      'Related Reels Similarity',
      'Automatic Topic Clustering',
      'Resource Relationship Graph',
      'Markdown & Vault Export',
    ],
  },
  {
    id: 'stage-6',
    code: '6',
    title: 'Stage 6 · Hardening & Ops',
    shortTitle: 'Stage 6',
    icon: SlidersHorizontal,
    planned: true,
    placeholders: [
      'Export ZIP Bulk Importer',
      'Perceptual Duplicate Detection',
      'Automated Backup & Restore',
      'Disk Usage & Cache Controls',
    ],
  },
];

function isNavItemActive(item: NavItem, view: AppViewKey): boolean {
  if (!item.views.includes(view)) return false;
  if (view === 'research-lab' && typeof window !== 'undefined' && item.path.includes('?tab=')) {
    const tabParam = new URLSearchParams(window.location.search).get('tab')?.toLowerCase();
    const itemTab = new URLSearchParams(item.path.split('?')[1] || '').get('tab')?.toLowerCase();
    if (
      tabParam === '3a' ||
      tabParam === '3b' ||
      tabParam === '3c' ||
      tabParam === '3d' ||
      tabParam === '3e' ||
      tabParam === '3f' ||
      tabParam === '3g'
    ) {
      return tabParam === itemTab;
    }
    return itemTab === '3a';
  }
  if (view === 'relationship-lab' && typeof window !== 'undefined' && item.path.includes('?tab=')) {
    const tabParam = new URLSearchParams(window.location.search).get('tab')?.toLowerCase();
    const itemTab = new URLSearchParams(item.path.split('?')[1] || '').get('tab')?.toLowerCase();
    if (['4a', '4b', '4c', '4d', '4e', '4f', '4g', '4h'].includes(tabParam || '')) {
      return tabParam === itemTab;
    }
    return itemTab === '4a';
  }
  return true;
}

export function getActivePageLabel(view: AppViewKey, detailTitle?: string | null): { section: string; label: string; breadcrumbRoot?: string; breadcrumbPath?: string } {
  if (view === 'detail') return { section: 'Knowledge Library', label: 'Reel Detail', breadcrumbRoot: 'Knowledge Library', breadcrumbPath: '/' };
  if (view === 'extractor') return { section: 'Stage 1 · Content Extraction', label: 'Extractor' };
  if (view === 'extractor-detail' || view === 'capture-detail') {
    return {
      section: 'Stage 1 · Content Extraction',
      label: detailTitle || 'Page Detail',
      breadcrumbRoot: 'Extractor',
      breadcrumbPath: '/extractor',
    };
  }
  if (view === 'recycle-bin') {
    return {
      section: 'Stage 1 · Content Extraction',
      label: 'Recycle Bin',
      breadcrumbRoot: 'Extractor',
      breadcrumbPath: '/extractor',
    };
  }
  if (view === 'pipeline-lab') return { section: 'Stage 1 · Diagnostics', label: 'Pipeline Lab' };
  if (view === 'error-observatory') return { section: 'Stage 1 · Diagnostics', label: 'Error Observatory' };
  if (view === 'share') return { section: 'Utilities', label: 'Share Target' };
  for (const s of STAGE_SECTIONS) {
    const found = s.items?.find((it) => isNavItemActive(it, view));
    if (found) {
      return {
        section: s.title,
        label: found.code ? `${found.code} · ${found.label}` : found.label,
      };
    }
  }
  const primary = PRIMARY_NAV_ITEMS.find((it) => it.views.includes(view));
  if (primary) return { section: 'Workspace', label: primary.label };
  return { section: 'Workspace', label: 'Knowledge Library' };
}

const STORAGE_KEY_COLLAPSED = 'hikidashi.sidebar.collapsed';
const STORAGE_KEY_OPEN_STAGES = 'hikidashi.sidebar.openStages';

function loadInitialCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY_COLLAPSED) === '1';
  } catch {
    return false;
  }
}

function loadInitialOpenStages(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_OPEN_STAGES);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((v) => typeof v === 'string')) {
        return parsed;
      }
    }
  } catch {
    // ignore storage errors
  }
  return ['stage-1', 'stage-2'];
}

function findStageForView(view: AppViewKey): string | null {
  for (const section of STAGE_SECTIONS) {
    if (section.items?.some((item) => item.views.includes(view))) {
      return section.id;
    }
  }
  return null;
}

interface SidebarContentProps {
  activeView: AppViewKey;
  collapsed: boolean;
  onToggleCollapse?: () => void;
  onNavigate: (to: string) => void;
  onToggleHealth: () => void;
  healthOpen: boolean;
  openStages: string[];
  onToggleStage: (stageId: string) => void;
  mobileMode?: boolean;
  onCloseMobile?: () => void;
  recycleBinCount?: number;
}

function TooltipWrapper({
  enabled,
  label,
  children,
}: {
  enabled: boolean;
  label: string;
  children: React.ReactNode;
}) {
  if (!enabled) return <>{children}</>;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="right"
          sideOffset={8}
          className="z-[70] rounded-lg border border-[#3a342c] bg-[#1d1b18] px-2.5 py-1.5 text-xs font-medium text-[#f4f1ec] shadow-xl"
        >
          {label}
          <Tooltip.Arrow className="fill-[#3a342c]" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function SidebarInner({
  activeView,
  collapsed,
  onToggleCollapse,
  onNavigate,
  onToggleHealth,
  healthOpen,
  openStages,
  onToggleStage,
  mobileMode = false,
  onCloseMobile,
  recycleBinCount = 0,
}: SidebarContentProps) {
  const isCompact = !mobileMode && collapsed;
  const activeStageId = useMemo(() => findStageForView(activeView), [activeView]);

  const handleGo = (path: string) => {
    onNavigate(path);
    if (mobileMode && onCloseMobile) onCloseMobile();
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#12110f] text-[#f4f1ec]">
      {/* Brand Header */}
      <div
        className={`flex h-14 shrink-0 items-center border-b border-[#2b2722] ${
          isCompact ? 'justify-center px-2' : 'justify-between px-3.5'
        }`}
      >
        <button
          type="button"
          onClick={() => handleGo('/')}
          className={`flex min-w-0 items-center gap-2.5 rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            isCompact ? 'justify-center p-1' : 'pr-1'
          }`}
          aria-label="Hikidashi Home"
        >
          <img src="/icon.svg" alt="" className="h-7 w-7 shrink-0 rounded-lg" />
          {!isCompact && (
            <div className="min-w-0">
              <div className="truncate text-sm font-bold tracking-tight text-[#f4f1ec]">Hikidashi</div>
              <div className="truncate text-[10px] text-[#847d73]">Local Knowledge Vault</div>
            </div>
          )}
        </button>

        {mobileMode ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="rounded-lg border border-[#332f29] bg-[#1d1b18] p-1.5 text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          onToggleCollapse &&
          !isCompact && (
            <TooltipWrapper enabled label="Collapse sidebar (Ctrl+B)">
              <button
                type="button"
                onClick={onToggleCollapse}
                aria-label="Collapse sidebar"
                title="Collapse sidebar (Ctrl+B)"
                className="rounded-lg p-1.5 text-[#847d73] transition hover:bg-[#1d1b18] hover:text-[#f4f1ec] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            </TooltipWrapper>
          )
        )}
      </div>

      {/* Expand button when collapsed */}
      {isCompact && onToggleCollapse && (
        <div className="flex shrink-0 justify-center border-b border-[#2b2722]/70 py-2">
          <TooltipWrapper enabled label="Expand sidebar (Ctrl+B)">
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Expand sidebar"
              title="Expand sidebar (Ctrl+B)"
              className="rounded-lg border border-[#2b2722] bg-[#181613] p-1.5 text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#e87a3d] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </TooltipWrapper>
        </div>
      )}

      {/* Scrollable Navigation Content */}
      <nav
        aria-label="Primary and stage navigation"
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 py-3 space-y-4"
      >
        {/* Primary Items */}
        <div className="space-y-0.5">
          {!isCompact && (
            <div className="mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-[#6f685f]">
              Workspace
            </div>
          )}
          {PRIMARY_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = item.views.includes(activeView);
            return (
              <TooltipWrapper key={item.id} enabled={isCompact} label={item.label}>
                <button
                  type="button"
                  onClick={() => handleGo(item.path)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={isCompact ? item.label : undefined}
                  className={`group flex w-full items-center rounded-lg border text-left text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
                    isCompact ? 'justify-center px-0 py-2' : 'gap-2.5 px-2.5 py-2'
                  } ${
                    isActive
                      ? 'border-[#e87a3d]/45 bg-[#e87a3d]/12 text-[#f4f1ec]'
                      : 'border-transparent text-[#b9b2a7] hover:bg-[#1d1b18] hover:text-[#f4f1ec]'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? 'text-[#e87a3d]' : 'text-[#847d73] group-hover:text-[#f4f1ec]'
                    }`}
                  />
                  {!isCompact && <span className="truncate">{item.label}</span>}
                </button>
              </TooltipWrapper>
            );
          })}
        </div>

        {/* Stages 1–6 */}
        <div className="space-y-1.5">
          {!isCompact && (
            <div className="mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-[#6f685f]">
              Pipeline Stages
            </div>
          )}

          {isCompact ? (
            /* Compact Icon-Only Rail Mode: show stage icons and Stage 1/2 lab icons with tooltips */
            <div className="space-y-2 border-t border-[#26221d] pt-2">
              {STAGE_SECTIONS.map((section) => {
                const SectionIcon = section.icon;
                const stageActive = activeStageId === section.id;
                if (section.planned) {
                  return (
                    <TooltipWrapper
                      key={section.id}
                      enabled
                      label={`${section.title} (Planned)`}
                    >
                      <button
                        type="button"
                        disabled
                        aria-label={`${section.title} (Planned)`}
                        className="flex w-full cursor-not-allowed items-center justify-center rounded-lg py-1.5 text-[#5b554d] opacity-75"
                      >
                        <SectionIcon className="h-3.5 w-3.5" />
                      </button>
                    </TooltipWrapper>
                  );
                }
                return (
                  <div key={section.id} className="space-y-0.5">
                    <TooltipWrapper enabled label={section.title}>
                      <div
                        className={`flex items-center justify-center py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                          stageActive ? 'text-[#e87a3d]' : 'text-[#6f685f]'
                        }`}
                      >
                        S{section.code}
                      </div>
                    </TooltipWrapper>
                    {(section.items || []).map((item) => {
                      const Icon = item.icon;
                      const isActive = isNavItemActive(item, activeView);
                      return (
                        <TooltipWrapper
                          key={item.id}
                          enabled
                          label={`${item.code ? item.code + ' · ' : ''}${item.label}`}
                        >
                          <button
                            type="button"
                            onClick={() => handleGo(item.path)}
                            aria-current={isActive ? 'page' : undefined}
                            aria-label={`${item.code ? item.code + ' ' : ''}${item.label}`}
                            className={`flex w-full items-center justify-center rounded-lg border py-1.5 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
                              isActive
                                ? 'border-[#e87a3d]/50 bg-[#e87a3d]/15 text-[#e87a3d]'
                                : 'border-transparent text-[#9d9589] hover:bg-[#1d1b18] hover:text-[#f4f1ec]'
                            }`}
                          >
                            <Icon className="h-3.5 w-3.5 shrink-0" />
                          </button>
                        </TooltipWrapper>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ) : (
            /* Expanded Collapsible Accordion Mode (Radix Collapsible) */
            STAGE_SECTIONS.map((section) => {
              const SectionIcon = section.icon;
              const isOpen = openStages.includes(section.id);
              const stageActive = activeStageId === section.id;

              return (
                <Collapsible.Root
                  key={section.id}
                  open={isOpen}
                  onOpenChange={() => onToggleStage(section.id)}
                  className="rounded-lg"
                >
                  <Collapsible.Trigger
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
                      stageActive
                        ? 'text-[#f4f1ec]'
                        : section.planned
                          ? 'text-[#7c756b] hover:bg-[#181613] hover:text-[#b9b2a7]'
                          : 'text-[#b9b2a7] hover:bg-[#181613] hover:text-[#f4f1ec]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <SectionIcon
                        className={`h-3.5 w-3.5 shrink-0 ${
                          stageActive
                            ? 'text-[#e87a3d]'
                            : section.planned
                              ? 'text-[#615b52]'
                              : 'text-[#847d73]'
                        }`}
                      />
                      <span className="truncate">{section.title}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {section.planned && (
                        <span className="rounded border border-[#2d2923] bg-[#181613] px-1 py-0.5 text-[9px] font-medium uppercase tracking-wide text-[#7c756b]">
                          Soon
                        </span>
                      )}
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 text-[#6f685f]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-[#6f685f]" />
                      )}
                    </span>
                  </Collapsible.Trigger>

                  <Collapsible.Content className="mt-0.5 space-y-0.5 border-l border-[#26221d] pl-2.5 ml-3.5">
                    {section.items &&
                      section.items.map((item) => {
                        const Icon = item.icon;
                        const isActive = isNavItemActive(item, activeView);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleGo(item.path)}
                            aria-current={isActive ? 'page' : undefined}
                            className={`group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
                              isActive
                                ? 'bg-[#e87a3d]/15 font-medium text-[#f4f1ec] ring-1 ring-inset ring-[#e87a3d]/40'
                                : 'text-[#a59d91] hover:bg-[#1d1b18] hover:text-[#f4f1ec]'
                            }`}
                          >
                            <Icon
                              className={`h-3.5 w-3.5 shrink-0 ${
                                isActive
                                  ? 'text-[#e87a3d]'
                                  : 'text-[#736c63] group-hover:text-[#d8d1c7]'
                              }`}
                            />
                            <span className="min-w-0 flex-1 truncate">{item.label}</span>
                            {item.code && (
                              <span
                                className={`shrink-0 font-mono text-[9px] ${
                                  isActive ? 'text-[#e87a3d]' : 'text-[#666057]'
                                }`}
                              >
                                {item.code}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    {(section.placeholders || []).map((label) => (
                      <div
                        key={label}
                        aria-disabled="true"
                        className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-[11px] text-[#6a6359]"
                      >
                        <span className="truncate">{label}</span>
                      </div>
                    ))}
                  </Collapsible.Content>
                </Collapsible.Root>
              );
            })
          )}
        </div>
      </nav>

      {/* Utilities Footer */}
      <div className="shrink-0 space-y-1 border-t border-[#2b2722] p-2">
        <TooltipWrapper enabled={isCompact} label="Share Target">
          <button
            type="button"
            onClick={() => handleGo('/share?text=' + encodeURIComponent(''))}
            aria-current={activeView === 'share' ? 'page' : undefined}
            aria-label={isCompact ? 'Share Target' : undefined}
            className={`flex w-full items-center rounded-lg px-2.5 py-1.5 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
              isCompact ? 'justify-center px-0' : 'gap-2.5'
            } ${
              activeView === 'share'
                ? 'bg-[#e87a3d]/15 text-[#e87a3d]'
                : 'text-[#9d9589] hover:bg-[#1d1b18] hover:text-[#f4f1ec]'
            }`}
          >
            <Share2 className="h-3.5 w-3.5 shrink-0" />
            {!isCompact && <span className="truncate">Share Target</span>}
          </button>
        </TooltipWrapper>

        <TooltipWrapper enabled={isCompact} label="Tools & Health Diagnostics">
          <button
            type="button"
            onClick={() => {
              onToggleHealth();
              if (mobileMode && onCloseMobile) onCloseMobile();
            }}
            aria-expanded={healthOpen}
            aria-label={isCompact ? 'Tools and Health Diagnostics' : undefined}
            className={`flex w-full items-center rounded-lg px-2.5 py-1.5 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
              isCompact ? 'justify-center px-0' : 'gap-2.5'
            } ${
              healthOpen
                ? 'bg-[#e87a3d]/15 text-[#e87a3d]'
                : 'text-[#9d9589] hover:bg-[#1d1b18] hover:text-[#f4f1ec]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            {!isCompact && <span className="truncate">Tools &amp; Health</span>}
          </button>
        </TooltipWrapper>

        <TooltipWrapper enabled={isCompact} label="Recycle Bin">
          <button
            type="button"
            onClick={() => handleGo('/recycle-bin')}
            aria-current={activeView === 'recycle-bin' ? 'page' : undefined}
            aria-label={isCompact ? 'Recycle Bin' : undefined}
            className={`flex w-full items-center rounded-lg px-2.5 py-1.5 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
              isCompact ? 'justify-center px-0' : 'gap-2.5'
            } ${
              activeView === 'recycle-bin'
                ? 'bg-[#e87a3d]/15 text-[#e87a3d]'
                : 'text-[#9d9589] hover:bg-[#1d1b18] hover:text-[#f4f1ec]'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            {!isCompact && (
              <>
                <span className="min-w-0 flex-1 truncate text-left">Recycle Bin</span>
                {recycleBinCount > 0 && (
                  <span className="shrink-0 rounded bg-[#e87a3d]/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#f3a072] tabular-nums">
                    {recycleBinCount}
                  </span>
                )}
              </>
            )}
          </button>
        </TooltipWrapper>

        {!isCompact && (
          <div className="px-1 pt-1">
            <PWAInstallButton />
          </div>
        )}
      </div>
    </div>
  );
}

interface AppSidebarProps {
  activeView: AppViewKey;
  onNavigate: (to: string) => void;
  onToggleHealth: () => void;
  healthOpen: boolean;
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
  recycleBinCount?: number;
}

export function AppSidebar({
  activeView,
  onNavigate,
  onToggleHealth,
  healthOpen,
  mobileOpen,
  onMobileOpenChange,
  recycleBinCount = 0,
}: AppSidebarProps) {
  const [collapsed, setCollapsed] = useState<boolean>(loadInitialCollapsed);
  const [openStages, setOpenStages] = useState<string[]>(loadInitialOpenStages);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_KEY_COLLAPSED, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleStage = (stageId: string) => {
    setOpenStages((prev) => {
      const next = prev.includes(stageId) ? prev.filter((id) => id !== stageId) : [...prev, stageId];
      try {
        window.localStorage.setItem(STORAGE_KEY_OPEN_STAGES, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Auto-expand the stage containing the active route
  useEffect(() => {
    const activeStage = findStageForView(activeView);
    if (activeStage) {
      setOpenStages((prev) => (prev.includes(activeStage) ? prev : [...prev, activeStage]));
    }
  }, [activeView]);

  // Ctrl+B / Cmd+B shortcut toggles desktop sidebar collapse
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        const tag = (document.activeElement?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        e.preventDefault();
        toggleCollapsed();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <Tooltip.Provider delayDuration={180} skipDelayDuration={100}>
      {/* Desktop Sticky Collapsible Sidebar */}
      <aside
        aria-label="Sidebar navigation"
        className={`hidden shrink-0 border-r border-[#2b2722] bg-[#12110f] transition-[width] duration-200 ease-out lg:sticky lg:top-0 lg:block lg:h-screen ${
          collapsed ? 'w-[64px]' : 'w-[264px]'
        }`}
      >
        <SidebarInner
          activeView={activeView}
          collapsed={collapsed}
          onToggleCollapse={toggleCollapsed}
          onNavigate={onNavigate}
          onToggleHealth={onToggleHealth}
          healthOpen={healthOpen}
          openStages={openStages}
          onToggleStage={toggleStage}
          recycleBinCount={recycleBinCount}
        />
      </aside>

      {/* Mobile Slide-Over Accessible Drawer (Radix Dialog) */}
      <Dialog.Root open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] lg:hidden" />
          <Dialog.Content
            aria-label="Navigation menu"
            className="fixed inset-y-0 left-0 z-50 w-[min(86vw,288px)] border-r border-[#2b2722] bg-[#12110f] shadow-2xl focus:outline-none lg:hidden"
          >
            <Dialog.Title className="sr-only">Hikidashi Navigation</Dialog.Title>
            <Dialog.Description className="sr-only">
              Navigate between Overview, Capture, Knowledge Library, and Stage 1–6 modules.
            </Dialog.Description>
            <SidebarInner
              activeView={activeView}
              collapsed={false}
              onNavigate={onNavigate}
              onToggleHealth={onToggleHealth}
              healthOpen={healthOpen}
              openStages={openStages}
              onToggleStage={toggleStage}
              mobileMode
              onCloseMobile={() => onMobileOpenChange(false)}
              recycleBinCount={recycleBinCount}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </Tooltip.Provider>
  );
}
