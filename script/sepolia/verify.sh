#!/usr/bin/env bash
# Verifies every contract of the last 02_DeployCore on Etherscan (one API key covers both chains).
#   script/sepolia/verify.sh 11155111   or   script/sepolia/verify.sh 1301
set -uo pipefail
cd "$(dirname "$0")/../.."
set -a; source .env; set +a
CHAIN=$1
RUN=broadcast/02_DeployCore.s.sol/$CHAIN/run-latest.json
for NAME in PriceFeeds RuleHook Rules ConditionalOrders SharedPositions DepegCondition; do
  TX=$(jq -c --arg n "$NAME" '[.transactions[]|select(.contractName==$n and (.transactionType|startswith("CREATE")))][0]' "$RUN")
  ADDR=$(jq -r .contractAddress <<<"$TX")
  SRC=$(grep -rlE "^contract $NAME " src)
  SIG=$(jq -r --arg n "$NAME" '"f("+([.abi[]|select(.type=="constructor")|.inputs[].type]|join(","))+")"' "out/$NAME.sol/$NAME.json")
  ARGS=(); while IFS= read -r a; do ARGS+=("$a"); done < <(jq -r '.arguments[]' <<<"$TX")
  echo "$NAME $ADDR: $(forge verify-contract --chain "$CHAIN" --watch "$ADDR" "$SRC:$NAME" --constructor-args "$(cast abi-encode "$SIG" "${ARGS[@]}")" 2>&1 | grep -E "Pass|already verified|Error|Fail|rror" | tail -1)"
done
