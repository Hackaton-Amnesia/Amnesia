'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { DEPTS, STATE_LABELS, STATES, deptLabel } from '@/lib/constants';
import type { StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

const ALL = 'all';
const ON = 'data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';

export interface GraphFilterValue {
  state: StateId | null;
  deptId: string | null;
}

/** État (Tous / CA / TX / WI) + rayon (dept_id) filters for the flow graph. */
export function GraphFilters({
  value,
  onChange,
  className,
}: {
  value: GraphFilterValue;
  onChange: (value: GraphFilterValue) => void;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-3', className)}>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={0}
        value={value.state ?? ALL}
        onValueChange={(v) => {
          if (!v) return; // radix allows deselecting: keep the current value
          onChange({ ...value, state: v === ALL ? null : (v as StateId) });
        }}
        aria-label="Filtrer par État"
      >
        <ToggleGroupItem value={ALL} className={cn('px-3', ON)}>
          Tous
        </ToggleGroupItem>
        {STATES.map((s) => (
          <ToggleGroupItem key={s} value={s} className={cn('px-3', ON)} title={STATE_LABELS[s]}>
            {s}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Select
        value={value.deptId ?? ALL}
        onValueChange={(v) => onChange({ ...value, deptId: v === ALL ? null : v })}
      >
        <SelectTrigger className="min-w-44" aria-label="Filtrer par rayon">
          <SelectValue placeholder="Rayon" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Tous les rayons</SelectItem>
          {DEPTS.map((d) => (
            <SelectItem key={d} value={d}>
              {deptLabel(d)} <span className="num text-xs text-muted-foreground">({d})</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
