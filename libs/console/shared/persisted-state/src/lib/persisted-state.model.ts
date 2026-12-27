import type { ItemKind, SprintTarget } from '@shared/contracts';
import { isItemKind, SPRINT_TARGETS } from '@shared/contracts';

/**
 * Device-local UI state (ADR 0001, decision 23): where the owner was in every project space.
 * Nothing here ever leaves the device — the store has no HTTP dependency by design.
 */

export const PERSISTED_STATE_VERSION = 1;
export const PERSISTED_STATE_KEY = `tc.state.v${PERSISTED_STATE_VERSION}`;

/**
 * The console's look (#1160, ADR 0012), chosen per device in Settings › App. `pult` is the default since #1253 and
 * shows as `data-skin="pult"` on `<html>`; `classic` is Paper Desk, kept for a device that chose it. Only an explicit
 * choice is stored, so a device that never chose follows the default. The pre-paint script
 * `apps/console/public/skin-init.js` repeats the key and the value, and its spec keeps the two in step.
 */
export const SKINS = ['classic', 'pult'] as const;
export type Skin = (typeof SKINS)[number];
export const DEFAULT_SKIN: Skin = 'pult';

export function isSkin(value: unknown): value is Skin {
  return (SKINS as readonly unknown[]).includes(value);
}

/** The run page's view (#781 S3): the team graph («Схема») or the run's steps («Шаги»), chosen per device. */
export const TEAM_VIEWS = ['graph', 'steps'] as const;
export type TeamView = (typeof TEAM_VIEWS)[number];
export const DEFAULT_TEAM_VIEW: TeamView = 'graph';

export function isTeamView(value: unknown): value is TeamView {
  return (TEAM_VIEWS as readonly unknown[]).includes(value);
}

/**
 * An unsaved edit or an unsent comment on one task (#435), kept on the device so an Access re-login or an iOS
 * eviction never loses it. `edit` holds the title and details as typed; `savedAt` is when it was last typed.
 */
export interface TaskDraft {
  readonly edit?: { readonly title: string; readonly body: string; readonly baseVersion: number };
  readonly comment?: string;
  readonly savedAt: string;
}

/** At most this many tasks keep a draft per project; the oldest goes first. */
export const TASK_DRAFTS_MAX = 20;

/**
 * The one unsent "New task" draft a device keeps (#107), across project switches and an iOS eviction. `idempotencyKey`
 * is created once, with the draft, and kept across every retry, so a later send — however many times it was
 * retried — creates at most one item.
 */
export interface QuickTaskDraft {
  readonly slug: string;
  readonly title: string;
  readonly body: string;
  readonly kind: ItemKind;
  readonly sprintTarget: SprintTarget;
  readonly idempotencyKey: string;
  readonly savedAt: string;
}

export interface ProjectUiState {
  /** Relative to `/p/{slug}/`, e.g. `artifacts?type=decisions`; empty until the space was visited. */
  readonly lastPath: string;
  /** Scroll top of the document (the one scroll, #274) per screen, keyed by `scrollKeyOf(lastPath)`. */
  readonly scroll: Readonly<Record<string, number>>;
  readonly chatDraft: string;
  readonly boardTab?: string;
  /** Open board folders (#562), keyed like `BoardFolders.trackOf`: `sprint:12`, `backlog`. */
  readonly boardFolders?: readonly string[];
  /** Per item number (#435). */
  readonly taskDrafts?: Readonly<Record<string, TaskDraft>>;
}

export interface PersistedStateV1 {
  readonly version: typeof PERSISTED_STATE_VERSION;
  readonly activeSlug: string | null;
  /** Pin order is display order; pins are device-local, the registry has no such field. */
  readonly pinned: readonly string[];
  /** The "other projects" section of the switcher is folded. */
  readonly collapsed: boolean;
  readonly projects: Readonly<Record<string, ProjectUiState>>;
  /** One draft per device (#107): `undefined` once sent, cleared, or never started. */
  readonly quickTaskDraft?: QuickTaskDraft;
  /** Absent means the default (`classic`): a state written before #1179 stays valid. */
  readonly skin?: Skin;
  /** Absent means the default (`graph`): a state written before #1155 stays valid. */
  readonly teamView?: TeamView;
  /**
   * Whether the reader owned an account when last seen on this device (#1689); absent until known. A hint for the
   * shell's layout alone, never for access: the Worker decides that on every read.
   */
  readonly ownsAccount?: boolean;
  /** Whether the shell showed the row of «Остановить всё» (#1559) when last seen here; the same kind of hint. */
  readonly showsStop?: boolean;
}

export function emptyProjectUiState(): ProjectUiState {
  return { lastPath: '', scroll: {}, chatDraft: '' };
}

