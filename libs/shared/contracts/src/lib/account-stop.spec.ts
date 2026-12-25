import { checkAccountResumeInput } from './account-stop';

describe('checkAccountResumeInput', () => {
  const stopId = '01M6YSNJ00000000000000ST01';

  it('takes the id of a stop', () => {
    expect(checkAccountResumeInput({ stopId })).toEqual({ ok: true, value: { stopId } });
  });

  it.each([[undefined], [null], [{}], [{ stopId: 'latest' }], [{ stopId: 7 }], [{ stopId, all: true }]])(
    'refuses %j',
    (body) => {
      expect(checkAccountResumeInput(body).ok).toBe(false);
    },
  );
});
