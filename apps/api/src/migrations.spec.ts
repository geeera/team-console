import { applyD1Migrations, env } from 'cloudflare:test';
import { IdempotencyKeysRepo } from '@worker/db';
import {
  JOB_KINDS,
  OWNER_ACCOUNT_ID,
  OWNER_USER_ID,
  RUNNER_STORED_CHECK_REASONS,
  sprintTitleKeyOf,
} from '@shared/contracts';

interface SqliteMasterRow {
  name: string;
  sql: string | null;
}

describe('migrations on a fresh D1', () => {
  it('apply cleanly and leave the tables plus the migrations ledger', async () => {
    const { results } = await env.DB.prepare(
      // `_cf_METADATA` is D1's own bookkeeping table.
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name",
    ).all<SqliteMasterRow>();

    expect(results.map((row) => row.name)).toEqual([
      'account_members',
      'account_notice_reads',
      'account_notices',
      'account_push_sends',
      'account_stops',
      'accounts',
      'asks',
      'attachment_account_bytes',
      'attachment_job_usage',
      'attachment_links',
      'attachment_purges',
      'attachment_sweeps',
      'attachment_usage',
      'attachments',
      'audit_events',
      'chat_action_kinds',
      'chat_actions',
      'chat_messages',
      'chat_notice_kinds',
      'chat_notices',
      'comments',
      'd1_migrations',
      'decision_log',
      'decision_log_edits',
      'decision_log_fts',
      'decision_log_fts_config',
      'decision_log_fts_data',
      'decision_log_fts_docsize',
      'decision_log_fts_idx',
      'decision_log_links',
      'design_revisions',
      'gate_confirmations',
      'gate_rehearsals',
      'idempotency_keys',
      'import_map',
      'imports',
      'installations',
      'invites',
      'item_events',
      'item_labels',
      'item_links',
      'item_requests',
      'items',
      'job_events',
      'job_kinds',
      'job_push_branches',
      'job_push_tokens',
      'job_read_tokens',
      'jobs',
      'labels',
      'operator_stops',
      'own_write_claims',
      'own_writes',
      'owner_connections',
      'owner_decisions',
      'owner_requests',
      'project_spend',
      'projects',
      'pull_requests',
      'push_subscriptions',
      'push_test_sends',
      'rate_limits',
      'role_keys',
      'runner_checks',
      'runner_enrolment_requests',
      'runner_enrolments',
      'runner_limit_readings',
      'runner_nonces',
      'runner_refused_kinds',
      'runners',
      'schedules',
      'sessions',
      'slot_requests',
      'sprints',
      'team_config_revisions',
      'team_configs',
      'team_state',
      'user_connections',
      'users',
      'verdicts',
      'webhook_deliveries',
    ]);
  });

  it('record each migration as applied exactly once', async () => {
    const { results } = await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{
      name: string;
    }>();
    expect(results.map((row) => row.name)).toEqual([
      '0001_init.sql',
      '0005_owner_connections.sql',
      '0006_project_installation.sql',
      '0007_own_writes.sql',
      '0008_slot_requests.sql',
      '0009_push_subscriptions.sql',
      '0010_webhooks.sql',
      '0011_project_snooze.sql',
      '0012_owner_requests.sql',
      '0013_tracker.sql',
      '0014_decisions.sql',
      '0015_decision_guards.sql',
      '0016_item_approval.sql',
      '0017_item_approval_guards.sql',
      '0018_accounts.sql',
      '0019_event_scrub.sql',
      '0020_pull_requests.sql',
      '0021_runners.sql',
      '0022_jobs.sql',
      '0023_role_key_guards.sql',
      '0024_role_key_delete_guard.sql',
      '0025_pr_link_unique.sql',
      '0026_sprint_title_unique.sql',
      '0027_sprint_title_key_followups.sql',
      '0028_runner_pause.sql',
      '0029_item_rank.sql',
      '0030_sprint_title_key_rename.sql',
      '0031_actions_dispatch.sql',
      '0032_team_config.sql',
      '0033_budget_waiver.sql',
      '0034_streak_excluded_index.sql',
      '0035_jobs_account_live_index.sql',
      '0036_runner_project_scope.sql',
      '0037_runner_enrolment_requests.sql',
      '0038_user_display_name.sql',
      '0040_operator_stops.sql',
      '0041_actions_workflow_state.sql',
      '0042_access_owner_link_adopts_actor.sql',
      '0043_scrub_scope.sql',
      '0044_access_owner_link_member_and_intents.sql',
      '0045_job_kinds_orchestration.sql',
      '0046_runner_non_enroller_projects.sql',
      '0047_runner_enrolment_requests_deleted_with_owner.sql',
      '0048_backfill_creator_enroller.sql',
      '0049_runner_checks.sql',
      '0050_account_notices.sql',
      '0051_account_push_sends.sql',
      '0052_account_notice_scope_widened.sql',
      '0053_chat_messages.sql',
      '0054_orchestration_stopping.sql',
      '0055_verdicts.sql',
      '0056_orchestration_last_run.sql',
      '0057_schedules.sql',
      '0058_push_language_unchecked.sql',
      '0059_pull_request_times.sql',
      '0060_design_revisions.sql',
      '0061_run_index_owner_comment.sql',
      '0062_job_kind_design_revision.sql',
      '0063_job_watch.sql',
      '0064_item_links.sql',
      '0065_owner_decision_choices.sql',
      '0066_runner_limits.sql',
      '0067_labels_epic_blocked_external.sql',
      '0068_decision_log.sql',
      '0069_decision_log_hardening.sql',
      '0070_decision_log_edits_newest.sql',
      '0071_attachments.sql',
      '0072_chat_actions.sql',
      '0073_attachment_expiry.sql',
      '0074_job_limit_share.sql',
      '0075_account_stops.sql',
      '0076_job_push_tokens.sql',
      '0077_chat_run_kinds.sql',
      '0078_account_stop_notices.sql',
      '0079_job_push_outcome_unknown.sql',
      '0080_verdict_base_once_per_job.sql',
      '0081_review_jobs_by_target.sql',
      '0082_chat_decisions.sql',
      '0083_repository_refused_notices.sql',
      '0084_job_read_tokens.sql',
      '0085_gate_merge_evidence.sql',
      '0086_runner_refused_kinds.sql',
      '0087_verdicts_by_commit.sql',
      '0088_chat_action_files.sql',
      '0089_chat_notices.sql',
    ]);
  });

  // #477: 0043 recreates four guards in place to admit the scrub marker; none is lost and none is added. What each
  // admits and refuses, column by column, is `libs/worker/db/src/lib/tracker/scrub-guards.spec.ts`.
  it('keep every guard of the scrubbable tables through 0043', async () => {
    const { results } = await env.DB.prepare(
      `SELECT tbl_name || '.' || name AS guard FROM sqlite_master
       WHERE type = 'trigger' AND tbl_name IN ('comments', 'asks', 'item_requests', 'item_events', 'sprints')
       ORDER BY 1`,
    ).all<{ guard: string }>();
    expect(results.map((row) => row.guard)).toEqual([
      'asks.asks_answer_same_item_insert',
      'asks.asks_answer_same_item_update',
      'asks.asks_answered_once',
      'asks.asks_append_only_delete',
      'asks.asks_append_only_update',
      'asks.asks_commands_answerable',
      'asks.asks_never_replaced',
      'asks.asks_withdrawn_once',
      'comments.comments_append_only_delete',
      'comments.comments_append_only_update',
      'comments.comments_never_replaced',
      'comments.comments_reversal_once',
      'comments.comments_reversal_same_item_insert',
      'comments.comments_reversal_same_item_update',
      'item_events.item_events_append_only_delete',
      'item_events.item_events_append_only_update',
      'item_events.item_events_duplicate_of_migration_only',
      'item_events.item_events_never_replaced',
      'item_requests.item_requests_append_only_delete',
      'item_requests.item_requests_append_only_update',
      'item_requests.item_requests_handled_once',
      'item_requests.item_requests_never_replaced',
      'sprints.sprints_title_key_kept',
      'sprints.sprints_title_key_required',
    ]);
  });

  // #1553 slice 5a: what each guard refuses, and that a notice's writer never meets one, is
  // `libs/worker/db/src/lib/chat/chat-notices.repo.spec.ts`.
  it('guards the chat notices: the project’s account, identity kept, never replaced, gone with the account (0089)', async () => {
    const { results } = await env.DB.prepare(
      `SELECT tbl_name || '.' || name AS guard FROM sqlite_master
       WHERE type = 'trigger' AND (tbl_name = 'chat_notices' OR name = 'accounts_delete_chat_notices') ORDER BY 1`,
    ).all<{ guard: string }>();
    expect(results.map((row) => row.guard)).toEqual([
      'accounts.accounts_delete_chat_notices',
      'chat_notices.chat_notices_account_of_project',
      'chat_notices.chat_notices_append_only_update',
      'chat_notices.chat_notices_never_replaced',
    ]);
    const { results: kinds } = await env.DB.prepare('SELECT kind FROM chat_notice_kinds ORDER BY kind').all<{
      kind: string;
    }>();
    expect(kinds.map((row) => row.kind)).toEqual([
      'question.opened',
      'run.ended',
      'run.waiting',
      'team.paused',
    ]);
  });

  // #1327: the decision log is append-only and never trimmed; what each guard refuses is
  // `libs/worker/db/src/lib/decision-log/decision-log.repo.spec.ts`.
  it('guards the decision log, its links and its edit markers against every edit and delete (0068 to 0070)', async () => {
    const { results } = await env.DB.prepare(
      `SELECT tbl_name || '.' || name AS guard FROM sqlite_master
       WHERE type = 'trigger' AND tbl_name IN ('decision_log', 'decision_log_links', 'decision_log_edits') ORDER BY 1`,
    ).all<{ guard: string }>();
    expect(results.map((row) => row.guard)).toEqual([
      'decision_log.decision_log_append_only_update',
      'decision_log.decision_log_decided_at_shape',
      'decision_log.decision_log_fts_insert',
      'decision_log.decision_log_never_deleted',
      'decision_log.decision_log_no_replace_comment',
      'decision_log.decision_log_no_replace_id',
      'decision_log.decision_log_no_replace_owner_decision',
      'decision_log.decision_log_no_replace_revision',
      'decision_log.decision_log_questions_shape',
      'decision_log_edits.decision_log_edits_append_only_update',
      'decision_log_edits.decision_log_edits_github_only',
      'decision_log_edits.decision_log_edits_never_deleted',
      'decision_log_edits.decision_log_edits_no_replace',
      'decision_log_links.decision_log_links_append_only_delete',
      'decision_log_links.decision_log_links_append_only_update',
      'decision_log_links.decision_log_links_no_replace',
      'decision_log_links.decision_log_links_same_project',
    ]);
  });

  // #1326: the runner's usage-window readings (numbers and enums only) and the account's limit policy.
  describe('0066 runner limits', () => {
    const AT = '2026-12-10T12:00:00.000Z';

    it('keeps readings to their enums, bounds and instants', async () => {
      const runner = '01M6YSNJ0000000000066R0001';
      await env.DB.prepare(
        `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, version, enrolled_at)
         VALUES (?1, ?2, 'mac', ?3, '{"local":true,"maxConcurrency":1}', 'user', '0.1.0', ?4)`,
      )
        .bind(runner, OWNER_ACCOUNT_ID, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'm'.repeat(43) }), AT)
        .run();
      const insert = (window: string, status: string, utilization: number | null, resetsAt: string | null) =>
        env.DB.prepare(
          `INSERT INTO runner_limit_readings
             (runner_id, account_id, limit_window, status, utilization, resets_at, limiting, observed_at, received_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`,
        )
          .bind(runner, OWNER_ACCOUNT_ID, window, status, utilization, resetsAt, AT)
          .run();
      await insert('five_hour', 'allowed_warning', 0.81, '2026-12-10T17:00:00.000Z');
      await insert('seven_day_opus', 'rejected', null, null);
      await expect(insert('one_hour', 'allowed', 0.1, null)).rejects.toThrow(/CHECK/);
      await expect(insert('five_hour', 'blocked', 0.1, null)).rejects.toThrow(/CHECK/);
      await expect(insert('five_hour', 'allowed', 10.5, null)).rejects.toThrow(/CHECK/);
      await expect(insert('five_hour', 'allowed', -0.1, null)).rejects.toThrow(/CHECK/);
      await expect(insert('five_hour', 'allowed', 0.1, 'tomorrow')).rejects.toThrow(/CHECK/);
    });

    it('gives every account a null policy at revision 0', async () => {
      const row = await env.DB.prepare(
        `SELECT limit_policy, limit_policy_revision FROM accounts WHERE id = ?1`,
      )
        .bind(OWNER_ACCOUNT_ID)
        .first<{ limit_policy: string | null; limit_policy_revision: number }>();
      expect(row).toEqual({ limit_policy: null, limit_policy_revision: 0 });
    });
  });

  // #1320: the runner's watch report on a live job, one small JSON object, numbers and enums only.
  describe('0063 job watch', () => {
    const JOB = '01M6YSNJ00000000000063J001';
    const AT = '2026-12-09T10:00:00.000Z';

    it('takes null or a small JSON object and refuses anything else', async () => {
      const slug = `s63-${crypto.randomUUID().slice(0, 8)}`;
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id) VALUES (?1, ?2, ?1, 0, ?3, ?4)',
        ).bind(slug, `acme/${slug}`, AT, OWNER_ACCOUNT_ID),
        env.DB.prepare(
          `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, created_at)
           VALUES (?1, ?2, ?3, 'task', 'dev', 'owner', ?4)`,
        ).bind(JOB, OWNER_ACCOUNT_ID, slug, AT),
      ]);
      const set = (value: string | null) =>
        env.DB.prepare('UPDATE jobs SET watch = ?2 WHERE id = ?1').bind(JOB, value).run();
      await set(JSON.stringify({ v: 1, state: 'ok', contextTokens: 1200 }));
      await set(null);
      await expect(set('not json')).rejects.toThrow(/CHECK/);
      await expect(set('[1,2]')).rejects.toThrow(/CHECK/);
      await expect(set('"ok"')).rejects.toThrow(/CHECK/);
      await expect(set(JSON.stringify({ pad: 'x'.repeat(1100) }))).rejects.toThrow(/CHECK/);
    });
  });

  // #1562: a job's part of its runner's weekly limit; what no reading tells stays unknown.
  describe('0074 job limit share', () => {
    it('takes a fraction or null, unknown by default, and refuses anything else', async () => {
      const job = '01M6YSNJ00000000000074J001';
      const slug = `s74-${crypto.randomUUID().slice(0, 8)}`;
      const at = '2026-12-25T10:00:00.000Z';
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id) VALUES (?1, ?2, ?1, 0, ?3, ?4)',
        ).bind(slug, `acme/${slug}`, at, OWNER_ACCOUNT_ID),
        env.DB.prepare(
          `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, created_at)
           VALUES (?1, ?2, ?3, 'task', 'dev', 'owner', ?4)`,
        ).bind(job, OWNER_ACCOUNT_ID, slug, at),
      ]);
      const read = () =>
        env.DB.prepare('SELECT limit_share FROM jobs WHERE id = ?1').bind(job).first<number>('limit_share');
      const set = (value: number | null) =>
        env.DB.prepare('UPDATE jobs SET limit_share = ?2 WHERE id = ?1').bind(job, value).run();
      expect(await read()).toBeNull();
      await set(0.024);
      expect(await read()).toBe(0.024);
      await expect(set(-0.1)).rejects.toThrow(/CHECK/);
      await expect(set(11)).rejects.toThrow(/CHECK/);
    });
  });

  // #1131: a run's jobs are sought by the run id, and the owner's latest GitHub comment is kept on the team state.
  describe('0061 run index and owner comment', () => {
    it('indexes jobs by project and payload run, on exactly the expression the queries use', async () => {
      const index = await env.DB.prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'jobs_project_payload_run'`,
      ).first<{ sql: string }>();
      expect(index?.sql).toContain(`(project_slug, json_extract(payload, '$.run'))`);
    });

    it('takes an ISO 8601 UTC owner comment time and refuses anything else', async () => {
      const slug = `s61-${crypto.randomUUID().slice(0, 8)}`;
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES (?1, ?2, ?1, 0, ?3)',
        ).bind(slug, `acme/${slug}`, '2026-12-03T10:00:00.000Z'),
        env.DB.prepare(
          `INSERT INTO team_state (project_slug, failed_streak, updated_at) VALUES (?1, 0, '2026-12-03T10:00:00.000Z')`,
        ).bind(slug),
      ]);
      const set = (value: string | null) =>
        env.DB.prepare('UPDATE team_state SET owner_commented_at = ?2 WHERE project_slug = ?1')
          .bind(slug, value)
          .run();
      await set('2026-12-03T10:05:00.000Z');
      await set(null);
      await expect(set('2026-12-03 10:05:00')).rejects.toThrow(/CHECK/);
      await expect(set('yesterday')).rejects.toThrow(/CHECK/);
    });
  });

  // #782: a device's push language is any product language; the app judges it, no longer a CHECK on the column.
  describe('0058 push language unchecked', () => {
    const insert = (endpoint: string, language: string) =>
      env.DB.prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, user_id, language, created_at, failures)
         VALUES (?1, 'p', 'a', NULL, NULL, ?2, '2026-12-03T10:00:00.000Z', 0)`,
      )
        .bind(endpoint, language)
        .run();

    it('stores a language the old CHECK refused, and still defaults to ru', async () => {
      await insert('https://push.example/uk', 'uk');
      await env.DB.prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES ('https://push.example/d', 'p', 'a', '2026-12-03T10:00:00.000Z')`,
      ).run();
      const { results } = await env.DB.prepare(
        `SELECT endpoint, language FROM push_subscriptions WHERE endpoint LIKE 'https://push.example/%' ORDER BY endpoint`,
      ).all<{ endpoint: string; language: string }>();
      expect(results.map((row) => row.language)).toEqual(['ru', 'uk']);
    });

    it('keeps the index, the guards and the language column without a CHECK', async () => {
      const { results } = await env.DB.prepare(
        `SELECT name FROM sqlite_master WHERE tbl_name = 'push_subscriptions' AND type IN ('index', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      ).all<{ name: string }>();
      expect(results.map((row) => row.name)).toEqual(
        expect.arrayContaining([
          'push_subscriptions_never_replaced',
          'push_subscriptions_user',
          'push_subscriptions_user_kept',
        ]),
      );
      const table = await env.DB.prepare(
        `SELECT sql FROM sqlite_master WHERE name = 'push_subscriptions'`,
      ).first<{ sql: string }>();
      expect(table?.sql).not.toMatch(/CHECK \(language/);
    });
  });

  // #1037: a schedule belongs to its project's account, keeps its project, is never replaced, and its slot only moves
  // forward, so a replayed or late tick never re-opens a slot already acted on.
  describe('0057 schedules', () => {
    const T0 = '2026-12-03T10:00:00.000Z';
    async function project(): Promise<string> {
      const slug = `s57-${crypto.randomUUID().slice(0, 8)}`;
      await env.DB.prepare(
        'INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES (?1, ?2, ?1, 0, ?3)',
      )
        .bind(slug, `acme/${slug}`, T0)
        .run();
      return slug;
    }
    const insert = (slug: string, account = OWNER_ACCOUNT_ID) =>
      env.DB.prepare(
        `INSERT INTO schedules (project_slug, account_id, enabled, timezone, entries, updated_at, updated_by)
         VALUES (?1, ?2, 0, 'UTC', '[]', ?3, 'owner')`,
      )
        .bind(slug, account, T0)
        .run();

    it('refuses another account, a second row and a moved project', async () => {
      const slug = await project();
      await expect(insert(slug, '01M6YSNJ0000000000000S57AX')).rejects.toThrow();
      await insert(slug);
      await expect(insert(slug)).rejects.toThrow(/never replaced/);
      const other = await project();
      await expect(
        env.DB.prepare('UPDATE schedules SET project_slug = ?2 WHERE project_slug = ?1')
          .bind(slug, other)
          .run(),
      ).rejects.toThrow(/keep their project/);
    });

    it('moves the slot forward only, and keeps an enabled schedule with entries', async () => {
      const slug = await project();
      await insert(slug);
      const slot = (at: string) =>
        env.DB.prepare(
          `UPDATE schedules SET last_slot_at = ?2, last_fired_at = ?2, last_outcome = 'late' WHERE project_slug = ?1`,
        )
          .bind(slug, at)
          .run();
      await slot('2026-12-03T21:15:00.000Z');
      await expect(slot('2026-12-02T21:15:00.000Z')).rejects.toThrow(/only moves forward/);
      await slot('2026-12-04T21:15:00.000Z');
      await expect(
        env.DB.prepare('UPDATE schedules SET enabled = 1 WHERE project_slug = ?1').bind(slug).run(),
      ).rejects.toThrow();
    });
  });

  // #783 S1: a pull request's opened and merged times are `toISOString` UTC or nothing.
  describe('0059 pull request times', () => {
    const T0 = '2026-12-03T10:00:00.000Z';
    async function insert(openedAt: string | null, mergedAt: string | null): Promise<unknown> {
      const slug = `p59-${crypto.randomUUID().slice(0, 8)}`;
      await env.DB.prepare(
        'INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES (?1, ?2, ?1, 0, ?3)',
      )
        .bind(slug, `acme/${slug}`, T0)
        .run();
      return env.DB.prepare(
        `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
           updated_at, synced_at, opened_at, merged_at)
         VALUES (?1, '1', 1, 't', 'f', ?2, 'dev', 'merged', 'https://github.com/acme/x/pull/1', ?3, ?3, ?4, ?5)`,
      )
        .bind(slug, 'a'.repeat(40), T0, openedAt, mergedAt)
        .run();
    }

    it('admits toISOString times and nulls', async () => {
      await insert(T0, '2026-12-03T11:00:00.000Z');
      await insert(null, null);
    });

    it.each([
      ['no milliseconds', '2026-12-03T10:00:00Z'],
      ['a space', '2026-12-03 10:00:00.000Z'],
      ['an offset', '2026-12-03T10:00:00.000+02'],
      ['an impossible day', '2026-02-30T10:00:00.000Z'],
      ['text', 'yesterday'],
    ])('refuses a time with %s', async (_label, value) => {
      await expect(insert(value, null)).rejects.toThrow(/CHECK/);
      await expect(insert(null, value)).rejects.toThrow(/CHECK/);
    });

    it('indexes the merged rows of a project for range reads', async () => {
      const row = await env.DB.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'pull_requests_merged'",
      ).first<{ sql: string }>();
      expect(row?.sql).toContain('WHERE merged_at IS NOT NULL');
    });
  });

  // #634 PR 3: the enrolment intent's row guards — what the owner decided is never rewritten, the first bind wins and
  // stays, one approval, and the state only moves forward (R-INT-1, R-INT-6).
  describe('0037 runner enrolment requests', () => {
    const account = '01M6YSNJ0000000000000M037A';
    const runner = '01M6YSNJ0000000000000M037R';
    const T0 = '2026-11-18T10:00:00.000Z';
    const T1 = '2026-11-18T10:10:00.000Z';
    let counter = 0;
    const BIND = `state = 'bound', public_key = ?2, host = '{}', capabilities = '{}', version = '0.1.0',
      fingerprint = 'ABCD-EFGH', poll_token_hash = ?3, bound_at = '${T0}'`;

    async function pending(): Promise<string> {
      counter += 1;
      const id = `01M6YSNJ0000000000000M03${String(counter).padStart(2, '0')}`;
      await env.DB.prepare(
        `INSERT INTO runner_enrolment_requests (id, account_id, name, project_scope, isolation, created_by, created_at, expires_at)
         VALUES (?1, ?2, 'mac', 'all', 'user', 'owner', ?3, ?4)`,
      )
        .bind(id, account, T0, T1)
        .run();
      return id;
    }
    const bind = (id: string, key = 'x'.repeat(43)) =>
      env.DB.prepare(`UPDATE runner_enrolment_requests SET ${BIND} WHERE id = ?1`)
        .bind(id, key, 'a'.repeat(64))
        .run();
    const approve = (id: string) =>
      env.DB.prepare(
        `UPDATE runner_enrolment_requests SET state = 'approved', approved_at = ?2, approved_by = 'owner', runner_id = ?3 WHERE id = ?1`,
      )
        .bind(id, T0, runner)
        .run();

    beforeAll(async () => {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'm037', 'M', ?2)`).bind(
          account,
          T0,
        ),
        env.DB.prepare(
          `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
             VALUES (?1, ?2, 'mac', ?3, 'user', '0.1.0', ?4)`,
        ).bind(runner, account, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), T0),
      ]);
    });

    it('never rewrites what the owner decided: account, name, scope, backend, creator or times', async () => {
      const id = await pending();
      for (const change of [
        `account_id = '${OWNER_ACCOUNT_ID}'`,
        `name = 'other'`,
        `project_scope = 'selected'`,
        `allowed_projects = '["p"]', project_scope = 'selected'`,
        `isolation = 'none'`,
        `created_by = 'someone-else'`,
        `expires_at = '2027-01-01T00:00:00.000Z'`,
      ]) {
        await expect(
          env.DB.prepare(`UPDATE runner_enrolment_requests SET ${change} WHERE id = ?1`).bind(id).run(),
          change,
        ).rejects.toThrow(/never rewritten/);
      }
    });

    it('binds once: a second key, token or host on a bound request is refused', async () => {
      const id = await pending();
      await bind(id);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET public_key = ?2 WHERE id = ?1`)
          .bind(id, 'y'.repeat(43))
          .run(),
      ).rejects.toThrow(/bound once/);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET poll_token_hash = ?2 WHERE id = ?1`)
          .bind(id, 'b'.repeat(64))
          .run(),
      ).rejects.toThrow(/bound once/);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET host = '{"hostname":"x"}' WHERE id = ?1`)
          .bind(id)
          .run(),
      ).rejects.toThrow(/bound once/);
    });

    it('holds the bind whole, a key only from the bind on, and a token hash of 64 hex', async () => {
      const id = await pending();
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET public_key = ?2 WHERE id = ?1`)
          .bind(id, 'x'.repeat(43))
          .run(),
      ).rejects.toThrow(/CHECK/);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET state = 'bound' WHERE id = ?1`).bind(id).run(),
      ).rejects.toThrow(/CHECK/);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET ${BIND} WHERE id = ?1`)
          .bind(id, 'x'.repeat(43), 'not-a-hash')
          .run(),
      ).rejects.toThrow(/CHECK/);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET ${BIND} WHERE id = ?1`)
          .bind(id, '{"d":"private"}', 'a'.repeat(64))
          .run(),
      ).rejects.toThrow(/CHECK/);
    });

    it('approves once, with a runner, and never points an approved request at another one', async () => {
      const id = await pending();
      await bind(id);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET state = 'approved' WHERE id = ?1`)
          .bind(id)
          .run(),
      ).rejects.toThrow(/CHECK/);
      await approve(id);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET runner_id = ?2 WHERE id = ?1`)
          .bind(id, runner)
          .run(),
      ).rejects.toThrow(/approved once/);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET approved_by = 'someone-else' WHERE id = ?1`)
          .bind(id)
          .run(),
      ).rejects.toThrow(/approved once/);
    });

    it('moves the state forward only: no way back from bound, approved, used or withdrawn', async () => {
      const used = await pending();
      await bind(used);
      await expect(
        env.DB.prepare(`UPDATE runner_enrolment_requests SET state = 'pending' WHERE id = ?1`)
          .bind(used)
          .run(),
      ).rejects.toThrow(/moves forward/);
      await approve(used);
      await expect(
        env.DB.prepare(
          `UPDATE runner_enrolment_requests SET state = 'withdrawn', withdrawn_at = ?2 WHERE id = ?1`,
        )
          .bind(used, T0)
          .run(),
      ).rejects.toThrow(/moves forward/);
      await env.DB.prepare(
        `UPDATE runner_enrolment_requests SET state = 'used', collected_at = ?2 WHERE id = ?1`,
      )
        .bind(used, T0)
        .run();
      await expect(
        env.DB.prepare(
          `UPDATE runner_enrolment_requests SET state = 'approved', collected_at = NULL WHERE id = ?1`,
        )
          .bind(used)
          .run(),
      ).rejects.toThrow(/moves forward/);

      const withdrawn = await pending();
      await env.DB.prepare(
        `UPDATE runner_enrolment_requests SET state = 'withdrawn', withdrawn_at = ?2 WHERE id = ?1`,
      )
        .bind(withdrawn, T0)
        .run();
      await expect(bind(withdrawn)).rejects.toThrow(/moves forward/);
    });

    it('refuses a list beside all, an Actions backend and a missing creator', async () => {
      const insert = (columns: string, values: string) =>
        env.DB.prepare(
          `INSERT INTO runner_enrolment_requests (id, account_id, name, created_at, expires_at, ${columns})
           VALUES ('01M6YSNJ0000000000000M03ZZ', ?1, 'mac', ?2, ?3, ${values})`,
        )
          .bind(account, T0, T1)
          .run();
      await expect(
        insert('project_scope, allowed_projects, isolation, created_by', `'all', '["p"]', 'user', 'owner'`),
      ).rejects.toThrow(/CHECK/);
      await expect(
        insert('project_scope, isolation, created_by', `'all', 'actions-ephemeral', 'owner'`),
      ).rejects.toThrow(/CHECK/);
      await expect(insert('project_scope, isolation', `'all', 'user'`)).rejects.toThrow(/NOT NULL/);
    });
  });

  // #821: an intent holds the binder's host, country, key and fingerprint, so it goes with its account (T-6) and with
  // the runner it made; a refused account deletion takes nothing with it.
  describe('0047 enrolment requests deleted with their owner', () => {
    const account = '01M6YSNJ0000000000000M047A';
    const runner = '01M6YSNJ0000000000000M047R';
    const T0 = '2026-11-18T10:00:00.000Z';
    const T1 = '2026-11-18T10:10:00.000Z';
    let counter = 0;

    async function intent(accountId: string): Promise<string> {
      counter += 1;
      const id = `01M6YSNJ0000000000000M04${String(counter).padStart(2, '0')}`;
      await env.DB.prepare(
        `INSERT INTO runner_enrolment_requests (id, account_id, name, project_scope, isolation, created_by, created_at, expires_at)
         VALUES (?1, ?2, 'mac', 'all', 'user', 'owner', ?3, ?4)`,
      )
        .bind(id, accountId, T0, T1)
        .run();
      return id;
    }
    async function approved(accountId: string, runnerId: string): Promise<string> {
      const id = await intent(accountId);
      await env.DB.prepare(
        `UPDATE runner_enrolment_requests
         SET state = 'bound', public_key = ?2, host = '{}', capabilities = '{}', version = '0.1.0',
             fingerprint = 'ABCD-EFGH', poll_token_hash = ?3, bound_at = ?4
         WHERE id = ?1`,
      )
        .bind(id, 'x'.repeat(43), 'a'.repeat(64), T0)
        .run();
      await env.DB.prepare(
        `UPDATE runner_enrolment_requests SET state = 'approved', approved_at = ?2, approved_by = 'owner', runner_id = ?3 WHERE id = ?1`,
      )
        .bind(id, T0, runnerId)
        .run();
      return id;
    }
    const exists = async (id: string): Promise<boolean> =>
      (await env.DB.prepare(`SELECT 1 AS hit FROM runner_enrolment_requests WHERE id = ?1`)
        .bind(id)
        .first()) !== null;

    beforeAll(async () => {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'm047', 'M', ?2)`).bind(
          account,
          T0,
        ),
        env.DB.prepare(
          `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
             VALUES (?1, ?2, 'mac', ?3, 'user', '0.1.0', ?4)`,
        ).bind(runner, account, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), T0),
      ]);
    });

    it('deletes the runner’s intent with the runner, then the account’s intents with the account, and no other', async () => {
      const made = await approved(account, runner);
      const pending = await intent(account);
      const foreign = await intent(OWNER_ACCOUNT_ID);

      await env.DB.prepare(`DELETE FROM runners WHERE id = ?1`).bind(runner).run();
      expect(await exists(made)).toBe(false);
      expect(await exists(pending)).toBe(true);

      await env.DB.prepare(`DELETE FROM accounts WHERE id = ?1`).bind(account).run();
      expect(await exists(pending)).toBe(false);
      expect(await exists(foreign)).toBe(true);
      await env.DB.prepare(`DELETE FROM runner_enrolment_requests WHERE id = ?1`).bind(foreign).run();
    });

    it('keeps the intents of an account whose deletion is refused', async () => {
      const withProject = '01M6YSNJ0000000000000M047P';
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'm047p', 'P', ?2)`,
        ).bind(withProject, T0),
        env.DB.prepare(
          `INSERT INTO projects (slug, repo, display_name, added_at, account_id) VALUES ('m047p', 'acme/m047p', 'm047p', ?1, ?2)`,
        ).bind(T0, withProject),
      ]);
      const kept = await intent(withProject);
      await expect(
        env.DB.prepare(`DELETE FROM accounts WHERE id = ?1`).bind(withProject).run(),
      ).rejects.toThrow(/an account with projects is not deleted/);
      expect(await exists(kept)).toBe(true);
      await env.DB.batch([
        env.DB.prepare(`DELETE FROM runner_enrolment_requests WHERE id = ?1`).bind(kept),
        env.DB.prepare(`DELETE FROM projects WHERE slug = 'm047p'`),
      ]);
    });
  });

  // #1059 (architect note §1, A1): the runner_checks schema itself refuses what the API refuses, a second live check,
  // a cross-account row, a rewrite and a final state that moves; the rows go with their runner, account and requester.
  describe('0049 runner checks', () => {
    const account = '01M6YSNJ0000000000000M049A';
    const other = '01M6YSNJ0000000000000M049B';
    const runner = '01M6YSNJ0000000000000M049R';
    const foreignRunner = '01M6YSNJ0000000000000M049S';
    const user = '01M6YSNJ0000000000000M049V';
    const T0 = '2026-11-27T10:00:00.000Z';
    const T1 = '2026-11-27T10:00:05.000Z';
    const jwkOf = (x: string): string => JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: x.repeat(43) });
    let counter = 0;
    const nextId = (): string => {
      counter += 1;
      return `01M6YSNJ0000000000000M49${String(counter).padStart(2, '0')}`;
    };
    const insert = (columns: Record<string, string | number | null>) => {
      const row: Record<string, string | number | null> = {
        id: nextId(),
        account_id: account,
        runner_id: runner,
        kind: 'smoke',
        requested_by: 'owner',
        created_at: T0,
        ...columns,
      };
      const names = Object.keys(row);
      return env.DB.prepare(
        `INSERT INTO runner_checks (${names.join(', ')}) VALUES (${names.map((_, index) => `?${String(index + 1)}`).join(', ')})`,
      )
        .bind(...names.map((name) => row[name] ?? null))
        .run();
    };
    const finished = { state: 'passed', claude_version: '2.1.3', picked_at: T0, finished_at: T1 };

    beforeAll(async () => {
      const runnerRow = `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
                         VALUES (?1, ?2, 'mac', ?3, 'user', '0.1.0', ?4)`;
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'm049a', 'A', ?2)`,
        ).bind(account, T0),
        env.DB.prepare(
          `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'm049b', 'B', ?2)`,
        ).bind(other, T0),
        env.DB.prepare(runnerRow).bind(runner, account, jwkOf('x'), T0),
        env.DB.prepare(runnerRow).bind(foreignRunner, other, jwkOf('y'), T0),
        env.DB.prepare(
          `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
           VALUES (?1, 'gitlab', '490049', 'm049', ?2, ?2)`,
        ).bind(user, T0),
      ]);
    });
    afterEach(async () => {
      await env.DB.prepare(`DELETE FROM runner_checks WHERE account_id IN (?1, ?2)`)
        .bind(account, other)
        .run();
    });

    it('admits the states the flow writes', async () => {
      await insert({});
      await insert({ ...finished });
      await insert({ state: 'failed', reason: 'not-picked-up', finished_at: T1 });
      await insert({
        state: 'failed',
        reason: 'timeout',
        picked_at: T0,
        finished_at: T1,
        duration_ms: 120000,
      });
      await insert({ ...finished, claude_version: '2.1.3-beta.1+build.7', duration_ms: 0 });
    });

    it.each<[string, Record<string, string | number | null>, RegExp]>([
      ['a non-ULID id', { id: 'check-1' }, /CHECK/],
      ['another kind', { kind: 'exec' }, /CHECK/],
      ['another state', { state: 'done' }, /CHECK/],
      ['a reason on a pass', { ...finished, reason: 'timeout' }, /CHECK/],
      ['a failure without a reason', { state: 'failed', finished_at: T1 }, /CHECK/],
      ['an unknown reason', { state: 'failed', reason: 'exploded', finished_at: T1 }, /CHECK/],
      ['the enqueue-only reason', { state: 'failed', reason: 'rate-limited', finished_at: T1 }, /CHECK/],
      [
        'a version on a failure',
        { state: 'failed', reason: 'timeout', claude_version: '2.1.3', picked_at: T0, finished_at: T1 },
        /CHECK/,
      ],
      ['a pass without a version', { state: 'passed', picked_at: T0, finished_at: T1 }, /CHECK/],
      ['markup in the version', { ...finished, claude_version: '<img src=x>' }, /CHECK/],
      ['a newline in the version', { ...finished, claude_version: '2.1.3\n' }, /CHECK/],
      ['65 characters of version', { ...finished, claude_version: `2.1.3-${'a'.repeat(59)}` }, /CHECK/],
      ['a non-ASCII version', { ...finished, claude_version: '2.1.3-é' }, /CHECK/],
      ['a negative duration', { ...finished, duration_ms: -1 }, /CHECK/],
      ['a duration past 120000', { ...finished, duration_ms: 120001 }, /CHECK/],
      ['a text duration', { ...finished, duration_ms: 'five' }, /CHECK/],
      ['a duration on a live check', { duration_ms: 5 }, /CHECK/],
      ['a time that is not ISO UTC', { created_at: '2026-11-27 10:00:00' }, /CHECK/],
      [
        'a final state without finished_at',
        { state: 'passed', claude_version: '2.1.3', picked_at: T0 },
        /CHECK/,
      ],
      ['finished_at on a live check', { finished_at: T1 }, /CHECK/],
      ['a queued check that was picked up', { picked_at: T0 }, /CHECK/],
      ['a running check never picked up', { state: 'running' }, /CHECK/],
      ['an empty requester', { requested_by: '' }, /CHECK/],
      ['another account than the runner’s', { account_id: other }, /must be the runner's account/],
    ])('refuses %s', async (_case, columns, error) => {
      await expect(insert(columns)).rejects.toThrow(error);
    });

    it('holds one live check per runner, and any number of final ones', async () => {
      await insert({});
      await expect(insert({ state: 'running', picked_at: T0 })).rejects.toThrow(
        /UNIQUE constraint failed: runner_checks.runner_id/,
      );
      await insert({ ...finished });
      await insert({ ...finished });
      await insert({ runner_id: foreignRunner, account_id: other });
    });

    it('keeps the identity, moves the state forward only and keeps a final state final', async () => {
      const id = nextId();
      await insert({ id });
      for (const [column, value] of [
        ['account_id', other],
        ['runner_id', foreignRunner],
        ['kind', 'smoke'],
        ['requested_by', 'someone'],
        ['created_at', T1],
      ] as const) {
        await expect(
          env.DB.prepare(`UPDATE runner_checks SET ${column} = ?2 WHERE id = ?1`).bind(id, value).run(),
        ).rejects.toThrow(/keeps its identity/);
      }
      await expect(insert({ id })).rejects.toThrow(/keeps its identity|UNIQUE/);
      await env.DB.prepare(`UPDATE runner_checks SET state = 'running', picked_at = ?2 WHERE id = ?1`)
        .bind(id, T0)
        .run();
      await expect(
        env.DB.prepare(`UPDATE runner_checks SET state = 'queued', picked_at = NULL WHERE id = ?1`)
          .bind(id)
          .run(),
      ).rejects.toThrow(/only moves forward/);
      await env.DB.prepare(
        `UPDATE runner_checks SET state = 'failed', reason = 'lost', finished_at = ?2 WHERE id = ?1`,
      )
        .bind(id, T1)
        .run();
      await expect(
        env.DB.prepare(
          `UPDATE runner_checks SET state = 'passed', reason = NULL, claude_version = '2.1.3' WHERE id = ?1`,
        )
          .bind(id)
          .run(),
      ).rejects.toThrow(/only moves forward/);
      await expect(
        env.DB.prepare(`UPDATE runner_checks SET reason = 'timeout' WHERE id = ?1`).bind(id).run(),
      ).rejects.toThrow(/only moves forward/);
    });

    it('lists exactly the reasons @shared/contracts stores', async () => {
      const table = await env.DB.prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'runner_checks'`,
      ).first<{ sql: string }>();
      const listed = /reason IN \(([^)]*)\)/.exec(table?.sql ?? '')?.[1] ?? '';
      expect([...listed.matchAll(/'([a-z-]+)'/g)].map((match) => match[1])).toEqual([
        ...RUNNER_STORED_CHECK_REASONS,
      ]);
    });

    it('deletes a check with its runner, its account and the user who asked, and no other', async () => {
      const deletedRunner = '01M6YSNJ0000000000000M049T';
      await env.DB.prepare(
        `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
         VALUES (?1, ?2, 'mac', ?3, 'user', '0.1.0', ?4)`,
      )
        .bind(deletedRunner, account, jwkOf('z'), T0)
        .run();
      const ofRunner = nextId();
      const kept = nextId();
      const ofUser = nextId();
      const foreign = nextId();
      await insert({ id: ofRunner, runner_id: deletedRunner });
      await insert({ id: kept, ...finished });
      await insert({ id: ofUser, ...finished, requested_by: user });
      await insert({ id: foreign, runner_id: foreignRunner, account_id: other });
      const ids = async (): Promise<string[]> =>
        (
          await env.DB.prepare(`SELECT id FROM runner_checks WHERE account_id IN (?1, ?2) ORDER BY id`)
            .bind(account, other)
            .all<{ id: string }>()
        ).results.map((row) => row.id);

      await env.DB.prepare(`DELETE FROM runners WHERE id = ?1`).bind(deletedRunner).run();
      expect(await ids()).toEqual([kept, ofUser, foreign].sort());
      await env.DB.prepare(`DELETE FROM users WHERE id = ?1`).bind(user).run();
      expect(await ids()).toEqual([kept, foreign].sort());
      await env.DB.prepare(`DELETE FROM runners WHERE id = ?1`).bind(runner).run();
      await env.DB.prepare(`DELETE FROM accounts WHERE id = ?1`).bind(account).run();
      expect(await ids()).toEqual([foreign]);
    });
  });

  // #793 (architect note "Data model", security pass): a device belongs to a user and carries its language; the
  // schema refuses a device re-pointed at another user, an unknown language and an unknown user, and deletes a user's
  // devices with the user. The notices' own guards are `account-notices.repo.spec.ts` of @worker/db.
  describe('0050 per-user push devices', () => {
    const user = '01M6YSNJ0000000000000M050A';
    const other = '01M6YSNJ0000000000000M050B';
    const T0 = '2026-11-28T10:00:00.000Z';
    let counter = 0;
    const insert = (columns: Record<string, string | number | null> = {}) => {
      counter += 1;
      const row: Record<string, string | number | null> = {
        endpoint: `https://fcm.googleapis.com/fcm/send/m050-${String(counter)}`,
        p256dh: 'k',
        auth: 'a',
        created_at: T0,
        ...columns,
      };
      const names = Object.keys(row);
      return env.DB.prepare(
        `INSERT INTO push_subscriptions (${names.join(', ')}) VALUES (${names.map((_, index) => `?${String(index + 1)}`).join(', ')})`,
      )
        .bind(...names.map((name) => row[name] ?? null))
        .run();
    };
    const rows = async (): Promise<{ user_id: string | null; language: string }[]> =>
      (
        await env.DB.prepare(
          `SELECT user_id, language FROM push_subscriptions WHERE endpoint GLOB '*m050-*' ORDER BY endpoint`,
        ).all<{ user_id: string | null; language: string }>()
      ).results;

    beforeAll(async () => {
      const userRow = `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
                       VALUES (?1, 'gitlab', ?2, ?3, ?4, ?4)`;
      await env.DB.batch([
        env.DB.prepare(userRow).bind(user, '500501', 'm050u', T0),
        env.DB.prepare(userRow).bind(other, '500502', 'm050v', T0),
      ]);
    });
    afterEach(async () => {
      await env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint GLOB '*m050-*'`).run();
    });

    it('stores a device with its user and language, ru by default, and user-less for the owner without a row', async () => {
      await insert({ user_id: user, language: 'en' });
      await insert({ user_id: user });
      await insert({});
      expect(await rows()).toEqual([
        { user_id: user, language: 'en' },
        { user_id: user, language: 'ru' },
        { user_id: null, language: 'ru' },
      ]);
    });

    it.each<[string, Record<string, string | number | null>, RegExp]>([
      ['a user that is not one', { user_id: '01M6YSNJ0000000000000M050D' }, /FOREIGN KEY/],
    ])('refuses %s', async (_case, columns, error) => {
      await expect(insert(columns)).rejects.toThrow(error);
    });

    it('lets a user-less device take a user once, then keeps it: never another user, never user-less again', async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/m050-adopted';
      await insert({ endpoint });
      const repoint = (to: string | null) =>
        env.DB.prepare(`UPDATE push_subscriptions SET user_id = ?2 WHERE endpoint = ?1`)
          .bind(endpoint, to)
          .run();
      await repoint(user);
      await expect(repoint(other)).rejects.toThrow(/keeps its user/);
      await expect(repoint(null)).rejects.toThrow(/keeps its user/);
      await repoint(user);
      await expect(
        env.DB.prepare(
          `INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth, created_at, user_id) VALUES (?1, 'k', 'a', ?2, ?3)`,
        )
          .bind(endpoint, T0, other)
          .run(),
      ).rejects.toThrow(/keeps its user/);
      expect(await rows()).toEqual([{ user_id: user, language: 'ru' }]);
    });

    it("deletes a user's devices with the user, and no other", async () => {
      const leaver = '01M6YSNJ0000000000000M050C';
      await env.DB.prepare(
        `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
         VALUES (?1, 'gitlab', '500503', 'm050w', ?2, ?2)`,
      )
        .bind(leaver, T0)
        .run();
      await insert({ user_id: leaver });
      await insert({ user_id: user });
      await insert({});

      await env.DB.prepare(`DELETE FROM users WHERE id = ?1`).bind(leaver).run();
      expect(await rows()).toEqual([
        { user_id: user, language: 'ru' },
        { user_id: null, language: 'ru' },
      ]);
    });
  });

  // #775: a display name is optional and bounded; rows from before the column have none until their next sign-in.
  describe('0038 user display name', () => {
    const insert = (id: string, name: string | null) =>
      env.DB.prepare(
        `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at, display_name)
         VALUES (?1, 'github', ?2, 'm038', '2026-11-18T00:00:00.000Z', '2026-11-18T00:00:00.000Z', ?3)`,
      )
        .bind(id, String(380000 + Number(id.slice(-1))), name)
        .run();

    it('keeps NULL and a name up to 255 characters, and refuses an empty or longer one', async () => {
      await insert('01M6YSNJ0000000000000M0381', null);
      await insert('01M6YSNJ0000000000000M0382', 'А'.repeat(255));
      await expect(insert('01M6YSNJ0000000000000M0383', '')).rejects.toThrow(/CHECK/);
      await expect(insert('01M6YSNJ0000000000000M0384', 'А'.repeat(256))).rejects.toThrow(/CHECK/);
    });
  });

  // #775: a migration never widens a security scope — every runner and every unused code from before the column keeps
  // `selected` with exactly the list it had; the CHECK keeps a list from riding beside `all`.
  describe('0036 runner project scope', () => {
    const key = JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) });
    const account = '01M6YSNJ0000000000000M036A';

    beforeAll(async () => {
      await env.DB.prepare(
        `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'm036', 'M', '2026-11-17T00:00:00.000Z')`,
      )
        .bind(account)
        .run();
    });

    it('leaves a runner and an unused code written without a scope as selected with their list', async () => {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, allowed_projects, version, enrolled_at)
             VALUES ('01M6YSNJ0000000000000M036R', ?1, 'old', ?2, 'user', '["p1"]', '0.1.0', '2026-11-17T00:00:00.000Z')`,
        ).bind(account, key),
        env.DB.prepare(
          `INSERT INTO runner_enrolments (code_hash, account_id, name, allowed_projects, created_by, created_at, expires_at)
             VALUES (?2, ?1, 'old', '["p1"]', 'owner', '2026-11-17T00:00:00.000Z', '2026-11-17T00:10:00.000Z')`,
        ).bind(account, 'c'.repeat(64)),
      ]);
      const runner = await env.DB.prepare(
        `SELECT project_scope, allowed_projects, enrolled_by FROM runners WHERE id = '01M6YSNJ0000000000000M036R'`,
      ).first<{ project_scope: string; allowed_projects: string; enrolled_by: string | null }>();
      expect(runner).toEqual({ project_scope: 'selected', allowed_projects: '["p1"]', enrolled_by: null });
      const code = await env.DB.prepare(
        `SELECT project_scope, allowed_projects FROM runner_enrolments WHERE code_hash = ?1`,
      )
        .bind('c'.repeat(64))
        .first<{ project_scope: string; allowed_projects: string }>();
      expect(code).toEqual({ project_scope: 'selected', allowed_projects: '["p1"]' });
    });

    it('refuses all beside a list, an unknown scope, and a rewritten enrolled_by or code scope', async () => {
      await expect(
        env.DB.prepare(
          `UPDATE runners SET project_scope = 'all' WHERE id = '01M6YSNJ0000000000000M036R'`,
        ).run(),
      ).rejects.toThrow(/CHECK/);
      await expect(
        env.DB.prepare(
          `UPDATE runners SET project_scope = 'everything', allowed_projects = '[]' WHERE id = '01M6YSNJ0000000000000M036R'`,
        ).run(),
      ).rejects.toThrow(/CHECK/);
      await env.DB.prepare(
        `UPDATE runners SET project_scope = 'all', allowed_projects = '[]', enrolled_by = 'owner' WHERE id = '01M6YSNJ0000000000000M036R'`,
      ).run();
      await expect(
        env.DB.prepare(
          `UPDATE runners SET enrolled_by = 'someone-else' WHERE id = '01M6YSNJ0000000000000M036R'`,
        ).run(),
      ).rejects.toThrow(/keep their identity/);
      await expect(
        env.DB.prepare(
          `UPDATE runner_enrolments SET project_scope = 'all', allowed_projects = '[]' WHERE code_hash = ?1`,
        )
          .bind('c'.repeat(64))
          .run(),
      ).rejects.toThrow(/never rewritten/);
    });
  });

  it('give push_subscriptions the columns of the #11 architect note plus 0050’s user and language, endpoint as the key', async () => {
    const { results } = await env.DB.prepare('PRAGMA table_info(push_subscriptions)').all<{
      name: string;
      notnull: number;
      pk: number;
    }>();

    expect(results.map((column) => column.name)).toEqual([
      'endpoint',
      'p256dh',
      'auth',
      'user_agent',
      'created_at',
      'last_success_at',
      'failures',
      'user_id',
      'language',
    ]);
    expect(results.filter((column) => column.pk === 1).map((column) => column.name)).toEqual(['endpoint']);
  });

  it('give projects the columns the registry needs', async () => {
    const { results } = await env.DB.prepare('PRAGMA table_info(projects)').all<{
      name: string;
      notnull: number;
    }>();

    expect(results.map((column) => column.name)).toEqual([
      'slug',
      'repo',
      'display_name',
      'routine_id',
      'cache_epoch',
      'added_at',
      'archived_at',
      'installation_id',
      'access_lost_at',
      'snoozed_at',
      'snoozed_until',
      'snooze_allows_urgent',
      'provider',
      'key_prefix',
      'tracker',
      'next_item_number',
      'cutover_at',
      'default_branch',
      'account_id',
      'repo_id',
      'runner_policy',
      'dispatch',
      'access_source',
      'created_by',
      'actions_workflow_status',
      'actions_workflow_sha256',
      'actions_workflow_checked_at',
      'gate_source',
      'chat_notices',
    ]);
    expect(results.filter((column) => column.notnull === 1).map((column) => column.name)).toEqual([
      'repo',
      'display_name',
      'cache_epoch',
      'added_at',
      'snooze_allows_urgent',
      'provider',
      'tracker',
      'next_item_number',
      'account_id',
      'dispatch',
      'access_source',
      'gate_source',
      'chat_notices',
    ]);
  });

  it('give owner_connections the columns of ADR 0003 decision 4, environment as the key', async () => {
    const { results } = await env.DB.prepare('PRAGMA table_info(owner_connections)').all<{
      name: string;
      notnull: number;
      pk: number;
      type: string;
    }>();

    expect(results.map((column) => column.name)).toEqual([
      'environment',
      'login',
      'user_id',
      'access_token_enc',
      'refresh_token_enc',
      'access_expires_at',
      'refresh_expires_at',
      'key_id',
      'version',
      'refreshing_until',
      'connected_at',
      'updated_at',
    ]);
    expect(results.filter((column) => column.pk === 1).map((column) => column.name)).toEqual(['environment']);
    expect(results.filter((column) => column.notnull === 0).map((column) => column.name)).toEqual([
      'refreshing_until',
    ]);
    expect(Object.fromEntries(results.map((column) => [column.name, column.type]))).toMatchObject({
      user_id: 'INTEGER',
      version: 'INTEGER',
      refreshing_until: 'INTEGER',
    });
  });

  it('give own_writes the columns #10 and #12 need, with the replay index', async () => {
    const { results } = await env.DB.prepare('PRAGMA table_info(own_writes)').all<{
      name: string;
      notnull: number;
      pk: number;
    }>();
    expect(results.map((column) => column.name)).toEqual([
      'comment_id',
      'repo',
      'issue_number',
      'kind',
      'body_hash',
      'url',
      'created_at',
      'revision',
    ]);
    expect(results.filter((column) => column.pk === 1).map((column) => column.name)).toEqual(['comment_id']);
    expect(results.filter((column) => column.notnull === 0).map((column) => column.name)).toEqual([
      'body_hash',
      'revision',
    ]);
    const { results: index } = await env.DB.prepare("PRAGMA index_info('own_writes_recent')").all<{
      name: string;
    }>();
    expect(index.map((column) => column.name)).toEqual(['repo', 'issue_number', 'created_at']);
  });

  it('give webhook_deliveries a unique delivery id and a unique body hash (#12, threat model row 3)', async () => {
    const { results } = await env.DB.prepare('PRAGMA table_info(webhook_deliveries)').all<{
      name: string;
      notnull: number;
      pk: number;
    }>();
    expect(results.map((column) => column.name)).toEqual([
      'delivery_id',
      'event',
      'repo',
      'body_sha256',
      'received_at',
    ]);
    expect(results.filter((column) => column.pk === 1).map((column) => column.name)).toEqual(['delivery_id']);
    expect(results.every((column) => column.notnull === 1)).toBe(true);

    const insert = env.DB.prepare(
      'INSERT INTO webhook_deliveries (delivery_id, event, repo, body_sha256, received_at) VALUES (?1, ?2, ?3, ?4, ?5)',
    );
    await insert.bind('d-1', 'issues', 'acme/app', 'hash-1', '2026-10-01T00:00:00Z').run();
    await expect(
      insert.bind('d-2', 'issues', 'acme/app', 'hash-1', '2026-10-01T00:00:01Z').run(),
    ).rejects.toThrow(/UNIQUE/);
    await env.DB.prepare('DELETE FROM webhook_deliveries').run();
  });

  it('keep an operator stop through the 0076 rebuild, and admit the push tokens’ one', async () => {
    const db = env.MIGRATION_DB_0076;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0076'),
    );
    const stop = (name: string) =>
      db
        .prepare(
          `INSERT INTO operator_stops (name, stopped_at, reason) VALUES (?1, '2026-12-01T00:00:00Z', 'drill')`,
        )
        .bind(name)
        .run();
    await stop('actions-setup-write');
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    await stop('job-push-token');
    await expect(stop('something-else')).rejects.toThrow(/CHECK/);
    const { results } = await db
      .prepare(`SELECT name, stopped_at, reason FROM operator_stops ORDER BY name`)
      .all();
    expect(results).toEqual(
      ['actions-setup-write', 'job-push-token'].map((name) => ({
        name,
        stopped_at: '2026-12-01T00:00:00Z',
        reason: 'drill',
      })),
    );
  });

  it('keep the operator stops through the 0084 rebuild, and admit the read tokens’ one (#1695)', async () => {
    const db = env.MIGRATION_DB_0084;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0084'),
    );
    const stop = (name: string) =>
      db
        .prepare(
          `INSERT INTO operator_stops (name, stopped_at, reason) VALUES (?1, '2026-12-01T00:00:00Z', 'drill')`,
        )
        .bind(name)
        .run();
    await stop('actions-setup-write');
    await stop('job-push-token');
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    await stop('job-read-token');
    await expect(stop('something-else')).rejects.toThrow(/CHECK/);
    const { results } = await db.prepare(`SELECT name, reason FROM operator_stops ORDER BY name`).all();
    expect(results).toEqual(
      ['actions-setup-write', 'job-push-token', 'job-read-token'].map((name) => ({ name, reason: 'drill' })),
    );
  });

  it('keep the clean-up’s cursors through the 0073 rebuild, and give every expiry pass one', async () => {
    const db = env.MIGRATION_DB_0073;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0073'),
    );
    await db
      .prepare(
        `INSERT INTO attachment_sweeps (name, at, ref) VALUES
           ('abandoned', '2027-01-01T00:00:00.000Z', '01KDVDNM000000000000000000'),
           ('expired-items-other', '2026-05-01T00:00:00.000Z', '7'),
           ('expired-links-video', '2027-01-01T00:00:00.000Z', '42')`,
      )
      .run();
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    const { results } = await db
      .prepare(`SELECT name, at, ref, within, behind, moved FROM attachment_sweeps ORDER BY name`)
      .all();
    const place = (name: string, at = '', ref = '0') => ({ name, at, ref, within: '', behind: 0, moved: 0 });
    expect(results).toEqual([
      place('abandoned', '2027-01-01T00:00:00.000Z', '01KDVDNM000000000000000000'),
      place('expired-comments-other', '2026-05-01T00:00:00.000Z', '7'),
      place('expired-comments-video'),
      place('expired-items-other', '2026-05-01T00:00:00.000Z', '7'),
      place('expired-items-video'),
      place('expired-links-other'),
      place('expired-links-video', '2027-01-01T00:00:00.000Z', '42'),
    ]);
  });

  it('keep the idempotency keys of the previous deploy through the 0014 rebuild, and they still replay', async () => {
    const db = env.MIGRATION_DB;
    const before = env.TEST_MIGRATIONS.filter((migration) => migration.name < '0014');
    await applyD1Migrations(db, before);
    const now = Date.parse('2026-11-05T10:00:00.000Z');
    await db
      .prepare(
        `INSERT INTO idempotency_keys (key, request_hash, status, result_kind, result_ref, created_at, expires_at)
         VALUES ('key-before-0014', 'hash', 201, 'comment', '7', '2026-11-05T09:59:00.000Z', ?1),
                ('key-in-flight', 'hash-2', NULL, NULL, NULL, '2026-11-05T09:59:30.000Z', ?2)`,
      )
      .bind(now + 60_000, now + 30_000)
      .run();
    await expect(
      db
        .prepare(
          `INSERT INTO idempotency_keys (key, request_hash, status, result_kind, result_ref, created_at, expires_at)
           VALUES ('key-ask', 'h', 201, 'ask', '1', '2026-11-05T09:59:00.000Z', 1)`,
        )
        .run(),
    ).rejects.toThrow(/CHECK/);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const keys = new IdempotencyKeysRepo(db);
    expect(await keys.claim('key-before-0014', 'hash', now, 30_000)).toEqual({
      state: 'done',
      status: 201,
      kind: 'comment',
      ref: '7',
    });
    expect(await keys.claim('key-in-flight', 'hash-2', now, 30_000)).toEqual({ state: 'in-flight' });
    // The rebuilt CHECK admits the new kinds and still refuses an unknown one.
    await db
      .prepare(
        `INSERT INTO idempotency_keys (key, request_hash, status, result_kind, result_ref, created_at, expires_at)
         VALUES ('key-ask', 'h', 201, 'ask', '1', '2026-11-05T09:59:00.000Z', 1)`,
      )
      .run();
    await expect(
      db
        .prepare(
          `INSERT INTO idempotency_keys (key, request_hash, status, result_kind, result_ref, created_at, expires_at)
           VALUES ('key-x', 'h', 201, 'job', '1', '2026-11-05T09:59:00.000Z', 1)`,
        )
        .run(),
    ).rejects.toThrow(/CHECK/);
    const { results } = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'idempotency_keys'")
      .all<{ name: string }>();
    expect(results.map((row) => row.name)).toContain('idempotency_keys_expiry');
  });

  // #452: 0016 backfills the approval from the status and, for a done item, from its history; it fails closed.
  it('backfill the approval of the items already there', async () => {
    const db = env.MIGRATION_DB_0016;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0016'),
    );
    const T0 = '2026-11-01T00:00:00.000Z';
    await db
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m16', 'a/m16', 'm16', 0, ?1)`,
      )
      .bind(T0)
      .run();
    const insert = (number: number, status: string, closed: boolean) =>
      db
        .prepare(
          `INSERT INTO items (project_slug, number, kind, status, title, closed_at, closed_reason, created_by_kind,
             created_by, created_at, updated_at)
           VALUES ('m16', ?1, 'feature', ?2, 'Item', ?3, ?4, 'owner', 'owner', ?5, ?5)`,
        )
        .bind(number, status, closed ? T0 : null, closed ? 'done' : null, T0)
        .run();
    await insert(1, 'proposed', false);
    await insert(2, 'in-progress', false);
    await insert(3, 'done', true); // Went through work: approved.
    await insert(4, 'done', true); // Closed by the release decision straight from proposed: not approved.
    const event = (number: number, kind: string, after: unknown, at: string) =>
      db
        .prepare(
          `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, before, after)
           SELECT id, ?2, 'owner', 'owner', ?3, NULL, ?4 FROM items WHERE project_slug = 'm16' AND number = ?1`,
        )
        .bind(number, at, kind, JSON.stringify(after))
        .run();
    await event(2, 'status', { status: 'approved' }, '2026-11-02T00:00:00.000Z');
    await event(3, 'status', { status: 'in-progress' }, '2026-11-03T00:00:00.000Z');
    await event(3, 'closed', { status: 'done' }, '2026-11-04T00:00:00.000Z');
    await event(4, 'closed', { status: 'done' }, '2026-11-04T00:00:00.000Z');

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const { results } = await db
      .prepare(`SELECT number, approved_at FROM items WHERE project_slug = 'm16' ORDER BY number`)
      .all<{ number: number; approved_at: string | null }>();
    expect(results).toEqual([
      { number: 1, approved_at: null },
      { number: 2, approved_at: '2026-11-02T00:00:00.000Z' },
      { number: 3, approved_at: '2026-11-03T00:00:00.000Z' },
      { number: 4, approved_at: null },
    ]);
  });

  // #462: 0019 rebuilds item_events (the `scrubbed` kind) and idempotency_keys (the `event` result) keeping every row.
  it('keep the events and the idempotency keys through the 0019 rebuild', async () => {
    const db = env.MIGRATION_DB_0019;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0019'),
    );
    const T0 = '2026-11-01T00:00:00.000Z';
    await db
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m19', 'a/m19', 'm19', 0, ?1)`,
      )
      .bind(T0)
      .run();
    await db
      .prepare(
        `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at,
           updated_at) VALUES ('m19', 1, 'feature', 'proposed', 'Item', 'owner', 'owner', ?1, ?1)`,
      )
      .bind(T0)
      .run();
    await db
      .prepare(
        `INSERT INTO item_events (id, item_id, at, actor_kind, actor, job_id, kind, before, after)
         SELECT 41, id, ?1, 'job', 'pm', 'job-1', 'edited', '{"title":"A"}', '{"title":"B"}' FROM items
         WHERE project_slug = 'm19'`,
      )
      .bind(T0)
      .run();
    await db
      .prepare(
        `INSERT INTO idempotency_keys (key, request_hash, status, result_kind, result_ref, created_at, expires_at)
         VALUES ('key-before-0019', 'hash', 201, 'comment', '7', ?1, ?2)`,
      )
      .bind(T0, Date.parse(T0) + 60_000)
      .run();

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(
      await db.prepare('SELECT id, actor, job_id, kind, before, after FROM item_events').all(),
    ).toMatchObject({
      results: [
        {
          id: 41,
          actor: 'pm',
          job_id: 'job-1',
          kind: 'edited',
          before: '{"title":"A"}',
          after: '{"title":"B"}',
        },
      ],
    });
    expect(
      await new IdempotencyKeysRepo(db).claim('key-before-0019', 'hash', Date.parse(T0), 30_000),
    ).toEqual({
      state: 'done',
      status: 201,
      kind: 'comment',
      ref: '7',
    });
    // The rebuilt CHECKs admit the new values.
    await db
      .prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, after)
         SELECT id, ?1, 'owner', 'owner', 'scrubbed', '{"events":0}' FROM items WHERE project_slug = 'm19'`,
      )
      .bind(T0)
      .run();
    await db
      .prepare(
        `INSERT INTO idempotency_keys (key, request_hash, status, result_kind, result_ref, created_at, expires_at)
         VALUES ('key-event', 'h', 201, 'event', '42', ?1, 1)`,
      )
      .bind(T0)
      .run();
    const { results } = await db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger')
           AND tbl_name IN ('item_events', 'idempotency_keys') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual([
      'idempotency_keys_expiry',
      'item_events_append_only_delete',
      'item_events_append_only_update',
      // #529, 0025: the column guard and the pr-link index.
      'item_events_duplicate_of_migration_only',
      'item_events_item',
      'item_events_never_replaced',
      'item_events_pr_link',
    ]);
  });

  describe('item_events after 0019 stay append-only but for the scrub', () => {
    const T0 = '2026-11-01T00:00:00.000Z';
    const scrubbed = (column: string): string =>
      `json_replace(${column}, '$.title', '[scrubbed]', '$.body', '[scrubbed]')`;

    async function seedEvent(kind: string, before: unknown, after: unknown): Promise<number> {
      const slug = `s19-${crypto.randomUUID().slice(0, 8)}`;
      await env.DB.prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES (?1, ?2, ?1, 0, ?3)`,
      )
        .bind(slug, `a/${slug}`, T0)
        .run();
      await env.DB.prepare(
        `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at,
           updated_at) VALUES (?1, 1, 'feature', 'proposed', 'Item', 'owner', 'owner', ?2, ?2)`,
      )
        .bind(slug, T0)
        .run();
      const row = await env.DB.prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, before, after)
         SELECT id, ?2, 'owner', 'owner', ?3, ?4, ?5 FROM items WHERE project_slug = ?1 RETURNING id`,
      )
        .bind(slug, T0, kind, before === null ? null : JSON.stringify(before), JSON.stringify(after))
        .first<{ id: number }>();
      if (row === null) {
        throw new Error('seeding an event inserted nothing');
      }
      return row.id;
    }

    it('admits the scrub of a created or edited event, masking title and body only', async () => {
      const cases = [
        ['edited', { title: 'Old', body: 'leak', tier: 'light' }],
        ['created', null],
      ] as const;
      for (const [kind, before] of cases) {
        const id = await seedEvent(kind, before, { title: 'New', body: 'clean', tier: 'heavy' });
        await env.DB.prepare(
          `UPDATE item_events SET before = ${scrubbed('before')}, after = ${scrubbed('after')} WHERE id = ?1`,
        )
          .bind(id)
          .run();
        const row = await env.DB.prepare('SELECT before, after FROM item_events WHERE id = ?1')
          .bind(id)
          .first<{ before: string | null; after: string }>();
        expect(JSON.parse(row?.after ?? 'null')).toEqual({
          title: '[scrubbed]',
          body: '[scrubbed]',
          tier: 'heavy',
        });
        const masked = row?.before === null || row?.before === undefined ? null : JSON.parse(row.before);
        expect(masked).toEqual(
          before === null ? null : { title: '[scrubbed]', body: '[scrubbed]', tier: 'light' },
        );
      }
    });

    it.each([
      ['another member', `after = json_replace(after, '$.tier', 'light')`, 'edited'],
      ['another value', `after = json_replace(after, '$.title', 'Rewritten')`, 'edited'],
      ['the actor', "actor = 'pm'", 'edited'],
      ['the time', "at = '2026-12-01T00:00:00.000Z'", 'edited'],
      ['the kind', "kind = 'status'", 'edited'],
      [
        'a status event, scrub-shaped',
        `before = ${scrubbed('before')}, after = ${scrubbed('after')}`,
        'status',
      ],
      ['the after, blanked', 'after = NULL', 'edited'],
    ])('refuses an update of %s', async (_, set, kind) => {
      const id = await seedEvent(kind, { title: 'Old' }, { title: 'New', tier: 'heavy' });
      await expect(
        env.DB.prepare(`UPDATE item_events SET ${set} WHERE id = ?1`).bind(id).run(),
      ).rejects.toThrow(/append-only/);
    });

    it('still refuses a delete', async () => {
      const id = await seedEvent('edited', { title: 'Old' }, { title: 'New' });
      await expect(env.DB.prepare('DELETE FROM item_events WHERE id = ?1').bind(id).run()).rejects.toThrow(
        /append-only/,
      );
    });
  });
});

// #529: 0025 keeps one `pr-linked` event per item and pull request, over a database that may already hold a duplicate.
describe('the 0025 pr-link index', () => {
  const T0 = '2026-11-01T00:00:00.000Z';
  const link = (number: number, headRef = 'feature/x'): string =>
    JSON.stringify({ number, url: `https://github.com/a/m25/pull/${String(number)}`, headRef });

  async function insertLink(db: D1Database, after: string): Promise<number> {
    const row = await db
      .prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, after)
         SELECT id, ?1, 'job', 'dev', 'pr-linked', ?2 FROM items WHERE project_slug = 'm25' RETURNING id`,
      )
      .bind(T0, after)
      .first<{ id: number }>();
    if (row === null) {
      throw new Error('seeding a link inserted nothing');
    }
    return row.id;
  }

  it('migrates over an existing duplicate, marking it, and then refuses a second link of the same number', async () => {
    const db = env.MIGRATION_DB_0025;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0025'),
    );
    await db
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m25', 'a/m25', 'm25', 0, ?1)`,
      )
      .bind(T0)
      .run();
    await db
      .prepare(
        `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at,
           updated_at) VALUES ('m25', 1, 'feature', 'proposed', 'Item', 'owner', 'owner', ?1, ?1)`,
      )
      .bind(T0)
      .run();
    // The race 0025 closes: the same pull request linked twice before the index existed.
    const first = await insertLink(db, link(57));
    const duplicate = await insertLink(db, link(57, 'feature/other'));
    const other = await insertLink(db, link(58));

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const { results } = await db
      .prepare(`SELECT id, duplicate_of, after FROM item_events WHERE kind = 'pr-linked' ORDER BY id`)
      .all<{ id: number; duplicate_of: number | null; after: string }>();
    expect(results.map((row) => [row.id, row.duplicate_of])).toEqual([
      [first, null],
      [duplicate, first],
      [other, null],
    ]);
    // Every event is kept as it was: the mark is the only change.
    expect(results.map((row) => JSON.parse(row.after) as unknown)).toEqual([
      JSON.parse(link(57)),
      JSON.parse(link(57, 'feature/other')),
      JSON.parse(link(58)),
    ]);
    await expect(insertLink(db, link(57))).rejects.toThrow(
      /UNIQUE constraint failed: index 'item_events_pr_link'/,
    );
    await expect(insertLink(db, link(58, 'feature/y'))).rejects.toThrow(/UNIQUE constraint failed/);
    expect(await insertLink(db, link(59))).toBeGreaterThan(other);
  });

  it('never lets a new row or an update set duplicate_of', async () => {
    const slug = `m25-${crypto.randomUUID().slice(0, 8)}`;
    await env.DB.prepare(
      `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES (?1, ?2, ?1, 0, ?3)`,
    )
      .bind(slug, `a/${slug}`, T0)
      .run();
    await env.DB.prepare(
      `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at,
         updated_at) VALUES (?1, 1, 'feature', 'proposed', 'Item', 'owner', 'owner', ?2, ?2)`,
    )
      .bind(slug, T0)
      .run();
    const insert = (duplicateOf: number | null) =>
      env.DB.prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, after, duplicate_of)
         SELECT id, ?2, 'job', 'dev', 'pr-linked', ?3, ?4 FROM items WHERE project_slug = ?1 RETURNING id`,
      )
        .bind(slug, T0, link(70), duplicateOf)
        .first<{ id: number }>();
    const row = await insert(null);
    // A row marking itself a duplicate would step around the index.
    await expect(insert(row?.id ?? 0)).rejects.toThrow(/set by migration 0025 only/);
    await expect(
      env.DB.prepare('UPDATE item_events SET duplicate_of = 1 WHERE id = ?1')
        .bind(row?.id ?? 0)
        .run(),
    ).rejects.toThrow(/append-only/);
  });
});

// #545: 0026 keeps one sprint title per project, ignoring case, over a database that may already repeat one.
describe('the 0026 sprint title index', () => {
  const T0 = '2026-11-01T00:00:00.000Z';

  it('keys the titles already there, leaves later repeats unkeyed, and then refuses a repeat', async () => {
    const db = env.MIGRATION_DB_0026;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0026'),
    );
    for (const slug of ['m26', 'm26b']) {
      await db
        .prepare(
          `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES (?1, ?2, ?1, 0, ?3)`,
        )
        .bind(slug, `a/${slug}`, T0)
        .run();
    }
    const insert = (slug: string, number: number, title: string) =>
      db
        .prepare(
          `INSERT INTO sprints (project_slug, number, title, state, created_at) VALUES (?1, ?2, ?3, 'open', ?4)`,
        )
        .bind(slug, number, title, T0)
        .run();
    await insert('m26', 1, 'Sprint 01');
    await insert('m26', 2, 'Checkout');
    await insert('m26', 3, 'CHECKOUT'); // The race 0026 closes, or a name written before the check.
    await insert('m26', 4, 'ЁЛКА Ўсё ЄІЇҐ');
    await insert('m26', 5, 'ёлка ўсё єіїґ');
    await insert('m26b', 1, 'checkout'); // Another project's sprint may share the name.

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const { results } = await db
      .prepare(`SELECT project_slug, number, title, title_key FROM sprints ORDER BY project_slug, number`)
      .all<{ project_slug: string; number: number; title: string; title_key: string | null }>();
    expect(results.map((row) => [row.project_slug, row.number, row.title_key])).toEqual([
      ['m26', 1, 'sprint 01'],
      ['m26', 2, 'checkout'],
      ['m26', 3, null],
      ['m26', 4, 'ёлка ўсё єіїґ'],
      ['m26', 5, null],
      ['m26b', 1, 'checkout'],
    ]);
    // The backfill folds as the Worker does, so the Worker's lookups find the old rows.
    for (const row of results.filter((each) => each.title_key !== null)) {
      expect(row.title_key).toBe(sprintTitleKeyOf(row.title));
    }
    // Titles stay as written: the key is the only change.
    expect(results.map((row) => row.title)).toContain('CHECKOUT');

    const keyed = (slug: string, number: number, key: string) =>
      db
        .prepare(
          `INSERT INTO sprints (project_slug, number, title, title_key, state, created_at)
           VALUES (?1, ?2, ?3, ?3, 'open', ?4)`,
        )
        .bind(slug, number, key, T0)
        .run();
    await expect(keyed('m26', 6, 'checkout')).rejects.toThrow(
      /UNIQUE constraint failed: sprints.project_slug, sprints.title_key/,
    );
    await expect(keyed('m26', 6, 'ёлка ўсё єіїґ')).rejects.toThrow(/UNIQUE constraint failed/);
    await expect(insert('m26', 6, 'Unkeyed')).rejects.toThrow(/sprints.title_key is required/);
    await keyed('m26', 6, 'release');
  });
});

// #554: 0027 re-keys old rows as `sprintTitleKeyOf` does and guards UPDATE like 0026 guards INSERT.
describe('the 0027 sprint title key follow-ups', () => {
  const T0 = '2026-11-01T00:00:00.000Z';

  it('re-keys padded titles, skips a re-key that would collide, and guards updates', async () => {
    const db = env.MIGRATION_DB_0027;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0026'),
    );
    await db
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m27', 'a/m27', 'm27', 0, ?1)`,
      )
      .bind(T0)
      .run();
    const insert = (number: number, title: string) =>
      db
        .prepare(
          `INSERT INTO sprints (project_slug, number, title, state, created_at) VALUES ('m27', ?1, ?2, 'open', ?3)`,
        )
        .bind(number, title, T0)
        .run();
    await insert(1, '  Release  '); // padded, free once trimmed
    await insert(2, 'Checkout');
    await insert(3, ' checkout\u00a0'); // trimmed key would collide with sprint 2
    await insert(4, '\tСПРИНТ\n'); // another script and another kind of white space
    await insert(5, 'Plain');

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const { results } = await db
      .prepare(`SELECT number, title, title_key FROM sprints ORDER BY number`)
      .all<{ number: number; title: string; title_key: string | null }>();
    expect(results.map((row) => [row.number, row.title_key])).toEqual([
      [1, 'release'],
      [2, 'checkout'],
      [3, ' checkout\u00a0'], // kept: re-keying would have hit the unique index
      [4, 'спринт'],
      [5, 'plain'],
    ]);
    for (const row of results.filter((each) => each.number !== 3)) {
      expect(row.title_key).toBe(sprintTitleKeyOf(row.title));
    }

    const update = (sql: string, ...values: unknown[]) =>
      db
        .prepare(sql)
        .bind(...values)
        .run();
    await expect(update(`UPDATE sprints SET title_key = NULL WHERE number = 1`)).rejects.toThrow(
      /sprints.title_key must follow sprints.title/,
    );
    await expect(update(`UPDATE sprints SET title = 'Renamed' WHERE number = 1`)).rejects.toThrow(
      /sprints.title_key must follow sprints.title/,
    );
    await update(`UPDATE sprints SET title = 'Renamed', title_key = 'renamed' WHERE number = 1`);
    await update(`UPDATE sprints SET state = 'closed', closed_at = ?1 WHERE number = 5`, T0);
    await expect(
      update(`UPDATE sprints SET title = 'Plain', title_key = 'checkout' WHERE number = 5`),
    ).rejects.toThrow(/UNIQUE constraint failed/);
  });
});

