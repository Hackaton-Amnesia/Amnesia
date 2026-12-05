'use client';

// Round nodes and curved arrows shared by both layouts. Arrowheads are real SVG <marker>s
// (markerEnd) defined per edge so the tip lands on the target circle at any stroke width.

import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Position,
  useInternalNode,
  type EdgeProps,
  type NodeProps,
} from '@xyflow/react';
import {
  AlertTriangleIcon,
  BotIcon,
  BoxIcon,
  CpuIcon,
  CrownIcon,
  FactoryIcon,
  TruckIcon,
  UserRoundIcon,
  type LucideIcon,
} from 'lucide-react';
import { createContext, useContext } from 'react';

import { NodeTooltip, NodeTooltipContent, NodeTooltipTrigger } from '@/components/node-tooltip';
import { cn } from '@/lib/utils';

import type { GEdge, GNode, NodeIcon } from './graph-types';
import { AgentBadge, useDecisionStory } from './inspector';
import { edgeGeometry } from './layout';
import { REAL_HEX, STUB_HEX } from './model';

// ---------------------------------------------------------------------------
// Interaction context
// ---------------------------------------------------------------------------

export interface GraphInteraction {
  /** Neighbourhood highlight: everything else is dimmed. */
  highlight: { nodes: Set<string>; edges: Set<string> } | null;
  selectedNodeId: string | null;
  selectedActionId: string | null;
  focusNodeId: string | null;
  focusActionId: string | null;
  hoveredEdgeId: string | null;
  setHoveredEdge: (id: string | null) => void;
  onDecision: (actionId: string) => void;
}

export const InteractionContext = createContext<GraphInteraction>({
  highlight: null,
  selectedNodeId: null,
  selectedActionId: null,
  focusNodeId: null,
  focusActionId: null,
  hoveredEdgeId: null,
  setHoveredEdge: () => {},
  onDecision: () => {},
});

const ICONS: Record<NodeIcon, LucideIcon> = {
  factory: FactoryIcon,
  cpu: CpuIcon,
  bot: BotIcon,
  user: UserRoundIcon,
  box: BoxIcon,
  crown: CrownIcon,
  alert: AlertTriangleIcon,
  truck: TruckIcon,
};

/** Keyframes for the flowing dashes of pending decisions (no global CSS edit). */
export function GraphStyles() {
  return (
    <style>{`
      @keyframes network-flow { to { stroke-dashoffset: -34; } }
      .network-flow { animation: network-flow 0.9s linear infinite; }
      @keyframes network-pulse { 0% { transform: scale(1); opacity: .55 } 100% { transform: scale(1.35); opacity: 0 } }
      .network-pulse { animation: network-pulse 1.6s ease-out infinite; }
      .react-flow__node-circle { cursor: pointer; }
    `}</style>
  );
}

function StageBadge({ stage }: { stage: 'real' | 'stub' }) {
  return (
    <span
      className="absolute -top-3 left-1/2 z-10 -translate-x-1/2 rounded-full px-2 py-0.5 text-xs font-bold whitespace-nowrap text-white shadow"
      style={{ backgroundColor: stage === 'real' ? REAL_HEX : STUB_HEX }}
      title={
        stage === 'real'
          ? 'Sortie réelle du moteur'
          : 'Contenu de démonstration : pas une sortie réelle des agents'
      }
    >
      {stage === 'real' ? 'réel' : 'démonstration'}
    </span>
  );
}

function DecisionHeadline({ actionId, fallback }: { actionId: string; fallback?: string }) {
  const story = useDecisionStory(actionId);
  return <>{story?.headline ?? fallback ?? actionId}</>;
}

// ---------------------------------------------------------------------------
// Circle node
// ---------------------------------------------------------------------------

