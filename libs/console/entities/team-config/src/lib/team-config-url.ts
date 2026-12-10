import { isTeamRole, type TeamRole } from '@shared/contracts';

/** The Settings › Team page of a project (#688), for the links to it. */
export function teamSettingsUrlOf(slug: string): string {
  return `/settings/projects/${encodeURIComponent(slug)}/team`;
}

/** `?focus=` values the Team page acts on once it has loaded. */
export const TEAM_FOCUS_BUDGET = 'budget';

/**
 * Team opened at Limits with the monthly budget focused (#688): the Needs-you "Open budget" link (#1326). Router commands
 * and query apart, so a `routerLink` never encodes the `?` into the path.
 */
export function teamLimitsLinkOf(slug: string): {
  readonly path: string;
  readonly queryParams: Readonly<Record<string, string>>;
} {
  return { path: teamSettingsUrlOf(slug), queryParams: { focus: TEAM_FOCUS_BUDGET } };
}

/** The `#gates` fragment: the Rules group of the QA and review gates. */
export const TEAM_ANCHOR_GATES = 'gates';
const ROLE_ANCHOR_PREFIX = 'role-';

/** Where a `#role-<role>` or `#gates` fragment lands: the section to unfold, the row's id and its first control. */
export interface TeamAnchor {
  readonly section: 'roles' | 'rules';
  readonly id: string;
  /** The `data-control` of the first control in the row; the row has none for a member. */
  readonly control: string;
}

/** The fragment of a link to a role row (the team graph's «Настроить роль»). */
export function teamRoleAnchorOf(role: TeamRole): string {
  return `${ROLE_ANCHOR_PREFIX}${role}`;
}

/** Reads a URL fragment; anything that is not a known role or `gates` is `null`, so a wrong fragment does nothing. */
export function teamAnchorOf(fragment: string | null | undefined): TeamAnchor | null {
  if (fragment === TEAM_ANCHOR_GATES) {
    return { section: 'rules', id: TEAM_ANCHOR_GATES, control: 'gates.qa' };
  }
  if (fragment?.startsWith(ROLE_ANCHOR_PREFIX)) {
    const role = fragment.slice(ROLE_ANCHOR_PREFIX.length);
    if (isTeamRole(role)) {
      // Never-off roles have a locked but focusable switch; security has none, so its first control is the model.
      return {
        section: 'roles',
        id: fragment,
        control: role === 'security' ? `roles.${role}.model` : `roles.${role}.enabled`,
      };
    }
  }
  return null;
}
