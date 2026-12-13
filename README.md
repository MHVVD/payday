# Payday

**A payroll agent for teams that pay contributors in tokens.** You owe Ada $120 this week and pay her in BONK. How many BONK is $120? If you use the price at the moment you click send, a one-hour pump means Ada gets a fraction of what she earned, and a dip means the treasury overpays. Payday works out a fair price from Coingecko onchain data, refuses to pay when the market is being pushed around, pays small lines on its own inside a cap the team set on Solana, and sends the rest to the team's Squads multisig for approval in Phantom. Every contributor gets a payslip that shows the evidence.

- **Usefulness:** DAOs, Superteam chapters, grant programs and projects with contributors pay people in their own or long-tail tokens every week. Some already price that pay at an average instead of spot (Arbitrum's delegate programme pays dollar budgets in ARB at a seven-day average), but they do it by hand in a spreadsheet. Payday is that weekly job, done fairly, on its own, and with receipts.
- **Acts on its own, within limits:** on payday the agent prices every line, pays lines under the team's autopay cap through a **Squads spending limit** (the cap is enforced onchain, not by trusting the agent), and drafts **Squads proposals** for the rest.
- **Grounded:** every price on a payslip comes with its source (Coingecko pool, candles, trades) and the checks it passed. Nothing is paid on a number the agent made up.

> Data by Coingecko API

## What it does on payday

For each payroll line (`name`, `wallet`, `usd`, `token`):

1. **Fair price.** Pulls hourly OHLCV for the token's top Solana pool from Coingecko (asked for in the paid token, `token=<mint>`) and computes the **24-hour volume-weighted average price**. It cross-checks that against Coingecko's own token price.
2. **Market checks** before any money moves:
   - spot vs fair price: if they differ by more than `max_divergence_pct`, **hold**;
   - last-hour move above `max_move_1h_pct`: **hold**;
   - one wallet doing more than `max_buyer_share_pct` of last-hour buys (from the pool's **trades**), when the price moved: **hold**;
   - pool reserve under `min_pool_reserve_usd`, or the contributor's sell impact above `max_sell_impact_pct` (they can't cash out without losing money): **pay in USDC instead**.
3. **Pays.**
   - Lines up to `autopay_max_usd` go out at once, signed by the agent through a Squads v4 **spending limit**: a weekly cap per token, payable only to the contributors' wallets.
   - Bigger lines go into **Squads proposals** (up to 4 transfers each). Members approve in the web app with Phantom.
   - If the fair price moved more than `max_drift_pct` between the draft and execution, **execute is refused** and the agent re-prices.
4. **Held lines** are re-checked every `CHECK_INTERVAL_MIN`. After `max_hold_hours` the line is paid in USDC so nobody waits forever.
5. **Payslips.** Each line gets a page at `/slip/<run>/<line>` with the amount, the fair price, the checks, the Coingecko sources, the Solana transaction and its value in the contributor's own currency (`LOCAL_CURRENCY`, e.g. NGN).

**Replay.** `/replay BONK` (Telegram), `npm run payday -- replay BONK`, or the web app's **Replay a real pump** button finds the hour in the last few days where BONK's price was furthest from its 24-hour average, and shows what a naive "pay at spot" payroll would have paid against what Payday would have paid, with the price a few hours later. It reads real Coingecko history. It is labelled **REPLAY**, it uses today's pool liquidity, and it skips the trades check, because Coingecko's trades endpoint only covers recent trades.

## Screenshots

All four are from the live devnet deployment, priced with real Coingecko data.

**A pay run.** The agent paid three small lines itself, inside its Squads spending limit. Tunde's $900 is above the limit, so it became a proposal waiting for members.

![A pay run: Ada, Chioma and You paid by the agent, Tunde waiting for members](docs/screenshot-run.png)

**A payslip** with the fair price, every check it passed, the Solana transaction and the value in naira.

<p align="center"><img src="docs/screenshot-payslip.png" alt="Ada's payslip: 63,518,366 BONK, about 165,180 NGN, with the checks behind the price" width="360"></p>

**Approved in Phantom.** Payouts above the agent's limit wait for members. Two members approved Tunde's $900 with their own Phantom wallets, then one pressed Pay now: proposal #2 executed on Solana. The app signs nothing.

<p align="center"><img src="docs/screenshot-approve.png" alt="Payout #2 executed after 2 of 2 approvals in Phantom" width="360"></p>

**A replay of a real pump.** On Dec 7 at 08:00 UTC, BONK traded 6.2% above its 24-hour average. A naive payroll would have paid 94% of what was earned; Payday prices at the fair price instead.

![Replay of BONK on Dec 7: naive payroll pays 94% of what was earned, Payday pays at the fair price](docs/screenshot-replay.png)

## Run it

You need Docker and a Coingecko API key (paid plans use `COINGECKO_PLAN=pro`, a free Demo key uses `demo`). A Telegram bot token is optional.

```bash
cp .env.example .env            # add COINGECKO_API_KEY; put your Phantom devnet address in HUMAN_WALLETS
docker compose build
docker compose run --rm payday npm run setup:devnet      # one time: devnet multisig, test tokens, spending limits, payroll
docker compose run --rm payday npm run payday -- preview # dry run: prices every line, moves nothing
docker compose up -d                                     # web app on http://localhost:8080, plus the bot if a token is set
```

Without Docker: `npm ci`, then the same commands with `npm run ...` instead of `docker compose run --rm payday npm run ...`, and `npm start` to run.

`setup:devnet` creates, on Solana devnet:

- a Squads v4 multisig with two demo members, your `HUMAN_WALLETS`, and the agent (the agent can only **initiate**, never approve);
- mock USDC, BONK, JUP and WIF mints funded into the vault (devnet tokens have no market, so `config/price-map.json` maps each one to its real mainnet token for Coingecko prices);
- weekly spending limits for USDC, BONK and WIF, usable only by the agent and only to the contributors' wallets (JUP has none, so JUP lines always need approval);
- `config/payroll.json` with four contributors: Ada, Chioma, Tunde and you;
- then hands the multisig's config authority back to the members, so the agent cannot change its own limits.

### Commands

| Where | Command | What it does |
| --- | --- | --- |
| CLI | `npm run payday -- preview` | Prices every line, shows verdicts, moves nothing |
| CLI | `npm run payday -- run` | Runs payday now (autopay + proposals) |
| CLI | `npm run payday -- retry` | Re-checks held lines |
| CLI | `npm run payday -- replay BONK [YYYY-MM-DD]` | Naive vs fair payout on a real past hour |
| CLI | `npm run approve -- <index>` | Demo members approve and execute a proposal |
| Telegram | `/vault` `/preview` `/payday` `/status` `/payroll` `/policy` `/slip <name>` `/replay <SYMBOL>` | Same, in chat |
| Web | `http://localhost:8080` | Payday, Approvals (Phantom), Treasury, Policy; installable on a phone's home screen |

Phantom on a phone needs the web app on HTTPS (any tunnel or host). On a computer, `localhost` works.

### Deploy (Fly.io)

`fly.toml` runs one always-on machine (web app, scheduler and Telegram bot) with a volume for `data/`.

```bash
fly apps create <your-app>                       # and set app = "<your-app>" in fly.toml
fly volumes create payday_data --region lhr --size 1
fly secrets import < .env                        # set PUBLIC_URL=https://<your-app>.fly.dev and MULTISIG_ADDRESS (from data/devnet.json)
fly deploy
for f in data/*.json; do fly ssh sftp put "$f" "/app/data/$(basename "$f")"; done
fly machine restart                              # picks up the agent key
```

Stop any local copy (`docker compose stop`) first: two copies would run two schedulers and two Telegram bots.

### Configure

- `config/payroll.json`: team name, schedule (`weekday` 0–6, `hour_utc`), and lines.
- `config/policy.json`: copy `config/policy.example.json` and change the thresholds.
- `config/price-map.json`: which mainnet token and pool each mint is priced as.

### Tests

```bash
npm test          # pricing checks, pay-run planning, spending-limit routing, payslips, web API, agent end to end on Coingecko-shaped data
npx tsc --noEmit
```

## How Coingecko is used

All calls go to the Coingecko API (onchain endpoints under `/onchain`), with the key in a header. Every value the agent uses keeps its source URL and time, and payslips show them.

| Endpoint | Used for |
| --- | --- |
| `GET /onchain/networks/solana/tokens/multi/{mints}?include=top_pools` | Token price, 24h volume, top pool and its reserve (liquidity) for every token on the payroll in one call |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?token={mint}&limit=26` | Hourly candles in the paid token, for the 24h VWAP (fair price) and the last-hour move |
| `GET /onchain/networks/solana/pools/{pool}/trades?token={mint}` | Who bought in the last hour; flags one wallet pushing the price |
| `GET /simple/price?ids=usd-coin&vs_currencies=usd,{currency}` | The local-currency value on payslips |

## How Solana is used

- **Squads v4 multisig** holds the payroll treasury (`@sqds/multisig`).
- **Spending limits** (`multisigAddSpendingLimit`, `spendingLimitUse`): the agent pays small lines alone, inside a weekly cap per token and only to listed wallets. The program enforces it.
- **Vault transactions and proposals** for larger lines; members **approve and execute in Phantom** (`signAndSendTransaction`) from the web app.
- **SPL token transfers**; the contributor's token account is created in the same transaction if it doesn't exist.
- **Onchain reads**: vault balances and the remaining amount on each spending limit (Treasury tab).
- Each autopay transfer carries a memo with the run, the dollar amount and the fair price, so the payslip can be checked against the chain. Payslips link each payment to Solana Explorer.

## Honest limits

- The demo runs on devnet with mock tokens priced as their mainnet counterparts. Real payroll would point `SOLANA_RPC_URL` at mainnet and use the real mints.
- Replay is a read-only re-calculation on real past prices, not a record of real payments.
- The optional LLM only writes a short summary; any number in it that isn't in the run is rejected and the built-in text is used.

## License

MIT. Data by Coingecko API.