// #571: 0028 adds the runner's pause to a table that already holds runners; both columns or neither.
describe('the 0028 runner pause', () => {
  const T0 = '2026-11-01T00:00:00.000Z';
  const RUNNER = '01M6YSNJ0000000000000M28R1';
  const UNTIL = '2026-11-01T05:00:00.000Z';

  it('leaves an existing runner unpaused, then takes a pause only as a known reason with a UTC time', async () => {
    const db = env.MIGRATION_DB_0028;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0028'),
    );
    await db
      .prepare(
        `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
         VALUES (?1, ?2, 'mac', ?3, 'user', '0.1.0', ?4)`,
      )
      .bind(RUNNER, OWNER_ACCOUNT_ID, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), T0)
      .run();

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const read = () =>
      db
        .prepare(`SELECT paused_until, pause_reason FROM runners WHERE id = ?1`)
        .bind(RUNNER)
        .first<{ paused_until: string | null; pause_reason: string | null }>();
    expect(await read()).toEqual({ paused_until: null, pause_reason: null });

    const write = (until: string | null, reason: string | null) =>
      db
        .prepare(`UPDATE runners SET paused_until = ?2, pause_reason = ?3 WHERE id = ?1`)
        .bind(RUNNER, until, reason)
        .run();
    for (const reason of ['usage-limit', 'rate-limit', 'manual']) {
      await write(UNTIL, reason);
      expect(await read()).toEqual({ paused_until: UNTIL, pause_reason: reason });
    }
    await write(null, null);
    await expect(write(UNTIL, null)).rejects.toThrow(/CHECK constraint failed/);
    await expect(write(null, 'manual')).rejects.toThrow(/CHECK constraint failed/);
    await expect(write(UNTIL, 'spend-cap')).rejects.toThrow(/CHECK constraint failed/);
    await expect(write('2026-11-01 05:00:00', 'manual')).rejects.toThrow(/CHECK constraint failed/);
    await expect(write('soon', 'manual')).rejects.toThrow(/CHECK constraint failed/);
    expect(await read()).toEqual({ paused_until: null, pause_reason: null });
  });
});

