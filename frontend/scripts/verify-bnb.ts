// Checks the hidden parts on BNB Chain from outside: no key, no wallet, nothing sent.   CHAIN=bnb npm run verify:bnb
import { env, reason } from "./bot/env";
import { checks } from "../lib/proof";

async function main() {
  const { client } = env(undefined);
  let [ok, bad] = [0, 0];
  for await (const c of checks(client)) {
    console.log(`${c.ok ? "  ok  " : "  FAIL"} ${c.what}${c.href?.tx ? `  ${c.href.tx}` : ""}`);
    if (c.ok) ok++;
    else bad++;
  }
  console.log(`\n${ok} of ${ok + bad} checks hold`);
  process.exit(bad ? 1 : 0);
}
main().catch((e) => {
  console.error("stopped:", reason(e));
  process.exit(1);
});
