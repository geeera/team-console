import type { KeyObject } from 'node:crypto';
import {
  ed25519JwkThumbprintOf,
  type RegisterRoleKeyInput,
  type ReviewJobRole,
  type RoleKeyDto,
  type RunnerSelfDto,
} from '@shared/contracts';
import { RunnerApiError } from '../client/runner-client';
import type { RoleKeyStore } from '../config/role-key';
import { generateRunnerKey, publicJwkOf } from '../config/runner-key';
import { KeyedLock } from '../host/keyed-lock';

/**
 * The runner's role keys at work (#1104, Phase 2-C S3): the key a `review` job of a role signs its verdict with, made
 * and registered lazily at the first such job (owner decision D2). A key the console already lists as live
 * (`GET /runner/self` `roleKeys`, by RFC 7638 thumbprint) is used as it is and never registered again; one it does
 * not list is registered (idempotent on the thumbprint). A key the owner revoked is replaced by a fresh one. A
 * different live key of the role is never overwritten here: that is the operator's `role-keys rotate`, so two
 * processes on one home never take the role from each other.
 */

/** What a verdict is signed with: the key and the id the console knows it by. Held by the runner process only. */
export interface SigningKey {
  readonly id: number;
  readonly role: ReviewJobRole;
  readonly privateKey: KeyObject;
}

export interface RoleKeyConsole {
  self(): Promise<RunnerSelfDto>;
  registerRoleKey(input: RegisterRoleKeyInput): Promise<RoleKeyDto>;
}

/** Why no key could be made ready; the run-job notice names the reason, never a key or the console's body. */
export type RoleKeyProblem = 'role-key-mismatch' | 'role-key-store' | 'role-key-console';

export class RoleKeyError extends Error {
  constructor(
    readonly reason: RoleKeyProblem,
    message: string,
  ) {
    super(message);
    this.name = 'RoleKeyError';
  }
}

/** How the key came to be ready, for the job's notice: `registered` is a new row on the console, `live` none. */
export type RoleKeyReadiness = 'live' | 'registered';

export class RoleKeyring {
  // Two reviews of one role that start together would else make and store a key each (ADR 0014 section 1).
  private readonly lock = new KeyedLock();

  constructor(
    private readonly store: RoleKeyStore,
    private readonly console: RoleKeyConsole,
  ) {}

  get storeKind(): RoleKeyStore['kind'] {
    return this.store.kind;
  }

  /** The role's key, registered and live on the console, ready to sign. */
  async keyFor(role: ReviewJobRole): Promise<{ key: SigningKey; readiness: RoleKeyReadiness }> {
    return await this.lock.run(role, () => this.readyKeyOf(role));
  }

  private async readyKeyOf(role: ReviewJobRole): Promise<{ key: SigningKey; readiness: RoleKeyReadiness }> {
    const local = await this.load(role);
    if (local === null) {
      return { key: await this.create(role, { replace: false }), readiness: 'registered' };
    }
    const thumbprint = await ed25519JwkThumbprintOf(publicJwkOf(local));
    const live = await this.liveKeyOf(role);
    if (live?.thumbprint === thumbprint) {
      return { key: { id: live.id, role, privateKey: local }, readiness: 'live' };
    }
    try {
      const registered = await this.register(role, local, false);
      return { key: { id: registered.id, role, privateKey: local }, readiness: 'registered' };
    } catch (error: unknown) {
      if (error instanceof RunnerApiError && error.problem === 'role-key-revoked') {
        // The owner revoked this key (or rotation retired it): it never signs again, so a fresh one takes its place.
        return { key: await this.create(role, { replace: true }), readiness: 'registered' };
      }
      throw this.problemOf(error, role);
    }
  }

  /**
   * `role-keys rotate <role>` (runbook): a new key replaces the live one on the console in one batch (`rotate: true`),
   * then locally. A review still in flight with the old key gets 403 `verdict-key` and fails; the next one signs.
   */
  async rotate(role: ReviewJobRole): Promise<SigningKey> {
    const { privateKey } = generateRunnerKey();
    let registered: RoleKeyDto;
    try {
      registered = await this.register(role, privateKey, true);
    } catch (error: unknown) {
      throw this.problemOf(error, role);
    }
    await this.save(role, privateKey, true);
    return { id: registered.id, role, privateKey };
  }

  private async create(role: ReviewJobRole, options: { replace: boolean }): Promise<SigningKey> {
    const { privateKey } = generateRunnerKey();
    // Stored before it is registered: a registered key nobody holds could never sign, a held one is registered next time.
    await this.save(role, privateKey, options.replace);
    try {
      const registered = await this.register(role, privateKey, false);
      return { id: registered.id, role, privateKey };
    } catch (error: unknown) {
      throw this.problemOf(error, role);
    }
  }

  private async liveKeyOf(role: ReviewJobRole): Promise<RoleKeyDto | null> {
    let self: RunnerSelfDto;
    try {
      self = await this.console.self();
    } catch (error: unknown) {
      throw this.problemOf(error, role);
    }
    // An older console names no keys: unknown, so the key is registered, which is idempotent.
    return self.roleKeys?.find((key) => key.role === role) ?? null;
  }

  private async register(role: ReviewJobRole, privateKey: KeyObject, rotate: boolean): Promise<RoleKeyDto> {
    return await this.console.registerRoleKey({ role, publicKeyJwk: publicJwkOf(privateKey), rotate });
  }

  private async load(role: ReviewJobRole): Promise<KeyObject | null> {
    try {
      return await this.store.load(role);
    } catch (error: unknown) {
      throw new RoleKeyError('role-key-store', `the ${role} key could not be read: ${messageOf(error)}`);
    }
  }

  private async save(role: ReviewJobRole, privateKey: KeyObject, replace: boolean): Promise<void> {
    try {
      await this.store.save(role, privateKey, { replace });
    } catch (error: unknown) {
      throw new RoleKeyError('role-key-store', `the ${role} key could not be stored: ${messageOf(error)}`);
    }
  }

  private problemOf(error: unknown, role: ReviewJobRole): RoleKeyError {
    if (error instanceof RoleKeyError) {
      return error;
    }
    if (error instanceof RunnerApiError && error.problem === 'role-key-exists') {
      return new RoleKeyError(
        'role-key-mismatch',
        `the console holds another live ${role} key for this runner than the one stored here; run \`team-console-runner role-keys rotate ${role}\` (docs/runbooks/runner.md › Role keys)`,
      );
    }
    return new RoleKeyError(
      'role-key-console',
      `the ${role} key could not be registered: ${messageOf(error)}`,
    );
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'unknown error');
