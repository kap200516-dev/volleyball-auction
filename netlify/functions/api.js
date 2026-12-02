// Volleyball Auction API — one Netlify Function that talks to MongoDB Atlas.
// Routes (all under /api/...):
//   GET  /api/state                 public auction state (no photos, no passwords)
//   GET  /api/photo/:id             player photo (JPEG)
//   POST /api/login                 {role:"admin"|"owner", username, password} -> {token}
//   POST /api/bid                   owner: {amount}
//   POST /api/admin/<action>        admin actions (see ADMIN below)

const crypto = require("crypto");
const { MongoClient, ObjectId } = require("mongodb");

const POS = ["Smasher", "Lifter", "Defender"];
const TEAM_IDS = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"];
const DEF = { title: "Volleyball Auction", purse: 10000, base: 100, inc: 100, max: 12, timer: 0 };

const ADMIN_USER = process.env.ADMIN_USER || "samir v";
const ADMIN_PASS = process.env.ADMIN_PASS || "12345";
const SECRET = process.env.JWT_SECRET ||
  crypto.createHash("sha256").update("vb-auction:" + (process.env.MONGODB_URI || "dev")).digest("hex");

/* ---------------- database ---------------- */
let clientPromise = null;
async function getDb() {
  if (!process.env.MONGODB_URI) throw httpErr(500, "MONGODB_URI is not set in Netlify environment variables.");
  if (!clientPromise) {
    const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 5, serverSelectionTimeoutMS: 8000 });
    clientPromise = client.connect().catch(e => { clientPromise = null; throw e; });
  }
  const client = await clientPromise;
  const db = client.db(process.env.MONGODB_DB || "volleyball_auction");
  await ensureSeed(db);
  return db;
}
let seeded = false;
async function ensureSeed(db) {
  if (seeded) return;
  if (!(await db.collection("config").findOne({ _id: "main" })))
    await db.collection("config").updateOne({ _id: "main" }, { $setOnInsert: { ...DEF } }, { upsert: true });
  for (let i = 0; i < TEAM_IDS.length; i++) {
    await db.collection("teams").updateOne({ _id: TEAM_IDS[i] },
      { $setOnInsert: { name: "Team " + (i + 1), username: "", passHash: "" } }, { upsert: true });
  }
  await db.collection("auction").updateOne({ _id: "state" },
    { $setOnInsert: { status: "idle", playerId: null, lot: null, highBid: null, highTeam: null, timerEnd: null, remaining: null, result: null, v: 1 } },
    { upsert: true });
  seeded = true;
}

/* ---------------- helpers ---------------- */
function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
const json = (status, body, extra = {}) => ({
  statusCode: status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  body: JSON.stringify(body),
});
const b64u = b => Buffer.from(b).toString("base64url");
function sign(payload) {
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  return body + "." + sig;
}
function verify(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const good = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}
function hashPass(pw) {
  const salt = crypto.randomBytes(12).toString("hex");
  return salt + ":" + crypto.scryptSync(String(pw), salt, 32).toString("hex");
}
function checkPass(pw, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, h] = stored.split(":");
  const test = crypto.scryptSync(String(pw), salt, 32).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(test), Buffer.from(h));
}
function safeEq(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
const norm = s => String(s || "").trim().toLowerCase();
const clean = (s, n = 60) => String(s || "").trim().slice(0, n);
function oid(id) { try { return new ObjectId(String(id)); } catch { throw httpErr(400, "Bad player id"); } }
function photoFrom(dataUrl) {
  if (!dataUrl) return null;
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!m) throw httpErr(400, "Photo must be a JPEG/PNG/WebP image.");
  if (m[2].length > 1_400_000) throw httpErr(400, "Photo is too large.");
  return { photo: m[2], photoType: "image/" + m[1], photoV: Date.now() };
}

async function teamStats(db, cfg) {
  const sold = await db.collection("players").find({ status: "sold" }).project({ soldTo: 1, price: 1 }).toArray();
  const st = {};
  TEAM_IDS.forEach(t => (st[t] = { spent: 0, count: 0 }));
  sold.forEach(p => { if (st[p.soldTo]) { st[p.soldTo].spent += Number(p.price || 0); st[p.soldTo].count++; } });
  TEAM_IDS.forEach(t => (st[t].left = cfg.purse - st[t].spent));
  return st;
}
const bump = { $inc: { v: 1 } };

