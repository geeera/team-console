// The public names of `design-check.ts`, re-exported by the barrel (#1037): the rest of that file is internal to the lib.
export {
  DESIGN_DOC_REASON_CODES,
  checkDesignDoc,
  designTextProblemOf,
  isDesignNodeId,
  parseDesignDoc,
} from './design-check';
export type { DesignDocCheck, DesignDocReason, DesignDocReasonCode } from './design-check';
