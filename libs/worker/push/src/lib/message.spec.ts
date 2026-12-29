import { PUSH_LANGUAGES } from '@shared/contracts';
import { pluralOf } from './copy';
import {
  ACCOUNT_NOTICE_PUSH_URL,
  InvalidPushTargetError,
  NOTICE_DIGEST_COUNT_MAX,
  PUSH_TEST_URL,
  PUSH_TEXT_MAX_LENGTH,
  chatPushUrl,
  chatReplyNotification,
  cleanPushText,
  forEnvironment,
  linkNotification,
  accountStopNotification,
  repositoryRefusedNotification,
  noticeDigestNotification,
  questionNotification,
  questionPushUrl,
  recommendedPushUrl,
  runnerScopeNotification,
  runnerWidenedNotification,
  testNotification,
} from './message';

describe('questionPushUrl (threat model on #11, row 6)', () => {
  it('builds the relative path to the item in its project space', () => {
    expect(questionPushUrl('storify', 42)).toBe('/p/storify/questions#42');
  });

  it.each([
    'a/b',
    'evil.example:443',
    '//evil',
    'https:',
    'Storify',
    '',
    '-x',
    'x-',
    '..',
    'a b',
    'needs-you/..',
  ])('refuses the slug %j', (slug) => {
    expect(() => questionPushUrl(slug, 1)).toThrow(InvalidPushTargetError);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'refuses the number %s',
    (number) => {
      expect(() => questionPushUrl('storify', number)).toThrow(InvalidPushTargetError);
    },
  );

  it('never yields anything but a same-origin path with a digits-only fragment (property)', () => {
    const alphabet = 'abz09-/:.\\@?#%A ';
    let seed = 7;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let run = 0; run < 2000; run += 1) {
      const slug = Array.from({ length: 1 + Math.floor(random() * 12) }, () =>
        alphabet.charAt(Math.floor(random() * alphabet.length)),
      ).join('');
      const number = Math.floor(random() * 2000) - 100 + (random() < 0.1 ? 0.5 : 0);
      let url: string;
      try {
        url = questionPushUrl(slug, number);
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(InvalidPushTargetError);
        continue;
      }
      expect(url).toMatch(/^\/p\/[a-z0-9-]+\/questions#[0-9]+$/);
      expect(url.startsWith('//')).toBe(false);
      expect(new URL(url, 'https://console.example').origin).toBe('https://console.example');
    }
  });
});

describe('cleanPushText', () => {
  it('turns control characters into single spaces and drops bidi overrides', () => {
    expect(cleanPushText('a\u0000b\nc\r\n\td\u007fe\u0085f')).toBe('a b c d e f');
    expect(cleanPushText('safe ‮gnp.exe‬ name⁦x⁩')).toBe('safe gnp.exe namex');
  });

  it('drops zero-width, invisible-operator, BOM and tag characters (security review of #165)', () => {
    const invisibles = [
      '\u200B',
      '\u200C',
      '\u200D',
      '\u200E',
      '\u200F',
      '\u2060',
      '\u2061',
      '\u2062',
      '\u2063',
      '\u2064',
      '\uFEFF',
      '\u{E0000}',
      '\u{E0001}',
      '\u{E0041}',
      '\u{E007F}',
    ];
    for (const char of invisibles) {
      expect(cleanPushText(`pay${char}pal`), JSON.stringify(char)).toBe('paypal');
    }
    // A tag-character payload ("hidden" spelled in U+E0068…) vanishes entirely.
    const hidden = [...'hidden'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
    expect(cleanPushText(`Release${hidden} 0.4`)).toBe('Release 0.4');
    // Neighbours of the ranges stay.
    expect(cleanPushText('a\u2010b\u2065c')).toBe('a\u2010b\u2065c');
  });

  it('keeps text up to 120 characters as it is', () => {
    const text = 'я'.repeat(PUSH_TEXT_MAX_LENGTH);
    expect(cleanPushText(text)).toBe(text);
  });

  it('cuts longer text to 120 characters, the ellipsis included', () => {
    const cut = cleanPushText(`${'x'.repeat(200)}`);
    expect([...cut]).toHaveLength(PUSH_TEXT_MAX_LENGTH);
    expect(cut.endsWith('…')).toBe(true);
  });

  it('counts characters, not UTF-16 units, and never splits a surrogate pair', () => {
    const cut = cleanPushText('🍉'.repeat(130));
    expect([...cut]).toHaveLength(PUSH_TEXT_MAX_LENGTH);
    expect(cut).toBe(`${'🍉'.repeat(PUSH_TEXT_MAX_LENGTH - 1)}…`);
  });
});

describe('notification payloads (ngsw format)', () => {
  it('builds a question notification in Russian with «вы», opening the item', () => {
    expect(
      questionNotification({
        language: 'ru',
        slug: 'storify',
        projectName: 'Storify',
        number: 42,
        issueTitle: 'Выбрать провайдера оплаты',
        kind: 'answer',
        recommendedAction: false,
      }),
    ).toMatchInlineSnapshot(`
      {
        "notification": {
          "body": "#42 Выбрать провайдера оплаты",
          "data": {
            "onActionClick": {
              "default": {
                "operation": "navigateLastFocusedOrOpen",
                "url": "/p/storify/questions#42",
              },
            },
          },
          "icon": "/icons/production/icon-192.png",
          "lang": "ru",
          "tag": "p/storify/questions/42",
          "title": "Storify · нужен ваш ответ",
        },
      }
    `);
  });

  it('cleans and cuts an untrusted issue title and project name', () => {
    const { notification } = questionNotification({
      language: 'en',
      slug: 'storify',
      projectName: 'Story‮fy\n',
      number: 7,
      issueTitle: `Click\nhttps://evil.example ${'z'.repeat(300)}`,
      kind: 'answer',
      recommendedAction: false,
    });
    expect(notification.title).toBe('Storyfy · your answer is needed');
    expect([...notification.body]).toHaveLength(PUSH_TEXT_MAX_LENGTH);
    expect(notification.body).not.toContain('\n');
    expect(notification.data.onActionClick.default.url).toBe('/p/storify/questions#7');
  });

  it('refuses to build a notification for an invalid target', () => {
    expect(() =>
      questionNotification({
        language: 'ru',
        slug: 'a/b',
        projectName: 'x',
        number: 1,
        issueTitle: 'x',
        kind: 'decision',
        recommendedAction: true,
      }),
    ).toThrow(InvalidPushTargetError);
  });

  it('builds the test notification, opening Needs you', () => {
    expect(testNotification('ru').notification).toMatchObject({
      title: 'Тестовое уведомление',
      body: 'Работает. Нажмите, чтобы открыть «Ждут вас».',
      tag: 'test',
      data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/needs-you' } } },
    });
    expect(testNotification('en').notification.title).toBe('Test notification');
  });
});

// #793 slice 3 (UX note "Push title"/"Push body", decision 5a): a generic title and the project name, nothing else.
describe('runnerScopeNotification (#793)', () => {
  it('leads to the console notice list, which the console allow-list admits (slice 5)', () => {
    expect(ACCOUNT_NOTICE_PUSH_URL).toBe('/notices');
    expect(PUSH_TEST_URL).toBe('/needs-you');
  });

  it('builds the notice in Russian with «вы»-register copy and in English, opening the fixed path', () => {
    expect(runnerScopeNotification({ language: 'ru', projectName: 'Storify' }).notification).toEqual({
      title: 'Новый проект на общих раннерах',
      body: 'Проект «Storify»: подробности в консоли.',
      tag: 'account-notice',
      icon: '/icons/production/icon-192.png',
      lang: 'ru',
      data: {
        onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: ACCOUNT_NOTICE_PUSH_URL } },
      },
    });
    expect(runnerScopeNotification({ language: 'en', projectName: 'Storify' }).notification).toMatchObject({
      title: 'New project on account-wide runners',
      body: 'Project “Storify”: details in the console.',
      lang: 'en',
    });
  });

  it('cleans the untrusted project name like every push text', () => {
    const { body } = runnerScopeNotification({
      language: 'en',
      projectName: 'Sto\u202Erify\u0000 \u200B' + 'x'.repeat(200),
    }).notification;
    for (const forbidden of ['\u202E', '\u0000', '\u200B']) {
      expect(body).not.toContain(forbidden);
    }
    expect([...body].length).toBeLessThanOrEqual(PUSH_TEXT_MAX_LENGTH);
    expect(body.startsWith('Project “Storify x')).toBe(true);
  });
});

