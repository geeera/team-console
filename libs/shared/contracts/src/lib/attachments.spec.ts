import { isAttachmentLimitsDto } from './attachments';

describe('isAttachmentLimitsDto', () => {
  const member = {
    enabled: true,
    fileMaxBytes: 1,
    filesPerMessageMax: 1,
    partBytes: 1,
    accountMaxBytes: 1,
  };

  it('takes what the account holds as the owner’s, and its absence as hidden', () => {
    expect(isAttachmentLimitsDto({ ...member, accountUsedBytes: 0 })).toBe(true);
    expect(isAttachmentLimitsDto(member)).toBe(true);
    expect(isAttachmentLimitsDto({ ...member, accountUsedBytes: null })).toBe(false);
    expect(isAttachmentLimitsDto({ ...member, accountUsedBytes: -1 })).toBe(false);
  });

  it('takes nothing beside `enabled: false`', () => {
    expect(isAttachmentLimitsDto({ enabled: false })).toBe(true);
    expect(isAttachmentLimitsDto({ enabled: false, accountUsedBytes: 0 })).toBe(false);
  });
});
