'use client';

// Écran « Orchestrateur » : questions en langage naturel sur l'exécution courante.
// L'orchestrateur est en lecture seule (POST /runs/{id}/chat) ; la conversation ne vit que dans
// l'état du composant.

import { BotIcon, PlugZapIcon, SendIcon, UserIcon } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { useRunContext } from '@/components/providers/run-context';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { Button } from '@/components/ui/button';
import { ApiError, chatWithOrchestrator, IS_MOCK, type OrchestratorReply } from '@/lib/api';
import { DEFAULT_DECIDER } from '@/lib/constants';

import { LightMarkdown } from './light-markdown';
import { itemShortName } from '@/lib/item-names';

/** Les identifiants de produit (FOODS_3_090) deviennent des noms lisibles dans les réponses. */
function withProductNames(text: string): string {
  return text.replace(/\b(FOODS|HOBBIES|HOUSEHOLD)_\d_\d{3}\b/g, (id) => itemShortName(id));
}

const MAX_LEN = 2000;

const SUGGESTIONS = [
  'Où en est l’exécution ?',
  'Quelles ruptures sont les plus urgentes ?',
  'Qu’est-ce qui a été refusé, et qu’a fait le superviseur ensuite ?',
  'Quel est le stock du magasin TX_2 ?',
];

/** Outils lus par l'orchestrateur, en français courant. */
const TOOL_LABELS: Record<string, string> = {
  run_overview: 'l’état de l’exécution',
  list_alerts: 'les alertes',
  list_actions: 'les décisions',
  agent_calls: 'les appels d’agents',
  stores_overview: 'les magasins',
  store_departments: 'les rayons d’un magasin',
  department_items: 'les produits d’un rayon',
  forecast_summary: 'la prévision d’un produit',
};

const usd = new Intl.NumberFormat('fr-FR', {
  style: 'currency',
  currency: 'USD',
  maximumSignificantDigits: 2,
});

interface Turn {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  meta?: OrchestratorReply;
}

let nextId = 0;

function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return 'API injoignable : vérifiez que le serveur tourne.';
    if (e.status === 404) return 'Exécution inconnue, ou route /chat pas encore servie par l’API.';
    if (e.status === 422) return 'Message vide ou trop long (2 000 caractères au plus).';
    if (e.status === 503) return 'Clé Mistral absente côté API : l’orchestrateur ne peut pas répondre.';
    if (e.status === 502) return 'L’orchestrateur n’a pas trouvé de réponse. Reformulez ou réessayez.';
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export function OrchestratorPage() {
  const { runId, run, isLoading, error } = useRunContext();

  return (
    <div className="flex flex-col gap-6">
      <header className="min-w-0">
        <h1 className="text-2xl font-semibold">Orchestrateur</h1>
        <p className="text-sm text-muted-foreground">
          Posez une question sur l’exécution en cours.
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Lecture seule : il ne décide rien.
        </p>
      </header>

      {IS_MOCK ? (
        <EmptyState
          icon={PlugZapIcon}
          title="Cet écran a besoin de l’API."
          description="Renseignez NEXT_PUBLIC_API_URL (et NEXT_PUBLIC_MOCK=0) pour parler à l’orchestrateur : le mode démo hors ligne ne simule pas ses réponses."
        />
      ) : error && !run ? (
        <ErrorState title="Impossible de charger l’exécution" error={error} />
      ) : isLoading && !run ? (
        <LoadingState label="Chargement de l’exécution…" rows={2} />
      ) : !runId ? (
        <EmptyState
          title="Aucune exécution ouverte."
          description="Lancez ou ouvrez une exécution depuis l’écran Agents."
        />
      ) : (
        <OrchestratorChat key={runId} runId={runId} />
      )}
    </div>
  );
}