describe('runnerWidenedNotification (#1085)', () => {
  it('names the first project and how many more, in both languages, opening the notice list', () => {
    expect(
      runnerWidenedNotification({ language: 'ru', projectName: 'Storify', moreProjects: 2 }).notification,
    ).toEqual({
      title: 'Раннер получил доступ ко всем проектам',
      body: 'Проект «Storify» и ещё 2: подробности в консоли.',
      tag: 'account-notice',
      icon: '/icons/production/icon-192.png',
      lang: 'ru',
      data: {
        onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: ACCOUNT_NOTICE_PUSH_URL } },
      },
    });
    expect(
      runnerWidenedNotification({ language: 'en', projectName: 'Storify', moreProjects: 2 }).notification,
    ).toMatchObject({
      title: 'A runner now has access to all projects',
      body: 'Project “Storify” and 2 more: details in the console.',
      lang: 'en',
    });
  });

  it('reads as the one-project body when the runner serves a single project', () => {
    expect(
      runnerWidenedNotification({ language: 'ru', projectName: 'Storify', moreProjects: 0 }).notification
        .body,
    ).toBe('Проект «Storify»: подробности в консоли.');
    expect(
      runnerWidenedNotification({ language: 'en', projectName: 'Storify', moreProjects: 0 }).notification
        .body,
    ).toBe('Project “Storify”: details in the console.');
  });

  it('cleans the untrusted project name and refuses a count that is not one', () => {
    const { body } = runnerWidenedNotification({
      language: 'en',
      projectName: 'Sto\u202Erify\u0000 \u200B' + 'x'.repeat(200),
      moreProjects: 3,
    }).notification;
    for (const forbidden of ['\u202E', '\u0000', '\u200B']) {
      expect(body).not.toContain(forbidden);
    }
    expect([...body].length).toBeLessThanOrEqual(PUSH_TEXT_MAX_LENGTH);
    expect(() => runnerWidenedNotification({ language: 'en', projectName: 'x', moreProjects: -1 })).toThrow(
      RangeError,
    );
    expect(() => runnerWidenedNotification({ language: 'en', projectName: 'x', moreProjects: 1.5 })).toThrow(
      RangeError,
    );
  });
});