// #668: 0031 adds the project's dispatch (existing rows stay `pull`), the job's dispatch time, and one job per Actions
// run: a unique index on `actions_run_id` and a trigger that keeps it once set.
describe('the 0031 Actions dispatch', () => {
  const T0 = '2026-11-01T00:00:00.000Z';
  const JOB = '01M6YSNJ0000000000000M31J1';
  const OTHER = '01M6YSNJ0000000000000M31J2';

  it('keeps existing projects on pull, takes only pull|actions, one run per job, and the run once set', async () => {
    const db = env.MIGRATION_DB_0031;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0031'),
    );
    await db
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m31', 'acme/m31', 'm31', 0, ?1)`,
      )
      .bind(T0)
      .run();
    const insertJob = (id: string) =>
      db
        .prepare(
          `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, created_at, dispatch)
           VALUES (?1, ?2, 'm31', 'slot-dev', 'developer', 'owner', ?3, 'actions')`,
        )
        .bind(id, OWNER_ACCOUNT_ID, T0)
        .run();
    await insertJob(JOB);

    // Through 0031 only: 0032 (#687) refuses an Actions job of a subscription project, which every project here is.
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0032'),
    );

    const project = () =>
      db.prepare(`SELECT dispatch FROM projects WHERE slug = 'm31'`).first<{ dispatch: string }>();
    expect(await project()).toEqual({ dispatch: 'pull' });
    const setDispatch = (value: string) =>
      db.prepare(`UPDATE projects SET dispatch = ?1 WHERE slug = 'm31'`).bind(value).run();
    await setDispatch('actions');
    expect(await project()).toEqual({ dispatch: 'actions' });
    await expect(setDispatch('hosted')).rejects.toThrow(/CHECK constraint failed/);

    const setDispatchedAt = (value: string | null) =>
      db.prepare(`UPDATE jobs SET dispatched_at = ?2 WHERE id = ?1`).bind(JOB, value).run();
    expect(await db.prepare(`SELECT dispatched_at FROM jobs WHERE id = ?1`).bind(JOB).first()).toEqual({
      dispatched_at: null,
    });
    await setDispatchedAt(T0);
    await expect(setDispatchedAt('2026-11-01 00:00:00')).rejects.toThrow(/CHECK constraint failed/);

    const setRun = (id: string, run: string | null) =>
      db.prepare(`UPDATE jobs SET actions_run_id = ?2 WHERE id = ?1`).bind(id, run).run();
    await setRun(JOB, '7100000001');
    await insertJob(OTHER);
    await expect(setRun(OTHER, '7100000001')).rejects.toThrow(
      /UNIQUE constraint failed: jobs.actions_run_id/,
    );
    await setRun(OTHER, '7100000002');
    await expect(setRun(JOB, '7100000003')).rejects.toThrow(/a job keeps its Actions run/);
    await expect(setRun(JOB, null)).rejects.toThrow(/a job keeps its Actions run/);
    // Writing the same run again is no change.
    await setRun(JOB, '7100000001');
  });
});

