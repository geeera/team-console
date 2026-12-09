import { EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideLazyInitializer } from '@console/shared/platform';
import { PushTaps } from './push-taps';
import { providePushTaps } from './push-taps.providers';

vi.mock('@console/shared/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@console/shared/platform')>();
  return { ...actual, provideLazyInitializer: vi.fn(actual.provideLazyInitializer) };
});

describe('providePushTaps', () => {
  it('goes through provideLazyInitializer, so the taps stay out of the initial bundle', () => {
    vi.mocked(provideLazyInitializer).mockClear();

    providePushTaps();

    expect(provideLazyInitializer).toHaveBeenCalledTimes(1);
  });

  it('starts the taps once their chunk is in and stops them with the app', async () => {
    const stop = vi.fn();
    const start = vi.fn(() => stop);
    TestBed.configureTestingModule({
      providers: [providePushTaps(), { provide: PushTaps, useValue: { start } }],
    });
    TestBed.inject(EnvironmentInjector);

    expect(start).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(stop).not.toHaveBeenCalled();

    TestBed.resetTestingModule();

    expect(stop).toHaveBeenCalledTimes(1);
  });
});
