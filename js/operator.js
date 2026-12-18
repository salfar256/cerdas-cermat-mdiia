import {
  daftar, auth, db, ref, onValue, get, set, update, remove, push, serverTimestamp, increment, signOut, onDisconnect, runTransaction,
  serverNow, SESI_NAMA, SESI_PENDEK, TEAM_COLORS, TEAM_IDS, OPTIONS, DEFAULT_SETTINGS,
  settingsOf, buzzMs, tanpaBatas, WAKTU_MIN, APP_VERSI, pantauVersi, tahanJamSaat, esc, teks, mediaJenis, mediaUrl, teamList, secondsLeft, preloadSounds, unlockSounds, playSound, fmtScore
} from "./common.js?v=20261218132622";
import { requireAdmin, toast } from "./admin-auth.js?v=20261218132622";

const $ = (id) => document.getElementById(id);
let bank = {};
let code = null;
let room = null;
let unsubRoom = null;
const busy = new Set();          // mencegah aksi otomatis berjalan dua kali
let lastSfx = null;
let soalSig = "";

preloadSounds();
$("suaraOp").checked = localStorage.getItem("cc_suara_op") === "1";
$("suaraOp").onchange = (e) => { localStorage.setItem("cc_suara_op", e.target.checked ? "1" : "0"); if (e.target.checked) unlockSounds(); };
$("keluar").onclick = () => signOut(auth).then(() => location.reload());
$("keLobi").onclick = () => { localStorage.removeItem("cc_op_room"); location.href = "operator.html"; };

requireAdmin($("login"), () => {
  onValue(ref(db, "bank"), (s) => { bank = s.val() || {}; renderPaketLobi(); if (room) render(); });
  const saved = new URLSearchParams(location.search).get("r") || localStorage.getItem("cc_op_room");
  if (saved) openRoom(saved); else showLobi();
});

// =================================================================
// LOBI
// =================================================================
function showLobi() {
  $("lobi").classList.remove("hidden"); $("game").classList.add("hidden"); $("keLobi").classList.add("hidden");
  renderTimInputs(); loadRooms();
}
function renderPaketLobi() {
  const pakets = [...new Set(Object.values(bank).map((q) => q.paket || "").filter(Boolean))].sort();
  $("rPaket").innerHTML = `<option value="">Semua paket</option>` + pakets.map((p) => `<option>${esc(p)}</option>`).join("");
}
function renderTimInputs() {
  const n = Number($("rJumlah").value);
  const old = [...$("rTim").querySelectorAll("input")].map((i) => i.value);
  $("rTim").innerHTML = Array.from({ length: n }, (_, i) => `
    <div class="row"><span class="team-dot" style="background:${TEAM_COLORS[i]}"></span>
    <input type="text" class="grow" required value="${esc(old[i] || "Kelompok " + (i + 1))}"></div>`).join("");
}
$("rJumlah").onchange = renderTimInputs;

async function loadRooms() {
  const s = await get(ref(db, "rooms"));
  const rooms = Object.entries(s.val() || {}).sort((a, b) => (b[1].meta?.createdAt || 0) - (a[1].meta?.createdAt || 0));
  $("daftarRuang").innerHTML = rooms.length ? rooms.map(([c, r]) => `
    <div class="row between" style="border-bottom:1px solid var(--garis);padding-bottom:.6rem">
      <div><b>${esc(r.meta?.name || "Lomba")}</b> <span class="pill">${c}</span>
        <div class="small muted">${new Date(r.meta?.createdAt || 0).toLocaleString("id-ID")} · ${teamList(r).map((t) => esc(t.name) + " " + fmtScore(t.score)).join(" · ")}</div></div>
      <div class="row"><button class="btn kecil" data-open="${c}">Buka</button><button class="btn merah kecil" data-hapus="${c}">Hapus</button></div>
    </div>`).join("") : `<p class="muted">Belum ada ruang lomba.</p>`;
}
$("daftarRuang").onclick = async (e) => {
  if (e.target.dataset.open) openRoom(e.target.dataset.open);
  if (e.target.dataset.hapus && confirm(`Hapus ruang ${e.target.dataset.hapus} beserta skornya?`)) {
    await remove(ref(db, `rooms/${e.target.dataset.hapus}`)); loadRooms();
  }
};

$("formRuang").onsubmit = async (e) => {
  e.preventDefault();
  let c;
  for (let i = 0; i < 20; i++) {
    c = String(Math.floor(1000 + Math.random() * 9000));
    if (!(await get(ref(db, `rooms/${c}/meta`))).exists()) break;
  }
  const names = [...$("rTim").querySelectorAll("input")].map((i) => i.value.trim());
  const teams = {};
  names.forEach((n, i) => teams[TEAM_IDS[i]] = { name: n, color: TEAM_COLORS[i], score: 0 });
  await set(ref(db, `rooms/${c}`), {
    meta: { name: $("rNama").value.trim(), paket: $("rPaket").value, createdAt: serverTimestamp(), turnIdx: -1 },
    settings: DEFAULT_SETTINGS,
    teams,
    state: { session: 1, phase: "idle", msg: "" }
  });
  openRoom(c);
};

// =================================================================
// RUANG LOMBA
// =================================================================
function openRoom(c) {
  code = c; localStorage.setItem("cc_op_room", c);
  $("lobi").classList.add("hidden"); $("game").classList.remove("hidden"); $("keLobi").classList.remove("hidden");
  const base = location.href.replace(/operator\.html.*$/, "");
  $("kode").textContent = c;
  $("linkLayar").href = `${base}layar.html?r=${c}`;
  $("linkPeserta").href = `${base}peserta.html?r=${c}`;
  $("salinPeserta").onclick = () => { navigator.clipboard.writeText(`${base}peserta.html?r=${c}`); toast("Link peserta disalin"); };
  let first = true;
  if (unsubRoom) unsubRoom();
  daftarOperator(c);
  unsubRoom = onValue(ref(db, `rooms/${c}`), (s) => {
    room = s.val();
    if (!room) { toast("Ruang tidak ditemukan"); localStorage.removeItem("cc_op_room"); showLobi(); return; }
    $("namaLomba").textContent = room.meta?.name || "Cerdas Cermat";
    if (first) { fillSettings(); first = false; lastSfx = room.state?.sfx?.id || null; }
    handleSfx();
    render();
    engine();
  });
}

const R = () => ref(db, `rooms/${code}`);

// ---------- Tanda halaman operator aktif (untuk peringatan operator ganda) ----------
const opId = "op" + Math.random().toString(36).slice(2, 10);
let opSub = null;
function daftarOperator(c) {
  if (opSub) opSub();
  opSub = onValue(ref(db, ".info/connected"), (s) => {
    if (s.val() !== true) return;
    const r = ref(db, `rooms/${c}/operatorAktif/${opId}`);
    onDisconnect(r).remove();
    set(r, { sejak: serverTimestamp(), perangkat: navigator.userAgent.slice(0, 80), versi: APP_VERSI }).catch(() => {});
  });
  window.addEventListener("pagehide", () => remove(ref(db, `rooms/${c}/operatorAktif/${opId}`)));
}
function bannerOperatorGanda() {
  const ops = Object.values(room?.operatorAktif || {});
  const n = ops.length;
  const lama = ops.filter((o) => o.versi !== APP_VERSI).length;
  if (lama) return `<div class="peringatan-op" style="background:#9b1c1c">⚠️ Ada ${lama} halaman operator lain yang masih memakai VERSI LAMA. Tutup halaman itu atau tekan Ctrl+Shift+R di sana — versi berbeda dapat menimbulkan kesalahan penilaian.</div>`;
  return n > 1 ? `<div class="peringatan-op" style="background:#7a5a00">⚠️ Halaman operator sedang terbuka di ${n} tempat (perangkat/tab). Penilaian tetap aman (tidak dobel), tetapi sebaiknya tutup yang tidak dipakai.</div>` : "";
}
const S = () => (room && room.state) || {};
const keyOf = (qid) => room?.private?.[qid] || bank[qid]?.kunci;

