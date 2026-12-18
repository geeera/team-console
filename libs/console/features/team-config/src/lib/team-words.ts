import { localNumberOf, localUsdOf } from '@console/shared/i18n';
import { isKnownModel, modelKeyOf } from '@console/entities/team-config';
import { isLanguage, LANGUAGE_INFO, type TeamConfigChange, type TeamModel } from '@shared/contracts';
import type { ChangeRow } from './changes-table/changes-table';

/** A translate function as `TranslocoService.translate` is one; a seam so the wording is a pure, testable function. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

export const modelNameOf = (t: Translate, model: TeamModel): string =>
  t(`teamConfig.model.${modelKeyOf(model)}`);

/**
 * The words for a document path in the review table and the error line (UX spec §5 "diff row"): the role's name and
 * the setting ("Developer · model"); the switch of a role is the role's name alone, its value reads on/off.
 */
export function fieldLabelOf(t: Translate, path: string): string {
  const [head, second, third] = path.split('.');
  if (head === 'roles' && second !== undefined && third !== undefined) {
    const role = t(`teamConfig.role.name.${second}`);
    return third === 'enabled' ? role : `${role} · ${t(`teamConfig.field.role.${third}`)}`;
  }
  if (head === 'caps' && second !== undefined && third !== undefined) {
    return `${t(`teamConfig.rules.caps.${second}`)}: ${t(`teamConfig.field.caps.${third}`)}`;
  }
  return t(`teamConfig.field.${path.replace(/\[\d+\]$/, '')}`);
}

/** A value of `path` in words; colour or a struck line never carries the meaning alone (UX spec §6). */
export function valueTextOf(t: Translate, lang: string, path: string, value: unknown): string {
  const key = path.split('.').at(-1) ?? path;
  if (value === null && path === 'budget.monthly_usd') {
    return t('teamConfig.value.noBudget');
  }
  if (typeof value === 'number') {
    return path === 'budget.monthly_usd' ? localUsdOf(value, lang) : localNumberOf(value, lang);
  }
  if (typeof value === 'boolean') {
    return t(
      key === 'enabled'
        ? `teamConfig.value.${value ? 'on' : 'off'}`
        : `teamConfig.value.${value ? 'yes' : 'no'}`,
    );
  }
  if (Array.isArray(value)) {
    return value.map(String).join(', ');
  }
  if (typeof value !== 'string') {
    return t('teamConfig.value.none');
  }
  switch (key) {
    case 'model':
      return isKnownModel(value) ? modelNameOf(t, value) : value;
    case 'effort':
      return t(`teamConfig.effort.${value}`);
    case 'preset':
      return t(`teamConfig.preset.${value}`);
    case 'source':
      return t(`teamConfig.value.${value}`);
    case 'qa':
    case 'reviewer':
      return t(`teamConfig.rules.gate.${value}`);
    case 'language':
      // By its own name, as the picker lists it (#1423 S9a); `valueLangOf` gives the `lang` to show it in.
      return isLanguage(value) ? LANGUAGE_INFO[value].nativeName : value;
    case 'reviewer_context':
      return t(`teamConfig.rules.cost.context.${value}`);
    default:
      return value;
  }
}

/**
 * The language a value of `path` is written in when it is not the interface's: a team language reads in its own
 * name («Українська»), so it is spoken in its own `lang`. `null` for every other value.
 */
export function valueLangOf(path: string, value: unknown): string | null {
  return path === 'language' && isLanguage(value) ? value : null;
}

/** The `lang` members of a row, present only where a value has one. */
function rowLangsOf(path: string, from: unknown, to: unknown): Pick<ChangeRow, 'fromLang' | 'toLang'> {
  const fromLang = valueLangOf(path, from);
  const toLang = valueLangOf(path, to);
  return { ...(fromLang === null ? {} : { fromLang }), ...(toLang === null ? {} : { toLang }) };
}

/** Changes between two drafts in words: the review, "Show their changes" and the import's table. */
export function draftChangeRowsOf(
  t: Translate,
  lang: string,
  changes: ReadonlyArray<{ readonly path: string; readonly from: unknown; readonly to: unknown }>,
): ChangeRow[] {
  return changes.map((change) => ({
    path: change.path,
    label: fieldLabelOf(t, change.path),
    from: valueTextOf(t, lang, change.path, change.from),
    to: valueTextOf(t, lang, change.path, change.to),
    ...rowLangsOf(change.path, change.from, change.to),
  }));
}

/** Document members that are not settings: the schema tag every revision 1 adds. */
const NOT_A_SETTING = new Set(['schema']);

/**
 * A stored revision's diff in words (#688, UX spec §6 "Diff view"): Setting · Was · Now; a value that was not there
 * reads "not set" and its new value "Added: …", a removed one "Removed" — text, never colour alone. A change a member
 * is not sent the values of (`ownerOnly`, the budget, #1428) reads "visible to the owner only" on both sides, never as
 * added or removed. Every word is interpolated, never HTML (threat model T4).
 */
export function revisionChangesOf(
  t: Translate,
  lang: string,
  diff: readonly TeamConfigChange[],
): ChangeRow[] {
  return diff
    .filter((change) => !NOT_A_SETTING.has(change.path))
    .map((change) => {
      if (change.ownerOnly === true) {
        const hidden = t('teamConfig.value.ownerOnly');
        return { path: change.path, label: fieldLabelOf(t, change.path), from: hidden, to: hidden };
      }
      const hasFrom = Object.hasOwn(change, 'from');
      const hasTo = Object.hasOwn(change, 'to');
      const to = valueTextOf(t, lang, change.path, change.to);
      const isAdded = hasTo && !hasFrom;
      const row: ChangeRow = {
        path: change.path,
        label: fieldLabelOf(t, change.path),
        from: hasFrom ? valueTextOf(t, lang, change.path, change.from) : t('teamConfig.history.notSet'),
        to: hasTo ? to : t('teamConfig.history.removed'),
        // «not set» and «Removed» are the interface's words; a value, alone or inside «Added: …», keeps its language.
        ...rowLangsOf(change.path, hasFrom ? change.from : null, hasTo ? change.to : null),
      };
      return isAdded ? { ...row, toAround: wordsAround(t, 'teamConfig.history.added') } : row;
    });
}

/** Stands in for `{{value}}` while the words around it are read: a private-use character no copy ever contains. */
const SLOT = '\uE000';

/** The interface's words of `key` before and after its `{{value}}`, so the value can be set in its own element. */
function wordsAround(t: Translate, key: string): { readonly before: string; readonly after: string } {
  const sentence = t(key, { value: SLOT });
  const at = sentence.indexOf(SLOT);
  return at < 0
    ? { before: `${sentence} `, after: '' }
    : { before: sentence.slice(0, at), after: sentence.slice(at + SLOT.length) };
}

/** "Show raw": the diff as JSON, one member per changed path, as the Worker stored it. */
export function rawDiffOf(diff: readonly TeamConfigChange[]): string {
  const byPath = Object.fromEntries(
    diff.map((change) => [
      change.path,
      {
        ...(Object.hasOwn(change, 'from') ? { from: change.from } : {}),
        ...(Object.hasOwn(change, 'to') ? { to: change.to } : {}),
        ...(change.ownerOnly === true ? { ownerOnly: true } : {}),
      },
    ]),
  );
  return JSON.stringify(byPath, null, 2);
}
