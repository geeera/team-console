import {
  DEFAULT_FREEZE_DAYS,
  GOAL_BLOCKER_READS,
  itemKeyOf,
  type GoalBlockerDto,
  type OverviewGoalDto,
  type GoalSource,
  type GoalSourceState,
} from '@shared/contracts';
import { askOf } from '@shared/owner-grammar';
import { withoutInvisibles } from '@shared/plain-text';
import { ulidTimeOf, type Logger } from '@worker/core';
import {
  InboxRepo,
  ItemLinksRepo,
  ItemsRepo,
  JobsRepo,
  PullRequestsRepo,
  SprintsRepo,
  TeamStateRepo,
  type GoalJobsRecord,
  type GoalLinksRecord,
  type ItemSummaryRecord,
  type OpenPullHead,
  type SprintRecord,
  type TrackerProject,
} from '@worker/db';
import { GitHubError } from '@worker/github';
import {
  EPIC_LABEL,
  INBOX_EXCLUDED_FLAGS,
  githubUrlOrNull,
  goalLineOf,
  pickCurrentSprint,
  sprintToday,
  type GoalFactClosedSprint,
  type GoalFactItem,
  type GoalFacts,
  type IssueRecord,
  type MilestoneRecord,
} from '@worker/read-models';
import { labelsOf } from '../tracker/dto';
import { freezeDaysOfFile, type ProjectReads } from './project-reads';

/** Live jobs listed in «Сейчас»; a project with more is shown as read in part. */
export const GOAL_LIVE_JOBS_MAX = 50;
/** Open pull requests looked at for their item; a repository with more is read in part. */
export const GOAL_OPEN_PULLS_MAX = 200;
/** Open console-tracker items read; past this the list is read in part. */
export const GOAL_TRACKER_ITEMS_MAX = 500;

const HOUR_MS = 3_600_000;
const IDLE_WINDOW_MS = 24 * HOUR_MS;

/**
 * The branch the plugin's picker names for an item (`<prefix>/<number>-<slug>`, `ptlib/picker._entry`). A structured
 * name the team writes, not free text: on GitHub Issues it is the only link from an open pull request to its item
 * that D1 holds.
 */
const ITEM_BRANCH = /^(?:feature|fix|hotfix)\/([1-9][0-9]{0,8})(?:-|$)/;

/** `true` when today (in the sprint calendar's zone) is inside the sprint's freeze window (`calendar.freeze_window`). */
export function isFreezeDay(dueOn: string | null, freezeDays: number, today: string): boolean {
  if (dueOn === null) {
    return false;
  }
  const due = Date.parse(`${dueOn}T00:00:00Z`);
  const start = new Date(due - freezeDays * 24 * HOUR_MS).toISOString().slice(0, 10);
  return start <= today && today <= dueOn;
}

function openPullItemsOf(heads: readonly OpenPullHead[]): Set<number> {
  const items = new Set<number>();
  for (const head of heads) {
    if (head.item !== null) {
      items.add(head.item);
    }
    const match = ITEM_BRANCH.exec(head.headRef);
    if (match?.[1] !== undefined) {
      items.add(Number(match[1]));
    }
  }
  return items;
}

/** The D1 part both trackers share: the run, the live jobs, recent job activity and the open pull requests. */
interface SharedFacts {
  readonly run: GoalFacts['run'];
  readonly jobs: GoalFacts['jobs'];
  readonly lastJobActivity: GoalFacts['lastJobActivity'];
  readonly openPullItems: GoalFacts['openPullItems'];
  readonly jobsState: GoalSourceState;
}

