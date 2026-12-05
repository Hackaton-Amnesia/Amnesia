'use client';

import { BanIcon, CornerDownLeftIcon, LightbulbIcon, SendIcon, UserIcon } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { toast } from 'sonner';

import { AgentBadge } from '@/components/decision-inspector/agent-badge';
import { decisionBlocker } from '@/components/decisions/decision-utils';
import { useRunContext } from '@/components/providers/run-context';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAgentThread, useSendAgentMessage } from '@/hooks/queries';
import { isNotAvailableError, STEERING_UNAVAILABLE_MESSAGE } from '@/lib/api';
import { DEFAULT_DECIDER } from '@/lib/constants';
import type { Action, AgentMessage } from '@/lib/types';
import { cn } from '@/lib/utils';

import { RevisionCard } from './revision-card';
import { formatDateTime, SEND_PLACEHOLDER, steeringSuggestions } from './steering-utils';
import { withItemNames } from '@/lib/item-names';

export interface SteerBoxProps {
  /** Action under discussion (any status: the box explains why it cannot be steered). */
  actionId: string;
  /** Called with the revised action id (« Voir la nouvelle décision », or « Continuer sur la nouvelle »). */
  onRevised?: (newActionId: string) => void;
  /** Human signature sent with each message. Defaults to DEFAULT_DECIDER. */
  by?: string;
  className?: string;
}

/**
 * Free-text conversation with the agent that proposed an action. A question gets a text answer;
 * an instruction (« garde 2 semaines de stock à Waco », « passe en commande »…) makes the agent
 * produce a revised proposal that replaces this one (status `superseded`).
 */
export function SteerBox({ actionId, onRevised, by = DEFAULT_DECIDER, className }: SteerBoxProps) {
  const { runId, run } = useRunContext();
  const action = run?.actions.find((a) => a.action_id === actionId);
  const thread = useAgentThread(actionId);
  const send = useSendAgentMessage(runId);
  const [text, setText] = useState('');
  const [inFlight, setInFlight] = useState<string | null>(null);
  /** Revised actions returned by the API before the run refetch lands. */
  const [revised, setRevised] = useState<Record<string, Action>>({});
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const messages = thread.data ?? [];
  const notAvailable = isNotAvailableError(thread.error) || isNotAvailableError(send.error);

  const findAction = (id: string | undefined) =>
    id ? (run?.actions.find((a) => a.action_id === id) ?? revised[id]) : undefined;

  let blocker: string | null = null;
  if (notAvailable)
    blocker = `${STEERING_UNAVAILABLE_MESSAGE} : la conversation et les révisions sont désactivées.`;
  else if (!run) blocker = 'Exécution en cours de chargement.';
  else if (!action) blocker = 'Proposition introuvable dans l’exécution courante.';
  else if (action.status === 'superseded')
    blocker = 'Cette proposition a été remplacée : poursuivez la conversation sur la nouvelle.';
  else blocker = decisionBlocker(action, run);
  const disabled = blocker !== null || send.isPending;

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, inFlight]);

  function submit() {
    const msg = text.trim();
    if (!msg || disabled) return;
    setInFlight(msg);
    setText('');
    send.mutate(
      { actionId, text: msg, by },
      {
        onSuccess: (res) => {
          const next = res.revised_action;
          if (next) setRevised((r) => ({ ...r, [next.action_id]: next }));
          if (res.revised_action_id)
            toast.success('Proposition révisée par l’agent', {
              description: `${res.revised_action_id} remplace ${actionId} et attend votre validation.`,
            });
        },
        onError: (err) => {
          setText(msg);
          if (!isNotAvailableError(err))
            toast.error('Message non transmis à l’agent', {
              description: err instanceof Error ? err.message : String(err),
            });
        },
        onSettled: () => setInFlight(null),
      },
    );
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  function suggest(s: string) {
    setText(s);
    inputRef.current?.focus();
  }

  const agent =
    action?.payload.proposed_by ?? messages.find((m) => m.role === 'agent')?.agent ?? '';
  const supersededBy = action?.status === 'superseded' ? action.superseded_by : null;

  return (
    <section
      className={cn('flex flex-col gap-3', className)}
      aria-label="Conversation avec l’agent"
    >
      <header className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">Piloter l’agent</span>
        {agent && <AgentBadge agent={agent} />}
        <span className="text-xs text-muted-foreground">
          posez une question ou donnez une consigne : l’agent répond et révise sa proposition
        </span>
      </header>

      <div
        ref={scrollRef}
        className="flex max-h-[28rem] min-h-32 flex-col gap-3 overflow-y-auto rounded-lg border bg-muted/30 p-3"
        aria-live="polite"
      >
        {thread.isLoading ? (
          <>
            <Skeleton className="h-14 w-3/4" />
            <Skeleton className="ml-auto h-10 w-1/2" />
          </>
        ) : thread.error && !notAvailable ? (
          <p className="text-sm text-unreliable">
            Impossible de charger la conversation :{' '}
            {thread.error instanceof Error ? thread.error.message : ''}
          </p>
        ) : notAvailable ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <BanIcon className="size-4" aria-hidden />
            {STEERING_UNAVAILABLE_MESSAGE}.
          </p>
        ) : (
          messages.map((m) => (
            <MessageBubble
              key={m.id}
              message={m}
              before={findAction(m.action_id)}
              after={findAction(m.revised_action_id)}
              onOpen={onRevised}
            />
          ))
        )}
        {inFlight && (
          <>
            <HumanBubble text={inFlight} by={by} />
            <TypingBubble agent={agent} />
          </>
        )}
      </div>

      {supersededBy && onRevised && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => onRevised(supersededBy)}
        >
          Continuer sur la nouvelle proposition ({supersededBy})
        </Button>
      )}

      {action && !blocker && (
        <div className="flex flex-wrap items-center gap-1.5">
          <LightbulbIcon className="size-3.5 text-muted-foreground" aria-hidden />
          {steeringSuggestions(action).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => suggest(s)}
              disabled={send.isPending}
              className="rounded-full border bg-background px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={blocker !== null}
            rows={2}
            placeholder={SEND_PLACEHOLDER}
            aria-label="Message à l’agent"
            className="min-h-16 w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <Button type="submit" disabled={disabled || !text.trim()} aria-label="Envoyer à l’agent">
            <SendIcon />
            Envoyer
          </Button>
        </div>
        {blocker ? (
          <p className="text-xs text-muted-foreground">{blocker}</p>
        ) : (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <CornerDownLeftIcon className="size-3" aria-hidden />
            Entrée pour envoyer, Maj + Entrée pour aller à la ligne. Une consigne remplace la
            proposition par une révision, toujours soumise à votre validation.
          </p>
        )}
      </form>
    </section>
  );
}

