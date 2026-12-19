// Test-only entry point (`@console/widgets/chat-thread/testing`): never import it from production code. A plain
// TS module (no Angular import), so it is the one piece of `chat-suggestions.ts` the e2e runner can load without
// pulling in the widget's Angular barrel (#1536).
export { CHAT_SUGGESTION_KEYS } from '../lib/chat-suggestions';
