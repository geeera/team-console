import type { LinkRecorder } from '@worker/gate';

/**
 * Whose link records the GitHub-tracker judgement trusts (#1556 T10): the `LINK_RECORDERS` var, a JSON object of a
 * repository's numeric GitHub id to the team app's bot login (`{"123": "acme-team[bot]"}`). Server configuration, never
 * a column a request could reach. Absent, malformed or silent about the repository: no recorder, so every judgement
 * of it requires SECURITY.
 */

const REPOSITORY_ID = /^[1-9][0-9]{0,18}$/;
// A GitHub App's bot login: its slug (lower-case letters, digits, dashes) and `[bot]`.
const BOT_LOGIN = /^[a-z0-9][a-z0-9-]{0,38}\[bot\]$/;

export type LinkRecorders =
  | { readonly kind: 'ok'; readonly byRepository: ReadonlyMap<string, string> }
  | { readonly kind: 'absent' }
  | { readonly kind: 'malformed' };

/** The var strictly parsed: one bad key or value makes the whole of it malformed, never partly trusted. */
export function linkRecordersOf(raw: string | undefined): LinkRecorders {
  if (raw === undefined || raw.trim() === '') {
    return { kind: 'absent' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return { kind: 'malformed' };
    }
    throw error;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'malformed' };
  }
  const byRepository = new Map<string, string>();
  for (const [id, login] of Object.entries(parsed)) {
    if (!REPOSITORY_ID.test(id) || typeof login !== 'string' || !BOT_LOGIN.test(login)) {
      return { kind: 'malformed' };
    }
    byRepository.set(id, login);
  }
  return { kind: 'ok', byRepository };
}

/** The recorder of repository `repositoryId`, or why the console knows none (shown as a SECURITY reason). */
export function linkRecorderOf(recorders: LinkRecorders, repositoryId: number): LinkRecorder {
  switch (recorders.kind) {
    case 'absent':
      return { kind: 'none', why: 'the console has no link recorder configured (LINK_RECORDERS)' };
    case 'malformed':
      return {
        kind: 'none',
        why: 'the console’s link recorder configuration (LINK_RECORDERS) cannot be read',
      };
    case 'ok': {
      const login = recorders.byRepository.get(String(repositoryId));
      return login === undefined
        ? {
            kind: 'none',
            why: 'the console has no link recorder configured for this repository (LINK_RECORDERS)',
          }
        : { kind: 'known', login };
    }
  }
}
