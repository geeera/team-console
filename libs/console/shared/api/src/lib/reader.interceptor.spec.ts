import { HttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { DeviceReader } from '@console/shared/platform';
import { READER_ID_HEADER } from '@shared/contracts';
import { firstValueFrom } from 'rxjs';
import { provideConsoleApi } from './api.providers';

const headers = { [READER_ID_HEADER]: 'a'.repeat(32) };

describe('readerInterceptor', () => {
  const reader = { askedAt: vi.fn(() => 7), seen: vi.fn() };
  let http: HttpClient;
  let controller: HttpTestingController;

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        provideConsoleApi(),
        provideHttpClientTesting(),
        { provide: DeviceReader, useValue: reader },
      ],
    });
    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
  });

  it('says who a successful answer was made for before its caller reads it, with when it was asked for', async () => {
    const answered = firstValueFrom(http.get('/api/v1/projects')).then(() => reader.seen.mock.calls.length);
    controller.expectOne('/api/v1/projects').flush([], { headers });
    await expect(answered).resolves.toBe(1);
    expect(reader.seen).toHaveBeenCalledWith('a'.repeat(32), 7);
  });

  it('never sends the id', () => {
    http.get('/api/v1/projects').subscribe();
    expect(controller.expectOne('/api/v1/projects').request.headers.has(READER_ID_HEADER)).toBe(false);
  });

  it('takes nothing from a failure, from another origin or from an asset', async () => {
    const failed = firstValueFrom(http.get('/api/v1/projects')).catch(() => null);
    controller.expectOne('/api/v1/projects').flush({}, { status: 500, statusText: 'Error', headers });
    await failed;
    for (const url of ['https://other.test/api/v1/projects', '/i18n/ru.json']) {
      const answered = firstValueFrom(http.get(url));
      controller.expectOne(url).flush({}, { headers });
      await answered;
    }
    expect(reader.seen).not.toHaveBeenCalled();
  });
});
