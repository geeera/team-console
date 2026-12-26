-- The run and team kinds of the PM chat (#1553 slice 3, ADR 0011 d.7, d.9, d.10): start a console run, stop it
-- gracefully, pause and resume the team. Each is the owner's: a proposal of the `chat` job changes nothing, and it runs
-- only inside the owner's own request — a command word that is the whole message, a confirming send naming the card,
-- or a tap — through the code the console's buttons use. A hard stop, a waived month and lifting a budget stop are no
-- kind here and stay with the console's own confirm. 0072's guards already hold them: an `owner` kind is never
-- inserted `executed` by a job, and a row without a job is the owner's command, confirmed by the very message.
INSERT INTO chat_action_kinds (kind, tier) VALUES
  ('run.start', 'owner'), ('run.stop', 'owner'), ('team.pause', 'owner'), ('team.resume', 'owner');


-- What a resume from the chat lifted (#1553 slice 3): the cause of the pause the request's own write ended, and
-- whether the account's work was stopped then, so a reload and a replay word the receipt as it happened. Enums only;
-- written by the owner's request alone, on a `team.resume` row as it runs.
ALTER TABLE chat_actions ADD COLUMN lifted_pause TEXT CHECK (lifted_pause IN ('owner', 'failure-streak', 'other'));
ALTER TABLE chat_actions ADD COLUMN lifted_while_account_stopped INTEGER CHECK (lifted_while_account_stopped = 1);

CREATE TRIGGER chat_actions_lifted_on_resume
BEFORE INSERT ON chat_actions
WHEN (NEW.lifted_pause IS NOT NULL OR NEW.lifted_while_account_stopped IS NOT NULL)
  AND NOT (NEW.job_id IS NULL AND NEW.kind = 'team.resume' AND NEW.lifted_pause IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'a chat action moves forward only');
END;

-- 0072's guard, recreated with the two columns above.
DROP TRIGGER chat_actions_update_guard;

CREATE TRIGGER chat_actions_update_guard
BEFORE UPDATE ON chat_actions
WHEN NOT COALESCE((
  NEW.id IS OLD.id AND NEW.account_id = OLD.account_id AND NEW.project_slug = OLD.project_slug
  AND NEW.job_id IS OLD.job_id AND NEW.message_id = OLD.message_id
  AND NEW.authorised_by_message_id = OLD.authorised_by_message_id AND NEW.kind = OLD.kind
  AND NEW.target = OLD.target AND NEW.binding = OLD.binding AND NEW.change = OLD.change
  AND NEW.matched_word IS OLD.matched_word AND NEW.client_key IS OLD.client_key AND NEW.created_at = OLD.created_at
  -- 0077: what a resume lifted is set once, as the row runs; never otherwise.
  AND (
    (NEW.lifted_pause IS OLD.lifted_pause AND NEW.lifted_while_account_stopped IS OLD.lifted_while_account_stopped)
    OR (
      OLD.lifted_pause IS NULL AND OLD.lifted_while_account_stopped IS NULL AND NEW.lifted_pause IS NOT NULL
      AND OLD.state = 'proposed' AND NEW.state = 'executed' AND NEW.kind = 'team.resume'
    )
  )
  AND (
    (
      OLD.text IS NOT NULL
      AND NEW.text IS (SELECT json_group_object(key, '[scrubbed]') FROM json_each(OLD.text))
      AND NEW.state IS OLD.state AND NEW.confirmed_by_message_id IS OLD.confirmed_by_message_id
      AND NEW.confirmed_by_user_id IS OLD.confirmed_by_user_id AND NEW.decision_id IS OLD.decision_id
      AND NEW.result_item_number IS OLD.result_item_number AND NEW.confirmed_at IS OLD.confirmed_at
      AND NEW.ended_at IS OLD.ended_at AND NEW.changed_at IS OLD.changed_at
    )
    OR (
      NEW.text IS OLD.text
      AND (
        (OLD.state = 'proposed' AND NEW.state IN ('confirmed', 'executed', 'stale', 'dismissed'))
        OR (OLD.state = 'confirmed' AND NEW.state IN ('executed', 'stale'))
      )
      AND NEW.changed_at >= OLD.changed_at
      AND (OLD.confirmed_by_message_id IS NULL OR NEW.confirmed_by_message_id IS OLD.confirmed_by_message_id)
      AND (OLD.confirmed_by_user_id IS NULL OR NEW.confirmed_by_user_id IS OLD.confirmed_by_user_id)
      AND (OLD.confirmed_at IS NULL OR NEW.confirmed_at IS OLD.confirmed_at)
      AND (OLD.decision_id IS NULL OR NEW.decision_id IS OLD.decision_id)
      AND (OLD.result_item_number IS NULL OR NEW.result_item_number IS OLD.result_item_number)
      AND (NEW.result_item_number IS OLD.result_item_number OR NEW.state = 'executed')
      AND (
        NEW.state IN ('confirmed', 'executed')
        OR (NEW.confirmed_by_message_id IS OLD.confirmed_by_message_id AND NEW.confirmed_by_user_id IS OLD.confirmed_by_user_id)
      )
      AND (
        NEW.state NOT IN ('confirmed', 'executed')
        OR (
          (NEW.confirmed_by_message_id IS NOT NULL OR NEW.confirmed_by_user_id IS NOT NULL)
          AND (SELECT tier FROM chat_action_kinds WHERE kind = NEW.kind) IN ('tier-a', 'owner')
        )
      )
      -- The fixed id is the environment owner's (`OWNER_USER_ID`), whose user row may not exist (0018).
      AND (
        NEW.confirmed_by_user_id IS OLD.confirmed_by_user_id
        OR NEW.confirmed_by_user_id = '01M6YSNJ000000000000000002'
        OR EXISTS (
          SELECT 1 FROM account_members
          WHERE account_id = NEW.account_id AND user_id = NEW.confirmed_by_user_id AND role = 'owner'
        )
      )
      AND (
        NEW.confirmed_by_message_id IS OLD.confirmed_by_message_id
        OR EXISTS (
          SELECT 1 FROM chat_messages
          WHERE id = NEW.confirmed_by_message_id AND project_slug = NEW.project_slug AND author_kind = 'owner'
            AND created_at > NEW.created_at
        )
      )
    )
  )
), 0)
BEGIN
  SELECT RAISE(ABORT, 'a chat action moves forward only');
END;
