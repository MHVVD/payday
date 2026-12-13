// Payday web app. Reads the agent's JSON API; approvals are signed in the member's own wallet.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (v) =>
  v == null ? "n/a" : v >= 1 || v === 0 ? v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }) : `$${Number(v).toPrecision(4)}`;
const num = (v) => (v == null ? "n/a" : v.toLocaleString("en-US", { maximumFractionDigits: v >= 100 ? 0 : 4 }));
const short = (k) => `${k.slice(0, 4)}…${k.slice(-4)}`;
const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const api = async (path) => {
  const r = await fetch(path);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
};

const state = { wallet: null, members: null, cluster: "devnet", overview: null, runs: [] };
const STATUS = { paid: "Paid", proposed: "Waiting for members", held: "On hold", failed: "Failed", planned: "Planned" };

// ---------- wallet ----------
const provider = () => window.phantom?.solana ?? (window.solana?.isPhantom ? window.solana : null);
const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
function note(text) {
  $("walletNote").textContent = text;
  $("walletNote").classList.toggle("hidden", !text);
}
$("wallet").addEventListener("click", async () => {
  const p = provider();
  if (!p) {
    if (isMobile) location.href = `https://phantom.app/ul/browse/${encodeURIComponent(location.href)}?ref=${encodeURIComponent(location.origin)}`;
    else note("No Solana wallet found. Install the Phantom extension to approve payouts.");
    return;
  }
  try {
    const { publicKey } = await p.connect();
    onConnected(publicKey.toString());
  } catch (e) {
    note(`Wallet not connected: ${e.message}`);
  }
});
function onConnected(key) {
  state.wallet = key;
  $("wallet").textContent = short(key);
  const m = state.members?.members.find((x) => x.key === key);
  if (state.members)
    note(m?.canApprove ? `You're a member of this treasury. Make sure your wallet is set to Solana ${state.cluster}.` : "This wallet isn't a member, so it can view but not approve.");
  renderProposals();
}
async function sign(action, index) {
  const p = provider();
  if (!p || !state.wallet) return note("Connect your wallet first.");
  try {
    note(`Preparing ${action} for proposal #${index}…`);
    const { transaction } = await api(`/api/proposals/${index}/${action}?member=${state.wallet}`);
    const tx = solanaWeb3.VersionedTransaction.deserialize(Uint8Array.from(atob(transaction), (c) => c.charCodeAt(0)));
    const { signature } = await p.signAndSendTransaction(tx);
    note(`Sent. Waiting for Solana to confirm ${short(signature)}…`);
    setTimeout(() => refreshProposals().then(() => note(`Proposal #${index}: ${action} sent (${short(signature)}).`)), 4000);
  } catch (e) {
    note(`${action === "execute" ? "Payout not executed" : "Not approved"}: ${e.message}`);
  }
}

// ---------- tabs ----------
document.querySelectorAll("nav button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("hidden", t.id !== b.dataset.tab));
    if (b.dataset.tab === "treasury") renderTreasury();
    if (b.dataset.tab === "policy") renderPolicy();
  }),
);

