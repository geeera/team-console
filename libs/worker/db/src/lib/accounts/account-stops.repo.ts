import { CANCEL_SET, cancelledResult } from '../jobs/orchestration.repo';
import { AUDITED_WRITE_HAPPENED_SQL, auditedWrite, type NewAuditEvent } from './audit.repo';

export interface NewAccountStop {
  readonly id: string;
  readonly accountId: string;
  readonly at: string;
  /** The audit actor's name (`auditActorOf`), never a substitute owner. */
  readonly by: string;
}

export interface AccountStopRecord {
  readonly id: string;
  readonly accountId: string;
  readonly stoppedAt: string;
  readonly stoppedBy: string;
}

export interface AccountStopOutcome {
  readonly stop: AccountStopRecord;
  /** `false` when a stop was already open: this request joined it. */
  readonly opened: boolean;
  readonly cancelled: number;
}

/** `already-resumed`: that stop is closed and none is open; `stop-superseded`: another stop is the open one. */
export type AccountResumeOutcome =
  | { readonly kind: 'resumed'; readonly stop: AccountStopRecord }
  | { readonly kind: 'already-resumed' | 'stop-superseded' | 'stop-not-found' };

/** Who asked for the stop or the resume; the audit rows' kind, target and details are the repo's. */
export type AccountStopActor = Pick<NewAuditEvent, 'actorKind' | 'ipCountry'>;

interface AccountStopRow {
  readonly id: string;
  readonly account_id: string;
  readonly stopped_at: string;
  readonly stopped_by: string;
}

const recordOf = (row: AccountStopRow): AccountStopRecord => ({
  id: row.id,
  accountId: row.account_id,
  stoppedAt: row.stopped_at,
  stoppedBy: row.stopped_by,
});

/** Work under way: a runner holds the job, or GitHub was asked to run it. */
const UNDER_WAY = `(state IN ('claimed', 'running')
  OR (state = 'queued' AND dispatch = 'actions' AND dispatched_at IS NOT NULL))`;

/** A resume between the two statements of `stop` lets the next round open a new stop; more rounds than this is a bug. */
const STOP_ROUNDS = 3;

/** "Stop everything" (#1559): the only writer of `account_stops` and `jobs.stop_id`. */
export class AccountStopsRepo {
  constructor(private readonly db: D1Database) {}

  async openOf(accountId: string): Promise<AccountStopRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, account_id, stopped_at, stopped_by FROM account_stops
         WHERE account_id = ?1 AND resumed_at IS NULL`,
      )
      .bind(accountId)
      .first<AccountStopRow>();
    return row === null ? null : recordOf(row);
  }

  /**
   * Opens the account's stop and cancels its work under way in one batch. With a stop already open (a repeat, or
   * another owner's press that won the race) it cancels again whatever is under way and answers that stop, with an
   * audit row only when it cancelled something.
   */
  async stop(stop: NewAccountStop, actor: AccountStopActor): Promise<AccountStopOutcome> {
    const audit = (details: Readonly<Record<string, unknown>>): NewAuditEvent => ({
      ...actor,
      accountId: stop.accountId,
      at: stop.at,
      actor: stop.by,
      kind: 'account.stopped',
      target: stop.accountId,
      details,
    });
    for (let round = 0; round < STOP_ROUNDS; round += 1) {
      const [opened, , cancelled] = await this.db.batch([
        ...auditedWrite(
          this.db,
          this.db
            .prepare(
              `INSERT INTO account_stops (id, account_id, stopped_at, stopped_by)
               SELECT ?1, ?2, ?3, ?4
               WHERE NOT EXISTS (SELECT 1 FROM account_stops WHERE account_id = ?2 AND resumed_at IS NULL)`,
            )
            .bind(stop.id, stop.accountId, stop.at, stop.by),
          audit({ stopId: stop.id }),
        ),
        this.cancelStatement(stop.accountId, stop.id, stop.at, AUDITED_WRITE_HAPPENED_SQL),
      ]);
      if (opened?.meta.changes === 1) {
        return {
          stop: { id: stop.id, accountId: stop.accountId, stoppedAt: stop.at, stoppedBy: stop.by },
          opened: true,
          cancelled: cancelled?.meta.changes ?? 0,
        };
      }
      const open = await this.openOf(stop.accountId);
      if (open !== null) {
        const [again] = await this.db.batch([
          ...auditedWrite(
            this.db,
            this.cancelStatement(
              stop.accountId,
              open.id,
              stop.at,
              `EXISTS (SELECT 1 FROM account_stops WHERE id = ?2 AND resumed_at IS NULL)`,
            ),
            audit({ stopId: open.id, again: true }),
          ),
        ]);
        // Closed since the read: this press must still stop the account, so the next round opens a new stop.
        if ((await this.openOf(stop.accountId))?.id === open.id) {
          return { stop: open, opened: false, cancelled: again?.meta.changes ?? 0 };
        }
      }
    }
    throw new Error('the account was resumed while it was being stopped');
  }

  /**
   * Closes exactly the stop `stopId` of the account (compare-and-set), with its audit row. It lifts nothing else: a
   * project's pause, a budget stop and a runner's pause stay, and no cancelled job returns to the queue.
   */
  async resume(
    resume: { readonly accountId: string; readonly stopId: string; readonly at: string; readonly by: string },
    actor: AccountStopActor,
  ): Promise<AccountResumeOutcome> {
    const { accountId, stopId, at, by } = resume;
    const [closed] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE account_stops SET resumed_at = ?3, resumed_by = ?4
             WHERE id = ?1 AND account_id = ?2 AND resumed_at IS NULL`,
          )
          .bind(stopId, accountId, at, by),
        {
          ...actor,
          accountId,
          at,
          actor: by,
          kind: 'account.resumed',
          target: accountId,
          details: { stopId },
        },
      ),
    ]);
    const stop = await this.findIn(accountId, stopId);
    if (stop === null) {
      return { kind: 'stop-not-found' };
    }
    if (closed?.meta.changes === 1) {
      return { kind: 'resumed', stop };
    }
    return { kind: (await this.openOf(accountId)) === null ? 'already-resumed' : 'stop-superseded' };
  }

  private async findIn(accountId: string, stopId: string): Promise<AccountStopRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, account_id, stopped_at, stopped_by FROM account_stops WHERE id = ?1 AND account_id = ?2`,
      )
      .bind(stopId, accountId)
      .first<AccountStopRow>();
    return row === null ? null : recordOf(row);
  }

  /**
   * Cancels the account's work under way and the queued children of it, as the owner's cancel of one job does; every
   * other queued job stays queued and is held. The token dies in the same statement (`CANCEL_SET`).
   */
  private cancelStatement(
    accountId: string,
    stopId: string,
    at: string,
    condition: string,
  ): D1PreparedStatement {
    return this.db
      .prepare(
        `UPDATE jobs SET ${CANCEL_SET}, stop_id = ?2
         WHERE account_id = ?1 AND ${condition}
           AND (${UNDER_WAY}
             OR (state = 'queued' AND parent_job_id IN (SELECT id FROM jobs WHERE account_id = ?1 AND ${UNDER_WAY})))`,
      )
      .bind(accountId, stopId, at, cancelledResult('account-stopped'));
  }
}
