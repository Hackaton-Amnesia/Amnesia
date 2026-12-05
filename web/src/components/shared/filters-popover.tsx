'use client';

// A single « Filtres » button with a count chip; the filter groups live in a popover.
// Replaces rows of selects / toggle groups. Each group is a single choice shown as chips.

import { CheckIcon, ListFilterIcon, RotateCcwIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface FilterOption {
  value: string;
  label: ReactNode;
  /** Optional muted hint after the label (e.g. a count or an id). */
  hint?: ReactNode;
}

export interface FilterGroup {
  id: string;
  label: ReactNode;
  value: string;
  /** Value meaning « no filter » (default 'all'). */
  defaultValue?: string;
  options: FilterOption[];
  onChange: (value: string) => void;
}

/** Number of groups whose value differs from their default. */
export function activeFilterCount(groups: FilterGroup[]): number {
  return groups.filter((g) => g.value !== (g.defaultValue ?? 'all')).length;
}

export function FiltersPopover({
  groups,
  onReset,
  label = 'Filtres',
  align = 'end',
  size = 'sm',
  className,
  contentClassName,
}: {
  groups: FilterGroup[];
  /** Resets every group (defaults to calling each group's onChange(defaultValue)). */
  onReset?: () => void;
  label?: string;
  align?: 'start' | 'center' | 'end';
  size?: 'sm' | 'default';
  className?: string;
  /** e.g. 'z-[1100]' above a Leaflet map. */
  contentClassName?: string;
}) {
  const count = activeFilterCount(groups);
  const reset = () => {
    if (onReset) onReset();
    else groups.forEach((g) => g.onChange(g.defaultValue ?? 'all'));
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size={size}
          className={cn(count > 0 && 'border-primary/40 text-primary', className)}
        >
          <ListFilterIcon />
          {label}
          {count > 0 && (
            <span className="num ml-0.5 inline-flex size-5 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
              {count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} className={cn('w-80 gap-4 p-4', contentClassName)}>
        {groups.map((g) => (
          <fieldset key={g.id} className="flex flex-col gap-2">
            <legend className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {g.label}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {g.options.map((o) => {
                const on = o.value === g.value;
                return (
                  <button
                    key={o.value}
                    type="button"
                    aria-pressed={on}
                    onClick={() => g.onChange(o.value)}
                    className={cn(
                      'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                      on
                        ? 'border-primary bg-primary/10 font-medium text-primary'
                        : 'border-border bg-background text-foreground hover:bg-muted',
                    )}
                  >
                    {on && <CheckIcon className="size-3.5" />}
                    {o.label}
                    {o.hint && <span className="text-xs text-muted-foreground">{o.hint}</span>}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
        {count > 0 && (
          <Button variant="ghost" size="sm" className="self-start" onClick={reset}>
            <RotateCcwIcon />
            Tout réinitialiser
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
