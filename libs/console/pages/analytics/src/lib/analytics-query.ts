import { isAnalyticsRange, isValidSlug, type AnalyticsRange } from '@shared/contracts';
import type { AnalyticsRequest } from '@console/entities/analytics';

export const DEFAULT_ANALYTICS_RANGE: AnalyticsRange = '30d';

/**
 * The request a URL asks for (`/analytics?project=&range=`): an unreadable slug is every project, an unknown range is
 * the default, and a sprint without a project (the Worker refuses it) is the default too.
 */
export function analyticsRequestOf(project: string | null, range: string | null): AnalyticsRequest {
  const slug = project !== null && isValidSlug(project) ? project : null;
  const known = isAnalyticsRange(range) ? range : DEFAULT_ANALYTICS_RANGE;
  return { project: slug, range: known === 'sprint' && slug === null ? DEFAULT_ANALYTICS_RANGE : known };
}

/** The query that shows `request`: no `project` for every project. */
export function analyticsQueryParamsOf(request: AnalyticsRequest): Record<string, string | null> {
  return { project: request.project, range: request.range };
}

/** The key the «Влито» memory keeps a count under: one per scope and range. */
export function analyticsSeenKeyOf(request: AnalyticsRequest): string {
  return `${request.project ?? '*'}|${request.range}`;
}
