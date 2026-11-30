(() => {
"use strict";
const POS = ["Smasher", "Lifter", "Defender"];
const TEAM_IDS = ["t1","t2","t3","t4","t5","t6","t7","t8"];

const S = {
  data: null, raw: "", off: 0, tab: "live", editId: null,
  q: "", fpos: "", fstat: "", busy: false, lastTop: null, lastKey: null, flash: false, upKey: null,
  session: loadSession(), online: true,
};

/* ---------------- utils ---------------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const rs = n => "₹" + Number(n || 0).toLocaleString("en-IN");
const srvNow = () => Date.now() + S.off;
let toastT;
function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.remove("hide"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add("hide"), 3000); }
function loadSession() { try { return JSON.parse(localStorage.getItem("vb_session") || "null"); } catch { return null; } }
function saveSession(s) { S.session = s; try { s ? localStorage.setItem("vb_session", JSON.stringify(s)) : localStorage.removeItem("vb_session"); } catch {} }
const isAdmin = () => S.session && S.session.role === "admin";
const myTeam = () => (S.session && S.session.role === "owner") ? S.session.team : null;

async function api(path, body) {
  const opts = { method: body ? "POST" : "GET", headers: {} };
  if (S.session && S.session.token) opts.headers.Authorization = "Bearer " + S.session.token;
  if (body) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
  const r = await fetch("/api/" + path, opts);
  let j = {}; try { j = await r.json(); } catch {}
  if (r.status === 401 && path !== "login" && S.session) { saveSession(null); render(true); toast("Session expired — please log in again."); }
  if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")");
  return j;
}
async function act(path, body, okMsg) {
  try { const j = await api(path, body || {}); if (okMsg) toast(okMsg); poll(true); return j; }
  catch (e) { toast(e.message); return null; }
}

function placeholder(name) {
  const ini = String(name || "?").trim().split(/\s+/).map(w => w[0] || "").join("").slice(0, 2).toUpperCase() || "?";
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 160"><rect width="120" height="160" fill="#243256"/><text x="60" y="95" font-family="Arial" font-size="44" font-weight="700" fill="#93a0c4" text-anchor="middle">${esc(ini)}</text></svg>`);
}
const photoSrc = p => !p ? placeholder("?") : p.photoV ? `/api/photo/${encodeURIComponent(p.id)}?v=${p.photoV}` : placeholder(p.name);

/* ---------------- derived ---------------- */
const D = () => S.data;
const cfg = () => D().cfg;
const teamName = id => { const t = D().teams.find(x => x.id === id); return t ? t.name : id; };
const players = () => D().players;
const pById = id => players().find(p => p.id === id);
const curPlayer = () => D().auction.playerId ? pById(D().auction.playerId) : null;
function teamStats() {
  const st = {}; TEAM_IDS.forEach(t => st[t] = { spent: 0, count: 0, roster: [] });
  players().forEach(p => { if (p.status === "sold" && st[p.soldTo]) { st[p.soldTo].spent += Number(p.price || 0); st[p.soldTo].count++; st[p.soldTo].roster.push(p); } });
  TEAM_IDS.forEach(t => { st[t].left = cfg().purse - st[t].spent; st[t].roster.sort((a, b) => (b.price || 0) - (a.price || 0)); });
  return st;
}
const top = () => { const a = D().auction; return a.highTeam ? { team: a.highTeam, amount: a.highBid } : null; };
const timeUp = () => D().auction.status === "live" && D().auction.timerEnd && D().auction.timerEnd <= srvNow();

/* ---------------- polling ---------------- */
let pollT = null, inflight = false;
async function poll(force) {
  clearTimeout(pollT);
  if (inflight && !force) { schedule(); return; }
  inflight = true;
  try {
    const j = await api("state");
    S.off = j.now - Date.now();
    const raw = JSON.stringify({ ...j, now: 0 });
    if (!S.online) { S.online = true; }
    if (raw !== S.raw) { S.raw = raw; S.data = j; notify(); render(); }
    else updateHeader();
  } catch (e) {
    if (S.online) { S.online = false; updateHeader(); }
    if (!S.data) $("#app").innerHTML = `<div class="empty">Can't reach the server: ${esc(e.message)}</div>`;
  } finally { inflight = false; schedule(); }
}
function schedule() { clearTimeout(pollT); pollT = setTimeout(poll, document.hidden ? 6000 : 1500); }
document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(true); });

