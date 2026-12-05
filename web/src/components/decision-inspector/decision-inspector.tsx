'use client';

// DECISION INSPECTOR — one agent decision, fully explainable in 10 seconds on a projector.
// Public API (imported by the map and graph views, keep stable):
//   DecisionInspector({ actionId, onClose, variant }), AgentBadge, useDecisionStory, DecisionStory.

import {
  ActivityIcon,
  BellRingIcon,
  BotIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  ExternalLinkIcon,
  HelpCircleIcon,
  Loader2Icon,
  SendIcon,
  SparklesIcon,
  TriangleAlertIcon,
  UserCheckIcon,
  WrenchIcon,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { formatDuration, formatTokens } from '@/components/agents/format';
import { FanChart } from '@/components/charts/fan-chart';
import { ActionStatusBadge, ReliabilityBadge } from '@/components/shared/badges';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useForecast } from '@/hooks/queries';
import type { Action, Run } from '@/lib/types';
import { cn } from '@/lib/utils';

import { AgentBadge } from './agent-badge';
import { HumanDecisionBlock } from './human-decision';
import { SteerBox, SupersededNote } from '@/components/steering';
import type { Alternative, DecisionStory, PolicyCheck, StoryStep, StoryStepKind } from './types';
import { useDecisionStoryState } from './use-decision-story';

const AGENTS_STUB_NOTE =
  'Raisonnement de démonstration : les agents réels ne sont pas encore branchés';
