import { randomUUID } from "node:crypto";

export type ReserveConfig = {
  api: string;
  apiKey: string;
  agentId: string;
  grant: string;
  asset: string;
  chain: string;
  decimals: number;
  desk: `0x${string}`;
  actAt: number;
  target: number;
  maxPerTopUp: number;
  minTopUp: number;
};

export type Pending = {
  key: string;
  body: {
    asset: string;
    amount: string;
    chain: string;
    recipient: string;
  };
  correlationId: string | null;
  since: number;
};

export type Store = {
  read(): Pending | null;
  write(p: Pending | null): void;
};

export type Outcome = {
  did: "nothing" | "sent" | "waiting" | "arrived" | "refused" | "stuck";
  why: string;
  usd?: number;
};

type View = {
  health: number;
  debtUsd: number;
  threshold: number;
  idleUsd: number;
};

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function invalid(name: string): never {
  throw new Error(`Invalid or missing ${name}`);
}

export function fromEnv(
  env: Record<string, string | undefined>,
): ReserveConfig | null {
  if (env.RESERVE_API_KEY === undefined) return null;

  function required(name: string): string {
    const value = env[name]?.trim();
    if (!value || /[\r\n]/.test(value)) invalid(name);
    return value;
  }

  function numeric(name: string): number {
    const raw = required(name);
    if (!/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) {
      invalid(name);
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) invalid(name);
    return value;
  }

  const apiKey = required("RESERVE_API_KEY");
  const api = required("RESERVE_API");

  try {
    const url = new URL(api);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      invalid("RESERVE_API");
    }
  } catch {
    invalid("RESERVE_API");
  }

  const agentId = required("RESERVE_AGENT_ID");
  const grant = required("RESERVE_GRANT");
  const asset = required("RESERVE_ASSET");
  const chain = required("RESERVE_CHAIN");
  const decimals = numeric("RESERVE_DECIMALS");
  const desk = required("RESERVE_DESK");
  const actAt = numeric("RESERVE_ACT_AT");
  const target = numeric("RESERVE_TARGET");
  const maxPerTopUp = numeric("RESERVE_MAX_USD");
  const minTopUp = numeric("RESERVE_MIN_USD");

  if (agentId === "." || agentId === ".." || /\s/.test(agentId)) {
    invalid("RESERVE_AGENT_ID");
  }
  if (/\s/.test(asset)) invalid("RESERVE_ASSET");
  if (/\s/.test(chain)) invalid("RESERVE_CHAIN");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    invalid("RESERVE_DECIMALS");
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(desk) || /^0x0{40}$/.test(desk)) {
    invalid("RESERVE_DESK");
  }
  if (actAt <= 1) invalid("RESERVE_ACT_AT");
  if (target <= actAt) invalid("RESERVE_TARGET");
  if (maxPerTopUp <= 0) invalid("RESERVE_MAX_USD");
  if (minTopUp <= 0 || minTopUp > maxPerTopUp) {
    invalid("RESERVE_MIN_USD");
  }
  if (units(maxPerTopUp, decimals) < units(minTopUp, decimals, true)) {
    invalid("RESERVE_MAX_USD");
  }

  return {
    api: api.replace(/\/+$/, ""),
    apiKey,
    agentId,
    grant,
    asset,
    chain,
    decimals,
    desk: desk as `0x${string}`,
    actAt,
    target,
    maxPerTopUp,
    minTopUp,
  };
}

export function needed(
  health: number,
  debtUsd: number,
  threshold: number,
  target: number,
): number {
  if (debtUsd <= 0 || health >= target) return 0;

  if (
    ![health, debtUsd, threshold, target].every(Number.isFinite) ||
    threshold <= 0 ||
    threshold > 1 ||
    health < 0
  ) {
    throw new Error("Invalid loan view");
  }

  return Math.max(0, ((target - health) * debtUsd) / threshold);
}

// Decimal fractions avoid losing atomic units to floating-point subtraction.
type Fraction = { n: bigint; d: bigint };

