import {
  checkJobReadTokenInput,
  checkSettleJobReadTokenInput,
  isJobReadSettlementDto,
  isJobReadTokenDto,
} from './job-read-token';

const ID = '01KDVDNM000000000000000000';
const dto = {
  tokenId: ID,
  token: 'ghs_x',
  expiresAt: '2026-12-29T12:00:00.000Z',
  repository: { id: 7, fullName: 'acme/product' },
};

describe('read tokens for a runner’s git (#1695)', () => {
  it('takes a full answer, and none with a missing or odd part', () => {
    expect(isJobReadTokenDto(dto)).toBe(true);
    for (const odd of [
      null,
      { ...dto, tokenId: 'x' },
      { ...dto, token: '' },
      { ...dto, token: 'a b' },
      { ...dto, expiresAt: 'soon' },
      { ...dto, repository: { id: 0, fullName: 'acme/product' } },
      { ...dto, repository: null },
    ]) {
      expect(isJobReadTokenDto(odd)).toBe(false);
    }
  });

  it('takes a request that names nothing', () => {
    expect(checkJobReadTokenInput(undefined).ok).toBe(true);
    expect(checkJobReadTokenInput({}).ok).toBe(true);
    expect(checkJobReadTokenInput({ repository: 7 }).ok).toBe(false);
    expect(checkJobReadTokenInput(null).ok).toBe(false);
  });

  it.each([
    [{ outcome: 'fetched', revoked: true }, true],
    [{ outcome: 'failed', revoked: false }, true],
    [{ outcome: 'unknown', revoked: false }, true],
    [{ outcome: 'unknown', revoked: true }, false],
    [{ outcome: 'pushed', revoked: true }, false],
    [{ outcome: 'fetched' }, false],
    [{ outcome: 'fetched', revoked: true, sha: 'x' }, false],
  ])('judges the report %j', (body, ok) => {
    expect(checkSettleJobReadTokenInput(body).ok).toBe(ok);
  });

  it('knows a stored report', () => {
    const report = {
      tokenId: ID,
      jobId: ID,
      repositoryId: 7,
      outcome: 'fetched',
      revoked: true,
      settledAt: dto.expiresAt,
    };
    expect(isJobReadSettlementDto(report)).toBe(true);
    expect(isJobReadSettlementDto({ ...report, outcome: 'unknown' })).toBe(false);
  });
});
