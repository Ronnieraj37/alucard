// Runs the keeper (and on testnets the arbitrage bot) without stopping. One process per chain.
//
//   CHAIN=sepolia KEEPER_PRIVATE_KEY=0x... npm run bot            every 12 s, with a status page on :8790
//   ... npm run bot -- --once                                     one round
//   ... npm run bot -- --dry                                      says what is due, sends nothing (needs no key)
//   ... npm run bot -- --every 5 --no-arb --port 0                seconds between rounds; no arbitrage; no status page
//
// To keep it running all day, use Dockerfile.bot on any host that runs a container (see DEPLOY.md). PORT and HOST set
// where the status page listens (a container needs HOST=0.0.0.0).
//
// The status page (GET /) answers 200 while rounds succeed and 503 when none has for a while: point an uptime monitor at
// it, and run a second copy somewhere else. Two copies only cost the slower one a failed simulation.
import { createServer } from "node:http";
import { CHAIN_ID } from "../../lib/chain";
import { arbitrage } from "./arb";
import { env, reason, sleep } from "./env";
import { keep } from "./keeper";
import { PRIVATE } from "../../lib/private";
import { PrivateKeeper } from "./private";
import { fileStore } from "./store";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const num = (n: string, d: number) => (args.includes(n) ? Number(args[args.indexOf(n) + 1]) : d);
const EVERY = num("--every", 12);
const PORT = num("--port", Number(process.env.PORT ?? 8790));
const DRY = flag("--dry");

const key = process.env.KEEPER_PRIVATE_KEY ?? process.env.PRIVATE_KEY;
if (!key && !DRY) throw new Error("set KEEPER_PRIVATE_KEY (an account with a little ETH for gas), or use --dry");
const e = env(DRY ? undefined : key);
const started = Date.now();
// loans, hidden exits and hidden orders, where they are deployed; with RESERVE_* set, also one loan's private backup money
const priv = PRIVATE ? new PrivateKeeper(e, (l) => log(l), { reserveStore: fileStore(process.env.RESERVE_FILE ?? ".reserve.json") }) : null;
const status = { chain: CHAIN_ID, keeper: e.account?.address ?? null, rounds: 0, failures: 0, lastOk: 0, rules: 0, ran: 0, pokes: 0, earnedUsd: 0, spentUsd: 0, waiting: [] as string[], lastError: "", private: { desks: 0, orders: 0, plans: 0, asked: 0, answered: 0, protected: 0, filled: 0, settled: 0, ran: 0, waitingAnswers: 0 } };
let privateWaits: string[] = [];
const log = (l: string) => console.log(`${new Date().toISOString()} ${l}`);

async function round() {
  if (e.testnet && !flag("--no-arb") && !DRY) await arbitrage(e, 5, log);
  const desks = priv ? await priv.owners() : undefined;
  if (priv) {
    const p = await priv.round(DRY, flag("--once") ? 60_000 : 0);
    for (const w of p.waits) if (!status.waiting.includes(w)) log(w);
    Object.assign(status.private, { desks: p.desks, orders: p.orders, plans: p.plans, waitingAnswers: p.waitingAnswers });
    for (const k of ["asked", "answered", "protected", "filled", "settled", "ran"] as const) status.private[k] += p[k];
    privateWaits = p.waits;
  }
  const r = await keep(e, log, DRY, desks);
  for (const w of r.waits) if (!status.waiting.includes(w)) log(w);
  status.rules = r.rules;
  status.ran += r.ran;
  status.pokes += r.pokes;
  status.earnedUsd += r.earnedUsd;
  status.spentUsd += r.spentUsd;
  status.waiting = [...privateWaits, ...r.waits];
}

const healthy = () => Date.now() - (status.lastOk || started) < Math.max(120, EVERY * 10) * 1000;

async function main() {
  if (PORT && !flag("--once")) {
    createServer((_, res) => {
      res.writeHead(healthy() ? 200 : 503, { "content-type": "application/json" });
      res.end(JSON.stringify({ healthy: healthy(), ...status }, null, 2));
    }).listen(PORT, process.env.HOST ?? "127.0.0.1", () => log(`status page on port ${PORT}`));
  }
  log(`keeper ${e.account?.address ?? "(read only)"} on chain ${CHAIN_ID}`);
  for (;;) {
    try {
      await round();
      status.rounds++;
      status.lastOk = Date.now();
    } catch (err) {
      status.failures++;
      status.lastError = reason(err);
      log(`round failed: ${status.lastError}`);
    }
    if (flag("--once")) {
      log(`rules ${status.rules}, ran ${status.ran}, pokes ${status.pokes}, earned $${status.earnedUsd.toFixed(4)}, gas $${status.spentUsd.toFixed(4)}`);
      process.exit(status.failures ? 1 : 0);
    }
    await sleep(EVERY * 1000);
  }
}
main();
