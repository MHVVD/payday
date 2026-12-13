# Payday demo: shot list

5 screen recordings plus 10 voice files. Record the screens **in this order**: each one depends on the one before it.

`APP` below means the web app's address: http://localhost:8080 locally, or your deployed HTTPS address.

## Before every recording
- Turn on Do Not Disturb.
- Never show `.env`, any key, the `data/` folder or the Telegram token.
- Zoom the browser to about 110%.
- Wait 2 seconds after you press record, and 3 seconds after the last page loads. Don't trim.
- Move the mouse slowly: the money bags' eyes follow it.

---

## 03_replay (about 25 s)
Shows a real past pump, and how much a naive payroll would have short-changed someone.
1. Start on the Payday tab with the bag parade visible.
2. Pick **BONK** in the token box next to **Replay a real pump**. (Try WIF and JUP first, without recording, and film the one with the biggest gap.)
3. Press **Replay a real pump** and wait for the card.
4. Scroll slowly through it: the REPLAY label, the naive payout against Payday's, and the price a few hours later.
5. Hold on the comparison for 3 seconds.

## 05_preview (about 20 s)
Shows this week's lines with their verdicts and evidence.
1. Start on the Payday tab.
2. Press **Preview payday now** and wait.
3. Scroll slowly past Ada, Chioma, Tunde and You.
4. Open one line's evidence (BONK): fair price, checks passed, Coingecko sources.
5. Hold on the sources for 3 seconds.

## 06_run (about 25 s)
Shows the agent paying on its own, inside the onchain limit.
1. A terminal with a big font, in the payday folder (or on the server, if deployed). Nothing secret on screen.
2. Run:
   ```
   docker compose run --rm payday npm run payday -- run
   ```
3. Let it finish: Ada, Chioma and You paid; Tunde waiting for members (the new proposal, expected **#3**).
4. Switch to the browser, refresh, open the **Treasury** tab.
5. Hover over the limit bars for 3 seconds.

Run it **once only**. A second run this week goes over the weekly limit.

## 07_approve (about 25 s)
Shows a member approving the big line in Phantom.
1. Open **Approvals**. Use only the **newest** proposal (expected #3). Leave #1 and #2 alone, or Tunde is paid more than once.
2. Approve it and sign in Phantom with **account 1**.
3. Switch Phantom to **account 2**, approve again and sign.
4. At 2/2, press **Pay now** and sign.
5. Hold on **Executed** for 3 seconds.

If Phantom asks to connect, press **Connect wallet** at the top; that can stay in the video.

## 08_payslip (about 20 s)
Shows what a contributor sees.
1. Open the newest run's payslip for Ada (or Tunde, now that he's paid).
2. Show the big token amount, the naira value, the price used, and "Why this price is fair".
3. Scroll slowly to the sources (segment 09 uses a close-up of these).
4. Tap **See the payment on Solana Explorer** and let it load.
5. Hold on Explorer for 3 seconds.

Film it on your phone if the app is on HTTPS; otherwise a phone-sized browser window on the computer.

---

## Voice files
Phone voice memos, one file per line, read exactly as written in the plan: **01_intro to 10_close**. Quiet room, phone a hand's width from your mouth. If you stumble, repeat the whole line in the same file.

## Screenshots for the README (take them while filming)
1. A pay run (during 06)
2. A payslip (during 08)
3. The Phantom approval (during 07)
4. A replay (during 03)

## What to send
- 10 voice files, each with a note like "this is 05"
- 5 screen recordings: 03_replay, 05_preview, 06_run, 07_approve, 08_payslip
- 2 links: the repo, and the Solana Explorer link from the payslip in 08
