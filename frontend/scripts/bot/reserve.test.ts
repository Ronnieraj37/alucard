import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import {
  Reserve,
  fromEnv,
  needed,
  type Outcome,
  type Pending,
  type ReserveConfig,
  type Store,
} from "./reserve";

const env = {
  RESERVE_API: "https://reserve.example",
  RESERVE_API_KEY: "private_api_secret",
  RESERVE_AGENT_ID: "agent-123",
  RESERVE_GRANT: "private_grant_secret",
  RESERVE_ASSET: "nep141:usdt.tether-token.near",
  RESERVE_CHAIN: "bsc",
  RESERVE_DECIMALS: "6",
  RESERVE_DESK: `0x${"ab".repeat(20)}`,
  RESERVE_ACT_AT: "1.15",
  RESERVE_TARGET: "1.35",
  RESERVE_MAX_USD: "500",
  RESERVE_MIN_USD: "10",
};

const view = {
  health: 1.15,
  debtUsd: 1000,
  threshold: 0.8,
  idleUsd: 0,
};

const healthy = { ...view, health: 1.8 };

function memoryStore(initial: Pending | null = null): Store {
  let saved = structuredClone(initial);

  return {
    read: () => structuredClone(saved),
    write(p) {
      saved = structuredClone(p);
    },
  };
}

type Call = {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
  saved: Pending | null;
};

type ResponsePlan = {
  status?: number;
  data?: unknown;
  drop?: boolean;
  raw?: string;
};

async function fixture(t: TestContext) {
  const store = memoryStore();
  const calls: Call[] = [];
  const withdrawals: ResponsePlan[] = [];
  const statuses: ResponsePlan[] = [];

  const state = {
    available: "987654321",
    balanceReply: undefined as ResponsePlan | undefined,
  };

  const server = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");

    for await (const chunk of req) {
      body += String(chunk);
    }

    const url = req.url ?? "";
    calls.push({
      method: req.method ?? "",
      url,
      headers: req.headers,
      body,
      saved: store.read(),
    });

    let plan: ResponsePlan;

    if (url === "/v1/agents/agent-123/balances") {
      plan = state.balanceReply ?? {
        data: {
          balances: [
            {
              asset_id: "unrelated",
              available_raw: "999999999999999",
            },
            {
              asset_id: env.RESERVE_ASSET,
              available_raw: state.available,
              balance_raw: "999999999999999",
            },
          ],
        },
      };
    } else if (url === "/v1/agents/agent-123/withdraw") {
      plan = withdrawals.shift() ?? {
        status: 202,
        data: { correlation_id: "op_123" },
      };
    } else if (url.startsWith("/v1/status?")) {
      plan = statuses.shift() ?? { data: { status: "PROCESSING" } };
    } else {
      plan = { status: 404, data: {} };
    }

    if (plan.drop) {
      req.socket.destroy();
      return;
    }

    res.writeHead(plan.status ?? 200, {
      "Content-Type": "application/json",
    });
    res.end(plan.raw ?? JSON.stringify(plan.data ?? {}));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });

  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const config = fromEnv({
    ...env,
    RESERVE_API: `http://127.0.0.1:${address.port}`,
  });
  assert.ok(config);

  const make = (overrides: Partial<ReserveConfig> = {}) =>
    new Reserve({ ...config, ...overrides }, store);

  return {
    config,
    store,
    calls,
    withdrawals,
    statuses,
    state,
    make,
    posts: () => calls.filter((call) => call.method === "POST"),
    polls: () => calls.filter((call) => call.url.startsWith("/v1/status?")),
  };
}

function assertPrivate(value: unknown, config: ReserveConfig): void {
  const text =
    value instanceof Error
      ? `${value.message}\n${value.stack ?? ""}`
      : JSON.stringify(value) ?? "";

  for (const secret of [
    config.apiKey,
    config.grant,
    config.api,
    String(config.actAt),
    String(config.target),
    "987654321",
    "987.654321",
    "https://private-rpc.example",
  ]) {
    assert.equal(text.includes(secret), false, "Private data escaped");
  }
}

