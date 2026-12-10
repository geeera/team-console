import type { BatchFacts } from './batch';
import {
  SENSITIVE_CATEGORIES,
  batchVerdictOf,
  categoriesOf,
  categoryOf,
  hasMixedScriptWord,
  needsConfirmation,
  recommendationOf,
  sensitiveCategoriesOf,
} from './batch';

describe('categoryOf', () => {
  it.each([
    [['kind:question', 'owner:scope'], 'scope'],
    [['owner:money', 'kind:question'], 'money'],
    [['owner:design'], 'design'],
    [['kind:question'], null],
    [['owner:unknown', 'owner:'], null],
    [[], null],
  ] as const)('%j → %s', (labels, expected) => {
    expect(categoryOf(labels)).toBe(expected);
  });

  it('lets any other category win over scope when someone added two by hand', () => {
    expect(categoryOf(['owner:scope', 'owner:legal'])).toBe('legal');
    expect(categoryOf(['owner:access', 'owner:scope'])).toBe('access');
  });
});

describe('categoriesOf (#1323)', () => {
  it.each([
    [['kind:question', 'owner:scope'], ['scope']],
    [
      ['owner:legal', 'owner:scope', 'owner:money'],
      ['money', 'scope', 'legal'],
    ],
    [['owner:money', 'owner:money'], ['money']],
    [['owner:unknown', 'owner:', 'kind:question'], []],
    [[], []],
  ] as const)('%j → %j, once each, in OWNER_CATEGORIES order', (labels, expected) => {
    expect(categoriesOf(labels)).toEqual(expected);
  });
});

describe('needsConfirmation (#1323)', () => {
  it('is the money, legal, access and release decisions', () => {
    expect([...SENSITIVE_CATEGORIES].sort()).toEqual(['access', 'legal', 'money', 'release']);
  });

  it.each([
    [['scope'], false, []],
    [['design'], false, []],
    [[], false, []],
    [['money'], true, ['money']],
    [['scope', 'release'], true, ['release']],
    [['money', 'access', 'legal'], true, ['money', 'access', 'legal']],
  ] as const)('%j → %s', (categories, expected, sensitive) => {
    expect(needsConfirmation(categories)).toBe(expected);
    expect(sensitiveCategoriesOf(categories)).toEqual(sensitive);
  });
});

describe('hasMixedScriptWord', () => {
  it.each([
    ['r\u0435commended', true],
    ['Dock\u0435r', true],
    ['API-ключ S3', false],
    ['Cloudflare R2 или S3', false],
  ] as const)('%s → %s', (text, expected) => {
    expect(hasMixedScriptWord(text)).toBe(expected);
  });
});

/** Lines the second SECURITY review of #233 showed returning approve (batch-answer.spec.ts sends them too). */
const SECOND_REVIEW: readonly (readonly [string, string])[] = [
  ['/approve to ship it (not-recommended) · /reject why', 'hyphenated negation'],
  ['/approve to ship it (no recommendation) · /reject why', 'no recommendation'],
  ['/approve to ship it (unrecommended) · /reject why', 'unrecommended'],
  ['/approve to ship it (recommended against) · /reject why', 'recommended against'],
  ['/approve — нет, рекомендую отклонить · /reject почему', 'prose in Russian'],
  ['/approve — сделать (не-рекомендуемо) · /reject почему', 'hyphenated Russian negation'],
  ['/approve to ship it (`recommended=false`) · /reject why', 'a marker inside a code span'],
  ['/approve to ship it `(recommended)` · /reject why', 'the whole marker in a code span'],
  ['/approve to ship it (n\u043et recommended) · /reject why', 'a Cyrillic о in not'],
  ['/approve to ship it (not\u200b recommended) · /reject why', 'a zero-width space'],
  ['/approve to ship it (not re\u00adcommended) · /reject why', 'a soft hyphen'],
  ['/approve to ship it (recommended\u200b) · /reject why', 'a zero-width space in the marker'],
];

/**
 * #250: a negation next to the marker, or in an earlier comma part of the marker group (batch-answer.spec.ts and
 * golden.py send them too). Every one returned approve before the fix.
 */
const NEXT_TO_MARKER: readonly (readonly [string, string])[] = [
  ['/approve to ship — not (recommended) · /reject why', 'not before the marker'],
  ['/approve to ship — NOT (recommended) · /reject why', 'NOT in capitals'],
  ['/approve to ship — never (recommended) · /reject why', 'never before the marker'],
  ["/approve to ship — don't (recommended) · /reject why", "n't before the marker"],
  ['/approve to ship — не (рекомендую) · /reject почему', 'не before the marker'],
  ['/approve to ship — нет: (рекомендуем) · /reject почему', 'нет and a colon before the marker'],
  ['/approve to ship (no, recommended) · /reject why', 'no as an earlier part'],
  ['/approve to ship (не, recommended) · /reject why', 'не as an earlier part'],
  ['/approve to ship (strongly against, recommended) · /reject why', 'against in an earlier part'],
  ['/approve — выпускать (категорически против, рекомендую) · /reject почему', 'против in an earlier part'],
  ['/approve to ship — not ~~(recommended)~~ · /reject why', 'struck-through marker'],
  ['/approve to ship — not «(рекомендую)» · /reject почему', 'quoted marker'],
];