function notify() {
  const a = D().auction, t = top(), mine = myTeam();
  const tk = t ? a.lot + ":" + t.team + ":" + t.amount : null;
  if (tk && tk !== S.lastTop) {
    if (S.lastTop && mine && S.lastTop.startsWith(a.lot + ":" + mine + ":") && t.team !== mine) toast("You've been outbid — " + teamName(t.team) + " bid " + rs(t.amount));
    S.flash = true;
  }
  S.lastTop = tk;
  const key = a.status + ":" + (a.lot || "");
  if (S.lastKey && key !== S.lastKey) {
    const p = curPlayer(), nm = p ? p.name : "Player";
    if (a.status === "sold" && a.result) toast(`SOLD! ${nm} → ${teamName(a.result.team)} for ${rs(a.result.price)}`);
    else if (a.status === "unsold") toast(nm + " is UNSOLD");
    else if (a.status === "live" && !S.lastKey.startsWith("paused:")) toast("Bidding open: " + nm);
  }
  S.lastKey = key;
}
setInterval(() => {
  const el = $("#timerTxt"); if (!el || !S.data) return;
  const a = D().auction;
  if (a.status === "live" && a.timerEnd) {
    const s = Math.max(0, Math.ceil((a.timerEnd - srvNow()) / 1000));
    el.textContent = s > 0 ? s + "s" : "Time up"; el.classList.toggle("low", s <= 10);
    const k = s === 0 ? a.lot + ":" + a.timerEnd : null;
    if (k !== S.upKey) { S.upKey = k; render(); }
  }
}, 400);

/* ---------------- header / login ---------------- */
function updateHeader() {
  if (!S.data) return;
  const a = D().auction, chip = $("#statusChip");
  $("#appTitle").textContent = cfg().title; document.title = cfg().title;
  chip.className = "chip" + (a.status === "live" ? " live" : "");
  chip.textContent = { live: "LIVE", paused: "PAUSED", ready: "READY", sold: "SOLD", unsold: "UNSOLD", idle: "WAITING" }[a.status] || "WAITING";
  const mine = myTeam();
  $("#subTitle").innerHTML = (S.online ? "" : '<span class="offline">Reconnecting… </span>') +
    esc(isAdmin() ? "Admin · " + "Auctioneer panel" : mine ? teamName(mine) + " · Owner" : "Live dashboard");
  $("#lockBtn").classList.toggle("on", isAdmin());
  $("#lockBtn").title = isAdmin() ? "Admin logout" : "Admin login";
  $("#lockIcon").innerHTML = isAdmin()
    ? '<rect x="4" y="10.5" width="16" height="10.5" rx="2.5"/><path d="M8 10.5V7a4 4 0 0 1 7.6-1.8"/><circle cx="12" cy="15.5" r="1.4" fill="currentColor"/>'
    : '<rect x="4" y="10.5" width="16" height="10.5" rx="2.5"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/><circle cx="12" cy="15.5" r="1.4" fill="currentColor"/>';
  $("#ownerBtn").classList.toggle("on", !!mine);
  $("#ownerBtn").title = mine ? "Owner logout" : "Team owner login";
  $("#ownerBtn").classList.toggle("hide", isAdmin());
}
let loginRole = "admin";
function openLogin(role) {
  loginRole = role;
  $("#loginTitle").textContent = role === "admin" ? "Admin login" : "Team owner login";
  $("#loginErr").textContent = ""; $("#loginForm").reset();
  $("#loginModal").classList.remove("hide"); setTimeout(() => $("#lu").focus(), 30);
}
const closeLogin = () => $("#loginModal").classList.add("hide");
$("#lockBtn").onclick = () => {
  if (isAdmin()) { if (confirm("Log out of admin?")) { saveSession(null); S.tab = "live"; render(true); toast("Logged out"); } }
  else openLogin("admin");
};
$("#ownerBtn").onclick = () => {
  if (myTeam()) { if (confirm("Log out of " + teamName(myTeam()) + "?")) { saveSession(null); render(true); toast("Logged out"); } }
  else openLogin("owner");
};
$("#loginClose").onclick = closeLogin;
$("#loginModal").addEventListener("click", e => { if (e.target.id === "loginModal") closeLogin(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeLogin(); });
$("#loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
  try {
    const j = await api("login", { role: loginRole, username: $("#lu").value, password: $("#lp").value });
    saveSession({ token: j.token, role: j.role, team: j.team || null });
    closeLogin(); S.tab = "live"; S.raw = ""; await poll(true); render(true);
    toast(j.role === "admin" ? "Welcome, Admin" : "Logged in as " + teamName(j.team));
  } catch (err) { $("#loginErr").textContent = err.message; }
  finally { btn.disabled = false; }
});

