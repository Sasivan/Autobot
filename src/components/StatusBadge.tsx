import React from 'react';
import { AlertCircle, CheckCircle2, Loader2, PackageX, VideoOff } from 'lucide-react';
import { STAGE_META, type ProcessingStage } from '../types';

export const StatusBadge: React.FC<{ stage: ProcessingStage }> = ({ stage }) => {
  const meta = STAGE_META[stage] ?? STAGE_META.queued;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium ${meta.color}`}
    >
      {meta.busy ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : stage === 'completed' ? (
        <CheckCircle2 className="h-3 w-3" />
      ) : stage === 'media_unavailable' ? (
        <VideoOff className="h-3 w-3" />
      ) : stage === 'dependency_unavailable' ? (
        <PackageX className="h-3 w-3" />
      ) : (
        <AlertCircle className="h-3 w-3" />
      )}
      {meta.label}
    </span>
  );
};
