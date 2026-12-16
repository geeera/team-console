import type { AnswerCommand, Section } from './answer';
import type { OwnerCategory, TeamRecommendation } from './batch-answer';
import type { TeamRunDto } from './team';
import type { NeedsYouActionsDriftDto } from './actions-runner';
import type { OwnerRequestStatusDto } from './owner-request';
import type { OrchestrationWaitReason } from './orchestration';
import type { JobKind } from './job';

/**
 * Read models of a product repository (#35): what the owner's inbox, the questions list, the sprint board and
 * the cross-project "Needs you" show. Built in the api Worker from GitHub reads; no GitHub type crosses the wire.
 *
 * Every title, body and `ask` is untrusted issue text: the client renders it as plain text (Angular interpolation),
 * never as HTML. Bodies and a GitHub issue's `ask` pass through verbatim; every `title`, and the `ask` a job wrote on
 * a console-tracker row (#443), has its invisible characters (controls, zero-width, bidi marks and overrides,
 * fillers, tag characters) removed by `withoutInvisibles` in the builder, so an outsider's item cannot pose as
 * another (#287). Every `url` is `https://github.com/…` or `null`.
 */

/** One issue waiting for the owner, as the plugin's inbox lists it (`brief.needs`). */
export interface InboxItemDto {
  readonly section: Section;
  readonly number: number;
  /**
   * The console tracker's key (`TC-310`, #434) of an item read from D1 rows; `null` for a GitHub-era issue. A row
   * has no `url`: the console links it by key.
   */
  readonly key: string | null;
  /**
   * The open console ask a decision on this row must name (`CreateDecisionInput.askId`, #443); `null` for a GitHub-era
   * issue and for a row the team has not asked about (its section's commands apply). #435.
   */
  readonly askId: number | null;
  readonly title: string;
  readonly url: string | null;
  /** The answer line ("**Your answer:** …") — the team's recommendation; `null` when the issue has none. */
  readonly ask: string | null;
  /**
   * The issue's author is the repository owner, a member or a collaborator (`author_association`), or the team's
   * own app `team-console-team[bot]` (owner decision on #35). Anyone who can open an issue can get one labelled
   * through a template, so an untrusted item is shown marked (#9 threat row 5).
   */
  readonly authorTrusted: boolean;
  /**
   * The owner decision a question is about, from its `owner:*` label (`categoryOf`, the strictest when there are
   * several: the batch rule's); `null` without one.
   */
  readonly category: OwnerCategory | null;
  /**
   * Every owner decision the item is about (#1323, `categoriesOf`: each known `owner:*` label and a console ask's
   * category, in `OWNER_CATEGORIES` order): what the confirmation rule (`needsConfirmation`) and the card's chips read.
   */
  readonly categories: readonly OwnerCategory[];
  /**
   * The command of the one option the answer line marks "(…, recommended)" / "(рекомендую)" / "(рекомендуем)";
   * `null` for anything else (`recommendationOf`, fails closed). Read from untrusted text: only the server's re-check
   * decides what a batch may answer.
   */
  readonly recommendation: TeamRecommendation | null;
  /**
   * What a card needs to decide without GitHub (#276), read from the body's fixed `##` sections; `null` when the
   * author is not trusted (outsiders' bodies are never parsed into the card) or nothing readable was found.
   */
  readonly context: QuestionContextDto | null;
  /**
   * The body's «Questions for the owner» section in the canonical format (#1321, `ownerQuestionsOf`), as bounded plain
   * text; `null` when the author is not trusted or the body has no valid section. Absent from a server before #1321.
   */
  readonly ownerQuestions?: readonly OwnerQuestionDto[] | null;
  /**
   * #1323: the revision of `ownerQuestions` (`ownerQuestionsRevisionOf`, 64 lowercase hex); present exactly when
   * `ownerQuestions` is. The client echoes it in `DecisionBinding.revision`.
   */
  readonly ownerQuestionsRevision?: string;
}

