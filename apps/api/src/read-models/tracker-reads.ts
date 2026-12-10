import { itemKeyOf, type AnswerCommand, type InboxDto, type QuestionsDto } from '@shared/contracts';
import { withoutInvisibles } from '@shared/plain-text';
import type { Logger } from '@worker/core';
import { INBOX_ROW_CAP, InboxRepo, TeamStateRepo, isTeamStatePaused, type TrackerProject } from '@worker/db';
import {
  buildTrackerInbox,
  buildTrackerQuestions,
  trackerInboxItemsOf,
  withOwnerQuestionsRevisions,
  type TrackerInboxRow,
} from '@worker/read-models';
import { labelsOf } from '../tracker/dto';

/** Whether a project's inbox comes from D1 rows rather than GitHub Issues (ADR 0006 decision 12). */
export function readsRows(project: TrackerProject | undefined | null): project is TrackerProject {
  return (
    project !== undefined && project !== null && project.tracker !== 'github' && project.keyPrefix !== null
  );
}

/** The inbox with each option card's revision (#1323), as every reader returns it. */
async function revisedInbox(inbox: InboxDto): Promise<InboxDto> {
  return { ...inbox, items: await withOwnerQuestionsRevisions(inbox.items) };
}

/**
 * The Needs-you reads of a console-tracker project (#434): one D1 query, no GitHub subrequest, so these projects
 * are read in full and never count against `NEEDS_YOU_MAX_PROJECTS`. Both paths produce the same DTOs.
 */
export class TrackerReads {
  constructor(
    private readonly db: D1Database,
    private readonly project: TrackerProject & { readonly keyPrefix: string },
    private readonly logger: Logger,
  ) {}

  static of(db: D1Database, project: TrackerProject, logger: Logger): TrackerReads {
    if (project.keyPrefix === null) {
      throw new Error('a project on the console tracker always has a key prefix');
    }
    return new TrackerReads(db, { ...project, keyPrefix: project.keyPrefix }, logger);
  }

  private async rows(): Promise<TrackerInboxRow[]> {
    const { rows, truncated } = await new InboxRepo(this.db).listOpen(this.project.slug);
    if (truncated) {
      // A project with more open owner-facing items than this has a bigger problem than its inbox.
      this.logger.warn('tracker inbox truncated', { slug: this.project.slug, cap: INBOX_ROW_CAP });
    }
    return rows.map(({ item, ask }) => ({
      key: itemKeyOf(this.project.keyPrefix, item.number),
      number: item.number,
      kind: item.kind,
      title: withoutInvisibles(item.title),
      body: item.body,
      labels: labelsOf(item),
      createdByKind: item.createdByKind,
      ask:
        ask === null
          ? null
          : {
              id: ask.id,
              ask: ask.ask,
              category: ask.category,
              commands: ask.commands,
              recommended: ask.recommended,
            },
    }));
  }

  /** Whether `team_state` holds a pause for this project (#739): one row, whoever paused it. */
  private async paused(): Promise<boolean> {
    return isTeamStatePaused(await new TeamStateRepo(this.db).get(this.project.slug));
  }

  async inbox(): Promise<InboxDto> {
    const [rows, paused] = await Promise.all([this.rows(), this.paused()]);
    return revisedInbox(buildTrackerInbox(rows, paused));
  }

  async questions(): Promise<QuestionsDto> {
    const questions = buildTrackerQuestions(await this.rows());
    return { ...questions, items: await withOwnerQuestionsRevisions(questions.items) };
  }

  /** The inbox and, per item number, the commands its open ask accepts (Needs you lists them per item). */
  async needsYou(): Promise<{
    readonly inbox: InboxDto;
    readonly allowedCommands: ReadonlyMap<number, readonly AnswerCommand[]>;
  }> {
    const [rows, paused] = await Promise.all([this.rows(), this.paused()]);
    return {
      inbox: await revisedInbox(buildTrackerInbox(rows, paused)),
      allowedCommands: new Map(
        trackerInboxItemsOf(rows).map(({ item, allowedCommands }) => [item.number, allowedCommands]),
      ),
    };
  }
}
