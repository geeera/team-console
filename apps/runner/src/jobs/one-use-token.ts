import { RunnerApiError } from '../client/runner-client';

/**
 * The life of a token the console gives the runner for one use (#1371): asked for, used once, revoked whatever came of
 * the use, and its use reported. The token stays in this process; what it is used for is the caller's.
 */

const REPORT_ATTEMPTS = 2;

export interface TokenGrant {
  readonly tokenId: string;
  readonly token: string;
}

/** The console's answer: a token, or the id of one it gave this runner earlier and still counts as live. */
export type TokenAnswer<Grant extends TokenGrant> =
  { readonly kind: 'token'; readonly grant: Grant } | { readonly kind: 'live'; readonly tokenId: string };

export interface OneUseTokenDeps<Grant extends TokenGrant, Use extends object> {
  /** What errors call the token, e.g. `push token`. */
  readonly name: string;
  readonly ask: () => Promise<TokenAnswer<Grant>>;
  readonly settle: (tokenId: string, input: Use & { readonly revoked: boolean }) => Promise<void>;
  /** Whether the token is dead. */
  readonly revoke: (token: string) => Promise<boolean>;
  /** The use reported for a token that was lost on its way to this runner. */
  readonly lost: Use;
  /** Throws once the job has ended: no token is asked for after that. */
  readonly assertRunning: () => void;
  /** A failure that changes nothing for the job: a revoke GitHub did not take, a report the console did not. */
  readonly onError: (error: unknown) => void;
}

interface LiveToken {
  readonly grant: TokenGrant;
  revoked: Promise<boolean> | null;
}

interface Report<Use> {
  readonly tokenId: string;
  readonly input: Use & { readonly revoked: boolean };
}

export class OneUseToken<Grant extends TokenGrant, Use extends object> {
  private live: LiveToken | null = null;
  private unreported: Report<Use> | null = null;

  constructor(private readonly deps: OneUseTokenDeps<Grant, Use>) {}

  /**
   * A token given to this runner that it does not hold was lost on the way: reported as `lost`, then asked for once
   * more. `null` when an earlier one is live even then.
   */
  async ask(): Promise<Grant | null> {
    const { deps } = this;
    await this.reportAgain();
    deps.assertRunning();
    const first = await deps.ask();
    if (first.kind === 'token') {
      return first.grant;
    }
    await this.report({ tokenId: first.tokenId, input: { ...deps.lost, revoked: false } });
    deps.assertRunning();
    const second = await deps.ask();
    return second.kind === 'token' ? second.grant : null;
  }

  /**
   * Everything the token is for. Whatever happens in `work`, the token is revoked and its use reported before this
   * returns: `unused`, or what `work` noted last.
   */
  async use(grant: Grant, unused: Use, work: (note: (use: Use) => void) => Promise<void>): Promise<void> {
    this.live = { grant, revoked: null };
    let use = unused;
    try {
      await work((noted) => {
        use = noted;
      });
    } finally {
      const revoked = await this.revokeLive();
      this.live = null;
      await this.report({ tokenId: grant.tokenId, input: { ...use, revoked } });
    }
  }

  /** Once per token, however many ask: the job's end and the use's own end can meet here. */
  async revokeLive(): Promise<boolean> {
    const { live } = this;
    if (live === null) {
      return false;
    }
    live.revoked ??= this.deps.revoke(live.grant.token).then((revoked) => {
      if (!revoked) {
        this.deps.onError(
          new Error(`${this.deps.name} ${live.grant.tokenId} was not revoked; it ends at its expiry`),
        );
      }
      return revoked;
    });
    return live.revoked;
  }

  /** Sends a report the console did not take before; also called at the job's end. */
  async reportAgain(): Promise<void> {
    if (this.unreported !== null) {
      await this.report(this.unreported);
    }
  }

  /** A report the console did not take is kept for `reportAgain`. */
  private async report(report: Report<Use>): Promise<void> {
    const { settle, onError } = this.deps;
    this.unreported = report;
    for (let attempt = 1; attempt <= REPORT_ATTEMPTS; attempt += 1) {
      try {
        await settle(report.tokenId, report.input);
        this.unreported = null;
        return;
      } catch (error: unknown) {
        onError(error);
        if (error instanceof RunnerApiError && error.status < 500 && error.status !== 429) {
          // Refused for good: another report stands, or its time is over.
          this.unreported = null;
          return;
        }
      }
    }
  }
}
