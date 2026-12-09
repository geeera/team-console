import { glyphOfRole } from '@console/entities/team-graph';
import type { TeamGlyphName } from '@console/shared/ui';
import { isTeamRole, type ActorDto } from '@shared/contracts';

/**
 * The glyph of whoever wrote a task row (#1183, #1259, «Пульт»): you, or the team role's own glyph. The system, an
 * import and a name that is not a role have none.
 */
export function actorGlyphOf(actor: ActorDto): TeamGlyphName | null {
  if (actor.kind === 'owner') {
    return 'you';
  }
  return actor.kind === 'job' && isTeamRole(actor.name) ? glyphOfRole(actor.name) : null;
}