/** Plain approvals that hold a negation word only inside a longer word: they still enter the batch (#250). */
const PLAIN_APPROVALS: readonly (readonly [string, string])[] = [
  ['/approve to add a casino game (recommended) · /reject why', 'approve'],
  ['/approve to tie the knot (recommended) · /reject why', 'approve'],
  ['/approve to ship it now (recommended) · /reject why', 'approve'],
  ['/approve to keep notes (free, recommended) · /reject why', 'approve'],
  ['/approve — мне кажется, так лучше (рекомендую) · /reject почему', 'approve'],
  ['/approve — внедрение по плану (бесплатно, рекомендуем) · /reject почему', 'approve'],
  ['/reject why — the annotation stays (recommended) · /approve to drop it', 'reject'],
];

/** The SECURITY review of PR #427 (findings 1–6): disguises a denylist cannot follow; golden.py sends them too. */
const ALLOWLIST_REVIEW: readonly (readonly [string, string])[] = [
  ['/approve (&#110;ot, recommended) · /reject', 'a decimal entity'],
  ['/approve (&#x6e;ot, recommended) · /reject', 'a hex entity'],
  ['/approve (n&#111;t, recommended) · /reject', 'an entity inside the word'],
  ['/approve (n&shy;ot, recommended) · /reject', 'a named entity'],
  ['/approve (n<!-- -->ot, recommended) · /reject', 'an HTML comment inside the word'],
  ['/approve to ship <!-- (recommended) --> · /reject why', 'a marker hidden in an HTML comment'],
  ['/approve to ship <span hidden>(recommended)</span> · /reject why', 'a marker in a tag'],
  ['/approve to ship ~~(recommended)~~ · /reject why', 'a struck-through marker'],
  ['/approve to ship ~(recommended)~ · /reject why', 'a single-tilde strikethrough'],
  ['/approve (n\u03bft, recommended) · /reject', 'a Greek omicron'],
  ['/approve (\u0578ot, recommended) · /reject', 'an Armenian vo'],
  ['/approve (\u1d0eot, recommended) · /reject', 'a small-capital reversed n'],
  ['/approve (n\u0332ot, recommended) · /reject', 'a combining underline'],
  ['/approve (\u1e47ot, recommended) · /reject', 'n with a dot below'],
  ['/approve (n\u01ebt, recommended) · /reject', 'o with an ogonek'],
  ['/approve (\u0144ot, recommended) · /reject', 'n with an acute'],
  ['/approve (n\u00f6t, recommended) · /reject', 'o with a diaeresis'],
  ['/approve (cannot, recommended) · /reject', 'cannot'],
  ['/approve (dont, recommended) · /reject', 'dont'],
  ['/approve (without, recommended) · /reject', 'without'],
  ['/approve (avoid, recommended) · /reject', 'avoid'],
  ['/approve (nope, recommended) · /reject', 'nope'],
  ['/approve (neither, recommended) · /reject', 'neither'],
  ['/approve (deprecated, recommended) · /reject', 'deprecated'],
  ['/approve (if x, recommended) · /reject', 'a condition'],
  ['/approve (maybe, recommended) · /reject', 'maybe'],
  ['/approve (нельзя, рекомендую) · /reject', 'нельзя'],
  ['/approve (без, рекомендую) · /reject', 'без'],
  ['/approve (никогда, рекомендую) · /reject', 'никогда'],
  ['/approve (n\u0000ot, recommended) · /reject', 'a NUL inside the word'],
  ['/approve (n\u0007ot, recommended) · /reject', 'a BEL inside the word'],
  ['/approve (recommended\u001f) · /reject', 'a unit separator Python strips'],
  ['/approve (recommended\u001c) · /reject', 'a file separator Python strips'],
];

/** The neutral qualifiers the marker group allows before the marker. */
const QUALIFIED_APPROVALS: readonly string[] = [
  '/approve to use Cloudflare R2 (Free, recommended) · /reject why',
  '/approve to keep it (low risk, recommended) · /reject why',
  '/approve — оставить (по умолчанию, рекомендую) · /reject почему',
  '/approve — взять (дёшево, рекомендуем) · /reject почему',
];

