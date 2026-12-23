import { HttpErrorResponse } from '@angular/common/http';
import { ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { DecisionLogEpicsDto } from '@shared/contracts';
import { DecisionLogApi, UnexpectedDecisionLogResponse } from './decision-log.api';
import { EpicFacets } from './epic-facets';

const facetsOf = (project: string, truncated: boolean): DecisionLogEpicsDto => ({
  projects: [{ project, epics: [{ number: 1, key: null, title: null }] }],
  truncated,
});

describe('EpicFacets (#1482)', () => {
  const epics = vi.fn<(project: string | null) => Promise<DecisionLogEpicsDto>>();
  const handleError = vi.fn();
  let facets: EpicFacets;

  beforeEach(() => {
    epics.mockReset();
    handleError.mockReset();
    TestBed.configureTestingModule({
      providers: [
        EpicFacets,
        { provide: DecisionLogApi, useValue: { epics } },
        { provide: ErrorHandler, useValue: { handleError } },
      ],
    });
    facets = TestBed.inject(EpicFacets);
  });

  it('reads no project alone while the whole list is complete', async () => {
    epics.mockResolvedValue(facetsOf('acme', false));
    await facets.load();
    await facets.complete('zeta');
    expect(epics).toHaveBeenCalledExactlyOnceWith(null);
    expect(facets.of('zeta')).toEqual(facetsOf('acme', false));
  });

  it('reads a chosen project once when the whole list was cut, still cut only if its own is', async () => {
    epics.mockResolvedValueOnce(facetsOf('acme', true)).mockResolvedValueOnce(facetsOf('zeta', true));
    await facets.load();
    expect(facets.isTruncated(null)).toBe(true);
    await Promise.all([facets.complete('zeta'), facets.complete('zeta')]);
    await facets.complete('zeta');
    expect(epics).toHaveBeenCalledTimes(2);
    expect(facets.of('zeta')).toEqual(facetsOf('zeta', true));
    expect(facets.isTruncated('zeta')).toBe(true);
  });

  it('keeps what it has when a read fails, and asks again for that project the next time', async () => {
    epics
      .mockResolvedValueOnce(facetsOf('acme', true))
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }))
      .mockResolvedValueOnce(facetsOf('zeta', false));
    await facets.load();
    await facets.complete('zeta');
    expect(facets.isTruncated('zeta')).toBe(true);
    expect(handleError).not.toHaveBeenCalled();
    await facets.complete('zeta');
    expect(facets.isTruncated('zeta')).toBe(false);
  });

  it('reports an answer of the wrong shape', async () => {
    epics.mockRejectedValue(new UnexpectedDecisionLogResponse('/api/v1/decisions/epics'));
    await facets.load();
    expect(facets.of(null)).toBeNull();
    expect(handleError).toHaveBeenCalledOnce();
  });
});
