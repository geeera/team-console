import { DOCUMENT } from '@angular/common';
import { HttpResponse, type HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { DeviceReader } from '@console/shared/platform';
import { READER_ID_HEADER } from '@shared/contracts';
import { tap } from 'rxjs';
import { isApiRequest } from './api-request';

/**
 * Tells `DeviceReader` who each successful `/api` answer was made for, before anyone reads the answer. Failures say
 * nothing about the reader, nor does an answer without the header.
 */
export const readerInterceptor: HttpInterceptorFn = (request, next) => {
  if (!isApiRequest(request.url, inject(DOCUMENT))) {
    return next(request);
  }
  const reader = inject(DeviceReader);
  const askedAt = reader.askedAt();
  return next(request).pipe(
    tap((event) => {
      if (event instanceof HttpResponse) {
        reader.seen(event.headers.get(READER_ID_HEADER), askedAt);
      }
    }),
  );
};
