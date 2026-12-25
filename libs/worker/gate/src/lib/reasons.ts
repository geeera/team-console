import type { GateMissingCode, GateSecurityCode } from '@shared/contracts';

/** A reason in the plugin's words with the machine code the console words it by (#1556): the text is never parsed. */
export interface CodedReason<C extends string> {
  readonly code: C;
  readonly text: string;
}

/** Why SECURITY is required. */
export type SecurityReason = CodedReason<GateSecurityCode>;

/** Why a gate does not pass. */
export type MissingReason = CodedReason<GateMissingCode>;

export function coded<C extends string>(code: C, text: string): CodedReason<C> {
  return { code, text };
}
