# What real LPs would have got

The data of the study in the docs (`/docs#study`): real positions of mainnet's Uniswap v3 ETH/USDC 0.05% pool, replayed swap by swap as they
were and with five of the app's templates.

```bash
cd frontend
python3 -I scripts/study/fetch.py positions.json          # public event logs, ~20 minutes
npx tsx scripts/study/rules.ts > rules.json
.venv/bin/python scripts/study/replay.py positions.json rules.json lib/study.json
```

- **Which positions**: all that were opened in range with $10,000 or more between 5 April and 3 October 2026, held at least
  3 days and never resized. The selection was fixed before the results were known; none was left out for its result.
- **Until when**: until the owner really closed it, or the end of the record. Whatever a rule took out earlier is held, in
  the tokens it left in, until that same moment.
- **Costs**: the app's fees (0.15% of an exit, 0.05% of a move into a new range, 2% of fees put back, $100 at most), gas at 1 gwei and ETH at $2,000 plus the runner's 20%, and the slippage of every swap. Nothing
  is charged for opening or closing, in any column.
- **Check**: for closed positions the replayed fees are compared with what the owner really collected.
- **What it cannot say**: the past of one pool in one half-year, with ETH between about $1,550 and $2,760. Positions of
  several million dollars get slightly too few fees in every column, because the recorded pool already contains them.
