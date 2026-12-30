/**
 * Whether the PM chat may start a run (#1553 slice 3, ADR 0011 "As built (slice 3)"). Off: the owner starts the team
 * from the board. The vendored `pm-chat` skill stops on the console's answer (since plugin 0.17.0); the switch changes in
 * a reviewed PR of its own. The Worker judges it on every path — a command word, a PM card, a tap and a confirming send —
 * so hiding it in the console is never the control. Pause, resume and stop do not depend on it.
 */
export const CHAT_RUN_START_ENABLED = false;

let specOverride: boolean | null = null;

export const isChatRunStartEnabled = (): boolean => specOverride ?? CHAT_RUN_START_ENABLED;

/**
 * Specs only, to run the start path that ships switched off; `null` puts the constant back. No source outside a spec or
 * `src/testing/` may call it (`tools/workspace-checks` `chat-run-switch.spec.ts`).
 */
export function setChatRunStartForSpecs(enabled: boolean | null): void {
  specOverride = enabled;
}