function fraction(value: number): Fraction {
  const [mantissa = "", exponent = "0"] = value.toString().split("e");
  const [whole = "", part = ""] = mantissa.split(".");
  const scale = part.length - Number(exponent);
  const digits = BigInt(whole + part);

  return scale >= 0
    ? { n: digits, d: 10n ** BigInt(scale) }
    : { n: digits * 10n ** BigInt(-scale), d: 1n };
}

function units(value: number, decimals: number, roundUp = false): bigint {
  const { n, d } = fraction(value);
  const scaled = n * 10n ** BigInt(decimals);
  return (scaled + (roundUp ? d - 1n : 0n)) / d;
}

function requiredUnits(view: View, config: ReserveConfig): bigint {
  const h = fraction(view.health);
  const t = fraction(config.target);
  const debt = fraction(view.debtUsd);
  const threshold = fraction(view.threshold);
  const idle = fraction(Math.max(0, view.idleUsd));

  const gap = t.n * h.d - h.n * t.d;
  const numerator = gap * debt.n * threshold.d;
  const denominator = t.d * h.d * debt.d * threshold.n;
  const remaining = numerator * idle.d - idle.n * denominator;

  if (remaining <= 0n) return 0n;

  return (
    (remaining * 10n ** BigInt(config.decimals)) /
    (denominator * idle.d)
  );
}

