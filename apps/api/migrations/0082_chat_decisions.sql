-- The owner's decisions from the PM chat (#1553 slice 4, ADR 0011 d.7–11 and "As built (slice 4)"): approve, reject and
-- done. Each is the owner's: a proposal of the `chat` job changes nothing, and it runs only inside the owner's own
-- request, a tap or a send of that kind's own word. Go, no-go and override are no kind here; a design and anything
-- about money, access, legal exposure or a release are refused by the Worker and stay with the console.
INSERT INTO chat_action_kinds (kind, tier) VALUES
  ('decision.approve', 'owner'), ('decision.reject', 'owner'), ('decision.done', 'owner');

-- One card per decision: `decision_id` is the only record that a decision was given in the chat (`via` stays `web`),
-- and every read of a decision joins it through this index.
CREATE UNIQUE INDEX chat_actions_decision ON chat_actions (decision_id) WHERE decision_id IS NOT NULL;
-- "Did the chat make this item?", asked for every decision card.
CREATE INDEX chat_actions_made_item ON chat_actions (project_slug, result_item_number)
  WHERE result_item_number IS NOT NULL;

-- 0072's insert guard admits an `owner` kind without a job as the owner's command word; a decision has no such form. It
-- starts as the job's proposal, names exactly one item, carries no text of the PM, and binds what it was judged on.
-- `plain` marks an approve that answers no question and leaves no decision row.
CREATE TRIGGER chat_actions_decision_proposed
BEFORE INSERT ON chat_actions
WHEN NEW.kind GLOB 'decision.*' AND NOT COALESCE((
  NEW.state = 'proposed' AND NEW.job_id IS NOT NULL AND NEW.text IS NULL
  AND json_type(NEW.target, '$.item') IS 'integer' AND json_extract(NEW.target, '$.item') > 0
  AND NEW.target = json_object('item', json_extract(NEW.target, '$.item'))
  AND json_type(NEW.binding, '$.version') IS 'integer' AND json_type(NEW.binding, '$.extras') IS 'text'
  AND json_type(NEW.binding, '$.askId') IN ('integer', 'null')
  AND json_type(NEW.binding, '$.revision') IN ('text', 'null')
  AND (
    json_type(NEW.binding, '$.plain') IS NULL
    OR (
      json_type(NEW.binding, '$.plain') = 'true' AND NEW.kind = 'decision.approve' AND NEW.change = '{}'
      AND json_type(NEW.binding, '$.askId') = 'null' AND json_type(NEW.binding, '$.revision') = 'null'
    )
  )
), 0)
BEGIN
  SELECT RAISE(ABORT, 'a chat decision starts as a proposal about one item');
END;

-- Beside 0077's update guard: `decision_id` is set only as a decision card runs, and names the owner's own decision this
-- very card made (its key), of the same project, item, command and moment. A decision card never ends `executed`
-- without one, but for the plain approve, whose item the same batch approved.
CREATE TRIGGER chat_actions_decision_recorded
BEFORE UPDATE ON chat_actions
WHEN (NEW.decision_id IS NOT OLD.decision_id OR (NEW.kind GLOB 'decision.*' AND NEW.state IN ('confirmed', 'executed')))
AND NOT COALESCE((
  NEW.kind IN ('decision.approve', 'decision.reject', 'decision.done')
  AND OLD.state = 'proposed' AND NEW.state = 'executed' AND OLD.decision_id IS NULL
  AND CASE WHEN json_type(NEW.binding, '$.plain') = 'true' THEN
    NEW.decision_id IS NULL AND EXISTS (
      SELECT 1 FROM items
      WHERE project_slug = NEW.project_slug AND number = json_extract(NEW.target, '$.item') AND status = 'approved'
    )
  ELSE EXISTS (
    SELECT 1 FROM owner_decisions d JOIN items i ON i.id = d.item_id
    WHERE d.id = NEW.decision_id AND d.idempotency_key = 'chat:' || NEW.id
      AND d.project_slug = NEW.project_slug AND i.number = json_extract(NEW.target, '$.item')
      AND 'decision.' || d.command = NEW.kind AND d.via = 'web' AND d.decided_at = NEW.confirmed_at
      AND EXISTS (
        SELECT 1 FROM item_events e
        WHERE e.item_id = d.item_id AND e.at = d.decided_at AND e.kind = 'decided' AND e.actor_kind = 'owner'
          AND json_extract(e.after, '$.decisionId') = d.id
      )
  ) END
), 0)
BEGIN
  SELECT RAISE(ABORT, 'a chat decision names the owner decision it made');
END;