/* ---------------- render ---------------- */
function render(full) {
  if (!S.data) return;
  updateHeader();
  const app = $("#app"), ae = document.activeElement;
  if (!full && ae && app.contains(ae) && ae.matches("input,textarea,select") && !ae.closest("[data-live]")) { renderParts(); return; }
  if (isAdmin()) app.innerHTML = adminView();
  else if (myTeam()) app.innerHTML = ownerView(myTeam());
  else app.innerHTML = publicView();
  S.flash = false;
}
function renderParts() { document.querySelectorAll("[data-live]").forEach(el => { const f = parts[el.dataset.live]; if (f) el.innerHTML = f(); }); S.flash = false; }

function liveCard() {
  const a = D().auction, p = curPlayer(), t = top();
  if (!p || a.status === "idle") return `<div class="empty"><div class="disp" style="font-size:22px">Waiting for the next player</div><div class="small">The auctioneer will put a player on the block.</div></div>`;
  let bid;
  if (a.status === "sold" && a.result) bid = `<span class="stamp sold">SOLD</span><div style="margin-top:10px"><b>${esc(teamName(a.result.team))}</b> · <span class="disp" style="font-size:22px;color:var(--accent)">${rs(a.result.price)}</span></div>`;
  else if (a.status === "unsold") bid = `<span class="stamp unsold">UNSOLD</span>`;
  else bid = `<div class="small muted">${t ? "Current highest bid" : "Opening bid"}</div>
    <div class="bidamt${S.flash ? " flash" : ""}">${rs(t ? t.amount : cfg().base)}</div>
    <div style="margin-top:6px">${t ? `Leading: <b>${esc(teamName(t.team))}</b>` : `<span class="muted">No bids yet</span>`}</div>
    ${a.status === "live" && a.timerEnd ? `<div class="row" style="margin-top:8px"><span class="small muted">Time left</span><span id="timerTxt" class="timer">…</span></div>` : ""}
    ${a.status === "ready" ? `<div class="small muted" style="margin-top:6px">Bidding not started yet</div>` : ""}
    ${a.status === "paused" ? `<div class="small" style="margin-top:6px;color:var(--live)">Bidding paused</div>` : ""}`;
  return `<div class="pc"><img class="photo" alt="" src="${esc(photoSrc(p))}">
    <div><div class="pname">${esc(p.name)}</div><span class="pos ${esc(p.position)}">${esc(p.position)}</span>
    <div class="muted small">📍 ${esc(p.place || "—")}</div><div class="muted small">Base price ${rs(cfg().base)}</div>
    <div class="bidbox">${bid}</div></div></div>`;
}
function teamsGrid() {
  const st = teamStats(), t = top(), a = D().auction, mine = myTeam();
  return `<div class="teams">${D().teams.map(tm => `<div class="tm${t && t.team === tm.id && ["live","paused"].includes(a.status) ? " lead" : ""}${mine === tm.id ? " me" : ""}">
    <div class="nm">${esc(tm.name)}${mine === tm.id ? " (you)" : ""}</div><div class="pr">${rs(st[tm.id].left)}</div>
    <div class="small muted">${st[tm.id].count}/${cfg().max} players</div>
    <div class="bar"><i style="width:${Math.min(100, st[tm.id].count / cfg().max * 100)}%"></i></div></div>`).join("")}</div>`;
}
function feed() {
  const b = D().bids;
  if (!b.length) return `<div class="small muted">No bids for this player yet.</div>`;
  return `<div class="feed">${b.map(x => `<div><span>${esc(teamName(x.team))}</span><b>${rs(x.amount)}</b></div>`).join("")}</div>`;
}
function recentSold() {
  const s = players().filter(p => p.status === "sold").sort((a, b) => (b.price || 0) - (a.price || 0));
  if (!s.length) return `<div class="small muted">No players sold yet.</div>`;
  return `<div class="plist">${s.map(p => `<div class="pi"><img alt="" loading="lazy" src="${esc(photoSrc(p))}"><div class="b"><b>${esc(p.name)}</b><span class="pos ${esc(p.position)}" style="margin:2px 0">${esc(p.position)}</span><div class="small muted">${esc(teamName(p.soldTo))}</div></div><div class="disp" style="font-size:17px">${rs(p.price)}</div></div>`).join("")}</div>`;
}
function overview() {
  const ps = players(), sold = ps.filter(p => p.status === "sold"), uns = ps.filter(p => p.status === "unsold");
  const spent = sold.reduce((s, p) => s + Number(p.price || 0), 0);
  const box = (k, v) => `<div class="stat"><div class="v">${v}</div><div class="k">${k}</div></div>`;
  return `<div class="stats">${box("Players registered", ps.length)}${box("Sold", sold.length)}${box("Unsold", uns.length)}${box("Remaining", ps.length - sold.length - uns.length)}${box("Total spent", rs(spent))}${box("Slots left", TEAM_IDS.length * cfg().max - sold.length)}</div>`;
}
function adminControls() {
  const a = D().auction, t = top(), p = curPlayer();
  if (!p || a.status === "idle") return `<div class="row"><button class="pri" data-act="random">Random next player</button><span class="small muted">or pick one from the list below</span></div>`;
  const b = [];
  if (a.status === "ready") b.push(`<button class="pri" data-act="start">▶ Start bidding</button>`);
  if (a.status === "live") b.push(`<button data-act="pause">❚❚ Pause</button>`);
  if (a.status === "paused") b.push(`<button class="pri" data-act="resume">▶ Resume</button>`);
  if (a.status === "live" && a.timerEnd) b.push(`<button data-act="extend">+15s</button>`);
  if (["live","paused"].includes(a.status)) b.push(`<button class="ok" data-act="sold" ${t ? "" : "disabled"}>SOLD${t ? " → " + esc(teamName(t.team)) + " " + rs(t.amount) : ""}</button>`);
  if (["live","paused","ready"].includes(a.status)) b.push(`<button class="bad" data-act="unsold">UNSOLD</button>`);
  if (["sold","unsold"].includes(a.status)) { b.push(`<button class="pri" data-act="random">Random next player</button>`); b.push(`<button data-act="clear">Clear block</button>`); }
  return `<div class="row">${b.join("")}</div>`;
}
function queueList() {
  const a = D().auction;
  const av = players().filter(p => p.status === "available" || p.status === "unsold")
    .sort((x, y) => (x.status === "unsold") - (y.status === "unsold") || String(x.name).localeCompare(y.name));
  if (!av.length) return `<div class="small muted">No players waiting. Add players in the Players tab.</div>`;
  return `<div class="plist">${av.map(p => `<div class="pi"><img alt="" loading="lazy" src="${esc(photoSrc(p))}"><div class="b"><b>${esc(p.name)}</b><span class="pos ${esc(p.position)}" style="margin:2px 0">${esc(p.position)}</span> ${p.status === "unsold" ? '<span class="tag unsold">UNSOLD</span>' : ""}<div class="small muted">${esc(p.place)}</div></div>
    <div class="act"><button class="pri" data-put="${esc(p.id)}" ${p.id === a.playerId && ["live","paused","ready"].includes(a.status) ? "disabled" : ""}>Auction</button></div></div>`).join("")}</div>`;
}
const parts = { live: liveCard, teams: teamsGrid, feed, ctl: adminControls, queue: queueList, overview, sold: recentSold, mystats: myStats, ownerbid: ownerBid, roster: myRoster };

