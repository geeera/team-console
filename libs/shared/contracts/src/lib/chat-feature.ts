/**
 * Single switch for the PM chat tab (#17). Off, the tab was a placeholder (#203); on, the «Чат» entry point is
 * reachable everywhere it leads from: the project tab bar, the saved-last-section redirect and the `pm-reply` push
 * link. Kept as the one switch so a rollback of the screen is one line.
 */
export const CHAT_TAB_ENABLED = true;