export function CircleNode({ id, data }: NodeProps<GNode>) {
  const ctx = useContext(InteractionContext);
  const v = data.visual;
  const d = v.r * 2;
  const actionId = data.entity.type === 'decision' ? data.entity.actionId : null;
  const dim = !!ctx.highlight && !ctx.highlight.nodes.has(id);
  if (data.ghost) {
    return (
      <div className="pointer-events-none relative" style={{ width: d, height: d, opacity: 0.08 }}>
        <div className="absolute inset-0 rounded-full border-4 border-dashed" style={{ borderColor: v.ring }} />
        <Handle type="source" position={Position.Right} isConnectable={false} className="!top-1/2 !left-1/2 !opacity-0" />
        <Handle type="target" position={Position.Left} isConnectable={false} className="!top-1/2 !left-1/2 !opacity-0" />
      </div>
    );
  }
  const selected = ctx.selectedNodeId === id || (!!actionId && ctx.selectedActionId === actionId);
  const focused = ctx.focusNodeId === id || (!!actionId && ctx.focusActionId === actionId);
  const Icon = v.icon ? ICONS[v.icon] : null;
  const big = v.r >= 44;
  const right = v.captionSide === 'right';

  return (
    <NodeTooltip>
      <NodeTooltipTrigger>
        <div
          className="relative transition-opacity duration-300"
          style={{ width: d, height: d, opacity: dim ? 0.15 : 1 }}
        >
          {(v.pulse || focused) && (
            <span
              className="network-pulse pointer-events-none absolute inset-0 rounded-full"
              style={{ backgroundColor: focused ? '#f59e0b' : v.ring }}
            />
          )}
          {(selected || focused) && (
            <span
              className="pointer-events-none absolute -inset-2.5 rounded-full border-4"
              style={{ borderColor: focused ? '#f59e0b' : '#0f172a' }}
            />
          )}
          <div
            className="absolute inset-0 flex flex-col items-center justify-center rounded-full shadow-md"
            style={{
              backgroundColor: v.fill,
              border: `${v.ringWidth}px ${v.dashedRing ? 'dashed' : 'solid'} ${v.ring}`,
              color: v.textColor,
            }}
          >
            {Icon && !v.text && <Icon className={big ? 'size-9' : 'size-6'} strokeWidth={2.2} />}
            {Icon && v.text && <Icon className="mb-0.5 size-4 opacity-80" />}
            {v.text && (
              <span className={cn('num leading-none font-bold', v.r >= 44 ? 'text-2xl' : v.r >= 32 ? 'text-xl' : 'text-base')}>
                {v.text}
              </span>
            )}
            {v.textSmall && (
              <span className="num mt-0.5 text-[11px] leading-none font-medium opacity-80">{v.textSmall}</span>
            )}
          </div>
          {v.stage && <StageBadge stage={v.stage} />}
          <div
            className={cn(
              'pointer-events-none absolute flex flex-col gap-0.5',
              right
                ? 'top-1/2 left-full ml-3 w-[250px] -translate-y-1/2 items-start text-left'
                : 'top-full left-1/2 mt-2 -translate-x-1/2 items-center text-center whitespace-nowrap',
            )}
          >
            <span className={cn('leading-tight font-semibold text-foreground', right ? 'num text-base' : 'text-lg')}>
              {v.caption}
            </span>
            {v.captionSmall && <span className="num text-xs font-medium text-muted-foreground">{v.captionSmall}</span>}
            {v.sub?.map((line, i) => (
              <span key={i} className={cn('num text-sm leading-tight text-muted-foreground', right && 'text-[13px]')}>
                {line}
              </span>
            ))}
            {v.agent && (
              <span className="mt-0.5">
                <AgentBadge agent={v.agent} size="sm" />
              </span>
            )}
          </div>
          <Handle
            type="source"
            position={Position.Right}
            isConnectable={false}
            className="!pointer-events-none !top-1/2 !left-1/2 !opacity-0"
          />
          <Handle
            type="target"
            position={Position.Left}
            isConnectable={false}
            className="!pointer-events-none !top-1/2 !left-1/2 !opacity-0"
          />
        </div>
      </NodeTooltipTrigger>
      <NodeTooltipContent position={Position.Top} className="max-w-sm text-sm">
        {actionId ? <DecisionHeadline actionId={actionId} fallback={data.tooltip} /> : data.tooltip}
      </NodeTooltipContent>
    </NodeTooltip>
  );
}

// ---------------------------------------------------------------------------
// Curved edge between two circles
// ---------------------------------------------------------------------------

export function arrowLength(width: number): number {
  return Math.max(18, width * 2.3);
}

