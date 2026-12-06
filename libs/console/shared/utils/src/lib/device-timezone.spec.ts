import { deviceTimezoneOf } from './device-timezone';

describe('deviceTimezoneOf', () => {
  const intlWith = (timeZone: string): Pick<typeof Intl, 'DateTimeFormat'> =>
    ({
      DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone }) }),
    }) as unknown as Pick<typeof Intl, 'DateTimeFormat'>;

  it('gives the zone the Worker accepts, or none', () => {
    expect(deviceTimezoneOf(intlWith('Europe/Moscow'))).toBe('Europe/Moscow');
    expect(deviceTimezoneOf(intlWith(''))).toBeNull();
    expect(deviceTimezoneOf(intlWith('../etc'))).toBeNull();
  });

  it('gives none when the browser cannot name a zone', () => {
    const broken = {
      DateTimeFormat: () => {
        throw new RangeError('no zones');
      },
    } as unknown as Pick<typeof Intl, 'DateTimeFormat'>;

    expect(deviceTimezoneOf(broken)).toBeNull();
  });
});
