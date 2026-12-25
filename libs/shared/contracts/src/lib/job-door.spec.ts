import { jobProjectDoorPathOf } from './job-door';

const JOB = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

describe('jobProjectDoorPathOf (#1616)', () => {
  it('moves a project call under the job, its query kept', () => {
    expect(jobProjectDoorPathOf(JOB, '/api/v1/projects/acme/items/TC-1?x=/api/v1/projects/b/y')).toBe(
      `/api/v1/runner/jobs/${JOB}/project/items/TC-1?x=/api/v1/projects/b/y`,
    );
  });

  it.each([
    ['the project itself', JOB, '/api/v1/projects/acme'],
    ['a trailing slash alone', JOB, '/api/v1/projects/acme/'],
    ['another route', JOB, '/api/v1/overview'],
    ['a job id that is no ULID', '../x', '/api/v1/projects/acme/items'],
  ])('answers null for %s', (_case, job, path) => {
    expect(jobProjectDoorPathOf(job, path)).toBeNull();
  });
});