export function CurveEdge({ id, source, target, data }: EdgeProps<GEdge>) {
  const ctx = useContext(InteractionContext);
  const s = useInternalNode<GNode>(source);
  const t = useInternalNode<GNode>(target);
  if (!s || !t || !data) return null;
  const rs = s.data.visual.r;
  const rt = t.data.visual.r;
  const sc = { x: s.internals.positionAbsolute.x + rs, y: s.internals.positionAbsolute.y + rs };
  const tc = { x: t.internals.positionAbsolute.x + rt, y: t.internals.positionAbsolute.y + rt };
  const L = arrowLength(data.width);
  const g = edgeGeometry(sc, rs, tc, rt, data.curvature, data.arrow ? 0.8 * L + 3 : 2);
  const dim = !!ctx.highlight && !ctx.highlight.edges.has(id);
  const isDecision = !!data.actionId && data.special !== 'replaced';
  const selected = isDecision && ctx.selectedActionId === data.actionId;
  const focused = isDecision && ctx.focusActionId === data.actionId;
  const hovered = ctx.hoveredEdgeId === id;
  const markerId = `nm-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const opacity = data.ghost ? 0.06 : dim ? 0.08 : data.opacity;

  return (
    <>
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX={2}
          refY={5}
          markerUnits="userSpaceOnUse"
          markerWidth={L}
          markerHeight={L}
          orient="auto"
        >
          <path d="M0,0 L10,5 L0,10 z" fill={data.color} />
        </marker>
      </defs>
      <g style={{ opacity, transition: 'opacity 300ms' }}>
        {(selected || focused || hovered) && (
          <path
            d={g.path}
            fill="none"
            stroke={focused ? '#f59e0b' : data.color}
            strokeOpacity={0.3}
            strokeWidth={data.width + 16}
            strokeLinecap="round"
          />
        )}
        {data.band && (
          <path
            d={g.path}
            fill="none"
            stroke={data.color}
            strokeOpacity={0.16}
            strokeWidth={data.band}
            strokeLinecap="round"
            className="pointer-events-none"
          />
        )}
        <BaseEdge
          id={id}
          path={g.path}
          markerEnd={data.arrow ? `url(#${markerId})` : undefined}
          interactionWidth={Math.max(26, data.band ?? 0)}
          style={{
            stroke: data.color,
            strokeWidth: selected ? data.width + 2 : data.width,
            strokeDasharray: data.dash,
            strokeLinecap: data.dash?.startsWith('1 ') ? 'round' : 'butt',
            cursor: isDecision ? 'pointer' : 'default',
          }}
        />
        {data.flowing && !data.ghost && (
          <path
            d={g.path}
            fill="none"
            stroke="#ffffff"
            strokeWidth={Math.max(1.6, data.width * 0.42)}
            strokeDasharray="4 13"
            strokeLinecap="round"
            className="network-flow pointer-events-none"
          />
        )}
      </g>
      {!data.ghost && (data.label || data.agent || (hovered && data.actionId)) && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-auto absolute flex flex-col items-center gap-0.5"
            style={{
              transform: `translate(-50%, -50%) translate(${g.mx}px, ${g.my}px)`,
              zIndex: selected || hovered ? 20 : focused ? 15 : 5,
              opacity: dim ? 0.1 : 1,
              transition: 'opacity 300ms',
            }}
            onMouseEnter={() => ctx.setHoveredEdge(id)}
            onMouseLeave={() => ctx.setHoveredEdge(null)}
          >
            {data.label && (
              <button
                type="button"
                disabled={!data.actionId}
                onClick={() => data.actionId && ctx.onDecision(data.actionId)}
                className={cn(
                  'num rounded-md border-2 bg-background px-2 py-0.5 text-base font-bold whitespace-nowrap shadow-sm transition-transform enabled:cursor-pointer enabled:hover:scale-110',
                  data.strike && 'line-through opacity-70',
                  selected && 'scale-110 ring-4 ring-primary/30',
                )}
                style={{ borderColor: data.color, color: data.special === 'replaced' ? data.color : undefined }}
              >
                {data.label}
              </button>
            )}
            {data.agent && <AgentBadge agent={data.agent} size="sm" />}
            {hovered && data.actionId && (
              <div className="absolute bottom-full mb-2 w-72 rounded-md bg-primary p-2 text-sm text-primary-foreground shadow-lg">
                <DecisionHeadline actionId={data.actionId} />
              </div>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const nodeTypes = { circle: CircleNode };
export const edgeTypes = { curve: CurveEdge };
