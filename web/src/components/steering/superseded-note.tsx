'use client';

import { ArrowRightIcon, HistoryIcon, ReplaceIcon } from 'lucide-react';

import { useRunContext } from '@/components/providers/run-context';
import type { Action } from '@/lib/types';
import { cn } from '@/lib/utils';

import { revisionAuthor } from './steering-utils';

/**
 * Lineage of a steered action. On a superseded action: « Remplacée par la proposition révisée → ».
 * On a revised action: « Révision de … à la demande de Maria : “…” ». Renders nothing otherwise.
 */
export function SupersededNote({
  action,
  onOpen,
  className,
}: {
  action: Action;
  /** Opens another action (the replacement or the original). Without it the ids are plain text. */
  onOpen?: (actionId: string) => void;
  className?: string;
}) {
  const { run } = useRunContext();
  const link = (id: string) =>
    onOpen ? (
      <button
        type="button"
        onClick={() => onOpen(id)}
        className="inline-flex items-center gap-1 font-mono text-xs font-medium text-primary underline-offset-2 hover:underline"
      >
        {id}
        <ArrowRightIcon className="size-3" aria-hidden />
      </button>
    ) : (
      <span className="font-mono text-xs">{id}</span>
    );

  if (action.status === 'superseded') {
    return (
      <div
        className={cn(
          'flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed bg-muted/40 px-3 py-2 text-sm text-muted-foreground',
          className,
        )}
      >
        <ReplaceIcon className="size-4 shrink-0" aria-hidden />
        <span>Remplacée par la proposition révisée</span>
        {action.superseded_by ? link(action.superseded_by) : <span>(révision en cours)</span>}
        {action.decided_by && <span className="text-xs">· à la demande de {action.decided_by}</span>}
      </div>
    );
  }

  if (action.supersedes) {
    const old = run?.actions.find((a) => a.action_id === action.supersedes);
    const by = old?.decided_by ?? revisionAuthor(action) ?? 'un responsable';
    return (
      <div className={cn('flex flex-wrap items-center gap-1.5 rounded-lg border bg-primary/5 px-3 py-2 text-sm', className)}>
        <HistoryIcon className="size-4 shrink-0 text-primary" aria-hidden />
        <span>Révision de</span>
        {link(action.supersedes)}
        <span>
          à la demande de {by}
          {action.instruction ? (
            <>
              {' '}
              : <q className="italic">{action.instruction}</q>
            </>
          ) : null}
        </span>
      </div>
    );
  }
  return null;
}
