import type { DecidedQuestion, DecisionCommand, DecisionVia, OwnerCategory } from '@shared/contracts';
import { isConstraintError } from './constraint-error';
import type { TrackerActor } from './item-events.repo';

export interface DecisionRecord {
  readonly id: number;
  readonly itemId: number;
  readonly askId: number | null;
  readonly command: DecisionCommand;
  readonly text: string;
  readonly decidedAt: string;
  readonly via: DecisionVia;
  readonly idempotencyKey: string | null;
  readonly reversesCommentId: number | null;
  readonly sourceUrl: string | null;
  /** #1323 (migration 0065): the option-card questions an approve answered; `null` on any other decision. */
  readonly questions: readonly DecidedQuestion[] | null;
  /** The revision of the option card this decision bound to: set with `questions`, and on a bound reject alone. */
  readonly revision: string | null;
  /** The item's strictest owner category when the choices were recorded. */
  readonly category: OwnerCategory | null;
  /** The owner message behind a decision confirmed on a chat card (#1553 slice 4, migration 0082), else `null`. */
  readonly chatMessageId: string | null;
}

/** A decision of the project-wide feed (#445), with the number of its item. */
export interface ProjectDecisionRecord extends DecisionRecord {
  readonly itemNumber: number;
}

/** The feed's filters; `null` leaves one out. `since` is an ISO 8601 instant. */
export interface DecisionFilter {
  readonly since: string | null;
  readonly command: DecisionCommand | null;
}

/**
 * A decision made through a route. `via` excludes `import` by type: imported decisions are history written by the
 * import writer alone (R7, Phase 1b), never by this method.
 */
export interface NewDecision {
  readonly command: DecisionCommand;
  readonly text: string;
  /** The open ask this decision answers. */
  readonly askId: number | null;
  /** The team decision (`comments.kind = 'decision'`) this decision reverses. */
  readonly reversesCommentId: number | null;
  readonly via: 'web' | 'push';
  readonly idempotencyKey: string;
  /**
   * #1323: a decision bound to an option card: an approve's questions and choices, or `null` questions on a reject,
   * which binds the revision alone. Absent on any other decision.
   */
  readonly choices?: {
    readonly questions: readonly DecidedQuestion[] | null;
    readonly revision: string;
    readonly category: OwnerCategory | null;
  };
  /**
   * What the item must still be inside the write (#1553 slice 4): its version (after the batch's own effect) and its
   * newest decision as judged, so a decision without an effect of its own is judged on the item it lands on too.
   */
  readonly expects?: {
    readonly itemVersion: number;
    readonly newestDecisionId: number | null;
  };
}

/**
 * Whether a failed batch is a decision whose `expects` no longer held: the item moved or was decided since it was
 * judged. Nothing was written.
 */
export function isDecisionOvertaken(error: unknown): boolean {
  return isConstraintError(error, 'NOT NULL constraint failed: owner_decisions.command');
}

/** The owner message of the chat card that made the decision `decisionId` names (0082's unique index serves it). */
export const chatMessageOfDecisionSql = (decisionId: string): string =>
  `(SELECT a.authorised_by_message_id FROM chat_actions a WHERE a.decision_id = ${decisionId})`;

interface DecisionRow {
  id: number;
  item_id: number;
  ask_id: number | null;
  command: DecisionCommand;
  text: string;
  decided_at: string;
  via: DecisionVia;
  idempotency_key: string | null;
  reverses_comment_id: number | null;
  source_url: string | null;
  revision: string | null;
  questions: string | null;
  category: OwnerCategory | null;
  chat_message_id: string | null;
}

const COLUMNS =
  'id, item_id, ask_id, command, text, decided_at, via, idempotency_key, reverses_comment_id, source_url, ' +
  'revision, questions, category';

/** The columns as every read takes them, of `owner_decisions d`. */
const READ_COLUMNS =
  COLUMNS.split(', ')
    .map((column) => `d.${column}`)
    .join(', ') + `, ${chatMessageOfDecisionSql('d.id')} AS chat_message_id`;

/** A question as the row stores it: `n` for `number`, the key the 0065 trigger checks. */
interface StoredQuestion {
  readonly n: number;
  readonly text: string;
  readonly options: readonly { readonly letter: string; readonly text: string }[];
  readonly recommended: string;
  readonly chosen: string;
}

