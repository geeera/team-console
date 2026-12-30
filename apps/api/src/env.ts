import type { WorkerBaseEnv } from '@worker/core';

/** Bindings of the `api` Worker. Vars are in wrangler.jsonc; secrets only in `wrangler secret`. */
export interface ApiEnv extends WorkerBaseEnv {
  readonly ASSETS: Fetcher;
  /**
   * Files on tasks, comments and chat messages (#1555, ADR 0016): the environment's private R2 bucket. Bound
   * on dev only so far (wrangler.jsonc); without it `GET …/attachments/limits` answers `enabled: false` and every
   * other attachment route 503 `attachments-off`.
   */
  readonly FILES?: R2Bucket;
  /** Secret (`wrangler secret put`, #7/#8): the Access login identity is never committed to this public repo. */
  readonly OWNER_EMAIL?: string;
  /** Non-secret vars, empty in the repository; #21/#25 fill them per environment. */
  readonly ACCESS_TEAM_DOMAIN: string;
  readonly ACCESS_AUD: string;
  /** `'true'` on dev/stage for Playwright's service token, `'false'` in production (ignored there anyway). */
  readonly ALLOW_SERVICE_TOKEN: string;
  /** The one service token client id (`common_name`) accepted on dev/stage; not a secret, empty in the repository. */
  readonly ACCESS_SERVICE_TOKEN_ID: string;
  /** `local` only via the `--var` flag of `nx serve api` / the Dockerfile; the bypass also needs ENVIRONMENT=local. */
  readonly AUTH_MODE?: string;
  /** `true` swaps api.github.com for the fixture GitHub of `@worker/github`; honoured only with ENVIRONMENT=local. */
  readonly GITHUB_MOCK?: string;
  /**
   * A loopback origin of a fake GitHub for github.com and api.github.com (`http://127.0.0.1:9999`); honoured only
   * with ENVIRONMENT=local, passed only as `--var` (tools/workspace-checks keeps it out of every `env.*` block).
   */
  readonly GITHUB_FAKE_ORIGIN?: string;
  /**
   * A loopback origin of the fake routines API (`http://127.0.0.1:9998`, `nx run api:fake-routines`) that "Run now"
   * (#114) fires instead of api.anthropic.com; honoured only with ENVIRONMENT=local, passed only as `--var`.
   */
  readonly ROUTINES_FAKE_ORIGIN?: string;
  /**
   * Non-secret vars of the console's GitHub App (ADR 0003 decision 7): empty in the repository, passed by
   * deploy.yml as `--var` from the GitHub Environment (`CONSOLE_GITHUB_APP_ID`, `CONSOLE_GITHUB_APP_CLIENT_ID`).
   */
  readonly GITHUB_APP_ID: string;
  readonly GITHUB_APP_CLIENT_ID: string;
  /** The only GitHub login the owner connection accepts (#59). */
  readonly OWNER_GITHUB_LOGIN: string;
  /** Secret: the app's key as PKCS#8 PEM; mints read-only installation tokens (#9). */
  readonly GITHUB_APP_PRIVATE_KEY?: string;
  /** Secret: OAuth client secret of the app, for the owner connection (#59). */
  readonly GITHUB_APP_CLIENT_SECRET?: string;
  /** Secret: 32 random bytes (base64); HKDF master key for the owner token pair at rest (#59). */
  readonly TOKEN_ENCRYPTION_KEY?: string;
  /** Secret (#11): the VAPID private scalar, base64url. Signs the push JWT; never logged or returned. */
  readonly VAPID_PRIVATE_KEY?: string;
  /** Non-secret var (#11): the VAPID public key, empty in the repository; deploy.yml passes `vars.VAPID_PUBLIC_KEY`. */
  readonly VAPID_PUBLIC_KEY?: string;
  /** Non-secret var (#11): the JWT `sub`, an https URL (never the owner's e-mail in this public repo). */
  readonly VAPID_SUBJECT?: string;
  /**
   * A loopback origin of the fake push service (`http://127.0.0.1:9997`, `nx run api:fake-push`) that pushes go to
   * instead of Apple, FCM or Mozilla; honoured only with ENVIRONMENT=local, passed only as `--var`.
   */
  readonly PUSH_FAKE_ORIGIN?: string;
  /**
   * Non-secret vars (#467, ADR 0008 decision 8): the runner release the console names on `GET /api/v1/runner/release`
   * and the signed minimum below which a runner refuses to run; empty in the repository until 2-B publishes one.
   * The runner verifies the release against the trust root pinned in its binary, never against these values.
   */
  readonly RUNNER_RELEASE_VERSION?: string;
  readonly RUNNER_MINIMUM_VERSION?: string;
  /**
   * Non-secret var (#634 PR 5, S1): the named release's `SHA256SUMS` text, the sums the macOS install one-liner checks
   * a download against. deploy.yml refuses to deploy unless it equals the attested file of `RUNNER_RELEASE_VERSION`;
   * the Worker still refuses any value that is not exactly that release's four lines (`releaseSumsOf`).
   */
  readonly RUNNER_RELEASE_SHA256SUMS?: string;
  /**
   * Non-secret var (#634 PR 7, R-LNX): the digest (`sha256:<64 hex>`) of `RUNNER_RELEASE_VERSION`'s runner image, which
   * the Linux one command pulls by. deploy.yml refuses to deploy unless `gh attestation verify` proves the release
   * workflow built that digest from the version's tag; the Worker refuses any other shape (`isImageDigest`).
   */
  readonly RUNNER_RELEASE_IMAGE_DIGEST?: string;
  /**
   * Non-secret var, the kill switch of the Actions setup's write path (#759, security note): only the exact value
   * `true` lets the `workflow-pr` mint (Contents, Workflows and Pull requests write) run. `false` on stage and
   * production until a reviewed change turns each on; unset is off. Set by `wrangler.jsonc` alone, never by `--var`
   * or a secret. The operator's stop in D1 switches the path off without a deploy (ADR 0008,
   * "Amendment (#759)").
   */
  readonly ALLOW_ACTIONS_SETUP_WRITE?: string;
  /**
   * Non-secret var, the switch of push tokens for `task` jobs (#1371, ADR 0008 "Amendment (#1371)"): only the exact
   * value `true` lets `POST /runner/jobs/:id/vcs-token` mint a `job-push` token (Contents write on one repository).
   * `false` in every environment until a reviewed change turns one on; unset or anything else is off. Set by
   * `wrangler.jsonc` alone, never by `--var` or a secret. The operator's stop `job-push-token` in D1 switches it off
   * without a deploy.
   */
  readonly ALLOW_JOB_PUSH_TOKENS?: string;
  /**
   * Non-secret var, the switch of read tokens for a runner's git (#1695, ADR 0008 "Amendment (#1695)"): only the exact
   * value `true` lets `POST /runner/jobs/:id/read-token` mint a `job-read` token (Contents read on one repository).
   * `false` in every environment until a reviewed change turns one on. Set by `wrangler.jsonc` alone, never by `--var`
   * or a secret. The operator's stop `job-read-token` in D1 switches it off without a deploy.
   */
  readonly ALLOW_JOB_READ_TOKENS?: string;
  /**
   * Non-secret var (#1559): only the exact value `true` makes the console show its owners the "Stop everything" button
   * and take a new stop (409 `account-stop-off` otherwise). The resume does not look at it, so a stopped account can
   * always be resumed. `false` in every environment until a reviewed change turns one on.
   */
  readonly ACCOUNT_STOP_OFFERED?: string;
  /**
   * Non-secret var (#759): this console's public origin, baked into the rendered runner workflow as `TC_CONSOLE_URL`.
   * An `https` origin with no port or path (`isConsoleOrigin`), and it must equal the origin the request arrived on,
   * else `GET …/actions-setup/workflow` answers 503 `console-origin-misconfigured`. Never taken from a request.
   */
  readonly CONSOLE_PUBLIC_ORIGIN?: string;
  /**
   * Non-secret var (#1556 T10): whose link records the GitHub-tracker merge judgement trusts, a JSON object of a
   * repository's numeric GitHub id to the team app's bot login (`{"123": "acme-team[bot]"}`), set in wrangler.jsonc.
   * Absent, malformed or without the repository: SECURITY is always required there (`gate/link-recorders.ts`).
   */
  readonly LINK_RECORDERS?: string;
  /**
   * An `https` origin (no port) a local stack stands in as its public origin (#800): the rendered runner workflow
   * names it and a loopback request counts as arriving on it, so the Actions readiness check can pass on localhost.
   * Honoured only with ENVIRONMENT=local, passed only as `--var` (tools/workspace-checks keeps it out of every
   * `env.*` block); everywhere else `CONSOLE_PUBLIC_ORIGIN` is the only origin.
   */
  readonly LOCAL_CONSOLE_ORIGIN?: string;
  /**
   * A JSON Web Key Set that stands in for GitHub's Actions OIDC keys (#668), so specs and the local integration run
   * sign their own tokens. Honoured only with ENVIRONMENT=local, passed only as `--var` (tools/workspace-checks keeps
   * it out of every `env.*` block); everywhere else the keys are GitHub's.
   */
  readonly ACTIONS_OIDC_JWKS?: string;
  // `ROUTINE_TOKEN_<SLUG>` secrets (one per project, #26) have names only known at run time; the registry (#15)
  // tests their presence by name and never reads a value into anything it returns.
  // `SLOT_TOKEN_<SLUG>_<SLOT>` (a routine's API-trigger bearer) and `SLOT_ROUTINE_<SLUG>_<SLOT>` (its `trig_…` id),
  // `<SLOT>` ∈ PM | DEV | QA (#114, `slotSecretNames` in @shared/contracts): read by name at run time in
  // `routes/team-commands.ts`; the token goes only into the Authorization header of the fire request.
}
