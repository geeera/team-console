import { itemNumberOfSegment } from '@console/entities/item';
import { isVisibleSpaceSection, spaceLocationOf } from '@console/entities/project';

export type ShellArea =
  | 'space'
  | 'needs-you'
  | 'notices'
  | 'decisions'
  | 'overview'
  | 'analytics'
  | 'limits'
  | 'stop'
  | 'settings'
  | 'other';

/** Which part of the app a router URL shows, for the phone title and the sidebar's current marks. */
export function shellAreaOf(url: string): ShellArea {
  if (spaceLocationOf(url) !== null) {
    return 'space';
  }
  const path = url.split(/[?#]/, 1)[0] ?? '';
  if (path === '/needs-you' || path.startsWith('/needs-you/')) {
    return 'needs-you';
  }
  if (path === '/notices') {
    return 'notices';
  }
  if (path === '/decisions' || path === '/decisions/import') {
    return 'decisions';
  }
  if (path === '/overview' || path.startsWith('/overview/')) {
    return 'overview';
  }
  if (path === '/analytics') {
    return 'analytics';
  }
  if (path === '/limits') {
    return 'limits';
  }
  if (path === '/stop') {
    return 'stop';
  }
  // The operator area (#750) is reached from Settings and crumbs back to it.
  if (path === '/settings' || path.startsWith('/settings/') || path.startsWith('/admin/')) {
    return 'settings';
  }
  return 'other';
}

/** What names a cross-project area: the phone top bar and the window title (#1517 P2-9) say the same. */
const AREA_PAGE_TITLES: Readonly<Partial<Record<ShellArea, string>>> = {
  'needs-you': 'shell.needsYou',
  notices: 'shell.notices',
  decisions: 'shell.decisions',
  overview: 'shell.overview',
  analytics: 'shell.analytics',
  limits: 'shell.limits',
  stop: 'shell.stop',
  settings: 'shell.settings',
};

/** The copy key that names an area, or `null` for a project space and any other screen. */
export function areaTitleKeyOf(area: ShellArea): string | null {
  return AREA_PAGE_TITLES[area] ?? null;
}

/** Screens inside a project space that are not tabs but have a name of their own. */
const SPACE_PAGE_TITLES: ReadonlyMap<string, string> = new Map([
  ['run', 'teamGraph.title'],
  ['find', 'find.title'],
]);

/**
 * Screens named by the number in their own URL (`/p/:slug/t/:n`, `/p/:slug/prs/:number`, #1548): the window title
 * takes the number from the route alone, never a task's or PR's own title text.
 */
const NUMBERED_SPACE_PAGE_TITLES: ReadonlyMap<string, string> = new Map([
  ['t', 'item.windowTitle'],
  ['prs', 'gate.pr.windowTitle'],
]);

/** What names a screen in the window title: the screen's copy key and, inside a space, the project. */
export interface PageTitleSource {
  /** `null` where the project's name (or the app's) is the whole title: an unrecognised path. */
  readonly key: string | null;
  readonly slug: string | null;
  /** The `{{n}}` a numbered screen's key needs (a task or PR number from the URL); `null` for every other key. */
  readonly n: number | null;
}

export function pageTitleSourceOf(url: string): PageTitleSource {
  const space = spaceLocationOf(url);
  if (space === null) {
    return { key: areaTitleKeyOf(shellAreaOf(url)), slug: null, n: null };
  }
  const [segment, numberSegment] = space.path.split(/[/?#]/);
  const numberedKey = NUMBERED_SPACE_PAGE_TITLES.get(segment ?? '');
  if (numberedKey !== undefined) {
    const n = itemNumberOfSegment(numberSegment);
    return n === null ? { key: null, slug: space.slug, n: null } : { key: numberedKey, slug: space.slug, n };
  }
  const key = isVisibleSpaceSection(segment ?? '')
    ? `space.${segment}`
    : (SPACE_PAGE_TITLES.get(segment ?? '') ?? null);
  return { key, slug: space.slug, n: null };
}

/** «Доска · Team Console — Team Console Dev»: the screen, then its project, then the app. */
export function documentTitleOf(appName: string, page: string | null, project: string | null): string {
  const where = [page, project].filter((part): part is string => part !== null && part !== '').join(' · ');
  return where === '' ? appName : `${where} — ${appName}`;
}
