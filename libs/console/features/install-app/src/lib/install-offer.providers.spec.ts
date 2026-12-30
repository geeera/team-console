import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideLazyInitializer } from '@console/shared/platform';
import { InstallOffer } from './install-offer';
import { provideInstallOffer } from './install-offer.providers';

vi.mock('@console/shared/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@console/shared/platform')>();
  return { ...actual, provideLazyInitializer: vi.fn(actual.provideLazyInitializer) };
});

describe('provideInstallOffer', () => {
  it('goes through provideLazyInitializer, so the offer stays out of the initial bundle', () => {
    vi.mocked(provideLazyInitializer).mockClear();

    provideInstallOffer();

    expect(provideLazyInitializer).toHaveBeenCalledTimes(1);
  });

  it('creates the offer once its chunk is in, not while the app boots', async () => {
    const created = vi.fn(() => ({}));
    TestBed.configureTestingModule({
      providers: [provideInstallOffer(), { provide: InstallOffer, useFactory: created }],
    });
    const router = TestBed.inject(Router);

    expect(created).not.toHaveBeenCalled();
    await router.navigateByUrl('/');
    await vi.waitFor(() => expect(created).toHaveBeenCalledTimes(1));
  });
});
