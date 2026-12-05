'use client';

import { ArrowRightIcon, SparklesIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import type { Action } from '@/lib/types';
import { cn } from '@/lib/utils';

import { revisionDiff } from './steering-utils';

/** Inline mini card of a revised proposal: before → after (quantity, source, destination, kind). */
export function RevisionCard({
  before,
  after,
  onOpen,
  className,
}: {
  before: Action | undefined;
  after: Action | undefined;
  onOpen?: (actionId: string) => void;
  className?: string;
}) {
  if (!after) return null;
  const rows = before ? revisionDiff(before, after) : [];
  return (
    <div className={cn('rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm', className)}>
      <div className="mb-2 flex items-center gap-1.5 font-medium text-primary">
        <SparklesIcon className="size-4" aria-hidden />
        Proposition révisée <span className="font-mono text-xs">{after.action_id}</span>
        <span className="ml-auto text-xs font-normal text-muted-foreground">en attente de validation</span>
      </div>
      {rows.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          {rows.map((r) => (
            <div key={r.label} className="contents">
              <dt className="text-muted-foreground">{r.label}</dt>
              <dd className={cn('num flex flex-wrap items-center gap-1.5', !r.changed && 'text-muted-foreground')}>
                {r.changed ? (
                  <>
                    <span className="line-through opacity-60">{r.before}</span>
                    <ArrowRightIcon className="size-3.5 shrink-0" aria-hidden />
                    <span className="font-semibold text-foreground">{r.after}</span>
                  </>
                ) : (
                  <span>{r.after}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {onOpen && (
        <Button size="sm" className="mt-3" onClick={() => onOpen(after.action_id)}>
          Voir la nouvelle décision
          <ArrowRightIcon />
        </Button>
      )}
    </div>
  );
}
