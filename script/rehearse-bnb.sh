#!/usr/bin/env bash
# Rehearse the BNB Chain part on a local fork of its testnet: deploy everything, point the frontend at it and run the
# loans, hidden plans and hidden orders end to end (frontend/scripts/bot/e2e-bnb.ts). Nothing is sent to a real network,
# and throwaway keys are used.
#
#   anvil --fork-url https://bsc-testnet-rpc.publicnode.com --port 8549 --chain-id 97      (in another terminal)
#   script/rehearse-bnb.sh            ONLY_DEPLOY=1 stops before the end-to-end run
#
# It leaves frontend/lib/generated pointing at the fork: run `npm run sync` in frontend/ to point it back.
set -euo pipefail
cd "$(dirname "$0")/.."
RPC=http://127.0.0.1:8549
[ "$(cast chain-id --rpc-url $RPC)" = 97 ] || { echo "no BNB testnet fork on $RPC: start anvil first"; exit 1; }
KEY=$(cast wallet new --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["private_key"])')
ME=$(cast wallet address "$KEY")
cast rpc anvil_setBalance "$ME" 0x21E19E0C9BAB2400000 --rpc-url $RPC >/dev/null
mkdir -p deployments/fork
# a broadcast record of a fork would look like a real deployment: it goes to a temporary folder
FOUNDRY_BROADCAST=$(mktemp -d) OUT_DIR=./deployments/fork \
  BNB_TO_LEND="${BNB_TO_LEND:-1000000000000000000000}" BNB_IN_POOL="${BNB_IN_POOL:-2000000000000000000000}" \
  forge script script/DeployBnbTestnet.s.sol --rpc-url $RPC --broadcast --private-key "$KEY" --sender "$ME" >/dev/null
(cd frontend && RPC_URL=$RPC SYNC_DIR=deployments/fork SYNC_ONLY=bnb-testnet npm run sync --silent)
[ -n "${ONLY_DEPLOY:-}" ] || (cd frontend && CHAIN=bnb RPC_URL=$RPC npx tsx scripts/bot/e2e-bnb.ts)
