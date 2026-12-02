import {
  daftar, db, ref, onValue, set, update, serverTimestamp, increment, onDisconnect, ensureAnon, watchPublicRoom, pesanGagal,
  SESI_NAMA, OPTIONS, isPaused, efektif, serverNow, settingsOf, tanpaBatas, mediaJenis, mediaUrl, esc, teks, teamList, sortedTeams, peringkat, secondsLeft, getParam, fmtScore, infoJam, APP_VERSI, pantauVersi, FASE_AKTIF, tahanJamSaat, pantauDetak
} from "./common.js?v=20261202013316";

const $ = (id) => document.getElementById(id);
let code = null, uid = null, room = null, me = null, unwatch = null, stopDetak = null;
let myAns = {};            // qid -> pilihan yang sudah terkirim
let ansSub = null, ansQid = null;
let buzzResult = {};       // `${qid}|${buzzKey}` -> 'tercatat' | 'gagal'
let gagalBuzz = 0;          // berapa kali berturut-turut tekanan ditolak
const bukaLokal = {};       // `${qid}|${buzzKey}` -> performance.now() saat tombol menyala di HP ini
const reaksiSaya = {};      // `${qid}|${buzzKey}` -> waktu reaksi (ms)
const jedaLokal = {};       // kunci stopwatch -> total ms selama waktu dijeda (tidak dihitung)
let _tickTerakhir = performance.now();
// Semua catatan lokal (jawaban, tekanan buzzer, stopwatch) memakai kunci PENAYANGAN soal (runId), bukan id soal:
// setelah "Reset lomba" soal yang sama bisa tampil lagi dan tidak boleh mewarisi catatan lama.
const kunciTayang = (s) => (s && (s.runId || s.qid)) || "";
const tampilLokal = {};     // qid -> performance.now() saat soal & pilihan jawaban tampil di HP ini (sesi 2)
// Laptop (mouse/touchpad): tombol SPASI dipakai sebagai buzzer.
const LAPTOP = matchMedia("(hover: hover) and (pointer: fine)").matches;
const KUNCI_DINI = 500;     // ms: menekan saat masih TUNGGU -> tombol dikunci sebentar
let kunciSampai = 0, _kunciTimer = null;
const fmtDtk = (ms) => (ms / 1000).toFixed(2).replace(".", ",") + " dtk";
let renderSig = "";

const show = (v) => ["vMasuk", "vTim", "vSiap", "vMain"].forEach((id) => $(id).classList.toggle("hidden", id !== v));

$("kode").value = getParam("r") || localStorage.getItem("cc_kode") || "";
$("formKode").onsubmit = (e) => { e.preventDefault(); join($("kode").value.trim()); };
$("gantiKode").onclick = () => { if (unwatch) unwatch(); localStorage.removeItem("cc_kode"); code = null; show("vMasuk"); };
if ($("kode").value && (getParam("r") || localStorage.getItem("cc_tim_" + $("kode").value))) join($("kode").value);

async function join(c) {
  $("errKode").textContent = "";
  if (!/^\d{4,6}$/.test(c)) { $("errKode").textContent = "Kode ruang berupa angka."; return; }
  try { uid = (await ensureAnon()).uid; } catch (e) {
    $("errKode").textContent = "Gagal terhubung: " + (e.code || e.message); show("vMasuk"); return;
  }
  code = c;
  if (unwatch) unwatch();
  if (stopDetak) stopDetak();
  stopDetak = pantauDetak(c, () => { renderSig = ""; });
  unwatch = watchPublicRoom(c, (r, err) => {
    if (err || !r || !r.meta) {
      $("errKode").textContent = err ? pesanGagal(err) : "Ruang tidak ditemukan. Periksa kode."; show("vMasuk"); if (unwatch) unwatch(); return;
    }
    localStorage.setItem("cc_kode", c);
    room = r;
    me = localStorage.getItem("cc_tim_" + c);
    if (!me || room.teams?.[me]?.uid !== uid) {
      // cari apakah HP ini sudah tercatat di salah satu kelompok
      const found = teamList(room).find((t) => t.uid === uid);
      me = found ? found.id : null;
      if (me) localStorage.setItem("cc_tim_" + c, me);
    }
    if (!me) { renderPick(); show("vTim"); return; }
    if (!room.status?.[me]?.ready) { renderSiap(); show("vSiap"); return; }
    mulaiPantau();
    if (!$("modalPergi").classList.contains("hidden")) $("jmlPergi").textContent = room.status[me].pelanggaran || 1;
    show("vMain");
    subAnswer();
    render();
    laporSinyal(room.state);
  });
}