// #1039 (#633 slice 1a): 0045 replaces the kind CHECK of `jobs` with the `job_kinds` lookup by rebuilding the table,
// and gives `team_state` the run lock. The rebuild keeps every row, reference, index and trigger.
describe('the 0045 job kinds and jobs rebuild', () => {
  const T0 = '2026-11-01T00:00:00.000Z';
  const LEASE = '2026-11-01T01:00:00.000Z';
  const RUNNER = '01M6YSNJ000000000000045R01';
  const RUN = '01M6YSNJ000000000000045RN1';
  const job = (n: number) => `01M6YSNJ00000000000045J${String(n).padStart(3, '0')}`;
  const token = (c: string) => c.repeat(64);
  const JOB_SCHEMA = [
    'index.jobs_account_live',
    'index.jobs_actions_run',
    'index.jobs_dedupe_live',
    'index.jobs_project',
    // 0061 (#1131): the run's jobs by `payload.run`.
    'index.jobs_project_payload_run',
    'index.jobs_queue',
    'index.jobs_review_target',
    'index.jobs_runner',
    'index.jobs_runner_finished',
    'index.jobs_stop',
    'index.jobs_token',
    'trigger.jobs_account_is_projects',
    'trigger.jobs_actions_run_kept',
    'trigger.jobs_final_state_kept',
    'trigger.jobs_identity_kept',
    'trigger.jobs_never_replaced',
    'trigger.jobs_subscription_never_dispatched',
  ];
  const schemaOf = async (db: D1Database) =>
    (
      await db
        .prepare(
          `SELECT type || '.' || name AS entry FROM sqlite_master
           WHERE tbl_name = 'jobs' AND type IN ('index', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY 1`,
        )
        .all<{ entry: string }>()
    ).results.map((row) => row.entry);
  const insertJob = (db: D1Database, id: string, kind: string, parent: string | null = null) =>
    db
      .prepare(
        `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, created_at, parent_job_id)
         VALUES (?1, ?2, 'm45', ?3, 'dev', 'owner', ?4, ?5)`,
      )
      .bind(id, OWNER_ACCOUNT_ID, kind, T0, parent)
      .run();

  it("leaves the indexes (0045's seven, 0061's run index, 0074's finish index, 0075's stop index, 0081's review index) and six triggers of jobs on a fresh database, and the kinds as one lookup", async () => {
    expect(await schemaOf(env.DB)).toEqual(JOB_SCHEMA);
    const { results } = await env.DB.prepare('SELECT kind FROM job_kinds ORDER BY kind').all<{
      kind: string;
    }>();
    expect(results.map((row) => row.kind)).toEqual([...JOB_KINDS].sort());
    expect(
      (await env.DB.prepare(`SELECT "table", "from" FROM pragma_foreign_key_list('jobs') ORDER BY 2`).all())
        .results,
    ).toEqual([
      { table: 'accounts', from: 'account_id' },
      { table: 'job_kinds', from: 'kind' },
      { table: 'jobs', from: 'parent_job_id' },
      { table: 'projects', from: 'project_slug' },
      { table: 'runners', from: 'runner_id' },
      { table: 'account_stops', from: 'stop_id' },
    ]);
  });

  it('keep every push token row, index and guard through the 0079 rebuild, and admit an unknown outcome', async () => {
    const db = env.MIGRATION_DB_0079;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0079'),
    );
    await db.batch([
      db
        .prepare(
          `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id)
           VALUES ('m45', 'acme/m45', 'm45', 0, ?1, ?2)`,
        )
        .bind(T0, OWNER_ACCOUNT_ID),
      db
        .prepare(
          `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
           VALUES (?1, ?2, 'mac', '{"kty":"OKP","crv":"Ed25519","x":"abc"}', 'user', '0.1.0', ?3)`,
        )
        .bind(RUNNER, OWNER_ACCOUNT_ID, T0),
    ]);
    await insertJob(db, job(1), 'task');
    await db
      .prepare(
        `INSERT INTO job_push_branches (job_id, account_id, project_slug, repo_id, item_number, kind, base, branch, created_at)
         VALUES (?1, ?2, 'm45', 79, 1, 'new', 'dev', 'feature/1-job', ?3)`,
      )
      .bind(job(1), OWNER_ACCOUNT_ID, T0)
      .run();
    const insertToken = (id: string) =>
      db
        .prepare(
          `INSERT INTO job_push_tokens (id, job_id, account_id, runner_id, installation_id, repo_id, branch, expected_head,
             requested_at, expires_at) VALUES (?1, ?2, ?3, ?4, 1, 79, 'feature/1-job', 'absent', ?5, ?5)`,
        )
        .bind(id, job(1), OWNER_ACCOUNT_ID, RUNNER, T0)
        .run();
    const update = (id: string, set: string) =>
      db.prepare(`UPDATE job_push_tokens SET ${set} WHERE id = ?1`).bind(id).run();
    for (const n of [2, 3, 4, 5, 6, 7]) {
      await insertToken(job(n));
    }
    await update(job(2), `status = 'issued'`);
    await update(
      job(2),
      `outcome = 'pushed', pushed_sha = '${'c'.repeat(40)}', revoked = 1, settled_at = '${T0}'`,
    );
    await update(job(3), `status = 'withheld', failure = 'internal', settled_at = '${T0}'`);
    await update(job(4), `status = 'issued'`);
    for (const [n, outcome, revoked] of [
      [6, 'refused', 1],
      [7, 'unused', 0],
    ] as const) {
      await update(job(n), `status = 'issued'`);
      await update(job(n), `outcome = '${outcome}', revoked = ${String(revoked)}, settled_at = '${T0}'`);
    }
    const unknown = `outcome = 'unknown', revoked = 0, settled_at = '${T0}'`;
    await expect(update(job(4), unknown)).rejects.toThrow(/CHECK/);
    const rows = () => db.prepare('SELECT * FROM job_push_tokens ORDER BY id').all();
    const guards = () =>
      db
        .prepare(
          `SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'job_push_tokens' AND type IN ('index', 'trigger')
           ORDER BY type, name`,
        )
        .all();
    const rowsBefore = await rows();
    const guardsBefore = await guards();

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(rowsBefore.results).toHaveLength(6);
    expect((await rows()).results).toEqual(rowsBefore.results);
    expect((await guards()).results).toEqual(guardsBefore.results);
    await expect(update(job(4), unknown.replace('revoked = 0', 'revoked = 1'))).rejects.toThrow(/CHECK/);
    await update(job(4), unknown);
    await expect(update(job(4), `revoked = 1`)).rejects.toThrow(/only moves forward/);
  });

  it('0080 keeps every verdict, two of one job included, without a base, then takes one per job', async () => {
    const db = env.MIGRATION_DB_0080;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0080'),
    );
    const KEY = 1;
    await db.batch([
      db
        .prepare(
          `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id)
           VALUES ('m45', 'acme/m45', 'm45', 0, ?1, ?2)`,
        )
        .bind(T0, OWNER_ACCOUNT_ID),
      db
        .prepare(
          `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
           VALUES (?1, ?2, 'mac', '{"kty":"OKP","crv":"Ed25519","x":"abc"}', 'user', '0.1.0', ?3)`,
        )
        .bind(RUNNER, OWNER_ACCOUNT_ID, T0),
      db
        .prepare(
          `INSERT INTO role_keys (id, runner_id, role, public_key_jwk, created_at)
           VALUES (?1, ?2, 'qa', '{"kty":"OKP","crv":"Ed25519","x":"abc"}', ?3)`,
        )
        .bind(KEY, RUNNER, T0),
      db
        .prepare(
          `INSERT INTO pull_requests (id, project_slug, external_id, number, title, head_ref, head_sha, base_ref, state,
             url, updated_at, synced_at)
           VALUES (1, 'm45', '5', 5, 't', 'feature/x', ?1, 'dev', 'open', 'https://github.com/acme/m45/pull/5', ?2, ?2)`,
        )
        .bind('a'.repeat(40), T0),
    ]);
    for (const n of [1, 2]) {
      await insertJob(db, job(n), 'review');
    }
    const insertVerdict = (n: number, jobId: string, base?: string) =>
      db
        .prepare(
          `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
             body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at,
             created_at${base === undefined ? '' : ', base_ref'})
           VALUES (?1, ?2, 'm45', 1, 5, ?3, 'qa', 'approved', '', ?4, ?5, ?6, ?7, '{}', ?8, ?9, 'x', ?10,
             ?10${base === undefined ? '' : `, '${base}'`})`,
        )
        .bind(
          job(n),
          OWNER_ACCOUNT_ID,
          'a'.repeat(40),
          'c'.repeat(64),
          jobId,
          RUNNER,
          KEY,
          'A'.repeat(86),
          String(n).padStart(22, 'n'),
          T0,
        )
        .run();
    await insertVerdict(11, job(1));
    await insertVerdict(12, job(1));

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const { results } = await db.prepare('SELECT id, job_id, base_ref FROM verdicts ORDER BY id').all();
    expect(results).toEqual([
      { id: job(11), job_id: job(1), base_ref: null },
      { id: job(12), job_id: job(1), base_ref: null },
    ]);
    await insertVerdict(13, job(2), 'dev');
    await expect(insertVerdict(14, job(2), 'dev')).rejects.toThrow(/gives one verdict/);
    await expect(
      db.prepare(`UPDATE verdicts SET base_ref = 'dev' WHERE id = ?1`).bind(job(11)).run(),
    ).rejects.toThrow(/append-only/);
  });

  it('keeps every job, event and lineage through the rebuild, then refuses an unknown kind', async () => {
    const db = env.MIGRATION_DB_0045;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0045'),
    );
    const before = await schemaOf(db);
    await db
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m45', 'acme/m45', 'm45', 0, ?1)`,
      )
      .bind(T0)
      .run();
    await db
      .prepare(
        `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
         VALUES (?1, ?2, 'mac', '{"kty":"OKP","crv":"Ed25519","x":"abc"}', 'user', '0.1.0', ?3)`,
      )
      .bind(RUNNER, OWNER_ACCOUNT_ID, T0)
      .run();
    // A live job of each live state, a finished one with every later column set, and a parent/child/grandchild chain.
    const live = (id: string, kind: string, state: string, hash: string, dedupe: string) =>
      db
        .prepare(
          `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, created_at, state, runner_id,
             lease_until, token_hash, dedupe_key, claimed_at, team_config_revision)
           VALUES (?1, ?2, 'm45', ?3, 'orchestrator', 'owner', ?4, ?5, ?6, ?7, ?8, ?9, ?4, 2)`,
        )
        .bind(id, OWNER_ACCOUNT_ID, kind, T0, state, RUNNER, LEASE, hash, dedupe)
        .run();
    await live(job(1), 'slot-dev', 'claimed', token('a'), 'm45:slot-dev');
    await live(job(2), 'slot-qa', 'running', token('b'), 'm45:slot-qa');
    await db
      .prepare(
        `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, created_at, state, payload,
           finished_at, result, actions_run_id, dispatched_at, reserved_usd, cost_usd, attempt, max_minutes)
         VALUES (?1, ?2, 'm45', 'burn', 'orchestrator', 'owner', ?3, 'finished', '{"items":[3]}', ?3, '{"ok":true}',
           '7100000045', ?3, 2.5, 1.25, 1, 60)`,
      )
      .bind(job(3), OWNER_ACCOUNT_ID, T0)
      .run();
    await insertJob(db, job(4), 'review', job(2));
    await insertJob(db, job(5), 'review', job(4));
    await insertJob(db, job(6), 'digest');
    await db
      .prepare(
        `INSERT INTO job_events (job_id, seq, at, level, kind, payload) VALUES
           (?1, 1, ?3, 'info', 'started', '{}'), (?1, 2, ?3, 'info', 'log', '{"line":"x"}'),
           (?2, 1, ?3, 'info', 'finished', '{}')`,
      )
      .bind(job(2), job(3), T0)
      .run();
    await db
      .prepare(`INSERT INTO team_state (project_slug, failed_streak, updated_at) VALUES ('m45', 1, ?1)`)
      .bind(T0)
      .run();
    await expect(insertJob(db, job(7), 'orchestrate')).rejects.toThrow(/CHECK constraint failed/);
    const jobsBefore = await db.prepare('SELECT * FROM jobs ORDER BY id').all();
    const eventsBefore = await db.prepare('SELECT * FROM job_events ORDER BY id').all();

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    // 0063, 0074 and 0075 (applied here too) add empty columns to every row and change nothing else.
    expect((await db.prepare('SELECT * FROM jobs ORDER BY id').all()).results).toEqual(
      jobsBefore.results.map((row) => ({
        ...row,
        watch: null,
        limit_share: null,
        stop_id: null,
        stop_confirmed_at: null,
      })),
    );
    expect((await db.prepare('SELECT * FROM job_events ORDER BY id').all()).results).toEqual(
      eventsBefore.results,
    );
    // The rebuild keeps every index and trigger it found; 0061, 0074 and 0075 (applied here too) add one each after it.
    expect(await schemaOf(db)).toEqual(
      [
        ...before,
        'index.jobs_project_payload_run',
        'index.jobs_review_target',
        'index.jobs_runner_finished',
        'index.jobs_stop',
      ].sort(),
    );
    expect(await schemaOf(db)).toEqual(JOB_SCHEMA);
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
    // `job_events` still points at `jobs`, not at a name the rebuild used on the way.
    expect(
      (await db.prepare(`SELECT "table" FROM pragma_foreign_key_list('job_events')`).all()).results,
    ).toEqual([{ table: 'jobs' }]);

    await insertJob(db, job(7), 'orchestrate');
    await insertJob(db, job(8), 'task', job(7));
    await expect(insertJob(db, job(9), 'smoke')).rejects.toThrow(/FOREIGN KEY constraint failed/);
    await expect(db.prepare(`DELETE FROM job_kinds WHERE kind = 'review'`).run()).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(insertJob(db, job(10), 'task', job(0))).rejects.toThrow(/FOREIGN KEY constraint failed/);
    await expect(
      db
        .prepare(
          `INSERT INTO job_events (job_id, seq, at, level, kind) VALUES ('nope', 1, ?1, 'info', 'log')`,
        )
        .bind(T0)
        .run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);

    // The recreated guards and indexes bind as before.
    await expect(
      db.prepare(`UPDATE jobs SET kind = 'task' WHERE id = ?1`).bind(job(6)).run(),
    ).rejects.toThrow(/jobs keep their identity/);
    await expect(
      db.prepare(`UPDATE jobs SET state = 'queued' WHERE id = ?1`).bind(job(3)).run(),
    ).rejects.toThrow(/a finished job stays finished/);
    await expect(
      db.prepare(`UPDATE jobs SET actions_run_id = '7100000099' WHERE id = ?1`).bind(job(3)).run(),
    ).rejects.toThrow(/a job keeps its Actions run/);
    await expect(insertJob(db, job(1), 'digest')).rejects.toThrow(/jobs are never replaced/);
    await expect(
      db
        .prepare(
          `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, created_at, dispatch)
           VALUES (?1, ?2, 'm45', 'task', 'dev', 'owner', ?3, 'actions')`,
        )
        .bind(job(11), OWNER_ACCOUNT_ID, T0)
        .run(),
    ).rejects.toThrow(/access-source-hosted/);
    await expect(
      db
        .prepare(
          `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, created_at, dedupe_key)
           VALUES (?1, ?2, 'm45', 'slot-dev', 'orchestrator', 'owner', ?3, 'm45:slot-dev')`,
        )
        .bind(job(12), OWNER_ACCOUNT_ID, T0)
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: jobs.dedupe_key/);
    // A claim-shaped write on a rebuilt row: a queued job takes a runner, a lease and a token the index keeps unique.
    const claim = (id: string, hash: string) =>
      db
        .prepare(
          `UPDATE jobs SET state = 'claimed', runner_id = ?2, lease_until = ?3, token_hash = ?4, claimed_at = ?3,
             attempt = attempt + 1 WHERE id = ?1 AND state = 'queued'`,
        )
        .bind(id, RUNNER, LEASE, hash)
        .run();
    expect((await claim(job(6), token('c'))).meta.changes).toBe(1);
    await expect(claim(job(7), token('c'))).rejects.toThrow(/UNIQUE constraint failed: jobs.token_hash/);

    // The run lock: idle by default, a ULID or nothing, and a step count that never goes negative.
    expect(
      await db
        .prepare(
          `SELECT failed_streak, orchestrate_run_id, orchestrate_steps FROM team_state WHERE project_slug = 'm45'`,
        )
        .first(),
    ).toEqual({ failed_streak: 1, orchestrate_run_id: null, orchestrate_steps: 0 });
    const setRun = (run: string | null, steps = 0) =>
      db
        .prepare(
          `UPDATE team_state SET orchestrate_run_id = ?1, orchestrate_steps = ?2 WHERE project_slug = 'm45'`,
        )
        .bind(run, steps)
        .run();
    await setRun(RUN, 1);
    await setRun(null);
    for (const bad of ['not-a-ulid', RUN.toLowerCase(), `${RUN}0`, RUN.replace('RN1', 'RU1')]) {
      await expect(setRun(bad)).rejects.toThrow(/CHECK constraint failed/);
    }
    await expect(setRun(RUN, -1)).rejects.toThrow(/CHECK constraint failed/);
  });
});

