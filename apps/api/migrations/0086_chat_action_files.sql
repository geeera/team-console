-- A chat action from a turn that saw attached files (#1555 slice 6, ADR 0016): the message it cites carries files, or
-- its job had read some. What such an action says may come from a picture or a document the owner did not write, so it
-- never runs at once and is confirmed by a tap on its card, never by a word. Stored, because the job's counter of file
-- reads goes once the job ends, while the card outlives it.
ALTER TABLE chat_actions ADD COLUMN from_files INTEGER NOT NULL DEFAULT 0 CHECK (from_files IN (0, 1));

CREATE TRIGGER chat_actions_files_proposed
BEFORE INSERT ON chat_actions
WHEN NEW.from_files = 1 AND NOT COALESCE(NEW.state = 'proposed' AND NEW.job_id IS NOT NULL, 0)
BEGIN
  SELECT RAISE(ABORT, 'a chat action from files starts as a proposal');
END;

-- Beside 0077's update guard, which lists the columns it knows.
CREATE TRIGGER chat_actions_files_by_tap
BEFORE UPDATE ON chat_actions
WHEN NEW.from_files IS NOT OLD.from_files OR (NEW.from_files = 1 AND NEW.confirmed_by_message_id IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'a chat action moves forward only');
END;
