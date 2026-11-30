import { workspaceRoot } from '@nx/devkit';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';

/**
 * #859: Workers Logs keep every Worker log line for days, and the console becomes multi-tenant (#309). A Worker log
 * line never carries a caught error whole (its stack, cause and own fields: `errorFieldsOf` of `@worker/core` keeps
 * name and message), a request path (project slugs: `routePatternOf` logs the registered pattern), or a `login` or
 * `email` field. The redacting logger catches credentials; this pins the identifying data it cannot recognise.
 */

const WORKER_SOURCES = ['apps/api/src', 'apps/hooks/src', 'libs/worker'];
const LOG_METHODS = new Set(['info', 'warn', 'error']);
const IDENTIFYING_KEYS = new Set(['login', 'email']);
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.wrangler', 'coverage', 'fixtures']);

function filesUnder(relativeDir: string): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      if (SKIPPED_DIRS.has(entry)) {
        return [];
      }
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        return walk(full);
      }
      return entry.endsWith('.ts') && !entry.endsWith('.d.ts') ? [relative(workspaceRoot, full)] : [];
    });
  return walk(join(workspaceRoot, relativeDir));
}

const isShipped = (file: string): boolean => !/\.spec\.ts$/.test(file) && !file.includes('/testing/');

/** `logger.warn(…)`, `this.logger.warn(…)`, `deps.logger.warn(…)`, `c.get('logger').warn(…)`. */
function isLoggerCall(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !LOG_METHODS.has(callee.name.text)) {
    return false;
  }
  const receiver = callee.expression;
  if (ts.isIdentifier(receiver)) {
    return receiver.text === 'logger';
  }
  if (ts.isPropertyAccessExpression(receiver)) {
    return receiver.name.text === 'logger';
  }
  return (
    ts.isCallExpression(receiver) &&
    receiver.arguments.length === 1 &&
    ts.isStringLiteral(receiver.arguments[0] as ts.Expression) &&
    (receiver.arguments[0] as ts.StringLiteral).text === 'logger'
  );
}

/** The name is bound by an enclosing `catch (name)`: the caught value itself. */
function isCaughtValue(node: ts.Identifier): boolean {
  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if (ts.isCatchClause(current)) {
      const bound = current.variableDeclaration?.name;
      if (bound !== undefined && ts.isIdentifier(bound) && bound.text === node.text) {
        return true;
      }
    }
  }
  return false;
}

/** `c.req.path`, whatever the context is called. */
function isRequestPath(node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'path' &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'req'
  );
}

function propertyKeyOf(property: ts.ObjectLiteralElementLike): string | null {
  const name = property.name;
  return name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : null;
}

export function logHygieneProblemsOf(file: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  const report = (node: ts.Node, what: string): void => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    problems.push(`${file}:${line + 1}: ${what}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isLoggerCall(node)) {
      for (const fields of node.arguments.slice(1).filter(ts.isObjectLiteralExpression)) {
        for (const property of fields.properties) {
          const key = propertyKeyOf(property);
          if (key !== null && IDENTIFYING_KEYS.has(key)) {
            report(property, `logs \`${key}\``);
          }
          const value = ts.isShorthandPropertyAssignment(property)
            ? property.name
            : ts.isPropertyAssignment(property)
              ? property.initializer
              : null;
          if (value !== null && ts.isIdentifier(value) && isCaughtValue(value)) {
            report(property, `logs the caught \`${value.text}\` whole (use errorFieldsOf)`);
          }
          if (value !== null && isRequestPath(value)) {
            report(property, 'logs the request path (use routePatternOf)');
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return problems;
}

describe('Worker log hygiene (#859)', () => {
  it('no Worker log line carries a caught error whole, a request path, a login or an email', () => {
    const problems = WORKER_SOURCES.flatMap(filesUnder)
      .filter(isShipped)
      .flatMap((file) => logHygieneProblemsOf(file, readFileSync(join(workspaceRoot, file), 'utf8')));

    expect(problems).toEqual([]);
  });

  it.each([
    ['a caught error in shorthand', `try {} catch (error) { logger.error('x', { ...f, error }); }`],
    ['a caught error by name', `try {} catch (e) { this.logger.warn('x', { cause: e }); }`],
    ['the request path', `c.get('logger').warn('x', { path: c.req.path });`],
    ['a login', `deps.logger.info('x', { login: user.login });`],
    ['an email', `logger.info('x', { 'email': address });`],
  ])('flags %s', (_case, source) => {
    expect(logHygieneProblemsOf('probe.ts', source)).toHaveLength(1);
  });

  it.each([
    ['the reduced error', `try {} catch (error) { logger.error('x', { error: errorFieldsOf(error) }); }`],
    ['an error name', `try {} catch (error) { logger.error('x', { error: error.name }); }`],
    ['the route pattern', `logger.warn('x', { route: routePatternOf(c) });`],
    ['a non-logger call', `try {} catch (error) { report.error('x', { error }); }`],
  ])('passes %s', (_case, source) => {
    expect(logHygieneProblemsOf('probe.ts', source)).toEqual([]);
  });
});
