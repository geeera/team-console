import { Route } from '@angular/router';
import { projectExists, restoreLastPlace } from './shell.guards';

/**
 * The routing tree (architect note on #23). Order matters: the guarded `p/:slug` must come before
 * the unguarded one that renders "project not found" — `app.spec.ts` asserts it.
 */
export const appRoutes: Route[] = [
  { path: '', pathMatch: 'full', canMatch: [restoreLastPlace], children: [] },
  {
    path: 'p/:slug',
    canMatch: [projectExists],
    loadComponent: () => import('@console/pages/project-space').then((m) => m.ProjectSpacePage),
    loadChildren: () => import('@console/pages/project-space').then((m) => m.projectSpaceChildRoutes),
  },
  {
    // The fallback for the same path: unknown or archived slug, any screen below it, the URL kept as typed.
    path: 'p/:slug',
    data: { reason: 'project' },
    loadComponent: () => import('@console/pages/project-not-found').then((m) => m.ProjectNotFoundPage),
    children: [{ path: '**', children: [] }],
  },
  { path: 'needs-you', loadComponent: () => import('@console/pages/needs-you').then((m) => m.NeedsYouPage) },
  // The account owner's notices (#793 slice 5): where a notice push leads.
  { path: 'notices', loadComponent: () => import('@console/pages/notices').then((m) => m.NoticesPage) },
  // The decision log (#1327): every owner decision, searchable; a member sees scope and design of their projects.
  { path: 'decisions', loadComponent: () => import('@console/pages/decisions').then((m) => m.DecisionsPage) },
  {
    path: 'decisions/import',
    loadComponent: () => import('@console/pages/decisions').then((m) => m.DecisionsImportPage),
  },
  { path: 'overview', loadComponent: () => import('@console/pages/overview').then((m) => m.OverviewPage) },
  // Delivery and quality of one project or of all (#783); `?project=&range=` carries the choice.
  { path: 'analytics', loadComponent: () => import('@console/pages/analytics').then((m) => m.AnalyticsPage) },
  // The account owner's plan usage, concurrency rule and spend (#1326); `?runner=` focuses one runner.
  {
    path: 'limits',
    loadComponent: () => import('@console/pages/limits').then((m) => m.LimitsPage),
    canDeactivate: [(page: { canLeave(): Promise<boolean> }) => page.canLeave()],
  },
  // What «Остановить всё» did and the way back (#1559), for the account's owner.
  { path: 'stop', loadComponent: () => import('@console/pages/stop').then((m) => m.StopPage) },
  { path: 'settings', loadChildren: () => import('@console/pages/settings').then((m) => m.settingsRoutes) },
  // The operator area (#750): the console's own environment, moved out of Settings.
  { path: 'admin', loadChildren: () => import('@console/pages/settings').then((m) => m.adminRoutes) },
  {
    path: '**',
    data: { reason: 'route' },
    loadComponent: () => import('@console/pages/project-not-found').then((m) => m.ProjectNotFoundPage),
  },
];
