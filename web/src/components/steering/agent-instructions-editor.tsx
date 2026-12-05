'use client';

import { BanIcon, SaveIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { AgentBadge } from '@/components/decision-inspector/agent-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAgentInstructions, usePutAgentInstructions } from '@/hooks/queries';
import { isNotAvailableError, STEERING_UNAVAILABLE_MESSAGE } from '@/lib/api';
import { DEFAULT_DECIDER } from '@/lib/constants';
import { cn } from '@/lib/utils';

import { formatDateTime, INSTRUCTION_PLACEHOLDERS } from './steering-utils';

export interface AgentInstructionsEditorProps {
  /** "state_agent_TX", "supervisor"… */
  agent: string;
  /** Human signature sent on save. Defaults to DEFAULT_DECIDER. */
  by?: string;
  className?: string;
}

/** « Consignes permanentes » of one agent: injected in its system prompt at the next runs. */
export function AgentInstructionsEditor({ agent, by = DEFAULT_DECIDER, className }: AgentInstructionsEditorProps) {
  const query = useAgentInstructions(agent);
  const put = usePutAgentInstructions();
  /** null = untouched, show the saved text. */
  const [draft, setDraft] = useState<string | null>(null);

  const saved = query.data?.text ?? '';
  const value = draft ?? saved;
  const dirty = draft !== null && draft.trim() !== saved.trim();
  const notAvailable = isNotAvailableError(query.error) || isNotAvailableError(put.error);
  const version = query.data?.version ?? 0;

  function save() {
    if (!dirty) return;
    put.mutate(
      { agent, text: value, by },
      {
        onSuccess: (res) => {
          setDraft(null);
          toast.success('Consigne enregistrée', {
            description: `Version ${res.version} : appliquée à la prochaine exécution.`,
          });
        },
        onError: (err) => {
          if (!isNotAvailableError(err))
            toast.error('Consigne non enregistrée', { description: err instanceof Error ? err.message : String(err) });
        },
      },
    );
  }

  return (
    <Card className={cn('gap-3', className)}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <AgentBadge agent={agent} size="md" />
          {version > 0 && <span className="font-mono text-xs font-normal text-muted-foreground">v{version}</span>}
        </CardTitle>
        <CardDescription>
          {version > 0 && query.data
            ? `Dernière modification par ${query.data.by || 'inconnu'}, ${formatDateTime(query.data.updated_at)}.`
            : 'Aucune consigne permanente pour l’instant.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {query.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <textarea
            value={value}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                save();
              }
            }}
            disabled={notAvailable}
            rows={4}
            placeholder={INSTRUCTION_PLACEHOLDERS[agent] ?? 'Consigne permanente pour cet agent…'}
            aria-label={`Consignes permanentes de ${agent}`}
            className="min-h-24 w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {notAvailable ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <BanIcon className="size-3.5" aria-hidden />
              {STEERING_UNAVAILABLE_MESSAGE}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">
              Ajoutée au prompt système de l’agent ; la version est tracée dans Langfuse.
            </span>
          )}
          <div className="flex gap-2">
            {dirty && (
              <Button variant="ghost" size="sm" onClick={() => setDraft(null)} disabled={put.isPending}>
                Annuler
              </Button>
            )}
            <Button size="sm" onClick={save} disabled={!dirty || put.isPending || notAvailable}>
              <SaveIcon />
              {put.isPending ? 'Enregistrement…' : 'Enregistrer'}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