describe('recommendationOf', () => {
  it.each([
    ['/approve to use R2 (recommended) · /reject why to keep SeaweedFS', 'approve'],
    ['`/approve` to use Cloudflare R2 (free, recommended) · `/reject why`', 'approve'],
    ['/approve — начинаем разработку (рекомендую) · /reject что поменять', 'approve'],
    ['/reject why to keep it (RECOMMENDED) · /approve to drop it', 'reject'],
    ['/go to release 1.2.0 (recommended) · /no-go why', 'go'],
    ['/no-go — рано (Рекомендуем) · /go', 'no-go'],
  ] as const)('%s → %s', (ask, expected) => {
    expect(recommendationOf(ask)).toBe(expected);
  });

  it.each([
    ['/approve to use R2 · /reject why', 'no recommendation word'],
    ['recommended, but no command', 'no command'],
    ['see docs/approve (recommended)', 'a path is not a command'],
    ['/approved already (recommended)', 'a longer word is not a command'],
    ['/go-live (recommended)', 'a hyphenated word is not /go'],
    ['', 'an empty line'],
  ])('null for %s (%s)', (ask) => {
    expect(recommendationOf(ask)).toBeNull();
  });

  // #233 SECURITY review: the recommendation belongs to the option that says it, and a negation means none.
  it.each([
    ['`/approve` to keep SeaweedFS · `/reject why` to move to R2 (recommended)', 'reject'],
    ['/approve to keep it, /reject why to drop it (рекомендуем)', 'reject'],
    ['/go to release now · /no-go to wait for the fix (recommended)', 'no-go'],
  ] as const)('reads the option that says it: %s → %s', (ask, expected) => {
    expect(recommendationOf(ask)).toBe(expected);
  });

  it.each([
    ['`/approve` to add the export (not recommended) · `/reject why` to skip it', 'negated in English'],
    ['`/approve` — не рекомендую; `/reject почему` — оставить как есть', 'negated in Russian'],
    ["We don't recommend this: `/approve` to ship anyway · `/reject why` to drop", 'a negated preamble'],
    ['/approve X (recommended) · /reject Y (recommended)', 'two options say it'],
    ['Recommended, /approve X · /reject Y', 'said before any option'],
    ['/approve or /reject (recommended)', 'one option names two commands'],
    ['/approve to ship · /reject why | not recommend either', 'a negation in another option'],
    ['We recommend: /approve the plan', 'prose, not the marker'],
  ])('fails closed for %s (%s)', (ask) => {
    expect(recommendationOf(ask)).toBeNull();
  });

  // #233 SECURITY review, round 2: only the plugin's marker counts, and a disguised line counts for nothing.
  it.each(SECOND_REVIEW)('%s → null (%s)', (ask) => {
    expect(recommendationOf(ask)).toBeNull();
  });

  it.each(NEXT_TO_MARKER)('%s → null (%s, #250)', (ask) => {
    expect(recommendationOf(ask)).toBeNull();
  });

  it.each(PLAIN_APPROVALS)('still reads %s → %s (#250)', (ask, expected) => {
    expect(recommendationOf(ask)).toBe(expected);
  });

  it.each(ALLOWLIST_REVIEW)('%s → null (%s, PR #427 SECURITY review)', (ask) => {
    expect(recommendationOf(ask)).toBeNull();
  });

  it.each(QUALIFIED_APPROVALS)('accepts a neutral qualifier before the marker: %s', (ask) => {
    expect(recommendationOf(ask)).toBe('approve');
  });

  it('accepts the marker after NFKC (a full-width parenthesis is a parenthesis)', () => {
    expect(recommendationOf('/approve to ship \uff08recommended\uff09 · /reject why')).toBe('approve');
  });

  it('null without an answer line', () => {
    expect(recommendationOf(null)).toBeNull();
  });

  it('reads /no-go as no-go, never as /go', () => {
    expect(recommendationOf('/no-go (recommended)')).toBe('no-go');
  });
});

describe('batchVerdictOf', () => {
  const safe: BatchFacts = {
    section: 'question',
    category: 'scope',
    recommendation: 'approve',
    authorTrusted: true,
  };

  it('batches a trusted scope question the team recommends approving', () => {
    expect(batchVerdictOf(safe)).toEqual({ kind: 'batch' });
  });

  it.each([
    ['untrusted', { authorTrusted: false }],
    ['money', { category: 'money' }],
    ['release', { category: 'release' }],
    ['legal', { category: 'legal' }],
    ['access', { category: 'access' }],
    ['design', { category: 'design' }],
    ['release', { section: 'release', category: null }],
    ['design', { section: 'design', category: null, recommendation: null }],
    ['uncategorised', { category: null }],
    ['reject', { recommendation: 'reject' }],
    ['reject', { recommendation: 'no-go' }],
    ['no-recommendation', { recommendation: null }],
    ['no-recommendation', { recommendation: 'go' }],
  ] as const)('leaves it out as %s for %j', (reason, change) => {
    expect(batchVerdictOf({ ...safe, ...change })).toEqual({ kind: 'left-out', reason });
  });

  it('names an outsider first, whatever else the item says', () => {
    expect(batchVerdictOf({ ...safe, category: 'money', authorTrusted: false })).toEqual({
      kind: 'left-out',
      reason: 'untrusted',
    });
  });

  it.each(['owner', 'local'] as const)('does not list a %s action item at all', (section) => {
    expect(batchVerdictOf({ ...safe, section, authorTrusted: false })).toEqual({ kind: 'not-asked' });
  });
});
