import { TestBed } from '@angular/core/testing';
import type { AccountMembershipListDto } from '@shared/contracts';
import { AccountStopApi, type AccountStopResult } from './account-stop.api';
import { ACCOUNT_FIXTURE_ID, membershipFixture, STOP_FIXTURE_ID } from './account-stop.fixture';
import { AccountStopsStore } from './account-stops.store';

const at = '2026-12-25T12:05:00.000Z';
const pressed = { id: STOP_FIXTURE_ID, stoppedAt: at, cancelledJobs: 0, wasOpen: false };

function storeWith(accounts: () => Promise<AccountStopResult<AccountMembershipListDto>>): AccountStopsStore {
  TestBed.configureTestingModule({ providers: [{ provide: AccountStopApi, useValue: { accounts } }] });
  return TestBed.inject(AccountStopsStore);
}

const answering = (list: AccountMembershipListDto) => () =>
  Promise.resolve({ ok: true, value: list } as const);

describe('AccountStopsStore', () => {
  it('offers the control to an owner only where the console offers it', async () => {
    const store = storeWith(answering({ accounts: [membershipFixture()], isStopOffered: true }));
    expect(store.entry()).toBeNull();
    await store.ready();
    expect(store.entry()).toBe('stop');
  });

  it.each([
    ['the console does not offer it', { accounts: [membershipFixture()], isStopOffered: false }],
    ['the API is older', { accounts: [membershipFixture()] }],
    ['the person is a member', { accounts: [membershipFixture({ role: 'member' })], isStopOffered: true }],
    [
      'only an account they are a member of is stopped',
      { accounts: [membershipFixture({ role: 'member', stoppedAt: at })], isStopOffered: true },
    ],
  ])('shows nothing when %s', async (_name, list) => {
    const store = storeWith(answering(list));
    await store.ready();
    expect(store.entry()).toBeNull();
  });

  it('shows stopped work even where the control is not offered, since the earliest stop', async () => {
    const later = '2026-12-25T13:00:00.000Z';
    const store = storeWith(
      answering({
        accounts: [
          membershipFixture({ stoppedAt: later }),
          membershipFixture({ id: '01M6YSNJ0000000000000000A2', stoppedAt: at }),
        ],
        isStopOffered: false,
      }),
    );
    await store.ready();
    expect(store.entry()).toBe('stopped');
    expect(store.stoppedAt()).toBe(at);
  });

  it('keeps a stop pressed while an older read was under way', async () => {
    let answer: (value: AccountStopResult<AccountMembershipListDto>) => void = () => undefined;
    const list = { accounts: [membershipFixture()], isStopOffered: true };
    let reads = 0;
    const store = storeWith(() => {
      reads += 1;
      return reads === 1 ? answering(list)() : new Promise((resolve) => (answer = resolve));
    });
    await store.ready();
    const second = store.refresh();
    store.applyStop(ACCOUNT_FIXTURE_ID, pressed);
    answer({ ok: true, value: list });
    await second;
    expect(store.entry()).toBe('stopped');
  });

  it('keeps what it knew when a later read fails, and says so when the first one does', async () => {
    let isUp = true;
    const store = storeWith(() =>
      isUp
        ? answering({ accounts: [membershipFixture()], isStopOffered: true })()
        : Promise.resolve({ ok: false, failure: 'unknown' }),
    );
    await store.ready();
    isUp = false;
    await store.refresh();
    expect(store.status()).toBe('ready');
    expect(store.entry()).toBe('stop');
  });

  it('a failed first read is an error, tried again by ready()', async () => {
    let reads = 0;
    const store = storeWith(() => {
      reads += 1;
      return Promise.resolve({ ok: false, failure: 'unknown' });
    });
    await store.ready();
    expect(store.status()).toBe('error');
    await store.ready();
    expect(reads).toBe(2);
  });
});
