import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, onValue, get, set, update, remove, push,
  serverTimestamp, increment, onDisconnect, runTransaction, goOffline, goOnline
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getAuth, signInAnonymously, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js?v=20261129213035";

export const CONFIG_OK = !String(firebaseConfig.apiKey || "").startsWith("ISI");
if (!CONFIG_OK) {
  document.addEventListener("DOMContentLoaded", () => {
    const b = document.createElement("div");
    b.className = "config-warning";
    b.innerHTML = "⚠️ Konfigurasi Firebase belum diisi. Buka <b>js/firebase-config.js</b> lalu isi sesuai Firebase Console.";
    document.body.prepend(b);
  });
}

export const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
export const auth = getAuth(app);
export {
  ref, onValue, get, set, update, remove, push, serverTimestamp, increment, onDisconnect, runTransaction,
  signInAnonymously, signInWithEmailAndPassword, signOut, onAuthStateChanged
};

// ---- Detak operator & sambung ulang otomatis ----
// Di HP, sambungan internet kadang "mati diam-diam" (mis. setelah layar redup atau WiFi berpindah):
// tampak tersambung tetapi data baru tidak datang, sehingga tampilan tertahan di layar lama.
// Operator mengirim detak setiap 4 detik (meta/detak). Bila HP/layar tidak menerima detak > 10 detik,
// sambungan diputus lalu disambung ulang sehingga data terbaru langsung masuk.
export function pantauDetak(code, onUlang) {
  let terakhir = performance.now(), pernah = false, ulangTerakhir = 0, gagalBeruntun = 0;
  const unsub = onValue(ref(db, `rooms/${code}/meta/detak`), (s) => {
    if (s.val() == null) return;
    terakhir = performance.now(); pernah = true; gagalBeruntun = 0;
  });
  const sambungUlang = (alasan) => {
    ulangTerakhir = performance.now(); gagalBeruntun++;
    console.warn("Sambung ulang:", alasan);
    if (onUlang) onUlang();
    try { goOffline(db); } catch (e) {}
    setTimeout(() => { try { goOnline(db); } catch (e) {} }, 300);
  };
  const cek = (segera) => {
    if (document.hidden || !pernah) return;
    const diam = performance.now() - terakhir, jeda = performance.now() - ulangTerakhir;
    const batas = gagalBeruntun >= 3 ? 60000 : 15000;          // operator mungkin memang tutup: jangan terlalu sering
    if (diam > (segera ? 6000 : 10000) && jeda > (segera ? 3000 : batas)) sambungUlang(`tanpa detak ${Math.round(diam / 1000)} dtk`);
  };
  const iv = setInterval(() => cek(false), 2000);
  const vis = () => { if (!document.hidden) setTimeout(() => cek(true), 1500); };
  document.addEventListener("visibilitychange", vis);
  return () => { unsub(); clearInterval(iv); document.removeEventListener("visibilitychange", vis); };
}