function logEntry(upd, text) {
  upd[`log/${push(ref(db, `rooms/${code}/log`)).key}`] = { t: Date.now(), text };
}
function sfx(upd, kind) {
  const v = { id: Date.now() + Math.random(), kind };
  if (upd.state && typeof upd.state === "object") upd.state.sfx = v; else upd["state/sfx"] = v;
}

function handleSfx() {
  const s = S().sfx;
  if (s && s.id !== lastSfx) {
    lastSfx = s.id;
    if ($("suaraOp").checked) playSound(s.kind);
  }
}

// ---------- Pengaturan ----------
const SET_KEYS = Object.keys(DEFAULT_SETTINGS);
function fillSettings() {
  const st = settingsOf(room);
  SET_KEYS.forEach((k) => { if (k === "musik") $(k).checked = st[k] !== false; else $(k).value = st[k]; });
  $("volTeks").textContent = $("musikVol").value;
}
$("formSet").onsubmit = async (e) => {
  e.preventDefault();
  const v = {};
  SET_KEYS.forEach((k) => v[k] = k === "musik" ? $(k).checked : k === "s2Points" ? $(k).value.replace(/\s/g, "") : Math.max(0, Number($(k).value) || 0));
  ["s1Time", "s2Time", "s3AnswerTime"].forEach((k) => { v[k] = Math.max(WAKTU_MIN, v[k]); $(k).value = v[k]; });
  await set(ref(db, `rooms/${code}/settings`), v);
  toast(v.s3BuzzTime === 0 ? "Pengaturan disimpan · buzzer sesi 3 TANPA BATAS (tutup manual dengan tombol Tutup)" : "Pengaturan disimpan");
};
$("setDefault").onclick = () => { SET_KEYS.forEach((k) => { if (k === "musik") $(k).checked = DEFAULT_SETTINGS[k]; else $(k).value = DEFAULT_SETTINGS[k]; }); $("volTeks").textContent = $("musikVol").value; };
// musik: langsung tersimpan tanpa menekan Simpan, agar bisa diatur saat lomba berjalan
$("musikVol").oninput = () => { $("volTeks").textContent = $("musikVol").value; };
$("musikVol").onchange = () => update(ref(db, `rooms/${code}/settings`), { musikVol: Number($("musikVol").value) });
$("musik").onchange = () => update(ref(db, `rooms/${code}/settings`), { musik: $("musik").checked });

// ---------- Sesi ----------
$("sesiTabs").onclick = async (e) => {
  const sesi = Number(e.target.dataset.sesi);
  if (!sesi || sesi === S().session && ["idle", "intro"].includes(S().phase)) return;
  if (isActive() && !confirm("Soal sedang berjalan. Pindah sesi sekarang?")) return;
  await update(R(), { state: { session: sesi, phase: "intro", introId: Date.now(), msg: "" }, current: null, reveal: null });
};
function isActive() { return ["countdown", "open", "ready", "buzz", "answering", "judging"].includes(S().phase); }
$("btnIntro").onclick = async () => {
  if (isActive() && !confirm("Soal sedang berjalan. Tampilkan pembukaan sesi sekarang?")) return;
  await update(R(), { state: { session: S().session || 1, phase: "intro", introId: Date.now(), msg: "" }, current: null, reveal: null });
};
$("btnRekap").onclick = async () => {
  if (isActive() && !confirm("Soal sedang berjalan. Tampilkan rekap sekarang?")) return;
  await update(R(), { "state/phase": "recap", "state/recapSesi": S().session || 1, "state/msg": "", "state/paused": null });
};

// ---------- Daftar soal ----------
const normSoal = (t) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim();

