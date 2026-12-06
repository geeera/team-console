import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { provideRefusingHttp } from './refusing-http';

describe('provideRefusingHttp (#780 S3)', () => {
  it('fails every request before it reaches the network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    TestBed.configureTestingModule({ providers: [provideRefusingHttp()] });

    await expect(firstValueFrom(TestBed.inject(HttpClient).get('/api/v1/projects'))).rejects.toThrowError(
      'The design renderer makes no requests (GET)',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
