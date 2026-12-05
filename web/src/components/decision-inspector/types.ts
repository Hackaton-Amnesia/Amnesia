// Data model of the decision inspector: one agent decision told as a story
// (signal -> forecast -> backtest -> agent reasoning -> proposal -> human).

import type { Action } from '@/lib/types';

export type StoryStepKind =
  'signal' | 'forecast' | 'backtest' | 'generation' | 'tool' | 'proposal' | 'human';

/** 'missing' = the API does not serve this piece yet; 'stub' = placeholder content from the engine. */
export type StoryStepStatus = 'ok' | 'warn' | 'error' | 'missing' | 'loading' | 'stub';

export interface StoryFact {
  label: string;
  value: string;
  tone?: 'good' | 'bad' | 'muted';
}

export interface StoryStep {
  id: string;
  kind: StoryStepKind;
  /** One line, plain French. */
  title: string;
  detail?: string;
  status: StoryStepStatus;
  /** Big numbers shown under the title. */
  facts?: StoryFact[];
  agent?: string;
  model?: string;
  latencyMs?: number;
  tokensIn?: number;
  tokensOut?: number;
  /** Series to draw (forecast step). */
  seriesId?: string;
  /** Langfuse observation URL when known. */
  url?: string;
}

export type PolicyCheckStatus = 'pass' | 'fail' | 'warn' | 'unknown';

export interface PolicyCheck {
  id: string;
  label: string;
  status: PolicyCheckStatus;
  detail: string;
}

export interface Alternative {
  id: string;
  /** Store id, or a label such as « Transfert dans l'État ». */
  label: string;
  /** Surplus at the median (on hand − 28-day median demand), null if unknown. */
  surplus: number | null;
  /** Why it was not chosen. */
  reason: string;
}

export interface HumanDecision {
  status: string;
  by?: string;
  qty?: number;
  at?: string;
}

export type DecisionStory = {
  action: Action;
  headline: string;
  /** One short line for the header (full labels and ids in `headline`). */
  shortHeadline: string;
  agent: string;
  /** Above-the-fold numbers (max 3), days to stockout, backtest summary. */
  keyFacts: StoryFact[];
  stockoutDays: number | null;
  metrics: string | null;
  steps: StoryStep[];
  checks: PolicyCheck[];
  alternatives: Alternative[];
  humanDecision: HumanDecision | null;
};