// #799: 0048 fills `projects.created_by` and `runners.enrolled_by` on rows from before 0036 where the owner is known —
// the row's audit names a present owner, or the account has one owner — and leaves every ambiguous row NULL.
describe('the 0048 creator and enroller backfill', () => {
  const T0 = '2026-11-01T00:00:00.000Z';
  // One owner; two owners and a member; one owner whose audit names a former owner.
  const SOLE = '01M6YSNJ0000000000000M48A1';
  const MULTI = '01M6YSNJ0000000000000M48A2';
  const LEFT = '01M6YSNJ0000000000000M48A3';
  const SOLE_OWNER = '01M6YSNJ0000000000000M48S1';
  const OWNER_A = '01M6YSNJ0000000000000M48S2';
  const OWNER_B = '01M6YSNJ0000000000000M48S3';
  const MEMBER = '01M6YSNJ0000000000000M48S4';
  const LEFT_OWNER = '01M6YSNJ0000000000000M48S5';
  const FORMER_OWNER = '01M6YSNJ0000000000000M48S6';
  const runnerId = (n: number) => `01M6YSNJ0000000000000M48R${n}`;
  const KEY = JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) });

  async function seed(db: D1Database): Promise<void> {
    const statements: D1PreparedStatement[] = [];
    for (const [id, slug] of [
      [SOLE, 'm48-sole'],
      [MULTI, 'm48-multi'],
      [LEFT, 'm48-left'],
    ] as const) {
      statements.push(
        db
          .prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, ?2, ?2, ?3)`)
          .bind(id, slug, T0),
      );
    }
    [SOLE_OWNER, OWNER_A, OWNER_B, MEMBER, LEFT_OWNER, FORMER_OWNER].forEach((id, index) => {
      statements.push(
        db
          .prepare(
            `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at) VALUES (?1, 'github', ?2, ?3, ?4, ?4)`,
          )
          .bind(id, String(48_000 + index), `m48-user-${index}`, T0),
      );
    });
    for (const [account, user, role] of [
      [SOLE, SOLE_OWNER, 'owner'],
      [MULTI, OWNER_A, 'owner'],
      [MULTI, OWNER_B, 'owner'],
      [MULTI, MEMBER, 'member'],
      [LEFT, LEFT_OWNER, 'owner'],
    ] as const) {
      statements.push(
        db
          .prepare(
            `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, ?3, ?4)`,
          )
          .bind(account, user, role, T0),
      );
    }
    const project = (slug: string, account: string, createdBy: string | null = null) =>
      db
        .prepare(
          `INSERT INTO projects (slug, repo, display_name, added_at, account_id, created_by) VALUES (?1, ?2, ?1, ?3, ?4, ?5)`,
        )
        .bind(slug, `acme/${slug}`, T0, account, createdBy);
    const runner = (id: string, account: string, allowed: readonly string[], hosted = false) =>
      db
        .prepare(
          `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, allowed_projects, version, enrolled_at, hosted)
           VALUES (?1, ?2, 'mac', ?3, 'user', ?4, '0.1.0', ?5, ?6)`,
        )
        .bind(id, account, KEY, JSON.stringify(allowed), T0, hosted ? 1 : 0);
    const audit = (
      account: string,
      actorKind: string,
      actor: string,
      kind: string,
      target: string,
      details: Readonly<Record<string, unknown>> = {},
    ) =>
      db
        .prepare(
          `INSERT INTO audit_events (account_id, at, actor_kind, actor, kind, target, details) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        )
        .bind(account, T0, actorKind, actor, kind, target, JSON.stringify(details));
    statements.push(
      // One owner, no audit row: theirs.
      project('m48-sole', SOLE),
      runner(runnerId(1), SOLE, ['m48-sole']),
      // Two owners: the audit decides; a member's audit row or none leaves it empty; a recorded creator stays.
      project('m48-by-b', MULTI),
      audit(MULTI, 'user', OWNER_B, 'project.created', 'm48-by-b'),
      project('m48-unknown', MULTI),
      project('m48-by-member', MULTI),
      audit(MULTI, 'user', MEMBER, 'project.created', 'm48-by-member'),
      project('m48-recorded', MULTI, OWNER_A),
      // Enrolled by A from a code with one project; B added `m48-by-b` later (the pre-0036 `runner.updated`).
      runner(runnerId(2), MULTI, ['m48-unknown', 'm48-by-b']),
      audit(MULTI, 'runner', runnerId(2), 'runner.enrolled', runnerId(2), {
        createdBy: OWNER_A,
        allowedProjects: ['m48-unknown'],
      }),
      audit(MULTI, 'user', OWNER_B, 'runner.updated', runnerId(2), {
        allowedProjects: ['m48-unknown', 'm48-by-b'],
        before: ['m48-unknown'],
      }),
      runner(runnerId(3), MULTI, []),
      // A hosted identity has no enroller by design, whatever the audit says.
      runner(runnerId(4), MULTI, [], true),
      audit(MULTI, 'runner', runnerId(4), 'runner.enrolled', runnerId(4), { createdBy: OWNER_A }),
      // One owner now, but the audit names one who left: the evidence wins over the sole-owner rule.
      project('m48-left', LEFT),
      audit(LEFT, 'user', FORMER_OWNER, 'project.created', 'm48-left'),
      // The Access owner before the link: kept as `access-owner`, which 0042/0044 hand over at the link.
      project('m48-access', OWNER_ACCOUNT_ID),
      audit(OWNER_ACCOUNT_ID, 'user', 'access-owner', 'project.created', 'm48-access'),
    );
    await db.batch(statements);
  }

  const creators = async (db: D1Database) =>
    (
      await db
        .prepare(`SELECT slug, created_by FROM projects WHERE slug GLOB 'm48-*' ORDER BY slug`)
        .all<{ slug: string; created_by: string | null }>()
    ).results;
  const enrollers = async (db: D1Database) =>
    (
      await db
        .prepare(`SELECT id, enrolled_by, non_enroller_projects FROM runners ORDER BY id`)
        .all<{ id: string; enrolled_by: string | null; non_enroller_projects: string }>()
    ).results;
  const backfillAudit = async (db: D1Database) =>
    (
      await db
        .prepare(
          `SELECT account_id, actor_kind, actor, target, details FROM audit_events
           WHERE kind = 'account.attribution-backfilled' ORDER BY id`,
        )
        .all<{ account_id: string; actor_kind: string; actor: string; target: string; details: string }>()
    ).results.map((row) => ({ ...row, details: JSON.parse(row.details) as unknown }));
  const backfilled = (
    accountId: string,
    projectsByAudit: number,
    projectsBySoleOwner: number,
    runnersByAudit: number,
    runnersBySoleOwner: number,
  ) => ({
    account_id: accountId,
    actor_kind: 'system',
    actor: 'migration',
    target: accountId,
    details: { projectsByAudit, projectsBySoleOwner, runnersByAudit, runnersBySoleOwner },
  });

  it('fills only unambiguous rows, the audit first, audits each account once, and a second run changes nothing', async () => {
    const db = env.MIGRATION_DB_0048;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0048'),
    );
    await seed(db);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(await creators(db)).toEqual([
      { slug: 'm48-access', created_by: 'access-owner' },
      { slug: 'm48-by-b', created_by: OWNER_B },
      { slug: 'm48-by-member', created_by: null },
      { slug: 'm48-left', created_by: null },
      { slug: 'm48-recorded', created_by: OWNER_A },
      { slug: 'm48-sole', created_by: SOLE_OWNER },
      { slug: 'm48-unknown', created_by: null },
    ]);
    expect(await enrollers(db)).toEqual([
      { id: runnerId(1), enrolled_by: SOLE_OWNER, non_enroller_projects: '[]' },
      // B's addition is not the enroller's, so D3 judges it as 0046 does for later runners.
      { id: runnerId(2), enrolled_by: OWNER_A, non_enroller_projects: '["m48-by-b"]' },
      { id: runnerId(3), enrolled_by: null, non_enroller_projects: '[]' },
      { id: runnerId(4), enrolled_by: null, non_enroller_projects: '[]' },
    ]);
    const audited = [
      backfilled(OWNER_ACCOUNT_ID, 1, 0, 0, 0),
      backfilled(SOLE, 0, 1, 0, 1),
      backfilled(MULTI, 1, 0, 1, 0),
    ];
    expect(await backfillAudit(db)).toEqual(audited);
    expect(
      await db.prepare(`SELECT name FROM sqlite_master WHERE name = 'attribution_backfill_0048'`).first(),
    ).toBeNull();

    const queries =
      env.TEST_MIGRATIONS.find((migration) => migration.name.startsWith('0048_'))?.queries ?? [];
    expect(queries.length).toBeGreaterThan(0);
    const before = { creators: await creators(db), enrollers: await enrollers(db) };
    for (const query of queries) {
      await db.prepare(query).run();
    }
    expect({ creators: await creators(db), enrollers: await enrollers(db) }).toEqual(before);
    expect(await backfillAudit(db)).toEqual(audited);
  });
});

