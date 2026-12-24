import type { AttachmentDto, AttachmentLimitsDto, AttachmentUploadDto } from '@shared/contracts';

/** Test and story data only; no screen imports it. */
export const LIMITS_FIXTURE: Extract<AttachmentLimitsDto, { enabled: true }> = {
  enabled: true,
  fileMaxBytes: 200_000_000,
  partBytes: 5_242_880,
  filesPerMessageMax: 10,
  accountMaxBytes: 2_000_000_000,
  accountUsedBytes: 0,
};

export function attachmentFixture(over: Partial<AttachmentDto> = {}): AttachmentDto {
  return {
    id: '01KD0000000000000000000001',
    name: 'photo.jpg',
    sizeBytes: 1_200_000,
    mediaType: 'image/jpeg',
    kind: 'image',
    state: 'ready',
    deletedReason: null,
    parentId: null,
    frameMs: null,
    createdAt: '2026-12-20T10:00:00.000Z',
    readyAt: '2026-12-20T10:00:05.000Z',
    deletedAt: null,
    ...over,
  };
}

/** The answer to a create: the row before any bytes. */
export function uploadFixture(over: Partial<AttachmentDto> = {}): AttachmentUploadDto {
  const attachment = attachmentFixture({
    mediaType: null,
    kind: null,
    state: 'uploading',
    readyAt: null,
    ...over,
  });
  return { attachment, partBytes: 5_242_880, partCount: 1 };
}