/**
 * One owner question of the canonical format (#1321): numbered, with lettered options and exactly one recommended.
 * Every text is untrusted bounded plain text, for interpolation only (as `QuestionContextDto`).
 */
export interface OwnerQuestionDto {
  readonly number: number;
  readonly text: string;
  readonly options: readonly OwnerQuestionOptionDto[];
}

export interface OwnerQuestionOptionDto {
  readonly letter: string;
  readonly text: string;
  readonly recommended: boolean;
}

/**
 * The fixed sections of a team question's body (#276), each as bounded plain text: markup, tag-like runs and
 * invisible characters are removed for readability, not as sanitising (`<scr<x>ipt>` comes out as `<script>`, #288).
 * Untrusted text for interpolation only — never pass a field to tc-markdown or innerHTML. A missing section is `null`;
 * the card hides its slot.
 */
export interface QuestionContextDto {
  /** `## Кратко` / `## Summary`: one line, the card's title in the owner's language. */
  readonly summary: string | null;
  /** `## Вопрос` / `## Question`; without any section heading, the body's first paragraph. */
  readonly question: string | null;
  /** `## Почему` / `## Why`: the reason behind the team's recommendation. */
  readonly why: string | null;
  /** `## Если одобрить` / `## If approved`. */
  readonly ifApproved: string | null;
  /** `## Если отклонить` / `## If rejected`. */
  readonly ifRejected: string | null;
  /** `## Цена и риск` / `## Cost and risk`. */
  readonly costAndRisk: string | null;
  /** The body has at least one of the sections; `false` means the card falls back to the answer line's options. */
  readonly structured: boolean;
}

/** `GET /api/v1/projects/:slug/inbox`: the plugin's inbox for one repository, in its order. */
export interface InboxDto {
  readonly items: readonly InboxItemDto[];
  /** "Security setup": the agents can act as the owner while `team.reviewer_logins` in project.yml is empty. */
  readonly setup: boolean;
  /** The owner checklist while `setup` is true, else `null`. */
  readonly setupUrl: string | null;
  /** The team is paused (`team:paused` on an open issue, the run log); `/resume` there continues it. */
  readonly paused: boolean;
  readonly pausedUrl: string | null;
}

/** A question card: an inbox item with its body and the answers the owner grammar allows for it. */
export interface QuestionDto extends InboxItemDto {
  readonly body: string;
  readonly allowedCommands: readonly AnswerCommand[];
}

/** `GET /api/v1/projects/:slug/questions`. */
export interface QuestionsDto {
  readonly items: readonly QuestionDto[];
}

export type SprintTier = 'light' | 'standard' | 'heavy';

export interface SprintMilestoneDto {
  readonly number: number;
  readonly title: string;
  /** Demo day, `YYYY-MM-DD` (the milestone's due date). */
  readonly dueOn: string;
  readonly url: string | null;
}

export interface SprintIssueDto {
  readonly number: number;
  readonly title: string;
  readonly url: string | null;
  readonly state: 'open' | 'closed';
  /** The `status:*` label without the prefix; `null` when there is none. */
  readonly status: string | null;
  /** The architect's `tier:*` as the plugin reads it (`standard` when missing or ambiguous). */
  readonly tier: SprintTier;
  readonly kind: string | null;
  readonly authorTrusted: boolean;
  /**
   * The owner's newest request to the PM on this issue (#219), from the console's D1 record. Set by the sprint route
   * only; absent elsewhere (the overview reads no requests).
   */
  readonly request?: OwnerRequestStatusDto | null;
}

/** `metrics.sprint_summary`'s per-tier row. */
export interface SprintTierRowDto {
  readonly planned: number;
  readonly shipped: number;
  readonly raised: number;
}

/**
 * The CI of a pull request's head commit (#131), combined from its check runs: `failure` when any run failed,
 * else `pending` while any has not finished, else `success`; `none` when the head has no check run. `unknown`:
 * not read in this request (the subrequest budget, or GitHub refused the read) — never an error of the board.
 */