/** Also `decision_log.questions`' shape (0068 repeats the 0065 trigger). */
export function storedQuestionsOf(questions: readonly DecidedQuestion[]): string {
  const stored: StoredQuestion[] = questions.map((question) => ({
    n: question.number,
    text: question.text,
    options: question.options.map((option) => ({ letter: option.letter, text: option.text })),
    recommended: question.recommended,
    chosen: question.chosen,
  }));
  return JSON.stringify(stored);
}

function isStoredQuestion(value: unknown): value is StoredQuestion {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const question = value as Record<string, unknown>;
  const options = question['options'];
  return (
    typeof question['n'] === 'number' &&
    typeof question['text'] === 'string' &&
    typeof question['recommended'] === 'string' &&
    typeof question['chosen'] === 'string' &&
    Array.isArray(options) &&
    options.every(
      (option: unknown) =>
        typeof option === 'object' &&
        option !== null &&
        typeof (option as Record<string, unknown>)['letter'] === 'string' &&
        typeof (option as Record<string, unknown>)['text'] === 'string',
    )
  );
}

/**
 * The stored questions; `null` when there are none or they are not in the shape the 0065 trigger admitted (which a
 * row can only be if someone bypassed it): a record is shown whole or not at all.
 */
export function questionsOf(stored: string | null): DecidedQuestion[] | null {
  if (stored === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
  if (!Array.isArray(parsed) || !parsed.every(isStoredQuestion)) {
    return null;
  }
  return parsed.map((question) => ({
    number: question.n,
    text: question.text,
    options: question.options.map((option) => ({ letter: option.letter, text: option.text })),
    recommended: question.recommended,
    chosen: question.chosen,
  }));
}

const toRecord = (row: DecisionRow): DecisionRecord => ({
  id: row.id,
  itemId: row.item_id,
  askId: row.ask_id,
  command: row.command,
  text: row.text,
  decidedAt: row.decided_at,
  via: row.via,
  idempotencyKey: row.idempotency_key,
  reversesCommentId: row.reverses_comment_id,
  sourceUrl: row.source_url,
  questions: questionsOf(row.questions),
  revision: row.revision,
  category: row.category,
  chatMessageId: row.chat_message_id,
});

// The decision this batch inserted: the batch is one transaction and D1 runs one at a time, so it is the newest on
// the item (the `CommentsRepo.create` pattern; `last_insert_rowid()` would change with every later insert).
const NEWEST_DECISION = '(SELECT MAX(id) FROM owner_decisions WHERE item_id = ?1)';

/**
 * The owner's decisions (migration 0014). Fully append-only: triggers refuse every UPDATE, DELETE and replacing
 * insert. Every route write is statements for the route's own batch, so the decision, the ask it answers, the
 * comment it reverses, the item's effects and the events land together or not at all.
 */
export class OwnerDecisionsRepo {
  constructor(private readonly db: D1Database) {}

  async find(itemId: number, id: number): Promise<DecisionRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${READ_COLUMNS} FROM owner_decisions d WHERE item_id = ?1 AND id = ?2`)
      .bind(itemId, id)
      .first<DecisionRow>();
    return row === null ? null : toRecord(row);
  }

  /** The decision a route wrote under the client's `Idempotency-Key` (unique per environment). */
  async findByKey(itemId: number, idempotencyKey: string): Promise<DecisionRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${READ_COLUMNS} FROM owner_decisions d WHERE item_id = ?1 AND idempotency_key = ?2`)
      .bind(itemId, idempotencyKey)
      .first<DecisionRow>();
    return row === null ? null : toRecord(row);
  }

  /** The id of the item's newest decision, imported history included; `null` before the first. */
  async newestIdOf(slug: string, itemId: number): Promise<number | null> {
    const row = await this.db
      .prepare('SELECT MAX(id) AS id FROM owner_decisions WHERE project_slug = ?1 AND item_id = ?2')
      .bind(slug, itemId)
      .first<{ id: number | null }>();
    return row?.id ?? null;
  }

  /** The decision on the item bound to `revision` (#1323; at most one, a UNIQUE index), or `null`. */
  async findByRevision(itemId: number, revision: string): Promise<DecisionRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT ${READ_COLUMNS} FROM owner_decisions d WHERE item_id = ?1 AND revision = ?2 ORDER BY id LIMIT 1`,
      )
      .bind(itemId, revision)
      .first<DecisionRow>();
    return row === null ? null : toRecord(row);
  }

  /** Oldest first, after the decision id `after` (the cursor), at most `limit`; imported history included. */
  async list(itemId: number, after: number, limit: number): Promise<DecisionRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${READ_COLUMNS} FROM owner_decisions d WHERE item_id = ?1 AND id > ?2 ORDER BY id LIMIT ?3`,
      )
      .bind(itemId, after, limit)
      .all<DecisionRow>();
    return results.map(toRecord);
  }

  /**
   * Every decision of project `slug`, oldest first, after the decision id `after` (the cursor), at most `limit`;
   * imported history included. `since` compares as instants (`julianday`), so an imported `…:00Z` and a route's
   * `…:00.000Z` order as the times they are.
   */
  async listOfProject(
    slug: string,
    filter: DecisionFilter,
    after: number,
    limit: number,
  ): Promise<ProjectDecisionRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${READ_COLUMNS}, i.number AS item_number FROM owner_decisions d JOIN items i ON i.id = d.item_id
         WHERE d.project_slug = ?1 AND d.id > ?2
           AND (?3 IS NULL OR julianday(d.decided_at) >= julianday(?3))
           AND (?4 IS NULL OR d.command = ?4)
         ORDER BY d.id LIMIT ?5`,
      )
      .bind(slug, after, filter.since, filter.command, limit)
      .all<DecisionRow & { item_number: number }>();
    return results.map((row) => ({ ...toRecord(row), itemNumber: row.item_number }));
  }

  /**
   * The decision, the answer of its ask, the reversal of its comment, the `decided` event (`{ decisionId, command,
   * askId }`) and the `answered` event (`{ askId, decisionId }`). The ask and comment updates carry no "still open"
   * filter on purpose: an ask answered or withdrawn since it was read, or a comment already reversed, makes a
   * trigger (or a CHECK) fail the whole batch, so a decision never lands without its effects. `expects` that no longer
   * holds turns the command NULL, which the table refuses (`isDecisionOvertaken`).
   */
  createStatements(
    slug: string,
    itemId: number,
    decision: NewDecision,
    actor: TrackerActor,
    at: string,
  ): D1PreparedStatement[] {
    const questions = decision.choices?.questions ?? null;
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO owner_decisions (project_slug, item_id, ask_id, command, text, decided_at, via,
             idempotency_key, reverses_comment_id, source_url, revision, questions, category)
           SELECT ?1, ?2, ?3,
             CASE WHEN ?13 IS NULL OR (
               (SELECT version FROM items WHERE id = ?2) = ?13
               AND (SELECT MAX(id) FROM owner_decisions WHERE project_slug = ?1 AND item_id = ?2) IS ?14
             ) THEN ?4 ELSE NULL END,
             ?5, ?6, ?7, ?8, ?9, NULL, ?10, ?11, ?12`,
        )
        .bind(
          slug,
          itemId,
          decision.askId,
          decision.command,
          decision.text,
          at,
          decision.via,
          decision.idempotencyKey,
          decision.reversesCommentId,
          decision.choices?.revision ?? null,
          questions === null ? null : storedQuestionsOf(questions),
          decision.choices?.category ?? null,
          decision.expects?.itemVersion ?? null,
          decision.expects?.newestDecisionId ?? null,
        ),
    ];
    if (decision.askId !== null) {
      statements.push(
        this.db
          .prepare(
            `UPDATE asks SET answered_by_decision_id = ${NEWEST_DECISION} WHERE id = ?2 AND item_id = ?1`,
          )
          .bind(itemId, decision.askId),
      );
    }
    if (decision.reversesCommentId !== null) {
      statements.push(
        this.db
          .prepare(
            `UPDATE comments SET reversed_by_decision_id = ${NEWEST_DECISION}
             WHERE id = ?2 AND item_id = ?1 AND kind = 'decision'`,
          )
          .bind(itemId, decision.reversesCommentId),
      );
    }
    statements.push(
      this.db
        .prepare(
          `INSERT INTO item_events (item_id, at, actor_kind, actor, job_id, kind, before, after)
           VALUES (?1, ?2, ?3, ?4, ?5, 'decided', NULL,
             json_object('decisionId', ${NEWEST_DECISION}, 'command', ?6, 'askId', ?7))`,
        )
        .bind(itemId, at, actor.kind, actor.name, actor.jobId, decision.command, decision.askId),
    );
    if (decision.askId !== null) {
      statements.push(
        this.db
          .prepare(
            `INSERT INTO item_events (item_id, at, actor_kind, actor, job_id, kind, before, after)
             VALUES (?1, ?2, ?3, ?4, ?5, 'answered', NULL,
               json_object('askId', ?6, 'decisionId', ${NEWEST_DECISION}))`,
          )
          .bind(itemId, at, actor.kind, actor.name, actor.jobId, decision.askId),
      );
    }
    return statements;
  }
}
