import type { NeedsYouDto, QuestionsDto } from '@shared/contracts';
import {
  githubIssueUrlOf,
  isNeedsYouDto,
  isQuestionsDto,
  needsYouViewOf,
  projectQuestionsOf,
  safeGitHubUrl,
} from './question.model';

const needsYou = (): NeedsYouDto => ({
  items: [
    {
      section: 'question',
      number: 72,
      key: null,
      askId: null,
      title: 'План к демо',
      url: 'https://github.com/geeera/team-console/issues/72',
      ask: '/approve — начинаем',
      authorTrusted: true,
      category: 'scope',
      categories: ['scope'],
      recommendation: null,
      context: {
        summary: 'Кратко',
        question: 'Начинаем?',
        why: null,
        ifApproved: 'Начнём.',
        ifRejected: null,
        costAndRisk: null,
        structured: true,
      },
      project: { slug: 'team-console', name: 'Team Console' },
      allowedCommands: ['approve', 'reject'],
    },
    {
      section: 'release',
      number: 9,
      key: null,
      askId: null,
      title: 'Demo go / no-go',
      url: null,
      ask: null,
      authorTrusted: false,
      category: null,
      categories: [],
      recommendation: null,
      context: null,
      project: { slug: 'storify', name: 'Storify' },
      allowedCommands: ['go', 'no-go', 'override'],
    },
  ],
  projects: [
    {
      slug: 'team-console',
      name: 'Team Console',
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
      problem: null,
    },
    {
      slug: 'storify',
      name: 'Storify',
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
      problem: null,
    },
    {
      slug: 'broken',
      name: 'Broken',
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
      problem: { type: 'github-app-not-installed', title: 'not installed', status: 409 },
    },
  ],
  omittedProjects: [{ slug: 'seventh', name: 'Seventh' }],
});

describe('isNeedsYouDto', () => {
  it('accepts the #35 body', () => {
    expect(isNeedsYouDto(needsYou())).toBe(true);
  });

  it('accepts a console-tracker row by its key (#434)', () => {
    expect(
      isNeedsYouDto({ ...needsYou(), items: [{ ...needsYou().items[0], key: 'TC-310', url: null }] }),
    ).toBe(true);
  });

  it.each([
    ['a non-object', 'x'],
    ['items missing', { projects: [], omittedProjects: [] }],
    ['an unknown section', { ...needsYou(), items: [{ ...needsYou().items[0], section: 'chat' }] }],
    [
      'an unknown command',
      { ...needsYou(), items: [{ ...needsYou().items[0], allowedCommands: ['merge'] }] },
    ],
    ['a string number', { ...needsYou(), items: [{ ...needsYou().items[0], number: '72' }] }],
    ['no project tag', { ...needsYou(), items: [{ ...needsYou().items[0], project: null }] }],
    ['trust missing', { ...needsYou(), items: [{ ...needsYou().items[0], authorTrusted: 'yes' }] }],
    ['an unknown category', { ...needsYou(), items: [{ ...needsYou().items[0], category: 'fun' }] }],
    ['no category member', { ...needsYou(), items: [{ ...needsYou().items[0], category: undefined }] }],
    ['no key member', { ...needsYou(), items: [{ ...needsYou().items[0], key: undefined }] }],
    ['a key that is not text', { ...needsYou(), items: [{ ...needsYou().items[0], key: 310 }] }],
    [
      'an unknown recommendation',
      { ...needsYou(), items: [{ ...needsYou().items[0], recommendation: 'override' }] },
    ],
    [
      'a context field that is not text',
      {
        ...needsYou(),
        items: [{ ...needsYou().items[0], context: { ...needsYou().items[0]?.context, why: 1 } }],
      },
    ],
    [
      'a context without structured',
      { ...needsYou(), items: [{ ...needsYou().items[0], context: { summary: 'x' } }] },
    ],
  ])('refuses %s', (_name, body) => {
    expect(isNeedsYouDto(body)).toBe(false);
  });
});