/* ----- public ----- */
function publicView() {
  return `<div class="grid live-grid mt">
    <div class="grid" style="align-content:start">
      <div class="card"><div class="sec-h"><h2>On the block</h2></div><div data-live="live">${liveCard()}</div></div>
      <div class="card"><div class="sec-h"><h2>Bid activity</h2></div><div data-live="feed">${feed()}</div></div>
    </div>
    <div class="grid" style="align-content:start">
      <div class="card"><div class="sec-h"><h2>Team purses</h2></div><div data-live="teams">${teamsGrid()}</div></div>
      <div class="card"><div class="sec-h"><h2>Sold players</h2></div><div data-live="sold">${recentSold()}</div></div>
    </div></div>
    <div class="banner mt">Team owner? Tap the 👤 icon at the top to log in and bid.</div>`;
}

/* ----- owner ----- */
function myStats() {
  const st = teamStats()[myTeam()];
  return `<div class="mybar"><div class="stat"><div class="v" style="color:var(--accent)">${rs(st.left)}</div><div class="k">Purse left</div></div>
  <div class="stat"><div class="v">${st.count}/${cfg().max}</div><div class="k">Players</div></div>
  <div class="stat"><div class="v">${rs(st.spent)}</div><div class="k">Spent</div></div></div>`;
}
function ownerBid() {
  const mine = myTeam(), a = D().auction, t = top(), st = teamStats()[mine], inc = cfg().inc;
  if (!curPlayer() || ["idle","sold","unsold"].includes(a.status)) return "";
  const next = t ? t.amount + inc : cfg().base;
  let reason = "";
  if (a.status !== "live") reason = a.status === "paused" ? "Bidding is paused." : "Waiting for the auctioneer to start bidding.";
  else if (timeUp()) reason = "Time is up — waiting for the auctioneer.";
  else if (t && t.team === mine) reason = "🏆 You're the highest bidder!";
  else if (st.count >= cfg().max) reason = "Your squad is full.";
  else if (next > st.left) reason = "Not enough purse to bid higher.";
  const dis = !!reason || S.busy;
  const btn = (amt, cls, lbl) => `<button class="${cls}" data-bid="${amt}" ${dis || amt > st.left ? "disabled" : ""}>${lbl}</button>`;
  return `<div class="bidbtns">${btn(next, "pri main", "BID " + rs(next))}${btn(next + inc, "", rs(next + inc))}${btn(next + inc * 4, "", rs(next + inc * 4))}</div>
    <div class="note" style="${t && t.team === mine ? "color:var(--ok);font-weight:600" : ""}">${esc(reason)}</div>`;
}
function myRoster() {
  const r = teamStats()[myTeam()].roster;
  if (!r.length) return `<div class="small muted">No players bought yet.</div>`;
  return `<div class="plist">${r.map(p => `<div class="pi"><img alt="" loading="lazy" src="${esc(photoSrc(p))}"><div class="b"><b>${esc(p.name)}</b><span class="pos ${esc(p.position)}" style="margin:2px 0">${esc(p.position)}</span><div class="small muted">${esc(p.place)}</div></div><div class="disp" style="font-size:17px">${rs(p.price)}</div></div>`).join("")}</div>`;
}
function ownerView() {
  return `<div class="mt" data-live="mystats">${myStats()}</div>
  <div class="card mt"><div data-live="live">${liveCard()}</div><div data-live="ownerbid">${ownerBid()}</div></div>
  <div class="card mt"><div class="sec-h"><h2>My squad</h2></div><div data-live="roster">${myRoster()}</div></div>
  <div class="card mt"><div class="sec-h"><h2>All teams</h2></div><div data-live="teams">${teamsGrid()}</div></div>`;
}