const FORECAST_STUB_NOTE =
  'Prévision de démonstration : la chaîne de prévision réelle n’est pas encore branchée';

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function DecisionInspector(props: {
  actionId: string | null;
  onClose: () => void;
  variant?: 'sheet' | 'panel';
}) {
  const { actionId, onClose, variant = 'sheet' } = props;

  if (variant === 'panel') {
    if (!actionId) return null;
    return (
      <section
        aria-label="Inspecteur de décision"
        className="relative flex max-h-full flex-col overflow-y-auto rounded-xl border bg-card text-card-foreground shadow-sm"
      >
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-3 right-3 z-10"
          onClick={onClose}
          aria-label="Fermer l’inspecteur"
        >
          <XIcon />
        </Button>
        <InspectorContent key={actionId} actionId={actionId} variant="panel" />
      </section>
    );
  }

  return (
    <Sheet open={actionId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto data-[side=right]:sm:max-w-3xl"
      >
        {actionId && <InspectorContent key={actionId} actionId={actionId} variant="sheet" />}
      </SheetContent>
    </Sheet>
  );
}

function InspectorContent({ actionId, variant }: { actionId: string; variant: 'sheet' | 'panel' }) {
  const { story, run, isLoading, error, notFound } = useDecisionStoryState(actionId);

  const a11y = (title: string, desc: string) =>
    variant === 'sheet' ? (
      <>
        <SheetTitle className="sr-only">{title}</SheetTitle>
        <SheetDescription className="sr-only">{desc}</SheetDescription>
      </>
    ) : null;

  if (story && run) {
    return (
      <>
        {a11y(
          story.headline,
          'Pourquoi l’agent propose cette action, les règles vérifiées et la décision humaine.',
        )}
        <InspectorBody story={story} run={run} variant={variant} />
      </>
    );
  }
  return (
    <div className="flex flex-col gap-4 p-5 pr-14">
      {a11y('Inspecteur de décision', 'Chargement de la décision.')}
      <h2 className="text-xl font-semibold">Inspecteur de décision</h2>
      {isLoading ? (
        <LoadingState label="Chargement de la décision…" rows={4} />
      ) : error && !run ? (
        <ErrorState title="Impossible de charger l’exécution" error={error} />
      ) : notFound ? (
        <EmptyState
          title="Décision introuvable"
          description={`L’action ${actionId} n’existe pas dans l’exécution en cours.`}
        />
      ) : (
        <LoadingState label="Chargement de la décision…" rows={4} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Body: header, key facts, decision, steering always visible; everything else under « Détails ».
// ---------------------------------------------------------------------------

const AGENT_KINDS: StoryStepKind[] = ['generation', 'tool', 'proposal'];
const kTokens = new Intl.NumberFormat('fr-FR', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function plural(n: number, word: string): string {
  return `${n} ${word}${n > 1 ? 's' : ''}`;
}

function checksSummary(checks: PolicyCheck[]): ReactNode {
  const pass = checks.filter((c) => c.status === 'pass').length;
  const fails = checks.filter((c) => c.status === 'fail');
  const warns = checks.filter((c) => c.status === 'warn').length;
  const unknown = checks.filter((c) => c.status === 'unknown').length;
  return (
    <>
      <span className="text-reliable">
        {pass}/{checks.length} ✓
      </span>
      {fails.length > 0 && (
        <span className="text-unreliable">✗ {fails.map((c) => c.label).join(', ')}</span>
      )}
      {warns > 0 && <span className="text-watch">⚠ {warns} à surveiller</span>}
      {unknown > 0 && <span>{plural(unknown, 'inconnue')}</span>}
    </>
  );
}

function InspectorBody({
  story,
  run,
}: {
  story: DecisionStory;
  run: Run;
  variant?: 'sheet' | 'panel';
}) {
  const { action } = story;
  const p = action.payload;
  const agentsStub = run.stages?.agents === 'stub';
  const forecastStub = run.stages?.forecast === 'stub';
  const days = story.stockoutDays;

  const step = (kind: StoryStepKind) => story.steps.find((s) => s.kind === kind);
  const signal = step('signal');
  const forecast = step('forecast');
  const backtest = step('backtest');
  const agentSteps = story.steps.filter((s) => AGENT_KINDS.includes(s.kind));
  const latency = agentSteps
    .filter((s) => s.kind !== 'proposal')
    .reduce((t, s) => t + (s.latencyMs ?? 0), 0);
  const tokens = agentSteps.reduce((t, s) => t + (s.tokensIn ?? 0) + (s.tokensOut ?? 0), 0);
  const reasoningSummary = [
    plural(agentSteps.length, 'étape'),
    latency > 0 && formatDuration(latency),
    tokens > 0 && `${kTokens.format(tokens / 1000)} k jetons`,
  ]
    .filter(Boolean)
    .join(' · ');
  const forecastFacts = [...(forecast?.facts ?? []), ...(backtest?.facts ?? [])];
  const alts = story.alternatives.length;

  return (
    <div className="flex flex-col gap-4 p-5 text-sm leading-relaxed">
      {/* 1. Header: one short line + quiet meta chips; full labels and ids on hover */}
      <header className="flex flex-col gap-1.5 pr-10">
        <h2
          className="num text-lg leading-snug font-semibold text-balance"
          title={`${story.headline}\naction ${action.action_id}`}
        >
          {story.shortHeadline}
        </h2>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <ReliabilityBadge reliability={p.reliability} variant="quiet" className="text-xs" />
          <ActionStatusBadge status={action.status} variant="quiet" className="text-xs" />
          <AgentBadge agent={story.agent} />
        </div>
        {run.error && <StubNote tone="error">{run.error}</StubNote>}
        <SupersededNote action={action} />
      </header>

      {/* 2. Key facts */}
      {(story.keyFacts.length > 0 || days !== null) && (
        <div className="flex flex-col gap-2">
          {story.keyFacts.length > 0 && (
            <dl className="grid grid-cols-3 gap-3">
              {story.keyFacts.map((f) => (
                <div key={f.label} className="flex min-w-0 flex-col">
                  <dt className="truncate text-xs text-muted-foreground" title={f.label}>
                    {f.label}
                  </dt>
                  <dd
                    className={cn(
                      'num text-lg leading-tight font-semibold',
                      f.tone && TONE[f.tone],
                    )}
                  >
                    {f.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {days !== null && action.kind === 'transfer' && (
            <p className="inline-flex items-center gap-1.5 font-medium text-unreliable">
              <BellRingIcon className="size-4" aria-hidden />
              Rupture dans {plural(days, 'jour')}
            </p>
          )}
        </div>
      )}

      {/* 2 bis. Timestral forecast, always visible */}
      <section className="flex flex-col gap-1" aria-label="Prévision Timestral">
        <h3 className="text-xs font-medium text-muted-foreground">
          Prévision Timestral : historique, médiane et fourchette q10–q90, zone de backtest
        </h3>
        {forecastStub && <StubNote>{FORECAST_STUB_NOTE}</StubNote>}
        <MiniForecast
          runId={run.run_id}
          seriesId={forecast?.seriesId}
          status={forecast?.status ?? 'missing'}
        />
      </section>

      {/* 3. Human decision */}
      <HumanDecisionBlock
        key={action.status}
        action={action}
        run={run}
        humanDecision={story.humanDecision}
      />

      {/* 4. Talk to the agent */}
      <section className="flex flex-col gap-1.5" aria-label="Parler à l’agent">
        <h3 className="text-xs font-medium text-muted-foreground">Parler à l’agent</h3>
        <SteerBox actionId={action.action_id} />
      </section>

      {/* 5. Details, collapsed */}
      <Accordion type="multiple" className="border-t">
        <DetailItem
          value="forecast"
          title="Prévision et backtest"
          summary={story.metrics ?? backtest?.title}
        >
          {forecastFacts.length > 0 && (
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              {forecastFacts.map((f) => (
                <div key={f.label} className="flex flex-col">
                  <span className={cn('num text-base font-semibold', f.tone && TONE[f.tone])}>
                    {f.value}
                  </span>
                  <span className="text-xs text-muted-foreground">{f.label}</span>
                </div>
              ))}
            </div>
          )}
          {backtest && <p className="font-medium">{backtest.title}</p>}
          {[forecast?.detail, backtest?.detail, signal?.detail].filter(Boolean).map((d) => (
            <p key={d} className="text-xs text-muted-foreground">
              {d}
            </p>
          ))}
        </DetailItem>

        <DetailItem value="reasoning" title="Raisonnement de l’agent" summary={reasoningSummary}>
          {agentsStub && <StubNote>{AGENTS_STUB_NOTE}</StubNote>}
          <ol className="flex flex-col">
            {agentSteps.map((s, i) => (
              <StepRow
                key={s.id}
                step={s}
                last={i === agentSteps.length - 1}
                agentsStub={agentsStub}
              />
            ))}
          </ol>
        </DetailItem>

        <DetailItem value="checks" title="Règles vérifiées" summary={checksSummary(story.checks)}>
          <p className="text-xs text-muted-foreground">
            Calculées dans le code, pas par le modèle.
          </p>
          <ChecksList checks={story.checks} />
        </DetailItem>

        <DetailItem
          value="alternatives"
          title="Alternatives"
          summary={alts ? `${alts} écartée${alts > 1 ? 's' : ''}` : 'aucune'}
        >
          <AlternativesList alternatives={story.alternatives} action={action} />
        </DetailItem>

        <DetailItem value="trace" title="Trace et identifiants">
          {run.langfuse_trace_url ? (
            <a
              href={run.langfuse_trace_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex w-fit items-center gap-1.5 font-medium text-primary"
            >
              <ExternalLinkIcon className="size-4" />
              Voir la trace Langfuse
            </a>
          ) : (
            <p className="text-muted-foreground">Trace Langfuse : non fournie par l’API.</p>
          )}
          <div className="num flex flex-col gap-0.5 font-mono text-xs text-muted-foreground">
            <span title="forecast_id">prévision : {p.forecast_id || '—'}</span>
            <span title="action_id">action : {action.action_id}</span>
            {action.stage && (
              <span title="stage">étape : {action.stage === 'state' ? 'État' : 'superviseur'}</span>
            )}
          </div>
        </DetailItem>
      </Accordion>
    </div>
  );
}

function DetailItem({
  value,
  title,
  summary,
  children,
}: {
  value: string;
  title: string;
  summary?: ReactNode;
  children: ReactNode;
}) {
  return (
    <AccordionItem value={value}>
      <AccordionTrigger className="items-center py-2 hover:no-underline">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{title}</span>
          {summary && (
            <span className="num flex flex-wrap gap-x-2 text-xs font-normal text-muted-foreground">
              {summary}
            </span>
          )}
        </span>
      </AccordionTrigger>
      <AccordionContent className="flex flex-col gap-2 pb-3">{children}</AccordionContent>
    </AccordionItem>
  );
}

function StubNote({ children, tone = 'stub' }: { children: ReactNode; tone?: 'stub' | 'error' }) {
  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-md border px-3 py-2 text-sm font-medium',
        tone === 'error'
          ? 'border-unreliable/40 bg-unreliable/10 text-unreliable'
          : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400',
      )}
    >
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
      {children}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Evidence stepper
// ---------------------------------------------------------------------------

const STEP_ICONS: Record<StoryStepKind, LucideIcon> = {
  signal: BellRingIcon,
  forecast: ActivityIcon,
  backtest: CircleCheckIcon,
  generation: SparklesIcon,
  tool: WrenchIcon,
  proposal: SendIcon,
  human: UserCheckIcon,
};

const STATUS_DOT: Record<StoryStep['status'], string> = {
  ok: 'border-reliable/50 bg-reliable/10 text-reliable',
  warn: 'border-watch/50 bg-watch/10 text-watch',
  error: 'border-unreliable/50 bg-unreliable/10 text-unreliable',
  missing: 'border-dashed border-muted-foreground/40 bg-muted text-muted-foreground',
  loading: 'border-muted-foreground/30 bg-muted text-muted-foreground',
  stub: 'border-amber-500/50 bg-amber-500/10 text-amber-600',
};

const TONE: Record<string, string> = {
  good: 'text-reliable',
  bad: 'text-unreliable',
  muted: 'text-muted-foreground',
};

function StepRow({
  step,
  last,
  agentsStub,
}: {
  step: StoryStep;
  last: boolean;
  agentsStub: boolean;
}) {
  const Icon = step.status === 'loading' ? Loader2Icon : (STEP_ICONS[step.kind] ?? BotIcon);
  const isAgentStep =
    step.kind === 'generation' || step.kind === 'tool' || step.kind === 'proposal';
  const meta = [
    step.model && `modèle ${step.model}`,
    step.latencyMs !== undefined && step.kind === 'generation' && formatDuration(step.latencyMs),
    (step.tokensIn || step.tokensOut) && `${formatTokens(step.tokensIn, step.tokensOut)} jetons`,
  ].filter(Boolean);

  return (
    <li className="relative flex gap-2.5 pb-3 last:pb-0">
      {!last && <span aria-hidden className="absolute top-7 bottom-0 left-[13px] w-px bg-border" />}
      <span
        className={cn(
          'relative z-[1] flex size-7 shrink-0 items-center justify-center rounded-full border',
          STATUS_DOT[step.status],
        )}
      >
        <Icon className={cn('size-3.5', step.status === 'loading' && 'animate-spin')} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={cn(
              'font-medium',
              step.kind === 'tool' && 'font-mono text-[13px]',
              step.kind === 'proposal' && 'font-semibold',
            )}
          >
            {step.title}
          </span>
          {step.kind === 'proposal' && step.agent && <AgentBadge agent={step.agent} />}
          {meta.length > 0 && (
            <span className="num text-xs text-muted-foreground">{meta.join(' · ')}</span>
          )}
          {step.url && (
            <a
              href={step.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted-foreground hover:text-primary"
              aria-label="Ouvrir dans Langfuse"
            >
              <ExternalLinkIcon className="size-3.5" />
            </a>
          )}
          {step.status === 'stub' && (
            <span className="rounded bg-amber-500/15 px-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
              {isAgentStep && agentsStub ? 'raisonnement de démonstration' : 'démonstration'}
            </span>
          )}
        </div>
        {step.detail && (
          <p
            className={cn(
              'text-xs text-muted-foreground',
              step.kind === 'proposal' &&
                'border-l-2 border-primary/50 pl-3 text-sm text-foreground',
            )}
          >
            {step.detail}
          </p>
        )}
      </div>
    </li>
  );
}

function MiniForecast({
  runId,
  seriesId,
  status,
}: {
  runId: string;
  seriesId?: string;
  status: StoryStep['status'];
}) {
  // Same query key as the story hook: served from cache.
  const { data, isLoading } = useForecast(runId, seriesId);
  if (isLoading || status === 'loading') return <Skeleton className="h-[170px] w-full" />;
  if (!data)
    return (
      <div className="flex h-16 items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground">
        Courbe non fournie par l’API
      </div>
    );
  return <FanChart data={data} height={170} hideLegend className="-ml-2" />;
}

// ---------------------------------------------------------------------------
// Checks, alternatives
// ---------------------------------------------------------------------------

const CHECK_ICON = {
  pass: { Icon: CircleCheckIcon, cls: 'text-reliable', mark: '✓' },
  fail: { Icon: CircleXIcon, cls: 'text-unreliable', mark: '✗' },
  warn: { Icon: CircleHelpIcon, cls: 'text-watch', mark: '!' },
  unknown: { Icon: HelpCircleIcon, cls: 'text-muted-foreground', mark: '?' },
} as const;

function ChecksList({ checks }: { checks: PolicyCheck[] }) {
  return (
    <div className="flex flex-col gap-2">
      <ul className="grid gap-1.5">
        {checks.map((c) => {
          const { Icon, cls, mark } = CHECK_ICON[c.status];
          return (
            <li key={c.id} className="flex items-start gap-2.5">
              <Icon className={cn('mt-0.5 size-4 shrink-0', cls)} aria-label={mark} />
              <div className="min-w-0">
                <span className="font-medium">{c.label}</span>
                <span className="text-xs text-muted-foreground"> — {c.detail}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AlternativesList({
  alternatives,
  action,
}: {
  alternatives: Alternative[];
  action: Action;
}) {
  if (alternatives.length === 0) {
    return (
      <p className="text-muted-foreground">
        {action.kind === 'transfer'
          ? 'Aucune alternative : pas d’autre magasin dans l’État.'
          : 'Aucune alternative.'}
      </p>
    );
  }
  return (
    <ul className="grid gap-1.5">
      {alternatives.map((alt) => (
        <li key={alt.id} className="flex items-start gap-2.5">
          <XIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <span className="num font-medium">{alt.label}</span>
            {/* reason is built in story.ts with short names: never re-run withItemNames on it */}
            <span className="text-xs text-muted-foreground"> — {alt.reason}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
