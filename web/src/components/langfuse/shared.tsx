// Small presentational pieces shared by the Langfuse components (type styles, agent colors,
// status notices).

import {
  BotIcon,
  CircleDotIcon,
  FolderTreeIcon,
  SparklesIcon,
  WrenchIcon,
  ZapIcon,
  type LucideIcon,
} from 'lucide-react';

import { EmptyState, ErrorState } from '@/components/shared/states';
import { cn } from '@/lib/utils';

import { isNotConfigured } from './hooks';
import { appAgentId, isToolObservation, type LfObservation } from './model';

export interface TypeMeta {
  label: string;
  icon: LucideIcon;
  className: string;
  hex: string;
}

// Restrained palette: ink for structure, ONE accent (signal) for LLM generations, muted for the
// rest. Status colour (destructive) is reserved for errors, applied by the callers.
const INK = 'var(--foreground)';
const MUTED = 'var(--muted-foreground)';
const NEUTRAL_CLS = 'text-muted-foreground';

export const TYPE_META: Record<string, TypeMeta> = {
  AGENT: { label: 'Agent', icon: BotIcon, className: 'text-foreground', hex: INK },
  GENERATION: {
    label: 'Génération LLM',
    icon: SparklesIcon,
    className: 'text-signal',
    hex: 'var(--signal)',
  },
  TOOL: { label: 'Outil', icon: WrenchIcon, className: NEUTRAL_CLS, hex: MUTED },
  SPAN: { label: 'Étape', icon: FolderTreeIcon, className: NEUTRAL_CLS, hex: MUTED },
  EVENT: { label: 'Événement', icon: ZapIcon, className: NEUTRAL_CLS, hex: MUTED },
  OTHER: { label: 'Autre', icon: CircleDotIcon, className: NEUTRAL_CLS, hex: MUTED },
};

export const LEGEND_TYPES = ['AGENT', 'GENERATION', 'TOOL'] as const;

/** Visual type: `tool.*` / `action.*` spans are shown as tools. */
export function visualType(o: Pick<LfObservation, 'type' | 'name'>): string {
  if (o.type === 'SPAN' && isToolObservation(o)) return 'TOOL';
  return TYPE_META[o.type] ? o.type : 'OTHER';
}

export function typeMeta(o: Pick<LfObservation, 'type' | 'name'>): TypeMeta {
  return TYPE_META[visualType(o)];
}

/** Agent colour: one ink for every agent (no rainbow); muted when the observation has none. */
export function lfAgentHex(agent: string | null | undefined): string {
  return appAgentId(agent) ? INK : MUTED;
}

export function TypeLegend({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground',
        className,
      )}
    >
      {LEGEND_TYPES.map((t) => (
        <span key={t} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-1 rounded-[1px]" style={{ background: TYPE_META[t].hex }} />
          {TYPE_META[t].label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2.5 w-1 rounded-[1px] bg-destructive" />
        Erreur
      </span>
    </div>
  );
}

/** Error / not-configured state for a failed Langfuse query. */
export function LangfuseQueryError({
  error,
  onRetry,
  className,
}: {
  error: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  if (isNotConfigured(error)) {
    return (
      <EmptyState
        className={className}
        title="Langfuse n’est pas configuré"
        description="Renseignez LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY et LANGFUSE_BASE_URL dans web/.env.local, puis redémarrez Next.js."
      />
    );
  }
  return (
    <ErrorState
      className={className}
      title="Impossible de lire Langfuse"
      error={error}
      onRetry={onRetry}
    />
  );
}

export function LangfuseEmpty({
  className,
  description,
}: {
  className?: string;
  description?: string;
}) {
  return (
    <EmptyState
      className={className}
      title="Pas encore de trace Langfuse pour cette exécution."
      description={
        description ??
        'Langfuse publie les traces avec quelques minutes de retard : actualisez dans un instant.'
      }
    />
  );
}