// ---------- a pay run ----------
function chip(cls, text) {
  return `<span class="chip ${esc(cls)}">${esc(text)}</span>`;
}
function lineCard(run, l) {
  const amt = l.amount != null ? `${num(l.amount)} ${esc(l.paidIn)}` : esc(l.token);
  const swap = l.paidIn !== l.token ? ` <span class="muted small">(asked for ${esc(l.token)})</span>` : "";
  const route =
    l.status === "paid" ? "Paid by the agent within its on-chain limit" : l.status === "proposed" ? `Proposal #${esc(l.proposal?.index)}` : l.route === "autopay" ? "The agent pays this itself" : l.route === "proposal" ? "Members approve this" : "";
  const naive =
    l.naiveAmount && l.amount && l.paidIn === l.token && Math.abs(l.naiveAmount / l.amount - 1) > 0.02
      ? `<p class="why">A bot using the price of the moment would have sent ${num(l.naiveAmount)} ${esc(l.token)}.</p>`
      : "";
  const slip = run.replay ? "" : `<a class="small" href="/slip/${esc(run.id)}/${l.i}">Payslip</a>`;
  return `<div class="card">
    <div class="row"><span class="sym">${esc(l.name)}</span>${chip(l.status, run.dryRun && l.status === "planned" ? "Preview" : STATUS[l.status])}</div>
    <p class="muted small">${esc(l.role)} · owed ${usd(l.usd)}</p>
    <p class="amount">${amt}${swap}</p>
    <p class="why">${esc(l.reason)}${l.error ? ` ${esc(l.error)}` : ""}</p>${naive}
    <div class="row small"><span class="muted">${esc(route)}</span>${slip}</div>
  </div>`;
}
function evidenceCard(a) {
  const checks = a.checks.map((c) => `<li class="${c.ok ? "" : "bad"}">${esc(c.text)}</li>`).join("");
  const figs = a.figures.map((f) => `<tr><td>${esc(f.label)}<br><code>${esc(f.source)}</code></td><td>${f.unit === "usd" ? usd(f.value) : f.unit === "pct" ? `${f.value}%` : num(f.value)}</td></tr>`).join("");
  return `<div class="card">
    <div class="row"><span class="sym">${esc(a.symbol)}</span>${chip(a.verdict, a.verdict === "pay" ? "Safe to pay" : a.verdict === "hold" ? "Hold" : "Pay in USDC")}</div>
    <p class="why">${esc(a.reason)}</p>
    <div class="row small" style="margin-top:6px"><span>Fair price <b>${usd(a.fairPriceUsd)}</b></span><span class="muted">price now ${usd(a.spotUsd)}</span></div>
    <ul class="checks">${checks}</ul>
    <details><summary>Figures and sources</summary><table class="figs">${figs}</table></details>
  </div>`;
}
function renderRun(run) {
  if (!run) {
    $("runView").innerHTML = `<div class="card"><p>No payday has run yet. Tap <b>Preview payday now</b> to see what it would pay.</p></div>`;
    return;
  }
  const t = run.totals;
  const banner = run.replay ? `<div class="banner">⏪ ${esc(run.replay)}</div>` : run.dryRun ? `<div class="banner dry">Preview at ${esc(when(run.at))}. No money moved.</div>` : "";
  const stats = run.dryRun || run.replay
    ? `<div class="stats"><div class="stat"><b>${usd(t.usd)}</b><span>owed</span></div><div class="stat"><b>${run.lines.filter((l) => l.route === "autopay" && l.status === "planned").length}</b><span>agent would pay</span></div><div class="stat"><b>${run.lines.filter((l) => l.status === "held").length}</b><span>on hold</span></div></div>`
    : `<div class="stats"><div class="stat"><b>${usd(t.paidUsd)}</b><span>paid</span></div><div class="stat"><b>${usd(t.proposedUsd)}</b><span>waiting</span></div><div class="stat"><b>${usd(t.heldUsd)}</b><span>on hold</span></div></div>`;
  $("runView").innerHTML = `${banner}
    <div class="card"><div class="row"><span class="sym">${esc(run.team)}</span><span class="muted small">${esc(when(run.at))}</span></div>${stats}</div>
    <h2>People</h2>${run.lines.map((l) => lineCard(run, l)).join("")}
    <h2>Price checks</h2>${Object.values(run.assessments).map(evidenceCard).join("") || '<p class="muted small">Only stablecoins in this run.</p>'}`;
}
async function loadOverview() {
  const ov = await api("/api/overview");
  state.overview = ov;
  state.cluster = ov.cluster;
  $("team").textContent = `${ov.team} · payday ${["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"][ov.schedule.weekday]} ${ov.schedule.hour_utc}:00 UTC`;
  $("runPicker").innerHTML = ov.runs.map((r) => `<option value="${esc(r.id)}">${esc(when(r.at))}${r.replay ? " · replay" : r.dryRun ? " · preview" : ""}</option>`).join("");
  $("runPicker").classList.toggle("hidden", ov.runs.length === 0);
  return ov;
}
$("runPicker").addEventListener("change", async (e) => renderRun(await api(`/api/runs/${e.target.value}`)));
$("previewBtn").addEventListener("click", async () => {
  $("previewBtn").disabled = true;
  $("previewBtn").textContent = "Checking prices…";
  try {
    const run = await api("/api/preview");
    renderRun(run);
    await loadOverview();
    $("runPicker").value = run.id;
  } catch (e) {
    $("runView").innerHTML = `<div class="card">Preview failed: ${esc(e.message)}</div>`;
  } finally {
    $("previewBtn").disabled = false;
    $("previewBtn").textContent = "Preview payday now";
  }
});

