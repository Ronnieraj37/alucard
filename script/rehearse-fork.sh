#!/usr/bin/env bash
# Rehearse v2 on a local fork of Sepolia: deploy, point the frontend at it, then run the whole product end to end
# (frontend/scripts/bot/e2e-fork.ts). Nothing is sent to a real network, and throwaway keys are used.
#
#   anvil --fork-url "$SEPOLIA_RPC" --port 8547          (in another terminal)
#   script/rehearse-fork.sh
#
# It leaves frontend/lib/generated pointing at the fork: run `npm run sync` in frontend/ to point it back.
set -euo pipefail
cd "$(dirname "$0")/.."
RPC=http://127.0.0.1:8547
[ "$(cast chain-id --rpc-url $RPC)" = 11155111 ] || { echo "no Sepolia fork on $RPC: start anvil first"; exit 1; }
KEY=$(cast wallet new --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["private_key"])')
ME=$(cast wallet address "$KEY")
cast rpc anvil_setBalance "$ME" 0x21E19E0C9BAB2400000 --rpc-url $RPC >/dev/null
mkdir -p deployments/fork
# a broadcast record of a fork would look like a real deployment
trap 'rm -rf broadcast/Deploy.s.sol/11155111/run-*.json.fork; [ -n "${KEEP:-}" ] && mv "$KEEP" broadcast/Deploy.s.sol/11155111/run-latest.json || rm -rf broadcast/Deploy.s.sol' EXIT
KEEP=""
if [ -f broadcast/Deploy.s.sol/11155111/run-latest.json ]; then KEEP=$(mktemp); cp broadcast/Deploy.s.sol/11155111/run-latest.json "$KEEP"; fi
OUT_DIR=./deployments/fork ETH_POOL_USD=${ETH_POOL_USD:-1000000} forge script script/Deploy.s.sol --rpc-url $RPC --broadcast --private-key "$KEY" --sender "$ME" >/dev/null
(cd frontend && RPC_URL=$RPC SYNC_DIR=deployments/fork npm run sync --silent && RPC_URL=$RPC npx tsx scripts/bot/e2e-fork.ts)
