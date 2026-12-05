// One page header pattern everywhere: title (+ quiet meta) + one plain-French sentence saying what
// the page is for + at most one primary action (and optional secondary controls).

import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export function PageHeader({
  title,
  description,
  meta,
  actions,
  children,
  className,
}: {
  /** Page title (h1). */
  title: ReactNode;
  /** One sentence: what this page is for. */
  description?: ReactNode;
  /** Quiet inline info next to the title (state name, id…), muted text — not badges. */
  meta?: ReactNode;
  /** Right side: one primary action, optionally preceded by secondary controls. */
  actions?: ReactNode;
  /** Optional row under the description (e.g. a compact stepper). */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-balance md:text-[1.75rem]">
              {title}
            </h1>
            {meta && <span className="text-base text-muted-foreground">{meta}</span>}
          </div>
          {description && (
            <p className="max-w-3xl text-[0.9375rem] text-pretty text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

/** Section title inside a page (lighter than a card title): h2 + optional sentence + actions. */
export function SectionHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-end justify-between gap-3', className)}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {description && <p className="text-[0.9375rem] text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