// ---------- replay ----------
async function loadReplayTokens() {
  try {
    const { payroll } = await api("/api/policy");
    const syms = [...new Set(payroll.lines.map((l) => l.token.toUpperCase()))].filter((t) => t !== "USDC");
    $("replayToken").innerHTML = syms.map((t) => `<option>${esc(t)}</option>`).join("");
  } catch {}
}
function comparisonCard(c) {
  const later = c.later ? `<p class="small">${c.later.hours} hours later the price was $${Number(c.later.priceUsd).toPrecision(4)}.</p>` : "";
  return `<div class="card">
    <h3>Pay $${c.usd} in ${esc(c.symbol)} at ${esc(c.at)}</h3>
    <p>At the spot price ($${Number(c.spotUsd).toPrecision(4)}) a naive payroll sends <b>${Number(c.naiveTokens).toLocaleString()} ${esc(c.symbol)}</b>, worth ${Number(c.naiveValuePct).toFixed(0)}% of what the contributor earned.</p>
    <p>Payday's fair price is $${Number(c.fairUsd).toPrecision(4)} (24-hour average), so it sends <b>${Number(c.fairTokens).toLocaleString()} ${esc(c.symbol)}</b>, or holds while the market is being pushed.</p>
    ${later}
    <p class="small muted">Source: ${esc(c.source)}. Data by Coingecko API.</p>
  </div>`;
}
$("replayBtn").addEventListener("click", async () => {
  const sym = $("replayToken").value;
  if (!sym) return;
  $("replayBtn").disabled = true;
  $("replayBtn").textContent = "Reading history…";
  try {
    const r = await api(`/api/replay?symbol=${encodeURIComponent(sym)}`);
    renderRun(r.run);
    $("runView").insertAdjacentHTML("afterbegin", comparisonCard(r.comparison));
    await loadOverview();
    $("runPicker").value = r.run.id;
  } catch (e) {
    $("runView").innerHTML = `<div class="card">Replay failed: ${esc(e.message)}</div>`;
  } finally {
    $("replayBtn").disabled = false;
    $("replayBtn").textContent = "Replay a real pump";
  }
});
loadReplayTokens();

