import { HttpBackend, type HttpEvent, type HttpRequest, provideHttpClient } from '@angular/common/http';
import type { EnvironmentProviders, Provider } from '@angular/core';
import { throwError, type Observable } from 'rxjs';

/** The renderer makes no request by construction (#780 S3): whatever asks for one gets an error, not the network. */
export class RefusingHttpBackend implements HttpBackend {
  handle(request: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
    return throwError(() => new Error(`The design renderer makes no requests (${request.method})`));
  }
}

export function provideRefusingHttp(): (Provider | EnvironmentProviders)[] {
  return [provideHttpClient(), { provide: HttpBackend, useClass: RefusingHttpBackend }];
}