/* ----- admin ----- */
function adminView() {
  const tabs = [["live","Live auction"],["players","Players"],["teams","Teams & owners"],["results","Results"],["settings","Settings"]];
  let body = "";
  if (S.tab === "live") body = `<div data-live="overview" style="margin-bottom:16px">${overview()}</div>
    <div class="grid live-grid">
      <div class="grid" style="align-content:start">
        <div class="card"><div class="sec-h"><h2>On the block</h2></div><div data-live="live">${liveCard()}</div><div class="mt" data-live="ctl">${adminControls()}</div></div>
        <div class="card"><div class="sec-h"><h2>Players waiting</h2></div><div data-live="queue">${queueList()}</div></div>
      </div>
      <div class="grid" style="align-content:start">
        <div class="card"><div class="sec-h"><h2>Team purses</h2></div><div data-live="teams">${teamsGrid()}</div></div>
        <div class="card"><div class="sec-h"><h2>Bid activity</h2></div><div data-live="feed">${feed()}</div></div>
      </div></div>`;
  if (S.tab === "players") body = playersTab();
  if (S.tab === "teams") body = teamsTab();
  if (S.tab === "results") body = resultsTab();
  if (S.tab === "settings") body = settingsTab();
  return `<nav class="tabs">${tabs.map(([k, l]) => `<button class="${S.tab === k ? "on" : ""}" data-tab="${k}">${l}</button>`).join("")}</nav>${body}`;
}
function playersTab() {
  const ed = S.editId ? pById(S.editId) : null;
  let ps = players().slice();
  const q = S.q.toLowerCase();
  if (q) ps = ps.filter(p => (p.name + " " + p.place).toLowerCase().includes(q));
  if (S.fpos) ps = ps.filter(p => p.position === S.fpos);
  if (S.fstat) ps = ps.filter(p => p.status === S.fstat);
  ps.sort((a, b) => String(a.name).localeCompare(b.name));
  return `<div class="grid">
  <div class="card"><div class="sec-h"><h2>${ed ? "Edit player" : "Add player"}</h2>${ed ? '<button class="ghost" data-act="canceledit">Cancel</button>' : ""}</div>
    <form id="pform" class="form">
      <div><label>Player name</label><input name="name" required maxlength="60" value="${esc(ed ? ed.name : "")}"></div>
      <div><label>Position</label><select name="position">${POS.map(p => `<option ${ed && ed.position === p ? "selected" : ""}>${p}</option>`).join("")}</select></div>
      <div><label>Place</label><input name="place" maxlength="60" placeholder="City / village" value="${esc(ed ? ed.place : "")}"></div>
      <div><label>Photo ${ed && ed.photoV ? "(leave empty to keep)" : ""}</label><input name="photo" type="file" accept="image/*"></div>
      <div><button class="pri" type="submit" style="width:100%">${ed ? "Save changes" : "Add player"}</button></div>
    </form></div>
  <div class="card"><div class="sec-h"><h2>Quick add many</h2></div>
    <p class="small muted" style="margin:0 0 8px">One player per line: <b>Name, Position, Place</b> — e.g. <i>Rahul Patil, Smasher, Pune</i>. Add photos later with Edit.</p>
    <textarea id="bulk" rows="4" placeholder="Rahul Patil, Smasher, Pune&#10;Amit Shinde, Lifter, Nashik"></textarea>
    <div class="row" style="margin-top:8px"><button data-act="bulk">Add all</button></div></div>
  <div class="card"><div class="sec-h"><h2>All players (${players().length})</h2></div>
    <div class="form" style="margin-bottom:12px">
      <div><input id="q" placeholder="Search name or place" value="${esc(S.q)}"></div>
      <div><select id="fpos"><option value="">All positions</option>${POS.map(p => `<option ${S.fpos === p ? "selected" : ""}>${p}</option>`).join("")}</select></div>
      <div><select id="fstat"><option value="">All status</option>${["available","sold","unsold"].map(s => `<option value="${s}" ${S.fstat === s ? "selected" : ""}>${s}</option>`).join("")}</select></div>
    </div>
    ${ps.length ? `<div class="plist">${ps.map(p => `<div class="pi"><img alt="" loading="lazy" src="${esc(photoSrc(p))}"><div class="b"><b>${esc(p.name)}</b>
      <span class="pos ${esc(p.position)}" style="margin:2px 0">${esc(p.position)}</span> ${p.status === "sold" ? `<span class="tag sold">${esc(teamName(p.soldTo))} · ${rs(p.price)}</span>` : p.status === "unsold" ? '<span class="tag unsold">UNSOLD</span>' : ""}
      <div class="small muted">${esc(p.place)}</div></div>
      <div class="act"><button data-edit="${esc(p.id)}">Edit</button>${p.status !== "available" ? `<button data-reset="${esc(p.id)}">Reset</button>` : `<button data-put="${esc(p.id)}">Auction</button>`}<button data-del="${esc(p.id)}">Delete</button></div></div>`).join("")}</div>`
      : `<div class="empty">No players found.</div>`}
  </div></div>`;
}
function teamsTab() {
  const st = teamStats();
  return `<div class="card"><div class="sec-h"><h2>Teams & owner logins</h2></div>
  <p class="small muted" style="margin-top:0">Set a username and password for each team owner. Owners log in from the 👤 icon on the main page to bid. Leave password empty to keep the current one.</p>
  <div class="tablewrap"><table><thead><tr><th>Team name</th><th>Owner username</th><th>New password</th><th class="num">Players</th><th class="num">Purse left</th><th></th></tr></thead><tbody>
  ${D().teams.map(t => `<tr data-team="${t.id}">
    <td><input class="tn" value="${esc(t.name)}" maxlength="30" style="min-width:120px"></td>
    <td><input class="tu" value="${esc(t.username || "")}" maxlength="30" placeholder="e.g. team1" style="min-width:110px"></td>
    <td><input class="tp" type="text" placeholder="${t.hasOwner ? "•••• (set)" : "not set"}" style="min-width:110px"></td>
    <td class="num">${st[t.id].count}/${cfg().max}</td><td class="num">${rs(st[t.id].left)}</td>
    <td><button data-saveteam="${t.id}">Save</button></td></tr>`).join("")}
  </tbody></table></div></div>`;
}
function rosterTable(t, st) {
  const r = st[t.id].roster;
  return `<div class="card"><div class="sec-h"><h2>${esc(t.name)}</h2><span class="chip">${st[t.id].count}/${cfg().max} · ${rs(st[t.id].left)} left</span></div>
  ${r.length ? `<div class="tablewrap"><table><thead><tr><th>Player</th><th>Position</th><th>Place</th><th class="num">Price</th></tr></thead><tbody>
  ${r.map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.position)}</td><td>${esc(p.place)}</td><td class="num">${rs(p.price)}</td></tr>`).join("")}
  <tr><td colspan="3"><b>Total spent</b></td><td class="num"><b>${rs(st[t.id].spent)}</b></td></tr></tbody></table></div>` : `<div class="small muted">No players yet.</div>`}</div>`;
}
function resultsTab() {
  const st = teamStats(), uns = players().filter(p => p.status === "unsold");
  return `<div class="row mt" style="margin-bottom:12px"><button class="pri" data-act="csv">Download results (CSV / Excel)</button><button data-act="print">Print / Save PDF</button></div>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr))">${D().teams.map(t => rosterTable(t, st)).join("")}</div>
  <div class="card mt"><div class="sec-h"><h2>Unsold players (${uns.length})</h2></div>${uns.length ? uns.map(p => esc(p.name) + " (" + esc(p.position) + ")").join(", ") : '<span class="small muted">None</span>'}</div>`;
}
function settingsTab() {
  const c = cfg();
  return `<div class="card mt"><div class="sec-h"><h2>Auction settings</h2></div>
  <form id="sform" class="form">
    <div><label>Auction title</label><input name="title" maxlength="50" value="${esc(c.title)}"></div>
    <div><label>Purse per team (₹)</label><input name="purse" type="number" min="100" step="100" value="${c.purse}"></div>
    <div><label>Base price (₹)</label><input name="base" type="number" min="1" value="${c.base}"></div>
    <div><label>Bid increment (₹)</label><input name="inc" type="number" min="1" value="${c.inc}"></div>
    <div><label>Max players per team</label><input name="max" type="number" min="1" max="30" value="${c.max}"></div>
    <div><label>Timer per player (sec, 0 = off)</label><input name="timer" type="number" min="0" max="600" value="${c.timer}"></div>
    <div><button class="pri" type="submit" style="width:100%">Save settings</button></div>
  </form></div>
  <div class="card mt"><div class="sec-h"><h2>Reset auction</h2></div>
  <p class="small muted" style="margin-top:0">Puts every player back to available, clears bids and the block. Players, teams and owner logins stay.</p>
  <button class="bad" data-act="resetall">Reset all sales</button></div>`;
}

/* ---------------- events ---------------- */
document.addEventListener("click", async e => {
  const b = e.target.closest("#app button"); if (!b || b.disabled) return;
  const d = b.dataset;
  if (d.tab) { S.tab = d.tab; S.editId = null; render(true); return; }
  if (d.bid) return bid(Number(d.bid));
  if (d.put) {
    const a = D().auction;
    if (["live","paused"].includes(a.status) && !confirm("Another player is on the block. Replace?")) return;
    const ok = await act("admin/putUp", { id: d.put }); if (ok) { S.tab = "live"; render(true); } return;
  }
  if (d.edit) { S.editId = d.edit; S.tab = "players"; render(true); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
  if (d.del) { const p = pById(d.del); if (p && confirm("Delete " + p.name + "?")) act("admin/deletePlayer", { id: d.del }, "Deleted"); return; }
  if (d.reset) { const p = pById(d.reset); if (p && confirm("Put " + p.name + " back as available? (Refunds the purse if sold)")) act("admin/resetPlayer", { id: d.reset }, "Player reset"); return; }
  if (d.saveteam) {
    const row = b.closest("tr");
    const body = { id: d.saveteam, name: $(".tn", row).value, username: $(".tu", row).value, password: $(".tp", row).value };
    const ok = await act("admin/saveTeam", body, "Team saved"); if (ok) { $(".tp", row).value = ""; document.activeElement.blur(); }
    return;
  }
  const a = d.act; if (!a) return;
  if (a === "sold") { const t = top(), p = curPlayer(); if (t && p && confirm(`SOLD ${p.name} to ${teamName(t.team)} for ${rs(t.amount)}?`)) act("admin/sold"); }
  else if (a === "unsold") { const p = curPlayer(); if (p && confirm(`Mark ${p.name} UNSOLD?`)) act("admin/unsold"); }
  else if (["start","pause","resume","extend","clear"].includes(a)) act("admin/" + a);
  else if (a === "random") {
    let pool = players().filter(p => p.status === "available");
    if (!pool.length) pool = players().filter(p => p.status === "unsold");
    if (!pool.length) return toast("No players left to auction.");
    act("admin/putUp", { id: pool[Math.floor(Math.random() * pool.length)].id });
  }
  else if (a === "canceledit") { S.editId = null; render(true); }
  else if (a === "bulk") {
    const rows = ($("#bulk").value || "").split("\n").map(l => l.trim()).filter(Boolean).map(l => { const [name, position, ...rest] = l.split(",").map(s => s.trim()); return { name, position, place: rest.join(", ") }; });
    if (!rows.length) return;
    const j = await act("admin/bulkPlayers", { rows }); if (j) { $("#bulk").value = ""; toast(j.added + " players added"); }
  }
  else if (a === "resetall") { if (confirm("Reset ALL sales? Every player goes back to available.")) act("admin/resetAll", {}, "Auction reset"); }
  else if (a === "csv") downloadCsv();
  else if (a === "print") window.print();
});

async function bid(amount) {
  if (S.busy) return;
  S.busy = true; renderParts();
  try { await api("bid", { amount }); }
  catch (e) { toast(e.message); }
  S.busy = false; await poll(true); renderParts();
}

async function shrinkToDataUrl(file, max = 600) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * sc); c.height = Math.round(img.naturalHeight * sc);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  return c.toDataURL("image/jpeg", 0.82);
}

document.addEventListener("submit", async e => {
  const f = e.target;
  if (f.id === "pform") {
    e.preventDefault();
    const fd = new FormData(f), btn = f.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Saving…";
    const body = { id: S.editId || undefined, name: fd.get("name"), position: fd.get("position"), place: fd.get("place") };
    const file = fd.get("photo");
    if (file && file.size) { try { body.photo = await shrinkToDataUrl(file); } catch { toast("Couldn't read that photo."); } }
    const ok = await act("admin/savePlayer", body, S.editId ? "Player updated" : "Player added");
    btn.disabled = false; btn.textContent = S.editId ? "Save changes" : "Add player";
    if (ok) { S.editId = null; f.reset(); document.activeElement.blur(); render(true); }
  }
  if (f.id === "sform") {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(f).entries());
    document.activeElement.blur();
    act("admin/saveConfig", body, "Settings saved");
  }
});
document.addEventListener("input", e => {
  if (e.target.id === "q") { S.q = e.target.value; clearTimeout(S.qT); S.qT = setTimeout(() => { const pos = e.target.selectionStart; render(true); const q = $("#q"); if (q) { q.focus(); q.setSelectionRange(pos, pos); } }, 250); }
});
document.addEventListener("change", e => {
  if (e.target.id === "fpos") { S.fpos = e.target.value; render(true); }
  if (e.target.id === "fstat") { S.fstat = e.target.value; render(true); }
});

function downloadCsv() {
  const st = teamStats(), q = v => '"' + String(v ?? "").replace(/"/g, '""') + '"';
  const rows = [["Team","Player","Position","Place","Price"]];
  D().teams.forEach(t => st[t.id].roster.forEach(p => rows.push([t.name, p.name, p.position, p.place, p.price])));
  players().filter(p => p.status !== "sold").forEach(p => rows.push([p.status === "unsold" ? "UNSOLD" : "Not auctioned", p.name, p.position, p.place, ""]));
  rows.push([]); rows.push(["Team","Players","Spent","Purse left"]);
  D().teams.forEach(t => rows.push([t.name, st[t.id].count, st[t.id].spent, st[t.id].left]));
  const blob = new Blob(["﻿" + rows.map(r => r.map(q).join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "volleyball-auction-results.csv"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

poll(true);
})();
