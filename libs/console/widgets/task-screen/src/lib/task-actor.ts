import { nodeOfRole } from '@console/entities/team-graph';
import { roleHueOf, TEAM_GLYPH_FAMILY, type TeamGlyphName } from '@console/shared/ui';
import { isTeamRole, type ActorDto } from '@shared/contracts';

/**
 * The stage glyph of whoever wrote a task row (#1183, «Пульт»): you, or the team role's stage in the graph. The
 * system, a runner, an import and a helper role with no stage (the architect, the designers…) have none.
 */
export function actorGlyphOf(actor: ActorDto): TeamGlyphName | null {
  if (actor.kind === 'owner') {
    return 'you';
  }
  return actor.kind === 'job' && isTeamRole(actor.name) ? nodeOfRole(actor.name) : null;
}

/** The actor's family hue as a CSS value, `null` when it has no stage. */
export function actorHueOf(actor: ActorDto): string | null {
  const glyph = actorGlyphOf(actor);
  return glyph === null ? null : roleHueOf(TEAM_GLYPH_FAMILY[glyph]);
}