// ---- Versi aplikasi ----
// GitHub Pages menyimpan cache halaman ±10 menit, sehingga sebagian HP bisa masih memakai versi lama
// setelah pembaruan. Setiap halaman memeriksa versi.json; bila ada versi baru, halaman dimuat ulang
// (peserta & layar otomatis saat tidak sedang ada soal, operator lewat tombol).
export const APP_VERSI = "20261129213035";
export async function versiTerbaru() {
  try {
    const r = await fetch(new URL("../versi.json", import.meta.url).href + "?t=" + Date.now(), { cache: "no-store" });
    const j = await r.json();
    return j && j.v ? String(j.v) : null;
  } catch (e) { return null; }
}
export function muatUlangVersi(v) {
  window.__muatUlangVersi = true;   // bukan pelanggaran "keluar halaman"
  try { sessionStorage.setItem("cc_coba_versi", v); } catch (e) {}
  const u = new URL(location.href);
  u.searchParams.set("_v", v);
  location.replace(u.href);
}
// aman(): boleh dimuat ulang sekarang? otomatis: true = muat ulang sendiri, false = tampilkan tombol saja
export function pantauVersi(aman, otomatis = true) {
  let baru = null;
  const cek = async () => {
    const v = baru || await versiTerbaru();
    if (!v || v <= APP_VERSI) return;
    baru = v;
    // cegah muat ulang berulang bila server belum selesai memperbarui semua file
    if (otomatis && sessionStorage.getItem("cc_coba_versi") === v) otomatis = false;
    if (otomatis && aman()) { muatUlangVersi(v); return; }
    let b = document.getElementById("bannerVersi");
    if (!b) {
      b = document.createElement("div"); b.id = "bannerVersi";
      b.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#1d4ed8;color:#fff;padding:.5rem .8rem;font:600 14px/1.3 system-ui;display:flex;gap:.6rem;align-items:center;justify-content:center;flex-wrap:wrap";
      b.innerHTML = `<span>🔄 Versi aplikasi baru tersedia.${otomatis ? " Halaman akan dimuat ulang setelah soal ini selesai." : ""}</span><button style="background:#fff;color:#1d4ed8;border:0;border-radius:6px;padding:.3rem .7rem;font-weight:700">Muat ulang sekarang</button>`;
      b.querySelector("button").onclick = () => muatUlangVersi(v);
      document.body.appendChild(b);
    }
  };
  setTimeout(cek, 3000);
  setInterval(cek, 45000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) cek(); });
  setInterval(() => { if (otomatis && baru && aman()) muatUlangVersi(baru); }, 2000);
}
export const FASE_AKTIF = ["countdown", "open", "ready", "buzz", "answering", "judging", "pilihAmplop", "amplopDibuka"];

// ---- Jam server (agar timer semua perangkat sama) ----
// Perkiraan bawaan Firebase (.info/serverTimeOffset) hanya diukur sekali saat tersambung dan
// tidak memperhitungkan lama perjalanan sinyal, sehingga bisa meleset ratusan milidetik dan berbeda
// antar-HP. Karena itu jam disinkronkan sendiri: beberapa kali minta waktu server, ambil pengukuran
// dengan perjalanan sinyal tercepat (ralat ≤ setengah waktu bolak-balik), dan diulang berkala.
//
// PENGAMAN: (1) pengukuran dengan sinyal lambat (> 800 ms bolak-balik) dibuang; (2) hasil yang berbeda
// lebih dari 1,5 detik dari perkiraan Firebase dianggap tidak wajar dan diabaikan; (3) jam TIDAK PERNAH
// digeser saat soal sedang berjalan — perubahan ditahan sampai soal selesai, agar tombol buzzer tidak
// sempat menyala lalu kembali "TUNGGU".
let _offsetInfo = 0, _offsetSync = null, _rtt = null, _syncAt = 0, _syncJalan = false, _galat = null;
let _offsetAktif = null, _sedangSoal = () => false;
export function tahanJamSaat(fn) { _sedangSoal = fn; }
function offsetTarget() { return _offsetSync ?? _offsetInfo; }
function terapkanOffset() { if (_offsetAktif == null || !_sedangSoal()) _offsetAktif = offsetTarget(); }
onValue(ref(db, ".info/serverTimeOffset"), (s) => { _offsetInfo = s.val() || 0; terapkanOffset(); });
setInterval(terapkanOffset, 1000);
export const serverNow = () => Date.now() + (_offsetAktif ?? offsetTarget());
export const infoJam = () => ({ rtt: _rtt, tersinkron: _offsetSync != null, galat: _galat, selisih: _offsetSync != null ? Math.round(_offsetSync - _offsetInfo) : null });

