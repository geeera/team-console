import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { deviceTimezoneOf } from '@console/shared/utils';
import {
  isOptionalConsoleTeamDto,
  isSnoozeDto,
  isTeamRunState,
  problemSlugOf,
  type ConsoleTeamDto,
  type OverviewDto,
  type OverviewGoalDto,
  type OverviewMergedDto,
  type OverviewProjectDto,
  type OverviewSprintDto,
  type OverviewTeamState,
  type SnoozeDto,
} from '@shared/contracts';
import { firstValueFrom } from 'rxjs';

/** `GET /api/v1/overview` (#27): every active project's row in one request, `?tz=` for the merged figures (#1299). */
export const OVERVIEW_URL = '/api/v1/overview';

const DUE_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isIssueNumber(value: unknown): value is number {
  return isCount(value) && value > 0;
}

function isSprint(value: unknown): value is OverviewSprintDto {
  return (
    isRecord(value) &&
    isIssueNumber(value['number']) &&
    typeof value['title'] === 'string' &&
    typeof value['dueOn'] === 'string' &&
    DUE_DAY.test(value['dueOn']) &&
    isCount(value['planned']) &&
    isCount(value['shipped'])
  );
}

/** An absent `goal` is a Worker from before #1324 (a deploy in flight): read as not counted, never refused. */
function isOverviewGoal(value: unknown): value is OverviewGoalDto | undefined {
  return (
    value === undefined ||
    value === null ||
    (isRecord(value) && isCount(value['inTheWay']) && typeof value['complete'] === 'boolean')
  );
}

function isOverviewProject(value: unknown): value is OverviewProjectDto {
  if (!isRecord(value) || typeof value['slug'] !== 'string' || typeof value['name'] !== 'string') {
    return false;
  }
  if (value['kind'] === 'failed') {
    const problem = value['problem'];
    return (
      isRecord(problem) &&
      typeof problem['type'] === 'string' &&
      typeof problem['title'] === 'string' &&
      typeof problem['status'] === 'number'
    );
  }
  return (
    value['kind'] === 'read' &&
    isTeamRunState(value['team']) &&
    (value['sprint'] === null || isSprint(value['sprint'])) &&
    Array.isArray(value['needsYou']) &&
    value['needsYou'].every(isIssueNumber) &&
    typeof value['setup'] === 'boolean' &&
    (value['setupUrl'] === null || typeof value['setupUrl'] === 'string') &&
    isSnoozeDto(value['snooze']) &&
    isOverviewGoal(value['goal']) &&
    isOptionalConsoleTeamDto(value['consoleTeam'])
  );
}

function isMerged(value: unknown): value is OverviewMergedDto | null {
  return value === null || (isRecord(value) && isCount(value['today']) && isCount(value['month']));
}

export function isOverviewDto(value: unknown): value is OverviewDto {
  return (
    isRecord(value) &&
    typeof value['checkedAt'] === 'string' &&
    isMerged(value['merged']) &&
    Array.isArray(value['projects']) &&
    value['projects'].every(isOverviewProject)
  );
}

/** A project's overview row as the page shows it. The sprint title is untrusted text: plain text only. */
export type OverviewProject =
  | {
      readonly kind: 'read';
      readonly slug: string;
      readonly name: string;
      readonly team: OverviewTeamState;
      readonly sprint: OverviewSprintDto | null;
      readonly needsYou: readonly number[];
      readonly setup: boolean;
      /** Where to finish it (#1547 P1-4): a page on github.com, as the server sent it, or `null`; unchecked
          here, so the screen that links it reads it only through `safeGitHubUrl`. */
      readonly setupUrl: string | null;
      /** As the Worker read it; the page stops showing it once `until` passes (`isSnoozeActive`). */
      readonly snooze: SnoozeDto;
      /** The «До цели» line (#1324): what is in the way, `null` where it is not counted. */
      readonly goal: OverviewGoalDto;
      /** A console-tracker team's activity and runners (#1545); `null` on GitHub's tracker. */
      readonly consoleTeam?: ConsoleTeamDto | null;
    }
  | {
      readonly kind: 'failed';
      readonly slug: string;
      readonly name: string;
      /** The problem type slug, e.g. `github-app-not-installed`. */
      readonly problem: string;
    };

