/** The plugin's `ValueError`: a policy or glob the gate cannot read unambiguously. The gate fails closed on it. */
export class GateConfigError extends Error {
  override readonly name: string = 'GateConfigError';
}

/** The plugin's `TeamConfigInvalid`: the console's `gates` hold something the gate cannot act on. */
export class GatePolicyInvalid extends GateConfigError {
  override readonly name = 'GatePolicyInvalid';

  constructor(
    readonly field: string,
    readonly detail: string,
  ) {
    super(`${field}: ${detail}`);
  }
}
