-- More interface languages (#782): a device's push language was CHECKed to ('ru', 'en') by 0050, so every new language
-- would have needed a table rebuild. The list of languages lives in `@shared/contracts` (`LANGUAGES`) and
-- `isPushLanguage` judges every write, so the column drops its CHECK.
--
-- SQLite cannot drop a constraint in place; the column is swapped instead of the table rebuilt, so every row, the
-- `push_subscriptions_user` index, the triggers and the `user_id` foreign key stay exactly as they are. The copy is a
-- plain UPDATE, which the `push_subscriptions_user_kept` guard (UPDATE OF user_id only) does not see.
ALTER TABLE push_subscriptions ADD COLUMN language_new TEXT NOT NULL DEFAULT 'ru';
UPDATE push_subscriptions SET language_new = language;
ALTER TABLE push_subscriptions DROP COLUMN language;
ALTER TABLE push_subscriptions RENAME COLUMN language_new TO language;