function overviewProjectOf(dto: OverviewProjectDto): OverviewProject {
  if (dto.kind === 'failed') {
    return {
      kind: 'failed',
      slug: dto.slug,
      name: dto.name,
      problem: problemSlugOf(dto.problem.type) ?? dto.problem.type,
    };
  }
  return {
    kind: 'read',
    slug: dto.slug,
    name: dto.name,
    team: dto.team,
    sprint: dto.sprint,
    needsYou: dto.needsYou,
    setup: dto.setup,
    setupUrl: dto.setupUrl,
    snooze: dto.snooze,
    goal: dto.goal ?? null,
    consoleTeam: dto.consoleTeam ?? null,
  };
}

/** The overview as the page shows it: the rows, and the hero's merged figures (`null`: nothing to count yet). */
export interface Overview {
  readonly projects: readonly OverviewProject[];
  readonly merged: OverviewMergedDto | null;
}

/** The response did not have the overview's shape; nothing of it is shown. */
export class UnexpectedOverviewResponse extends Error {
  constructor() {
    super(`unexpected response shape from ${OVERVIEW_URL}`);
    this.name = 'UnexpectedOverviewResponse';
  }
}

/**
 * How long a read answers another reader of the same zone (#1423 S9b): Needs you's «Что делают команды» and All
 * projects open one after the other, and the Worker reads every project's GitHub state for each request.
 */
export const OVERVIEW_REUSE_MS = 15_000;

export interface OverviewLoadOptions {
  /** A read the owner asked for (Retry, a changed project list): never an earlier answer. */
  readonly fresh?: boolean;
}

interface OverviewRead {
  readonly zone: string | null;
  readonly at: number;
  readonly overview: Promise<Overview>;
}

/** Reads the overview. Errors propagate as `HttpErrorResponse` or `UnexpectedOverviewResponse`. */
@Injectable({ providedIn: 'root' })
export class OverviewApi {
  private readonly http = inject(HttpClient);
  /** The last read: shared while in flight, and reused for `OVERVIEW_REUSE_MS` once it answered. */
  private last: OverviewRead | null = null;

  /**
   * `timezone` is the device's, so «today» is the owner's day; without one the Worker counts in UTC. A read in flight
   * for the same zone is joined, a recent one reused unless `fresh`; a failed read is never reused.
   */
  load(
    timezone: string | null = deviceTimezoneOf(),
    { fresh = false }: OverviewLoadOptions = {},
  ): Promise<Overview> {
    const last = this.last;
    if (!fresh && last !== null && last.zone === timezone && Date.now() - last.at < OVERVIEW_REUSE_MS) {
      return last.overview;
    }
    const overview = this.read(timezone);
    const read: OverviewRead = { zone: timezone, at: Date.now(), overview };
    this.last = read;
    void this.remember(read);
    return overview;
  }

  /** Keeps an answered read for the window, counted from the answer; forgets a failed one. */
  private async remember(read: OverviewRead): Promise<void> {
    try {
      await read.overview;
      if (this.last === read) {
        this.last = { ...read, at: Date.now() };
      }
    } catch {
      // The caller that made the read gets its error; here it only means there is nothing to reuse.
      if (this.last === read) {
        this.last = null;
      }
    }
  }

  private async read(timezone: string | null): Promise<Overview> {
    const params: Record<string, string> = timezone === null ? {} : { tz: timezone };
    const body = await firstValueFrom(this.http.get<unknown>(OVERVIEW_URL, { params }));
    if (!isOverviewDto(body)) {
      throw new UnexpectedOverviewResponse();
    }
    return { projects: body.projects.map(overviewProjectOf), merged: body.merged };
  }
}