async function ambilWaktuServer(uid, token) {
  const url = `${firebaseConfig.databaseURL.replace(/\/$/, "")}/jam/${uid}.json?auth=${encodeURIComponent(token)}`;
  const t0 = performance.now(), w0 = Date.now();
  const r = await fetch(url, { method: "PUT", body: JSON.stringify({ ".sv": "timestamp" }), cache: "no-store" });
  const rtt = performance.now() - t0;
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? "Rules belum di-Publish ulang" : "HTTP " + r.status);
  let v = await r.json();
  if (typeof v !== "number") v = await (await fetch(url, { cache: "no-store" })).json();
  if (typeof v !== "number") throw new Error("jam: bukan angka");
  return { rtt, offset: v - (w0 + rtt / 2) };
}
// Cadangan bila permintaan REST diblokir jaringan: tulis lewat SDK lalu baca nilainya dari server.
async function ambilWaktuServerSDK(uid) {
  const r = ref(db, `jam/${uid}`);
  const t0 = performance.now(), w0 = Date.now();
  await set(r, serverTimestamp());
  const rtt = performance.now() - t0;
  const v = (await get(r)).val();
  if (typeof v !== "number") throw new Error("jam: bukan angka");
  return { rtt, offset: v - (w0 + rtt / 2) };
}
let _pakaiSDK = false;
export async function sinkronJam(n = 6) {
  const u = auth.currentUser;
  if (!u || _syncJalan) return;
  _syncJalan = true;
  try {
    const token = await u.getIdToken();
    const hasil = [];
    let galat = null;
    for (let i = 0; i < n; i++) {
      try { hasil.push(_pakaiSDK ? await ambilWaktuServerSDK(u.uid) : await ambilWaktuServer(u.uid, token)); }
      catch (e) {
        galat = /Rules/.test(e.message) ? e.message : /permission/i.test(e.message || "") ? "Rules belum di-Publish ulang" : (e.message || String(e));
        if (!_pakaiSDK && !/Rules/.test(galat)) { _pakaiSDK = true; continue; }   // REST diblokir: coba lewat SDK
        if (!hasil.length && i >= 1) break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    const layak = hasil.filter((h) => h.rtt <= 800);
    _galat = layak.length ? null : hasil.length ? "sinyal terlalu lambat" : galat;
    if (layak.length) {
      const terbaik = layak.reduce((a, b) => (b.rtt < a.rtt ? b : a));
      if (Math.abs(terbaik.offset - _offsetInfo) > 1500) {
        _galat = "hasil ukur jam tidak wajar, memakai jam bawaan";   // jangan dipakai
      } else if (_rtt == null || terbaik.rtt <= _rtt * 1.5 || Date.now() - _syncAt > 300000) {
        // pakai hasil baru bila lebih akurat (atau hasil lama sudah > 5 menit)
        _offsetSync = terbaik.offset; _rtt = Math.round(terbaik.rtt); _syncAt = Date.now();
        terapkanOffset();
      }
      if (_rtt == null) _rtt = Math.round(terbaik.rtt);
    }
  } catch (e) { /* tetap memakai perkiraan bawaan Firebase */ }
  finally { _syncJalan = false; }
}
onAuthStateChanged(auth, (u) => { if (u) sinkronJam(); });
setInterval(() => { if (!document.hidden && !_sedangSoal()) sinkronJam(4); }, 45000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) sinkronJam(4); });
onValue(ref(db, ".info/connected"), (s) => { if (s.val() === true) setTimeout(() => sinkronJam(4), 500); });

// ---- Konstanta ----
export const SESI_NAMA = {
  1: "Sesi 1 · Soal Kelompok",
  2: "Sesi 2 · Adu Cepat",
  3: "Sesi 3 · Rebutan"
};
export const SESI_PENDEK = { 1: "Soal Kelompok", 2: "Adu Cepat", 3: "Rebutan" };
export const TEAM_COLORS = ["#e63946", "#1d8cf8", "#f4a100", "#7b2cbf"];
export const TEAM_IDS = ["t1", "t2", "t3", "t4"];
export const OPTIONS = ["A", "B", "C", "D"];

export const DEFAULT_SETTINGS = {
  s1Correct: 100,          // sesi 1 benar
  s1Time: 30,              // detik
  s1PerTeam: 5,            // sesi 1: jumlah soal di setiap amplop
  s2Points: "100,80,60,40",// sesi 2: benar ke-1, ke-2, ke-3, ke-4
  s2Time: 20,
  s3Correct: 100,          // sesi 3 benar
  s3Wrong: 50,             // sesi 3 salah (dikurangi)
  s3Delay: 3,              // jeda baca soal sebelum buzzer aktif
  s3BuzzTime: 15,          // waktu menekan buzzer
  s3AnswerTime: 10,        // waktu menjawab setelah menang buzzer
  hitungMundur: 3,         // hitung mundur 3-2-1 sebelum soal (0 = tanpa)
  musik: true,             // musik latar di layar proyektor
  musikVol: 35             // volume musik latar (0-100)
};

