import type { DecisionLogEpicsDto } from '@shared/contracts';

/** One epic of the filter: its number and the words it is shown by («TC-40 Хранилище», «#40»). */
export interface EpicChoice {
  readonly number: number;
  readonly label: string;
}

/** A project's epics, in number order. */
export interface EpicChoiceGroup {
  readonly project: string;
  readonly epics: readonly EpicChoice[];
}

export interface EpicChoicesInput {
  /** `GET /api/v1/decisions/epics`, or `null` while it has not answered (or failed). */
  readonly facets: DecisionLogEpicsDto | null;
  /** Epic numbers the loaded entries named, per project: the choices until the facets answer. */
  readonly seen: ReadonlyMap<string, ReadonlySet<number>>;
  /** The URL's filter, kept as a choice even when neither source names it. */
  readonly project: string | null;
  readonly epic: number | null;
  /** A console-tracker project's key prefix, for an epic the facets do not name. */
  readonly keyPrefixOf: (project: string) => string | null;
}

/**
 * The epic filter's choices (#1327 UX §5.2, #1445): per project, the facets' epics with their key and title, plus any
 * number the loaded entries or the URL name. With a project chosen only its group is returned. Pure.
 */
export function epicChoicesOf(input: EpicChoicesInput): readonly EpicChoiceGroup[] {
  const byProject = new Map<string, Map<number, EpicChoice>>();
  const add = (project: string, number: number, key: string | null, title: string | null): void => {
    const epics = byProject.get(project) ?? new Map<number, EpicChoice>();
    if (!epics.has(number)) {
      const prefix = input.keyPrefixOf(project);
      const name = key ?? (prefix === null ? `#${String(number)}` : `${prefix}-${String(number)}`);
      epics.set(number, { number, label: title === null || title === '' ? name : `${name} ${title}` });
    }
    byProject.set(project, epics);
  };
  for (const group of input.facets?.projects ?? []) {
    for (const epic of group.epics) {
      add(group.project, epic.number, epic.key, epic.title);
    }
  }
  for (const [project, numbers] of input.seen) {
    for (const number of numbers) {
      add(project, number, null, null);
    }
  }
  if (input.project !== null && input.epic !== null) {
    add(input.project, input.epic, null, null);
  }
  return [...byProject]
    .filter(([project]) => input.project === null || project === input.project)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([project, epics]) => ({
      project,
      epics: [...epics.values()].sort((a, b) => a.number - b.number),
    }));
}

/** The select value of an epic chosen with no project in the filter: the project rides along. */
export function epicChoiceValueOf(project: string, number: number): string {
  return `${project}/${String(number)}`;
}

/** What a select value of the epic filter asks for: a project as well when the value carries one. */
export function epicChoiceOf(
  value: string,
): { readonly project: string | null; readonly epic: number } | null {
  const match = /^(?:([a-z0-9][a-z0-9-]*)\/)?([1-9][0-9]{0,15})$/.exec(value);
  if (match === null) {
    return null;
  }
  const epic = Number(match[2]);
  return Number.isSafeInteger(epic) ? { project: match[1] ?? null, epic } : null;
}