describe('accountStopNotification (#1559)', () => {
  it.each([
    ['ru', 'stopped', 'Вся работа остановлена', 'Подробности в консоли.'],
    ['ru', 'resumed', 'Работа возобновлена', 'Подробности в консоли.'],
    ['en', 'stopped', 'All work is stopped', 'Details in the console.'],
    ['en', 'resumed', 'Work is resumed', 'Details in the console.'],
  ] as const)(
    'says in %s that work was %s, and nothing about who or what',
    (language, trigger, title, body) => {
      expect(accountStopNotification(language, trigger).notification).toMatchObject({
        title,
        body,
        tag: 'account-notice',
        lang: language,
        data: {
          onActionClick: {
            default: { operation: 'navigateLastFocusedOrOpen', url: ACCOUNT_NOTICE_PUSH_URL },
          },
        },
      });
    },
  );
});

describe('repositoryRefusedNotification (#1612)', () => {
  it('names the project and nothing else', () => {
    expect(
      repositoryRefusedNotification({ language: 'ru', projectName: 'Storify' }).notification,
    ).toMatchObject({
      title: 'Раннер не принял репозиторий проекта',
      body: 'Проект «Storify»: подробности в консоли.',
      tag: 'account-notice',
    });
  });
});

describe('noticeDigestNotification (#793, decision 6a)', () => {
  it.each([
    [1, '1 уведомление'],
    [2, '2 уведомления'],
    [5, '5 уведомлений'],
    [11, '11 уведомлений'],
    [21, '21 уведомление'],
    [104, '104 уведомления'],
  ])('counts %i in Russian with the right plural', (count, title) => {
    expect(noticeDigestNotification('ru', count).notification).toMatchObject({
      title,
      body: 'Подробности в консоли.',
      tag: 'account-notice-digest',
      lang: 'ru',
      data: {
        onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: ACCOUNT_NOTICE_PUSH_URL } },
      },
    });
  });

  it('counts in English and caps the number it names', () => {
    expect(noticeDigestNotification('en', 1).notification.title).toBe('1 notice');
    expect(noticeDigestNotification('en', 7).notification.title).toBe('7 notices');
    expect(noticeDigestNotification('en', NOTICE_DIGEST_COUNT_MAX + 50).notification.title).toBe(
      `${String(NOTICE_DIGEST_COUNT_MAX)} notices`,
    );
  });

  it('refuses a count that is not a positive integer', () => {
    expect(() => noticeDigestNotification('ru', 0)).toThrow(RangeError);
    expect(() => noticeDigestNotification('ru', 1.5)).toThrow(RangeError);
  });

  it('pluralOf follows the language: uk and en by CLDR', () => {
    const uk = (n: number): string =>
      pluralOf('uk', n, { one: 'one', few: 'few', many: 'many', other: 'other' });
    expect([1, 2, 4, 5, 11, 12, 21, 22, 25, 101].map(uk)).toEqual([
      'one',
      'few',
      'few',
      'many',
      'many',
      'many',
      'one',
      'few',
      'many',
      'one',
    ]);
    expect([1, 2].map((n) => pluralOf('en', n, { one: 'one', other: 'other' }))).toEqual(['one', 'other']);
    expect([1, 2].map((n) => pluralOf('de', n, { one: 'one', other: 'other' }))).toEqual(['one', 'other']);
    expect([1, 2].map((n) => pluralOf('es', n, { one: 'one', other: 'other' }))).toEqual(['one', 'other']);
    // Polish keeps four forms: 1 one, 2–4 and 22–24 few, 0 and 5–21 many.
    expect(
      [1, 2, 4, 5, 12, 22, 25].map((n) =>
        pluralOf('pl', n, { one: 'one', few: 'few', many: 'many', other: 'other' }),
      ),
    ).toEqual(['one', 'few', 'few', 'many', 'many', 'few', 'many']);
    // Portuguese counts 0 and 1 as one; the console copy keeps the four keys for parity.
    expect([0, 1, 2, 5].map((n) => pluralOf('pt-BR', n, { one: 'one', other: 'other' }))).toEqual([
      'one',
      'one',
      'other',
      'other',
    ]);
  });

  it('pluralOf follows the language: ru by the last two digits', () => {
    const form = (n: number): string =>
      pluralOf('ru', n, { one: 'one', few: 'few', many: 'many', other: 'other' });
    expect([1, 2, 5, 11, 12, 14, 15, 21, 22, 25, 101, 111, 112].map(form)).toEqual([
      'one',
      'few',
      'many',
      'many',
      'many',
      'many',
      'many',
      'one',
      'few',
      'many',
      'one',
      'many',
      'many',
    ]);
  });
});