test("needed solves the collateral equation", () => {
  assert.ok(Math.abs(needed(1.15, 1000, 0.8, 1.35) - 250) < 1e-9);
  assert.equal(needed(1, 500, 0.5, 1.5), 500);
  assert.equal(needed(1.5, 500, 0.8, 1.5), 0);
  assert.equal(needed(1.6, 500, 0.8, 1.5), 0);
  assert.equal(needed(0, 0, 0, 1.5), 0);
  assert.equal(needed(1, -10, 0.8, 1.5), 0);
  assert.throws(() => needed(1, 500, 0, 1.5), /Invalid loan view/);
});

test("fromEnv disables an unset reserve and parses valid configuration", () => {
  assert.equal(fromEnv({}), null);
  assert.equal(fromEnv({ RESERVE_API_KEY: undefined }), null);

  const c = fromEnv({ ...env, RESERVE_API: `${env.RESERVE_API}/` });
  assert.ok(c);
  assert.equal(c.api, env.RESERVE_API);
  assert.equal(c.decimals, 6);
  assert.equal(c.desk, env.RESERVE_DESK);
  assert.equal(c.actAt, 1.15);
  assert.equal(c.target, 1.35);
  assert.equal(c.maxPerTopUp, 500);
  assert.equal(c.minTopUp, 10);
});

test("fromEnv names missing and invalid variables without echoing values", () => {
  const config = fromEnv(env);
  assert.ok(config);

  function check(name: string, value: string | undefined): void {
    assert.throws(
      () => fromEnv({ ...env, [name]: value }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes(name));
        assertPrivate(error, config!);
        return true;
      },
    );
  }

  for (const name of Object.keys(env)) {
    if (name !== "RESERVE_API_KEY") check(name, undefined);
    check(name, " ");
  }

  for (const [name, value] of [
    ["RESERVE_API", "not a URL"],
    ["RESERVE_API", "http://private-rpc.example"],
    ["RESERVE_API", "https://user:password@example.com"],
    ["RESERVE_DECIMALS", "-1"],
    ["RESERVE_DECIMALS", "6.5"],
    ["RESERVE_DECIMALS", "256"],
    ["RESERVE_DESK", "0x1234"],
    ["RESERVE_DESK", `0x${"0".repeat(40)}`],
    ["RESERVE_DESK", `0x${"z".repeat(40)}`],
    ["RESERVE_ACT_AT", "1"],
    ["RESERVE_ACT_AT", "0.9"],
    ["RESERVE_TARGET", "1.15"],
    ["RESERVE_TARGET", "1.01"],
    ["RESERVE_TARGET", "Infinity"],
    ["RESERVE_MAX_USD", "0"],
    ["RESERVE_MIN_USD", "-1"],
    ["RESERVE_MIN_USD", "501"],
    ["RESERVE_MIN_USD", "NaN"],
  ] as const) {
    check(name, value);
  }
});

test("balance reads available atomic units exactly and handles absent assets", async (t) => {
  const f = await fixture(t);
  const reserve = f.make();

  f.state.available = "900719925474099312345678";
  assert.equal(await reserve.balance(), 900719925474099312345678n);

  f.state.balanceReply = {
    data: { balances: [{ asset_id: "other", available_raw: "100" }] },
  };
  assert.equal(await reserve.balance(), 0n);

  for (const call of f.calls) {
    assert.equal(call.method, "GET");
    assert.equal(call.headers["x-api-key"], f.config.apiKey);
    assert.equal(call.headers["x-grant-token"], undefined);
    assert.equal(call.headers["idempotency-key"], undefined);
  }
});

