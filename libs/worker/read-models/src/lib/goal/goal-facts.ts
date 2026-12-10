import type {
  GoalBlockerDto,
  GoalItemDto,
  GoalJobDto,
  GoalSource,
  GoalSourceState,
} from '@shared/contracts';

/**
 * What «До цели» (#1324) is computed from, the same for both trackers: the GitHub reader (issues, milestones,
 * sub-issue and dependency summaries) and the console tracker's reader (D1 rows) each fill it, and `goalOf` holds
 * every rule. Every value is already narrowed: labels as names, links as counts, never a body.
 */
export interface GoalFactItem extends GoalItemDto {
  readonly state: 'open' | 'closed';
  /** Every label as GitHub names it; the console tracker's columns as `status:*`, `kind:*`, `tier:*`, `sev:*`. */
  readonly labels: readonly string[];
  /** The sprint (milestone) number it is planned into, `null` for none. */
  readonly sprint: number | null;
  /** The queue order the team takes items in: the console's rank position, else the issue number. */
  readonly queue: number;
  readonly updatedAt: string | null;
  /** The owner has a question to answer on it: an answer line (GitHub) or an open ask (console). */
  readonly hasQuestion: boolean;
  /** The owner's `/approve` of its design is recorded while the label may still say otherwise (console only). */
  readonly designApproved: boolean;
  /** An epic: labelled `epic`, or on the console tracker the parent of a link. */
  readonly epic: boolean;
  /** Linked child tasks, from structured links only; `null` when they were not read. */
  readonly children: { readonly done: number; readonly total: number } | null;
  /** Open blockers from structured dependencies; `null` when they were not read. */
  readonly openBlockers: number | null;
}

export interface GoalFactSprint {
  readonly number: number;
  readonly title: string;
  readonly dueOn: string | null;
  /** Every item of the sprint, open and closed, for the board's numbers. */
  readonly items: readonly Pick<GoalFactItem, 'labels' | 'state'>[];
}

export interface GoalFactClosedSprint {
  readonly number: number;
  readonly title: string;
  readonly open: number;
  readonly url: string | null;
}

export interface GoalFacts {
  readonly readAt: string;
  readonly nowMs: number;
  readonly sources: Readonly<Record<GoalSource, GoalSourceState>>;
  /** The current sprint: the open one due today or later. */
  readonly sprint: GoalFactSprint | null;
  /** The sprint's freeze window is on (only urgent fixes are taken). */
  readonly freeze: boolean;
  /** The open items (never pull requests, never the team's bookkeeping issues). */
  readonly openItems: readonly GoalFactItem[];
  readonly closedSprints: readonly GoalFactClosedSprint[];
  /** The first open blocker per blocked item, as far as it was read. */
  readonly blockers: ReadonlyMap<number, GoalBlockerDto>;
  readonly run: { readonly since: string; readonly steps: number } | null;
  readonly jobs: readonly GoalJobDto[];
  /** Per item, the newest instant a job of it was enqueued or ended. */
  readonly lastJobActivity: ReadonlyMap<number, string>;
  /** Items with an open pull request linked to them. */
  readonly openPullItems: ReadonlySet<number>;
}
