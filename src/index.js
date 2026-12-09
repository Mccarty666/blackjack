import { DurableObject } from "cloudflare:workers";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const encoder = new TextEncoder();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function randomId() {
  return crypto.randomUUID();
}
function randomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map(x => chars[x % chars.length]).join("");
}
function b64(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function unb64(s) {
  s = s.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}
async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: encoder.encode(salt), iterations: 100000, hash: "SHA-256" }, key, 256);
  return b64(bits);
}
async function sign(payload, secret) {
  const body = b64(encoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return `${body}.${b64(sig)}`;
}
async function verify(token, secret) {
  try {
    const [body, sig] = token.split(".");
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("HMAC", key, unb64(sig), encoder.encode(body));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(unb64(body)));
    if (payload.exp < Date.now()) return null;
    return payload;
  } catch { return null; }
}
async function getUser(request, env) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const payload = await verify(token, env.JWT_SECRET);
  if (!payload?.sub) return null;
  return await env.DB.prepare("SELECT id, username, points FROM users WHERE id = ?").bind(payload.sub).first();
}
async function parseBody(request) {
  try { return await request.json(); } catch { return {}; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") return new Response(null, { headers: {
        "access-control-allow-origin": url.origin,
        "access-control-allow-headers": "content-type,authorization",
        "access-control-allow-methods": "GET,POST,OPTIONS"
      }});
      try {
        if (url.pathname === "/api/register" && request.method === "POST") {
          const { username, password } = await parseBody(request);
          if (typeof username !== "string" || !/^[a-zA-Z0-9_]{3,18}$/.test(username)) return json({ error: "Username 3–18 karakter: huruf, angka, underscore." }, 400);
          if (typeof password !== "string" || password.length < 8 || password.length > 72) return json({ error: "Password harus 8–72 karakter." }, 400);
          const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
          const password_hash = await hashPassword(password, salt);
          const id = randomId();
          try {
            await env.DB.prepare("INSERT INTO users (id, username, password_hash, salt, points) VALUES (?, ?, ?, ?, 1000)").bind(id, username, password_hash, salt).run();
          } catch { return json({ error: "Username sudah digunakan." }, 409); }
          const token = await sign({ sub: id, exp: Date.now() + 1000 * 60 * 60 * 24 * 14 }, env.JWT_SECRET);
          return json({ token, user: { id, username, points: 1000 } }, 201);
        }

        if (url.pathname === "/api/login" && request.method === "POST") {
          const { username, password } = await parseBody(request);
          const user = await env.DB.prepare("SELECT id, username, password_hash, salt, points FROM users WHERE username = ?").bind(String(username || "")).first();
          if (!user || typeof password !== "string" || await hashPassword(password, user.salt) !== user.password_hash) return json({ error: "Username atau password salah." }, 401);
          const token = await sign({ sub: user.id, exp: Date.now() + 1000 * 60 * 60 * 24 * 14 }, env.JWT_SECRET);
          return json({ token, user: { id: user.id, username: user.username, points: user.points } });
        }

        if (url.pathname === "/api/me") {
          const user = await getUser(request, env);
          return user ? json({ user }) : json({ error: "Unauthorized" }, 401);
        }

        if (url.pathname === "/api/room" && request.method === "POST") {
          const user = await getUser(request, env);
          if (!user) return json({ error: "Silakan login." }, 401);
          const body = await parseBody(request);
          const code = body.code ? String(body.code).toUpperCase() : randomCode();
          if (!/^[A-Z0-9]{6}$/.test(code)) return json({ error: "Kode room harus 6 karakter." }, 400);
          const stub = env.ROOMS.getByName(code);
          const r = await stub.fetch("https://room.internal/init", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, host: { id: user.id, username: user.username }, wager: Math.max(10, Math.min(10000, Number(body.wager) || 100)) }) });
          const data = await r.json();
          if (!r.ok) return json(data, r.status);
          return json({ code, wager: data.wager });
        }

        if (url.pathname === "/api/leaderboard") {
          const rows = await env.DB.prepare("SELECT username, points FROM users ORDER BY points DESC, username ASC LIMIT 20").all();
          return json({ leaderboard: rows.results || [] });
        }

        if (url.pathname === "/api/history") {
          const user = await getUser(request, env);
          if (!user) return json({ error: "Silakan login." }, 401);
          const rows = await env.DB.prepare(
            "SELECT gp.username, gp.stake, gp.payout, gp.outcome, gp.final_value, g.room_code, g.played_at FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.user_id = ? ORDER BY g.played_at DESC LIMIT 30"
          ).bind(user.id).all();
          return json({ history: rows.results || [] });
        }

        const wsMatch = url.pathname.match(/^\/api\/room\/([A-Z0-9]{6})\/ws$/);
        if (wsMatch) {
          const token = url.searchParams.get("token");
          const payload = await verify(token || "", env.JWT_SECRET);
          if (!payload?.sub) return json({ error: "Unauthorized" }, 401);
          const user = await env.DB.prepare("SELECT id, username, points FROM users WHERE id = ?").bind(payload.sub).first();
          if (!user) return json({ error: "Akun tidak ditemukan." }, 401);
          const stub = env.ROOMS.getByName(wsMatch[1]);
          const headers = new Headers(request.headers);
          headers.set("x-player-id", user.id);
          headers.set("x-player-name", user.username);
          headers.set("x-player-points", String(user.points));
          return stub.fetch(new Request(request, { headers }));
        }
        return json({ error: "API endpoint tidak ditemukan." }, 404);
      } catch (err) {
        console.error(err);
        return json({ error: "Terjadi kesalahan server." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};

const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
function shuffledDeck() {
  const deck = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ suit, rank });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
function handValue(cards) {
  let total = 0, aces = 0;
  for (const c of cards) {
    if (c.rank === "A") { total += 11; aces++; }
    else if (["K", "Q", "J"].includes(c.rank)) total += 10;
    else total += Number(c.rank);
  }
  while (total > 21 && aces) { total -= 10; aces--; }
  return total;
}
function publicState(room, viewerId) {
  return {
    code: room.code, hostId: room.hostId, wager: room.wager, phase: room.phase,
    players: room.players.map(p => ({
      id: p.id, username: p.username, points: p.points, ready: p.ready,
      status: p.status, hand: p.id === viewerId || room.phase === "settled" ? p.hand : p.hand.map(() => ({ hidden: true })),
      value: p.id === viewerId || room.phase === "settled" ? handValue(p.hand) : null,
      stake: p.stake || 0, payout: p.payout || 0
    })),
    turnId: room.turnId, pot: room.pot || 0, lastResult: room.lastResult || null
  };
}

export class BlackjackRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.room = null;
    this.ready = this.ctx.storage.get("room").then(r => { this.room = r || null; });
  }
  async save() { await this.ctx.storage.put("room", this.room); }
  async send(ws, data) { try { ws.send(JSON.stringify(data)); } catch {} }
  async broadcast() {
    await this.ready;
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment();
      await this.send(ws, { type: "state", state: publicState(this.room, attachment?.id) });
    }
  }
  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    if (url.pathname === "/init" && request.method === "POST") {
      const body = await request.json();
      if (!this.room) this.room = { code: body.code, hostId: body.host.id, wager: body.wager, phase: "lobby", players: [], deck: [], turnId: null, pot: 0, lastResult: null };
      await this.save();
      return json({ wager: this.room.wager });
    }
    if (request.headers.get("Upgrade") !== "websocket") return json({ error: "WebSocket required." }, 426);
    if (!this.room) return json({ error: "Room tidak ditemukan. Buat room baru." }, 404);
    const id = request.headers.get("x-player-id");
    const username = request.headers.get("x-player-name");
    const points = Number(request.headers.get("x-player-points") || 0);
    if (!id || !username) return json({ error: "Unauthorized" }, 401);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.serializeAttachment({ id });
    this.ctx.acceptWebSocket(server);
    let player = this.room.players.find(p => p.id === id);
    if (!player) {
      if (this.room.phase !== "lobby") { server.close(1008, "Game sudah dimulai"); return new Response(null, { status: 101, webSocket: client }); }
      if (this.room.players.length >= 7) { server.close(1008, "Room penuh"); return new Response(null, { status: 101, webSocket: client }); }
      player = { id, username, points, ready: false, status: "waiting", hand: [], stake: 0, payout: 0 };
      this.room.players.push(player);
    } else player.points = points;
    await this.save();
    await this.send(server, { type: "welcome", playerId: id });
    await this.broadcast();
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, message) {
    await this.ready;
    let msg;
    try { msg = JSON.parse(message); } catch { return; }
    const attachment = ws.deserializeAttachment();
    const player = this.room?.players.find(p => p.id === attachment?.id);
    if (!player || !this.room) return;
    try {
      if (msg.type === "ready" && this.room.phase === "lobby") {
        player.ready = !!msg.value;
      } else if (msg.type === "next") {
        if (this.room.phase !== "settled") throw new Error("Ronde belum selesai.");
        this.room.phase = "lobby";
        this.room.turnId = null;
        this.room.pot = 0;
        this.room.deck = [];
        this.room.lastResult = null;
        for (const p of this.room.players) { p.ready = false; p.status = "waiting"; p.hand = []; p.stake = 0; p.payout = 0; }
      } else if (msg.type === "start") {
        if (this.room.phase !== "lobby") throw new Error("Ronde belum siap dimulai kembali.");
        if (player.id !== this.room.hostId) throw new Error("Hanya host yang bisa memulai.");
        const active = this.room.players;
        if (active.length < 2) throw new Error("Minimal 2 pemain.");
        if (!active.every(p => p.ready)) throw new Error("Semua pemain harus Ready.");
        if (active.some(p => p.points < this.room.wager)) throw new Error("Ada pemain dengan poin tidak cukup.");
        this.startRound();
      } else if (msg.type === "hit" || msg.type === "stand" || msg.type === "double") {
        if (this.room.phase !== "playing" || this.room.turnId !== player.id || player.status !== "playing") throw new Error("Belum giliran kamu.");
        if (msg.type === "hit") {
          player.hand.push(this.room.deck.pop());
          if (handValue(player.hand) > 21) player.status = "bust";
          else if (handValue(player.hand) === 21) player.status = "stand";
        } else if (msg.type === "double") {
          if (player.hand.length !== 2 || player.points < this.room.wager) throw new Error("Double hanya tersedia di dua kartu pertama dan butuh poin cukup.");
          player.points -= this.room.wager;
          player.stake += this.room.wager;
          this.room.pot += this.room.wager;
          player.hand.push(this.room.deck.pop());
          player.status = handValue(player.hand) > 21 ? "bust" : "stand";
        } else player.status = "stand";
        this.advanceTurn();
      }
      await this.save();
      await this.broadcast();
    } catch (e) { await this.send(ws, { type: "error", message: e.message }); }
  }
  startRound() {
    const r = this.room;
    r.phase = "playing"; r.deck = shuffledDeck(); r.pot = 0; r.lastResult = null;
    for (const p of r.players) {
      p.points -= r.wager; p.stake = r.wager; p.payout = 0; p.hand = [r.deck.pop(), r.deck.pop()]; p.status = handValue(p.hand) === 21 ? "stand" : "playing"; r.pot += r.wager;
    }
    r.turnId = r.players.find(p => p.status === "playing")?.id || null;
    if (!r.turnId) this.settle();
  }
  advanceTurn() {
    const r = this.room;
    const current = r.players.findIndex(p => p.id === r.turnId);
    for (let step = 1; step <= r.players.length; step++) {
      const p = r.players[(current + step) % r.players.length];
      if (p.status === "playing") { r.turnId = p.id; return; }
    }
    r.turnId = null;
    this.settle();
  }
  settle() {
    const r = this.room;
    const eligible = r.players.filter(p => p.status !== "bust");
    const best = eligible.length ? Math.max(...eligible.map(p => handValue(p.hand))) : null;
    const winners = best === null ? [] : eligible.filter(p => handValue(p.hand) === best);
    if (!winners.length) {
      // If every player busts, stakes are returned so the pot cannot disappear.
      for (const p of r.players) { p.points += p.stake; p.payout = p.stake; p.status = "push"; }
      r.lastResult = { winners: [], message: "Semua pemain Bust — taruhan dikembalikan." };
    } else {
      const winnerIds = new Set(winners.map(p => p.id));
      const losingStakes = r.players.filter(p => !winnerIds.has(p.id)).reduce((sum, p) => sum + p.stake, 0);
      const share = Math.floor(losingStakes / winners.length);
      let remainder = losingStakes - share * winners.length;
      for (const p of r.players) {
        if (winnerIds.has(p.id)) {
          const extra = remainder > 0 ? 1 : 0; remainder -= extra;
          p.payout = p.stake + share + extra;
          p.points += p.payout;
          p.status = "winner";
        } else p.status = p.status === "bust" ? "bust" : "lost";
      }
      r.lastResult = { winners: winners.map(p => p.username), winningValue: best, message: winners.length > 1 ? "Seri! Pot kekalahan dibagi rata kepada para pemenang." : `${winners[0].username} memenangkan pot.` };
    }
    r.phase = "settled";
    r.lastResult.gameId = randomId();
    r.lastResult.players = r.players.map(p => ({ id: p.id, username: p.username, stake: p.stake, payout: p.payout, outcome: p.status, finalValue: handValue(p.hand), points: p.points }));
    this.persistSettlement();
  }
  persistSettlement() {
    const r = this.room, result = r.lastResult;
    const work = async () => {
      const batch = [];
      batch.push(this.env.DB.prepare("INSERT OR IGNORE INTO games (id, room_code, pot, winners, result_json) VALUES (?, ?, ?, ?, ?)")
        .bind(result.gameId, r.code, r.pot, JSON.stringify(result.winners), JSON.stringify(result)));
      for (const p of r.players) {
        batch.push(this.env.DB.prepare("UPDATE users SET points = ? WHERE id = ?").bind(p.points, p.id));
        batch.push(this.env.DB.prepare("INSERT OR IGNORE INTO game_players (game_id, user_id, username, stake, payout, outcome, final_value) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(result.gameId, p.id, p.username, p.stake, p.payout, p.status, handValue(p.hand)));
      }
      await this.env.DB.batch(batch);
    };
    this.ctx.waitUntil(work().catch(err => console.error("Settlement persistence failed", err)));
  }
  async webSocketClose(ws) { try { ws.close(); } catch {} }
}