test("acts at the boundary, subtracts idle funds and persists before sending", async (t) => {
  const f = await fixture(t);
  const reserve = f.make();

  assert.equal((await reserve.step(healthy)).did, "nothing");
  assert.equal(
    (await reserve.step({ ...view, health: 1.150001 })).did,
    "nothing",
  );
  assert.equal((await reserve.step({ ...view, debtUsd: 0 })).did, "nothing");
  assert.equal((await reserve.step({ ...view, idleUsd: 250 })).did, "nothing");
  assert.equal((await reserve.step({ ...view, idleUsd: 241 })).did, "nothing");
  assert.equal(f.calls.length, 0);

  const outcome = await reserve.step({ ...view, idleUsd: 40 });
  assert.equal(outcome.did, "sent");
  assertPrivate(outcome, f.config);

  const post = f.posts()[0];
  assert.ok(post);
  assert.ok(post.saved);
  assert.equal(post.saved.correlationId, null);
  assert.ok(post.saved.since > 0);
  assert.ok(post.saved.key.length > 0);
  assert.equal(post.headers["idempotency-key"], post.saved.key);
  assert.equal(post.headers["x-api-key"], f.config.apiKey);
  assert.equal(post.headers["x-grant-token"], f.config.grant);
  assert.equal(post.headers["content-type"], "application/json");
  assert.equal(post.body, JSON.stringify(post.saved.body));

  assert.deepEqual(post.saved.body, {
    asset: f.config.asset,
    amount: "210000000",
    chain: f.config.chain,
    recipient: f.config.desk,
  });
  assert.equal(f.store.read()?.correlationId, "op_123");
});

test("caps by maximum, available balance and remaining need", async (t) => {
  const f = await fixture(t);

  const cases = [
    {
      health: 1,
      max: 100,
      available: "987654321",
      idle: 0,
      expected: "100000000",
    },
    {
      health: 1.1,
      max: 500,
      available: "45000123",
      idle: 0,
      expected: "45000123",
    },
    {
      health: 1.1,
      max: 500,
      available: "987654321",
      idle: 12.5,
      expected: "300000000",
    },
    {
      health: 1.15,
      max: 500,
      available: "10000000",
      idle: 240,
      expected: "10000000",
    },
  ];

  const keys = new Set<string>();

  for (const item of cases) {
    f.state.available = item.available;
    const reserve = f.make({ maxPerTopUp: item.max });

    const result = await reserve.step({
      ...view,
      health: item.health,
      idleUsd: item.idle,
    });

    assert.equal(result.did, "sent");
    const pending = f.store.read();
    assert.ok(pending);
    assert.equal(pending.body.amount, item.expected);
    assert.equal(keys.has(pending.key), false);
    keys.add(pending.key);

    f.statuses.push({ data: { status: "SUCCESS" } });
    assert.equal((await reserve.step(view)).did, "arrived");
    assert.equal(f.store.read(), null);
  }
});

test("does nothing below minimum and never rounds a cap upward", async (t) => {
  const f = await fixture(t);
  f.state.available = "9999999";

  assert.equal((await f.make().step(view)).did, "nothing");
  assert.equal(f.posts().length, 0);
  assert.equal(f.store.read(), null);

  f.state.available = "999999999999999999999999999";
  const reserve = f.make({
    decimals: 18,
    maxPerTopUp: 10.123456789,
  });

  assert.equal((await reserve.step(view)).did, "sent");
  assert.equal(f.store.read()?.body.amount, "10123456789000000000");
});

test("dropped connection retries identical key and body after restart", async (t) => {
  const f = await fixture(t);
  f.withdrawals.push({ drop: true });

  const first = await f.make().step(view);
  assert.equal(first.did, "waiting");
  assertPrivate(first, f.config);

  const saved = f.store.read();
  assert.ok(saved);
  assert.equal(saved.correlationId, null);

  const restarted = f.make();
  const second = await restarted.step(healthy);
  assert.equal(second.did, "sent");

  const posts = f.posts();
  assert.equal(posts.length, 2);
  assert.equal(posts[0]?.body, posts[1]?.body);
  assert.equal(posts[0]?.headers["idempotency-key"], saved.key);
  assert.equal(posts[1]?.headers["idempotency-key"], saved.key);
  assert.equal(f.store.read()?.since, saved.since);
  assert.equal(f.store.read()?.correlationId, "op_123");
  assert.equal(f.calls.filter((c) => c.url.endsWith("/balances")).length, 1);
});