function MessageBubble({
  message,
  before,
  after,
  onOpen,
}: {
  message: AgentMessage;
  before: Action | undefined;
  after: Action | undefined;
  onOpen?: (id: string) => void;
}) {
  if (message.role === 'human')
    return <HumanBubble text={message.text} by={message.by} at={message.at} />;
  return (
    <div className="flex max-w-[90%] flex-col items-start gap-1.5 self-start">
      <div className="flex items-center gap-2">
        <AgentBadge agent={message.agent} />
        <span className="text-[11px] text-muted-foreground">{formatDateTime(message.at)}</span>
      </div>
      <div className="rounded-2xl rounded-tl-sm border bg-background px-3 py-2 text-sm whitespace-pre-line shadow-xs">
        {withItemNames(message.text)}
      </div>
      {message.revised_action_id && (
        <RevisionCard before={before} after={after} onOpen={onOpen} className="w-full" />
      )}
    </div>
  );
}

function HumanBubble({ text, by, at }: { text: string; by?: string; at?: string }) {
  return (
    <div className="flex max-w-[85%] flex-col items-end gap-1 self-end">
      <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <UserIcon className="size-3" aria-hidden />
        {by || 'Vous'}
        {at && ` · ${formatDateTime(at)}`}
      </span>
      <div className="rounded-2xl rounded-tr-sm bg-primary px-3 py-2 text-sm whitespace-pre-line text-primary-foreground">
        {text}
      </div>
    </div>
  );
}

function TypingBubble({ agent }: { agent: string }) {
  return (
    <div className="flex items-center gap-2 self-start" role="status">
      {agent && <AgentBadge agent={agent} />}
      <span className="inline-flex items-center gap-1 rounded-2xl rounded-tl-sm border bg-background px-3 py-2 text-sm text-muted-foreground">
        l’agent réfléchit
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
  );
}
