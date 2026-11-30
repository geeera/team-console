import { Hono } from 'hono';
import { errorFieldsOf, routePatternOf } from './log-fields';

describe('errorFieldsOf', () => {
  it('keeps the name and message of an error and drops its stack, cause and own fields', () => {
    const error = Object.assign(new TypeError('bad input', { cause: new Error('owner-login') }), {
      problem: { detail: 'octocat' },
    });

    const fields = errorFieldsOf(error);

    expect(fields).toEqual({ name: 'TypeError', message: 'bad input' });
    expect(JSON.stringify(fields)).not.toContain('octocat');
    expect(JSON.stringify(fields)).not.toContain('owner-login');
  });

  it('keeps a subclass name set by the subclass', () => {
    class GitHubishError extends Error {
      constructor() {
        super('refused');
        this.name = 'GitHubishError';
      }
    }

    expect(errorFieldsOf(new GitHubishError())).toEqual({ name: 'GitHubishError', message: 'refused' });
  });

  it('names a thrown non-error by its type only, never its value', () => {
    expect(errorFieldsOf('octocat@example.com')).toEqual({ name: 'non-error', message: 'string' });
    expect(errorFieldsOf({ login: 'octocat' })).toEqual({ name: 'non-error', message: 'object' });
    expect(errorFieldsOf(undefined)).toEqual({ name: 'non-error', message: 'undefined' });
  });
});

describe('routePatternOf', () => {
  async function patternFor(path: string): Promise<string[]> {
    const seen: string[] = [];
    const app = new Hono();
    app.use('/api/*', async (c, next) => {
      seen.push(`middleware ${routePatternOf(c)}`);
      await next();
    });
    app.get('/api/v1/projects/:slug/issues/:number', (c) => {
      seen.push(`handler ${routePatternOf(c)}`);
      return c.text('ok');
    });
    app.notFound((c) => {
      seen.push(`not found ${routePatternOf(c)}`);
      return c.text('missing', 404);
    });
    await app.request(path);
    return seen;
  }

  it('answers the registered pattern, never the slug or number, from the handler and from a middleware', async () => {
    const seen = await patternFor('/api/v1/projects/secret-customer/issues/42');

    expect(seen).toEqual([
      'middleware /api/v1/projects/:slug/issues/:number',
      'handler /api/v1/projects/:slug/issues/:number',
    ]);
  });

  it('answers the widest pattern that matched for a path no route serves', async () => {
    const seen = await patternFor('/api/v1/secret-customer');

    expect(seen).toEqual(['middleware /api/*', 'not found /api/*']);
  });

  it('answers unmatched when no route matched at all', async () => {
    const seen = await patternFor('/secret-customer');

    expect(seen).toEqual(['not found unmatched']);
  });
});