describe('linkNotification (#12)', () => {
  it('builds a notification whose tag and link are the same-origin path', () => {
    const message = linkNotification({
      language: 'en',
      title: 'Storify\u200B · PM replied',
      body: '#3 Plan',
      url: '/p/storify/chat',
    });
    expect(message.notification).toMatchObject({
      title: 'Storify · PM replied',
      body: '#3 Plan',
      tag: '/p/storify/chat',
      lang: 'en',
      data: {
        onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/p/storify/chat' } },
      },
    });
    expect(
      linkNotification({ language: 'ru', title: 't', body: 'b', url: '/p/storify/questions#4' }).notification
        .tag,
    ).toBe('/p/storify/questions#4');
  });

  it.each([
    'https://evil.example/',
    '//evil.example',
    'p/storify',
    '/p/storify?x=1',
    '/p/../x',
    '/p/storify#a',
    '',
  ])('refuses the url %j', (url) => {
    expect(() => linkNotification({ language: 'ru', title: 't', body: 'b', url })).toThrow(
      InvalidPushTargetError,
    );
  });
});

describe('forEnvironment (#237)', () => {
  const question = questionNotification({
    language: 'ru',
    slug: 'storify',
    projectName: 'Storify',
    number: 42,
    issueTitle: 'Plan',
    kind: 'answer',
    recommendedAction: false,
  });

  it('leaves a production notification exactly as built', () => {
    expect(forEnvironment(question, 'production')).toBe(question);
  });

  it.each([
    ['dev', '[Dev] Storify · нужен ваш ответ'],
    ['stage', '[Stage] Storify · нужен ваш ответ'],
    ['local', '[Local] Storify · нужен ваш ответ'],
  ] as const)('prefixes the %s title and swaps in its icon, nothing else', (environment, title) => {
    const marked = forEnvironment(question, environment);

    expect(marked.notification).toEqual({
      ...question.notification,
      title,
      icon: `/icons/${environment}/icon-192.png`,
    });
  });

  it('keeps a prefixed long title within the 120-character cut', () => {
    const long = testNotification('en');
    const marked = forEnvironment(
      { notification: { ...long.notification, title: 'x'.repeat(PUSH_TEXT_MAX_LENGTH) } },
      'stage',
    );

    expect([...marked.notification.title]).toHaveLength(PUSH_TEXT_MAX_LENGTH);
    expect(marked.notification.title.startsWith('[Stage] x')).toBe(true);
    expect(marked.notification.title.endsWith('…')).toBe(true);
  });
});

