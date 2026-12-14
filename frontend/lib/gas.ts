/**
 * Gas limit to send for an estimate made a moment before the transaction lands: the price can move in between, and a
 * swap or a run then takes a longer path. The room is 30% of the estimate, at least BASE. Only the gas used is paid.
 */
export const BASE = 100_000n;

export function withHeadroom(estimate: bigint): bigint {
  const pct = (estimate * 3n) / 10n;
  return estimate + (pct > BASE ? pct : BASE);
}