export function emptyPersistedState(): PersistedStateV1 {
  return { version: PERSISTED_STATE_VERSION, activeSlug: null, pinned: [], collapsed: false, projects: {} };
}

/** The scroll position belongs to the screen, not to its query or fragment. */
export function scrollKeyOf(path: string): string {
  const end = path.search(/[?#]/);
  return end === -1 ? path : path.slice(0, end);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isScrollMap(value: unknown): value is Record<string, number> {
  return (
    isRecord(value) && Object.values(value).every((top) => typeof top === 'number' && Number.isFinite(top))
  );
}

function isTaskDraft(value: unknown): value is TaskDraft {
  if (!isRecord(value) || typeof value['savedAt'] !== 'string') {
    return false;
  }
  const edit = value['edit'];
  const isEdit =
    edit === undefined ||
    (isRecord(edit) &&
      typeof edit['title'] === 'string' &&
      typeof edit['body'] === 'string' &&
      typeof edit['baseVersion'] === 'number' &&
      Number.isSafeInteger(edit['baseVersion']));
  return isEdit && (value['comment'] === undefined || typeof value['comment'] === 'string');
}

function isTaskDrafts(value: unknown): value is Record<string, TaskDraft> {
  return isRecord(value) && Object.values(value).every(isTaskDraft);
}

function isSprintTarget(value: unknown): value is SprintTarget {
  return (SPRINT_TARGETS as readonly unknown[]).includes(value);
}

export function isQuickTaskDraft(value: unknown): value is QuickTaskDraft {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value['slug'] === 'string' &&
    typeof value['title'] === 'string' &&
    typeof value['body'] === 'string' &&
    isItemKind(value['kind']) &&
    isSprintTarget(value['sprintTarget']) &&
    typeof value['idempotencyKey'] === 'string' &&
    typeof value['savedAt'] === 'string'
  );
}

export function isProjectUiState(value: unknown): value is ProjectUiState {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value['lastPath'] === 'string' &&
    isScrollMap(value['scroll']) &&
    typeof value['chatDraft'] === 'string' &&
    (value['boardTab'] === undefined || typeof value['boardTab'] === 'string') &&
    (value['boardFolders'] === undefined || isStringArray(value['boardFolders'])) &&
    (value['taskDrafts'] === undefined || isTaskDrafts(value['taskDrafts']))
  );
}

/**
 * Structural guard over whatever `localStorage` holds. Every field is type-checked; unknown slugs are
 * fine (pruned later against the project list), an unknown version or shape is not.
 */
export function isPersistedStateV1(value: unknown): value is PersistedStateV1 {
  if (!isRecord(value) || value['version'] !== PERSISTED_STATE_VERSION) {
    return false;
  }
  const activeSlug = value['activeSlug'];
  const projects = value['projects'];
  return (
    (activeSlug === null || typeof activeSlug === 'string') &&
    isStringArray(value['pinned']) &&
    typeof value['collapsed'] === 'boolean' &&
    isRecord(projects) &&
    Object.values(projects).every(isProjectUiState) &&
    (value['quickTaskDraft'] === undefined || isQuickTaskDraft(value['quickTaskDraft'])) &&
    (value['skin'] === undefined || isSkin(value['skin'])) &&
    (value['teamView'] === undefined || isTeamView(value['teamView'])) &&
    (value['ownsAccount'] === undefined || typeof value['ownsAccount'] === 'boolean') &&
    (value['showsStop'] === undefined || typeof value['showsStop'] === 'boolean')
  );
}

/** Whatever storage gives back becomes a valid state: garbage, an old version or a wrong shape start fresh. */
export function parsePersistedState(raw: string | null): PersistedStateV1 {
  return storedStateOf(raw) ?? emptyPersistedState();
}

/** The state storage holds; `null` when it holds none that is valid. */
export function storedStateOf(raw: string | null): PersistedStateV1 | null {
  if (raw === null || raw === '') {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Not JSON at all (a truncated write, another app's value): nothing to restore.
    return null;
  }
  return isPersistedStateV1(parsed) ? withoutRetiredKeys(parsed) : null;
}

/**
 * Project keys a device may still hold from an older console and nothing reads any more: `artifactFilter` went with
 * the Artifacts list (#1234). They are dropped on read, whatever their shape, so the next write leaves them behind and
 * an old value never resets the rest of the state.
 */
const RETIRED_PROJECT_KEYS: readonly string[] = ['artifactFilter'];

function withoutRetiredKeys(state: PersistedStateV1): PersistedStateV1 {
  const projects = Object.fromEntries(
    Object.entries(state.projects).map(([slug, project]) => {
      const kept = Object.fromEntries(
        Object.entries(project).filter(([key]) => !RETIRED_PROJECT_KEYS.includes(key)),
      ) as unknown as ProjectUiState;
      return [slug, kept];
    }),
  );
  return { ...state, projects };
}
