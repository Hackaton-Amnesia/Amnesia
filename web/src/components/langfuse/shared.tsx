// Small presentational pieces shared by the Langfuse components (type styles, agent colors,
// status notices).

import {
  BotIcon,
  CircleDotIcon,
  ClockIcon,
  FolderTreeIcon,
  KeyRoundIcon,
  SparklesIcon,
  WrenchIcon,
  ZapIcon,
  type LucideIcon,
} from 'lucide-react';

import { agentHex } from '@/components/decision-inspector/agent-badge';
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

export const TYPE_META: Record<string, TypeMeta> = {
  AGENT: { label: 'Agent', icon: BotIcon, className: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300', hex: '#4f46e5' },
  GENERATION: { label: 'Génération LLM', icon: SparklesIcon, className: 'bg-violet-500/10 text-violet-600 dark:text-violet-300', hex: '#7c3aed' },
  TOOL: { label: 'Outil', icon: WrenchIcon, className: 'bg-sky-500/10 text-sky-600 dark:text-sky-300', hex: '#0284c7' },
  SPAN: { label: 'Étape (span)', icon: FolderTreeIcon, className: 'bg-slate-500/10 text-slate-600 dark:text-slate-300', hex: '#64748b' },
  EVENT: { label: 'Événement', icon: ZapIcon, className: 'bg-amber-500/10 text-amber-600 dark:text-amber-300', hex: '#d97706' },
  OTHER: { label: 'Autre', icon: CircleDotIcon, className: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300', hex: '#71717a' },
};

export const LEGEND_TYPES = ['AGENT', 'GENERATION', 'TOOL', 'SPAN', 'EVENT'] as const;

/** Visual type: `tool.*` / `action.*` spans are shown as tools. */
export function visualType(o: Pick<LfObservation, 'type' | 'name'>): string {
  if (o.type === 'SPAN' && isToolObservation(o)) return 'TOOL';
  return TYPE_META[o.type] ? o.type : 'OTHER';
}

export function typeMeta(o: Pick<LfObservation, 'type' | 'name'>): TypeMeta {
  return TYPE_META[visualType(o)];
}

/** Agent color (AgentBadge palette) for a Langfuse agent name, gray when none. */
export function lfAgentHex(agent: string | null | undefined): string {
  const id = appAgentId(agent);
  return id ? agentHex(id) : '#94a3b8';
}

export function TypeLegend({ className }: { className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground', className)}>
      {LEGEND_TYPES.map((t) => {
        const m = TYPE_META[t];
        return (
          <span key={t} className="inline-flex items-center gap-1">
            <span className={cn('flex size-4 items-center justify-center rounded', m.className)}>
              <m.icon className="size-2.5" />
            </span>
            {m.label}
          </span>
        );
      })}
      <span className="inline-flex items-center gap-1">
        <span className="size-3 rounded-sm border-2 border-red-400" />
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
        icon={KeyRoundIcon}
        title="Langfuse n’est pas configuré"
        description="Définissez LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY et LANGFUSE_BASE_URL côté serveur (web/.env.local), puis redémarrez le serveur Next.js."
      />
    );
  }
  return <ErrorState className={className} title="Impossible de lire Langfuse" error={error} onRetry={onRetry} />;
}

export function LangfuseEmpty({ className, description }: { className?: string; description?: string }) {
  return (
    <EmptyState
      className={className}
      icon={ClockIcon}
      title="Aucune donnée Langfuse pour cette exécution"
      description={
        description ??
        'Les traces arrivent dans l’API publique Langfuse avec quelques minutes de retard : réessayez dans un instant.'
      }
    />
  );
}
