'use client';

// React Flow canvas for a GraphSpec: draggable round nodes, curved arrows, zoom controls,
// optional minimap, PNG export, fit view when the visible set changes.

import {
  Background,
  ControlButton,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  useReactFlow,
  type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ImageDownIcon, MapIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { exportGraphPng } from './export-png';
import {
  edgeTypes,
  GraphStyles,
  InteractionContext,
  nodeTypes,
  type GraphInteraction,
} from './graph-elements';
import type { GEdge, GNode, GraphSpec, SpecNode } from './graph-types';

function FitOnChange({ fitKey }: { fitKey: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    // Wait for the new nodes to be rendered (and edge labels laid out) before fitting.
    const t = setTimeout(() => {
      void fitView({ padding: 0.3, duration: 400 });
    }, 260);
    return () => clearTimeout(t);
  }, [fitKey, fitView]);
  return null;
}

export interface GraphCanvasProps {
  spec: GraphSpec;
  /** Changes when the layout is recomputed: dragged positions are reset. */
  layoutKey: string;
  /** Changes when the viewport should re-fit (mode, filters). */
  fitKey: string;
  interaction: GraphInteraction;
  onNodeClick: (node: SpecNode) => void;
  onPaneClick: () => void;
  exportTitle: string;
  exportFile: string;
  overlay?: ReactNode;
}

type Drag = { key: string; pos: Record<string, { x: number; y: number }> };

export function GraphCanvas({
  spec,
  layoutKey,
  fitKey,
  interaction,
  onNodeClick,
  onPaneClick,
  exportTitle,
  exportFile,
  overlay,
}: GraphCanvasProps) {
  const [drag, setDrag] = useState<Drag>({ key: layoutKey, pos: {} });
  const [miniMap, setMiniMap] = useState(false);
  const dragged = useMemo(() => (drag.key === layoutKey ? drag.pos : {}), [drag, layoutKey]);

  const nodes = useMemo<GNode[]>(
    () =>
      spec.nodes.map((n) => {
        const r = n.data.visual.r;
        return {
          id: n.id,
          type: 'circle',
          position: dragged[n.id] ?? { x: n.x - r, y: n.y - r },
          width: r * 2,
          height: r * 2,
          data: n.data,
          selectable: false,
          zIndex: n.data.entity.type === 'decision' ? 3 : 2,
        };
      }),
    [spec.nodes, dragged],
  );

  const edges = useMemo<GEdge[]>(
    () =>
      spec.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'curve',
        data: e.data,
        selectable: false,
        zIndex: e.data.special === 'structural' ? 0 : e.data.flowing ? 2 : 1,
      })),
    [spec.edges],
  );

  const onNodesChange = useCallback<OnNodesChange<GNode>>(
    (changes) => {
      const moves = changes.getByType('position').filter((c) => c.position);
      if (!moves.length) return;
      setDrag((prev) => {
        const pos = { ...(prev.key === layoutKey ? prev.pos : {}) };
        for (const m of moves) if (m.position) pos[m.id] = m.position;
        return { key: layoutKey, pos };
      });
    },
    [layoutKey],
  );

  const handleExport = () => {
    const current = spec.nodes
      .filter((n) => !n.data.ghost)
      .map((n) => {
        const p = dragged[n.id];
        const r = n.data.visual.r;
        return p ? { ...n, x: p.x + r, y: p.y + r } : n;
      });
    exportGraphPng(
      current,
      spec.edges.filter((e) => !e.data.ghost),
      exportTitle,
      exportFile,
    );
  };

  return (
    <InteractionContext.Provider value={interaction}>
      <GraphStyles />
      <ReactFlow<GNode, GEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        fitView
        fitViewOptions={{ padding: 0.3 }}
        minZoom={0.15}
        maxZoom={2.5}
        nodesConnectable={false}
        elementsSelectable={false}
        nodesDraggable
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, node) => {
          const n = spec.nodes.find((x) => x.id === node.id);
          if (n && !n.data.ghost) onNodeClick(n);
        }}
        onEdgeClick={(_, edge) => {
          if (edge.data?.actionId && !edge.data.ghost) interaction.onDecision(edge.data.actionId);
        }}
        onEdgeMouseEnter={(_, edge) => interaction.setHoveredEdge(edge.id)}
        onEdgeMouseLeave={() => interaction.setHoveredEdge(null)}
        onPaneClick={onPaneClick}
      >
        <Background gap={28} size={1.2} />
        <Controls
          showInteractive={false}
          position="bottom-right"
          fitViewOptions={{ padding: 0.3, duration: 400 }}
        >
          <ControlButton
            onClick={() => setMiniMap((m) => !m)}
            title={miniMap ? 'Masquer la mini-carte' : 'Afficher la mini-carte'}
          >
            <MapIcon />
          </ControlButton>
          <ControlButton onClick={handleExport} title="Exporter en PNG">
            <ImageDownIcon />
          </ControlButton>
        </Controls>
        {miniMap && (
          <MiniMap<GNode>
            position="bottom-left"
            pannable
            zoomable
            nodeBorderRadius={999}
            nodeColor={(n) => n.data.visual.ring}
          />
        )}
        {overlay && <Panel position="top-left">{overlay}</Panel>}
        <FitOnChange fitKey={fitKey} />
      </ReactFlow>
    </InteractionContext.Provider>
  );
}