describe('chatReplyNotification (#17)', () => {
  it('opens the project chat, titled with the project, the reply as plain text', () => {
    expect(
      chatReplyNotification({
        language: 'ru',
        slug: 'storify',
        projectName: 'Storify',
        reply: '**Готово:** TC-12 и [TC-14](https://example.com).',
      }).notification,
    ).toEqual({
      title: 'PM ответил · Storify',
      body: 'Готово: TC-12 и TC-14.',
      tag: '/p/storify/chat',
      icon: '/icons/production/icon-192.png',
      lang: 'ru',
      data: {
        onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/p/storify/chat' } },
      },
    });
    expect(
      chatReplyNotification({ language: 'en', slug: 'storify', projectName: 'Storify', reply: 'Done.' })
        .notification,
    ).toMatchObject({ title: 'PM replied · Storify', body: 'Done.', lang: 'en' });
  });

  it('cuts a long reply and strips invisibles and bidi marks', () => {
    const { body } = chatReplyNotification({
      language: 'en',
      slug: 'storify',
      projectName: 'Storify',
      reply: `a\u202Eb\u200B${'x'.repeat(500)}`,
    }).notification;
    expect([...body].length).toBe(PUSH_TEXT_MAX_LENGTH);
    expect(body.startsWith('abx')).toBe(true);
  });

  it('refuses a slug that is not a project slug', () => {
    expect(() => chatPushUrl('../x')).toThrow(InvalidPushTargetError);
    expect(chatPushUrl('storify')).toBe('/p/storify/chat');
  });
});