describe('question context (#276)', () => {
  it('carries the server context, and reads a missing one as none', () => {
    const view = needsYouViewOf(needsYou());
    expect(view.items[0]?.context).toMatchObject({ summary: 'Кратко', structured: true });
    expect(view.items[1]?.context).toBeNull();

    const older = { ...needsYou(), items: needsYou().items.map(({ context: _context, ...rest }) => rest) };
    expect(isNeedsYouDto(older)).toBe(true);
    expect(needsYouViewOf(older as unknown as NeedsYouDto).items[0]?.context).toBeNull();
  });
});

describe('owner questions (#1321)', () => {
  const questions = [
    {
      number: 1,
      text: 'Где хранить?',
      options: [
        { letter: 'a', text: 'R2', recommended: true },
        { letter: 'b', text: 'SeaweedFS', recommended: false },
      ],
    },
  ];
  const withQuestions = (value: unknown): unknown => {
    const dto = needsYou();
    return {
      ...dto,
      items: dto.items.map((item, index) => (index === 0 ? { ...item, ownerQuestions: value } : item)),
    };
  };

  it('carries the questions, and reads an absent field as none', () => {
    const view = needsYouViewOf(withQuestions(questions) as NeedsYouDto);
    expect(view.items[0]?.ownerQuestions).toEqual(questions);
    expect(view.items[1]?.ownerQuestions).toBeNull();
  });

  it('refuses a question without exactly one recommended option, or with an unknown letter', () => {
    const none = [
      { ...questions[0], options: questions[0]?.options.map((o) => ({ ...o, recommended: false })) },
    ];
    const two = [
      { ...questions[0], options: questions[0]?.options.map((o) => ({ ...o, recommended: true })) },
    ];
    const letter = [
      { ...questions[0], options: [{ letter: 'z', text: 'x', recommended: true }, questions[0]?.options[1]] },
    ];
    for (const value of [none, two, letter, 'Q1']) {
      expect(isNeedsYouDto(withQuestions(value))).toBe(false);
    }
  });
});

describe('needsYouViewOf', () => {
  it('keeps the server order and tags, lists read projects, problems and omitted ones', () => {
    const view = needsYouViewOf(needsYou());

    expect(view.items.map((item) => `${item.project.slug}#${item.number}`)).toEqual([
      'team-console#72',
      'storify#9',
    ]);
    expect(view.items[0]?.body).toBeNull();
    expect(view.readSlugs).toEqual(['team-console', 'storify']);
    expect(view.problems).toEqual([
      {
        project: { slug: 'broken', name: 'Broken' },
        problem: { type: 'github-app-not-installed', title: 'not installed', status: 409 },
      },
    ]);
    expect(view.omitted).toEqual([{ slug: 'seventh', name: 'Seventh' }]);
    expect(view.setups).toEqual([]);
  });

  it('lists projects that need setup with their github.com checklist link (#205)', () => {
    const body = needsYou();
    const checklist = 'https://github.com/geeera/storify/blob/HEAD/.product-team/owner-checklist.md';
    const view = needsYouViewOf({
      ...body,
      projects: [
        { ...body.projects[0]!, setup: true, setupUrl: 'https://evil.example/owner-checklist.md' },
        { ...body.projects[1]!, setup: true, setupUrl: checklist },
        body.projects[2]!,
      ],
    });

    expect(view.setups).toEqual([
      { project: { slug: 'team-console', name: 'Team Console' }, url: null },
      { project: { slug: 'storify', name: 'Storify' }, url: checklist },
    ]);
  });

  it('a project whose inbox could not be read is a problem, never also a setup row', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      projects: [{ ...body.projects[2]!, setup: true, setupUrl: 'https://github.com/geeera/broken' }],
    });

    expect(view.setups).toEqual([]);
    expect(view.problems).toHaveLength(1);
  });

  it('offers only the commands the owner grammar allows for the section', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      items: body.items
        .slice(0, 1)
        .map((item) => ({ ...item, allowedCommands: ['approve', 'go', 'done', 'reject'] })),
    });

    expect(view.items[0]?.allowedCommands).toEqual(['approve', 'reject']);
  });
});