/* ---------------- handlers ---------------- */
async function getState(db, me) {
  const admin = !!(me && me.role === "admin");
  const [cfg, teams, players, auction] = await Promise.all([
    db.collection("config").findOne({ _id: "main" }),
    db.collection("teams").find({}).toArray(),
    db.collection("players").find({}).project({ photo: 0 }).toArray(),
    db.collection("auction").findOne({ _id: "state" }),
  ]);
  let bids = [];
  if (auction && auction.lot) {
    bids = await db.collection("bids").find({ lot: auction.lot }).sort({ amount: -1 }).limit(40).toArray();
  }
  return {
    now: Date.now(),
    cfg: { ...DEF, ...(cfg || {}), _id: undefined },
    teams: TEAM_IDS.map(id => {
      const t = teams.find(x => x._id === id) || {};
      return { id, name: t.name || id, hasOwner: !!t.passHash, ...(admin ? { username: t.username || "" } : {}) };
    }),
    players: players.map(p => ({
      id: String(p._id), name: p.name, position: p.position, place: p.place || "",
      status: p.status || "available", soldTo: p.soldTo || null, price: p.price ?? null,
      photoV: p.photoV || null,
    })),
    auction: { ...(auction || { status: "idle" }), _id: undefined },
    bids: bids.map(b => ({ team: b.team, amount: b.amount, ts: b.ts })),
  };
}

async function login(db, body) {
  const role = body.role, user = body.username, pass = body.password;
  if (role === "admin") {
    if (norm(user) === norm(ADMIN_USER) && safeEq(pass, ADMIN_PASS))
      return { token: sign({ role: "admin", exp: Date.now() + 12 * 3600e3 }), role: "admin" };
    throw httpErr(401, "Wrong admin username or password.");
  }
  if (role === "owner") {
    const teams = await db.collection("teams").find({}).toArray();
    const t = teams.find(x => x.username && norm(x.username) === norm(user));
    if (t && checkPass(pass, t.passHash))
      return { token: sign({ role: "owner", team: t._id, exp: Date.now() + 12 * 3600e3 }), role: "owner", team: t._id };
    throw httpErr(401, "Wrong owner username or password.");
  }
  throw httpErr(400, "Unknown role.");
}