test("retryable errors retain the original request", async (t) => {
  const f = await fixture(t);
  f.withdrawals.push(
    { status: 503, data: { errors: [{ code: "provider_unavailable" }] } },
    { status: 429, data: {} },
    { status: 408, data: {} },
    {
      status: 409,
      data: { errors: [{ code: "busy", retryable: true }] },
    },
    { status: 202, raw: "broken response" },
  );

  const reserve = f.make();
  for (let i = 0; i < 5; i++) {
    assert.equal((await reserve.step(view)).did, "waiting");
    assert.ok(f.store.read());
  }

  assert.equal((await reserve.step(view)).did, "sent");
  assert.equal(f.posts().length, 6);
  assert.equal(
    new Set(f.posts().map((p) => p.headers["idempotency-key"])).size,
    1,
  );
  assert.equal(new Set(f.posts().map((p) => p.body)).size, 1);
});

test("UNCERTAIN and status errors never cause another withdrawal", async (t) => {
  const f = await fixture(t);
  f.withdrawals.push({
    status: 202,
    data: { correlation_id: "op_a+b/c" },
  });

  assert.equal((await f.make().step(view)).did, "sent");
  const saved = f.store.read();

  f.statuses.push(
    { data: { status: "UNCERTAIN" } },
    { status: 404, data: { errors: [{ code: "not_found" }] } },
    { drop: true },
    { data: { status: "PROCESSING" } },
    { data: { status: "QUEUED" } },
    { data: { status: "PENDING_APPROVAL" } },
    { data: { status: "FUTURE_STATUS" } },
    { data: { status: "NEEDS_REVIEW" } },
    { data: { status: "SUCCESS" } },
  );

  for (let i = 0; i < 7; i++) {
    const result = await f.make().step(healthy);
    assert.equal(result.did, "waiting");
    assert.deepEqual(f.store.read(), saved);
  }

  assert.equal((await f.make().step(view)).did, "stuck");
  assert.deepEqual(f.store.read(), saved);
  assert.equal((await f.make().step(view)).did, "arrived");
  assert.equal(f.store.read(), null);
  assert.equal(f.posts().length, 1);
  assert.equal(f.polls().length, 9);

  for (const poll of f.polls()) {
    assert.equal(poll.method, "GET");
    assert.equal(poll.url, "/v1/status?correlation_id=op_a%2Bb%2Fc");
    assert.equal(poll.headers["x-api-key"], f.config.apiKey);
    assert.equal(poll.headers["x-grant-token"], undefined);
    assert.equal(poll.headers["idempotency-key"], undefined);
  }
});

test("definite refusals clear pending and expose only the error code", async (t) => {
  const f = await fixture(t);
  const reserve = f.make();

  f.withdrawals.push({
    status: 403,
    data: {
      errors: [
        {
          code: "policy_destination_denied",
          retryable: false,
          message: f.config.grant,
        },
      ],
    },
  });

  assert.deepEqual(await reserve.step(view), {
    did: "refused",
    why: "policy_destination_denied",
  });
  assert.equal(f.store.read(), null);

  f.withdrawals.push({
    status: 409,
    data: { errors: [{ code: "insufficient_balance", retryable: false }] },
  });

  assert.deepEqual(await reserve.step(view), {
    did: "refused",
    why: "insufficient_balance",
  });
  assert.equal(f.store.read(), null);
  assert.notEqual(
    f.posts()[0]?.headers["idempotency-key"],
    f.posts()[1]?.headers["idempotency-key"],
  );
});