async function sharedFactsOf(
  db: D1Database,
  project: TrackerProject,
  nowMs: number,
  logger: Logger,
): Promise<SharedFacts> {
  try {
    const since = new Date(nowMs - IDLE_WINDOW_MS).toISOString();
    const [run, jobs, pulls]: [
      Awaited<ReturnType<TeamStateRepo['orchestrationOf']>>,
      GoalJobsRecord,
      Awaited<ReturnType<PullRequestsRepo['openHeadsOf']>>,
    ] = await Promise.all([
      new TeamStateRepo(db).orchestrationOf(project.slug),
      new JobsRepo(db).goalJobsOf(project.accountId, project.slug, since, GOAL_LIVE_JOBS_MAX),
      new PullRequestsRepo(db).openHeadsOf(project.slug, GOAL_OPEN_PULLS_MAX),
    ]);
    const runStart = run.runId === null ? null : ulidTimeOf(run.runId);
    return {
      run: runStart === null ? null : { since: new Date(runStart).toISOString(), steps: run.steps },
      jobs: jobs.live,
      lastJobActivity: jobs.activity,
      openPullItems: openPullItemsOf(pulls.heads),
      jobsState: jobs.complete && pulls.complete ? 'ok' : 'truncated',
    };
  } catch (error: unknown) {
    // A failed D1 read leaves «Сейчас» and the idle rule unread; the rest of the screen still answers.
    logger.error('goal jobs read failed', { slug: project.slug, error: String(error) });
    return {
      run: null,
      jobs: [],
      lastJobActivity: new Map(),
      openPullItems: new Set(),
      jobsState: 'failed',
    };
  }
}

async function sourceOf<T>(
  read: () => Promise<{ readonly complete: boolean } & T>,
): Promise<{ readonly value: T | null; readonly state: GoalSourceState }> {
  try {
    const value = await read();
    return { value, state: value.complete ? 'ok' : 'truncated' };
  } catch (error: unknown) {
    // A GitHub refusal or the request's spent subrequest budget: this source is unread, never a lower number.
    if (error instanceof GitHubError) {
      return { value: null, state: 'failed' };
    }
    throw error;
  }
}

function isOwnerFacing(issue: IssueRecord): boolean {
  return !issue.isPullRequest && !INBOX_EXCLUDED_FLAGS.some((flag) => issue.labels.includes(flag));
}

/**
 * The overview card's «До цели» line (#1324 §9) from the open issues the inbox already read (`goalOpenIssues`): the
 * same items and the same grouping as the screen, with no blocker read.
 */
export function githubGoalLineOf(open: {
  readonly issues: readonly IssueRecord[];
  readonly complete: boolean;
}): OverviewGoalDto {
  const items = open.issues
    .filter(isOwnerFacing)
    .map((issue) => ({ labels: issue.labels, openBlockers: issue.openBlockers ?? null }));
  return goalLineOf(items, open.complete);
}

function githubItemOf(issue: IssueRecord): GoalFactItem {
  const epic = issue.labels.includes(EPIC_LABEL);
  return {
    number: issue.number,
    key: null,
    title: withoutInvisibles(issue.title),
    url: githubUrlOrNull(issue.htmlUrl),
    state: issue.state,
    labels: issue.labels,
    sprint: issue.milestone ?? null,
    queue: issue.number,
    updatedAt: issue.updatedAt,
    // The answer line of the plugin's owner grammar: the same test the inbox makes, never a link.
    hasQuestion: askOf(issue.body) !== '',
    designApproved: false,
    epic,
    children:
      issue.subIssues === undefined
        ? null
        : { done: issue.subIssues.completed, total: issue.subIssues.total },
    openBlockers: issue.openBlockers ?? null,
  };
}

function closedSprintsOf(milestones: readonly MilestoneRecord[]): GoalFactClosedSprint[] {
  return milestones
    .filter((milestone) => milestone.state === 'closed' && (milestone.openIssues ?? 0) > 0)
    .map((milestone) => ({
      number: milestone.number,
      title: withoutInvisibles(milestone.title),
      open: milestone.openIssues ?? 0,
      url: githubUrlOrNull(milestone.htmlUrl),
    }));
}

/**
 * The facts of a project on GitHub Issues: lists first, each through the shared read cache, then the blocker names,
 * so a budget that runs out costs names before counts. Each source reports how it was read.
 */
