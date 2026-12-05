import { CircleAlertIcon, CircleCheckIcon, CircleHelpIcon } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import {
  ACTION_STATUS_LABELS,
  RELIABILITY_LABELS,
  RUN_STATUS_LABELS,
  STATE_LABELS,
} from '@/lib/constants';
import type { ActionStatus, Reliability, RunStatus, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

import { Term, type TermId } from './term';

const RELIABILITY_TERM: Record<Reliability, TermId> = {
  reliable: 'fiable',
  watch: 'a_surveiller',
  unreliable: 'pas_fiable',
};
const RELIABILITY_DOT: Record<Reliability, string> = {
  reliable: 'bg-reliable',
  watch: 'bg-watch',
  unreliable: 'bg-unreliable',
};

const RELIABILITY_CLASSES: Record<Reliability, string> = {
  reliable: 'border-reliable/30 bg-reliable/10 text-reliable',
  watch: 'border-watch/30 bg-watch/10 text-watch',
  unreliable: 'border-unreliable/30 bg-unreliable/10 text-unreliable',
};
const RELIABILITY_ICONS = {
  reliable: CircleCheckIcon,
  watch: CircleHelpIcon,
  unreliable: CircleAlertIcon,
} as const;

/**
 * "fiable" / "à surveiller" / "pas fiable", with its definition on hover.
 * `variant="quiet"`: a colored dot + text (red text only when « pas fiable ») — use it in tables
 * and lists so rows don't turn into rows of colored pills.
 */
export function ReliabilityBadge({
  reliability,
  variant = 'badge',
  explain = true,
  className,
}: {
  reliability: Reliability;
  variant?: 'badge' | 'quiet';
  /** Hover card with the definition (default true). */
  explain?: boolean;
  className?: string;
}) {
  const label = RELIABILITY_LABELS[reliability];
  if (variant === 'quiet') {
    const content = (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 text-sm whitespace-nowrap',
          reliability === 'unreliable' ? 'font-medium text-unreliable' : 'text-muted-foreground',
          className,
        )}
      >
        <span
          className={cn('size-2 shrink-0 rounded-full', RELIABILITY_DOT[reliability])}
          aria-hidden
        />
        {explain ? <Term id={RELIABILITY_TERM[reliability]}>{label}</Term> : label}
      </span>
    );
    return content;
  }
  const Icon = RELIABILITY_ICONS[reliability];
  return (
    <Badge variant="outline" className={cn(RELIABILITY_CLASSES[reliability], className)}>
      <Icon />
      {explain ? (
        <Term id={RELIABILITY_TERM[reliability]} className="no-underline">
          {label}
        </Term>
      ) : (
        label
      )}
    </Badge>
  );
}

const RUN_STATUS_CLASSES: Record<RunStatus, string> = {
  forecasting: 'bg-muted text-foreground',
  state_planning: 'bg-muted text-foreground',
  supervising: 'bg-muted text-foreground',
  awaiting_state_approval: 'bg-primary text-primary-foreground',
  awaiting_supervisor_approval: 'bg-primary text-primary-foreground',
  done: 'bg-reliable/15 text-reliable',
  failed: 'bg-unreliable/15 text-unreliable',
};

/** Run status in French; pulses while the backend works. */
export function StatusBadge({ status, className }: { status: RunStatus; className?: string }) {
  const working =
    status === 'forecasting' || status === 'state_planning' || status === 'supervising';
  return (
    <Badge className={cn(RUN_STATUS_CLASSES[status], className)}>
      {working && <span className="size-1.5 animate-pulse rounded-full bg-current" />}
      {RUN_STATUS_LABELS[status]}
    </Badge>
  );
}

const ACTION_STATUS_CLASSES: Record<ActionStatus, string> = {
  pending: 'border-primary/30 bg-primary/10 text-primary',
  approved: 'border-reliable/30 bg-reliable/10 text-reliable',
  rejected: 'border-unreliable/30 bg-unreliable/10 text-unreliable',
  executed_sandbox: 'border-reliable bg-reliable text-white',
  superseded: 'border-dashed border-muted-foreground/40 bg-muted text-muted-foreground',
};

const ACTION_STATUS_DOT: Record<ActionStatus, string> = {
  pending: 'bg-primary',
  approved: 'bg-reliable',
  rejected: 'bg-unreliable',
  executed_sandbox: 'bg-reliable',
  superseded: 'bg-muted-foreground/50',
};

/**
 * En attente / Approuvée / Refusée / Exécutée (bac à sable).
 * `variant="quiet"`: dot + muted text (violet text only for « En attente » = action needed).
 */
export function ActionStatusBadge({
  status,
  variant = 'badge',
  className,
}: {
  status: ActionStatus;
  variant?: 'badge' | 'quiet';
  className?: string;
}) {
  if (variant === 'quiet') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 text-sm whitespace-nowrap',
          status === 'pending' ? 'font-medium text-primary' : 'text-muted-foreground',
          className,
        )}
      >
        <span
          className={cn('size-2 shrink-0 rounded-full', ACTION_STATUS_DOT[status])}
          aria-hidden
        />
        {ACTION_STATUS_LABELS[status]}
      </span>
    );
  }
  return (
    <Badge variant="outline" className={cn(ACTION_STATUS_CLASSES[status], className)}>
      {ACTION_STATUS_LABELS[status]}
    </Badge>
  );
}

const STATE_CLASSES: Record<StateId, string> = {
  CA: 'border-state-ca/30 bg-state-ca/10 text-state-ca',
  TX: 'border-state-tx/30 bg-state-tx/10 text-state-tx',
  WI: 'border-state-wi/30 bg-state-wi/10 text-state-wi',
};

const STATE_DOT: Record<StateId, string> = {
  CA: 'bg-state-ca',
  TX: 'bg-state-tx',
  WI: 'bg-state-wi',
};

/**
 * State chip in the state's color. `full` shows "Texas" instead of "TX".
 * `variant="quiet"`: small colored dot + muted text (the default for headers and lists).
 */
export function StateBadge({
  state,
  full = false,
  variant = 'badge',
  className,
}: {
  state: StateId;
  full?: boolean;
  variant?: 'badge' | 'quiet';
  className?: string;
}) {
  if (variant === 'quiet') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground',
          className,
        )}
      >
        <span className={cn('size-2 shrink-0 rounded-full', STATE_DOT[state])} aria-hidden />
        {full ? STATE_LABELS[state] : state}
      </span>
    );
  }
  return (
    <Badge variant="outline" className={cn(STATE_CLASSES[state], className)}>
      {full ? STATE_LABELS[state] : state}
    </Badge>
  );
}
