"""Fails when Slither reports something of high impact that nobody has looked at yet: `python3 script/slither.py`.

Looked at and fine: listed below by check and function (Slither's own ids change from run to run).
"""
import json
import subprocess
import sys

FINE = {
    ("arbitrary-send-eth", "Steps._settle"): "only to Uniswap's PoolManager, fixed at deployment",
    ("arbitrary-send-eth", "Steps._deposit"): "only to Uniswap's PositionManager, fixed at deployment",
    ("reentrancy-eth", "Autopilot._runOne"): "every entry point holds ReentrancyLock; a payee gets 30,000 gas and may leave nothing open (Steps.pay)",
}

out = subprocess.run(
    ["slither", ".", "--filter-paths", "lib/|test/|script/|testnet/", "--exclude-dependencies",
     "--exclude-medium", "--exclude-low", "--exclude-informational", "--exclude-optimization", "--json", "-"],
    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
)
try:
    report = json.loads(out.stdout)
except ValueError:
    sys.exit(f"Slither did not run:\n{out.stderr[-3000:]}")
if not report["success"]:
    sys.exit(f"Slither failed: {report['error']}")

new = 0
for x in report["results"].get("detectors", []):
    f = next(e for e in x["elements"] if e["type"] == "function")
    where = f"{f['type_specific_fields']['parent']['name']}.{f['name']}"
    why = FINE.get((x["check"], where))
    new += why is None
    print(f"{'fine' if why else 'NEW '} {x['check']} in {where}{': ' + why if why else chr(10) + x['description']}")
sys.exit(1 if new else 0)
