'use client';

// DECISION INSPECTOR — one agent decision, fully explainable in 10 seconds on a projector.
// Public API (imported by the map and graph views, keep stable):
//   DecisionInspector({ actionId, onClose, variant }), AgentBadge, useDecisionStory, DecisionStory.

import {
  ActivityIcon,
  ChevronDownIcon,
  BellRingIcon,
  BotIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  ExternalLinkIcon,
  FactoryIcon,
  HelpCircleIcon,
  Loader2Icon,
  SendIcon,
  SparklesIcon,
  TriangleAlertIcon,
  TruckIcon,
  UserCheckIcon,
  WrenchIcon,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { formatDuration, formatTokens } from '@/components/agents/format';
import { FanChart } from '@/components/charts/fan-chart';
import { CompactDecisionRow } from '@/components/decisions/decision-card';
import { ACTION_KIND_LABELS } from '@/components/decisions/decision-utils';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ActionStatusBadge, ReliabilityBadge, StateBadge } from '@/components/shared/badges';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useForecast } from '@/hooks/queries';
import { IS_MOCK } from '@/lib/api';
import { STATES, stateOfStore } from '@/lib/constants';
import type { Action, Run } from '@/lib/types';
import { cn } from '@/lib/utils';

import { AgentBadge } from './agent-badge';
import { HumanDecisionBlock } from './human-decision';
import { SteerBox, SupersededNote } from '@/components/steering';
import { rawKind, targetStore } from './story';
import type { Alternative, DecisionStory, PolicyCheck, StoryStep, StoryStepKind } from './types';
import { useDecisionStoryState } from './use-decision-story';
import { withItemNames } from '@/lib/item-names';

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
    <div className="flex flex-col gap-4 p-6 pr-14">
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
// Body
// ---------------------------------------------------------------------------

