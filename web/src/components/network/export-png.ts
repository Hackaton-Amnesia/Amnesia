// PNG export without dependency: the graph is redrawn on a 2D canvas from the same visual data
// (circles, curved arrows, labels), at 2x for slides.

import { agentLabel } from '@/components/agents/format';

import type { SpecEdge, SpecNode } from './graph-types';
import { edgeGeometry } from './layout';
import { REAL_HEX, STUB_HEX } from './model';

function arrowLength(width: number): number {
  return Math.max(18, width * 2.3);
}

export function exportGraphPng(nodes: SpecNode[], edges: SpecEdge[], title: string, fileName: string): void {
  if (!nodes.length) return;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pad = 160;
  const minX = Math.min(...nodes.map((n) => n.x - n.data.visual.r)) - pad;
  const maxX = Math.max(...nodes.map((n) => n.x + n.data.visual.r + (n.data.visual.captionSide === 'right' ? 230 : 0))) + pad;
  const minY = Math.min(...nodes.map((n) => n.y - n.data.visual.r)) - pad;
  const maxY = Math.max(...nodes.map((n) => n.y + n.data.visual.r)) + pad + 60;
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil((maxX - minX) * scale);
  canvas.height = Math.ceil((maxY - minY) * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale, scale);
  ctx.translate(-minX, -minY);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
  const font = (size: number, weight = 400) => `${weight} ${size}px ui-sans-serif, system-ui, sans-serif`;

  ctx.fillStyle = '#0f172a';
  ctx.font = font(26, 700);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(title, minX + 24, minY + 20);

  // Edges
  for (const e of edges) {
    const s = byId.get(e.source);
    const t = byId.get(e.target);
    if (!s || !t) continue;
    const d = e.data;
    const L = arrowLength(d.width);
    const g = edgeGeometry(s, s.data.visual.r, t, t.data.visual.r, d.curvature, d.arrow ? 0.8 * L + 3 : 2);
    ctx.save();
    ctx.globalAlpha = d.opacity;
    const curve = () => {
      ctx.beginPath();
      ctx.moveTo(g.sx, g.sy);
      ctx.quadraticCurveTo(g.cx, g.cy, g.tx, g.ty);
    };
    if (d.band) {
      ctx.strokeStyle = d.color;
      ctx.globalAlpha = d.opacity * 0.16;
      ctx.lineWidth = d.band;
      ctx.lineCap = 'round';
      curve();
      ctx.stroke();
      ctx.globalAlpha = d.opacity;
    }
    ctx.strokeStyle = d.color;
    ctx.lineWidth = d.width;
    ctx.lineCap = 'butt';
    ctx.setLineDash(d.dash ? d.dash.split(' ').map(Number) : []);
    curve();
    ctx.stroke();
    ctx.setLineDash([]);
    if (d.arrow) {
      // Tangent at the end of the quadratic curve: end - control.
      const ang = Math.atan2(g.ty - g.cy, g.tx - g.cx);
      ctx.translate(g.tx, g.ty);
      ctx.rotate(ang);
      ctx.fillStyle = d.color;
      ctx.beginPath();
      ctx.moveTo(-0.2 * L, -0.5 * L);
      ctx.lineTo(0.8 * L, 0);
      ctx.lineTo(-0.2 * L, 0.5 * L);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    const label = [d.label, d.agent ? agentLabel(d.agent) : null].filter(Boolean).join('  ·  ');
    if (label) {
      ctx.font = font(15, 700);
      const w = ctx.measureText(label).width + 14;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = d.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(g.mx - w / 2, g.my - 13, w, 26, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, g.mx, g.my + 1);
    }
  }

  // Nodes
  for (const n of nodes) {
    const v = n.data.visual;
    ctx.save();
    ctx.beginPath();
    ctx.arc(n.x, n.y, v.r, 0, Math.PI * 2);
    ctx.fillStyle = v.fill.length === 9 ? '#ffffff' : v.fill;
    ctx.fill();
    if (v.fill.length === 9) {
      ctx.fillStyle = v.fill;
      ctx.fill();
    }
    ctx.lineWidth = v.ringWidth;
    ctx.strokeStyle = v.ring;
    ctx.setLineDash(v.dashedRing ? [8, 6] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = v.textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const glyph: Record<string, string> = { cpu: '⚙', user: 'H', crown: '★', box: '▣', factory: 'F', bot: 'IA', alert: '!', truck: 'T' };
    const inner = v.text ?? (v.icon ? glyph[v.icon] : '');
    ctx.font = font(v.r >= 44 ? 24 : v.r >= 32 ? 20 : 15, 700);
    ctx.fillText(inner, n.x, n.y - (v.textSmall ? 6 : 0));
    if (v.textSmall) {
      ctx.font = font(11, 500);
      ctx.fillText(v.textSmall, n.x, n.y + 13);
    }
    const lines: [string, number, number, string][] = [
      [v.caption, 17, 600, '#0f172a'],
      ...(v.captionSmall ? ([[v.captionSmall, 12, 500, '#64748b']] as [string, number, number, string][]) : []),
      ...(v.sub ?? []).map((s) => [s, 13, 400, '#475569'] as [string, number, number, string]),
    ];
    const right = v.captionSide === 'right';
    let y = right ? n.y - (lines.length * 17) / 2 + 8 : n.y + v.r + 16;
    for (const [text, size, weight, color] of lines) {
      ctx.font = font(size, weight);
      ctx.fillStyle = color;
      ctx.textAlign = right ? 'left' : 'center';
      ctx.fillText(text, right ? n.x + v.r + 12 : n.x, y);
      y += size + 5;
    }
    if (v.stage) {
      const txt = v.stage === 'real' ? 'réel' : 'démonstration';
      ctx.font = font(12, 700);
      const w = ctx.measureText(txt).width + 14;
      ctx.fillStyle = v.stage === 'real' ? REAL_HEX : STUB_HEX;
      ctx.beginPath();
      ctx.roundRect(n.x - w / 2, n.y - v.r - 12, w, 20, 10);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.fillText(txt, n.x, n.y - v.r - 2);
    }
    ctx.restore();
  }

  const a = document.createElement('a');
  a.download = fileName;
  a.href = canvas.toDataURL('image/png');
  a.click();
}
