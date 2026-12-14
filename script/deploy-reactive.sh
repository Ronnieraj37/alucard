#!/usr/bin/env bash
# The backup keeper that Reactive Network wakes up: ReactiveClock on Reactive, ReactiveKeeper on the chain of the rules.
# Needs PRIVATE_KEY with that chain's coin and with REACT (testnet: from the faucet, see DEPLOY.md).
#   set -a; source .env; set +a
#   RPC="$SEPOLIA_RPC" NAME=sepolia PROXY=0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4 script/deploy-reactive.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${RPC:?}" "${NAME:?}" "${PROXY:?}" "${PRIVATE_KEY:?}"
REACTIVE=${REACTIVE:-https://lasna-rpc.rnk.dev/}
CRON=${CRON:-0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4} # every 1,000 blocks, ~17 minutes
GAS=${GAS:-8000000}                # per call, the proxy's share included
GAS_PER_RULE=${GAS_PER_RULE:-3500000} # a re-range costs 2.4M where new storage is dear (Glamsterdam)
CLOCK_FUNDS=${CLOCK_FUNDS:-20ether}
KEEPER_FUNDS=${KEEPER_FUNDS:-0.05ether}
quiet() { sed -E 's#https?://[^ "]*#<rpc>#g'; }
core() { python3 -c "import json,sys; print(json.load(open('deployments/$NAME-v2.json'))[sys.argv[1]])" "$1"; }
address() { python3 -c "import json,sys; print(json.load(sys.stdin)['deployedTo'])"; }
[ "$(cast code "$PROXY" --rpc-url "$RPC")" != 0x ] || { echo "no callback proxy at $PROXY on $NAME"; exit 1; }
PILOT=$(core autopilot); SCANNER=$(core scanner); CHAIN=$(cast chain-id --rpc-url "$RPC")

CLOCK=$(forge create src/reactive/ReactiveClock.sol:ReactiveClock --rpc-url "$REACTIVE" --private-key "$PRIVATE_KEY" --legacy \
  --broadcast --json --value "$CLOCK_FUNDS" --constructor-args "$CHAIN" "$GAS" 2> >(quiet >&2) | address)
echo "ReactiveClock  $CLOCK (Reactive)"
KEEPER=$(forge create src/reactive/ReactiveKeeper.sol:ReactiveKeeper --rpc-url "$RPC" --private-key "$PRIVATE_KEY" --gas-limit "${CREATE_GAS:-12000000}" \
  --broadcast --json --value "$KEEPER_FUNDS" --constructor-args "$PILOT" "$SCANNER" "$PROXY" "$CLOCK" "$GAS_PER_RULE" 2> >(quiet >&2) | address)
echo "ReactiveKeeper $KEEPER ($NAME)"
cast send "$CLOCK" "set(address,uint256)" "$KEEPER" "$CRON" --rpc-url "$REACTIVE" --private-key "$PRIVATE_KEY" --legacy --json 2> >(quiet >&2) |
  python3 -c "import json,sys; r=json.load(sys.stdin); print('clock set', r['status'])"
python3 - "$NAME" "$CLOCK" "$KEEPER" "$PROXY" <<'P'
import json, sys
name, clock, keeper, proxy = sys.argv[1:]
json.dump({"clock": clock, "keeper": keeper, "proxy": proxy}, open(f"deployments/{name}-reactive.json", "w"), indent=2)
P