export type SprintCiState = 'success' | 'failure' | 'pending' | 'none' | 'unknown';

export const SPRINT_CI_STATES: readonly SprintCiState[] = [
  'success',
  'failure',
  'pending',
  'none',
  'unknown',
];

export function isSprintCiState(value: unknown): value is SprintCiState {
  return typeof value === 'string' && (SPRINT_CI_STATES as readonly string[]).includes(value);
}

export interface SprintPullRequestDto {
  readonly number: number;
  readonly title: string;
  readonly url: string | null;
  readonly draft: boolean;
  readonly authorTrusted: boolean;
  readonly ci: SprintCiState;
}

/**
 * `GET /api/v1/projects/:slug/embed-origins` (#20): the only origins the console may frame for this project, those of
 * `design.storybook_url` in its project.yml (stage is link-only: it is behind Cloudflare Access, owner decision
 * 2026-10-05), `https:` only, never the console's own origin, as exact origins. Read per
 * project when a space needs it, never on the registry list.
 */
export interface EmbedOriginsDto {
  readonly embedOrigins: readonly string[];
}

/**
 * `GET /api/v1/projects/:slug/sprint-freeze` (#457): `sprint.freeze_days` of the project's project.yml (the plugin's
 * `calendar.freeze_window`: the demo day and the N days before it), `DEFAULT_FREEZE_DAYS` when the file is missing or
 * does not set a usable value. The console tracker's own screens compute their freeze hints from it.
 */
export interface SprintFreezeDaysDto {
  readonly freezeDays: number;
}

/** The current sprint (`calendar.pick_current_sprint`) and its numbers, as read from the repository's lists. */
export interface SprintListsDto {
  /** `null` when no open milestone has a due date today or later; the rest is then empty. */
  readonly milestone: SprintMilestoneDto | null;
  readonly issues: readonly SprintIssueDto[];
  /** Issues of the sprint per status label (`none` for an issue without one), open and closed. */
  readonly byStatus: Readonly<Record<string, number>>;
  /** Work items (`kind:feature|bug|chore|finding`) planned, done, still open; per tier (`unsized` without one). */
  readonly planned: number;
  readonly shipped: number;
  readonly carriedOver: number;
  readonly byTier: Readonly<Record<string, SprintTierRowDto>>;
  /** The repository's open pull requests (up to 100). */
  readonly openPullRequests: readonly SprintPullRequestDto[];
}

/** `GET /api/v1/projects/:slug/sprint`: the sprint's lists, and the team's run state from the run log (#132). */
export interface SprintDto extends SprintListsDto {
  readonly team: TeamRunDto;
}

export interface NeedsYouProjectRef {
  readonly slug: string;
  readonly name: string;
}

export interface NeedsYouItemDto extends InboxItemDto {
  readonly project: NeedsYouProjectRef;
  readonly allowedCommands: readonly AnswerCommand[];
}

/** Why one project's inbox is missing from "Needs you"; the others are still listed. */
export interface NeedsYouProjectProblem {
  /** The problem type slug, e.g. `github-app-not-installed`, `project-config-invalid`. */
  readonly type: string;
  readonly title: string;
  readonly status: number;
}

