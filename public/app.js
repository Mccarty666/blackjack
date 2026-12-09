const $ = (id) => document.getElementById(id);
let token = localStorage.getItem("royal21_token");
let me = null, tab = "login", socket = null, roomState = null, roomCode = null, reconnectTimer = null;

function show(id) { ["authView","lobbyView","gameView"].forEach(x => $(x).classList.toggle("hidden", x !== id)); }
function toast(message) { $("toast").textContent = message; $("toast").classList.remove("hidden"); clearTimeout(toast.timer); toast.timer = setTimeout(() => $("toast").classList.add("hidden"), 3200); }
function setConnection(on) { $("connection").classList.toggle("online", on); $("connection").innerHTML = `<i></i> ${on ? "Connected" : "Offline"}`; }
async function api(path, options = {}) {
  const res = await fetch(path, { ...options, headers: { "content-type":"application/json", ...(token ? { authorization:`Bearer ${token}` } : {}), ...(options.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request gagal.");
  return data;
}
function authTab(next) {
  tab = next;
  document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  $("authTitle").textContent = tab === "login" ? "Welcome back" : "Join the club";
  $("authSubtitle").textContent = tab === "login" ? "Masuk untuk bergabung ke meja." : "Buat akun dan dapatkan 1.000 poin.";
  $("authSubmit").innerHTML = tab === "login" ? 'Masuk ke meja <span>→</span>' : 'Buat akun <span>→</span>';
  $("authError").classList.add("hidden");
}
document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => authTab(b.dataset.tab)));
$("authForm").addEventListener("submit", async e => {
  e.preventDefault(); $("authSubmit").disabled = true; $("authError").classList.add("hidden");
  try {
    const data = await api(`/api/${tab}`, { method:"POST", body:JSON.stringify({ username:$("username").value.trim(), password:$("password").value }) });
    token = data.token; localStorage.setItem("royal21_token", token); me = data.user; await enterLobby();
  } catch (err) { $("authError").textContent = err.message; $("authError").classList.remove("hidden"); }
  finally { $("authSubmit").disabled = false; }
});
$("logoutBtn").onclick = () => { closeSocket(); token = null; me = null; localStorage.removeItem("royal21_token"); $("logoutBtn").classList.add("hidden"); show("authView"); };

async function enterLobby() {
  const data = await api("/api/me"); me = data.user;
  $("welcomeName").textContent = me.username; $("walletPoints").innerHTML = `${Number(me.points).toLocaleString("id-ID")} <small>PTS</small>`;
  $("logoutBtn").classList.remove("hidden"); show("lobbyView"); await loadLobbyData();
}
async function loadLobbyData() {
  try {
    const [lb, hist] = await Promise.all([api("/api/leaderboard"), api("/api/history")]);
    $("leaderboard").innerHTML = lb.leaderboard.length ? lb.leaderboard.map((p,i)=>`<div class="data-row"><span class="rank">${String(i+1).padStart(2,"0")}</span><div><strong>${escapeHtml(p.username)}</strong><small>${i===0?"Top player":"Royal member"}</small></div><span class="points">${Number(p.points).toLocaleString("id-ID")} pts</span></div>`).join("") : '<p class="muted">Belum ada pemain.</p>';
    $("history").innerHTML = hist.history.length ? hist.history.slice(0,6).map(g=>`<div class="data-row"><span class="rank">${g.outcome==="winner"?"♛":g.outcome==="push"?"↔":"•"}</span><div><strong>Room ${g.room_code}</strong><small>${new Date(g.played_at+"Z").toLocaleString("id-ID")} · ${g.final_value ?? "-"} point</small></div><span class="points">${g.payout>g.stake?"+":""}${Number(g.payout-g.stake).toLocaleString("id-ID")}</span></div>`).join("") : '<p class="muted">Belum ada riwayat permainan.</p>';
  } catch(e) { toast(e.message); }
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

$("createRoom").onclick = async () => {
  try { const d = await api("/api/room",{method:"POST",body:JSON.stringify({wager:Number($("wager").value)})}); connectRoom(d.code); }
  catch(e) { toast(e.message); }
};
$("joinRoom").onclick = () => {
  const code = $("roomCode").value.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) return toast("Masukkan kode room 6 karakter.");
  connectRoom(code);
};
$("roomCode").addEventListener("input", e => e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,6));
function closeSocket() { if (socket) { socket.onclose = null; socket.close(); socket = null; } setConnection(false); }
function connectRoom(code) {
  closeSocket(); roomCode = code;
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${scheme}//${location.host}/api/room/${code}/ws?token=${encodeURIComponent(token)}`);
  socket.onopen = () => { setConnection(true); show("gameView"); $("gameRoomCode").textContent = code; };
  socket.onmessage = e => {
    const msg = JSON.parse(e.data);
    if (msg.type === "welcome") return;
    if (msg.type === "error") return toast(msg.message);
    if (msg.type === "state") { roomState = msg.state; renderGame(); }
  };
  socket.onclose = e => { setConnection(false); if (e.code === 1008) toast(e.reason || "Tidak bisa bergabung."); else toast("Koneksi room terputus."); };
  socket.onerror = () => toast("Gagal terhubung ke room.");
}
function send(type, extra={}) { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type,...extra})); else toast("Belum terhubung ke room."); }
$("readyBtn").onclick = () => { const p = roomState?.players.find(p=>p.id===me.id); send("ready",{value:!p?.ready}); };
$("startBtn").onclick = () => send("start");
$("hitBtn").onclick = () => send("hit");
$("standBtn").onclick = () => send("stand");
$("doubleBtn").onclick = () => send("double");
$("nextBtn").onclick = () => send("next");
$("leaveRoom").onclick = () => { closeSocket(); roomState=null; enterLobby(); };

