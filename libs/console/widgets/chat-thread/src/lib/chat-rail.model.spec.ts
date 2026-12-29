import {
  orchestrationRunFixture,
  runJobFixture,
  runningOrchestrationFixture,
  runStepFixture,
} from '@console/entities/orchestration';
import type { QuestionItem } from '@console/entities/question';
import type { JobDto, OrchestrationRunChildDto } from '@shared/contracts';
import { RAIL_WORK_ROWS_SHOWN, railQuestionsOf, railWorkOf } from './chat-rail.model';

const SLUG = 'team-console';
const NOW = Date.parse('2026-12-02T14:10:00.000Z');

const question = (number: number, overrides: Partial<QuestionItem> = {}): QuestionItem => ({
  project: { slug: SLUG, name: 'Team console' },
  section: 'question',
  number,
  title: `Question ${String(number)}`,
  url: null,
  ask: null,
  body: null,
  authorTrusted: true,
  allowedCommands: ['approve', 'reject'],
  category: null,
  categories: [],
  recommendation: null,
  context: null,
  ...overrides,
});

const child = (
  id: string,
  job: Partial<JobDto>,
  prNumber: number | null = null,
): OrchestrationRunChildDto => ({
  job: runJobFixture({ id, kind: 'task', role: 'dev', state: 'running', items: [412], ...job }),
  prNumber,
});

describe('railQuestionsOf', () => {
  it('names the first three questions, each with its kind, and links a console item to its task screen', () => {
    const rows = railQuestionsOf(
      [
        question(412, { key: 'TC-412' }),
        question(7, { section: 'design' }),
        question(9, { section: 'release' }),
        question(10),
      ],
      SLUG,
    );

    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      number: 412,
      title: 'Question 412',
      sectionKey: 'questions.section.question',
      link: ['/p', SLUG, 't', '412'],
    });
    expect(rows[1]?.sectionKey).toBe('questions.section.design');
    // A GitHub issue has no task screen: the Questions section, where it is answered.
    expect(rows[1]?.link).toEqual(['/p', SLUG, 'questions']);
  });

  it('shows nothing for a project with no question waiting', () => {
    expect(railQuestionsOf([], SLUG)).toEqual([]);
  });
});

describe('railWorkOf', () => {
  it('is empty before any run and after the last one ended', () => {
    expect(railWorkOf(null, SLUG, NOW).isEmpty).toBe(true);
    const idle = orchestrationRunFixture({
      orchestration: { ...runningOrchestrationFixture(), state: 'idle', liveStepId: null },
      steps: [],
    });
    expect(railWorkOf(idle, SLUG, NOW)).toMatchObject({
      phase: 'never',
      isEmpty: true,
      rows: [],
      line: null,
    });
  });

  it('lists the live children of a running run, the newest step first, finished ones left out', () => {
    const run = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({
        liveStepId: null,
        children: { queued: 1, running: 1, finished: 1, failed: 0 },
      }),
      steps: [
        runStepFixture({
          n: 2,
          children: [
            child('job-2', { state: 'queued', items: [415], role: 'dev-heavy' }),
            child('job-3', { state: 'finished', items: [410] }),
          ],
        }),
        runStepFixture({
          n: 1,
          children: [child('job-1', { state: 'running', items: [412] }, 455)],
        }),
      ],
    });

    const work = railWorkOf(run, SLUG, NOW);

    expect(work.isEmpty).toBe(false);
    expect(work.phase).toBe('children');
    expect(work.line).toEqual({
      key: 'run.state.children',
      params: { running: '1', queued: '1', finished: '1' },
    });
    expect(work.rows.map((row) => row.key)).toEqual(['job-2', 'job-1']);
    expect(work.rows[0]).toEqual({
      key: 'job-2',
      kind: 'task',
      items: [415],
      roleKey: 'teamConfig.role.name.dev-heavy',
      stateKey: 'jobs.state.queued',
      prNumber: null,
      link: ['/p', SLUG, 't', '415'],
    });
    expect(work.rows[1]?.prNumber).toBe(455);
  });

  it('keeps the first five live children; the board link has the rest', () => {
    const run = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({ liveStepId: null }),
      steps: [
        runStepFixture({
          children: Array.from({ length: 7 }, (_, i) =>
            child(`job-${String(i)}`, { state: 'queued', items: [400 + i] }),
          ),
        }),
      ],
    });

    const work = railWorkOf(run, SLUG, NOW);

    expect(work.rows).toHaveLength(RAIL_WORK_ROWS_SHOWN);
  });

  it('speaks of the step while the step itself is live, and of the owner while the run waits', () => {
    const stepping = orchestrationRunFixture();
    expect(railWorkOf(stepping, SLUG, NOW).line?.key).toBe('run.state.starting');

    const waiting = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({ state: 'waiting-owner' }),
    });
    expect(railWorkOf(waiting, SLUG, NOW)).toMatchObject({ phase: 'waiting', isEmpty: false });
    expect(railWorkOf(waiting, SLUG, NOW).line?.key).toBe('run.state.waiting');
  });

  it('says nothing is in work for a stalled run with no live child, instead of a bare title', () => {
    const run = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({ liveStepId: null }),
      steps: [runStepFixture({ children: [child('job-1', { state: 'finished', items: [412] })] })],
    });

    // A year on: whatever moment the fixture last moved, it has stalled since.
    const work = railWorkOf(run, SLUG, NOW + 365 * 24 * 60 * 60 * 1000);

    expect(work).toMatchObject({ phase: 'stalled', line: null, rows: [], isEmpty: true });
  });

  it('gives a review without an item no link, and a job with a blank role no role', () => {
    const run = orchestrationRunFixture({
      orchestration: runningOrchestrationFixture({ liveStepId: null }),
      steps: [
        runStepFixture({ children: [child('review-1', { kind: 'review', role: '', items: [] }, 455)] }),
      ],
    });

    const [row] = railWorkOf(run, SLUG, NOW).rows;

    expect(row).toMatchObject({ kind: 'review', roleKey: null, link: null, prNumber: 455 });
  });
});
