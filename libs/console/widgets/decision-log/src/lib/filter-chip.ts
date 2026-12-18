import type { SelectOption } from '@console/shared/ui';

/**
 * What a filter chip shows for the URL's value (#1439): the value while the list knows it, else «all» (`''`) — an
 * unknown or archived `?project=` reads «Проект: Все» instead of a bare label. Display only: the filter itself, and
 * what the API is asked, stay the URL's. While the list is not read yet (only «all» in it) the value is kept, so a
 * known project does not flash «Все» first.
 */
export function shownFilterValueOf(value: string | null, options: readonly SelectOption[]): string {
  if (value === null || value === '') {
    return '';
  }
  const isRead = options.some((option) => option.value !== '');
  return !isRead || options.some((option) => option.value === value) ? value : '';
}