export interface NeedsYouProjectDto extends NeedsYouProjectRef {
  readonly setup: boolean;
  readonly setupUrl: string | null;
  readonly paused: boolean;
  readonly pausedUrl: string | null;
  /** `null` when the project's inbox was read. */
  readonly problem: NeedsYouProjectProblem | null;
  /** Present while the budget stopped the team (#684): its one "Budget used up" row. */
  readonly budgetStop?: NeedsYouBudgetStopDto;
  /** Present while the project has queued jobs and its account is entitled to no concurrent job at all (#746). */
  readonly concurrencyStop?: NeedsYouConcurrencyStopDto;
  /**
   * Present while the project dispatches to GitHub Actions and its workflow file drifted (#874), as last stored; only
   * to a caller who may manage the project, since the setup page it links to is theirs alone.
   */
  readonly actionsDrift?: NeedsYouActionsDriftDto;
  /**
   * Present while the project's console run waits for the owner (#1035) and the team is not paused (the pause has its
   * own row); only to a caller who may manage the project, since Continue is the owner's.
   */
  readonly orchestrationWait?: NeedsYouOrchestrationWaitDto;
  /**
   * Present while the project's newest Run-now orchestrator job (`slot-*`, `burn`, `kickoff`) escalated a stall and no
   * job has taken the orchestrator's place since (#1320 S2); only to a caller who may manage the project, like
   * `orchestrationWait`.
   */
  readonly stalledJob?: NeedsYouStalledJobDto;
  /**
   * Whether this identity may make the project's owner-grade writes (#735; the same check `projectOwnerRefusal`
   * enforces at write time, read here for a hint only — the write routes refuse on their own regardless of this
   * field). Optional so a server that predates #735 is still read; absent reads as `true`, today's behaviour.
   */
  readonly canManage?: boolean;
}

/** A console run that waits for the owner (#1035, ADR 0010 amendment): why, and since its newest step ended. */
export interface NeedsYouOrchestrationWaitDto {
  readonly runId: string;
  /** The run's step count; its newest step is this number. */
  readonly steps: number;
  readonly reason: OrchestrationWaitReason;
  /** When the newest step ended (ISO 8601). */
  readonly since: string;
  /**
   * Present when the newest step waits `next-missing` because the runner's stall watcher escalated it (#1320 S2): it
   * was nudged `nudges` times and still ended without its `next:` line.
   */
  readonly stall?: { readonly nudges: number };
}

/**
 * A Run-now orchestrator job the runner's stall watcher gave up on (#1320 S2, owner decision D4): it ended without its
 * report or stayed silent past every nudge. Derived from `jobs.result`: an id, an enum, a count and an instant only.
 */
export interface NeedsYouStalledJobDto {
  readonly jobId: string;
  readonly kind: JobKind;
  readonly nudges: number;
  /** When the job ended (ISO 8601). */
  readonly since: string;
}

/**
 * Jobs that will not start because the account's `entitlementsOf(account).maxConcurrency` is 0 (#746, ADR 0008
 * decision 6): the operator's override, which neither the owner nor the team can lift from the console.
 */
export interface NeedsYouConcurrencyStopDto {
  /** The project's queued jobs, at least 1. */
  readonly queuedJobs: number;
}

/** A team the month's budget stopped (`team_state.paused_by = 'system:budget'`, #684, ADR 0009 d.6). */
export interface NeedsYouBudgetStopDto {
  /** The UTC month `YYYY-MM` the row is about (this month, or the one an older budget pause began in); `spentUsd` is its. */
  readonly month: string;
  /**
   * A floor from Claude Code's own figures (`total_cost_usd`), dollars. #1419: the account owner's alone (ADR 0013);
   * absent for a member.
   */
  readonly spentUsd?: number;
  /**
   * `budget.monthly_usd` as configured now, whole dollars. #1428: the account owner's alone (ADR 0013); absent for a
   * member, who still learns the month and that the team stopped on the budget.
   */
  readonly budgetUsd?: number;
  /** When the team was paused on the budget; `null` while an owner's pause holds or the claim alone refuses. */
  readonly stoppedAt: string | null;
}

/**
 * `GET /api/v1/needs-you`: every active project's inbox, items sorted by inbox order, then project (registry
 * order), then issue number. At most `NEEDS_YOU_MAX_PROJECTS` projects are read per request (subrequest budget).
 */
export interface NeedsYouDto {
  readonly items: readonly NeedsYouItemDto[];
  readonly projects: readonly NeedsYouProjectDto[];
  /** Active projects beyond the cap, not read in this request (registry order). */
  readonly omittedProjects: readonly NeedsYouProjectRef[];
}

/** Projects "Needs you" reads per request; see `apps/api/src/routes/needs-you.ts` for the subrequest budget. */
export const NEEDS_YOU_MAX_PROJECTS = 6;
