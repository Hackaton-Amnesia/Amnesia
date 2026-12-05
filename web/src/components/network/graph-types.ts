// Shared node / edge data for both layouts. Visuals are plain values so the same data drives
// the React Flow components and the canvas PNG export.

import type { Edge, Node } from '@xyflow/react';

import type { FlowNode, StateId } from '@/lib/types';

import type { AgentStats, SignalRec, StageKind } from './model';

export type NodeIcon = 'factory' | 'cpu' | 'bot' | 'user' | 'box' | 'crown' | 'alert' | 'truck';

export interface CircleVisual {
  r: number;
  fill: string;
  ring: string;
  ringWidth: number;
  /** Big text inside the circle (number / code). */
  text?: string;
  textColor: string;
  /** Small text inside, under `text`. */
  textSmall?: string;
  icon?: NodeIcon;
  /** Label outside the circle. */
  caption: string;
  captionSmall?: string;
  sub?: string[];
  captionSide?: 'bottom' | 'right';
  agent?: string;
  stage?: StageKind;
  pulse?: boolean;
  dashedRing?: boolean;
}

export type NodeEntity =
  | { type: 'store'; id: string; flow: FlowNode }
  | { type: 'hub'; state: StateId; flow: FlowNode }
  | { type: 'supplier' }
  | { type: 'decision'; actionId: string }
  | { type: 'agent'; agent: string; stats: AgentStats | null }
  | { type: 'signal'; signal: SignalRec }
  | { type: 'step'; title: string; lines: string[] };

export interface GNodeData extends Record<string, unknown> {
  visual: CircleVisual;
  entity: NodeEntity;
  tooltip?: string;
  /** Replay: not revealed yet, drawn as a faint placeholder so the viewport stays still. */
  ghost?: boolean;
}

export interface GEdgeData extends Record<string, unknown> {
  color: string;
  width: number;
  /** Translucent outer band width (q90). */
  band?: number;
  dash?: string;
  flowing?: boolean;
  opacity: number;
  curvature: number;
  arrow: boolean;
  label?: string;
  agent?: string;
  /** Plain-French description shown on hover / selection. */
  sentence?: string;
  actionId?: string;
  special?: 'replaced' | 'structural' | 'cause';
  strike?: boolean;
  ghost?: boolean;
}

export type GNode = Node<GNodeData, 'circle'>;
export type GEdge = Edge<GEdgeData, 'curve'>;

export interface SpecNode {
  id: string;
  /** Center position. */
  x: number;
  y: number;
  data: GNodeData;
}

export interface SpecEdge {
  id: string;
  source: string;
  target: string;
  data: GEdgeData;
}

export interface GraphSpec {
  nodes: SpecNode[];
  edges: SpecEdge[];
}