async function placeBid(db, me, body) {
  const amount = Math.round(Number(body.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw httpErr(400, "Invalid bid amount.");
  const cfg = { ...DEF, ...(await db.collection("config").findOne({ _id: "main" })) };
  const a = await db.collection("auction").findOne({ _id: "state" });
  if (!a || a.status !== "live") throw httpErr(409, "Bidding is not open.");
  if (a.timerEnd && a.timerEnd <= Date.now()) throw httpErr(409, "Time is up for this player.");
  if (a.highTeam === me.team) throw httpErr(409, "You are already the highest bidder.");
  const min = a.highBid ? a.highBid + cfg.inc : cfg.base;
  if (amount < min) throw httpErr(409, "Bid must be at least ₹" + min + ".");
  const st = (await teamStats(db, cfg))[me.team];
  if (st.count >= cfg.max) throw httpErr(409, "Your squad is full (" + cfg.max + " players).");
  if (amount > st.left) throw httpErr(409, "Not enough purse. You have ₹" + st.left + " left.");
  // Atomic: only succeeds if nobody else bid in between.
  const filter = { _id: "state", status: "live", lot: a.lot, highTeam: { $ne: me.team } };
  filter.highBid = a.highBid ? { $lte: amount - cfg.inc } : null;
  const r = await db.collection("auction").updateOne(filter, { $set: { highBid: amount, highTeam: me.team }, ...bump });
  if (!r.matchedCount) throw httpErr(409, "Someone bid at the same moment — try again.");
  await db.collection("bids").insertOne({ lot: a.lot, playerId: a.playerId, team: me.team, amount, ts: Date.now() });
  return { ok: true };
}

const ADMIN = {
  async savePlayer(db, b) {
    const name = clean(b.name);
    if (!name) throw httpErr(400, "Player name is required.");
    const doc = { name, position: POS.includes(b.position) ? b.position : "Smasher", place: clean(b.place) };
    Object.assign(doc, photoFrom(b.photo) || {});
    if (b.id) {
      if (b.removePhoto) Object.assign(doc, { photo: null, photoV: null });
      await db.collection("players").updateOne({ _id: oid(b.id) }, { $set: doc });
    } else {
      await db.collection("players").insertOne({ ...doc, status: "available", soldTo: null, price: null, createdAt: Date.now() });
    }
    return { ok: true };
  },
  async bulkPlayers(db, b) {
    const rows = Array.isArray(b.rows) ? b.rows.slice(0, 200) : [];
    const docs = rows.map(r => ({
      name: clean(r.name), position: POS.find(p => norm(p) === norm(r.position)) || "Smasher",
      place: clean(r.place), status: "available", soldTo: null, price: null, createdAt: Date.now(),
    })).filter(d => d.name);
    if (docs.length) await db.collection("players").insertMany(docs);
    return { ok: true, added: docs.length };
  },
  async deletePlayer(db, b) {
    const a = await db.collection("auction").findOne({ _id: "state" });
    if (a && a.playerId === String(b.id) && ["ready", "live", "paused"].includes(a.status))
      throw httpErr(409, "This player is on the block. Clear the block first.");
    await db.collection("players").deleteOne({ _id: oid(b.id) });
    return { ok: true };
  },
  async resetPlayer(db, b) {
    await db.collection("players").updateOne({ _id: oid(b.id) }, { $set: { status: "available", soldTo: null, price: null } });
    return { ok: true };
  },
  async saveConfig(db, b) {
    const n = (k, min, max, d) => { const v = Math.round(Number(b[k])); return Number.isFinite(v) && v >= min && v <= max ? v : d; };
    const cfg = {
      title: clean(b.title, 50) || DEF.title, purse: n("purse", 100, 10_000_000, DEF.purse), base: n("base", 1, 1_000_000, DEF.base),
      inc: n("inc", 1, 1_000_000, DEF.inc), max: n("max", 1, 30, DEF.max), timer: n("timer", 0, 600, 0),
    };
    await db.collection("config").updateOne({ _id: "main" }, { $set: cfg }, { upsert: true });
    return { ok: true };
  },
  async saveTeam(db, b) {
    if (!TEAM_IDS.includes(b.id)) throw httpErr(400, "Bad team.");
    const set = { name: clean(b.name, 30) || "Team" };
    if (b.username !== undefined) {
      const u = clean(b.username, 30);
      if (u) {
        if (norm(u) === norm(ADMIN_USER)) throw httpErr(400, "Owner username can't be the admin username.");
        const dup = await db.collection("teams").findOne({ _id: { $ne: b.id }, username: u });
        const all = await db.collection("teams").find({ _id: { $ne: b.id } }).toArray();
        if (dup || all.some(t => norm(t.username) === norm(u))) throw httpErr(400, "That username is already used by another team.");
      }
      set.username = u;
      if (!u) set.passHash = "";
    }
    if (b.password) {
      if (String(b.password).length < 4) throw httpErr(400, "Password must be at least 4 characters.");
      set.passHash = hashPass(b.password);
    }
    await db.collection("teams").updateOne({ _id: b.id }, { $set: set });
    return { ok: true };
  },
  async putUp(db, b) {
    const p = await db.collection("players").findOne({ _id: oid(b.id) });
    if (!p) throw httpErr(404, "Player not found.");
    if (p.status === "sold") throw httpErr(409, "Player is already sold.");
    const lot = "lot" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
    await db.collection("auction").updateOne({ _id: "state" }, {
      $set: { status: "ready", playerId: String(p._id), lot, highBid: null, highTeam: null, timerEnd: null, remaining: null, result: null }, ...bump,
    });
    return { ok: true };
  },
  async start(db) {
    const cfg = { ...DEF, ...(await db.collection("config").findOne({ _id: "main" })) };
    const r = await db.collection("auction").updateOne({ _id: "state", status: "ready" },
      { $set: { status: "live", timerEnd: cfg.timer > 0 ? Date.now() + cfg.timer * 1000 : null }, ...bump });
    if (!r.matchedCount) throw httpErr(409, "Put a player on the block first.");
    return { ok: true };
  },
  async pause(db) {
    const a = await db.collection("auction").findOne({ _id: "state" });
    if (a.status !== "live") throw httpErr(409, "Bidding is not live.");
    await db.collection("auction").updateOne({ _id: "state" },
      { $set: { status: "paused", remaining: a.timerEnd ? Math.max(0, a.timerEnd - Date.now()) : null, timerEnd: null }, ...bump });
    return { ok: true };
  },
  async resume(db) {
    const a = await db.collection("auction").findOne({ _id: "state" });
    if (a.status !== "paused") throw httpErr(409, "Bidding is not paused.");
    await db.collection("auction").updateOne({ _id: "state" },
      { $set: { status: "live", timerEnd: a.remaining ? Date.now() + a.remaining : null, remaining: null }, ...bump });
    return { ok: true };
  },
  async extend(db) {
    const a = await db.collection("auction").findOne({ _id: "state" });
    if (a.status !== "live") throw httpErr(409, "Bidding is not live.");
    await db.collection("auction").updateOne({ _id: "state" },
      { $set: { timerEnd: Math.max(Date.now(), a.timerEnd || Date.now()) + 15000 }, ...bump });
    return { ok: true };
  },
  async sold(db) {
    const a = await db.collection("auction").findOne({ _id: "state" });
    if (!["live", "paused"].includes(a.status)) throw httpErr(409, "No live player to sell.");
    if (!a.highTeam) throw httpErr(409, "No bids yet — mark UNSOLD instead.");
    const cfg = { ...DEF, ...(await db.collection("config").findOne({ _id: "main" })) };
    const st = (await teamStats(db, cfg))[a.highTeam];
    if (st.count >= cfg.max) throw httpErr(409, "That team already has " + cfg.max + " players.");
    if (a.highBid > st.left) throw httpErr(409, "That team can't afford this bid.");
    const r = await db.collection("auction").updateOne({ _id: "state", lot: a.lot, status: a.status, highBid: a.highBid },
      { $set: { status: "sold", timerEnd: null, result: { team: a.highTeam, price: a.highBid } }, ...bump });
    if (!r.matchedCount) throw httpErr(409, "A new bid just came in — check and try again.");
    await db.collection("players").updateOne({ _id: oid(a.playerId) },
      { $set: { status: "sold", soldTo: a.highTeam, price: a.highBid, soldAt: Date.now() } });
    return { ok: true };
  },
  async unsold(db) {
    const a = await db.collection("auction").findOne({ _id: "state" });
    if (!["live", "paused", "ready"].includes(a.status)) throw httpErr(409, "No player on the block.");
    await db.collection("auction").updateOne({ _id: "state" }, { $set: { status: "unsold", timerEnd: null, result: null }, ...bump });
    await db.collection("players").updateOne({ _id: oid(a.playerId) }, { $set: { status: "unsold", soldTo: null, price: null } });
    return { ok: true };
  },
  async clear(db) {
    await db.collection("auction").updateOne({ _id: "state" },
      { $set: { status: "idle", playerId: null, lot: null, highBid: null, highTeam: null, timerEnd: null, remaining: null, result: null }, ...bump });
    return { ok: true };
  },
  async resetAll(db) {
    await db.collection("players").updateMany({}, { $set: { status: "available", soldTo: null, price: null } });
    await db.collection("bids").deleteMany({});
    return ADMIN.clear(db);
  },
};

/* ---------------- router ---------------- */
exports.handler = async (event) => {
  try {
    const path = (event.path || "").replace(/^.*?\/(?:\.netlify\/functions\/)?api\/?/, "").replace(/\/+$/, "");
    const method = event.httpMethod;
    const db = await getDb();
    const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || "";
    const me = verify(auth.replace(/^Bearer\s+/i, ""));

    if (method === "GET" && path === "state") return json(200, await getState(db, me));

    if (method === "GET" && path.startsWith("photo/")) {
      const p = await db.collection("players").findOne({ _id: oid(path.slice(6)) }, { projection: { photo: 1, photoType: 1 } });
      if (!p || !p.photo) return { statusCode: 404, body: "" };
      return {
        statusCode: 200, isBase64Encoded: true, body: p.photo,
        headers: { "Content-Type": p.photoType || "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" },
      };
    }

    if (method !== "POST") return json(404, { error: "Not found" });
    let body = {};
    try { body = event.body ? JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body) : {}; }
    catch { throw httpErr(400, "Bad JSON"); }

    if (path === "login") return json(200, await login(db, body));

    if (!me) throw httpErr(401, "Please log in again.");

    if (path === "bid") {
      if (me.role !== "owner") throw httpErr(403, "Only team owners can bid.");
      return json(200, await placeBid(db, me, body));
    }
    if (path.startsWith("admin/")) {
      if (me.role !== "admin") throw httpErr(403, "Admin only.");
      const fn = ADMIN[path.slice(6)];
      if (!fn) throw httpErr(404, "Unknown action.");
      return json(200, await fn(db, body));
    }
    return json(404, { error: "Not found" });
  } catch (e) {
    if (!e.status) console.error(e);
    return json(e.status || 500, { error: e.status ? e.message : "Server error: " + (e.message || "unknown") });
  }
};