// #793: 0050 gives every existing device the owner's user (the row 0018 seeded, when it exists) and the default
// language, and leaves a device user-less where there is no such row rather than name a user that is not there.
describe('the 0050 push device backfill', () => {
  const T0 = '2026-11-01T00:00:00.000Z';
  const device = (db: D1Database, n: number) =>
    db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, created_at, last_success_at, failures)
         VALUES (?1, 'k', 'a', 'agent', ?2, NULL, 2)`,
      )
      .bind(`https://fcm.googleapis.com/fcm/send/m50-${String(n)}`, T0);
  const devices = async (db: D1Database) =>
    (
      await db
        .prepare(`SELECT endpoint, user_id, language, failures FROM push_subscriptions ORDER BY endpoint`)
        .all<{ endpoint: string; user_id: string | null; language: string; failures: number }>()
    ).results;

  it('attaches every device to the seeded owner user and keeps the rest of the row', async () => {
    const db = env.MIGRATION_DB_0050;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0050'),
    );
    await db.batch([
      db
        .prepare(
          `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
           VALUES (?1, 'github', '50', 'owner', ?2, ?2)`,
        )
        .bind(OWNER_USER_ID, T0),
      device(db, 1),
      device(db, 2),
    ]);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(await devices(db)).toEqual([
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/m50-1',
        user_id: OWNER_USER_ID,
        language: 'ru',
        failures: 2,
      },
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/m50-2',
        user_id: OWNER_USER_ID,
        language: 'ru',
        failures: 2,
      },
    ]);
    expect(
      await db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'push_subscriptions_user'`)
        .first(),
    ).not.toBeNull();
  });

  it('leaves the devices user-less when 0018 seeded no owner user', async () => {
    const db = env.MIGRATION_DB_0050_NO_OWNER;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0050'),
    );
    await device(db, 1).run();

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(await devices(db)).toEqual([
      { endpoint: 'https://fcm.googleapis.com/fcm/send/m50-1', user_id: null, language: 'ru', failures: 2 },
    ]);
  });
});

// #1559: 0078 rebuilds two tables to widen their CHECKs; nothing else about them may change.
describe('the 0078 notices and schedules rebuild', () => {
  const T0 = '2026-12-20T10:00:00.000Z';
  const NOTICE = '01M6YSNJ00000000000078N001';
  const schemaOf = async (db: D1Database) =>
    (
      await db
        .prepare(
          `SELECT name, sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL
             AND tbl_name IN ('account_notices', 'account_notice_reads', 'schedules') ORDER BY name`,
        )
        .all<{ name: string; sql: string }>()
    ).results.map((row) => ({ name: row.name, sql: row.sql.replace(/\s+/g, ' ') }));
  const rowsOf = async (db: D1Database) =>
    Promise.all(
      ['account_notices', 'account_notice_reads', 'schedules'].map(
        async (table) => (await db.prepare(`SELECT * FROM ${table}`).all()).results,
      ),
    );

  it('keeps every row, read mark, index and trigger, then takes the new kind and outcome', async () => {
    const db = env.MIGRATION_DB_0078;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0078'),
    );
    await db.batch([
      db
        .prepare(
          `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
           VALUES (?1, 'github', '78', 'owner', ?2, ?2)`,
        )
        .bind(OWNER_USER_ID, T0),
      db
        .prepare(
          `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)`,
        )
        .bind(OWNER_ACCOUNT_ID, OWNER_USER_ID, T0),
      db
        .prepare(
          `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m78', 'acme/m78', 'm78', 0, ?1)`,
        )
        .bind(T0),
      db
        .prepare(
          `INSERT INTO account_notices (id, account_id, kind, dedupe_key, payload, created_at)
           VALUES (?1, ?2, 'runner.scope_serving', 'created:m78', ?3, ?4)`,
        )
        .bind(NOTICE, OWNER_ACCOUNT_ID, '{"projectSlug":"m78","trigger":"created","runnerCount":1}', T0),
      db
        .prepare(`INSERT INTO account_notice_reads (notice_id, user_id, read_at) VALUES (?1, ?2, ?3)`)
        .bind(NOTICE, OWNER_USER_ID, T0),
      db
        .prepare(
          `INSERT INTO schedules (project_slug, account_id, enabled, timezone, entries, accepted_risk_at, updated_at,
             updated_by, last_slot_at, last_fired_at, last_outcome)
           VALUES ('m78', ?1, 1, 'Europe/Warsaw', '[{"days":["mon"],"time":"23:15"}]', ?2, ?2, 'owner', ?2, ?2, 'late')`,
        )
        .bind(OWNER_ACCOUNT_ID, T0),
    ]);
    const before = { schema: await schemaOf(db), rows: await rowsOf(db) };
    expect(before.rows.map((rows) => rows.length)).toEqual([1, 1, 1]);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect({ schema: await schemaOf(db), rows: await rowsOf(db) }).toEqual(before);
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
    const notice = (id: string, key: string, payload: string) =>
      db
        .prepare(
          `INSERT INTO account_notices (id, account_id, kind, dedupe_key, payload, created_at)
           VALUES (?1, ?2, 'account.stop', ?3, ?4, ?5)`,
        )
        .bind(id, OWNER_ACCOUNT_ID, key, payload, T0)
        .run();
    await notice('01M6YSNJ00000000000078N002', 'stopped:s1', '{"trigger":"stopped"}');
    await expect(notice('01M6YSNJ00000000000078N003', 'stopped:s2', '{"trigger":"created"}')).rejects.toThrow(
      /CHECK/,
    );
    await expect(notice('01M6YSNJ00000000000078N004', 'stopped:s3', '{}')).rejects.toThrow(/CHECK/);
    const outcome = (value: string) =>
      db.prepare(`UPDATE schedules SET last_outcome = ?1 WHERE project_slug = 'm78'`).bind(value).run();
    await outcome('account-stopped');
    // #1734: 0086 rebuilds the schedules once more, so the comparison above covers it too.
    await outcome('kind-not-run');
    await expect(outcome('stopped')).rejects.toThrow(/CHECK/);
  });
});