// #1323 slice 4: «… · нужно ваше решение» and the «Как рекомендовано» button. The lock screen shows no more than before.
describe('questionNotification: decisions and the recommended action (#1323)', () => {
  const base = {
    language: 'ru',
    slug: 'storify',
    projectName: 'Storify',
    number: 42,
    issueTitle: 'Выбрать провайдера оплаты',
  } as const;

  it('titles a decision «нужно ваше решение» and keeps the body «#n title»', () => {
    const answer = questionNotification({ ...base, kind: 'answer', recommendedAction: false });
    const decision = questionNotification({ ...base, kind: 'decision', recommendedAction: false });

    expect(decision.notification.title).toBe('Storify · нужно ваше решение');
    expect(decision.notification).toEqual({ ...answer.notification, title: 'Storify · нужно ваше решение' });
    expect(decision.notification.actions).toBeUndefined();
    expect(decision.notification.data.onActionClick.recommended).toBeUndefined();
  });

  it('adds the button and its navigation to the second fixed URL form, nothing else', () => {
    expect(questionNotification({ ...base, kind: 'decision', recommendedAction: true }))
      .toMatchInlineSnapshot(`
      {
        "notification": {
          "actions": [
            {
              "action": "recommended",
              "title": "Как рекомендовано",
            },
          ],
          "body": "#42 Выбрать провайдера оплаты",
          "data": {
            "onActionClick": {
              "default": {
                "operation": "navigateLastFocusedOrOpen",
                "url": "/p/storify/questions#42",
              },
              "recommended": {
                "operation": "navigateLastFocusedOrOpen",
                "url": "/p/storify/questions/recommended#42",
              },
            },
          },
          "icon": "/icons/production/icon-192.png",
          "lang": "ru",
          "tag": "p/storify/questions/42",
          "title": "Storify · нужно ваше решение",
        },
      }
    `);
  });

  it('keeps the lock-screen fields as rich as an answer push: same body, tag and cut, no option text', () => {
    const issueTitle = `Хранилище ${'я'.repeat(200)}`;
    const answer = questionNotification({ ...base, issueTitle, kind: 'answer', recommendedAction: false });
    const decision = questionNotification({ ...base, issueTitle, kind: 'decision', recommendedAction: true });
    const { notification } = decision;

    expect(notification.body).toBe(answer.notification.body);
    expect([...notification.body]).toHaveLength(PUSH_TEXT_MAX_LENGTH);
    expect(notification.tag).toBe(answer.notification.tag);
    expect(Object.keys(notification).sort()).toEqual([...Object.keys(answer.notification), 'actions'].sort());
    // The only new visible text is the fixed button label.
    expect(notification.actions?.map((action) => action.title)).toEqual(['Как рекомендовано']);
    expect(JSON.stringify(notification)).not.toMatch(/рекомендуем|recommended\)|money|cost/i);
  });

  it('cuts a long project name in the decision title to 120 characters', () => {
    const { notification } = questionNotification({
      ...base,
      projectName: 'P'.repeat(300),
      kind: 'decision',
      recommendedAction: false,
    });
    expect([...notification.title]).toHaveLength(PUSH_TEXT_MAX_LENGTH);
  });

  it.each(PUSH_LANGUAGES)('has the decision title and the button label in %s', (language) => {
    const { notification } = questionNotification({
      ...base,
      language,
      kind: 'decision',
      recommendedAction: true,
    });
    expect(notification.title.startsWith('Storify · ')).toBe(true);
    expect(notification.title).not.toBe(
      questionNotification({ ...base, language, kind: 'answer', recommendedAction: false }).notification
        .title,
    );
    expect(notification.actions?.[0]?.title).toMatch(/\S/);
    expect(notification.lang).toBe(language);
  });

  it('only ever navigates: no operation but navigateLastFocusedOrOpen, never sendRequest', () => {
    const { notification } = questionNotification({ ...base, kind: 'decision', recommendedAction: true });
    const operations = Object.values(notification.data.onActionClick).map((entry) => entry?.operation);
    expect(operations).toEqual(['navigateLastFocusedOrOpen', 'navigateLastFocusedOrOpen']);
    // ngsw runs `onActionClick[action]` for a button: every action has exactly its own entry.
    for (const action of notification.actions ?? []) {
      expect(notification.data.onActionClick[action.action]).toBeDefined();
    }
  });

  it('keeps the button through forEnvironment', () => {
    const decision = questionNotification({ ...base, kind: 'decision', recommendedAction: true });
    const marked = forEnvironment(decision, 'dev').notification;
    expect(marked.actions).toEqual(decision.notification.actions);
    expect(marked.data).toEqual(decision.notification.data);
    expect(marked.title).toBe('[Dev] Storify · нужно ваше решение');
  });
});

describe('recommendedPushUrl (#1323)', () => {
  it('builds the recommended form of the item path', () => {
    expect(recommendedPushUrl('storify', 42)).toBe('/p/storify/questions/recommended#42');
  });

  it.each([
    ['a/b', 1],
    ['//evil', 1],
    ['Storify', 1],
    ['storify', 0],
    ['storify', 1.5],
    ['storify', Number.NaN],
  ])('refuses %j #%s', (slug, number) => {
    expect(() => recommendedPushUrl(slug, number)).toThrow(InvalidPushTargetError);
  });
});
