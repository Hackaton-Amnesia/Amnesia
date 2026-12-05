'use client';

import { AgentInstructionsEditor } from './agent-instructions-editor';
import { STEERABLE_AGENTS } from './steering-utils';

/** Standing instructions of the 3 state agents and the supervisor (agent console « Consignes » tab). */
export function AgentInstructionsPanel({ by }: { by?: string }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {STEERABLE_AGENTS.map((agent) => (
        <AgentInstructionsEditor key={agent} agent={agent} by={by} />
      ))}
    </div>
  );
}