// #1612: 0083 rebuilds the notices as 0078 did, to widen the kind's CHECK only.
describe('the 0083 notices rebuild', () => {
  const T0 = '2026-12-27T10:00:00.000Z';

  it('keeps every row, read mark, index and trigger, then takes the new kind', async () => {
    const db = env.MIGRATION_DB_0083;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0083'),
    );
    const insert = (id: string, kind: string, key: string, payload: string) =>
      db
        .prepare(
          `INSERT INTO account_notices (id, account_id, kind, dedupe_key, payload, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        )
        .bind(id, OWNER_ACCOUNT_ID, kind, key, payload, T0)
        .run();
    await db
      .prepare(
        `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
         VALUES (?1, 'github', '83', 'owner', ?2, ?2)`,
      )
      .bind(OWNER_USER_ID, T0)
      .run();
    await db
      .prepare(
        `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)`,
      )
      .bind(OWNER_ACCOUNT_ID, OWNER_USER_ID, T0)
      .run();
    await insert('01M6YSNJ00000000000083N001', 'account.stop', 'stopped:s1', '{"trigger":"stopped"}');
    await db
      .prepare(`INSERT INTO account_notice_reads (notice_id, user_id, read_at) VALUES (?1, ?2, ?3)`)
      .bind('01M6YSNJ00000000000083N001', OWNER_USER_ID, T0)
      .run();
    const stateOf = async () => ({
      schema: (
        await db
          .prepare(
            `SELECT name, sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL
               AND tbl_name IN ('account_notices', 'account_notice_reads') ORDER BY name`,
          )
          .all<{ name: string; sql: string }>()
      ).results.map((row) => ({ name: row.name, sql: row.sql.replace(/\s+/g, ' ') })),
      notices: (await db.prepare('SELECT * FROM account_notices').all()).results,
      reads: (await db.prepare('SELECT * FROM account_notice_reads').all()).results,
    });
    const before = await stateOf();
    expect([before.notices.length, before.reads.length]).toEqual([1, 1]);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(await stateOf()).toEqual(before);
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
    const refused = (id: string, key: string, payload: string) =>
      insert(id, 'runner.repository_refused', key, payload);
    await refused(
      '01M6YSNJ00000000000083N002',
      'repository-changed:m83:2026-12-27',
      '{"projectSlug":"m83","trigger":"repository-changed"}',
    );
    for (const payload of [
      '{"projectSlug":"m83","trigger":"created"}',
      '{"trigger":"repository-changed"}',
      '{}',
    ]) {
      await expect(refused('01M6YSNJ00000000000083N003', 'k:1', payload)).rejects.toThrow(/CHECK/);
    }
  });
});

// #456: 0029 gives every item its queue rank (number × 1024, so today's order stays) and rebuilds item_events for the
// `reordered` kind, keeping every row, index and trigger.
describe('the 0029 item rank', () => {
  const T0 = '2026-11-01T00:00:00.000Z';

  it('backfills number × 1024 so the order is unchanged, indexes it, and keeps the events through the rebuild', async () => {
    const db = env.MIGRATION_DB_0029;
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0029'),
    );
    await db
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m29', 'a/m29', 'm29', 0, ?1)`,
      )
      .bind(T0)
      .run();
    // A copy of what a project holds: numbers out of insertion order, a closed item, two lanes.
    for (const [number, status, closedAt] of [
      [310, 'approved', null],
      [7, 'approved', null],
      [412, 'in-progress', null],
      [9, 'done', T0],
      [311, 'approved', null],
    ] as const) {
      await db
        .prepare(
          `INSERT INTO items (project_slug, number, kind, status, title, closed_at, closed_reason, approved_at,
             created_by_kind, created_by, created_at, updated_at)
           VALUES ('m29', ?1, 'feature', ?2, 'Item', ?3, ?4, ?6, 'owner', 'owner', ?5, ?5)`,
        )
        // 0016/0017: the approval goes with a workable status only; a done item carries none here.
        .bind(number, status, closedAt, closedAt === null ? null : 'done', T0, status === 'done' ? null : T0)
        .run();
    }
    await db
      .prepare(
        `INSERT INTO item_events (id, item_id, at, actor_kind, actor, job_id, kind, before, after)
         SELECT 91, id, ?1, 'job', 'pm', 'job-1', 'pr-linked', NULL, '{"number":5,"url":"u","headRef":"b"}'
         FROM items WHERE project_slug = 'm29' AND number = 310`,
      )
      .bind(T0)
      .run();

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const byNumber = await db
      .prepare(`SELECT number, rank FROM items WHERE project_slug = 'm29' ORDER BY number`)
      .all<{ number: number; rank: number }>();
    expect(byNumber.results.map((row) => [row.number, row.rank])).toEqual([
      [7, 7 * 1024],
      [9, 9 * 1024],
      [310, 310 * 1024],
      [311, 311 * 1024],
      [412, 412 * 1024],
    ]);
    const byRank = await db
      .prepare(`SELECT number FROM items WHERE project_slug = 'm29' ORDER BY rank, number`)
      .all<{ number: number }>();
    expect(byRank.results.map((row) => row.number)).toEqual(byNumber.results.map((row) => row.number));

    // The events came through the rebuild with their ids and columns; the new kind is admitted.
    expect(await db.prepare('SELECT id, kind, after, duplicate_of FROM item_events').all()).toMatchObject({
      results: [
        { id: 91, kind: 'pr-linked', after: '{"number":5,"url":"u","headRef":"b"}', duplicate_of: null },
      ],
    });
    await db
      .prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, before, after)
         SELECT id, ?1, 'owner', 'owner', 'reordered', '{"rank":7168}', '{"rank":6144}' FROM items
         WHERE project_slug = 'm29' AND number = 7`,
      )
      .bind(T0)
      .run();
    await expect(db.prepare(`DELETE FROM item_events WHERE id = 91`).run()).rejects.toThrow(/append-only/);
    // 0025's index still refuses a second link of the same number.
    await expect(
      db
        .prepare(
          `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, after)
           SELECT id, ?1, 'job', 'dev', 'pr-linked', '{"number":5,"url":"u","headRef":"c"}' FROM items
           WHERE project_slug = 'm29' AND number = 310`,
        )
        .bind(T0)
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: index 'item_events_pr_link'/);

    const { results } = await db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger')
           AND tbl_name IN ('item_events', 'items') AND name NOT LIKE 'sqlite_%' AND name LIKE 'item%' ORDER BY name`,
      )
      .all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        'item_events_append_only_delete',
        'item_events_append_only_update',
        'item_events_duplicate_of_migration_only',
        'item_events_item',
        'item_events_never_replaced',
        'item_events_pr_link',
        'items_rank',
        'items_rank_defaulted',
      ]),
    );

    // A writer that leaves the default gets the same end-of-queue rank, never 0.
    await db
      .prepare(
        `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at,
           updated_at) VALUES ('m29', 500, 'chore', 'proposed', 'Late', 'owner', 'owner', ?1, ?1)`,
      )
      .bind(T0)
      .run();
    expect(
      await db
        .prepare(`SELECT rank FROM items WHERE project_slug = 'm29' AND number = 500`)
        .first<{ rank: number }>(),
    ).toEqual({ rank: 500 * 1024 });
  });
});

// #578: 0030 lets a rename keep title_key when only case or surrounding white space changes; a new name still needs it.
describe('the 0030 sprint rename guard', () => {
  const T0 = '2026-11-01T00:00:00.000Z';
  const STALE = /sprints.title_key must follow sprints.title/;
  const db = () => env.MIGRATION_DB_0030;
  const rename = (number: number, title: string, key?: string | null) =>
    key === undefined
      ? db().prepare(`UPDATE sprints SET title = ?1 WHERE number = ?2`).bind(title, number).run()
      : db()
          .prepare(`UPDATE sprints SET title = ?1, title_key = ?2 WHERE number = ?3`)
          .bind(title, key, number)
          .run();
  const row = (number: number) =>
    db()
      .prepare(`SELECT title, title_key FROM sprints WHERE number = ?1`)
      .bind(number)
      .first<{ title: string; title_key: string | null }>();

  beforeAll(async () => {
    await applyD1Migrations(
      db(),
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0026'),
    );
    await db()
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m30', 'a/m30', 'm30', 0, ?1)`,
      )
      .bind(T0)
      .run();
    const insert = (number: number, title: string) =>
      db()
        .prepare(
          `INSERT INTO sprints (project_slug, number, title, state, created_at) VALUES ('m30', ?1, ?2, 'open', ?3)`,
        )
        .bind(number, title, T0)
        .run();
    await insert(1, 'Sprint 1');
    await insert(2, 'Checkout');
    await insert(3, 'Спринт');
    await insert(4, 'CHECKOUT'); // 0026 leaves it unkeyed: it repeats sprint 2
    await insert(5, 'Release');
    await applyD1Migrations(db(), env.TEST_MIGRATIONS);
  });

  it('lets a case-only rename keep its key', async () => {
    await rename(1, 'sprint 1');
    expect(await row(1)).toEqual({ title: 'sprint 1', title_key: 'sprint 1' });
    expect((await row(1))?.title_key).toBe(sprintTitleKeyOf('sprint 1'));
  });

  it('lets a rename of surrounding white space keep its key', async () => {
    await rename(1, '  SPRINT 1\t');
    expect(await row(1)).toEqual({ title: '  SPRINT 1\t', title_key: 'sprint 1' });
    expect((await row(1))?.title_key).toBe(sprintTitleKeyOf('  SPRINT 1\t'));
  });

  it('lets a case-only rename in Cyrillic keep its key', async () => {
    await rename(3, 'СПРИНТ');
    expect(await row(3)).toEqual({ title: 'СПРИНТ', title_key: 'спринт' });
  });

  it('lets a row 0026 left unkeyed change case, and still never clears a key', async () => {
    await rename(4, 'checkout');
    expect(await row(4)).toEqual({ title: 'checkout', title_key: null });
    await expect(rename(2, 'Checkout', null)).rejects.toThrow(STALE);
  });

  it('refuses a new name that keeps the old key', async () => {
    await expect(rename(5, 'Release 2')).rejects.toThrow(STALE);
    await expect(rename(1, 'Sprint  1')).rejects.toThrow(STALE); // inner white space is part of the name
    expect(await row(5)).toEqual({ title: 'Release', title_key: 'release' });
  });

  it("refuses a rename onto another sprint's name, with or without its key", async () => {
    await expect(rename(5, 'checkout')).rejects.toThrow(STALE);
    await expect(rename(5, 'Checkout', sprintTitleKeyOf('Checkout'))).rejects.toThrow(
      /UNIQUE constraint failed/,
    );
    expect(await row(5)).toEqual({ title: 'Release', title_key: 'release' });
  });

  it('takes a new name written with its new key', async () => {
    await rename(5, 'Release 2', sprintTitleKeyOf('Release 2'));
    expect(await row(5)).toEqual({ title: 'Release 2', title_key: 'release 2' });
  });
});

// #457: 0017 holds direct SQL to what the Worker writes — a UTC timestamp, set only as the item enters work.
describe('items.approved_at guards (0017)', () => {
  const T0 = '2026-11-01T00:00:00.000Z';
  let number = 0;

  beforeAll(async () => {
    await env.DB.prepare(
      `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES ('m17', 'a/m17', 'm17', 0, ?1)`,
    )
      .bind(T0)
      .run();
  });

  const insert = (status: string, approvedAt: unknown) => {
    number += 1;
    const closed = status === 'done';
    return env.DB.prepare(
      `INSERT INTO items (project_slug, number, kind, status, title, closed_at, closed_reason, created_by_kind,
         created_by, created_at, updated_at, approved_at)
       VALUES ('m17', ?1, 'feature', ?2, 'Item', ?3, ?4, 'owner', 'owner', ?5, ?5, ?6)`,
    )
      .bind(number, status, closed ? T0 : null, closed ? 'done' : null, T0, approvedAt)
      .run()
      .then(() => number);
  };
  const update = (item: number, set: string, ...values: unknown[]) =>
    env.DB.prepare(`UPDATE items SET ${set} WHERE project_slug = 'm17' AND number = ?1`)
      .bind(item, ...values)
      .run();

  it.each([T0, '2026-11-01T00:00:00Z'])('accept the timestamp %s on a workable item', async (at) => {
    await expect(insert('approved', at)).resolves.toBeGreaterThan(0);
  });

  it.each([
    'yes',
    '1',
    '2026-11-01',
    '2026-11-01 00:00:00',
    '2026-11-01T00:00:00+02:00',
    '2026-02-30T00:00:00.000Z',
    '2026-11-01T25:00:00.000Z',
    '2026-11-01T00:00:00.000Zjunk',
  ])('refuse %j as an approval time, on insert and on update', async (value) => {
    await expect(insert('approved', value)).rejects.toThrow(/approved_at must be a UTC timestamp/);
    const item = await insert('proposed', null);
    await expect(update(item, "status = 'approved', approved_at = ?2", value)).rejects.toThrow(
      /approved_at must be a UTC timestamp/,
    );
  });

  it('refuse a number as an approval time', async () => {
    await expect(insert('approved', 1_762_000_000)).rejects.toThrow(/approved_at must be a UTC timestamp/);
  });

  it.each(['proposed', 'done'])('refuse an approval inserted on a %s item', async (status) => {
    await expect(insert(status, T0)).rejects.toThrow(/set only while the item enters a workable status/);
  });

  it('refuse setting the approval while the item stays proposed or moves to done', async () => {
    const proposed = await insert('proposed', null);
    await expect(update(proposed, 'approved_at = ?2', T0)).rejects.toThrow(/workable status/);
    await expect(
      update(proposed, "status = 'done', closed_at = ?2, closed_reason = 'done', approved_at = ?2", T0),
    ).rejects.toThrow(/workable status/);
  });

  it('allow the approval in the statement that makes the item workable, and keep it once it is done', async () => {
    const item = await insert('proposed', null);
    await update(item, "status = 'in-progress', approved_at = ?2", T0);
    await update(item, "status = 'done', closed_at = ?2, closed_reason = 'done'", T0);
    const row = await env.DB.prepare(
      `SELECT status, approved_at FROM items WHERE project_slug = 'm17' AND number = ?1`,
    )
      .bind(item)
      .first();
    expect(row).toEqual({ status: 'done', approved_at: T0 });
  });

  // #470 item 6: 0017 only guards the NULL -> value direction (an approval set while already non-workable). A
  // later move away from a workable status (approved/in-progress/qa/blocked -> proposed/done) is legitimate and
  // must not clear approved_at — but that is already 0016's job: `items_approval_kept` fires on any UPDATE that
  // names the `approved_at` column and refuses a changed value once it is set, independent of `status`, and a
  // status-only UPDATE that never names the column leaves it untouched by ordinary SQL semantics. No 0017 trigger
  // fires on `UPDATE OF status` alone, so no new trigger is needed for this direction; these pin the decision.
  it('keeps the approval when status moves away from workable without naming the column', async () => {
    const item = await insert('approved', T0);
    await update(item, "status = 'proposed'");
    const row = await env.DB.prepare(
      `SELECT status, approved_at FROM items WHERE project_slug = 'm17' AND number = ?1`,
    )
      .bind(item)
      .first();
    expect(row).toEqual({ status: 'proposed', approved_at: T0 });
  });

  it('refuses clearing the approval in the same statement that moves status away from workable', async () => {
    const item = await insert('approved', T0);
    await expect(update(item, "status = 'proposed', approved_at = NULL")).rejects.toThrow(
      /approved_at is never cleared or changed/,
    );
  });
});

// #465, ADR 0008 decision 1: 0018 attaches what exists to the owner's account; the owner's user and membership come
// only from an unambiguous owner connection (fail closed).
describe('the 0018 accounts backfill', () => {
  const T0 = '2026-11-01T00:00:00.000Z';

  async function migrateUpTo0018(db: D1Database): Promise<void> {
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((migration) => migration.name < '0018'),
    );
  }

  async function seedProject(db: D1Database, slug: string, repo: string, installationId: number | null) {
    await db
      .prepare(
        `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, installation_id)
         VALUES (?1, ?2, ?1, 0, ?3, ?4)`,
      )
      .bind(slug, repo, T0, installationId)
      .run();
  }

  async function seedConnection(db: D1Database, environment: string, login: string, userId: number) {
    await db
      .prepare(
        `INSERT INTO owner_connections (environment, login, user_id, access_token_enc, refresh_token_enc,
           access_expires_at, refresh_expires_at, key_id, connected_at, updated_at)
         VALUES (?1, ?2, ?3, 'ciphertext', 'ciphertext', 1, 2, 'abcd1234', ?4, ?4)`,
      )
      .bind(environment, login, userId, T0)
      .run();
  }

  async function rows<T>(db: D1Database, sql: string): Promise<T[]> {
    return (await db.prepare(sql).all<T>()).results;
  }

  it('creates the owner account, user and membership and attaches every project and installation', async () => {
    const db = env.MIGRATION_DB_0018;
    await migrateUpTo0018(db);
    await seedConnection(db, 'dev', 'geeera', 1001);
    await seedProject(db, 'tc', 'geeera/team-console', 42);
    await seedProject(db, 'storify', 'geeera/storify', 42);
    await seedProject(db, 'other', 'acme/other', 77);
    await seedProject(db, 'legacy', 'geeera/legacy', null);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(await rows(db, 'SELECT id, slug, plan, entitlements, suspended_at FROM accounts')).toEqual([
      { id: OWNER_ACCOUNT_ID, slug: 'owner', plan: 'team', entitlements: '{}', suspended_at: null },
    ]);
    expect(
      await rows(db, 'SELECT id, provider, provider_user_id, login, email, access_subject FROM users'),
    ).toEqual([
      {
        id: OWNER_USER_ID,
        provider: 'github',
        provider_user_id: '1001',
        login: 'geeera',
        email: null,
        access_subject: null,
      },
    ]);
    expect(await rows(db, 'SELECT account_id, user_id, role FROM account_members')).toEqual([
      { account_id: OWNER_ACCOUNT_ID, user_id: OWNER_USER_ID, role: 'owner' },
    ]);
    expect(await rows(db, 'SELECT slug, account_id, repo_id FROM projects ORDER BY slug')).toEqual(
      ['legacy', 'other', 'storify', 'tc'].map((slug) => ({
        slug,
        account_id: OWNER_ACCOUNT_ID,
        repo_id: null,
      })),
    );
    expect(
      await rows(
        db,
        `SELECT account_id, provider, installation_id, account_login, linked_by_user_id, linked_at, unlinked_at
         FROM installations ORDER BY installation_id`,
      ),
    ).toEqual([
      {
        account_id: OWNER_ACCOUNT_ID,
        provider: 'github',
        installation_id: '42',
        account_login: 'geeera',
        linked_by_user_id: OWNER_USER_ID,
        linked_at: T0,
        unlinked_at: null,
      },
      {
        account_id: OWNER_ACCOUNT_ID,
        provider: 'github',
        installation_id: '77',
        account_login: 'acme',
        linked_by_user_id: OWNER_USER_ID,
        linked_at: T0,
        unlinked_at: null,
      },
    ]);
    expect(await rows(db, 'SELECT kind, actor_kind, actor, target FROM audit_events ORDER BY id')).toEqual([
      { kind: 'account.created', actor_kind: 'system', actor: 'migration', target: 'owner' },
      { kind: 'member.joined', actor_kind: 'system', actor: 'migration', target: OWNER_USER_ID },
      { kind: 'installation.linked', actor_kind: 'system', actor: 'migration', target: 'github:42' },
      { kind: 'installation.linked', actor_kind: 'system', actor: 'migration', target: 'github:77' },
      // #799 (0048): the one owner is the creator of the projects from before 0036.
      {
        kind: 'account.attribution-backfilled',
        actor_kind: 'system',
        actor: 'migration',
        target: OWNER_ACCOUNT_ID,
      },
    ]);
    expect(await rows(db, 'SELECT DISTINCT created_by FROM projects')).toEqual([
      { created_by: OWNER_USER_ID },
    ]);
    // The token pair stays where the code reads it; T-4 moves it.
    expect(await rows(db, 'SELECT COUNT(*) AS n FROM user_connections')).toEqual([{ n: 0 }]);
    expect(await rows(db, 'SELECT COUNT(*) AS n FROM owner_connections')).toEqual([{ n: 1 }]);
  });

  it('creates no user and no membership without an owner connection', async () => {
    const db = env.MIGRATION_DB_0018_NO_OWNER;
    await migrateUpTo0018(db);
    await seedProject(db, 'tc', 'geeera/team-console', 42);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(await rows(db, 'SELECT id FROM accounts')).toEqual([{ id: OWNER_ACCOUNT_ID }]);
    expect(await rows(db, 'SELECT id FROM users')).toEqual([]);
    expect(await rows(db, 'SELECT user_id FROM account_members')).toEqual([]);
    expect(await rows(db, 'SELECT account_id FROM projects')).toEqual([{ account_id: OWNER_ACCOUNT_ID }]);
    expect(await rows(db, 'SELECT installation_id, linked_by_user_id FROM installations')).toEqual([
      { installation_id: '42', linked_by_user_id: null },
    ]);
    expect(await rows(db, 'SELECT kind FROM audit_events ORDER BY id')).toEqual([
      { kind: 'account.created' },
      { kind: 'installation.linked' },
    ]);
  });

  it('creates no user and no membership when the connections name different GitHub users', async () => {
    const db = env.MIGRATION_DB_0018_AMBIGUOUS;
    await migrateUpTo0018(db);
    await seedConnection(db, 'dev', 'geeera', 1001);
    await seedConnection(db, 'local', 'someone-else', 2002);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(await rows(db, 'SELECT id FROM users')).toEqual([]);
    expect(await rows(db, 'SELECT user_id FROM account_members')).toEqual([]);
    expect(await rows(db, 'SELECT id FROM accounts')).toEqual([{ id: OWNER_ACCOUNT_ID }]);
  });
});