test("FAILED and REFUNDED clear pending across restarts", async (t) => {
  const f = await fixture(t);

  for (const status of ["FAILED", "REFUNDED"]) {
    assert.equal((await f.make().step(view)).did, "sent");
    f.statuses.push({
      data: { status, failure_code: "route_unavailable" },
    });

    const result = await f.make().step(healthy);
    assert.deepEqual(result, { did: "refused", why: "route_unavailable" });
    assert.equal(f.store.read(), null);
  }

  assert.equal(f.posts().length, 2);
  assert.equal(f.polls().length, 2);
});

test("concurrent steps sharing a store create one withdrawal", async (t) => {
  const f = await fixture(t);

  const results = await Promise.all(
    Array.from({ length: 20 }, () => f.make().step(view)),
  );

  assert.equal(results.filter((r) => r.did === "sent").length, 1);
  assert.equal(results.filter((r) => r.did === "waiting").length, 19);
  assert.equal(f.posts().length, 1);
  assert.ok(f.store.read());
});

test("corrupt pending destination cannot redirect funds", async (t) => {
  const f = await fixture(t);

  f.store.write({
    key: "existing-key",
    correlationId: null,
    since: Date.now(),
    body: {
      asset: f.config.asset,
      amount: "10000000",
      chain: f.config.chain,
      recipient: `0x${"cd".repeat(20)}`,
    },
  });

  const saved = f.store.read();
  assert.equal((await f.make().step(view)).did, "stuck");
  assert.deepEqual(f.store.read(), saved);
  assert.equal(f.calls.length, 0);
});

test("outcomes and errors never echo private values or upstream messages", async (t) => {
  const f = await fixture(t);
  const reserve = f.make();

  const secret = [
    f.config.apiKey,
    f.config.grant,
    f.config.api,
    f.config.actAt,
    f.config.target,
    f.state.available,
    "https://private-rpc.example",
  ].join(" ");

  const results: Outcome[] = [];
  results.push(await reserve.step(healthy));

  for (const code of [secret, f.config.apiKey, f.config.grant, "987654321"]) {
    f.withdrawals.push({
      status: 400,
      data: { errors: [{ code, message: secret, details: secret }] },
    });
    results.push(await reserve.step(view));
  }

  f.withdrawals.push({
    status: 503,
    data: { errors: [{ code: secret, message: secret }] },
  });
  results.push(await reserve.step(view));
  results.push(await reserve.step(view));

  f.statuses.push(
    { data: { status: "UNCERTAIN", failure_code: secret } },
    { data: { status: "NEEDS_REVIEW", details: { reason: secret } } },
    { data: { status: "FAILED", failure_code: f.config.grant } },
  );

  results.push(await reserve.step(view));
  results.push(await reserve.step(view));
  results.push(await reserve.step(view));

  f.state.balanceReply = { status: 500, raw: secret };
  results.push(await reserve.step(view));

  await assert.rejects(reserve.balance(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assertPrivate(error, f.config);
    assert.equal(error.cause, undefined);
    return true;
  });

  f.state.balanceReply = {
    data: {
      balances: [{ asset_id: f.config.asset, available_raw: secret }],
    },
  };

  await assert.rejects(reserve.balance(), (error: unknown) => {
    assertPrivate(error, f.config);
    return true;
  });

  const brokenStore: Store = {
    read() {
      throw new Error(secret);
    },
    write() {
      throw new Error(secret);
    },
  };

  results.push(await new Reserve(f.config, brokenStore).step(view));

  for (const outcome of results) {
    assertPrivate(outcome, f.config);
  }
});

test("a failed durable write prevents the first POST", async (t) => {
  const f = await fixture(t);

  const store: Store = {
    read: () => null,
    write() {
      throw new Error(f.config.grant);
    },
  };

  const result = await new Reserve(f.config, store).step(view);
  assert.equal(result.did, "waiting");
  assertPrivate(result, f.config);
  assert.equal(f.posts().length, 0);
});
