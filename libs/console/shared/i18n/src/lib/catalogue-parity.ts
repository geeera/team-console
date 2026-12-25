import type { Language } from '@shared/contracts';

import { PLURAL_CATEGORIES } from './plural';

type Tree = { readonly [key: string]: unknown };

const PARAM = /\{\{\s*(\w+)\s*\}\}/g;
const LETTER = /\p{L}/u;
/** Shorter strings (units, «OK», a code) may legitimately read the same in two languages. */
const IDENTICAL_MIN_LENGTH = 12;

function isTree(value: unknown): value is Tree {
  return typeof value === 'object' && value !== null;
}

/** Leaf strings by dotted path. */
export function flattenCatalogue(tree: unknown, prefix = ''): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (!isTree(tree)) {
    out.set(prefix, tree);
    return out;
  }
  for (const [key, child] of Object.entries(tree)) {
    for (const [path, leaf] of flattenCatalogue(child, prefix ? `${prefix}.${key}` : key)) {
      out.set(path, leaf);
    }
  }
  return out;
}

function paramsOf(text: string): string {
  return [...text.matchAll(PARAM)]
    .map((match) => match[1])
    .sort()
    .join(',');
}

/**
 * Keys whose copy is a product name, a path or the tracker's own `Sprint NN` title, so every language writes it as
 * the reference does. A key lands here in the PR that needs it, never to silence an untranslated string.
 */
export const IDENTICAL_COPY_ALLOWED: readonly string[] = [
  'find.sprint',
  'stories.menu.moved',
  'runners.backend.actions-ephemeral',
  'actions.crumb',
  'actions.file.path',
];

/**
 * Keys a language shares with the reference because the two languages really spell them alike (Ukrainian and Russian
 * overlap in short UI words: «Не прочитано», «Модель: {{role}}», «Пауза до {{time}}»). Each was checked by the
 * independent review pass of that language's PR.
 */
export const IDENTICAL_COPY_ALLOWED_IN: Readonly<Partial<Record<Language, readonly string[]>>> = {
  uk: [
    'entry.missing',
    // «{{n}} запуск» and «{{n}} задача» are the same in Ukrainian (#1562).
    'cost.runs.one',
    'cost.tasks.one',
    'cost.row.one',
    // «Спринт {{n}}» is the same in Ukrainian (#1553).
    'chat.action.sprintN',
    // «Раннер «{{name}}»» is the same in Ukrainian (#1062).
    'runners.check.dialogTitle',
    'notices.unread',
    'board.demo',
    'board.demoIn.one',
    'board.demoIn.other',
    'board.moveDemo',
    'item.pickerStatus',
    'item.ev.status',
    'item.ev.kind',
    'item.ev.sprint',
    'overview.countdown.one',
    'overview.countdown.other',
    'overview.demo',
    'settings.app.chipOff',
    'settings.setup.repoLink',
    'commands.status.sprintVal',
    'commands.sprint.demo',
    'commands.sprint.demoAria',
    'commands.demo.title',
    'commands.demo.ok',
    'commands.demo.done',
    'commands.next.field',
    'commands.snooze.when.tomorrow',
    'commands.request.dSprint',
    'stories.field.offlineLabel',
    'stories.list.offline',
    'stories.list.external',
    'stories.sheet.dateEllipsis',
    'stories.sheet.dateTitle',
    'stories.sheet.dateOk',
    'stories.sheet.dateDone',
    'runners.card.actionsRun',
    'runners.dispatch.pull',
    'runners.dispatch.actions',
    'jobs.tile.paused.manual',
    'quickTask.sprint.hint',
    'teamConfig.picker.title',
    'actions.title',
    // «не прочитано» and «Спринт {{n}}» are the same in Ukrainian (#1324).
    'goal.count.unread',
    'goal.mismatch.sprint',
    'actions.perm.why.rulesetLink',
    'actions.env.how.5',
    'actions.file.region',
    'actions.item.secret',
    'actions.item.workflow',
    'actions.row.title',
    'actions.row.chip.notReady',
    'analytics.shown',
    'analytics.caption.sprint',
    'analytics.delivery.sprint',
    'analytics.delivery.items.one',
  ],
};

/** The plural groups of a catalogue: objects that carry any counted category. */
function pluralGroupsOf(tree: unknown, prefix = ''): string[] {
  if (!isTree(tree)) {
    return [];
  }
  // Three of the four: a lone `other` beside unrelated keys (`sum.other`) is an ordinary key, not a counted one.
  const isGroup = PLURAL_CATEGORIES.filter((category) => typeof tree[category] === 'string').length >= 3;
  return isGroup
    ? [prefix]
    : Object.entries(tree).flatMap(([key, child]) =>
        pluralGroupsOf(child, prefix ? `${prefix}.${key}` : key),
      );
}

/**
 * What is wrong with `other` as the `lang` copy of `reference` (#782): a missing or extra key, an empty value, a
 * `{{param}}` set that differs, a counted key without every category the catalogue spells out, and — outside the
 * reference language — a long string left as the reference wrote it. `allowIdentical` lists keys that may match.
 * Empty when the copy is complete.
 */
export function catalogueProblemsOf(
  reference: unknown,
  other: unknown,
  options: { readonly allowIdentical?: readonly string[]; readonly sameLanguage?: boolean } = {},
): string[] {
  const problems: string[] = [];
  const ref = flattenCatalogue(reference);
  const got = flattenCatalogue(other);
  const allowed = new Set(options.allowIdentical ?? []);

  for (const [key, refValue] of ref) {
    if (!got.has(key)) {
      problems.push(`missing: ${key}`);
      continue;
    }
    const value = got.get(key);
    if (typeof value !== 'string' || value.trim() === '') {
      problems.push(`empty: ${key}`);
      continue;
    }
    if (typeof refValue === 'string') {
      if (paramsOf(refValue) !== paramsOf(value)) {
        problems.push(`params differ: ${key}`);
      }
      if (
        options.sameLanguage !== true &&
        value === refValue &&
        refValue.length >= IDENTICAL_MIN_LENGTH &&
        LETTER.test(refValue.replace(PARAM, '')) &&
        !allowed.has(key)
      ) {
        problems.push(`left as the reference: ${key}`);
      }
    }
  }
  for (const key of got.keys()) {
    if (!ref.has(key)) {
      problems.push(`extra: ${key}`);
    }
  }
  for (const group of pluralGroupsOf(reference)) {
    for (const category of PLURAL_CATEGORIES) {
      if (!got.has(`${group}.${category}`)) {
        problems.push(`plural category ${category} missing: ${group}`);
      }
    }
  }
  return problems;
}

/** The CLDR categories `lang` needs that the catalogue's four cannot spell (zero, two: Arabic, Welsh, …). */
export function unsupportedPluralCategoriesOf(lang: string): string[] {
  return new Intl.PluralRules(lang)
    .resolvedOptions()
    .pluralCategories.filter((category) => !(PLURAL_CATEGORIES as readonly string[]).includes(category));
}
