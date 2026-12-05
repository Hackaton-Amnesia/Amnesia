// KPI tiles (progressive disclosure): the number + its label + one short line are visible;
// the explanation and secondary details live in a hover card on the ⓘ next to the label.
import type { ReactNode } from 'react';

import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

import { GLOSSARY, Term, TermHelp, type TermId } from './term';

export interface Kpi {
  label: string;
  value: ReactNode;
  /** Glossary term: the label gets a dotted underline + definition on hover. */
  term?: TermId;
  /** Small element top-right (e.g. a ReliabilityBadge). */
  badge?: ReactNode;
  /** One short visible line under the value. */
  hint?: ReactNode;
  /** Tone of the hint line (only when it carries meaning). */
  tone?: 'good' | 'warn' | 'bad';
  /** Secondary details, shown in the ⓘ hover card (not on the card itself). */
  sub?: ReactNode;
  /** Explanation shown in the ⓘ hover card (defaults to the glossary entry of `term`). */
  help?: ReactNode;
}

const TONE: Record<NonNullable<Kpi['tone']>, string> = {
  good: 'text-reliable',
  warn: 'text-watch',
  bad: 'text-unreliable',
};

export function KpiCards({ items, className }: { items: Kpi[]; className?: string }) {
  return (
    <div
      className={cn('grid grid-cols-1 gap-4 @xl/main:grid-cols-2 @5xl/main:grid-cols-4', className)}
    >
      {items.map((k) => {
        const hasDetails = !!(k.sub || k.help);
        return (
          <Card key={k.label} size="sm" className="@container/card gap-1 px-5 py-4">
            <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
              {k.term ? <Term id={k.term}>{k.label}</Term> : <span>{k.label}</span>}
              {hasDetails && (
                <TermHelp label={`Détails : ${k.label}`}>
                  <div className="flex flex-col gap-2 text-sm">
                    <span className="font-semibold">{k.label}</span>
                    {k.help ? (
                      <div className="leading-relaxed text-muted-foreground">{k.help}</div>
                    ) : (
                      k.term && (
                        <p className="leading-relaxed text-muted-foreground">
                          {GLOSSARY[k.term].body}
                        </p>
                      )
                    )}
                    {k.sub && <div className="num border-t pt-2 text-foreground">{k.sub}</div>}
                  </div>
                </TermHelp>
              )}
              {k.badge && <span className="ml-auto">{k.badge}</span>}
            </div>
            <div className="num text-3xl leading-tight font-semibold tracking-tight">{k.value}</div>
            {k.hint && (
              <div className={cn('text-sm', k.tone ? TONE[k.tone] : 'text-muted-foreground')}>
                {k.hint}
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}
