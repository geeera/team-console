import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { EarlierPush, PUSH_HOLD_KEY } from '@console/entities/push';
import { provideReaderUpkeep } from './reader-upkeep.providers';

describe('provideReaderUpkeep', () => {
  const end = vi.fn(async () => true);

  /** One start of the app, before its first screen has opened. */
  function startApp(): void {
    TestBed.configureTestingModule({
      providers: [provideReaderUpkeep(), { provide: EarlierPush, useValue: { end } }],
    });
    TestBed.inject(Router);
  }

  beforeEach(() => end.mockClear());
  afterEach(() => localStorage.clear());

  it('ends push left from an earlier person before the first screen has opened', async () => {
    localStorage.setItem(PUSH_HOLD_KEY, '1');
    startApp();
    await vi.waitFor(() => expect(localStorage.getItem(PUSH_HOLD_KEY)).toBeNull());
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('ends nothing where nothing is held', async () => {
    startApp();
    await TestBed.inject(Router).navigateByUrl('/');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(end).not.toHaveBeenCalled();
  });
});
