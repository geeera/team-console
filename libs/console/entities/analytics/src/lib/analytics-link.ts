/** The analytics page (#783): every project, or one through `?project=`. */
export const ANALYTICS_PATH = '/analytics';

/** Where a project's «Аналитика проекта» goes, for `[routerLink]` and `[queryParams]`. */
export function projectAnalyticsLinkOf(slug: string): {
  readonly path: string;
  readonly queryParams: Readonly<Record<string, string>>;
} {
  return { path: ANALYTICS_PATH, queryParams: { project: slug } };
}