// Laporan ke operator: kualitas sinyal HP & apakah soal/buzzer tiba terlambat dari jadwal bukanya.
let _laporKunci = null, _laporRtt = null;
function laporSinyal(s) {
  if (!me || !code) return;
  const j = infoJam();
  const kunci = s?.qid ? `${s.runId}|${s.buzzKey}|${s.phase === "countdown" ? "cd" : s.phase}` : null;
  const data = {};
  if (kunci && kunci !== _laporKunci && ["countdown", "ready", "open"].includes(s.phase) && !isPaused(s)) {
    _laporKunci = kunci;
    const buka = s.phase === "countdown" ? s.endsAt + (s.nextPhase === "ready" ? (s.nextDur || 0) * 1000 : 0)
      : s.phase === "ready" ? s.endsAt : (typeof s.openedAt === "number" ? s.openedAt : null);
    if (buka) data.telat = Math.max(0, Math.round(serverNow() - buka));
  }
  const sid = `${j.rtt}|${j.tersinkron}|${j.galat}`;
  if (sid !== _laporRtt) { _laporRtt = sid; data.rtt = j.rtt; data.sinkron = j.tersinkron; data.galat = j.galat || null; }
  if (Object.keys(data).length) update(ref(db, `rooms/${code}/status/${me}/sinyal`), data).catch(() => {});
}
setInterval(() => { if (room?.state) laporSinyal(room.state); }, 5000);

function renderPick() {
  $("timPick").innerHTML = teamList(room).map((t) => `
    <button data-t="${t.id}" style="background:${t.color}" ${t.uid ? "disabled" : ""}>
      ${esc(t.name)}${t.uid ? " · sudah dipakai" : ""}</button>`).join("");
}
$("timPick").onclick = async (e) => {
  const t = e.target.closest("button")?.dataset.t;
  if (!t) return;
  try {
    await set(ref(db, `rooms/${code}/teams/${t}/uid`), uid);
    localStorage.setItem("cc_tim_" + code, t);
  } catch (ex) {
    alert("Kelompok ini sudah dipakai HP lain. Minta operator menekan 'Lepas HP' jika perlu.");
  }
};

// ---------- Tombol SIAP & pemantauan keluar halaman ----------
function renderSiap() {
  const t = room.teams[me];
  $("siapNama").textContent = t.name;
  $("siapHead").style.background = t.color;
}
$("btnSiap").onclick = async () => {
  // laptop: layar penuh agar tidak ada yang tidak sengaja berpindah tab (Esc untuk keluar)
  if (LAPTOP && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  $("btnSiap").disabled = true;
  try {
    await update(ref(db, `rooms/${code}/status/${me}`), { ready: true, readyAt: serverTimestamp(), away: false, online: true, versi: APP_VERSI });
  } catch (ex) { alert("Gagal: " + (ex.code || ex.message)); }
  $("btnSiap").disabled = false;
};
$("gantiTim").onclick = async () => {
  // lepaskan kelompok ini agar bisa memilih kelompok lain (hanya sebelum siap)
  try { await set(ref(db, `rooms/${code}/teams/${me}/uid`), null); } catch (ex) {
    alert("Minta operator menekan 'Lepas HP' untuk kelompok ini.");
  }
  localStorage.removeItem("cc_tim_" + code); me = null;
};

let pantauAktif = false, pergiSekarang = false, blurTimer = null, putusSub = null;
function mulaiPantau() {
  if (pantauAktif) return;
  pantauAktif = true;
  document.addEventListener("visibilitychange", () => { if (document.hidden) pergi(); else kembali(); });
  window.addEventListener("pagehide", pergi);
  // laptop: pindah ke jendela/aplikasi lain tanpa menyembunyikan tab
  window.addEventListener("blur", () => {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => { if (!document.hasFocus()) pergi(); }, 1500);
  });
  window.addEventListener("focus", () => { clearTimeout(blurTimer); if (!document.hidden) kembali(); });
  // tanda terhubung / terputus
  putusSub = onValue(ref(db, ".info/connected"), (s) => {
    if (s.val() !== true || !me) return;
    const r = ref(db, `rooms/${code}/status/${me}`);
    onDisconnect(r).update({ online: false });
    // halaman terbuka & terlihat (termasuk setelah refresh / tersambung lagi): hapus status "keluar"
    update(r, { online: true, ready: true, versi: APP_VERSI, ...(document.hidden ? {} : { away: false }) }).catch(() => {});
  });
  if (!document.hidden) update(statusRef(), { ready: true, away: false }).catch(() => {});
}
function statusRef() { return ref(db, `rooms/${code}/status/${me}`); }
function pergi() {
  if (window.__muatUlangVersi) return;
  if (pergiSekarang || !me || !room?.status?.[me]?.ready) return;
  pergiSekarang = true;
  update(statusRef(), { ready: true, away: true, awayAt: serverTimestamp(), pelanggaran: increment(1) }).catch(() => {});
}
function kembali() {
  if (!pergiSekarang) return;
  pergiSekarang = false;
  update(statusRef(), { ready: true, away: false, backAt: serverTimestamp() }).catch(() => {});
  $("jmlPergi").textContent = room?.status?.[me]?.pelanggaran || 1;
  $("modalPergi").classList.remove("hidden");
  navigator.vibrate?.([200, 100, 200]);
}
$("tutupPergi").onclick = () => $("modalPergi").classList.add("hidden");

