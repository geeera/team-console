-- The run and team kinds of the PM chat (#1553 slice 3, ADR 0011 d.7, d.9, d.10): start a console run, stop it
-- gracefully, pause and resume the team. Each is the owner's: a proposal of the `chat` job changes nothing, and it runs
-- only inside the owner's own request — a command word that is the whole message, a confirming send naming the card,
-- or a tap — through the code the console's buttons use. A hard stop, a waived month and lifting a budget stop are no
-- kind here and stay with the console's own confirm. 0072's guards already hold them: an `owner` kind is never
-- inserted `executed` by a job, and a row without a job is the owner's command, confirmed by the very message.
INSERT INTO chat_action_kinds (kind, tier) VALUES
  ('run.start', 'owner'), ('run.stop', 'owner'), ('team.pause', 'owner'), ('team.resume', 'owner');