describe('projectQuestionsOf / isQuestionsDto', () => {
  it('carries the body and tags every item with the project', () => {
    const dto: QuestionsDto = {
      items: [
        {
          section: 'owner',
          number: 21,
          key: null,
          askId: null,
          title: 'Cloudflare account',
          url: 'https://github.com/geeera/team-console/issues/21',
          ask: null,
          authorTrusted: true,
          category: null,
          categories: [],
          recommendation: null,
          context: null,
          body: 'Steps\n1. …',
          allowedCommands: ['done'],
        },
      ],
    };

    expect(isQuestionsDto(dto)).toBe(true);
    expect(isQuestionsDto({ items: [{ ...dto.items[0], body: null }] })).toBe(false);
    const [item] = projectQuestionsOf({ slug: 'team-console', name: 'Team Console' }, dto);
    expect(item?.project).toEqual({ slug: 'team-console', name: 'Team Console' });
    expect(item?.body).toBe('Steps\n1. …');
    expect(item?.allowedCommands).toEqual(['done']);
  });
});

describe('safeGitHubUrl', () => {
  it('keeps github.com links only', () => {
    expect(safeGitHubUrl('https://github.com/a/b/issues/1')).toBe('https://github.com/a/b/issues/1');
    expect(safeGitHubUrl('javascript:alert(1)')).toBeNull();
    expect(safeGitHubUrl('https://github.com.evil.example/a')).toBeNull();
    expect(safeGitHubUrl('http://github.com/a')).toBeNull();
    expect(safeGitHubUrl(null)).toBeNull();
  });
});

describe('githubIssueUrlOf', () => {
  it('links the registry repository’s issue', () => {
    expect(githubIssueUrlOf('geeera/storify', 42)).toBe('https://github.com/geeera/storify/issues/42');
  });

  it('refuses a repository or number it cannot trust', () => {
    expect(githubIssueUrlOf('geeera/storify/../x', 42)).toBeNull();
    expect(githubIssueUrlOf('//evil.example/x', 42)).toBeNull();
    expect(githubIssueUrlOf('geeera', 42)).toBeNull();
    expect(githubIssueUrlOf('geeera/storify', 0)).toBeNull();
    expect(githubIssueUrlOf('geeera/storify', 1.5)).toBeNull();
  });
});