function minimum(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

type Reply = {
  status: number;
  ok: boolean;
  data: JsonObject;
};

const waiting = (): Outcome => ({
  did: "waiting",
  why: "Pending confirmation",
});

const nothing = (): Outcome => ({
  did: "nothing",
  why: "No action required",
});

// Share the lock across instances using the same store in this process.
const active = new WeakSet<Store>();

export class Reserve {
  readonly #c: ReserveConfig;
  readonly #store: Store;

  constructor(c: ReserveConfig, store: Store) {
    this.#c = { ...c, api: c.api.replace(/\/+$/, "") };
    this.#store = store;
  }

  #agentPath(action: string): string {
    return `/v1/agents/${encodeURIComponent(this.#c.agentId)}/${action}`;
  }

  async #request(path: string, pending?: Pending): Promise<Reply> {
    const headers: Record<string, string> = {
      "X-API-Key": this.#c.apiKey,
      Accept: "application/json",
    };

    const init: RequestInit = {
      method: pending ? "POST" : "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    };

    if (pending) {
      headers["Content-Type"] = "application/json";
      headers["X-Grant-Token"] = this.#c.grant;
      headers["Idempotency-Key"] = pending.key;
      init.body = JSON.stringify(pending.body);
    }

    const response = await fetch(this.#c.api + path, init);
    const text = await response.text();

    let data: JsonObject = {};
    try {
      const parsed: unknown = JSON.parse(text);
      data = object(parsed);
    } catch {
      // HTTP status still identifies definite refusals.
    }

    return { status: response.status, ok: response.ok, data };
  }

  async balance(): Promise<bigint> {
    try {
      const reply = await this.#request(this.#agentPath("balances"));
      const balances = reply.data.balances;

      if (!reply.ok || !Array.isArray(balances)) {
        throw new Error("Invalid response");
      }

      for (const entry of balances as unknown[]) {
        const row = object(entry);
        if (row.asset_id !== this.#c.asset) continue;

        const raw = row.available_raw;
        if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
          throw new Error("Invalid response");
        }
        return BigInt(raw);
      }

      return 0n;
    } catch {
      throw new Error("Reserve unavailable");
    }
  }

  #safeCode(value: unknown, fallback: string): string {
    if (
      typeof value !== "string" ||
      !/^[a-z][a-z_]{0,79}$/.test(value) ||
      [this.#c.apiKey, this.#c.grant].some(
        (secret) => secret.length > 0 && value.includes(secret),
      )
    ) {
      return fallback;
    }

    return value;
  }

  async #send(pending: Pending): Promise<Outcome> {
    const { asset, amount, chain, recipient } = pending.body;

    // A stale or corrupt file must never redirect a withdrawal.
    if (
      asset !== this.#c.asset ||
      chain !== this.#c.chain ||
      recipient !== this.#c.desk ||
      !/^[1-9]\d*$/.test(amount) ||
      !pending.key ||
      Object.keys(pending.body).length !== 4
    ) {
      return { did: "stuck", why: "Pending request requires review" };
    }

    const reply = await this.#request(this.#agentPath("withdraw"), pending);

    if (!reply.ok) {
      const errors = reply.data.errors;
      const error = Array.isArray(errors)
        ? object((errors as unknown[])[0])
        : object(reply.data.error);

      const retryable =
        error.retryable === true ||
        reply.data.retryable === true ||
        [408, 425, 429].includes(reply.status);

      if (reply.status >= 400 && reply.status < 500 && !retryable) {
        const why = this.#safeCode(
          error.code ?? reply.data.code,
          `HTTP ${reply.status}`,
        );
        this.#store.write(null);
        return { did: "refused", why };
      }

      return waiting();
    }

    const id = reply.data.correlation_id;
    if (typeof id !== "string" || !id.trim()) return waiting();

    this.#store.write({ ...pending, correlationId: id });

    // Omit optional USD amounts because a cap can reveal the entire balance.
    return { did: "sent", why: "Withdrawal accepted" };
  }

  async #poll(id: string): Promise<Outcome> {
    const reply = await this.#request(
      `/v1/status?correlation_id=${encodeURIComponent(id)}`,
    );

    if (!reply.ok) return waiting();

    const data = reply.data;
    if (
      (data.correlation_id !== undefined && data.correlation_id !== id) ||
      (data.agent_id !== undefined && data.agent_id !== this.#c.agentId) ||
      (data.type !== undefined && data.type !== "withdraw")
    ) {
      return { did: "stuck", why: "Status requires review" };
    }

    switch (data.status) {
      case "SUCCESS":
        this.#store.write(null);
        return { did: "arrived", why: "Withdrawal confirmed" };

      case "FAILED":
      case "REFUNDED": {
        const why = this.#safeCode(data.failure_code, data.status);
        this.#store.write(null);
        return { did: "refused", why };
      }

      case "NEEDS_REVIEW":
        return { did: "stuck", why: "Manual review required" };

      default:
        return waiting();
    }
  }

  async step(view: View): Promise<Outcome> {
    if (active.has(this.#store)) return waiting();
    active.add(this.#store);

    try {
      const pending = this.#store.read();

      // Recovery takes priority even if the loan has since recovered.
      if (pending !== null) {
        if (pending.correlationId !== null) {
          if (!pending.correlationId) {
            return { did: "stuck", why: "Pending request requires review" };
          }
          return await this.#poll(pending.correlationId);
        }
        return await this.#send(pending);
      }

      const { health, debtUsd, threshold, idleUsd } = view;
      if (debtUsd <= 0 || health > this.#c.actAt) return nothing();

      if (
        ![health, debtUsd, threshold, idleUsd].every(Number.isFinite) ||
        health < 0 ||
        threshold <= 0 ||
        threshold > 1
      ) {
        return { did: "stuck", why: "Invalid loan view" };
      }

      const { decimals, maxPerTopUp, minTopUp, asset, chain, desk } = this.#c;
      const floor = units(minTopUp, decimals, true);
      const requested = minimum(
        requiredUnits(view, this.#c),
        units(maxPerTopUp, decimals),
      );

      if (requested <= 0n || requested < floor) return nothing();

      const amount = minimum(requested, await this.balance());
      if (amount <= 0n || amount < floor) return nothing();

      const next: Pending = {
        key: randomUUID(),
        body: { asset, amount: amount.toString(), chain, recipient: desk },
        correlationId: null,
        since: Date.now(),
      };

      // Persist before crossing the network boundary.
      this.#store.write(next);
      return await this.#send(next);
    } catch {
      // Transport and storage errors can contain credentials or private data.
      return waiting();
    } finally {
      active.delete(this.#store);
    }
  }
}