// #465: the schema itself holds the account invariants, whichever code path writes (threat model C9).
describe('the 0018 account guards', () => {
  const T0 = '2026-11-09T00:00:00.000Z';
  const OTHER_ACCOUNT = '01M6YSNJ00000000000000000Z';
  const OTHER_USER = '01M6YSNJ00000000000000000Y';
  const run = (sql: string, ...values: unknown[]) =>
    env.DB.prepare(sql)
      .bind(...values)
      .run();

  beforeAll(async () => {
    await run(
      `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'acme', 'Acme', ?2)`,
      OTHER_ACCOUNT,
      T0,
    );
    await run(
      `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
       VALUES (?1, 'github', '3003', 'acme-owner', ?2, ?2)`,
      OTHER_USER,
      T0,
    );
    await run(
      `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)`,
      OTHER_ACCOUNT,
      OTHER_USER,
      T0,
    );
  });

  it('defaults a new project to the owner account, the id contracts names', async () => {
    const { results } = await env.DB.prepare('PRAGMA table_info(projects)').all<{
      name: string;
      dflt_value: string | null;
    }>();
    expect(results.find((column) => column.name === 'account_id')?.dflt_value).toBe(`'${OWNER_ACCOUNT_ID}'`);
    await run(
      `INSERT INTO projects (slug, repo, display_name, added_at) VALUES ('g1', 'acme/g1', 'g1', ?1)`,
      T0,
    );
    expect(
      await env.DB.prepare(`SELECT account_id FROM projects WHERE slug = 'g1'`).first('account_id'),
    ).toBe(OWNER_ACCOUNT_ID);
  });

  it('refuses a project of an account that does not exist', async () => {
    await expect(
      run(
        `INSERT INTO projects (slug, repo, display_name, added_at, account_id) VALUES ('g2', 'acme/g2', 'g2', ?1, ?2)`,
        T0,
        '01M6YSNJ0000000000000000XX',
      ),
    ).rejects.toThrow(/projects.account_id must be an account/);
  });

  it('never moves a project to another account', async () => {
    await run(
      `INSERT INTO projects (slug, repo, display_name, added_at) VALUES ('g3', 'acme/g3', 'g3', ?1)`,
      T0,
    );
    await expect(run(`UPDATE projects SET account_id = ?1 WHERE slug = 'g3'`, OTHER_ACCOUNT)).rejects.toThrow(
      /projects never change account/,
    );
  });

  it('records a repository id once and keeps it unique per provider', async () => {
    await run(
      `INSERT INTO projects (slug, repo, display_name, added_at) VALUES ('g4', 'acme/g4', 'g4', ?1)`,
      T0,
    );
    await run(
      `INSERT INTO projects (slug, repo, display_name, added_at) VALUES ('g5', 'acme/g5', 'g5', ?1)`,
      T0,
    );
    await run(`UPDATE projects SET repo_id = 501 WHERE slug = 'g4'`);
    await expect(run(`UPDATE projects SET repo_id = 502 WHERE slug = 'g4'`)).rejects.toThrow(
      /projects.repo_id is never changed/,
    );
    await expect(run(`UPDATE projects SET repo_id = 501 WHERE slug = 'g5'`)).rejects.toThrow(/UNIQUE/);
    await expect(run(`UPDATE projects SET repo_id = 0 WHERE slug = 'g5'`)).rejects.toThrow(/CHECK/);
  });

  it('keeps an account that has projects', async () => {
    await expect(run('DELETE FROM accounts WHERE id = ?1', OWNER_ACCOUNT_ID)).rejects.toThrow(
      /an account with projects is not deleted/,
    );
  });

  it.each([
    ['an invalid slug shape', 'Acme', '01M6YSNJ00000000000000000A'],
    ['a trailing hyphen', 'acme-', '01M6YSNJ00000000000000000B'],
    ['a non-ULID id', 'acme2', 'acme2'],
  ])('refuses an account with %s', async (_label, slug, id) => {
    await expect(
      run(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, ?2, 'x', ?3)`, id, slug, T0),
    ).rejects.toThrow(/CHECK/);
  });

  it('refuses a second account with a taken slug', async () => {
    await expect(
      run(
        `INSERT INTO accounts (id, slug, name, created_at) VALUES ('01M6YSNJ00000000000000000C', 'acme', 'x', ?1)`,
        T0,
      ),
    ).rejects.toThrow(/accounts.slug is taken/);
  });

  // Security review of #472: REPLACE deletes the conflicting row without firing DELETE or UPDATE triggers.
  it.each(['INSERT OR REPLACE', 'REPLACE'])('refuses %s over an account, by id or by slug', async (verb) => {
    await expect(
      run(
        `${verb} INTO accounts (id, slug, name, created_at) VALUES (?1, 'acme-new', 'x', ?2)`,
        OTHER_ACCOUNT,
        T0,
      ),
    ).rejects.toThrow(/accounts are never replaced/);
    await expect(
      run(
        `${verb} INTO accounts (id, slug, name, created_at) VALUES ('01M6YSNJ00000000000000000D', 'acme', 'x', ?1)`,
        T0,
      ),
    ).rejects.toThrow(/accounts.slug is taken/);
    expect(
      await env.DB.prepare(`SELECT slug FROM accounts WHERE id = ?1`).bind(OTHER_ACCOUNT).first('slug'),
    ).toBe('acme');
  });

  it.each(['INSERT OR REPLACE', 'REPLACE'])(
    'refuses %s that would move a project to another account or rewrite its repo id',
    async (verb) => {
      const slug = verb === 'REPLACE' ? 'r2' : 'r1';
      await run(
        `INSERT INTO projects (slug, repo, display_name, added_at, repo_id) VALUES (?1, ?2, ?1, ?3, ?4)`,
        slug,
        `acme/${slug}`,
        T0,
        slug === 'r1' ? 701 : 702,
      );
      const replace = (values: { slug: string; repo: string; repoId: number }) =>
        run(
          `${verb} INTO projects (slug, repo, display_name, added_at, account_id, repo_id)
           VALUES (?1, ?2, 'x', ?3, ?4, ?5)`,
          values.slug,
          values.repo,
          T0,
          OTHER_ACCOUNT,
          values.repoId,
        );
      // By the slug, the repository and the repository id.
      await expect(replace({ slug, repo: `acme/${slug}`, repoId: 999 })).rejects.toThrow(
        /projects are never replaced/,
      );
      await expect(replace({ slug: `${slug}-x`, repo: `acme/${slug}`, repoId: 998 })).rejects.toThrow(
        /projects are never replaced/,
      );
      await expect(
        replace({ slug: `${slug}-y`, repo: `acme/${slug}-y`, repoId: slug === 'r1' ? 701 : 702 }),
      ).rejects.toThrow(/projects are never replaced/);
      expect(
        await env.DB.prepare('SELECT account_id, repo_id FROM projects WHERE slug = ?1').bind(slug).first(),
      ).toEqual({ account_id: OWNER_ACCOUNT_ID, repo_id: slug === 'r1' ? 701 : 702 });
    },
  );

  it('refuses entitlements that are not a JSON object', async () => {
    await expect(
      run(`UPDATE accounts SET entitlements = '[1]' WHERE id = ?1`, OTHER_ACCOUNT),
    ).rejects.toThrow(/CHECK/);
    await expect(run(`UPDATE accounts SET entitlements = 'x' WHERE id = ?1`, OTHER_ACCOUNT)).rejects.toThrow(
      /CHECK/,
    );
  });

  it('keeps the last owner of an account, whether removed, demoted or replaced', async () => {
    await expect(run('DELETE FROM account_members WHERE account_id = ?1', OTHER_ACCOUNT)).rejects.toThrow(
      /keeps its last owner/,
    );
    await expect(
      run(`UPDATE account_members SET role = 'member' WHERE account_id = ?1`, OTHER_ACCOUNT),
    ).rejects.toThrow(/keeps its last owner/);
    await expect(
      run(
        `INSERT OR REPLACE INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)`,
        OTHER_ACCOUNT,
        OTHER_USER,
        T0,
      ),
    ).rejects.toThrow(/a membership is never replaced/);
    await expect(
      run(`UPDATE account_members SET user_id = ?1 WHERE account_id = ?2`, OWNER_USER_ID, OTHER_ACCOUNT),
    ).rejects.toThrow(/changes only its role/);
  });

  it('lets an owner step down once another owner exists', async () => {
    const second = '01M6YSNJ00000000000000000X';
    await run(
      `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
       VALUES (?1, 'github', '3004', 'acme-second', ?2, ?2)`,
      second,
      T0,
    );
    await run(
      `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)`,
      OTHER_ACCOUNT,
      second,
      T0,
    );
    await run(
      `UPDATE account_members SET role = 'member' WHERE account_id = ?1 AND user_id = ?2`,
      OTHER_ACCOUNT,
      second,
    );
    await run('DELETE FROM account_members WHERE account_id = ?1 AND user_id = ?2', OTHER_ACCOUNT, second);
    expect(
      await env.DB.prepare(`SELECT COUNT(*) AS n FROM account_members WHERE account_id = ?1`)
        .bind(OTHER_ACCOUNT)
        .first('n'),
    ).toBe(1);
  });

  it('writes a user identity and its Access link once', async () => {
    await expect(run(`UPDATE users SET provider_user_id = '9' WHERE id = ?1`, OTHER_USER)).rejects.toThrow(
      /keep their identity/,
    );
    await run(`UPDATE users SET access_subject = 'access-sub-1' WHERE id = ?1`, OTHER_USER);
    await expect(
      run(`UPDATE users SET access_subject = 'access-sub-2' WHERE id = ?1`, OTHER_USER),
    ).rejects.toThrow(/written once/);
    await expect(run(`UPDATE users SET access_subject = NULL WHERE id = ?1`, OTHER_USER)).rejects.toThrow(
      /written once/,
    );
    await expect(
      run(
        `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
         VALUES ('01M6YSNJ00000000000000000W', 'github', '3003', 'dup', ?1, ?1)`,
        T0,
      ),
    ).rejects.toThrow(/users are never replaced/);
  });

  it.each(['INSERT OR REPLACE', 'REPLACE'])(
    'refuses %s that would re-key a user or rewrite its Access link',
    async (verb) => {
      const replace = (id: string, providerUserId: string, accessSubject: string | null) =>
        run(
          `${verb} INTO users (id, provider, provider_user_id, login, access_subject, created_at, last_seen_at)
           VALUES (?1, 'github', ?2, 'attacker', ?3, ?4, ?4)`,
          id,
          providerUserId,
          accessSubject,
          T0,
        );
      // Same id, another GitHub user: would hand the user's memberships to GitHub id 777.
      await expect(replace(OTHER_USER, '777', null)).rejects.toThrow(/users are never replaced/);
      // Same GitHub user under a fresh id.
      await expect(replace('01M6YSNJ00000000000000000V', '3003', null)).rejects.toThrow(
        /users are never replaced/,
      );
      // Same Access identity on another row.
      await expect(replace('01M6YSNJ00000000000000000T', '778', 'access-sub-1')).rejects.toThrow(
        /users are never replaced/,
      );
      expect(
        await env.DB.prepare('SELECT provider_user_id, access_subject FROM users WHERE id = ?1')
          .bind(OTHER_USER)
          .first(),
      ).toEqual({ provider_user_id: '3003', access_subject: 'access-sub-1' });
    },
  );

  it('binds owner invites to a login and keeps open invites member-only and short', async () => {
    const insert = (hash: string, role: string, login: string | null, expiresAt: string) =>
      run(
        `INSERT INTO invites (token_hash, account_id, role, login, created_by, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        hash.repeat(64),
        OTHER_ACCOUNT,
        role,
        login,
        OTHER_USER,
        T0,
        expiresAt,
      );
    await insert('a', 'member', null, '2026-11-12T00:00:00.000Z');
    await insert('b', 'owner', 'someone', '2026-11-30T00:00:00.000Z');
    await expect(insert('c', 'owner', null, '2026-11-10T00:00:00.000Z')).rejects.toThrow(/CHECK/);
    await expect(insert('d', 'member', null, '2026-11-12T00:00:01.000Z')).rejects.toThrow(/CHECK/);
    await expect(insert('e', 'member', null, T0)).rejects.toThrow(/CHECK/);
    await expect(insert('F', 'member', null, '2026-11-10T00:00:00.000Z')).rejects.toThrow(/CHECK/);
  });

  // Security review of #472: julianday('never') is NULL, which a bare CHECK would pass as "never expires".
  it.each([
    'never',
    '2026-11-10',
    '2026-11-10 00:00:00',
    '2026-02-30T00:00:00.000Z',
    '2026-11-10T00:00:00+02:00',
  ])('refuses %j as an invite or session expiry', async (expiresAt) => {
    const hash = (seed: string) => seed.repeat(64);
    await expect(
      run(
        `INSERT INTO invites (token_hash, account_id, role, login, created_by, created_at, expires_at)
           VALUES (?1, ?2, 'member', NULL, ?3, ?4, ?5)`,
        hash('7'),
        OTHER_ACCOUNT,
        OTHER_USER,
        T0,
        expiresAt,
      ),
    ).rejects.toThrow(/CHECK/);
    await expect(
      run(
        `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?1, ?2, ?3, ?3, ?4)`,
        hash('8'),
        OTHER_USER,
        T0,
        expiresAt,
      ),
    ).rejects.toThrow(/CHECK/);
  });

  it('accepts a session with real UTC timestamps', async () => {
    await run(
      `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?1, ?2, ?3, ?3, ?4)`,
      '9'.repeat(64),
      OTHER_USER,
      T0,
      '2026-12-09T00:00:00Z',
    );
  });

  it('links an installation once while linked and never re-points it', async () => {
    const link = (installationId: string, unlinkedAt: string | null) =>
      run(
        `INSERT INTO installations (account_id, provider, installation_id, account_login, linked_at, unlinked_at)
         VALUES (?1, 'github', ?2, 'acme', ?3, ?4)`,
        OTHER_ACCOUNT,
        installationId,
        T0,
        unlinkedAt,
      );
    await link('900', T0);
    await link('900', null);
    await expect(link('900', null)).rejects.toThrow(/never re-pointed/);
    await expect(link('9a', null)).rejects.toThrow(/CHECK/);
    await expect(
      run(`UPDATE installations SET account_id = ?1 WHERE installation_id = '900'`, OWNER_ACCOUNT_ID),
    ).rejects.toThrow(/never re-pointed/);
  });

  it('never revives an unlinked installation in place', async () => {
    await expect(
      run(
        `UPDATE installations SET unlinked_at = NULL WHERE installation_id = '900' AND unlinked_at IS NOT NULL`,
      ),
    ).rejects.toThrow(/never re-pointed/);
    await expect(
      run(
        `UPDATE installations SET unlinked_at = '2026-12-01T00:00:00.000Z' WHERE installation_id = '900' AND unlinked_at IS NOT NULL`,
      ),
    ).rejects.toThrow(/never re-pointed/);
    // Unlinking a live link is the one change it gets.
    await run(
      `UPDATE installations SET unlinked_at = ?1 WHERE installation_id = '900' AND unlinked_at IS NULL`,
      T0,
    );
  });

  it.each(['INSERT OR REPLACE', 'REPLACE'])(
    'refuses %s that would take over a live installation link',
    async (verb) => {
      const installationId = verb === 'REPLACE' ? '911' : '910';
      await run(
        `INSERT INTO installations (account_id, provider, installation_id, account_login, linked_at)
         VALUES (?1, 'github', ?2, 'owner-login', ?3)`,
        OWNER_ACCOUNT_ID,
        installationId,
        T0,
      );
      const id = await env.DB.prepare(`SELECT id FROM installations WHERE installation_id = ?1`)
        .bind(installationId)
        .first<number>('id');
      // Through the live (provider, installation_id) index, and through the row id.
      await expect(
        run(
          `${verb} INTO installations (account_id, provider, installation_id, account_login, linked_at)
           VALUES (?1, 'github', ?2, 'acme', ?3)`,
          OTHER_ACCOUNT,
          installationId,
          T0,
        ),
      ).rejects.toThrow(/never re-pointed/);
      await expect(
        run(
          `${verb} INTO installations (id, account_id, provider, installation_id, account_login, linked_at)
           VALUES (?1, ?2, 'github', '999999', 'acme', ?3)`,
          id,
          OTHER_ACCOUNT,
          T0,
        ),
      ).rejects.toThrow(/never re-pointed/);
      expect(
        await env.DB.prepare('SELECT account_id, unlinked_at FROM installations WHERE id = ?1')
          .bind(id)
          .first(),
      ).toEqual({ account_id: OWNER_ACCOUNT_ID, unlinked_at: null });
    },
  );

  it('keeps audit_events append-only: no update, no delete, no replace', async () => {
    await run(
      `INSERT INTO audit_events (id, account_id, at, actor_kind, actor, kind) VALUES (9001, ?1, ?2, 'user', ?3, 'auth.signed-in')`,
      OTHER_ACCOUNT,
      T0,
      OTHER_USER,
    );
    await expect(run(`UPDATE audit_events SET actor = 'x' WHERE id = 9001`)).rejects.toThrow(/append-only/);
    await expect(run('DELETE FROM audit_events WHERE id = 9001')).rejects.toThrow(/append-only/);
    await expect(
      run(
        `INSERT OR REPLACE INTO audit_events (id, account_id, at, actor_kind, actor, kind)
         VALUES (9001, ?1, ?2, 'system', 'x', 'auth.signed-out')`,
        OTHER_ACCOUNT,
        T0,
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      run(
        `REPLACE INTO audit_events (id, account_id, at, actor_kind, actor, kind)
         VALUES (9001, ?1, ?2, 'system', 'x', 'auth.signed-out')`,
        OTHER_ACCOUNT,
        T0,
      ),
    ).rejects.toThrow(/append-only/);
    expect(await env.DB.prepare('SELECT actor FROM audit_events WHERE id = 9001').first('actor')).toBe(
      OTHER_USER,
    );
  });

  it.each([
    ['a user event without an account', null, 'user', 'auth.signed-in', '{}'],
    ['an unknown actor kind', 'acct', 'owner', 'auth.signed-in', '{}'],
    ['a kind outside the shape', 'acct', 'user', 'Auth Signed In', '{}'],
    ['details that are not an object', 'acct', 'user', 'auth.signed-in', '[]'],
    ['oversized details', 'acct', 'user', 'auth.signed-in', JSON.stringify({ x: 'y'.repeat(4100) })],
    // 2,100 characters but over 4 KiB of UTF-8: the bound counts bytes.
    [
      'details over 4 KiB in bytes',
      'acct',
      'user',
      'auth.signed-in',
      JSON.stringify({ x: 'é'.repeat(2100) }),
    ],
  ])('refuses an audit row with %s', async (_label, account, actorKind, kind, details) => {
    await expect(
      run(
        `INSERT INTO audit_events (account_id, at, actor_kind, actor, kind, details) VALUES (?1, ?2, ?3, 'a', ?4, ?5)`,
        account === null ? null : OTHER_ACCOUNT,
        T0,
        actorKind,
        kind,
        details,
      ),
    ).rejects.toThrow(/CHECK/);
  });

  it('admits an operator event without an account', async () => {
    await run(
      `INSERT INTO audit_events (account_id, at, actor_kind, actor, kind) VALUES (NULL, ?1, 'operator', 'ops', 'plan.changed')`,
      T0,
    );
  });
});
