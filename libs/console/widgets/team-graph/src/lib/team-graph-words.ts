import type { TeamGraphNodeId, TeamGraphNodeView, TeamGraphTier } from '@console/entities/team-graph';
import { modelKeyOf } from '@console/entities/team-config';
import type { TeamModel, TeamRole } from '@shared/contracts';

/** A translate function as `TranslocoService.translate` is one: the seam that keeps the wording pure and testable. */
export type Translate = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export const nodeNameKeyOf = (id: TeamGraphNodeId): string => `teamGraph.node.${id}`;
export const modelNameKeyOf = (model: TeamModel): string => `teamConfig.model.${modelKeyOf(model)}`;
export const roleNameKeyOf = (role: TeamRole): string => `teamConfig.role.name.${role}`;

/** «обычные», «простые», «сложные» for the developer tiers; the role's own name otherwise. */
export function tierNameKeyOf(role: TeamRole): string {
  return role === 'dev' || role === 'dev-light' || role === 'dev-heavy'
    ? `teamGraph.tier.${role}`
    : roleNameKeyOf(role);
}

function tierSpeech(t: Translate, tier: TeamGraphTier, isGroup: boolean): string {
  const model = t(tier.isOff ? 'teamGraph.state.off' : modelNameKeyOf(tier.model));
  return isGroup ? t('teamGraph.a11y.tier', { tier: t(tierNameKeyOf(tier.role)), model }) : model;
}

/**
 * A node's accessible name: the stage, what it does now (failures included), its notes and last verdict, its model (or «выключена») per tier, its load and the stages
 * after it, so the edges are spoken without being seen. «Разработчики: в работе 2 · в очереди 1. обычные Sonnet 5,
 * простые Haiku 4.5, сложные выключена. загрузка 2 из 3. Дальше: QA, Ревью, Безопасность.»
 */
export function nodeLabelOf(t: Translate, node: TeamGraphNodeView): string {
  // Everything the node shows in words, so nothing it says is lost behind its accessible name.
  const parts: string[] = node.notes.map((note) => t(note.key, note.params));
  if (node.verdict !== null) {
    parts.push(t(node.verdict === 'APPROVED' ? 'teamGraph.gate.approved' : 'teamGraph.gate.changes'));
  }
  if (node.tiers.length > 0) {
    parts.push(node.tiers.map((tier) => tierSpeech(t, tier, node.tiers.length > 1)).join(', '));
  }
  if (node.load !== null) {
    parts.push(t('teamGraph.load', { n: node.load.running, cap: node.load.capacity }));
  }
  const config = parts.map((part) => `${part}. `).join('');
  const name = t(nodeNameKeyOf(node.id));
  const problems = [
    node.failed > 0 ? t('teamGraph.state.failed', { n: node.failed }) : null,
    node.lost > 0 ? t('teamGraph.state.lost', { n: node.lost }) : null,
  ].filter((part): part is string => part !== null);
  const state = [t(node.state.key, node.state.params), ...problems].join(', ');
  if (node.next.length === 0) {
    return t('teamGraph.a11y.nodeLast', { name, state, config }).trim();
  }
  const next = node.next.map((id) => t(nodeNameKeyOf(id))).join(', ');
  return t('teamGraph.a11y.node', { name, state, config, next });
}

/** «идёт 1 ч 12 мин» from the run's start to the last read; `null` before a run has started. */
export function elapsedOf(t: Translate, startedAt: string | null, nowMs: number): string | null {
  const since = startedAt === null ? Number.NaN : Date.parse(startedAt);
  if (!Number.isFinite(since) || nowMs <= 0) {
    return null;
  }
  const minutes = Math.max(0, Math.floor((nowMs - since) / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? t('teamGraph.hero.elapsedHours', { h, m }) : t('teamGraph.hero.elapsedMinutes', { m });
}