describe('the budget stop (#684)', () => {
  const stop = { month: '2026-11', spentUsd: 201.5, budgetUsd: 200, stoppedAt: '2026-11-16T10:00:00.000Z' };

  it('lists one row per stopped project, read or not', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      projects: [
        { ...body.projects[0]!, budgetStop: stop },
        body.projects[1]!,
        { ...body.projects[2]!, budgetStop: stop },
      ],
    });
    expect(view.budgetStops).toEqual([
      { project: { slug: 'team-console', name: 'Team Console' }, ...stop, paused: false, canManage: true },
      { project: { slug: 'broken', name: 'Broken' }, ...stop, paused: false, canManage: true },
    ]);
    expect(needsYouViewOf(body).budgetStops).toEqual([]);
  });

  it('carries the project’s own pause (#739): a non-budget pause beside `stoppedAt: null` the row must not word away', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      projects: [
        { ...body.projects[0]!, paused: true, budgetStop: { ...stop, stoppedAt: null } },
        body.projects[1]!,
        body.projects[2]!,
      ],
    });
    expect(view.budgetStops).toEqual([
      {
        project: { slug: 'team-console', name: 'Team Console' },
        ...stop,
        stoppedAt: null,
        paused: true,
        canManage: true,
      },
    ]);
  });

  it('reads canManage false only when the server says so (#735); absent or true otherwise', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      projects: [
        { ...body.projects[0]!, canManage: false, budgetStop: stop },
        body.projects[1]!,
        body.projects[2]!,
      ],
    });
    expect(view.budgetStops[0]?.canManage).toBe(false);
  });

  it('accepts a member’s row without spentUsd (#1419) and adds no spentUsd key to its view', () => {
    const { spentUsd: _spent, ...memberStop } = stop;
    const body = needsYou();
    const dto = {
      ...body,
      projects: [
        { ...body.projects[0]!, canManage: false, budgetStop: memberStop },
        body.projects[1]!,
        body.projects[2]!,
      ],
    };
    expect(isNeedsYouDto(dto)).toBe(true);
    const [row] = needsYouViewOf(dto).budgetStops;
    expect(row).toEqual({
      project: { slug: 'team-console', name: 'Team Console' },
      ...memberStop,
      paused: false,
      canManage: false,
    });
    expect(Object.keys(row ?? {})).not.toContain('spentUsd');
  });

  it('accepts a member’s row without spentUsd or budgetUsd (#1428) and adds neither key to its view', () => {
    const { spentUsd: _spent, budgetUsd: _budget, ...memberStop } = stop;
    const body = needsYou();
    const dto = {
      ...body,
      projects: [
        { ...body.projects[0]!, canManage: false, budgetStop: memberStop },
        body.projects[1]!,
        body.projects[2]!,
      ],
    };
    expect(isNeedsYouDto(dto)).toBe(true);
    const [row] = needsYouViewOf(dto).budgetStops;
    expect(row).toEqual({
      project: { slug: 'team-console', name: 'Team Console' },
      ...memberStop,
      paused: false,
      canManage: false,
    });
    expect(Object.keys(row ?? {})).not.toContain('budgetUsd');
  });

  it.each([
    ['a month that is not YYYY-MM', { ...stop, month: 'November' }],
    ['a negative spend', { ...stop, spentUsd: -1 }],
    ['a spend as text', { ...stop, spentUsd: '1' }],
    ['a null spend', { ...stop, spentUsd: null }],
    ['a budget that is not a number', { ...stop, budgetUsd: '200' }],
    ['a null budget', { ...stop, budgetUsd: null }],
    ['an undefined budget', { ...stop, budgetUsd: undefined }],
    ['no stop time', { month: stop.month, spentUsd: 1, budgetUsd: 1 }],
  ])('refuses %s', (_name, budgetStop) => {
    const body = needsYou();
    expect(isNeedsYouDto({ ...body, projects: [{ ...body.projects[0], budgetStop }] })).toBe(false);
  });
});

describe('the console run waiting for the owner (#1035)', () => {
  const wait = {
    runId: '01M6YSNJ00000000000000R001',
    steps: 3,
    reason: 'step-lost' as const,
    since: '2026-11-30T10:00:00.000Z',
  };

  it('lists one row per project whose run waits, and none without', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      projects: [{ ...body.projects[0]!, orchestrationWait: wait }, body.projects[1]!, body.projects[2]!],
    });
    expect(view.orchestrationWaits).toEqual([
      { project: { slug: 'team-console', name: 'Team Console' }, ...wait },
    ]);
    expect(needsYouViewOf(body).orchestrationWaits).toEqual([]);
  });

  it.each([
    ['an unknown reason', { ...wait, reason: 'bored' }],
    ['a run id that is no ULID', { ...wait, runId: 'run-1' }],
    ['no step', { ...wait, steps: 0 }],
    ['no since', { runId: wait.runId, steps: 3, reason: 'owner' }],
  ])('refuses %s', (_name, orchestrationWait) => {
    const body = needsYou();
    expect(isNeedsYouDto({ ...body, projects: [{ ...body.projects[0], orchestrationWait }] })).toBe(false);
  });

  it('keeps the stall the runner escalated (#1320)', () => {
    const body = needsYou();
    const stalled = { ...wait, reason: 'next-missing' as const, stall: { nudges: 2 } };
    const dto = { ...body, projects: [{ ...body.projects[0]!, orchestrationWait: stalled }] };
    expect(isNeedsYouDto(dto)).toBe(true);
    expect(needsYouViewOf(dto).orchestrationWaits[0]?.stall).toEqual({ nudges: 2 });
  });

  it.each([
    ['a stall without a count', {}],
    ['a negative count', { nudges: -1 }],
    ['a count that is not a number', { nudges: '2' }],
  ])('refuses %s', (_name, stall) => {
    const body = needsYou();
    const orchestrationWait = { ...wait, reason: 'next-missing', stall };
    expect(isNeedsYouDto({ ...body, projects: [{ ...body.projects[0], orchestrationWait }] })).toBe(false);
  });
});