// Soal dianggap sudah dipakai jika ID-nya sudah dipakai ATAU teks soalnya sama dengan soal yang sudah dipakai
// (mencegah soal kembar, misalnya karena paket terimpor dua kali).
function poolSoal(sesi) {
  const paket = room?.meta?.paket || "";
  const used = room?.used || {};
  const usedText = new Set(Object.keys(used).filter((id) => bank[id]).map((id) => normSoal(bank[id].soal) + "|" + (bank[id].media || "")));
  const seen = new Set();
  return Object.entries(bank)
    .filter(([, q]) => Number(q.sesi) === sesi && (!paket || (q.paket || "") === paket))
    .filter(([, q]) => !(sesi === 2 && q.tipe === "lisan"))   // sesi 2 tidak memakai soal lisan
    .sort((a, b) => (a[1].dibuat || 0) - (b[1].dibuat || 0))
    .map(([id, q]) => ({ id, ...q }))
    .filter((q) => { const k = normSoal(q.soal) + "|" + (q.media || ""); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((q) => ({ ...q, used: !!used[q.id] || usedText.has(normSoal(q.soal) + "|" + (q.media || "")) }));
}

// Sesi 1: hanya soal di amplop yang sedang dibuka, sesuai urutan di amplop
function soalUntukSesi(sesi) {
  if (sesi !== 1) return poolSoal(sesi);
  const A = room?.amplop;
  if (!A?.aktif) return [];
  const byId = Object.fromEntries(poolSoal(1).map((q) => [q.id, q]));
  const used = room?.used || {};
  return daftar(A.soal?.[A.aktif]).map((id) => byId[id] || (bank[id] ? { id, ...bank[id], used: !!used[id] } : null)).filter(Boolean);
}

function renderPilihSoal() {
  const sesi = S().session || 1;
  const list = soalUntukSesi(sesi);
  const unused = list.filter((q) => !q.used);
  const sig = sesi + "|" + (room.amplop?.aktif || "") + "|" + unused.map((q) => q.id).join(",") + "|" + list.length;
  if (sig === soalSig) return;
  soalSig = sig;
  const cur = $("pilihSoal").value;
  const dipakai = list.length - unused.length;
  $("pilihSoal").innerHTML = unused.length
    ? `<optgroup label="Sisa ${unused.length} soal · ${dipakai} sudah dipakai">${unused.map((q, i) => `<option value="${q.id}">${i + 1}. ${q.media ? (mediaJenis(q.media) === "audio" ? "🔊 " : "🖼️ ") : ""}${esc((q.soal || "").slice(0, 90))}</option>`).join("")}</optgroup>`
    : `<option value="">${sesi === 1 && !room.amplop?.aktif ? "— Amplop belum dipilih —" : list.length ? `— Semua ${list.length} soal ${sesi === 1 ? "amplop" : "sesi"} ini sudah dipakai —` : "— Belum ada soal untuk sesi ini —"}</option>`;
  if (cur && unused.some((q) => q.id === cur)) $("pilihSoal").value = cur;
  else if (unused[0]) $("pilihSoal").value = unused[0].id;
  $("btnMulai").disabled = !unused.length;
}

// =================================================================
// SESI 1: PILIH AMPLOP
// =================================================================
const acak = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// Bagi soal sesi 1 ke n amplop @ per soal. Kolom "amplop" di bank soal dipakai bila diisi;
// sisanya dibagi otomatis dengan komposisi tipe soal yang seimbang di setiap amplop.
function bagiAmplop(n, per) {
  const pool = poolSoal(1).filter((q) => !q.used);
  const isi = {};
  for (let a = 1; a <= n; a++) isi[a] = [];
  const sisa = [];
  pool.forEach((q) => { const a = Number(q.amplop); if (a >= 1 && a <= n && isi[a].length < per) isi[a].push(q.id); else sisa.push(q); });
  const manual = new Set(Object.keys(isi).filter((a) => isi[a].length).map(Number));
  const target = Object.keys(isi).map(Number).filter((a) => !manual.has(a));
  const perTipe = {};
  sisa.forEach((q) => { (perTipe[q.tipe || "pg"] ||= []).push(q); });
  let k = 0;
  for (const tp of ["pg", "isian", "lisan"]) {
    for (const q of acak(perTipe[tp] || [])) {
      for (let c = 0; c < target.length; c++) {
        const a = target[(k + c) % target.length];
        if (isi[a].length < per) { isi[a].push(q.id); k = (k + c + 1) % target.length; break; }
      }
    }
  }
  target.forEach((a) => { isi[a] = acak(isi[a]); });
  return isi;
}

async function siapkanAmplop() {
  const teams = teamList(room), n = teams.length, per = settingsOf(room).s1PerTeam || 10;
  const tersedia = poolSoal(1).filter((q) => !q.used).length;
  if (room.amplop && !confirm("Undi ulang? Semua pilihan amplop sebelumnya dihapus.")) return;
  if (tersedia < n * per && !confirm(`Soal sesi 1 yang tersedia ${tersedia}, sedangkan ${n} amplop × ${per} soal butuh ${n * per}. Sebagian amplop akan berisi lebih sedikit soal. Lanjutkan?`)) return;
  const isi = bagiAmplop(n, per);
  const list = {}, soal = {};
  for (let a = 1; a <= n; a++) { list["a" + a] = { nomor: a }; soal["a" + a] = isi[a]; }
  const urutan = acak(teams.map((t) => t.id));
  const upd = {
    amplop: { runId: push(ref(db, "x")).key, list, soal, urutan, idx: 0, aktif: null, pilih: null },
    state: { session: 1, phase: "undian", msg: "Mengundi urutan memilih amplop..." }, current: null, reveal: null
  };
  logEntry(upd, `Undian urutan memilih amplop: ${urutan.map((t) => room.teams[t].name).join(" → ")}`);
  await update(R(), upd);
}

async function mulaiPilih(idx) {
  const A = room.amplop, chooser = daftar(A.urutan)[idx];
  await update(R(), { "amplop/idx": idx, "amplop/aktif": null,
    state: { session: 1, phase: "pilihAmplop", chooser, msg: `${room.teams[chooser].name} memilih amplop` }, current: null, reveal: null });
}

async function lanjutPilih() {
  const A = room.amplop, idx = (A.idx || 0) + 1;
  if (idx >= daftar(A.urutan).length) {
    await update(R(), { "amplop/aktif": null, state: { session: 1, phase: "recap", recapSesi: 1, msg: "" }, current: null, reveal: null });
  } else await mulaiPilih(idx);
}

// Mesin: proses pilihan amplop dari HP peserta (atau dari operator)
async function bukaAmplop(chooser, id) {
  const A = room.amplop;
  if (!A.list?.[id] || A.list[id].team) {         // amplop tidak ada / sudah diambil: minta pilih ulang
    await update(R(), { [`amplop/pilih/${chooser}`]: null });
    return;
  }
  const nm = room.teams[chooser].name, nomor = A.list[id].nomor;
  const upd = {
    [`amplop/list/${id}/team`]: chooser, "amplop/aktif": id,
    state: { session: 1, phase: "amplopDibuka", chooser, turnTeam: chooser, amplopBaru: id, msg: `${nm} memilih Amplop ${nomor}`,
      sfx: { id: Date.now() + Math.random(), kind: "benar" } },
    current: null, reveal: null
  };
  logEntry(upd, `${nm} memilih Amplop ${nomor} (${daftar(A.soal?.[id]).length} soal)`);
  await update(R(), upd);
}

function renderAmplopPanel() {
  const el = $("amplopPanel"), s = S();
  const tampil = (s.session || 1) === 1;
  el.classList.toggle("hidden", !tampil);
  if (!tampil) return;
  const A = room.amplop, nm = (id) => esc(room.teams[id]?.name || "");
  if (!A) {
    el.innerHTML = `<div class="row between"><div><b>Sesi 1 · Pilih Amplop</b><div class="small muted">${teamList(room).length} amplop (1 per kelompok) × ${settingsOf(room).s1PerTeam} soal. Urutan memilih diundi aplikasi.</div></div>
      <button class="btn emas" data-amp="siapkan">🎲 Undi urutan & siapkan amplop</button></div>`;
    return;
  }
  const sisaAktif = A.aktif ? soalUntukSesi(1).filter((q) => !q.used).length : 0;
  const urut = daftar(A.urutan).map((t, i) => `<span class="pill ${i < (A.idx || 0) || (i === A.idx && A.aktif && !sisaAktif) ? "abu" : i === A.idx ? "emas" : ""}">${i + 1}. ${nm(t)}</span>`).join(" ");
  const kartu = Object.entries(A.list || {}).sort((x, y) => x[1].nomor - y[1].nomor).map(([id, a]) => {
    const t = a.team ? room.teams[a.team] : null;
    const bisa = s.phase === "pilihAmplop" && !a.team;
    return `<button class="amplop-mini ${a.team ? "terambil" : ""}" ${bisa ? `data-amp="pilih|${id}"` : "disabled"} style="${t ? `background:${t.color};color:#fff` : ""}">
      📩 ${a.nomor}<small>${t ? esc(t.name) : `${daftar(A.soal?.[id]).length} soal`}</small></button>`;
  }).join("");
  let aksi = "";
  if (s.phase === "undian") aksi = `<button class="btn besar" data-amp="mulai">▶ Mulai pilih amplop</button>`;
  else if (s.phase === "pilihAmplop") aksi = `<div class="status-box">Menunggu <b>${nm(s.chooser)}</b> memilih amplop di HP… (atau klik amplop di atas untuk memilihkan)</div>`;
  else if (A.aktif) {
    const no = A.list[A.aktif].nomor, own = A.list[A.aktif].team;
    aksi = sisaAktif
      ? `<div class="small">Amplop ${no} milik <b>${nm(own)}</b> · sisa <b>${sisaAktif}</b> soal. Tekan <b>Tampilkan soal</b>.</div>`
      : isActive() ? "" : `<button class="btn besar" data-amp="lanjut">${(A.idx || 0) + 1 < daftar(A.urutan).length ? `➡️ ${nm(daftar(A.urutan)[(A.idx || 0) + 1])} memilih amplop` : "📊 Semua selesai — rekap Sesi 1"}</button>`;
  } else if ((A.idx || 0) < daftar(A.urutan).length) aksi = `<button class="btn besar" data-amp="mulai">▶ Lanjut pilih amplop (${nm(daftar(A.urutan)[A.idx || 0])})</button>`;
  el.innerHTML = `<div class="row between"><b>Sesi 1 · Pilih Amplop</b><a href="javascript:void 0" class="small" data-amp="siapkan">Undi ulang</a></div>
    <div class="small muted" style="margin:.3rem 0">Urutan memilih: ${urut}</div>
    <div class="amplop-grid-mini">${kartu}</div><div style="margin-top:.6rem">${aksi}</div>`;
}

$("amplopPanel").onclick = async (e) => {
  const d = e.target.closest("[data-amp]")?.dataset.amp;
  if (!d) return;
  if (d === "siapkan") await siapkanAmplop();
  if (d === "mulai") await mulaiPilih(room.amplop.idx || 0);
  if (d === "lanjut") await lanjutPilih();
  if (d.startsWith("pilih|")) {
    const s = S();
    if (s.phase === "pilihAmplop" && confirm(`Pilihkan Amplop ${room.amplop.list[d.slice(6)].nomor} untuk ${room.teams[s.chooser].name}?`))
      await update(R(), { [`amplop/pilih/${s.chooser}`]: d.slice(6) });
  }
};

// ---------- Mulai soal ----------
$("btnMulai").onclick = async () => {
  const qid = $("pilihSoal").value;
  if (!qid || !bank[qid]) { toast("Pilih soal terlebih dahulu"); return; }
  if (soalUntukSesi(S().session || 1).find((q) => q.id === qid)?.used) { toast("Soal ini sudah pernah ditampilkan"); return; }
  if (isActive() && !confirm("Soal sebelumnya masih berjalan. Ganti dengan soal baru?")) return;
  const q = bank[qid];
  const sesi = S().session || 1;
  const st = settingsOf(room);
  const n = (room.meta?.count?.["s" + sesi] || 0) + 1;
  const teams = teamList(room);
  // soal ber-audio: waktu menjawab / jeda buzzer ditambah sepanjang audio agar adil
  $("btnMulai").disabled = true;          // cegah klik ganda selama memeriksa audio
  const durAudio = await durasiAudio(q.media).finally(() => { $("btnMulai").disabled = false; });
  const state = { session: sesi, qid, number: n, runId: push(ref(db, "x")).key, openedAt: serverTimestamp(), buzzKey: "b1", msg: "" };
  const upd = {};
  if (sesi === 1) {
    const A = room.amplop;
    if (!A?.aktif) { toast("Amplop belum dipilih"); return; }
    const turn = A.list[A.aktif].team, isiAmp = soalUntukSesi(1);
    const ke = isiAmp.filter((x) => x.used).length + 1;
    state.phase = "open"; state.turnTeam = turn; state.endsAt = serverNow() + (st.s1Time + durAudio) * 1000;
    state.msg = `${room.teams[turn].name} · Amplop ${A.list[A.aktif].nomor} · soal ke-${ke} dari ${isiAmp.length}`;
  } else if (sesi === 2) {
    state.phase = "open"; state.endsAt = serverNow() + (st.s2Time + durAudio) * 1000;
    state.msg = "Semua kelompok jawab secepatnya!";
  } else {
    // jeda baca 0 = buzzer langsung terbuka bersamaan dengan munculnya soal (soal audio tetap menunggu audio selesai)
    const jedaBaca = durAudio ? Math.max(st.s3Delay, durAudio + 1) : Math.max(0, st.s3Delay);
    state.phase = "ready"; state.endsAt = serverNow() + jedaBaca * 1000;
    state.msg = jedaBaca ? "Baca soal... buzzer segera dibuka" : "Buzzer dibuka! Tekan secepatnya";
  }
  // Tanpa hitung mundur & tanpa jeda baca: tetap ada 2 detik "bersiap" agar soal + buzzer
  // muncul di semua HP pada milidetik yang sama (bukan menurut cepat-lambatnya sinyal tiap HP).
  const hitung = st.hitungMundur > 0 ? st.hitungMundur : (state.phase === "ready" && state.endsAt - serverNow() < 2000 ? 2 : 0);
  if (hitung > 0) {
    // tahan dulu di fase hitung mundur; mesin akan membuka fase berikutnya
    state.nextPhase = state.phase;
    state.nextDur = Math.round((state.endsAt - serverNow()) / 1000);
    state.phase = "countdown";
    state.endsAt = serverNow() + hitung * 1000;
  }
  Object.assign(upd, {
    state,
    current: {
      ...(isIsian(q)
        ? { qid, soal: q.soal, tipe: q.tipe, session: sesi, number: n }
        : { qid, soal: q.soal, tipe: "pg", a: q.a, b: q.b, c: q.c, d: q.d, session: sesi, number: n }),
      ...(q.media ? { media: q.media } : {})
    },
    [`judge/${qid}`]: null,
    reveal: null,
    [`private/${qid}`]: q.kunci,
    [`used/${qid}`]: true,
    [`answers/${qid}`]: null,
    [`buzz/${qid}`]: null,
    [`meta/count/s${sesi}`]: n
  });
  await update(R(), upd);
};

// ---------- Jeda waktu ----------
// Saat dijeda: sisa waktu disimpan, endsAt digeser jauh ke depan agar tidak ada yang kedaluwarsa.
$("btnJeda").onclick = async () => {
  const s = S();
  if (!["countdown", "open", "ready", "buzz", "answering"].includes(s.phase)) return;
  if (!s.paused) {
    const left = Math.max(0, s.endsAt - serverNow());
    const upd = { "state/paused": true, "state/pausedLeft": left, "state/endsAt": serverNow() + 6 * 3600 * 1000 };
    logEntry(upd, `Waktu dijeda (sisa ${Math.ceil(left / 1000)} dtk)`);
    await update(R(), upd);
  } else {
    const upd = { "state/paused": null, "state/pausedLeft": null, "state/endsAt": serverNow() + (s.pausedLeft || 0) };
    logEntry(upd, "Waktu dilanjutkan");
    await update(R(), upd);
  }
};

// Durasi audio soal (detik, dibulatkan ke atas); 0 jika bukan audio / gagal dimuat.
function durasiAudio(media) {
  if (mediaJenis(media) !== "audio") return Promise.resolve(0);
  return new Promise((res) => {
    const a = new Audio(); let selesai = false;
    const done = (v) => { if (!selesai) { selesai = true; res(v); } };
    a.preload = "metadata";
    a.onloadedmetadata = () => done(isFinite(a.duration) ? Math.ceil(a.duration) : 0);
    a.onerror = () => done(0);
    setTimeout(() => done(0), 4000);
    a.src = mediaUrl(media);
  });
}

$("btnTutup").onclick = async () => {
  const s = S();
  if (!["open", "buzz", "answering"].includes(s.phase)) return;
  await update(R(), { "state/endsAt": serverNow() - 5000, "state/paused": null, "state/pausedLeft": null });
};

$("btnLewati").onclick = async () => {
  const s = S();
  if (!s.qid || s.phase === "reveal") return;
  if (!confirm("Hanguskan soal ini tanpa poin?")) return;
  const upd = {
    "state/phase": "reveal", "state/msg": "Soal dihanguskan",
    reveal: { qid: s.qid, key: keyOf(s.qid), results: s.s3log || {} }
  };
  logEntry(upd, `${SESI_PENDEK[s.session]} no.${s.number}: dihanguskan operator`);
  await update(R(), upd);
};

$("btnIdle").onclick = () => update(R(), { "state/phase": "idle", "state/msg": "", current: null, reveal: null });
$("btnJuara").onclick = () => update(R(), { "state/phase": "final", "state/msg": "" });

$("btnResetSkor").onclick = async () => {
  if (!confirm("Reset lomba? Semua skor jadi 0, tanda soal terpakai dihapus, dan catatan dikosongkan.")) return;
  const upd = { used: null, answers: null, buzz: null, log: null, proses: null, current: null, reveal: null, "meta/count": null, "meta/s1count": null, judge: null, amplop: null, state: { session: 1, phase: "idle", msg: "" } };
  teamList(room).forEach((t) => { upd[`teams/${t.id}/score`] = 0; upd[`teams/${t.id}/per`] = null; if (room.status?.[t.id]) upd[`status/${t.id}/pelanggaran`] = 0; });
  await update(R(), upd);
};

// ---------- Kelompok ----------
$("tim").onclick = async (e) => {
  const d = e.target.dataset;
  if (d.adj) {
    const [t, v] = d.adj.split("|"); const val = Number(v);
    const upd = { [`teams/${t}/score`]: increment(val), [`teams/${t}/per/s${S().session || 1}`]: increment(val) };
    logEntry(upd, `Koreksi manual ${room.teams[t].name}: ${val > 0 ? "+" : ""}${val}`);
    await update(R(), upd);
  }
  if (d.rename) {
    const nm = prompt("Nama kelompok:", room.teams[d.rename].name);
    if (nm && nm.trim()) await update(R(), { [`teams/${d.rename}/name`]: nm.trim() });
  }
  if (d.lepas && confirm(`Lepas HP ${room.teams[d.lepas].name}? Kelompok harus masuk ulang dari HP.`)) {
    await update(R(), { [`teams/${d.lepas}/uid`]: null, [`status/${d.lepas}`]: null });
  }
  if (d.nolpel) await update(R(), { [`status/${d.nolpel}/pelanggaran`]: 0 });
};

// =================================================================
// MESIN LOMBA (berjalan otomatis di perangkat operator)
// =================================================================
const GRACE_ANSWER = 1600; // ms, sedikit di atas batas aturan database (1500)
const GRACE_BUZZ = 700;

// Setiap penilaian harus mengklaim kunci di database lebih dulu (transaksi atomik).
// Jika halaman operator terbuka di dua perangkat, hanya satu yang berhasil -> poin tidak dobel.
async function klaim(key) {
  const aman = key.replace(/[.#$\[\]\/]/g, "_");
  const r = await runTransaction(ref(db, `rooms/${code}/proses/${aman}`), (cur) => (cur ? undefined : Date.now()), { applyLocally: false });
  return r.committed;
}
function act(key, fn) {
  if (busy.has(key)) return;
  busy.add(key);
  let diklaim = false;
  klaim(key)
    .then((ok) => { diklaim = ok; return ok ? fn() : null; })
    .catch((e) => {
      console.error(e); toast("Gagal memproses: " + e.message); busy.delete(key);
      // lepaskan kunci agar bisa dicoba ulang (tidak macet)
      if (diklaim) remove(ref(db, `rooms/${code}/proses/${key.replace(/[.#$\[\]\/]/g, "_")}`)).catch(() => {});
    });
}

// Detak untuk HP & layar (lihat pantauDetak di common.js): tiap 4 detik selama halaman operator terbuka
let _detakTerakhir = 0;
function kirimDetak() {
  if (!code || !room || performance.now() - _detakTerakhir < 4000) return;
  _detakTerakhir = performance.now();
  update(ref(db, `rooms/${code}/meta`), { detak: serverTimestamp() }).catch(() => {});
}

function engine() {
  if (!room) return;
  const s = S();
  if (s.session === 1 && s.phase === "pilihAmplop" && room.amplop) {
    const id = room.amplop.pilih?.[s.chooser];
    if (id) act(`amplop|${room.amplop.runId}|${s.chooser}|${id}`, () => bukaAmplop(s.chooser, id));
  }
  if (!s.qid) return;
  const base = `${s.qid}|${s.runId}`;
  const ans = room.answers?.[s.qid] || {};
  const now = s.paused ? -Infinity : serverNow();
  if (s.phase === "open") {
    const expired = now > s.endsAt + GRACE_ANSWER;
    const isian = dinilaiJuri(room.current);
    if (s.session === 1 && (ans[s.turnTeam] || expired)) {
      if (isian) act(base + "|judge", toJudging); else act(base + "|fin", () => finalizeS1());
    }
    if (s.session === 2) {
      const aktif = teamList(room).filter((t) => t.uid);
      const semua = aktif.length > 0 && aktif.every((t) => ans[t.id]);
      if (semua || expired) { if (isian) act(base + "|judge", toJudging); else act(base + "|fin", () => finalizeS2()); }
    }
  }
  // hitung mundur selesai — atau sudah ada tekanan buzzer (berarti di HP & server buzzer sudah terbuka)
  if (s.phase === "countdown" && (now >= s.endsAt || (s.nextPhase === "ready" && tekananBuzz(s).length))) act(`${base}|cd`, afterCountdown);
  if (s.phase === "ready" || s.phase === "buzz") {
    // HP boleh menekan sejak detik buzzer menyala di HP-nya, sebelum operator memindah fase.
    const tekan = tekananBuzz(s);
    if (tekan.length) {
      const w = pemenangBuzz(s, tekan, now);
      if (w) act(`${base}|${s.buzzKey}|win`, () => setAnswering(w, tekan));
    } else if (s.phase === "ready" && now >= s.endsAt) {
      act(`${base}|${s.buzzKey}|buka`, openBuzz);
      // pengaman: bila 3 detik kemudian masih "ready" (mis. jaringan operator tersendat), coba buka sekali lagi
      if (now >= s.endsAt + 3000) act(`${base}|${s.buzzKey}|buka2`, openBuzz);
    }
    else if (s.phase === "buzz" && now > s.endsAt + GRACE_BUZZ) act(`${base}|${s.buzzKey}|none`, noBuzz);
  }
  if (s.phase === "answering") {
    if (ans[s.answeringTeam] || now > s.endsAt + GRACE_ANSWER) {
      if (dinilaiJuri(room.current)) act(`${base}|${s.buzzKey}|judge`, toJudging);
      else act(`${base}|${s.buzzKey}|grade`, () => gradeS3());
    }
  }
}
// Timer mesin berjalan di Web Worker: tetap tepat waktu walau tab operator tidak sedang dilihat
// (Chrome memperlambat setInterval di tab latar belakang).
try {
  const w = new Worker(URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 250);"], { type: "text/javascript" })));
  w.onmessage = () => { engine(); renderStatus(); kirimDetak(); };
} catch (e) {
  setInterval(() => { engine(); renderStatus(); kirimDetak(); }, 250);
}
let opTerhubung = true;
setTimeout(() => onValue(ref(db, ".info/connected"), (s) => { opTerhubung = s.val() === true; if (room) cekPeringatan(); }), 2500);

// Soal isian & lisan dinilai juri; pilihan ganda dinilai otomatis.
const dinilaiJuri = (q) => ["isian", "lisan"].includes(q?.tipe);
const isIsian = dinilaiJuri;
const TIPE_LABEL = { pg: "Pilihan ganda", isian: "Isian singkat", lisan: "Jawab lisan" };
const ansStr = (a) => (a ? (a.choice ?? a.text ?? null) : null);

async function afterCountdown() {
  const s = S();
  // pakai waktu yang sudah direncanakan (sama dengan yang dihitung HP), bukan waktu operator memproses
  await update(R(), { "state/phase": s.nextPhase || "open", "state/endsAt": s.endsAt + (s.nextDur ?? 30) * 1000,
    "state/openedAt": s.endsAt, "state/paused": null, "state/pausedLeft": null });
}

async function toJudging() {
  await update(R(), { "state/paused": null, "state/pausedLeft": null, "state/phase": "judging", "state/msg": "Menunggu keputusan juri..." });
}

async function finalizeS1(verdict) {
  const s = S(), st = settingsOf(room), key = keyOf(s.qid);
  const a = room.answers?.[s.qid]?.[s.turnTeam];
  const correct = verdict !== undefined ? verdict : (!!a && a.choice === key);
  const isian = dinilaiJuri(room.current);
  const pts = correct ? st.s1Correct : 0;
  const nm = room.teams[s.turnTeam].name;
  const upd = {
    "state/phase": "reveal",
    "state/msg": correct ? `${nm} BENAR! +${pts}` : (a || isian ? `${nm} salah. Soal hangus.` : `Waktu habis. Soal hangus.`),
    reveal: { qid: s.qid, key, results: { [s.turnTeam]: { choice: ansStr(a) || (isian ? "(lisan)" : null), correct, points: pts } } }
  };
  if (pts) { upd[`teams/${s.turnTeam}/score`] = increment(pts); upd[`teams/${s.turnTeam}/per/s${S().session || 1}`] = increment(pts); }
  sfx(upd, correct ? "benar" : "salah");
  logEntry(upd, `S1 no.${s.number} · ${nm}: ${ansStr(a) || (isian ? "lisan" : "tidak menjawab")} → ${correct ? "+" + pts : "0"}`);
  upd["state/paused"] = null; upd["state/pausedLeft"] = null;
  await update(R(), upd);
}

// Sesi 2: urutan = lama menjawab menurut stopwatch HP masing-masing (sejak soal tampil di HP itu).
// Jawaban dari versi lama tanpa "waktu" memakai selisih waktu server sejak soal dibuka.
function urutJawabS2(ans, s) {
  return Object.entries(ans || {}).map(([t, a]) => ({ t, ...a, durasi: typeof a.waktu === "number" ? a.waktu : Math.max(0, a.ts - (s.openedAt || a.ts)) }))
    .sort((x, y) => x.durasi - y.durasi || x.ts - y.ts);
}

function s2Table(st) {
  const arr = String(st.s2Points).split(/[,;]/).map(Number).filter((n) => !isNaN(n));
  return arr.length ? arr : [100, 80, 60, 40];
}

async function finalizeS2(judged) {
  const s = S(), st = settingsOf(room), key = keyOf(s.qid);
  const ans = room.answers?.[s.qid] || {};
  const table = s2Table(st);
  const list = urutJawabS2(ans, s);
  const results = {};
  let rank = 0;
  const upd = {};
  const ringkas = [];
  list.forEach((a) => {
    const correct = judged ? judged[a.t] === true : a.choice === key;
    let pts = 0, r = null;
    if (correct) { pts = table[rank] ?? table[table.length - 1]; rank++; r = rank; }
    results[a.t] = { choice: ansStr(a), correct, points: pts, rank: r, ms: a.durasi };
    if (pts) { upd[`teams/${a.t}/score`] = increment(pts); upd[`teams/${a.t}/per/s${S().session || 1}`] = increment(pts); }
    ringkas.push(`${room.teams[a.t]?.name}: ${ansStr(a)}${correct ? " +" + pts : " ✗"}`);
  });
  teamList(room).forEach((t) => { if (!results[t.id]) results[t.id] = { choice: null, correct: false, points: 0, rank: null }; });
  upd["state/phase"] = "reveal";
  upd["state/msg"] = rank ? `${rank} kelompok menjawab benar` : "Tidak ada yang benar";
  upd.reveal = { qid: s.qid, key, results };
  sfx(upd, rank ? "benar" : "salah");
  logEntry(upd, `S2 no.${s.number} · ${ringkas.join(", ") || "tidak ada jawaban"}`);
  upd["state/paused"] = null; upd["state/pausedLeft"] = null;
  await update(R(), upd);
}

// ---------- Penentuan pemenang buzzer ----------
// Pemenang = WAKTU REAKSI tercepat, yaitu jarak antara tombol menyala di HP itu dan saat ditekan
// (diukur dengan stopwatch HP sendiri). Dengan begitu jam HP yang meleset, sinyal yang lambat,
// atau data soal yang telat sampai TIDAK membuat kelompok mana pun dirugikan.
// Operator menunggu sebentar (JENDELA_BUZZ) setelah tekanan pertama tiba agar tekanan dari HP
// yang sinyalnya lebih lambat tetap ikut dibandingkan.
// Jendela diukur dengan stopwatch laptop operator sejak tekanan pertama TERLIHAT di sini, bukan dengan jam
// server, agar keputusan tidak tertunda bila jam laptop operator sedikit meleset.
const JENDELA_BUZZ = 800;
const pertamaTerlihat = {};   // `${qid}|${buzzKey}` -> performance.now()
function tekananBuzz(s) {
  const e = room.buzz?.[s.qid]?.[s.buzzKey] || {};
  return Object.entries(e).filter(([t, v]) => room.teams?.[t] && v && typeof v.ts === "number" && !s.locked?.[t])
    .map(([t, v]) => ({ t, ts: v.ts, reaksi: Math.max(0, Number(v.reaksi) || 0) }));
}
function pemenangBuzz(s, tekan, now) {
  const berhak = teamList(room).filter((t) => t.uid && !s.locked?.[t.id]);
  const semua = berhak.length > 0 && berhak.every((t) => tekan.some((x) => x.t === t.id));
  const k = `${s.runId}|${s.qid}|${s.buzzKey}`;
  if (pertamaTerlihat[k] == null) pertamaTerlihat[k] = performance.now();
  const lewat = performance.now() - pertamaTerlihat[k];
  // Tekanan dari HP yang jamnya kecepatan bisa tiba sebelum buzzer resmi dibuka (cap waktu server < jadwal buka):
  // tambahkan selisihnya ke jendela. Semua perbandingan memakai cap waktu server pada tekanan, bukan jam laptop.
  const pertama = Math.min(...tekan.map((x) => x.ts));
  // saat buzzer benar-benar terbuka (waktu server): jadwal, atau lebih awal bila operator sudah membukanya
  const buka = s.phase === "ready" ? s.endsAt
    : Math.min(s.bukaAt ?? pertama, typeof s.bukaTs === "number" ? s.bukaTs : Infinity);
  const tunggu = Math.min(3000, JENDELA_BUZZ + Math.max(0, buka - pertama));
  if (!semua && lewat < tunggu) return null;
  return [...tekan].sort((a, b) => a.reaksi - b.reaksi || a.ts - b.ts)[0].t;
}
const dtk = (ms) => (ms / 1000).toFixed(2).replace(".", ",") + " dtk";

async function openBuzz() {
  const st = settingsOf(room), s = S();
  if (s.phase !== "ready") return;
  // transaksi: jangan menimpa bila pemenang sudah ditetapkan pada saat yang sama
  let hasil = null;
  try {
    hasil = await runTransaction(ref(db, `rooms/${code}/state`), (cur) => {
      if (cur === null) return null;   // data belum ada di cache lokal: Firebase akan mengulang dengan data server
      if (cur.phase !== "ready" || cur.qid !== s.qid || cur.buzzKey !== s.buzzKey || cur.paused) return undefined;
      return { ...cur, phase: "buzz", bukaAt: cur.endsAt, bukaTs: serverTimestamp(), endsAt: cur.endsAt + buzzMs(st), msg: "Buzzer dibuka! Tekan secepatnya" };
    }, { applyLocally: false });
  } catch (e) { console.warn("openBuzz transaksi:", e); }
  // cadangan: bila transaksi gagal tetapi soal masih menunggu dibuka, buka dengan cara biasa
  const k = S();
  if (!hasil?.committed && k.phase === "ready" && k.qid === s.qid && k.buzzKey === s.buzzKey && !k.paused && !tekananBuzz(k).length) {
    await update(R(), { "state/phase": "buzz", "state/bukaAt": k.endsAt, "state/bukaTs": serverTimestamp(), "state/endsAt": k.endsAt + buzzMs(st), "state/msg": "Buzzer dibuka! Tekan secepatnya" });
  }
}

async function setAnswering(team, tekan = []) {
  const st = settingsOf(room);
  const reaksi = {};
  tekan.forEach((x) => { reaksi[x.t] = x.reaksi; });
  const urut = [...tekan].sort((a, b) => a.reaksi - b.reaksi || a.ts - b.ts);
  const upd = {
    "state/phase": "answering", "state/answeringTeam": team,
    "state/endsAt": serverNow() + st.s3AnswerTime * 1000,
    "state/msg": `${room.teams[team].name} tercepat! Silakan menjawab`,
    "state/reaksi": tekan.length ? reaksi : null
  };
  if (urut.length) logEntry(upd, `S3 no.${S().number} · buzzer: ${urut.map((x) => `${room.teams[x.t].name} ${dtk(x.reaksi)}`).join(", ")}`);
  sfx(upd, "buzzer");
  upd["state/paused"] = null; upd["state/pausedLeft"] = null;
  await update(R(), upd);
}

async function noBuzz() {
  const s = S();
  const upd = {
    "state/phase": "reveal", "state/msg": "Tidak ada yang menekan buzzer. Soal hangus.",
    reveal: { qid: s.qid, key: keyOf(s.qid), results: s.s3log || {} }
  };
  logEntry(upd, `S3 no.${s.number} · tidak ada yang menekan`);
  upd["state/paused"] = null; upd["state/pausedLeft"] = null;
  await update(R(), upd);
}

async function gradeS3(verdict) {
  const s = S(), st = settingsOf(room), key = keyOf(s.qid);
  const team = s.answeringTeam, nm = room.teams[team].name;
  const a = room.answers?.[s.qid]?.[team];
  const correct = verdict !== undefined ? verdict : (!!a && a.choice === key);
  const lisan = dinilaiJuri(room.current) ? "(lisan)" : null;
  const s3log = { ...(s.s3log || {}) };
  const upd = {};
  if (correct) {
    s3log[team] = { choice: ansStr(a) || lisan, correct: true, points: st.s3Correct };
    { upd[`teams/${team}/score`] = increment(st.s3Correct); upd[`teams/${team}/per/s${S().session || 1}`] = increment(st.s3Correct); }
    upd["state/phase"] = "reveal";
    upd["state/msg"] = `${nm} BENAR! +${st.s3Correct}`;
    upd["state/s3log"] = s3log;
    upd.reveal = { qid: s.qid, key, results: s3log };
    sfx(upd, "benar");
    logEntry(upd, `S3 no.${s.number} · ${nm}: ${ansStr(a) || "lisan"} → +${st.s3Correct}`);
  } else {
    const pen = st.s3Wrong;
    s3log[team] = { choice: ansStr(a) || lisan, correct: false, points: -pen };
    if (pen) { upd[`teams/${team}/score`] = increment(-pen); upd[`teams/${team}/per/s${S().session || 1}`] = increment(-pen); }
    const locked = { ...(s.locked || {}), [team]: true };
    const sisa = teamList(room).filter((t) => t.uid && !locked[t.id]);
    upd["state/s3log"] = s3log;
    upd["state/locked"] = locked;
    upd["state/answeringTeam"] = null;
    sfx(upd, "salah");
    logEntry(upd, `S3 no.${s.number} · ${nm}: ${ansStr(a) || (lisan ? "lisan" : "tidak menjawab")} → -${pen}`);
    if (sisa.length) {
      const n = Number(String(s.buzzKey).slice(1)) + 1;
      upd["state/phase"] = "ready";
      upd["state/buzzKey"] = "b" + n;
      upd["state/reaksi"] = null;
      upd["state/endsAt"] = serverNow() + 2000;
      upd["state/msg"] = `${nm} salah (−${pen}). Rebutan dibuka lagi!`;
    } else {
      upd["state/phase"] = "reveal";
      upd["state/msg"] = `${nm} salah (−${pen}). Soal hangus.`;
      upd.reveal = { qid: s.qid, key, results: s3log };
    }
  }
  upd["state/paused"] = null; upd["state/pausedLeft"] = null;
  await update(R(), upd);
}

// =================================================================
// TAMPILAN OPERATOR
// =================================================================
function render() {
  const s = S();
  document.querySelectorAll("#sesiTabs button").forEach((b) => b.classList.toggle("aktif", Number(b.dataset.sesi) === (s.session || 1)));
  renderPilihSoal();
  renderAmplopPanel();
  renderStatus();
  renderPreview();
  renderTeams();
  cekPeringatan();
  renderLog();
  $("btnTutup").disabled = !["open", "buzz", "answering"].includes(s.phase);
  const bisaJeda = ["countdown", "open", "ready", "buzz", "answering"].includes(s.phase);
  $("btnJeda").disabled = !bisaJeda;
  $("btnJeda").textContent = bisaJeda && s.paused ? "▶ Lanjutkan waktu" : "⏸ Jeda waktu";
  $("btnJeda").className = "btn " + (bisaJeda && s.paused ? "" : "emas");
  $("btnLewati").disabled = !s.qid || ["reveal", "idle", "final", "intro", "recap"].includes(s.phase);
}

const FASE = {
  idle: "Menunggu — layar menampilkan skor",
  open: "Soal tampil, menunggu jawaban",
  ready: "Jeda baca soal",
  buzz: "Buzzer dibuka",
  answering: "Menunggu jawaban penekan buzzer",
  intro: "Pembukaan sesi (musik pembukaan diputar di layar)",
  undian: "Layar menampilkan hasil undian urutan memilih amplop",
  pilihAmplop: "Kelompok sedang memilih amplop",
  amplopDibuka: "Amplop dibuka — tekan Tampilkan soal",
  countdown: "Hitung mundur sebelum soal",
  recap: "Layar menampilkan rekap sesi",
  judging: "Menunggu keputusan juri (klik Benar/Salah)",
  reveal: "Jawaban ditampilkan",
  final: "Layar menampilkan juara"
};

function renderStatus() {
  if (!room) return;
  const s = S();
  const sisa = tanpaBatas(s, settingsOf(room)) ? ` · ${s.paused ? "⏸ DIJEDA · " : ""}⏱ ∞ tanpa batas (tekan Tutup bila tak ada yang menekan)`
    : ["countdown", "open", "ready", "buzz", "answering"].includes(s.phase) ? ` · ${s.paused ? "⏸ DIJEDA, sisa" : "⏱"} ${Math.ceil(secondsLeft(s))} dtk` : "";
  let extra = "";
  if (s.phase === "open" && s.qid) {
    const ans = room.answers?.[s.qid] || {};
    if (s.session === 1) extra = ans[s.turnTeam] ? " · jawaban masuk" : "";
    if (s.session === 2) extra = ` · ${Object.keys(ans).length}/${teamList(room).filter((t) => t.uid).length} menjawab`;
  }
  $("status").innerHTML = `<div class="small muted">${SESI_NAMA[s.session || 1]}${s.number ? " · Soal no. " + s.number : ""}</div>
    ${esc(FASE[s.phase] || s.phase)}${sisa}${extra}${s.msg ? `<div class="small" style="font-weight:500;margin-top:.2rem">${esc(s.msg)}</div>` : ""}`;
}

// hanya ganti isi pratinjau jika berubah (agar pemutar audio juri tidak terulang)
let lastPreview = "";
function setPreview(html) { if (html !== lastPreview) { lastPreview = html; $("preview").innerHTML = html; } }

function renderPreview() {
  const c = room.current, s = S();
  if (!c) { setPreview(`<span class="muted">Belum ada soal yang ditampilkan.</span>`); $("hasil").innerHTML = ""; $("juri").innerHTML = ""; return; }
  const key = keyOf(c.qid);
  const isian = dinilaiJuri(c);
  setPreview(`<div class="row between"><span class="small muted">Soal tampil · no. ${c.number}</span>
      <span class="pill ${isian ? "emas" : ""}">${TIPE_LABEL[c.tipe] || "Pilihan ganda"}</span></div>
    <div style="font-weight:700;white-space:pre-wrap;font-size:1.05rem;margin-top:.3rem">${teks(c.soal)}</div>
    ${c.media ? (mediaJenis(c.media) === "audio"
      ? `<div class="row" style="margin-top:.5rem"><span class="pill">🔊 ${esc(c.media)}</span><button class="btn biru kecil" id="putarAudio">▶ Putar audio di layar</button><span class="small muted">Pratinjau juri:</span><audio controls preload="none" src="${esc(mediaUrl(c.media))}" style="height:32px"></audio></div>`
      : `<img src="${esc(mediaUrl(c.media))}" style="max-height:160px;margin-top:.5rem;border-radius:8px;border:1px solid var(--garis)">`) : ""}
    ${isian ? "" : `<div class="opsi">${OPTIONS.map((o) => `<div class="${o === key ? "kunci" : ""}">${o}. ${teks(c[o.toLowerCase()])}</div>`).join("")}</div>`}
    <div class="kunci-box">🔑 Kunci jawaban: <b>${isian ? teks(key) : `${key}. ${teks(c[String(key).toLowerCase()] || "")}`}</b></div>`);
  const ans = room.answers?.[c.qid] || {};
  const res = room.reveal?.results || {};
  const rows = teamList(room).map((t) => {
    const a = ans[t.id], r = res[t.id];
    let ket = "";
    if (r) ket = r.choice ? `${teks(r.choice)} ${r.correct ? "✔" : "✘"} (${r.points > 0 ? "+" : ""}${r.points})${r.rank ? " · urutan " + r.rank : ""}${r.ms != null ? " · " + (r.ms / 1000).toFixed(2) + " dtk" : ""}` : "—";
    else if (a) ket = a.text === "(lisan)" ? "🗣️ siap menjawab lisan" : `menjawab <b>${teks(ansStr(a))}</b>`;
    else if (s.locked?.[t.id]) ket = "terkunci (sudah salah)";
    if (!ket) ket = isActive() ? "<span class='muted'>belum</span>" : "<span class='muted'>—</span>";
    return `<tr><td><span class="team-dot" style="display:inline-block;background:${t.color}"></span> ${esc(t.name)}</td><td>${ket}</td></tr>`;
  }).join("");
  $("hasil").innerHTML = `<table><tbody>${rows}</tbody></table>`;
  renderJuri(c, s, ans);
}

// Panel juri untuk soal isian singkat: operator menentukan benar/salah.
function renderJuri(c, s, ans) {
  const el = $("juri");
  if (!dinilaiJuri(c)) { el.innerHTML = ""; return; }
  const lisan = c.tipe === "lisan";
  const jawabTeks = (a) => !a ? `<span class="muted">${lisan ? "🗣️ Dengarkan jawaban lisan peserta" : "Belum ada jawaban tertulis (boleh dijawab lisan)"}</span>`
    : a.text === "(lisan)" ? "🗣️ lisan" : teks(a.text);
  const nm = (id) => esc(room.teams[id]?.name || "");
  const tombol = `<div class="row"><button class="btn besar" data-v="1">✔ Benar</button><button class="btn besar merah" data-v="0">✘ Salah</button></div>`;
  if (s.session === 1 && ["open", "judging"].includes(s.phase)) {
    const a = ans[s.turnTeam];
    el.innerHTML = `<div class="juri-box"><div class="small muted">Penilaian juri · giliran ${nm(s.turnTeam)}</div>
      <div class="juri-jawab">${jawabTeks(a)}</div>${tombol}</div>`;
  } else if (s.session === 3 && ["answering", "judging"].includes(s.phase) && s.answeringTeam) {
    const a = ans[s.answeringTeam];
    el.innerHTML = `<div class="juri-box"><div class="small muted">Penilaian juri · ${nm(s.answeringTeam)} menjawab</div>
      <div class="juri-jawab">${jawabTeks(a)}</div>${tombol}</div>`;
  } else if (s.session === 2 && ["open", "judging"].includes(s.phase)) {
    const j = room.judge?.[c.qid] || {};
    const list = urutJawabS2(ans, s);
    el.innerHTML = `<div class="juri-box"><div class="small muted">Penilaian juri · urutan sesuai waktu ${lisan ? "menekan tombol — panggil kelompok sesuai urutan ini" : "masuk"}${s.phase === "open" ? " (masih bisa bertambah)" : ""}</div>
      <table><tbody>${list.map((a, i) => `<tr><td>${i + 1}. ${nm(a.t)}</td><td><b>${jawabTeks(a)}</b><div class="small muted">${(a.durasi / 1000).toFixed(2)} dtk</div></td>
        <td style="white-space:nowrap"><button class="btn kecil ${j[a.t] === true ? "" : "abu"}" data-j="${a.t}|1">✔ Benar</button>
        <button class="btn kecil ${j[a.t] === false ? "merah" : "abu"}" data-j="${a.t}|0">✘ Salah</button></td></tr>`).join("") || `<tr><td class="muted">Belum ada jawaban masuk.</td></tr>`}</tbody></table>
      <button class="btn emas besar" data-umumkan="1" style="margin-top:.6rem" ${s.phase === "judging" ? "" : "disabled"}>📢 Umumkan hasil</button></div>`;
  } else el.innerHTML = "";
}

// Putar ulang audio soal di layar proyektor
$("preview").addEventListener("click", (e) => {
  if (e.target.id === "putarAudio") update(R(), { "state/audioPlay": Date.now() });
});

$("juri").onclick = async (e) => {
  const d = e.target.closest("button")?.dataset;
  if (!d) return;
  const s = S(), base = `${s.qid}|${s.runId}`;
  if (d.v !== undefined) {
    const v = d.v === "1";
    if (s.session === 1) act(base + "|fin", () => finalizeS1(v));
    if (s.session === 3) act(`${base}|${s.buzzKey}|grade`, () => gradeS3(v));
  }
  if (d.j) {
    const [t, v] = d.j.split("|");
    await update(R(), { [`judge/${s.qid}/${t}`]: v === "1" });
  }
  if (d.umumkan) {
    const ans = room.answers?.[s.qid] || {}, j = room.judge?.[s.qid] || {};
    const belum = Object.keys(ans).filter((t) => j[t] === undefined);
    if (belum.length && !confirm(`${belum.length} jawaban belum dinilai dan akan dianggap salah. Umumkan sekarang?`)) return;
    act(base + "|fin", () => finalizeS2(j));
  }
};

function renderTeams() {
  $("tim").innerHTML = teamList(room).map((t) => `
    <div class="team-row">
      <span class="team-dot" style="background:${t.color}"></span>
      <div class="nama"><a href="javascript:void 0" data-rename="${t.id}">${esc(t.name)}</a>${badgeStatus(t)}
        <div class="small muted">${t.uid ? "📱 HP terhubung" : "HP belum masuk"}${t.uid ? ` · <a href="javascript:void 0" data-lepas="${t.id}">Lepas HP</a>` : ""}${room.status?.[t.id]?.pelanggaran ? ` · <a href="javascript:void 0" data-nolpel="${t.id}">Nolkan pelanggaran</a>` : ""}</div></div>
      <div class="row" style="gap:.25rem">
        <button class="btn abu kecil" data-adj="${t.id}|-50">−50</button>
        <button class="btn abu kecil" data-adj="${t.id}|-10">−10</button>
        <button class="btn abu kecil" data-adj="${t.id}|10">+10</button>
        <button class="btn abu kecil" data-adj="${t.id}|50">+50</button>
      </div>
      <div class="skor">${fmtScore(t.score)}</div>
    </div>`).join("");
}

// ---------- Status siap & peringatan keluar halaman ----------
function badgeStatus(t) {
  const st = room.status?.[t.id];
  if (!t.uid) return "";
  if (!st?.ready) return `<span class="badge-st belum">belum siap</span>`;
  let b = st.away ? `<span class="badge-st pergi">🚨 KELUAR HALAMAN</span>`
    : st.online === false ? `<span class="badge-st putus">📴 terputus</span>`
    : `<span class="badge-st siap">✅ siap</span>`;
  if (st.pelanggaran) b += `<span class="badge-st catat">⚠️ ${st.pelanggaran}× keluar</span>`;
  if (st.versi !== APP_VERSI) b += `<span class="badge-st pergi" title="HP ini memakai versi aplikasi yang berbeda dengan operator">⚠️ versi lama — refresh HP</span>`;
  const sg = st.sinyal;
  if (sg && sg.rtt != null) {
    const buruk = sg.rtt > 300;
    b += `<span class="badge-st ${buruk ? "pergi" : "siap"}" title="Waktu bolak-balik sinyal HP ke server">📶 ${sg.rtt} ms</span>`;
  } else {
    b += `<span class="badge-st pergi" title="HP belum berhasil menyinkronkan jam ke server">📶 belum terukur${sg?.galat ? ` — ${esc(sg.galat)}` : ""}</span>`;
  }
  if (sg && sg.telat > 150) b += `<span class="badge-st pergi" title="Data soal tiba di HP ini setelah jadwal buka">🐢 soal tiba ${(sg.telat / 1000).toFixed(1)} dtk terlambat</span>`;
  return b;
}

let prevAway = null;
function cekPeringatan() {
  const teams = teamList(room);
  const pergi = teams.filter((t) => t.uid && room.status?.[t.id]?.away);
  $("peringatan").innerHTML = (opTerhubung ? "" : `<div class="peringatan-op">📴 Perangkat operator terputus dari internet! Penilaian otomatis berhenti sampai tersambung lagi.</div>`)
    + bannerOperatorGanda() + (pergi.length
    ? `<div class="peringatan-op">🚨 ${pergi.map((t) => esc(t.name)).join(", ")} sedang meninggalkan halaman lomba (pindah tab / aplikasi lain)!</div>` : "");
  const now = new Set(pergi.map((t) => t.id));
  if (prevAway === null) { prevAway = now; return; }        // muat pertama: jangan bunyikan peringatan lama
  const baru = [...now].filter((id) => !prevAway.has(id));
  prevAway = now;
  if (!baru.length) return;
  baru.forEach((id) => {
    const t = room.teams[id], n = room.status[id].pelanggaran || 1;
    toast(`🚨 ${t.name} meninggalkan halaman lomba (${n}×)`, 5000);
    klaim(`pergi|${id}|${n}|${room.status[id].awayAt || ""}`).then((ok) => {
      if (!ok) return;
      const upd = {}; logEntry(upd, `🚨 ${t.name} keluar halaman lomba (pelanggaran ke-${n})`); update(R(), upd);
    }).catch(() => {});
  });
  if ($("suaraOp").checked) playSound("salah");
}

function renderLog() {
  const items = Object.values(room.log || {}).sort((a, b) => b.t - a.t).slice(0, 40);
  $("log").innerHTML = items.map((l) => `<div><span class="muted">${new Date(l.t).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</span> ${esc(l.text)}</div>`).join("") || `<span class="muted small">Belum ada catatan.</span>`;
}

pantauVersi(() => false, false);   // operator: cukup tampilkan tombol muat ulang
tahanJamSaat(() => ["countdown", "open", "ready", "buzz", "answering"].includes(room?.state?.phase));