function cardHTML(c) {
  if (c.hidden) return '<span class="playing-card back">◆</span>';
  const red = c.suit === "♥" || c.suit === "♦";
  return `<span class="playing-card ${red?"red":""}">${c.rank}${c.suit}</span>`;
}
function seatPositions(players) {
  // Order starts at top and proceeds clockwise; own seat is moved to the bottom.
  const mine = players.findIndex(p=>p.id===me.id);
  const rotated = [...players.slice(mine),...players.slice(0,mine)];
  return rotated;
}
function renderGame() {
  const s = roomState; if (!s) return;
  $("potValue").textContent = `${Number(s.pot).toLocaleString("id-ID")} PTS`;
  $("tableStatus").textContent = s.phase === "lobby" ? "LOBBY / READY UP" : s.phase === "playing" ? "ROUND IN PROGRESS" : "ROUND COMPLETE";
  $("tableMessage").textContent = s.lastResult?.message || (s.phase==="lobby" ? `Taruhan ${s.wager} poin · ${s.players.length}/7 pemain` : s.phase==="playing" ? `Giliran ${s.players.find(p=>p.id===s.turnId)?.username || "—"}` : "Hasil ronde sudah dihitung.");
  const ordered = seatPositions(s.players);
  $("seats").innerHTML = ordered.map((p,i)=>{
    const mine=p.id===me.id, turn=p.id===s.turnId;
    const status = ({waiting:"WAITING",playing:"YOUR TURN",stand:"STAND",bust:"BUST",winner:"WINNER",lost:"LOST",push:"PUSH"})[p.status] || (p.ready?"READY":"NOT READY");
    return `<div class="seat ${mine?"me":""} ${turn?"turn":""}"><div class="avatar">${escapeHtml(p.username.slice(0,1).toUpperCase())}</div><div class="name">${escapeHtml(p.username)} ${p.id===s.hostId?"♛":""}</div><div class="seat-status">${status}${p.ready&&s.phase==="lobby"?" ✓":""}</div><div class="cards">${p.hand.map(cardHTML).join("")}</div>${p.value!==null?`<div class="score">${p.value} POINTS</div>`:""}<div class="seat-points">${Number(p.points).toLocaleString("id-ID")} pts</div></div>`;
  }).join("");
  const mine=s.players.find(p=>p.id===me.id);
  const isHost=me.id===s.hostId, myTurn=s.turnId===me.id && mine?.status==="playing";
  $("readyBtn").classList.toggle("hidden",s.phase!=="lobby");
  $("readyBtn").textContent=mine?.ready?"Cancel Ready":"I'm Ready";
  $("startBtn").classList.toggle("hidden",!(s.phase==="lobby"&&isHost));
  $("startBtn").disabled=s.players.length<2||!s.players.every(p=>p.ready);
  $("hitBtn").classList.toggle("hidden",!myTurn);
  $("standBtn").classList.toggle("hidden",!myTurn);
  $("doubleBtn").classList.toggle("hidden",!myTurn||mine.hand.length!==2||mine.points<s.wager);
  $("nextBtn").classList.toggle("hidden",s.phase!=="settled");
  $("turnMessage").textContent = s.phase==="lobby" ? `${s.players.length}/7 pemain · Taruhan ${s.wager} poin. ${isHost?"Mulai setelah semua Ready.":"Tunggu host memulai ronde."}` : s.phase==="playing" ? (myTurn?"Giliran kamu — pilih aksi.":`Menunggu giliran ${s.players.find(p=>p.id===s.turnId)?.username || "pemain lain"}...`) : (s.lastResult?.message || "Ronde selesai.");
  if (s.phase==="settled") {
    const winner = s.players.filter(p=>p.status==="winner");
    $("turnMessage").textContent = winner.length ? `Pemenang: ${winner.map(p=>p.username).join(", ")} · ${s.lastResult.winningValue} poin` : "Semua pemain Bust. Taruhan dikembalikan.";
  }
  if (me) { const current= s.players.find(p=>p.id===me.id); $("walletPoints").textContent = `${Number(current?.points ?? me.points).toLocaleString("id-ID")} PTS`; }
}

async function boot() {
  if (!token) return show("authView");
  try { await enterLobby(); } catch { localStorage.removeItem("royal21_token"); token=null; show("authView"); }
}
boot();
