import type { OrchestrationWaitReason } from '@shared/contracts';

/** One copy per reason (owner decision 2026-11-30 on #1035), shared with the board's controls. */
export const WAIT_KEYS: Readonly<Record<OrchestrationWaitReason, string>> = {
  owner: 'orchestration.wait.owner',
  'next-missing': 'orchestration.wait.nextMissing',
  'step-lost': 'orchestration.wait.stepLost',
  'step-cancelled': 'orchestration.wait.stepCancelled',
  'item-not-workable': 'orchestration.wait.itemNotWorkable',
  'kind-not-run': 'orchestration.wait.kindNotRun',
};