function InspectorBody({
  story,
  run,
  variant = 'sheet',
}: {
  story: DecisionStory;
  run: Run;
  variant?: 'sheet' | 'panel';
}) {
  const { action } = story;
  const p = action.payload;
  const state = stateOfStore(targetStore(action));
  const agentsStub = run.stages?.agents === 'stub';
  const forecastStub = run.stages?.forecast === 'stub';
  const KindIcon =
    action.kind === 'transfer' ? TruckIcon : action.kind === 'order' ? FactoryIcon : WrenchIcon;
  const kindLabel = ACTION_KIND_LABELS[action.kind] ?? `Action « ${rawKind(action)} »`;

  return (
    <div className="flex flex-col gap-6 p-6 text-base leading-relaxed">
      {/* 1. Headline (panel: one short line, details in a collapsible) */}
      {variant === 'panel' ? (
        <Collapsible asChild>
          <header className="flex flex-col gap-2 pr-10">
            <div className="flex items-center gap-1">
              <CompactDecisionRow action={action} className="text-base" />
              <CollapsibleTrigger
                className="group shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="Voir le détail"
              >
                <ChevronDownIcon className="size-4 transition-transform group-data-[state=open]:rotate-180" />
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent className="flex flex-col gap-3">
              <p className="num text-sm leading-snug font-medium">{story.headline}</p>
              <div className="flex flex-wrap items-center gap-2">
                <AgentBadge agent={story.agent} />
                <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                  <KindIcon className="size-4" />
                  {kindLabel}
                </span>
                {STATES.includes(state) && <StateBadge state={state} full />}
                <ReliabilityBadge reliability={p.reliability} />
              </div>
            </CollapsibleContent>
            {run.error && <StubNote tone="error">{run.error}</StubNote>}
          </header>
        </Collapsible>
      ) : (
        <header className="flex flex-col gap-3 pr-10">
          <div className="flex flex-wrap items-center gap-2">
            <AgentBadge agent={story.agent} size="md" />
            <span className="inline-flex items-center gap-1.5 text-base font-medium text-muted-foreground">
              <KindIcon className="size-5" />
              {kindLabel}
            </span>
            {STATES.includes(state) && <StateBadge state={state} full />}
          </div>
          <h2 className="num text-2xl leading-tight font-semibold text-balance md:text-3xl">
            {story.headline}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <ReliabilityBadge reliability={p.reliability} className="h-7 px-3 text-sm" />
            <ActionStatusBadge status={action.status} className="h-7 px-3 text-sm" />
            {IS_MOCK && (
              <span className="rounded-full border border-dashed px-2.5 py-0.5 text-sm text-muted-foreground">
                Données factices
              </span>
            )}
          </div>
          {run.error && <StubNote tone="error">{run.error}</StubNote>}
        </header>
      )}

      {/* 2. Pourquoi */}
      <Section title="Pourquoi" subtitle="La chaîne de preuves, du signal à la proposition">
        {agentsStub && <StubNote>{AGENTS_STUB_NOTE}</StubNote>}
        {forecastStub && <StubNote>{FORECAST_STUB_NOTE}</StubNote>}
        <ol className="flex flex-col">
          {story.steps.map((s, i) => (
            <StepRow
              key={s.id}
              step={s}
              last={i === story.steps.length - 1}
              runId={run.run_id}
              agentsStub={agentsStub}
            />
          ))}
        </ol>
      </Section>

      {/* 3. Règles vérifiées */}
      <Section title="Règles vérifiées" subtitle="Calculées dans le code, pas par le modèle">
        <ChecksList checks={story.checks} />
      </Section>

      {/* 4. Alternatives écartées */}
      <Section title="Alternatives écartées">
        <AlternativesList alternatives={story.alternatives} action={action} />
      </Section>

      {/* 4 bis. Parler à l'agent (pilotage en texte libre) */}
      <Section
        title="Parler à l'agent"
        subtitle="Écrivez une consigne : l'agent répond et révise sa proposition si besoin"
      >
        <SupersededNote action={action} />
        <SteerBox actionId={action.action_id} />
      </Section>

      {/* 5. Décision humaine */}
      <Section title="Décision humaine">
        <HumanDecisionBlock
          key={action.status}
          action={action}
          run={run}
          humanDecision={story.humanDecision}
        />
      </Section>

      {/* 6. Footer */}
      <footer className="flex flex-col gap-2 border-t pt-4 text-sm text-muted-foreground">
        {run.langfuse_trace_url ? (
          <a
            href={run.langfuse_trace_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex w-fit items-center gap-1.5 text-base font-medium text-primary underline-offset-4 hover:underline"
          >
            <ExternalLinkIcon className="size-4" />
            Voir la trace Langfuse
          </a>
        ) : (
          <span>Trace Langfuse : non fournie par l’API.</span>
        )}
        <div className="num flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs">
          <span title="forecast_id">prévision : {p.forecast_id || '—'}</span>
          <span title="action_id">action : {action.action_id}</span>
          {action.stage && (
            <span title="stage">étape : {action.stage === 'state' ? 'État' : 'superviseur'}</span>
          )}
        </div>
      </footer>
    </div>
  );
}

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-xl font-semibold">{title}</h3>
        {subtitle && <span className="text-sm text-muted-foreground">{subtitle}</span>}
      </div>
      {children}
    </section>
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
  runId,
  agentsStub,
}: {
  step: StoryStep;
  last: boolean;
  runId: string;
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
    <li className="relative flex gap-3 pb-4 last:pb-0">
      {!last && <span aria-hidden className="absolute top-9 bottom-0 left-[17px] w-px bg-border" />}
      <span
        className={cn(
          'relative z-[1] flex size-9 shrink-0 items-center justify-center rounded-full border',
          STATUS_DOT[step.status],
        )}
      >
        <Icon className={cn('size-4', step.status === 'loading' && 'animate-spin')} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={cn(
              'font-medium',
              step.kind === 'tool' && 'font-mono text-[15px]',
              step.kind === 'proposal' && 'font-semibold',
              (step.kind === 'signal' || step.kind === 'proposal') && 'text-lg',
            )}
          >
            {step.title}
          </span>
          {step.kind === 'proposal' && step.agent && <AgentBadge agent={step.agent} />}
          {meta.length > 0 && (
            <span className="num text-sm text-muted-foreground">{meta.join(' · ')}</span>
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
        {step.facts && step.facts.length > 0 && (
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            {step.facts.map((f) => (
              <div key={f.label} className="flex flex-col">
                <span
                  className={cn('num text-2xl leading-tight font-semibold', f.tone && TONE[f.tone])}
                >
                  {f.value}
                </span>
                <span className="text-xs text-muted-foreground">{f.label}</span>
              </div>
            ))}
          </div>
        )}
        {step.kind === 'forecast' && (
          <MiniForecast runId={runId} seriesId={step.seriesId} status={step.status} />
        )}
        {step.detail && (
          <p
            className={cn(
              'text-sm text-muted-foreground',
              step.kind === 'proposal' &&
                'border-l-2 border-primary/50 pl-3 text-base text-foreground',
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
  const failed = checks.filter((c) => c.status === 'fail').length;
  return (
    <div className="flex flex-col gap-2">
      <p className={cn('text-sm font-medium', failed ? 'text-unreliable' : 'text-reliable')}>
        {failed
          ? `${failed} règle${failed > 1 ? 's' : ''} non respectée${failed > 1 ? 's' : ''}`
          : `${checks.filter((c) => c.status === 'pass').length} / ${checks.length} règles respectées`}
      </p>
      <ul className="grid gap-1.5">
        {checks.map((c) => {
          const { Icon, cls, mark } = CHECK_ICON[c.status];
          return (
            <li key={c.id} className="flex items-start gap-2.5">
              <Icon className={cn('mt-1 size-5 shrink-0', cls)} aria-label={mark} />
              <div className="min-w-0">
                <span className="font-medium">{c.label}</span>
                <span className="text-sm text-muted-foreground"> — {c.detail}</span>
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
          <XIcon className="mt-1 size-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <span className="num font-medium">{alt.label}</span>
            <span className="text-sm text-muted-foreground"> — {withItemNames(alt.reason)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
