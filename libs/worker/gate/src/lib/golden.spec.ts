import type { TeamGates } from '@shared/contracts';
import prGate from '../../fixtures/pr-gate.json';
import review from '../../fixtures/review.json';
import { ciOnlyAllowed } from './ci-only';
import { composeGate, linkedItemReasons } from './compose';
import { GateConfigError, GatePolicyInvalid } from './errors';
import { itemRef, itemRefs, namesItem } from './item-refs';
import { codeChanges, globRegex, securityReasons } from './paths';
import { PR_FILES_LIMIT, policyFromGates, requiredVerdicts } from './policy';
import type { GateRole, ReviewPolicy } from './policy';
import { securityPathsFromText } from './project-yml';
import { gate, latestVerdicts, verdictOf } from './verdicts';
import type { GitHubReview } from './verdicts';

// Golden fixtures written by fixtures/generate.py from the plugin itself (see its docstring). A failure here means
// the port and the plugin disagree: fix the port, never the fixture by hand.

type Outcome<T> =
  | { readonly result: T; readonly error?: undefined }
  | { readonly error: string; readonly result?: undefined };
type Paths = readonly string[] | { readonly runs: readonly (readonly [string, number])[] };

function pathsOf(paths: Paths): string[] {
  return Array.isArray(paths)
    ? [...(paths as readonly string[])]
    : (paths as { runs: readonly (readonly [string, number])[] }).runs.flatMap(([path, times]) =>
        Array<string>(times).fill(path),
      );
}

function expectOutcome<T>(run: () => T, expected: Outcome<T>): void {
  if (expected.error !== undefined) {
    expect(run).toThrow(GateConfigError);
    expect(run).toThrow(expected.error);
    return;
  }
  expect(run()).toEqual(expected.result);
}

/** What the plugin serialised: no `undefined` members. */
function asJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

describe('fixture provenance', () => {
  it.each([review, prGate])('records the plugin commit and a digest of each source file', (doc) => {
    expect(doc.source.repo).toBe('geeera/product-team-plugin');
    expect(doc.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(doc.source.sha256)).toEqual([
      'scripts/pr',
      'scripts/ptlib/review.py',
      'scripts/ptlib/project.py',
      'scripts/ptlib/teamconfig.py',
      'tests/test_review.py',
    ]);
    for (const digest of Object.values(doc.source.sha256)) {
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('both fixtures come from the same plugin commit', () => {
    expect(prGate.source).toEqual(review.source);
  });

  it('agrees with the plugin on the file-listing cap', () => {
    expect(review.pr_files_limit).toBe(PR_FILES_LIMIT);
  });
});

describe('security_reasons', () => {
  it.each(review.security_reasons)('$paths labels=$labels globs=$security_paths', (c) => {
    expectOutcome(() => securityReasons(c.paths, c.labels, c.security_paths), c as Outcome<string[]>);
  });
});

describe('glob_regex', () => {
  it.each(review.glob_regex)('$pattern on $path ($what)', (c) => {
    expectOutcome(() => globRegex(c.pattern, c.what ?? undefined).test(c.path), c as Outcome<boolean>);
  });
});

describe('code_changes', () => {
  it.each(review.code_changes)('$paths', (c) => {
    expectOutcome(() => codeChanges(c.paths, c.code_paths), c as Outcome<string[]>);
  });
});

describe('required_verdicts', () => {
  it.each(review.required_verdicts)('policy $policy.qa/$policy.reviewer, security $security', (c) => {
    expectOutcome(
      () => requiredVerdicts(c.policy as ReviewPolicy, pathsOf(c.paths as Paths), c.security),
      c as Outcome<ReturnType<typeof requiredVerdicts>>,
    );
  });
});

describe('policy from the console gates', () => {
  it.each(review.policy_from_gates)('revision $revision', (c) => {
    const run = () => policyFromGates(c.gates as TeamGates, c.revision);
    if (c.error) {
      expect(run).toThrow(GatePolicyInvalid);
      expect(run).toThrow(c.error.message);
      try {
        run();
      } catch (error) {
        expect(error).toMatchObject({ field: c.error.field, detail: c.error.detail });
      }
      return;
    }
    expect(run()).toEqual(c.result);
  });
});

describe('verdict lines', () => {
  it.each(review.verdict)('$line', (c) => {
    expect(verdictOf(c.line)).toEqual(c.result);
  });
});

describe('gate over GitHub reviews', () => {
  it.each(review.gate)('required $roles, security $security_required', (c) => {
    const reviews = c.reviews as GitHubReview[];
    const roles = c.roles as GateRole[];
    expect(asJson(gate(reviews, c.head_sha, c.security_required, c.reviewers, roles))).toEqual(c.result);
    expect(asJson(latestVerdicts(reviews, c.head_sha, c.reviewers))).toEqual(c.latest);
  });
});

describe('ci_only_allowed', () => {
  it.each(review.ci_only_allowed)('$head → $base', (c) => {
    expect(ciOnlyAllowed(c.head, c.base, c.files)).toBe(c.result);
  });
});

describe('security_paths in project.yml', () => {
  it.each(review.security_paths_from_text)('$text', (c) => {
    expectOutcome(() => securityPathsFromText(c.text), c as Outcome<string[]>);
  });
});

describe('item references', () => {
  it.each(review.item_refs)('$head | $title | $body', (c) => {
    expect(itemRefs(c.head, c.title, c.body, c.branch_only)).toEqual(c.result);
  });

  it.each(review.names_item)('$refs name $key', (c) => {
    expect(namesItem(c.refs, c.key)).toBe(c.result);
  });

  it.each(review.item_ref)('$raw', (c) => {
    expect(itemRef(c.raw)).toBe(c.result);
  });
});

describe('pr gate', () => {
  it('compares exactly the keys the console gate shares with it', () => {
    expect(prGate.keys).toEqual([
      'passed',
      'required',
      'verdicts',
      'missing',
      'why',
      'policy',
      'ci',
      'base',
      'head_sha',
      'security_reasons',
    ]);
  });

  it.each(prGate.cases)('$name', ({ input, output }) => {
    const items = input.items as readonly { readonly labels: readonly string[] }[];
    const report = composeGate({
      number: input.number,
      base: input.base,
      headSha: input.head_sha,
      gates: input.gates as TeamGates,
      revision: input.revision,
      paths: pathsOf(input.files as Paths),
      labels: items.flatMap((item) => item.labels),
      unknownReasons: linkedItemReasons(input.number, items.length),
      baseProjectYml: input.base_yml,
      verdicts: latestVerdicts(input.reviews as GitHubReview[], input.head_sha),
      ci: input.ci,
    });
    expect(asJson(report)).toEqual(output);
  });
});
