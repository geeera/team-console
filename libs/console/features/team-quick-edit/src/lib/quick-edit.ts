import { documentOf, draftOf, hasNoSwitch, isNeverOff, withLeaf } from '@console/entities/team-config';
import {
  allowedModelsOf,
  type TeamConfig,
  type TeamConfigDto,
  type TeamModel,
  type TeamRole,
} from '@shared/contracts';

/** One quick edit: a role's switch or its model, never anything else (effort, limits and gates stay in Settings). */
export type QuickChange =
  | { readonly role: TeamRole; readonly key: 'enabled'; readonly value: boolean }
  | { readonly role: TeamRole; readonly key: 'model'; readonly value: TeamModel };

/**
 * What the details show in place of a switch: a working one, a lock with its reason (the roles the team cannot run
 * without), or nothing but the reason (`security`, which the security check alone switches).
 */
export type QuickSwitchKind = 'switch' | 'locked' | 'none';

export function quickSwitchKindOf(role: TeamRole): QuickSwitchKind {
  if (hasNoSwitch(role)) {
    return 'none';
  }
  return isNeverOff(role) ? 'locked' : 'switch';
}

/** The models the role may run on, in the allow-list's order: the same set the Worker's guard accepts. */
export function quickModelsOf(role: TeamRole): readonly TeamModel[] {
  return allowedModelsOf(role);
}

/**
 * Whether `change` may be sent over `view`: the Worker's owner signal, a switch the role has, a model of its list
 * and a role that is on. The server checks all of it again; this keeps the client from ever asking.
 */
export function isQuickChangeAllowed(view: TeamConfigDto, change: QuickChange): boolean {
  if (!view.canManage) {
    return false;
  }
  if (change.key === 'enabled') {
    return quickSwitchKindOf(change.role) === 'switch';
  }
  return view.resolved.roles[change.role].enabled && quickModelsOf(change.role).includes(change.value);
}

/** The value `change` replaces in `view`: what Undo sends back. */
export function quickPreviousOf(view: TeamConfigDto, change: QuickChange): QuickChange {
  const settings = view.resolved.roles[change.role];
  return change.key === 'enabled'
    ? { role: change.role, key: 'enabled', value: settings.enabled }
    : { role: change.role, key: 'model', value: settings.model };
}

export function isQuickNoop(view: TeamConfigDto, change: QuickChange): boolean {
  return quickPreviousOf(view, change).value === change.value;
}

/**
 * The complete document a quick edit saves: the revision `view` holds with one leaf changed, built the way
 * Settings › Team builds its save, so the history names exactly the one setting.
 */
export function quickDocumentOf(view: TeamConfigDto, change: QuickChange): TeamConfig {
  const draft = withLeaf(draftOf(view), `roles.${change.role}.${change.key}`, change.value);
  return documentOf(draft, view.config);
}

/** Whether a document path a 422 named is this role's (`roles.dev` or `roles.dev.model`). */
export function isFieldOfRole(field: string, role: TeamRole): boolean {
  return field === `roles.${role}` || field.startsWith(`roles.${role}.`);
}
