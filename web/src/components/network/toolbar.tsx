'use client';

// Filters (agent, kind, status, state, item search, pending only) and the replay bar.

import { EyeIcon, PauseIcon, PlayIcon, RotateCcwIcon, SearchIcon, XIcon } from 'lucide-react';

import { agentLabel } from '@/components/agents/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Toggle } from '@/components/ui/toggle';
import { ACTION_STATUS_LABELS, STATE_LABELS, STATES } from '@/lib/constants';
import type { ActionKind, ActionStatus, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

import { AgentBadge } from './inspector';
import { DEFAULT_FILTERS, filtersActive, type Filters, type ReplayEvent } from './model';

function FilterSelect<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={(v) => onChange(v as T)}>
        <SelectTrigger className="h-9 min-w-36 text-sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

export function FilterBar({
  filters,
  onChange,
  agents,
  counts,
}: {
  filters: Filters;
  onChange: (f: Filters) => void;
  agents: string[];
  counts: { shown: number; total: number };
}) {
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => onChange({ ...filters, [k]: v });
  return (
    <div className="flex flex-wrap items-end gap-3">
      <FilterSelect
        label="Agent"
        value={filters.agent}
        onChange={(v) => set('agent', v)}
        options={[
          { value: 'all', label: 'Tous les agents' },
          ...agents.map((a) => ({ value: a, label: agentLabel(a) })),
        ]}
      />
      <FilterSelect<ActionKind | 'all'>
        label="Type"
        value={filters.kind}
        onChange={(v) => set('kind', v)}
        options={[
          { value: 'all', label: 'Tous les types' },
          { value: 'transfer', label: 'Transferts' },
          { value: 'order', label: 'Commandes' },
        ]}
      />
      <FilterSelect<ActionStatus | 'all'>
        label="Statut"
        value={filters.status}
        onChange={(v) => set('status', v)}
        options={[
          { value: 'all', label: 'Tous les statuts' },
          ...(['pending', 'approved', 'rejected', 'executed_sandbox', 'superseded'] as const).map(
            (s) => ({
              value: s,
              label: ACTION_STATUS_LABELS[s],
            }),
          ),
        ]}
      />
      <FilterSelect<StateId | 'all'>
        label="État"
        value={filters.state}
        onChange={(v) => set('state', v)}
        options={[
          { value: 'all', label: 'Tous les États' },
          ...STATES.map((s) => ({ value: s, label: STATE_LABELS[s] })),
        ]}
      />
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">Produit</span>
        <span className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={filters.search}
            onChange={(e) => set('search', e.target.value)}
            placeholder="Produit ou id, ex. Désodorisant, HOUSEHOLD_1"
            className="h-9 w-56 pl-8 font-mono text-sm"
          />
        </span>
      </label>
      <Toggle
        pressed={filters.pendingOnly}
        onPressedChange={(p) => set('pendingOnly', p)}
        variant="outline"
        className="h-9 data-[state=on]:border-primary data-[state=on]:bg-primary/10 data-[state=on]:text-primary"
      >
        <span className="size-2.5 rounded-full bg-primary" />
        Seulement en attente
      </Toggle>
      {filtersActive(filters) && (
        <Button variant="ghost" size="sm" className="h-9" onClick={() => onChange(DEFAULT_FILTERS)}>
          <XIcon /> Réinitialiser
        </Button>
      )}
      <span className="num ml-auto self-center text-sm text-muted-foreground">
        {counts.shown} / {counts.total} décision{counts.total > 1 ? 's' : ''} affichée
        {counts.shown > 1 ? 's' : ''}
      </span>
    </div>
  );
}

export function ReplayBar({
  events,
  step,
  playing,
  onStart,
  onPause,
  onResume,
  onSeek,
  onShowAll,
}: {
  events: ReplayEvent[];
  step: number | null;
  playing: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onSeek: (step: number) => void;
  onShowAll: () => void;
}) {
  const total = events.length;
  const active = step !== null;
  const value = step ?? total;
  const last = active && value > 0 ? events[value - 1] : null;
  const done = active && value >= total;
  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-lg border p-3 transition-colors',
        active ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/30' : 'bg-card',
      )}
    >
      <div className="flex flex-wrap items-center gap-3">
        {!active || done ? (
          <Button onClick={onStart} disabled={!total} size="lg">
            {done ? <RotateCcwIcon /> : <PlayIcon />} Rejouer l’exécution
          </Button>
        ) : playing ? (
          <Button onClick={onPause} size="lg" variant="outline">
            <PauseIcon /> Pause
          </Button>
        ) : (
          <Button onClick={onResume} size="lg">
            <PlayIcon /> Reprendre
          </Button>
        )}
        <input
          type="range"
          min={0}
          max={total}
          value={value}
          onChange={(e) => onSeek(Number(e.target.value))}
          disabled={!total}
          aria-label="Étape de l’exécution"
          className="h-2 min-w-48 flex-1 cursor-pointer accent-amber-500"
        />
        <span className="num w-28 text-right text-sm font-semibold">
          Étape {value} / {total}
        </span>
        {active && (
          <Button variant="ghost" size="sm" onClick={onShowAll}>
            <EyeIcon /> Tout afficher
          </Button>
        )}
      </div>
      {active && (
        <div className="flex min-h-8 items-center gap-2 text-lg font-semibold">
          {last &&
            last.actor !== 'human' &&
            last.actor !== 'sandbox' &&
            last.actor !== 'forecast_chain' && <AgentBadge agent={last.actor} />}
          <span>
            {done
              ? 'Fin de l’exécution : toutes les décisions sont affichées.'
              : last
                ? last.text
                : 'Début : rien n’a encore été décidé. Lancez la lecture ou déplacez le curseur.'}
          </span>
        </div>
      )}
    </div>
  );
}