function subAnswer() {
  const qid = room.state?.qid, tk = kunciTayang(room.state);
  if (tk === ansQid) return;
  if (ansSub) ansSub();
  ansQid = tk; ansSub = null;
  if (!qid) return;
  ansSub = onValue(ref(db, `rooms/${code}/answers/${qid}/${me}`), (s) => {
    if (s.exists()) { const v = s.val(); myAns[tk] = v.choice ?? v.text; render(); }
  }, () => {});
}

// ---------- Render ----------
function render() {
  try { renderInti(); }
  catch (e) { renderSig = ""; console.error("render", e); }   // jangan tertahan di tampilan lama: coba lagi di detik berikutnya
}
function renderInti() {
  if (!room || !me) return;
  const s = efektif(room.state || {}, settingsOf(room)), c = room.current, t = room.teams[me];
  faseTampil = s.phase;
  jadwalkanBuka(s);
  const ranks = sortedTeams(room);
  const pk = peringkat(room);
  const pos = pk[me];
  $("head").style.background = t.color || "var(--hijau)";
  $("hNama").textContent = t.name;
  $("hSesi").textContent = `${SESI_NAMA[s.session || 1]} · peringkat ${pos}`;
  $("hSkor").textContent = fmtScore(t.score);

  const qid = s.qid, tk = kunciTayang(s);
  const sudah = qid && myAns[tk];
  const bkey = `${tk}|${s.buzzKey}`;
  const sig = JSON.stringify([room.amplop?.list, room.amplop?.urutan, s.chooser, isPaused(s), s.phase, s.session, qid, c?.qid, s.phase === "buzz" ? "" : s.msg, s.turnTeam, s.answeringTeam, s.buzzKey, s.locked?.[me], sudah, buzzResult[bkey], performance.now() < kunciSampai, LAPTOP && !document.hasFocus(), s.reaksi, room.reveal?.key, ranks.map((x) => x.score)]);
  if (sig === renderSig) return;
  renderSig = sig;

  let h = "";
  const mj = mediaJenis(c?.media);
  const soalBox = c ? `<div class="hp-soal"><div class="small muted">Soal no. ${c.number}</div><div class="teks-soal">${teks(c.soal)}</div>
    ${mj === "gambar" ? `<img src="${esc(mediaUrl(c.media))}" alt="" class="hp-gambar">` : mj === "audio" ? `<div class="small" style="margin-top:.5rem;color:var(--hijau)">🔊 Dengarkan audio soal di layar</div>` : ""}</div>` : "";
  const lisan = c?.tipe === "lisan";
  const tanpaOpsi = !!c && !c.a && !c.b && !c.c && !c.d;            // pengaman: soal tanpa opsi bukan PG
  const isian = c?.tipe === "isian" || lisan || tanpaOpsi;   // isian & lisan: kunci berupa teks
  const opsiPG = (enabled, ringkas = false) => `<div class="hp-opsi${ringkas ? " ringkas" : ""}">${OPTIONS.map((o) => `
      <button data-o="${o}" ${enabled ? "" : "disabled"} class="${sudah === o ? "dipilih" : ""}"><b>${o}</b><span class="isi-opsi">${teks(c[o.toLowerCase()])}</span></button>`).join("")}</div>`;
  // Soal isian: kolom ketik; pilihan ganda: tombol A-D
  const opsi = (enabled, ringkas = false) => lisan
    ? (enabled ? (s.session === 2
        ? `<button class="buzz-btn" id="jawabLisan">SAYA<br>JAWAB</button><div class="center muted">Tekan secepatnya, lalu ucapkan jawaban saat dipanggil juri</div>`
        : msg("🗣️", "Ucapkan jawaban Anda kepada juri")) : "")
    : isian
    ? (enabled ? `<form class="hp-isian" id="fIsian"><input id="isianTxt" dir="auto" lang="ar" maxlength="200" autocomplete="off" placeholder="Ketik jawaban..."><button class="btn besar">Kirim jawaban</button></form>` : "")
    : opsiPG(enabled, ringkas);
  const msg = (ico, text, sub = "") => `<div class="hp-msg"><span class="big">${ico}</span>${text}${sub ? `<div class="small muted" style="font-weight:500;margin-top:.4rem">${sub}</div>` : ""}</div>`;
  const nm = (id) => esc(room.teams[id]?.name || "");

  const A = room.amplop;
  const gridAmplop = (bisa) => `<div class="hp-amplop">${Object.entries(A?.list || {}).sort((x, y) => x[1].nomor - y[1].nomor).map(([id, a]) => {
    const t = a.team ? room.teams[a.team] : null;
    return `<button data-amp="${id}" ${bisa && !a.team ? "" : "disabled"} style="${t ? `background:${t.color};color:#fff;border-color:${t.color}` : ""}">📩<b>${a.nomor}</b>${t ? `<small>${esc(t.name)}</small>` : ""}</button>`;
  }).join("")}</div>`;
  if (s.phase === "undian") {
    const ke = daftar(A?.urutan).indexOf(me) + 1;
    h = msg("🎲", `Urutan memilih amplop: ke-${ke}`, daftar(A?.urutan).map((t, i) => `${i + 1}. ${nm(t)}`).join(" · "));
  } else if (s.phase === "pilihAmplop") {
    h = s.chooser === me
      ? (A?.pilih?.[me] ? msg("📩", "Pilihan terkirim", "Menunggu amplop dibuka...") : msg("👉", "Giliran Anda memilih amplop!", "Ketuk salah satu nomor amplop") + gridAmplop(true))
      : msg("⏳", `${nm(s.chooser)} sedang memilih amplop`) + gridAmplop(false);
  } else if (s.phase === "amplopDibuka") {
    const no = A?.list?.[s.amplopBaru]?.nomor;
    h = s.chooser === me ? msg("📩", `Anda mendapat Amplop ${no}`, "Bersiap menjawab soal-soal di dalamnya!") : msg("📩", `${nm(s.chooser)} mendapat Amplop ${no}`);
  } else if (s.phase === "intro") {
    h = msg("🎬", SESI_NAMA[s.session || 1], "Simak pembukaan sesi di layar");
  } else if (s.phase === "recap") {
    h = msg("📊", `Rekap ${SESI_NAMA[s.recapSesi || s.session || 1]}`, `Anda peringkat ${pos} · skor ${fmtScore(t.score)}`);
  } else if (s.phase === "countdown") {
    h = `<div class="center muted">Soal no. ${c?.number || ""} segera tampil</div><div class="hp-hitung" id="hpHitung"></div>`;
  } else if (s.phase === "idle" || !s.phase) {
    h = msg("⏳", "Menunggu soal berikutnya", SESI_NAMA[s.session || 1]);
  } else if (s.phase === "final") {
    h = msg(pos === 1 ? "🏆" : "🎖️", `Peringkat ${pos}`, `Skor akhir ${fmtScore(t.score)}`) +
      `<div class="card">${ranks.map((x) => `<div class="row between"><span>${pk[x.id]}. ${esc(x.name)}</span><b>${fmtScore(x.score)}</b></div>`).join("")}</div>`;
  } else if (!c) {
    h = msg("⏳", "Menunggu soal...");
  } else if (s.phase === "open" && s.session === 1) {
    if (s.turnTeam === me && lisan) h = msg("🙋", "Giliran Anda!") + soalBox + opsi(true);
    else if (s.turnTeam === me) h = sudah ? soalBox + msg("📨", `Jawaban terkirim: ${teks(sudah)}`, "Menunggu hasil...") : soalBox + opsi(true);
    else h = msg("👀", `Giliran ${nm(s.turnTeam)}`, isian ? "Simak jawaban kelompok yang mendapat giliran" : "Pilihan jawaban hanya bisa dipilih kelompok yang mendapat giliran") + soalBox + opsi(false);
  } else if (s.phase === "open" && s.session === 2) {
    if (!sudah && tampilLokal[tk] == null) tampilLokal[tk] = performance.now();   // stopwatch kecepatan menjawab mulai
    h = soalBox + (sudah ? (sudah === "(lisan)" ? msg("✋", "Urutan Anda tercatat", "Ucapkan jawaban saat dipanggil juri") : msg("📨", `Jawaban terkirim: ${teks(sudah)}`, "Menunggu kelompok lain...")) : opsi(true));
  } else if (s.phase === "ready") {
    if (!buzzResult[bkey]) delete bukaLokal[bkey];   // stopwatch reaksi baru mulai saat tombol benar-benar menyala
    h = soalBox + opsi(false, true) + `<button class="buzz-btn tunggu" id="buzzTunggu" aria-disabled="true">TUNGGU</button>` +
      (s.locked?.[me] ? msg("🔒", "Kelompok Anda sudah menjawab salah")
        : performance.now() < kunciSampai ? pesanDini()
        : `<div class="center muted">Buzzer segera dibuka...${LAPTOP ? `<div class="small">Siapkan jari di tombol <span class="kbd">SPASI</span></div>` : ""}</div>`) + pesanFokus();
  } else if (s.phase === "buzz") {
    const lk = s.locked?.[me];
    const tercatat = buzzResult[bkey] === "tercatat" || buzzResult[bkey] === "mengirim", gagal = buzzResult[bkey] === "gagal";
    if (!lk && !tercatat && bukaLokal[bkey] == null) bukaLokal[bkey] = performance.now();   // stopwatch reaksi mulai
    h = soalBox + opsi(false, true) + `<button class="buzz-btn" id="buzz" ${lk || tercatat ? "disabled" : ""}>${tercatat ? "✔" : "ANGKAT<br>TANGAN"}</button>` +
      (lk ? msg("🔒", "Kelompok Anda sudah menjawab salah")
        : buzzResult[bkey] === "tercatat" ? `<div class="center" style="font-weight:700">⏱ Tekanan tercatat · reaksi ${fmtDtk(reaksiSaya[bkey])}<div class="small muted" style="font-weight:500">Menunggu hasil adu cepat...</div></div>`
        : buzzResult[bkey] === "mengirim" ? `<div class="center muted">Mengirim tekanan...</div>`
        : gagal ? `<div class="center" style="color:var(--merah);font-weight:700">Tekanan belum tercatat — tekan lagi!${gagalBuzz >= 2 ? `<div class="small" style="font-weight:500">Jika terus terjadi: minta operator Publish ulang Rules database, dan periksa koneksi.</div>` : ""}</div>`
        : performance.now() < kunciSampai ? pesanDini()
        : LAPTOP ? `<div class="center muted">Tekan <span class="kbd">SPASI</span> atau klik tombol</div>` : "") + (lk || tercatat ? "" : pesanFokus());
  } else if (s.phase === "answering") {
    if (s.answeringTeam === me && lisan) h = msg("🙋", "Anda tercepat!", "Ucapkan jawaban Anda kepada juri sekarang") + soalBox;
    else if (s.answeringTeam === me) h = msg("🙋", isian ? "Anda tercepat! Jawab:" : "Anda tercepat! Pilih jawaban:", isian ? "Ketik jawaban, atau jawab lisan kepada juri" : "") + soalBox + (sudah ? msg("📨", `Jawaban terkirim: ${teks(sudah)}`) : opsi(true));
    else {
      const rk = s.reaksi || {};
      const rinci = rk[me] != null && rk[s.answeringTeam] != null
        ? `Reaksi ${nm(s.answeringTeam)} ${fmtDtk(rk[s.answeringTeam])} · Anda ${fmtDtk(rk[me])}. Simak jawabannya!` : "Simak jawabannya!";
      h = msg("👀", `${nm(s.answeringTeam)} lebih cepat &amp; sedang menjawab`, rinci) + soalBox + opsi(false);
    }
  } else if (s.phase === "judging") {
    h = soalBox + (sudah && sudah !== "(lisan)" ? msg("📨", `Jawaban terkirim: ${teks(sudah)}`, "Juri sedang menilai...") : msg("⚖️", "Juri sedang menilai..."));
  } else if (s.phase === "reveal") {
    const r = room.reveal?.results?.[me];
    const key = room.reveal?.key;
    let hasil;
    if (r && r.choice) hasil = r.correct
      ? msg("✅", `Benar! +${r.points}`, r.rank ? `Urutan benar ke-${r.rank}` : "")
      : msg("❌", r.points < 0 ? `Salah (${r.points})` : "Salah", r.choice === "(lisan)" ? "" : `Jawaban Anda: ${teks(r.choice)}`);
    else if (s.session === 1 && s.turnTeam !== me) hasil = msg("📋", `Jawaban benar: ${key}`, esc(s.msg || ""));
    else hasil = msg("⌛", "Tidak menjawab", s.session === 3 ? "" : "Waktu habis");
    // soal tetap ditampilkan saat hasil diumumkan, agar kelompok yang tidak mendapat giliran
    // (atau yang HP-nya sedikit terlambat) tetap bisa membaca soalnya walau giliran menjawab sangat cepat
    h = hasil + `<div class="center"><span class="pill">Kunci: ${isian ? teks(key) : `${key} · ${teks(c[String(key).toLowerCase()] || "")}`}</span></div>` + soalBox;
  }
  const ketik = $("isianTxt")?.value || "";
  if (room._aturanLama) h = `<div class="jeda-banner" style="background:#fde2e4;color:var(--merah)">⚠️ Aturan database belum diperbarui. Minta operator mem-Publish ulang Rules di Firebase.</div>` + h;
  if (isPaused(s)) h = `<div class="jeda-banner">⏸ Waktu dijeda oleh juri</div><div class="dijeda">${h}</div>`;
  $("body").innerHTML = h;
  if ($("isianTxt")) { $("isianTxt").value = ketik; }
  tick();
}

