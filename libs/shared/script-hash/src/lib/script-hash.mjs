import { createHash } from 'node:crypto';

// Dependency-free on purpose: `tc-design` bundles it and the renderer build runs it as a plain Node script.
/** The CSP source for an inline script: `'sha256-<base64>'` of its exact text. */
export function scriptHashOf(code) {
  return `'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`;
}
