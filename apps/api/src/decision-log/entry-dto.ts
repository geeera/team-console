import type { DecisionLogEntryDto, DecisionLogRef } from '@shared/contracts';
import type { DecisionLogLinkRef, VisibleDecisionLogRecord } from '@worker/db';

function refsOf(
  links: readonly DecisionLogLinkRef[],
  id: number,
  direction: 'superseded-by' | 'supersedes',
): DecisionLogRef[] {
  return links.flatMap((link) =>
    link.id === id && link.direction === direction && 'ref' in link ? [link.ref] : [],
  );
}

/**
 * An entry as the read API returns it. Text is passed through as stored: the writers made it plain and masked it
 * (#1327 §6), so nothing here renders or re-masks. `decidedBy.provenance` is `unverified` when the writer bound no
 * user: such an entry must never read as the owner's verified word (#1327 S1 security follow-up).
 */
export function decisionLogEntryDtoOf(
  record: VisibleDecisionLogRecord,
  links: readonly DecisionLogLinkRef[],
): DecisionLogEntryDto {
  return {
    id: record.id,
    project: { slug: record.projectSlug, displayName: record.projectName },
    item: { number: record.itemNumber, key: record.itemKey, title: record.itemTitle, url: record.itemUrl },
    epic: record.epicNumber === null ? null : { number: record.epicNumber },
    kind: record.kind,
    categories: record.categories,
    command: record.command,
    form: record.form,
    ownerSaid: record.ownerSaid,
    text: record.text,
    textTruncated: record.textTruncated,
    questions: record.questions,
    revision: record.revision,
    decidedBy: {
      kind: record.decidedByKind,
      login: record.decidedBy,
      provenance: record.decidedByUserId === null ? 'unverified' : 'verified',
    },
    decidedAt: record.decidedAt,
    via: record.via,
    // The stored channel of a tracker decision is empty; a decision given on a chat card says so (#1553 slice 4).
    channel: record.chatMessageId === null ? record.channel : 'chat',
    ...(record.chatMessageId === null ? {} : { chatMessageId: record.chatMessageId }),
    imported: record.via === 'import',
    sourceUrl: record.commentUrl,
    supersededBy: refsOf(links, record.id, 'superseded-by'),
    supersedes: refsOf(links, record.id, 'supersedes'),
    supersededByHidden: links.some(
      (link) => link.id === record.id && link.direction === 'superseded-by-hidden',
    ),
    editedAfter: record.editedAfter,
  };
}
