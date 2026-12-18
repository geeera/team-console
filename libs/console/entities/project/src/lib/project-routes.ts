/** Router commands for a project's setup page; the router encodes the slug. */
export function projectSetupRouteOf(slug: string): readonly string[] {
  return ['/settings/projects', slug];
}

/**
 * Router commands for a project's environment screen (#750): a sub-page of its setup, so it moves with setup when
 * setup leaves `/settings`.
 */
export function projectEnvironmentRouteOf(slug: string): readonly string[] {
  return [...projectSetupRouteOf(slug), 'environment'];
}

/** One item's guide on that screen: `:env` is in the guide's URL only, `name` the expanded secret name. */
export function projectEnvironmentGuideRouteOf(
  slug: string,
  environment: string,
  name: string,
): readonly string[] {
  return [...projectEnvironmentRouteOf(slug), environment, name];
}

/** Router commands for a project's GitHub Actions setup (#759): a sibling of its environment screen. */
export function projectActionsRouteOf(slug: string): readonly string[] {
  return [...projectSetupRouteOf(slug), 'actions'];
}

/** Router commands for a project's board; `BOARD_RUNS_QUERY` opens the «Задачи команды» section on a phone. */
export function projectBoardRouteOf(slug: string): readonly string[] {
  return ['/p', slug, 'board'];
}

/** The board's `?tab=` for its jobs section (`BOARD_TABS` of the sprint board); a Mac shows every section anyway. */
export const BOARD_RUNS_QUERY: Readonly<Record<string, string>> = { tab: 'runs' };

/** Router commands for a project's team run (#1036): a child of the board, like a task. */
export function projectRunRouteOf(slug: string): readonly string[] {
  return ['/p', slug, 'run'];
}

/** Router commands for a project's questions, where the owner answers what a waiting run asks. */
export function projectQuestionsRouteOf(slug: string): readonly string[] {
  return ['/p', slug, 'questions'];
}
