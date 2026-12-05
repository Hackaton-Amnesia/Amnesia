'use client';

import { BotIcon, CheckIcon, UserCheckIcon } from 'lucide-react';
import { Fragment } from 'react';

import { RUN_STATUS_LABELS } from '@/lib/constants';
import type { RunStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

const STEPS: { status: RunStatus; label: string; human: boolean }[] = [
  { status: 'forecasting', label: 'Prévision', human: false },
  { status: 'state_planning', label: 'Agents d’État', human: false },
  { status: 'awaiting_state_approval', label: 'Validation des transferts', human: true },
  { status: 'supervising', label: 'Superviseur', human: false },
  { status: 'awaiting_supervisor_approval', label: 'Validation des commandes', human: true },
  { status: 'done', label: 'Terminée', human: false },
];

/** forecasting → … → done, current step highlighted; human stops marked. */
export function RunStepper({ status, className }: { status: RunStatus | undefined; className?: string }) {
  const current = status ? STEPS.findIndex((s) => s.status === status) : -1;
  return (
    <ol
      className={cn('flex w-full flex-wrap items-center gap-y-2', className)}
      aria-label="Étapes de l’exécution"
    >
      {STEPS.map((s, i) => {
        const done = i < current || status === 'done';
        const active = i === current && status !== 'done';
        const working = active && !s.human;
        return (
          <Fragment key={s.status}>
            {i > 0 && (
              <li
                aria-hidden
                className={cn('mx-1 h-0.5 min-w-3 flex-1', i <= current ? 'bg-primary' : 'bg-border')}
              />
            )}
            <li
              className={cn(
                'flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap',
                done && 'border-primary/30 bg-primary/10 text-primary',
                active && 'border-primary bg-primary text-primary-foreground shadow-sm',
                !done && !active && 'text-muted-foreground',
              )}
              aria-current={active ? 'step' : undefined}
              title={RUN_STATUS_LABELS[s.status]}
            >
              {done ? (
                <CheckIcon className="size-3.5" />
              ) : s.human ? (
                <UserCheckIcon className="size-3.5" />
              ) : (
                <BotIcon className={cn('size-3.5', working && 'animate-pulse')} />
              )}
              {s.label}
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}
