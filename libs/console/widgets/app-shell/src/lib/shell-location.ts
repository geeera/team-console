import { spaceLocationOf } from '@console/entities/project';

export type ShellArea =
  | 'space'
  | 'needs-you'
  | 'notices'
  | 'decisions'
  | 'overview'
  | 'analytics'
  | 'limits'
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
  // The operator area (#750) is reached from Settings and crumbs back to it.
  if (path === '/settings' || path.startsWith('/settings/') || path.startsWith('/admin/')) {
    return 'settings';
  }
  return 'other';
}