describe('the stalled Run-now job (#1320)', () => {
  const stalledJob = {
    jobId: '01M6YSNJ00000000000000J001',
    kind: 'slot-dev' as const,
    nudges: 2,
    since: '2026-12-10T11:05:00.000Z',
  };

  it('lists one row per project with a stalled job, and none without', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      projects: [{ ...body.projects[0]!, stalledJob }, body.projects[1]!, body.projects[2]!],
    });
    expect(view.stalledJobs).toEqual([
      { project: { slug: 'team-console', name: 'Team Console' }, ...stalledJob },
    ]);
    expect(needsYouViewOf(body).stalledJobs).toEqual([]);
  });

  it.each([
    ['an unknown kind', { ...stalledJob, kind: 'nap' }],
    ['a job id that is no ULID', { ...stalledJob, jobId: 'job-1' }],
    ['a negative count', { ...stalledJob, nudges: -1 }],
    ['an unreadable time', { ...stalledJob, since: 'yesterday' }],
    ['no time', { jobId: stalledJob.jobId, kind: 'burn', nudges: 1 }],
  ])('refuses %s', (_name, value) => {
    const body = needsYou();
    expect(isNeedsYouDto({ ...body, projects: [{ ...body.projects[0], stalledJob: value }] })).toBe(false);
  });
});

describe('the concurrency stop (#746)', () => {
  it('lists one row per project the account’s entitlement holds back, and none without', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      projects: [
        { ...body.projects[0]!, concurrencyStop: { queuedJobs: 2 } },
        body.projects[1]!,
        body.projects[2]!,
      ],
    });
    expect(view.concurrencyStops).toEqual([
      { project: { slug: 'team-console', name: 'Team Console' }, queuedJobs: 2 },
    ]);
    expect(needsYouViewOf(body).concurrencyStops).toEqual([]);
  });

  it.each([
    ['no count', {}],
    ['a count below one', { queuedJobs: 0 }],
    ['a count that is not an integer', { queuedJobs: 1.5 }],
    ['a count that is not a number', { queuedJobs: '2' }],
  ])('refuses %s', (_name, concurrencyStop) => {
    const body = needsYou();
    expect(isNeedsYouDto({ ...body, projects: [{ ...body.projects[0], concurrencyStop }] })).toBe(false);
  });
});

describe('the Actions workflow drift (#874)', () => {
  const drift = { drift: 'modified', checkedAt: '2026-11-20T09:00:00.000Z' } as const;

  it('lists one row per drifted project, with when it was checked, and none without', () => {
    const body = needsYou();
    const view = needsYouViewOf({
      ...body,
      projects: [{ ...body.projects[0]!, actionsDrift: drift }, body.projects[1]!, body.projects[2]!],
    });
    expect(view.actionsDrifts).toEqual([
      { project: { slug: 'team-console', name: 'Team Console' }, ...drift },
    ]);
    expect(needsYouViewOf(body).actionsDrifts).toEqual([]);
  });

  it.each([
    ['a word that is no drift', { ...drift, drift: 'ok' }],
    ['no check time', { drift: 'modified' }],
    ['an extra key', { ...drift, sha256: 'a'.repeat(64) }],
  ])('refuses %s', (_name, actionsDrift) => {
    const body = needsYou();
    expect(isNeedsYouDto({ ...body, projects: [{ ...body.projects[0], actionsDrift }] })).toBe(false);
  });
});