function OrchestratorChat({ runId }: { runId: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ message: string; error: unknown } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [turns.length, pending, failure]);

  async function send(raw: string) {
    const message = raw.trim().slice(0, MAX_LEN);
    if (!message || pending) return;
    const history = turns.map(({ role, content }) => ({ role, content }));
    setFailure(null);
    setPending(message);
    setText('');
    try {
      const res = await chatWithOrchestrator(runId, message, history, DEFAULT_DECIDER);
      setTurns((t) => [
        ...t,
        { id: nextId++, role: 'user', content: message },
        { id: nextId++, role: 'assistant', content: res.reply, meta: res },
      ]);
    } catch (e) {
      // Le message revient dans le champ : rien n'est perdu.
      setText(message);
      setFailure({ message, error: e });
    } finally {
      setPending(null);
      inputRef.current?.focus();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(text);
    }
  }

  const empty = turns.length === 0 && !pending;

  return (
    <section className="flex max-w-3xl flex-col gap-4" aria-label="Conversation avec l’orchestrateur">
      {empty ? (
        <div className="flex flex-col gap-2 rounded-xl bg-muted/40 p-4">
          <p className="text-sm text-muted-foreground">Quelques questions pour commencer :</p>
          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <Button key={s} variant="outline" size="sm" onClick={() => void send(s)}>
                {s}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4" aria-live="polite">
          {turns.map((t) =>
            t.role === 'user' ? <UserBubble key={t.id} text={t.content} /> : <AssistantBubble key={t.id} turn={t} />,
          )}
          {pending && (
            <>
              <UserBubble text={pending} />
              <div className="flex items-center gap-2 self-start" role="status">
                <span className="flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <BotIcon className="size-3.5" aria-hidden />
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-2xl rounded-tl-sm border bg-background px-3 py-2 text-sm text-muted-foreground">
                  Lecture des données
                  <span className="inline-flex gap-0.5" aria-hidden>
                    {[0, 150, 300].map((d) => (
                      <span
                        key={d}
                        className="size-1 animate-bounce rounded-full bg-current"
                        style={{ animationDelay: `${d}ms` }}
                      />
                    ))}
                  </span>
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {failure && (
        <ErrorState
          title="Pas de réponse de l’orchestrateur"
          error={errorMessage(failure.error)}
          onRetry={() => void send(failure.message)}
        />
      )}
      <div ref={endRef} />

      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            maxLength={MAX_LEN}
            rows={2}
            placeholder="Votre question sur l’exécution…"
            aria-label="Question à l’orchestrateur"
            className="field-sizing-content max-h-48 min-h-16 w-full resize-none rounded-lg border border-input bg-background px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <Button type="submit" disabled={!!pending || !text.trim()}>
            <SendIcon />
            Envoyer
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Entrée pour envoyer.</p>
      </form>
    </section>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex max-w-[85%] flex-col items-end gap-1 self-end">
      <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <UserIcon className="size-3" aria-hidden />
        Vous
      </span>
      <div className="rounded-2xl rounded-tr-sm bg-primary px-3 py-2 text-sm whitespace-pre-line text-primary-foreground">
        {text}
      </div>
    </div>
  );
}

function AssistantBubble({ turn }: { turn: Turn }) {
  const meta = turn.meta;
  const read = [...new Set((meta?.steps ?? []).map((s) => TOOL_LABELS[s.tool] ?? s.tool))];
  return (
    <div className="flex max-w-[90%] flex-col items-start gap-1 self-start">
      <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <BotIcon className="size-3" aria-hidden />
        Orchestrateur
      </span>
      <div className="rounded-2xl rounded-tl-sm border bg-background px-3 py-2 text-sm shadow-xs">
        <LightMarkdown text={withProductNames(turn.content)} />
      </div>
      {meta && (
        <p className="text-[11px] text-muted-foreground">
          {read.length > 0 ? `Source : ${read.join(', ')}` : 'Aucune donnée lue'}
          {meta.cost_usd != null && <span className="num"> · {usd.format(meta.cost_usd)}</span>}
        </p>
      )}
    </div>
  );
}