export async function githubGoalFactsOf(
  reads: ProjectReads,
  db: D1Database,
  project: TrackerProject,
  nowMs: number,
  logger: Logger,
): Promise<GoalFacts> {
  const [milestones, open, file, shared] = await Promise.all([
    sourceOf(async () => reads.goalMilestones()),
    sourceOf(async () => reads.goalOpenIssues()),
    sourceOf(async () => ({ file: await reads.projectYmlFile(), complete: true })),
    sharedFactsOf(db, project, nowMs, logger),
  ]);
  const today = sprintToday(nowMs);
  const current =
    milestones.value === null
      ? null
      : pickCurrentSprint(
          milestones.value.milestones.filter((milestone) => milestone.state === 'open'),
          today,
        );
  const sprintIssues =
    current === null ? null : await sourceOf(async () => reads.goalSprintIssues(current.number));
  const openItems = (open.value?.issues ?? []).filter(isOwnerFacing).map(githubItemOf);
  // Every milestone answer GitHub sends carries `open_issues`; one from a cache filled before #1324 does not.
  const milestonesState: GoalSourceState =
    milestones.value !== null && milestones.value.milestones.some((m) => m.openIssues === undefined)
      ? 'truncated'
      : milestones.state;

  const blocked = openItems
    .filter((item) => (item.openBlockers ?? 0) > 0)
    .sort((a, b) => a.number - b.number);
  const blockers = new Map<number, GoalBlockerDto>();
  let blockersState: GoalSourceState = blocked.length > GOAL_BLOCKER_READS ? 'truncated' : 'ok';
  await Promise.all(
    blocked.slice(0, GOAL_BLOCKER_READS).map(async (item) => {
      const read = await sourceOf(async () => ({
        blocker: await reads.firstOpenBlockerOf(item.number),
        complete: true,
      }));
      if (read.value === null) {
        blockersState = 'failed';
        return;
      }
      const blocker = read.value.blocker;
      if (blocker !== null) {
        blockers.set(item.number, {
          number: blocker.number,
          key: null,
          title: withoutInvisibles(blocker.title),
          url: githubUrlOrNull(blocker.htmlUrl),
        });
      }
    }),
  );

  const freezeDays = file.value === null ? DEFAULT_FREEZE_DAYS : freezeDaysOfFile(file.value.file);
  const dueOn = current?.dueOn?.slice(0, 10) ?? null;
  const sources: Record<GoalSource, GoalSourceState> = {
    sprint: current === null ? milestones.state : (sprintIssues?.state ?? 'failed'),
    openItems: open.state,
    milestones: milestonesState,
    blockers: blockersState,
    jobs: shared.jobsState,
  };
  return {
    readAt: new Date(nowMs).toISOString(),
    nowMs,
    sources,
    sprint:
      current === null
        ? null
        : {
            number: current.number,
            title: withoutInvisibles(current.title),
            dueOn,
            items: (sprintIssues?.value?.issues ?? []).filter((issue) => !issue.isPullRequest),
          },
    freeze: isFreezeDay(dueOn, freezeDays, today),
    openItems,
    closedSprints: milestones.value === null ? [] : closedSprintsOf(milestones.value.milestones),
    blockers,
    run: shared.run,
    jobs: shared.jobs,
    lastJobActivity: shared.lastJobActivity,
    openPullItems: shared.openPullItems,
  };
}

function trackerItemOf(
  keyPrefix: string,
  item: ItemSummaryRecord,
  queue: number,
  hasQuestion: boolean,
  links: GoalLinksRecord,
): GoalFactItem {
  const children = links.children.get(item.number) ?? { done: 0, total: 0 };
  return {
    number: item.number,
    key: itemKeyOf(keyPrefix, item.number),
    title: withoutInvisibles(item.title),
    url: null,
    state: item.closedAt === null ? 'open' : 'closed',
    labels: labelsOf(item),
    sprint: item.sprintNumber,
    queue,
    updatedAt: item.updatedAt,
    hasQuestion,
    designApproved: false,
    // An epic is flagged, or simply has children (architect note §2.8).
    epic: item.flags.includes(EPIC_LABEL) || children.total > 0,
    children,
    openBlockers: links.openBlockers.get(item.number)?.length ?? 0,
  };
}