// ---------- approvals ----------
async function refreshProposals() {
  try {
    const [members, { proposals }] = await Promise.all([api("/api/members"), api("/api/proposals")]);
    state.members = members;
    state.proposals = proposals;
    if (state.wallet) onConnected(state.wallet);
    else renderProposals();
  } catch (e) {
    $("proposalList").innerHTML = `<div class="card">Couldn't read proposals: ${esc(e.message)}</div>`;
  }
}
function renderProposals() {
  const list = state.proposals ?? [];
  const pending = list.filter((p) => p.status === "Active" || p.status === "Approved").length;
  $("pendingBadge").textContent = pending;
  $("pendingBadge").classList.toggle("hidden", !pending);
  const me = state.members?.members.find((m) => m.key === state.wallet);
  $("proposalList").innerHTML =
    list
      .map((p) => {
        const lines = p.lines.map((l) => `<div class="kv"><span>${esc(l.name)}</span><span>${num(l.amount)} ${esc(l.paidIn)} (${usd(l.usd)})</span></div>`).join("");
        const canApprove = me?.canApprove && p.status === "Active" && !p.approved.includes(state.wallet);
        const canExecute = me?.canExecute && p.status === "Approved";
        return `<div class="card">
          <div class="row"><span class="sym">Payout #${esc(p.index)}</span><span class="tag ${esc(p.status)}">${esc(p.status)}</span></div>
          <p class="muted small">${p.approved.length} of ${p.threshold} approvals${p.runId ? ` · from payday ${esc(p.runId)}` : ""}</p>
          ${lines || '<p class="muted small">Not drafted by this agent.</p>'}
          <div class="actions">
            ${canApprove ? `<button class="btn" data-act="approve" data-i="${esc(p.index)}">Approve</button>` : ""}
            ${canExecute ? `<button class="btn" data-act="execute" data-i="${esc(p.index)}">Pay now</button>` : ""}
            <a class="small" href="${esc(p.link)}" target="_blank" rel="noopener">View on Solana Explorer</a>
          </div></div>`;
      })
      .join("") || '<div class="card muted">No payouts are waiting.</div>';
  document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => sign(b.dataset.act, b.dataset.i)));
}

// ---------- treasury and policy ----------
async function renderTreasury() {
  $("treasuryView").innerHTML = '<p class="muted">Loading…</p>';
  try {
    const t = await api("/api/treasury");
    const rows = t.positions.map((p) => `<div class="kv"><span>${esc(p.symbol)} · ${num(p.amount)}</span><span>${usd(p.valueUsd)}</span></div>`).join("");
    const limits = t.limits
      .map((l) => {
        const pct = l.amount ? (l.remaining / l.amount) * 100 : 0;
        return `<div class="card"><div class="row"><span class="sym">${esc(l.symbol)}</span><span class="muted small">per ${esc(l.period)}</span></div>
          <div class="bar"><div style="width:${pct.toFixed(0)}%"></div></div>
          <p class="muted small">${num(l.remaining)} of ${num(l.amount)} left · only to ${l.destinations.length || "any"} approved wallet${l.destinations.length === 1 ? "" : "s"}</p></div>`;
      })
      .join("");
    $("treasuryView").innerHTML = `<div class="card total"><p class="muted small">Treasury value</p><p class="big">${usd(t.totalUsd)}</p>${rows}
      <p class="small" style="margin-top:8px"><a href="${state.members?.links.vault ?? "#"}" target="_blank" rel="noopener">Vault on Solana Explorer</a></p></div>
      <h2>What the agent may pay on its own</h2>
      <p class="muted small">Enforced by the Squads program on Solana, not by the agent's code.</p>${limits || '<div class="card muted">No spending limit: every payout needs members.</div>'}`;
  } catch (e) {
    $("treasuryView").innerHTML = `<div class="card">Couldn't read the treasury: ${esc(e.message)}</div>`;
  }
}
async function renderPolicy() {
  const { policy: p, payroll } = await api("/api/policy");
  const rules = [
    `Pay at the ${p.vwap_hours}-hour volume-weighted price, not the price of the moment.`,
    `Hold a token whose price is more than ${p.max_divergence_pct}% from that, or moved more than ${p.max_move_1h_pct}% in an hour.`,
    `Hold if one wallet made more than ${p.max_buyer_share_pct}% of the last hour's buys during a move.`,
    `Pay in USDC if the pool holds under ${usd(p.min_pool_reserve_usd)}, or selling the pay would move the price over ${p.max_sell_impact_pct}%.`,
    `After ${p.max_hold_hours} hours on hold, pay in ${p.thin_fallback === "usdc" ? "USDC" : "the token once members decide"}.`,
    `The agent pays lines up to ${usd(p.autopay_max_usd)} itself; members approve the rest.`,
    `Members can't execute a payout if the price moved more than ${p.max_drift_pct}% since it was drafted.`,
  ];
  $("policyView").innerHTML = `<div class="card"><ul class="checks">${rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>
    <p class="muted small">These checks are plain code run on Coingecko data. No AI decides who gets paid what.</p>
    <h2>Payroll</h2>${payroll.lines.map((l) => `<div class="kv"><span>${esc(l.name)}${l.role ? ` · ${esc(l.role)}` : ""}</span><span>${usd(l.usd)} in ${esc(l.token)}</span></div>`).join("")}`;
}

