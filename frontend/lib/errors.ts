// The contract's own name for a failure. Uniswap wraps errors of the contracts it calls (WrappedError, around a rule
// that Autopilot refused, say): they are unwrapped until the innermost one.
import { type Abi, BaseError, type Hex, decodeAbiParameters, decodeErrorResult } from "viem";
import { positionManagerAbi, universalRouterAbi } from "./abis-extra";
import { autopilotAbi, hiddenOrdersAbi, keepersAbi, loanDeskAbi, sealedHealthAbi, sealedPlansAbi } from "./generated/abis";

const WRAPPED = "0x90bfb865"; // WrappedError(address target, bytes4 selector, bytes reason, bytes details)
const FAILED = "0x2c4029e9"; // ExecutionFailed(uint256 commandIndex, bytes message), from the Universal Router
const abi = [...autopilotAbi, ...positionManagerAbi, ...universalRouterAbi, ...loanDeskAbi, ...sealedHealthAbi, ...sealedPlansAbi, ...keepersAbi, ...hiddenOrdersAbi].filter((x) => x.type === "error") as unknown as Abi;

/** The revert data somewhere inside an error, whatever the wallet or node wrapped it in. */
function revertData(e: unknown): Hex | null {
  const seen = new Set<unknown>();
  const find = (x: unknown): Hex | null => {
    if (!x || typeof x !== "object" || seen.has(x)) return null;
    seen.add(x);
    const o = x as Record<string, unknown>;
    for (const k of ["raw", "data", "cause", "error"]) {
      const v = o[k];
      if (typeof v === "string" && /^0x[0-9a-f]{8,}$/i.test(v)) return v as Hex;
      const inner = find(v);
      if (inner) return inner;
    }
    return null;
  };
  const found = find(e);
  if (found) return found;
  // some nodes only put it in the text: "custom error 0x90bfb865: 0000…"
  const m = String((e as Error)?.message ?? "").match(/custom error (0x[0-9a-f]{8})(?::\s*([0-9a-f]*))?/i);
  return m ? (`${m[1]}${m[2] ?? ""}` as Hex) : null;
}

export function errorName(e: unknown): string | null {
  let data = revertData(e);
  for (let i = 0; data && (data.startsWith(WRAPPED) || data.startsWith(FAILED)) && i < 5; i++) {
    try {
      const body = `0x${data.slice(10)}` as Hex;
      const reason = data.startsWith(FAILED)
        ? decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], body)[1]
        : decodeAbiParameters([{ type: "address" }, { type: "bytes4" }, { type: "bytes" }, { type: "bytes" }], body)[2];
      if (reason.length < 10) break;
      data = reason;
    } catch {
      break;
    }
  }
  if (!data || data.length < 10) return null;
  try {
    return decodeErrorResult({ abi, data }).errorName;
  } catch {
    return null;
  }
}

/** One line, without the RPC address (it can hold a key). */
export function firstLine(e: unknown): string {
  const m = e instanceof BaseError ? e.shortMessage : String((e as Error)?.message ?? e);
  return m.split("\n")[0].replace(/https?:\/\/\S+/g, "<rpc>").slice(0, 200);
}