// Kirim jawaban. Sesi 2 menyertakan "waktu" = lama menjawab diukur stopwatch HP sendiri sejak soal
// tampil di HP ini, sehingga peringkat tidak dipengaruhi jam HP yang meleset atau sinyal yang lambat.
// Bila ditolak karena jam HP sedikit lebih cepat dari server, dikirim ulang sebentar.
async function kirimJawaban(qid, isi) {
  const st0 = room.state || {};
  const data = { ...isi, ts: serverTimestamp() };
  const tk = kunciTayang(st0);
  if (st0.session === 2 && tampilLokal[tk] != null) data.waktu = Math.max(0, Math.round(performance.now() - tampilLokal[tk] - (jedaLokal[tk] || 0)));
  const mulai = Date.now();
  while (true) {
    try { await set(ref(db, `rooms/${code}/answers/${qid}/${me}`), data); return true; }
    catch (ex) {
      const st = room.state || {};
      if (st.qid !== qid || !["countdown", "open", "answering"].includes(st.phase) || st.paused || Date.now() - mulai > 3000) return false;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

$("body").addEventListener("submit", async (e) => {
  if (e.target.id !== "fIsian") return;
  e.preventDefault();
  const text = $("isianTxt").value.trim().slice(0, 200);
  if (!text) { $("isianTxt").focus(); return; }
  const qid = room.state?.qid;
  e.target.querySelectorAll("input,button").forEach((x) => x.disabled = true);
  const tk = kunciTayang(room.state);
  if (await kirimJawaban(qid, { text })) { myAns[tk] = text; navigator.vibrate?.(60); }
  else alert("Jawaban tidak diterima (waktu habis, waktu sedang dijeda, atau bukan giliran).");
  renderSig = ""; render();
});

$("body").addEventListener("click", async (e) => {
  const btn = e.target.closest("button");
  if (!btn || btn.disabled) return;
  const s = efektif(room.state || {}, settingsOf(room));
  if (btn.dataset.amp) {
    document.querySelectorAll(".hp-amplop button").forEach((b) => b.disabled = true);
    try { await set(ref(db, `rooms/${code}/amplop/pilih/${me}`), btn.dataset.amp); navigator.vibrate?.(80); }
    catch (ex) { alert("Amplop tidak bisa dipilih (mungkin sudah diambil). Pilih amplop lain."); }
    renderSig = ""; render(); return;
  }
  if (btn.id === "jawabLisan") {
    btn.disabled = true;
    if (await kirimJawaban(s.qid, { text: "(lisan)" })) { myAns[kunciTayang(s)] = "(lisan)"; navigator.vibrate?.([80, 40, 80]); }
    else alert("Tidak tercatat (waktu habis).");
    renderSig = ""; render(); return;
  }
  if (btn.dataset.o) {
    const choice = btn.dataset.o, qid = s.qid;
    document.querySelectorAll(".hp-opsi button").forEach((b) => b.disabled = true);
    btn.classList.add("dipilih");
    if (await kirimJawaban(qid, { choice })) { myAns[kunciTayang(s)] = choice; navigator.vibrate?.(60); }
    else alert("Jawaban tidak diterima (waktu habis, waktu sedang dijeda, atau bukan giliran).");
    renderSig = ""; render();
  }
  if (btn.id === "buzz") tekanBuzz(btn);
});

// Buzzer bereaksi saat jari MENYENTUH layar (pointerdown), bukan saat jari diangkat (click):
// lebih cepat, dan tidak hilang walau tampilan sempat diperbarui di tengah ketukan.
$("body").addEventListener("pointerdown", (e) => {
  if (e.target.closest("#buzzTunggu")) { e.preventDefault(); tekanDini(); return; }
  const btn = e.target.closest("#buzz");
  if (btn && !btn.disabled) { e.preventDefault(); tekanBuzz(btn, e.timeStamp); }
});

// Laptop: tombol SPASI = ANGKAT TANGAN (sesi 3).
// - Hanya tekanan baru yang dihitung: tombol yang ditahan sejak sebelum buzzer menyala
//   (dan ulang-otomatis keyboard) diabaikan, jadi peserta harus melepas lalu menekan lagi.
// - Menekan saat masih TUNGGU = tombol dikunci sebentar (KUNCI_DINI), agar tidak ada yang
//   menang dengan menekan berulang-ulang sebelum buzzer menyala.
// - Spasi tidak pernah "mengklik" tombol lain yang sedang terfokus (amplop, opsi, dsb.).
const bukanKetik = (t) => !(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable));
const spasi = (e) => e.code === "Space" || e.key === " ";
window.addEventListener("keydown", (e) => {
  if (!spasi(e) || !bukanKetik(e.target) || !me || !room?.state) return;
  e.preventDefault();
  if (e.repeat || !$("modalPergi").classList.contains("hidden")) return;
  const s = efektif(room.state, settingsOf(room));
  if (s.session !== 3 && !["ready", "buzz"].includes(s.phase)) return;
  if (s.phase === "ready" || s.phase === "countdown") { tekanDini(); return; }
  if (s.phase !== "buzz" || isPaused(s)) return;
  const btn = $("buzz");
  if (!btn) { tekanDini(); return; }   // tombol belum sempat menyala di layar ini: masih terhitung terlalu cepat
  if (!btn.disabled) tekanBuzz(btn, e.timeStamp);
}, true);
window.addEventListener("keyup", (e) => { if (spasi(e) && bukanKetik(e.target)) e.preventDefault(); }, true);

function tekanDini() {
  const s = efektif(room?.state || {}, settingsOf(room || {}));
  if (s.locked?.[me] || isPaused(s)) return;
  kunciSampai = performance.now() + KUNCI_DINI;
  clearTimeout(_kunciTimer);
  _kunciTimer = setTimeout(() => { renderSig = ""; render(); }, KUNCI_DINI + 20);
  renderSig = ""; render();
}
function pesanDini() {
  return `<div class="center" style="color:var(--merah);font-weight:700">Terlalu cepat! Tunggu tombol menyala<div class="small" style="font-weight:500">Tombol dikunci ${(KUNCI_DINI / 1000).toString().replace(".", ",")} detik</div></div>`;
}
// Di laptop, tombol keyboard hanya terbaca jika jendela/tab lomba sedang aktif
function pesanFokus() {
  return LAPTOP && !document.hasFocus() ? `<div class="fokus-banner">🖱️ Klik di layar ini dulu agar tombol SPASI aktif</div>` : "";
}
window.addEventListener("focus", () => { renderSig = ""; render(); });
window.addEventListener("blur", () => { renderSig = ""; render(); });
// Waktu kejadian (event.timeStamp) memakai jam yang sama dengan performance.now(); jika peramban
// memberi nilai aneh, pakai waktu saat ini.
const waktuTekan = (t) => (typeof t === "number" && t > 0 && t <= performance.now() + 5 ? t : performance.now());

async function tekanBuzz(btn, tEvent) {
  const s = efektif(room.state || {}, settingsOf(room));
  if (s.phase !== "buzz" || s.locked?.[me]) return;
  const kunci = `${kunciTayang(s)}|${s.buzzKey}`;
  if (buzzResult[kunci] === "mengirim" || buzzResult[kunci] === "tercatat") return;
  const t = waktuTekan(tEvent);
  if (t < kunciSampai) return;                                    // masih terkunci karena menekan terlalu cepat
  if (bukaLokal[kunci] == null || t < bukaLokal[kunci]) { tekanDini(); return; }   // ditekan sebelum tombol menyala di layar ini
  const key = kunci, mulai = Date.now();
  // waktu reaksi diukur SEKALI saat jari/tombol menekan (waktu kejadian aslinya); dikirim ulang pun angkanya tetap sama
  const reaksi = reaksiSaya[key] ?? Math.max(0, Math.round(t - bukaLokal[key] - (jedaLokal[key] || 0)));
  reaksiSaya[key] = reaksi;
  btn.disabled = true; btn.innerHTML = "…"; buzzResult[key] = "mengirim";
  navigator.vibrate?.(60);
  let hasil = "gagal";
  while (true) {
    try {
      await set(ref(db, `rooms/${code}/buzz/${s.qid}/${s.buzzKey}/${me}`), { reaksi, ts: serverTimestamp() });
      hasil = "tercatat"; break;
    } catch (ex) {
      // ditolak bisa karena jam HP sedikit lebih cepat dari server: kirim ulang sebentar
      const st = room.state || {};
      if (st.qid !== s.qid || st.runId !== s.runId || st.buzzKey !== s.buzzKey || st.phase === "answering" || Date.now() - mulai > 3000) break;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  if (hasil === "gagal") { gagalBuzz++; delete reaksiSaya[key]; } else gagalBuzz = 0;
  buzzResult[key] = hasil;
  renderSig = ""; render();
}

let faseTampil = null;
function tick() {
  if (!room?.state) return;
  const s = efektif(room.state, settingsOf(room));
  const kini = performance.now(), dt = kini - _tickTerakhir; _tickTerakhir = kini;
  if (isPaused(s) && s.qid) {   // stopwatch berhenti selama waktu dijeda
    const tk = kunciTayang(s);
    if (s.phase === "open") jedaLokal[tk] = (jedaLokal[tk] || 0) + dt;
    if (s.phase === "buzz") { const k = `${tk}|${s.buzzKey}`; jedaLokal[k] = (jedaLokal[k] || 0) + dt; }
  }
  if (me && (s.phase !== faseTampil || renderSig === "")) { renderSig = ""; render(); }   // buka soal/buzzer tepat waktu
  const aktif = ["open", "ready", "buzz", "answering"].includes(s.phase);
  if (s.phase === "countdown" && $("hpHitung")) $("hpHitung").textContent = isPaused(s) ? "⏸" : Math.max(1, Math.ceil(secondsLeft(s)));
  const sisa = tanpaBatas(s, settingsOf(room)) ? "∞" : Math.ceil(secondsLeft(s));
  $("timer").textContent = s.phase === "countdown" ? "" : aktif ? `${isPaused(s) ? "⏸" : "⏱"} ${sisa}` : "";
}
setInterval(tick, 150);

// Jaga layar HP tetap menyala selama lomba
async function keepAwake() { try { await navigator.wakeLock?.request("screen"); } catch (e) {} }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(); });
document.addEventListener("click", keepAwake, { once: true });
keepAwake();

// Peringatan koneksi terputus (jawaban tidak terkirim sampai tersambung lagi)
setTimeout(() => onValue(ref(db, ".info/connected"), (s) => {
  let b = document.getElementById("putusBanner");
  if (!b) { b = document.createElement("div"); b.id = "putusBanner"; b.className = "putus-banner hidden"; b.textContent = "📴 Koneksi internet terputus — jawaban belum bisa terkirim. Periksa WiFi/data."; document.body.appendChild(b); }
  b.classList.toggle("hidden", s.val() === true);
}), 3000);

// Jadwalkan render tepat pada milidetik soal/buzzer dibuka (lebih presisi daripada interval tick)
let _jadwal = null, _jadwalUntuk = null;
function jadwalkanBuka(s) {
  const target = ["countdown", "ready"].includes(s.phase) && !isPaused(s) ? s.endsAt : null;
  if (target === _jadwalUntuk) return;
  clearTimeout(_jadwal); _jadwalUntuk = target;
  if (target) _jadwal = setTimeout(() => { renderSig = ""; render(); }, Math.max(0, target - serverNow()) + 1);
}

// muat ulang otomatis ke versi terbaru, hanya saat tidak sedang ada soal/buzzer
pantauVersi(() => !room?.state || !FASE_AKTIF.includes(room.state.phase));
tahanJamSaat(() => ["countdown", "open", "ready", "buzz", "answering"].includes(room?.state?.phase));