// ---------- payslip page ----------
async function renderSlip(runId, i) {
  $("app").classList.add("hidden");
  document.body.classList.add("slip");
  $("slipPage").classList.remove("hidden");
  try {
    const s = await api(`/api/slip/${runId}/${i}`);
    const l = s.line;
    const amt = l.amount != null ? `${num(l.amount)} ${esc(l.paidIn)}` : "Not paid yet";
    const local = s.local ? `<p class="local">≈ ${num(Math.round(s.local.value))} ${esc(s.local.currency)} at Coingecko's rate</p>` : "";
    const a = s.assessment;
    const proof = s.links.tx
      ? `<a href="${esc(s.links.tx)}" target="_blank" rel="noopener">See the payment on Solana Explorer</a>`
      : s.links.proposal
        ? `<a href="${esc(s.links.proposal)}" target="_blank" rel="noopener">See the payout proposal</a>`
        : "";
    $("slipPage").innerHTML = `
      ${s.replay ? `<div class="banner">⏪ ${esc(s.replay)}</div>` : s.dryRun ? '<div class="banner dry">Preview payslip. No money moved.</div>' : ""}
      <div class="card slip">
        <p class="muted small">${esc(s.team)} · payslip · ${esc(when(s.at))}</p>
        <div class="row"><span class="sym">${esc(l.name)}</span>${chip(l.status, STATUS[l.status])}</div>
        <p class="big">${amt}</p>${local}
        <div class="kv"><span>Owed</span><span>${usd(l.usd)}</span></div>
        <div class="kv"><span>Price used</span><span>${usd(l.priceUsd)} per ${esc(l.paidIn)}</span></div>
        ${l.paidIn !== l.token ? `<div class="kv"><span>Asked for</span><span>${esc(l.token)}</span></div>` : ""}
        <div class="kv"><span>Wallet</span><span><a href="${esc(s.links.wallet)}" target="_blank" rel="noopener">${esc(short(l.wallet))}</a></span></div>
        <p class="why">${esc(l.reason)}</p>
        <p class="small" style="margin-top:8px">${proof}</p>
      </div>
      ${a ? `<h2>Why this price is fair</h2>${evidenceCard(a)}` : ""}
      <p class="small"><a href="/">Open Payday</a></p>`;
  } catch (e) {
    $("slipPage").innerHTML = `<div class="card">${esc(e.message)}</div>`;
  }
}

// ---------- start ----------
async function start() {
  const slip = location.pathname.match(/^\/slip\/([\w-]+)\/(\d+)/);
  if (slip) return renderSlip(slip[1], slip[2]);
  const ov = await loadOverview().catch((e) => ($("runView").innerHTML = `<div class="card">Can't reach the agent: ${esc(e.message)}</div>`));
  const runRoute = location.pathname.match(/^\/run\/([\w-]+)/);
  if (runRoute) {
    renderRun(await api(`/api/runs/${runRoute[1]}`).catch(() => null));
    $("runPicker").value = runRoute[1];
  } else if (ov?.lastRun) {
    renderRun(ov.lastRun);
    $("runPicker").value = ov.lastRun.id;
  } else if (ov) renderRun(ov.runs[0] ? await api(`/api/runs/${ov.runs[0].id}`) : null);
  refreshProposals();
  $("refreshed").textContent = `Updated ${new Date().toLocaleTimeString([], { timeStyle: "short" })}`;
  const p = provider();
  if (p) p.connect({ onlyIfTrusted: true }).then(({ publicKey }) => onConnected(publicKey.toString())).catch(() => {});
}
start();
setInterval(() => !document.hidden && refreshProposals(), 60_000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
