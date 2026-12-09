// The dependencies of the shell's `@defer` blocks (#1213). A deferred import becomes `import()` of its module, which
// keeps that module's whole namespace: from a barrel such as `@console/shared/ui` it would pull every component into
// the initial bundle. This file narrows it to what is named.
export { ProjectSwitcher } from '@console/features/project-switcher';
export { ToastOutlet } from '@console/shared/ui';