// Waktu soal/menjawab minimal 5 detik: angka 0 tidak boleh membuat soal langsung hangus
// atau jawaban sesi 3 langsung dianggap salah (minus poin).
export const WAKTU_MIN = 5;
export function settingsOf(room) {
  const st = Object.assign({}, DEFAULT_SETTINGS, (room && room.settings) || {});
  ["s1Time", "s2Time", "s3AnswerTime"].forEach((k) => { st[k] = Math.max(WAKTU_MIN, Number(st[k]) || 0); });
  return st;
}

// Sesi 3: waktu buzzer 0 = TANPA BATAS (buzzer terbuka sampai ada yang menekan atau operator menekan Tutup).
export const TANPA_BATAS_MS = 6 * 3600 * 1000;
export function buzzMs(st) {
  const v = st && st.s3BuzzTime != null ? Number(st.s3BuzzTime) : 15;
  return v > 0 ? v * 1000 : TANPA_BATAS_MS;
}
export function tanpaBatas(s, st) {
  return !!s && s.phase === "buzz" && buzzMs(st) === TANPA_BATAS_MS;
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

export function teamList(room) {
  const t = (room && room.teams) || {};
  return TEAM_IDS.filter((id) => t[id]).map((id, i) => ({ id, ...t[id], color: t[id].color || TEAM_COLORS[i] }));
}

// Peringkat bersama untuk skor sama: 100, 100, 80 -> 1, 1, 3
export function peringkat(room) {
  const r = sortedTeams(room), out = {};
  r.forEach((t, i) => { out[t.id] = i > 0 && (r[i - 1].score || 0) === (t.score || 0) ? out[r[i - 1].id] : i + 1; });
  return out;
}

export function sortedTeams(room) {
  return teamList(room).sort((a, b) => (b.score || 0) - (a.score || 0));
}

export function getParam(name) {
  return new URLSearchParams(location.search).get(name);
}

export async function ensureAnon() {
  if (auth.currentUser) return auth.currentUser;
  await new Promise((res) => {
    const un = onAuthStateChanged(auth, (u) => { un(); res(u); });
  });
  if (auth.currentUser) return auth.currentUser;
  const cred = await signInAnonymously(auth);
  return cred.user;
}

export const TIMER_PHASES = ["countdown", "open", "ready", "buzz", "answering"];
export const isPaused = (state) => !!(state && state.paused && TIMER_PHASES.includes(state.phase));

export function secondsLeft(state) {
  if (!state || !state.endsAt) return 0;
  if (isPaused(state)) return Math.max(0, (state.pausedLeft || 0) / 1000);
  return Math.max(0, (state.endsAt - serverNow()) / 1000);
}

// ---- Suara ----
const SOUND_FILES = { buzzer: "sounds/buzzer.mp3", benar: "sounds/true.mp3", salah: "sounds/wrong.mp3" };
const _audio = {};
export function preloadSounds() {
  for (const [k, src] of Object.entries(SOUND_FILES)) {
    const a = new Audio(src); a.preload = "auto"; _audio[k] = a;
  }
}
export function unlockSounds() {
  // dipanggil dari klik pengguna supaya browser mengizinkan audio
  for (const a of Object.values(_audio)) {
    a.muted = true;
    a.play().then(() => { a.pause(); a.currentTime = 0; a.muted = false; }).catch(() => { a.muted = false; });
  }
}
export function playSound(kind) {
  const a = _audio[kind];
  if (!a) return;
  try { a.pause(); a.currentTime = 0; a.play().catch(() => {}); } catch (e) {}
}

// Peserta & layar hanya boleh membaca bagian publik ruang lomba.
// Bagian opsional (status, amplop) yang ditolak aturan lama tidak menggagalkan masuk ruang.
export function watchPublicRoom(code, cb) {
  const room = {};
  const wajib = ["meta", "settings", "teams", "state", "current", "reveal"];
  const opsional = ["status", "amplop"];
  const loaded = new Set();
  const total = wajib.length + opsional.length;
  const cek = () => { if (loaded.size === total) cb(room); };
  const unsubs = [...wajib, ...opsional].map((p) => onValue(ref(db, `rooms/${code}/${p}`), (s) => {
    room[p] = s.val(); loaded.add(p); cek();
  }, (err) => {
    if (opsional.includes(p)) {
      console.warn(`Bagian "${p}" ditolak aturan database. Publish ulang database.rules.json.`, err);
      room[p] = null; room._aturanLama = true; loaded.add(p); cek();
    } else cb(null, err);
  }));
  return () => unsubs.forEach((u) => u());
}

// Pesan error yang jelas untuk peserta & layar
export function pesanGagal(err) {
  const c = String(err?.code || err?.message || err || "");
  if (/permission|PERMISSION_DENIED/i.test(c)) return "Akses ditolak oleh aturan database. Minta operator mem-Publish ulang Rules (database.rules.json) di Firebase.";
  if (/network|offline|unavailable/i.test(c)) return "Tidak ada koneksi internet. Periksa WiFi/data lalu coba lagi.";
  return "Gagal terhubung: " + c;
}

export function fmtScore(n) {
  return (n || 0).toLocaleString("id-ID");
}

// ---- Media soal (gambar / audio) ----
// Kolom media berisi nama file di folder media/gambar atau media/audio repo,
// atau link lengkap (https://...).
const EXT_GAMBAR = /\.(jpe?g|png|gif|webp|svg)(\?.*)?$/i;
const EXT_AUDIO = /\.(mp3|m4a|ogg|wav|aac)(\?.*)?$/i;
export function mediaJenis(m) {
  if (!m) return null;
  if (EXT_GAMBAR.test(m)) return "gambar";
  if (EXT_AUDIO.test(m)) return "audio";
  return null;
}
export function mediaUrl(m) {
  if (!m) return "";
  const s = String(m).trim();
  if (/^https?:\/\//i.test(s) || s.includes("/")) return s;
  const j = mediaJenis(s);
  return j ? `media/${j}/${encodeURIComponent(s)}` : s;
}

// ---- Teks Arab ----
// Potongan Arab dibungkus agar memakai font Arab, ukuran lebih besar, dan arah kanan-ke-kiri yang benar.
const AR = "\\u0600-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\uFB50-\\uFDFF\\uFE70-\\uFEFF";
const RE_ADA_ARAB = new RegExp(`[${AR}]`);
const RE_RUN_ARAB = new RegExp(`[${AR}](?:[${AR}\\s«»()\\[\\].!:\\-،؛؟]*[${AR}])?`, "g");
const RE_HURUF_ARAB = new RegExp(`[${AR}]`, "g");
export function adaArab(s) { return RE_ADA_ARAB.test(String(s ?? "")); }
export function dominanArab(s) {
  const t = String(s ?? "");
  const ar = (t.match(RE_HURUF_ARAB) || []).length;
  const lat = (t.match(/[A-Za-z]/g) || []).length;
  return ar > 0 && (lat <= 2 || ar >= lat * 6);
}
// Mengubah teks menjadi HTML aman (escape) dengan penanda Arab.
export function teks(s) {
  const t = String(s ?? "");
  if (!adaArab(t)) return esc(t);
  if (dominanArab(t)) return `<span class="arab-penuh" dir="rtl">${esc(t)}</span>`;
  let out = "", last = 0;
  t.replace(RE_RUN_ARAB, (m, i) => { out += esc(t.slice(last, i)) + `<span class="arab" dir="rtl">${esc(m)}</span>`; last = i + m.length; return m; });
  return out + esc(t.slice(last));
}

// Firebase bisa mengembalikan daftar sebagai array atau objek {0:..,1:..}; samakan jadi array.
export function daftar(x) { return Array.isArray(x) ? x.filter((v) => v != null) : Object.keys(x || {}).sort((a, b) => a - b).map((k) => x[k]); }

// Fase "efektif" menurut jam server. Semua perangkat membuka soal / buzzer pada detik yang sama
// (waktu sudah diketahui sebelumnya), tanpa menunggu sinyal dari operator yang tiba di tiap HP
// pada waktu berbeda-beda.
export function efektif(s, st) {
  if (!s || isPaused(s)) return s || {};
  const now = serverNow();
  if (s.phase === "countdown" && s.nextPhase && now >= s.endsAt) {
    const t = { ...s, phase: s.nextPhase, endsAt: s.endsAt + (s.nextDur || 0) * 1000, openedAt: s.endsAt };
    return efektif(t, st);
  }
  if (s.phase === "ready" && now >= s.endsAt) {
    return { ...s, phase: "buzz", endsAt: s.endsAt + buzzMs(st) };
  }
  return s;
}