function currentTrackerSprint(sprints: readonly SprintRecord[], today: string): SprintRecord | null {
  const current = pickCurrentSprint(
    sprints.map((sprint) => ({
      number: sprint.number,
      title: withoutInvisibles(sprint.title),
      state: sprint.state,
      dueOn: sprint.dueOn,
      htmlUrl: '',
    })),
    today,
  );
  return current === null ? null : (sprints.find((sprint) => sprint.number === current.number) ?? null);
}

/**
 * The facts of a project on the console tracker: D1 only. `freezeDays` stays in the repository's project.yml (ADR
 * 0006 decision 9), so the route reads it through the shared cached read.
 */
export async function trackerGoalFactsOf(
  db: D1Database,
  project: TrackerProject & { readonly keyPrefix: string },
  freezeDays: number,
  nowMs: number,
  logger: Logger,
): Promise<GoalFacts> {
  const items = new ItemsRepo(db);
  const sprintsRepo = new SprintsRepo(db);
  const [open, sprints, openCounts, inbox, links, shared] = await Promise.all([
    items.list(project.slug, { state: 'open' }, 0, GOAL_TRACKER_ITEMS_MAX),
    sprintsRepo.list(project.slug, 'all'),
    sprintsRepo.openItemCounts(project.slug),
    new InboxRepo(db).listOpen(project.slug),
    new ItemLinksRepo(db).goalLinksOf(project.slug),
    sharedFactsOf(db, project, nowMs, logger),
  ]);
  const today = sprintToday(nowMs);
  const current = currentTrackerSprint(sprints, today);
  const sprintItems =
    current === null
      ? null
      : await items.list(project.slug, { state: 'all', sprint: current.number }, 0, GOAL_TRACKER_ITEMS_MAX);
  const asked = new Set(inbox.rows.filter((row) => row.ask !== null).map((row) => row.item.number));
  const openItems = open.items.map((item, index) =>
    trackerItemOf(project.keyPrefix, item, index, asked.has(item.number), links),
  );
  const blockers = new Map<number, GoalBlockerDto>(
    [...links.openBlockers].flatMap(([blocked, [first]]) =>
      first === undefined
        ? []
        : [
            [
              blocked,
              {
                number: first.number,
                key: itemKeyOf(project.keyPrefix, first.number),
                title: withoutInvisibles(first.title),
                url: null,
              },
            ] as const,
          ],
    ),
  );
  return {
    readAt: new Date(nowMs).toISOString(),
    nowMs,
    sources: {
      sprint: sprintItems === null || sprintItems.next === null ? 'ok' : 'truncated',
      openItems: open.next === null && !inbox.truncated ? 'ok' : 'truncated',
      milestones: 'ok',
      // Every link is read in one statement (`goalLinksOf`), so the first blocker of each item is always named.
      blockers: 'ok',
      jobs: shared.jobsState,
    },
    sprint:
      current === null
        ? null
        : {
            number: current.number,
            title: withoutInvisibles(current.title),
            dueOn: current.dueOn,
            items: (sprintItems?.items ?? []).map((item) => ({
              labels: labelsOf(item),
              state: item.closedAt === null ? 'open' : 'closed',
            })),
          },
    freeze: isFreezeDay(current?.dueOn ?? null, freezeDays, today),
    openItems,
    closedSprints: sprints
      .filter((sprint) => sprint.state === 'closed' && (openCounts.bySprintId.get(sprint.id) ?? 0) > 0)
      .map((sprint) => ({
        number: sprint.number,
        title: withoutInvisibles(sprint.title),
        open: openCounts.bySprintId.get(sprint.id) ?? 0,
        url: null,
      })),
    blockers,
    run: shared.run,
    jobs: shared.jobs,
    lastJobActivity: shared.lastJobActivity,
    openPullItems: shared.openPullItems,
  };
}
