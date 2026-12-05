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

/** "fiable" / "à surveiller" / "pas fiable" */
export function ReliabilityBadge({
  reliability,
  className,
}: {
  reliability: Reliability;
  className?: string;
}) {
  const Icon = RELIABILITY_ICONS[reliability];
  return (
    <Badge variant="outline" className={cn(RELIABILITY_CLASSES[reliability], className)}>
      <Icon />
      {RELIABILITY_LABELS[reliability]}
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
  const working = status === 'forecasting' || status === 'state_planning' || status === 'supervising';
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
};

/** En attente / Approuvée / Refusée / Exécutée (bac à sable) */
export function ActionStatusBadge({
  status,
  className,
}: {
  status: ActionStatus;
  className?: string;
}) {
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

/** State chip in the state's color. `full` shows "Texas" instead of "TX". */
export function StateBadge({
  state,
  full = false,
  className,
}: {
  state: StateId;
  full?: boolean;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={cn(STATE_CLASSES[state], className)}>
      {full ? STATE_LABELS[state] : state}
    </Badge>
  );
}
