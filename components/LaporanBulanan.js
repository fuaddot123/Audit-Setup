import { useState, useEffect } from "react";
import { supabase } from "../lib/supabaseClient";
import { calcWeightedFromRecord, CATS, CONDITION_ITEMS, isLegacyChecklistRecord, listFailedItems, nowPeriode, periodeLabel, addMonthsToPeriod } from "../lib/sopConfig";
import { kesehatanStatusInfo, serviceStatusInfo, laptopStatusInfo } from "../lib/stokConfig";
import { INVENTARIS_CATEGORIES } from "./AuditInventaris";
import { bentukPerItem, statusKategori } from "../lib/format-ba";
import { normalizeAnalisis } from "./AnalisisToko";
import BranchMultiSelect from "./BranchMultiSelect";
import { sortBranches } from "../lib/branchOrder";
import { kpiItemsFor, calcKPI, totalKpiInfo } from "../lib/kpiConfig";

// ── Warna & style ──
const PURPLE = "2A1F52";
const GOLD = "F4B740";
const GREEN = "1A9E6E";
const AMBER = "B07212";
const RED = "A32020";
const GREY = "888888";
const WHITE = "FFFFFF";

function kondisiSOP(score) {
  if (score >= 90) return { lbl: "Sangat Baik", color: "1a9e6e" };
  if (score >= 80) return { lbl: "Baik", color: "2f9e46" };
  if (score >= 70) return { lbl: "Cukup", color: AMBER };
  return { lbl: "Perlu Perbaikan", color: RED };
}

// Definisi modul yang bisa multi-audit per bulan — dipakai buat deteksi & resolusi "audit mana yang dipakai"
const MODULE_DEFS = [
  { key: "sop", label: "SOP" },
  { key: "svc", label: "Service Ratio" },
  { key: "kes", label: "Kesehatan Stok" },
  { key: "keu", label: "Audit Keuangan" },
  { key: "inv", label: "Inventaris" },
];
function dateOfEntry(moduleKey, entry) {
  if (!entry) return null;
  return moduleKey === "keu" ? entry.audit_date : entry.data?.audit_date;
}
// Bandingin 2 record audit buat nentuin mana yang "lebih baru" — audit_date duluan,
// kalau sama baru fallback ke created_at. INI HARUS SAMA PERSIS sama tie-break di
// resolveEntry() (dipakai kartu skor bulan ini), biar grafik tren & kartu skor nggak
// pernah pilih audit yang beda pas 1 cabang ada >1 audit di tanggal yang sama.
function isNewerAudit(candidate, existing, dateOf) {
  if (!existing) return true;
  const dc = dateOf(candidate) || "";
  const de = dateOf(existing) || "";
  if (dc !== de) return dc > de;
  return (candidate.created_at || "") > (existing.created_at || "");
}
function groupByBranch(arr) {
  const map = {};
  (arr || []).forEach((r) => {
    if (!map[r.branch_id]) map[r.branch_id] = [];
    map[r.branch_id].push(r);
  });
  return map;
}
// Pilih entri yang dipakai buat 1 cabang+modul: pakai pilihan manual user kalau ada (multiAuditChoices),
// kalau nggak ada pilihan (atau cuma 1 entri), otomatis pakai yang audit_date-nya paling baru.
function resolveEntry(moduleKey, branchId, grouped, choices) {
  const entries = grouped[branchId];
  if (!entries || !entries.length) return null;
  if (entries.length === 1) return entries[0];
  const chosenId = choices[`${branchId}|${moduleKey}`];
  if (chosenId) {
    const match = entries.find((e) => String(e.id) === String(chosenId));
    if (match) return match;
  }
  return [...entries].sort((a, b) => (dateOfEntry(moduleKey, b) || "").localeCompare(dateOfEntry(moduleKey, a) || "") || (b.created_at || "").localeCompare(a.created_at || ""))[0];
}

// ── Kalkulasi Kepatuhan SOP gabungan (4 sumber) — sama persis formula di SopKepatuhan.js ──
const BASELINE = 150;
// Sama persis dengan pola threshold di components/sop/SopKepatuhan.js
function kategoriInfo(pct) {
  const v = pct * 100;
  if (v >= 90) return { lbl: "Sangat Baik", color: "1a9e6e" };
  if (v >= 80) return { lbl: "Baik", color: "2f9e46" };
  if (v >= 70) return { lbl: "Cukup", color: "b07212" };
  return { lbl: "Perlu Perbaikan", color: "a32020" };
}
function countSopTemuan(sopRecord) {
  if (!sopRecord) return 0;
  // listFailedItems() otomatis milih daftar kategori yang PAS (baru/lama), jadi audit lama
  // ikut kehitung bener (bukan salah nyasar/nol), bukan cuma di-skip.
  return listFailedItems(sopRecord.data).length;
}
function countStokTemuan(stokRecord) {
  if (!stokRecord || stokRecord.data?.tidak_visit) return 0;
  return Number(stokRecord.data?.temuan_count) || 0;
}
// Kategori Inventaris yang konsepnya tumpang tindih sama item 🔧 "Kondisi Aset/Fasilitas"
// di checklist SOP — dikecualikan di sini biar nggak ke-hitung dobel sama kondisiTemuan.
// Modul Inventaris aslinya TIDAK berubah.
const OVERLAP_INVENTARIS_CATS = ["Penerangan", "Furniture & Fixture", "Listrik & Utilitas"];
function countRusakNonOverlap(inventarisData) {
  if (!inventarisData) return 0;
  // statusKategori membaca kedua bentuk data: format lama (kunci = kategori) dan format September 2026
  // ke atas (kunci "Kategori|Item", kategori Rusak kalau ADA satu itemnya Rusak). Membaca
  // inventarisData[c] langsung selalu 0 untuk format baru, jadi temuan Inventaris nggak ikut terhitung.
  return INVENTARIS_CATEGORIES.filter((c) => !OVERLAP_INVENTARIS_CATS.includes(c) && statusKategori(inventarisData, c) === "Rusak").length;
}

function keuanganSisa(entry) {
  if (!entry || entry.tidak_visit) return null;
  if (entry.sisa_saldo !== null && entry.sisa_saldo !== undefined && entry.sisa_saldo !== "") {
    return parseFloat(entry.sisa_saldo) || 0;
  }
  return (parseFloat(entry.saldo_sebelumnya) || 0) + (parseFloat(entry.saldo_masuk) || 0) - (parseFloat(entry.pengeluaran) || 0);
}

// Sama persis dengan computeStatus di components/AuditKeuangan.js
function computeKeuStatus(entry, settings) {
  if (!entry) return null;
  const sb = parseFloat(entry.saldo_sebelumnya) || 0;
  const sm = parseFloat(entry.saldo_masuk) || 0;
  const pk = parseFloat(entry.pengeluaran) || 0;
  const total = sb + sm;
  const hasManualSisa = entry.sisa_saldo !== undefined && entry.sisa_saldo !== null && entry.sisa_saldo !== "";
  const sisa = hasManualSisa ? (parseFloat(entry.sisa_saldo) || 0) : total - pk;
  const posisi = total > 0 ? pk / total : 0;
  let indikator, tone;
  if (sisa < 0) { indikator = "Pengecekan"; tone = "bad"; }
  else if (posisi * 100 <= settings.terkendali) { indikator = "Terkendali"; tone = "good"; }
  else if (posisi * 100 <= settings.efisien) { indikator = "Efisien"; tone = "good"; }
  else if (posisi * 100 <= settings.monitoring) { indikator = "Monitoring"; tone = "warn"; }
  else { indikator = "Tindak Lanjut"; tone = "bad"; }
  return { sisa, posisi, indikator, tone };
}

// Load pptxgenjs langsung dari CDN (bukan lewat npm/webpack) — biar nggak
// kesandung masalah bundling "node:fs" yang sering muncul di Next.js.
function loadPptxGenJS() {
  return new Promise((resolve, reject) => {
    if (window.PptxGenJS) { resolve(window.PptxGenJS); return; }
    const existing = document.querySelector('script[data-lib="pptxgenjs"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(window.PptxGenJS));
      existing.addEventListener("error", () => reject(new Error("Gagal memuat pustaka pptxgenjs dari CDN.")));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/pptxgenjs@4.0.1/dist/pptxgen.bundle.js";
    script.async = true;
    script.dataset.lib = "pptxgenjs";
    script.onload = () => {
      if (window.PptxGenJS) resolve(window.PptxGenJS);
      else reject(new Error("pptxgenjs dimuat tapi tidak ditemukan di window."));
    };
    script.onerror = () => reject(new Error("Gagal memuat pustaka pptxgenjs dari CDN. Cek koneksi internet."));
    document.head.appendChild(script);
  });
}

// Konversi gambar eksternal ke data URL JPEG/PNG yang aman buat PowerPoint desktop
// (menghindari masalah format WebP, CORS/404, atau gambar rusak yang bikin XML slide korup).
async function toSafeDataUrl(url) {
  if (!url || typeof url !== "string") return null;
  if (url.startsWith("data:image/")) return url;
  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob || !blob.type.startsWith("image/")) return null;
    const objUrl = URL.createObjectURL(blob);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = "anonymous";
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = objUrl;
    });
    const w = img.naturalWidth || img.width || 800;
    const h = img.naturalHeight || img.height || 600;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(objUrl);
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return null;
  }
}

// ── Temuan Berulang: helper (permintaan atasan) ──
// Identitas 1 temuan: teks yang dinormalisasi (SOP: teks butir checklist; Inventaris: nama item
// yang berstatus Rusak). Dibandingkan antar audit untuk 1 cabang. Bulan yang nggak diaudit
// DILEWATI — pembandingnya selalu audit terakhir sebelumnya yang ada datanya.
// Hanya huruf & angka yang dipakai untuk mencocokkan: emoji (mis. ❌), simbol, dan tanda baca dibuang,
// jadi butir yang sama tetap dikenali walau penulisan simbolnya beda antar audit.
const normTemuan = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function auditValid(rec) { return !!rec && !rec.data?.tidak_visit; }

// Kumpulan temuan 1 audit (SOP + Inventaris). `has` = sumber mana yang datanya ada, supaya
// sumber yang nggak diaudit nggak dikira "tidak ada temuan" (yang bikin temuan palsu).
function temuanMapOf(sopRec, invRec) {
  const map = new Map();
  const has = { sop: auditValid(sopRec), inv: auditValid(invRec) };
  let perItem; // bentuk data Inventaris audit ini (undefined kalau Inventaris nggak diaudit)
  if (has.sop) {
    const notes = sopRec.data?.notes || {};
    listFailedItems(sopRec.data).forEach(({ key, text, catLabel }) => {
      map.set("sop|" + normTemuan(text), { src: "sop", text, cat: catLabel, note: notes[key] || "" });
    });
  }
  if (has.inv) {
    const cats = invRec.data?.categories || {};
    // Format Berita Acara September 2026 ke atas menyimpan Inventaris PER ITEM (kunci "Kategori|Item");
    // format lama per KATEGORI (kunci = nama kategori). Dua bentuk ini nggak bisa dicocokkan langsung.
    perItem = bentukPerItem(cats);
    Object.keys(cats).forEach((name) => {
      if (cats[name]?.status === "Rusak") {
        map.set("inv|" + normTemuan(name), { src: "inv", text: name.replace("|", " \u2013 "), cat: "Inventaris", note: cats[name].keterangan || "", perItem, catKey: "inv|" + normTemuan(name.split("|")[0]) });
      }
    });
  }
  return { map, has, perItem };
}

// Riwayat audit 1 cabang SEBELUM bulan ini, urut dari yang terbaru: [{ period, sop, inv }].
// Per bulan dipilih audit terbaru (audit_date). Bulan tanpa audit valid otomatis tidak ada di daftar.
function riwayatCabang(branchId, histSop, histInv) {
  const by = {};
  const add = (arr, field) => (arr || [])
    .filter((r) => String(r.branch_id) === String(branchId))
    .forEach((r) => {
      const o = by[r.period] || (by[r.period] = {});
      if (isNewerAudit(r, o[field], (x) => x.data?.audit_date)) o[field] = r;
    });
  add(histSop, "sop");
  add(histInv, "inv");
  return Object.keys(by).sort().reverse()
    .map((p) => ({ period: p, sop: by[p].sop, inv: by[p].inv }))
    .filter((e) => auditValid(e.sop) || auditValid(e.inv));
}

// Apakah audit `t` memuat temuan `v` (kunci k)? Kunci sama = ya. Khusus Inventaris yang bentuk datanya
// beda (kategori lama vs item baru, melintasi batas September 2026), dicocokkan di tingkat KATEGORI:
// kategori lama "Rusak" dianggap sama dengan item baru di kategori itu yang "Rusak".
function punyaTemuan(t, v, k) {
  if (t.map.has(k)) return true;
  if (v.src === "inv" && t.perItem !== undefined && t.perItem !== v.perItem) {
    for (const x of t.map.values()) if (x.src === "inv" && x.catKey === v.catKey) return true;
  }
  return false;
}

// Bandingkan temuan bulan ini (cur) dengan audit terakhir sebelumnya (riwayat[0]).
// berulang = ada di keduanya (streak = berapa audit berturut-turut sudah muncul, termasuk sekarang);
// baru = hanya sekarang; diperbaiki = hanya di audit sebelumnya. Cuma sumber yang datanya ada di
// KEDUA audit yang dibandingkan.
function analisisBerulang(cur, riwayat) {
  const prev = riwayat[0];
  if (!prev) {
    return { adaPembanding: false, prevPeriod: null, prevCount: 0, berulang: [], baru: [], diperbaiki: [], status: { lbl: "Belum ada pembanding", color: GREY } };
  }
  const prevT = temuanMapOf(prev.sop, prev.inv);
  const hist = riwayat.map((e) => temuanMapOf(e.sop, e.inv));
  const komparabel = (src) => cur.has[src] && prevT.has[src];
  const berulang = [], baru = [], diperbaiki = [];
  cur.map.forEach((v, k) => {
    if (!komparabel(v.src)) return;
    if (punyaTemuan(prevT, v, k)) {
      let streak = 2;
      for (let i = 1; i < hist.length; i++) {
        if (!hist[i].has[v.src]) continue; // sumber ini nggak diaudit di bulan itu: dilewati, bukan memutus streak
        if (punyaTemuan(hist[i], v, k)) streak++; else break;
      }
      berulang.push({ ...v, streak });
    } else baru.push(v);
  });
  let prevCount = 0;
  prevT.map.forEach((v, k) => {
    if (!komparabel(v.src)) return;
    prevCount += 1;
    if (!punyaTemuan(cur, v, k)) diperbaiki.push(v);
  });
  berulang.sort((a, b) => b.streak - a.streak || a.text.localeCompare(b.text));
  baru.sort((a, b) => a.text.localeCompare(b.text));
  let status;
  if (berulang.length > 0 && diperbaiki.length === 0) status = { lbl: "Tidak ada perubahan", color: RED };
  else if (berulang.length > 0) status = { lbl: "Sebagian belum berubah", color: AMBER };
  else if (prevCount > 0 && baru.length > 0) status = { lbl: "Diperbaiki, ada temuan baru", color: AMBER };
  else if (prevCount > 0) status = { lbl: "Semua sudah diperbaiki", color: GREEN };
  else if (baru.length > 0) status = { lbl: "Temuan baru", color: AMBER };
  else status = { lbl: "Tanpa temuan", color: GREEN };
  return { adaPembanding: true, prevPeriod: prev.period, prevCount, berulang, baru, diperbaiki, status };
}

export default function LaporanBulanan({ profile }) {
  const [period, setPeriod] = useState(nowPeriode());
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [pendingMultiAudit, setPendingMultiAudit] = useState([]); // [{branchId,branchName,moduleKey,moduleLabel,options:[{date,label}]}]
  const [multiAuditChoices, setMultiAuditChoices] = useState({}); // `${branchId}|${moduleKey}` -> audit_date terpilih
  const [showPicker, setShowPicker] = useState(false);
  const [allBranches, setAllBranches] = useState([]);
  const [selectedBranchIds, setSelectedBranchIds] = useState(null); // null = semua cabang

  useEffect(() => {
    supabase.from("branches").select("*").order("name").then(({ data }) => setAllBranches(sortBranches(data || [])));
  }, []);

  function addMonths(p, d) { return addMonthsToPeriod(p, d); }

  function changePeriod(delta) {
    setPeriod((p) => addMonths(p, delta));
    setShowPicker(false);
    setPendingMultiAudit([]);
    setMultiAuditChoices({});
    setDone(false);
    setError(null);
  }

  async function generate(choicesOverride) {
    const choices = choicesOverride || multiAuditChoices;
    setGenerating(true);
    setDone(false);
    setError(null);
    try {
      const prevPeriod = addMonths(period, -1);
      setProgress("Mengambil data\u2026");

      // 6 bulan terakhir (termasuk bulan yang lagi di-generate) — buat chart tren
      const trendPeriods = [];
      for (let i = 5; i >= 0; i--) trendPeriods.push(addMonths(period, -i));

      // Isolasi per-auditor mulai Agustus 2026 ke depan (Jan-Jul 2026 tetep gabungan semua
      // kayak biasa) — sama pola kayak modul lain. isoEq buat query yang di-pin ke 1 periode
      // spesifik (Cur/Prev); isoOr buat query tren (.in beberapa bulan sekaligus).
      const isolate = profile?.role === "auditor";
      const ISOLATION_START_PERIOD = "2026-08";
      function isoEq(q, p, ownerField = "submitted_by") {
        return isolate && p >= ISOLATION_START_PERIOD ? q.eq(ownerField, profile.id) : q;
      }
      function isoOr(q, ownerField = "submitted_by") {
        return isolate ? q.or(`period.lt.${ISOLATION_START_PERIOD},${ownerField}.eq.${profile.id}`) : q;
      }

      const [
        brRes, sopCurRes, sopPrevRes, svcCurRes, svcPrevRes,
        kesCurRes, kesPrevRes, keuCurRes, keuPrevRes, invCurRes, invPrevRes, kpiRes, profRes, keuSettingsRes,
        kesTrendRes, svcTrendRes, keuTrendRes, sopTrendRes, invTrendRes, beCurRes, sopHistRes, invHistRes,
      ] = await Promise.all([
        supabase.from("branches").select("*").order("name"),
        isoEq(supabase.from("audit_generic").select("*").eq("module", "sop").eq("period", period), period),
        isoEq(supabase.from("audit_generic").select("*").eq("module", "sop").eq("period", prevPeriod), prevPeriod),
        isoEq(supabase.from("audit_generic").select("*").eq("module", "stok_service").eq("period", period), period),
        isoEq(supabase.from("audit_generic").select("*").eq("module", "stok_service").eq("period", prevPeriod), prevPeriod),
        isoEq(supabase.from("audit_generic").select("*").eq("module", "stok_kesehatan").eq("period", period), period),
        isoEq(supabase.from("audit_generic").select("*").eq("module", "stok_kesehatan").eq("period", prevPeriod), prevPeriod),
        isoEq(supabase.from("audit_keuangan").select("*").eq("period", period), period),
        isoEq(supabase.from("audit_keuangan").select("*").eq("period", prevPeriod), prevPeriod),
        isoEq(supabase.from("audit_generic").select("*").eq("module", "inventaris").eq("period", period), period),
        isoEq(supabase.from("audit_generic").select("*").eq("module", "inventaris").eq("period", prevPeriod), prevPeriod),
        isoEq(supabase.from("audit_kpi").select("*").eq("period", period), period, "auditor_id"),
        supabase.from("profiles").select("*"),
        supabase.from("settings_keuangan").select("*").eq("id", 1).maybeSingle(),
        isoOr(supabase.from("audit_generic").select("*").eq("module", "stok_kesehatan").in("period", trendPeriods)),
        isoOr(supabase.from("audit_generic").select("*").eq("module", "stok_service").in("period", trendPeriods)),
        isoOr(supabase.from("audit_keuangan").select("*").in("period", trendPeriods)),
        isoOr(supabase.from("audit_generic").select("*").eq("module", "sop").in("period", trendPeriods)),
        isoOr(supabase.from("audit_generic").select("*").eq("module", "inventaris").in("period", trendPeriods)),
        isoEq(supabase.from("berita_acara").select("*").eq("period", period), period),
        // Riwayat 12 bulan SEBELUM bulan ini (buat slide Temuan Berulang)
        isoOr(supabase.from("audit_generic").select("*").eq("module", "sop").gte("period", addMonths(period, -12)).lt("period", period)),
        isoOr(supabase.from("audit_generic").select("*").eq("module", "inventaris").gte("period", addMonths(period, -12)).lt("period", period)),
      ]);
      const keuSettings = keuSettingsRes.data || { terkendali: 70, efisien: 95, monitoring: 105 };

      const allBr = sortBranches(brRes.data || []);
      if (!allBr.length) throw new Error("Belum ada data cabang.");
      const branches = (!selectedBranchIds || selectedBranchIds.length === 0 || selectedBranchIds.length === allBr.length)
        ? allBr
        : allBr.filter((b) => selectedBranchIds.includes(b.id));
      if (!branches.length) throw new Error("Pilih minimal 1 cabang dulu.");
      const selectedBranchIdSet = new Set(branches.map((b) => b.id));

      // Analisis Toko mengikuti isolasi auditor pada modul sumber (semua periode).
      let analisisQuery = supabase.from("audit_generic").select("*")
        .eq("module", "analisis_toko").eq("period", period)
        .in("branch_id", branches.map((b) => b.id));
      if (isolate) analisisQuery = analisisQuery.eq("submitted_by", profile.id);
      const { data: analisisRows, error: analisisError } = await analisisQuery
        .order("created_at", { ascending: false }).order("id", { ascending: false });
      if (analisisError) throw new Error("Gagal mengambil Analisis Toko: " + analisisError.message);
      const analisisByBranch = groupByBranch(analisisRows || []);


      // ── Rata-rata company-wide per bulan (6 bulan terakhir) — buat chart tren ──
      function monthlyAvg(records, valueKey, isJsonb, moduleKey) {
        return trendPeriods.map((p) => {
          const inMonth = records.filter((r) => r.period === p && selectedBranchIdSet.has(r.branch_id));
          const byBranch = {};
          const dateOf = (rec) => (isJsonb ? rec.data?.audit_date : rec.audit_date) || "";
          inMonth.forEach((r) => {
            const key = r.branch_id;
            if (isNewerAudit(r, byBranch[key], dateOf)) byBranch[key] = r;
          });
          if (moduleKey && p === period) {
            Object.keys(byBranch).forEach((branchId) => {
              const chosenId = choices[`${branchId}|${moduleKey}`];
              if (!chosenId) return;
              const match = inMonth.find((r) => String(r.branch_id) === String(branchId) && String(r.id) === String(chosenId));
              if (match) byBranch[branchId] = match;
            });
          }
          const valid = Object.values(byBranch).filter((r) => {
            const d = isJsonb ? r.data : r;
            return d && !d.tidak_visit && !d.cabang_baru;
          });
          if (!valid.length) return null;
          const sum = valid.reduce((s, r) => s + (Number((isJsonb ? r.data : r)[valueKey]) || 0), 0);
          return sum / valid.length;
        });
      }
      const kesTrend = monthlyAvg(kesTrendRes.data || [], "kesehatan_pct", true, "kes");
      const svcTrend = monthlyAvg(svcTrendRes.data || [], "ratio", true, "svc");
      function monthlyAvgSplit(records, valueKey) {
        return trendPeriods.map((p) => {
          const inMonth = records.filter((r) => r.period === p && selectedBranchIdSet.has(r.branch_id));
          const byBranch = {};
          const dateOf = (rec) => rec.data?.audit_date || "";
          inMonth.forEach((r) => { const key = r.branch_id; if (isNewerAudit(r, byBranch[key], dateOf)) byBranch[key] = r; });
          if (p === period) {
            Object.keys(byBranch).forEach((branchId) => {
              const chosenId = choices[`${branchId}|svc`];
              if (!chosenId) return;
              const match = inMonth.find((r) => String(r.branch_id) === String(branchId) && String(r.id) === String(chosenId));
              if (match) byBranch[branchId] = match;
            });
          }
          const valid = Object.values(byBranch).filter((r) => r.data && !r.data.tidak_visit && !r.data.cabang_baru && r.data.ratio_laptop != null);
          if (!valid.length) return null;
          const sum = valid.reduce((s, r) => s + (Number(r.data[valueKey]) || 0), 0);
          return sum / valid.length;
        });
      }
      const svcLaptopTrend = monthlyAvgSplit(svcTrendRes.data || [], "ratio_laptop");
      const svcAksesorisTrend = monthlyAvgSplit(svcTrendRes.data || [], "ratio_aksesoris");
      const keuTrend = (() => {
        return trendPeriods.map((p) => {
          const inMonth = (keuTrendRes.data || []).filter((r) => r.period === p && selectedBranchIdSet.has(r.branch_id));
          const byBranch = {};
          inMonth.forEach((r) => {
            if (isNewerAudit(r, byBranch[r.branch_id], (rec) => rec.audit_date)) byBranch[r.branch_id] = r;
          });
          if (p === period) {
            Object.keys(byBranch).forEach((branchId) => {
              const chosenId = choices[`${branchId}|keu`];
              if (!chosenId) return;
              const match = inMonth.find((r) => String(r.branch_id) === String(branchId) && String(r.id) === String(chosenId));
              if (match) byBranch[branchId] = match;
            });
          }
          const valid = Object.values(byBranch).filter((r) => !r.tidak_visit && !r.cabang_baru);
          if (!valid.length) return null;
          const vals = valid.map((r) => computeKeuStatus(r, keuSettings)?.posisi || 0);
          return vals.reduce((s, v) => s + v, 0) / vals.length;
        });
      })();

      // Kepatuhan SOP gabungan — 4 sumber sekaligus, per bulan
      const kepatuhanTrend = (() => {
        function latestByBranchPeriodKey(records, dateOf, moduleKey) {
          const map = {};
          records.filter((r) => selectedBranchIdSet.has(r.branch_id)).forEach((r) => {
            const key = `${r.branch_id}|${r.period}`;
            if (isNewerAudit(r, map[key], dateOf)) map[key] = r;
          });
          if (moduleKey) {
            Object.keys(map).forEach((key) => {
              const [branchId, p] = key.split("|");
              if (p !== period) return;
              const chosenId = choices[`${branchId}|${moduleKey}`];
              if (!chosenId) return;
              const match = records.find((r) => String(r.branch_id) === String(branchId) && r.period === p && String(r.id) === String(chosenId));
              if (match) map[key] = match;
            });
          }
          return map;
        }
        const sopByKey = latestByBranchPeriodKey(sopTrendRes.data || [], (r) => r.data?.audit_date || "", "sop");
        const kesByKey = latestByBranchPeriodKey(kesTrendRes.data || [], (r) => r.data?.audit_date || "", "kes");
        const keuByKey = latestByBranchPeriodKey(keuTrendRes.data || [], (r) => r.audit_date || "", "keu");
        const invByKey = latestByBranchPeriodKey(invTrendRes.data || [], (r) => r.data?.audit_date || "", "inv");

        return trendPeriods.map((p) => {
          const sopThisMonth = Object.entries(sopByKey).filter(([key]) => key.endsWith(`|${p}`)).map(([, r]) => r);
          const pctList = [];
          sopThisMonth.forEach((sopRec) => {
            if (sopRec.data?.tidak_visit || sopRec.data?.cabang_baru) return;
            const key = `${sopRec.branch_id}|${p}`;
            const stokRec = kesByKey[key];
            const keuRec = keuByKey[key];
            const invRec = invByKey[key];
            const keuSisa = keuRec ? keuanganSisa(keuRec) : null;
            const sopTemuan = countSopTemuan(sopRec);
            const stokTemuan = countStokTemuan(stokRec);
            const keuanganTemuan = keuSisa !== null && keuSisa < 0 ? 1 : 0;
            const invTemuan = invRec && !invRec.data?.tidak_visit ? countRusakNonOverlap(invRec.data?.categories) : 0;
            const kondisiTemuan = [...CONDITION_ITEMS].filter((key2) => !sopRec.data?.checks?.[key2]).length;
            const asetTemuan = invTemuan + kondisiTemuan;
            const total = sopTemuan + stokTemuan + keuanganTemuan + asetTemuan;
            pctList.push(Math.max(0, 1 - total / BASELINE));
          });
          if (!pctList.length) return null;
          return pctList.reduce((s, v) => s + v, 0) / pctList.length;
        });
      })();

      // Kelompokkan per cabang (sekarang bisa lebih dari 1 audit per cabang per bulan)
      const groupedCur = {
        sop: groupByBranch(sopCurRes.data), svc: groupByBranch(svcCurRes.data), kes: groupByBranch(kesCurRes.data),
        keu: groupByBranch(keuCurRes.data), inv: groupByBranch(invCurRes.data),
      };
      const groupedPrev = {
        sop: groupByBranch(sopPrevRes.data), svc: groupByBranch(svcPrevRes.data), kes: groupByBranch(kesPrevRes.data),
        keu: groupByBranch(keuPrevRes.data), inv: groupByBranch(invPrevRes.data),
      };

      // ── Deteksi cabang yang punya lebih dari 1 audit bulan ini di modul manapun ──
      const needsChoice = [];
      MODULE_DEFS.forEach((m) => {
        const grouped = groupedCur[m.key];
        Object.keys(grouped).forEach((branchId) => {
          const entries = grouped[branchId];
          if (entries.length <= 1) return;
          const key = `${branchId}|${m.key}`;
          if (choices[key]) return;
          const branch = branches.find((b) => String(b.id) === String(branchId));
          needsChoice.push({
            branchId, branchName: branch?.name || branchId, moduleKey: m.key, moduleLabel: m.label,
            options: [...entries]
              .sort((a, b) => (dateOfEntry(m.key, b) || "").localeCompare(dateOfEntry(m.key, a) || "") || (b.created_at || "").localeCompare(a.created_at || ""))
              .map((e, i, arr) => {
                const d = dateOfEntry(m.key, e) || "?";
                const submitted = e.created_at ? new Date(e.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : null;
                return { id: String(e.id), date: d, label: `Audit ${arr.length - i} (${d}${submitted ? `, disimpan ${submitted}` : ""})` };
              }),
          });
        });
      });

      if (needsChoice.length) {
        setPendingMultiAudit(needsChoice);
        setShowPicker(true);
        setGenerating(false);
        setProgress("");
        return;
      }
      setShowPicker(false);

      const find = (grouped, moduleKey, bid) => resolveEntry(moduleKey, bid, grouped, choices);

      // ── Hitung per cabang ──
      const rows = branches.map((b) => {
        const sopCur = find(groupedCur.sop, "sop", b.id);
        const sopPrev = resolveEntry("sop", b.id, groupedPrev.sop, {});
        const svcCur = find(groupedCur.svc, "svc", b.id);
        const svcPrev = resolveEntry("svc", b.id, groupedPrev.svc, {});
        const kesCur = find(groupedCur.kes, "kes", b.id);
        const kesPrev = resolveEntry("kes", b.id, groupedPrev.kes, {});
        const keuCur = find(groupedCur.keu, "keu", b.id);
        const keuPrev = resolveEntry("keu", b.id, groupedPrev.keu, {});
        const invCur = find(groupedCur.inv, "inv", b.id);
        const invPrev = resolveEntry("inv", b.id, groupedPrev.inv, {});

        const tidakVisitSOP = sopCur?.data?.tidak_visit;
        const sopScore = sopCur && !tidakVisitSOP ? calcWeightedFromRecord(sopCur.data) : null;
        const sopScorePrev = sopPrev && !sopPrev.data?.tidak_visit ? calcWeightedFromRecord(sopPrev.data) : null;

        const svcRatio = svcCur && !svcCur.data?.tidak_visit ? Number(svcCur.data?.ratio) || 0 : null;
        const svcRatioPrev = svcPrev && !svcPrev.data?.tidak_visit ? Number(svcPrev.data?.ratio) || 0 : null;
        const svcDetail = (rec) => {
          if (!rec) return { hasData: false, tidakVisit: false };
          if (rec.data?.tidak_visit) return { hasData: true, tidakVisit: true };
          const isLegacy = rec.data?.ratio_laptop == null && rec.data?.total_unit_cabang != null;
          return {
            hasData: true, tidakVisit: false, cabangBaru: !!rec.data?.cabang_baru, isLegacy,
            laptop: Number(rec.data?.laptop) || 0,
            aksesoris: Number(rec.data?.aksesoris) || 0,
            user: Number(rec.data?.user) || 0,
            totalUnitLaptop: Number(rec.data?.total_unit_laptop) || 0,
            totalUnitAksesoris: Number(rec.data?.total_unit_aksesoris) || 0,
            ratioLaptop: Number(rec.data?.ratio_laptop) || 0,
            ratioAksesoris: Number(rec.data?.ratio_aksesoris) || 0,
            stokService: Number(rec.data?.stok_service) || 0,
            totalUnit: Number(rec.data?.total_unit_cabang) || 0,
            ratio: Number(rec.data?.ratio) || 0,
          };
        };
        const svcCurDetail = svcDetail(svcCur);
        const svcPrevDetail = svcDetail(svcPrev);

        const kesPct = kesCur && !kesCur.data?.tidak_visit ? Number(kesCur.data?.kesehatan_pct) || 0 : null;
        const kesPctPrev = kesPrev && !kesPrev.data?.tidak_visit ? Number(kesPrev.data?.kesehatan_pct) || 0 : null;
        const kesDetail = (rec) => {
          if (!rec) return { hasData: false, tidakVisit: false };
          if (rec.data?.tidak_visit) return { hasData: true, tidakVisit: true };
          return {
            hasData: true, tidakVisit: false, cabangBaru: !!rec.data?.cabang_baru,
            temuanCount: Number(rec.data?.temuan_count) || 0,
            bonusCount: Number(rec.data?.bonus_count) || 0,
            untungRugi: Number(rec.data?.untung_rugi) || 0,
            skorTemuan: Number(rec.data?.skor_temuan) || 0,
            skorRugi: Number(rec.data?.skor_rugi) || 0,
            skorTotal: Number(rec.data?.skor_total) || 0,
            pct: Number(rec.data?.kesehatan_pct) || 0,
          };
        };
        const kesCurDetail = kesDetail(kesCur);
        const kesPrevDetail = kesDetail(kesPrev);

        const sisa = keuanganSisa(keuCur);
        const sisaPrev = keuanganSisa(keuPrev);
        const keuDetail = (rec) => {
          if (!rec) return { hasData: false, tidakVisit: false };
          if (rec.tidak_visit) return { hasData: true, tidakVisit: true };
          const st = computeKeuStatus(rec, keuSettings);
          return {
            hasData: true, tidakVisit: false, cabangBaru: !!rec.cabang_baru,
            saldoSebelumnya: parseFloat(rec.saldo_sebelumnya) || 0,
            saldoMasuk: parseFloat(rec.saldo_masuk) || 0,
            limitKas: parseFloat(rec.limit_kas) || 0,
            pengeluaran: parseFloat(rec.pengeluaran) || 0,
            sisa: st.sisa, posisi: st.posisi, indikator: st.indikator, tone: st.tone,
          };
        };
        const keuCurDetail = keuDetail(keuCur);
        const keuPrevDetail = keuDetail(keuPrev);

        function kepDetail(sopRec, stokRec, keuSisa, invRec) {
          if (!sopRec) return { hasData: false, tidakVisit: false };
          if (sopRec.data?.tidak_visit) return { hasData: true, tidakVisit: true };
          const sopTemuan = countSopTemuan(sopRec);
          if (sopTemuan === null) return { hasData: true, tidakVisit: false, isLegacy: true };
          const stokTemuan = countStokTemuan(stokRec);
          const keuanganTemuan = keuSisa !== null && keuSisa < 0 ? 1 : 0;
          const invTemuan = invRec && !invRec.data?.tidak_visit ? countRusakNonOverlap(invRec.data?.categories) : 0;
          const kondisiTemuan = [...CONDITION_ITEMS].filter((key) => !sopRec.data?.checks?.[key]).length;
          const asetTemuan = invTemuan + kondisiTemuan;
          const totalTemuan = sopTemuan + stokTemuan + keuanganTemuan + asetTemuan;
          const pct = Math.max(0, 1 - totalTemuan / BASELINE);
          return { hasData: true, tidakVisit: false, cabangBaru: !!sopRec.data?.cabang_baru, sopTemuan, stokTemuan, keuanganTemuan, asetTemuan, totalTemuan, pct };
        }
        const kepCurDetail = kepDetail(sopCur, kesCur, sisa, invCur);
        const kepPrevDetail = kepDetail(sopPrev, kesPrev, sisaPrev, invPrev);
        const kepatuhan = kepCurDetail.hasData && !kepCurDetail.tidakVisit && !kepCurDetail.isLegacy ? kepCurDetail.pct : null;
        const totalTemuanBranch = kepCurDetail.hasData && !kepCurDetail.tidakVisit && !kepCurDetail.isLegacy ? kepCurDetail.totalTemuan : null;

        const findings = [];
        if (sopCur && !tidakVisitSOP) {
          const notes = sopCur.data?.notes || {};
          const photos = sopCur.data?.photos || {};
          listFailedItems(sopCur.data).forEach(({ key, text, catLabel }) => {
            findings.push({ text, note: notes[key] || "", media: photos[key] || [], cat: catLabel });
          });
        }
        if (invCur && !invCur.data?.tidak_visit) {
          const invCats = invCur.data?.categories || {};
          Object.keys(invCats).forEach((catName) => {
            const item = invCats[catName];
            if (item?.status === "Rusak") {
              findings.push({ text: catName.replace("|", " \u2013 "), note: item.keterangan || "", media: item.photos || [], cat: "Inventaris" });
            }
          });
        }

        return {
          branch: b, sopCur, invCur, sopScore, sopScorePrev, tidakVisitSOP,
          svcRatio, svcRatioPrev, svcCurDetail, svcPrevDetail, kesPct, kesPctPrev, kesCurDetail, kesPrevDetail, sisa, sisaPrev, keuCurDetail, keuPrevDetail,
          totalTemuanBranch,
          pengeluaran: keuCur ? parseFloat(keuCur.pengeluaran) || 0 : 0,
          kepatuhan, kepCurDetail, kepPrevDetail, findings,
        };
      });

      // Pre-convert gambar temuan ke data URL JPEG yang aman agar tidak merusak XML PPTX
      setProgress("Menyiapkan gambar temuan\u2026");
      const dataUrlCache = new Map();
      const allMediaUrls = new Set();
      rows.forEach((r) => {
        (r.findings || []).forEach((f) => {
          (f.media || []).forEach((m) => {
            if (m && m.type !== "video" && m.url) allMediaUrls.add(m.url);
          });
        });
      });
      await Promise.all(
        Array.from(allMediaUrls).map(async (url) => {
          const safe = await toSafeDataUrl(url);
          dataUrlCache.set(url, safe);
        })
      );
      const rowsWithSafeMedia = rows.map((r) => ({
        ...r,
        findings: (r.findings || []).map((f) => ({
          ...f,
          media: (f.media || [])
            .map((m) => {
              if (!m) return null;
              if (m.type === "video") return m.url ? { ...m } : null;
              const safeUrl = dataUrlCache.get(m.url);
              return safeUrl ? { ...m, url: safeUrl } : null;
            })
            .filter(Boolean),
        })),
      }));

      // ── Ringkasan company-wide ──
      const auditedRows = rowsWithSafeMedia.filter((r) => r.sopScore !== null && !r.sopCur?.data?.cabang_baru);
      const kondisiSangatBaik = auditedRows.filter((r) => kondisiSOP(r.sopScore).lbl === "Sangat Baik").length;
      const kondisiBaik = auditedRows.filter((r) => kondisiSOP(r.sopScore).lbl === "Baik").length;
      const kondisiPerhatian = auditedRows.filter((r) => kondisiSOP(r.sopScore).lbl === "Cukup").length;
      const kondisiBerisiko = auditedRows.filter((r) => kondisiSOP(r.sopScore).lbl === "Perlu Perbaikan").length;

      const catFailCount = {};
      auditedRows.forEach((r) => {
        const cats = r.sopCur?.data?.cats || {};
        Object.keys(cats).forEach((catId) => {
          const bd = cats[catId];
          const fail = (bd.total || 0) - (bd.score || 0);
          catFailCount[catId] = (catFailCount[catId] || 0) + fail;
        });
      });
      const catLabelMap = {};
      CATS.forEach((c) => { catLabelMap[c.id] = c.label; });
      const top5Domain = Object.entries(catFailCount).sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([id]) => catLabelMap[id] || id);

      const itemFailCount = {};
      auditedRows.filter((r) => !r.sopCur?.data?.cabang_baru).forEach((r) => {
        listFailedItems(r.sopCur?.data).forEach(({ text }) => {
          itemFailCount[text] = (itemFailCount[text] || 0) + 1;
        });
      });
      const top5Temuan = Object.entries(itemFailCount).sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([text, n]) => ({ text, count: n }));

      const avgSvc = (list) => { const v = list.filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
      const svcNow = avgSvc(rowsWithSafeMedia.filter((r) => !r.svcCurDetail?.cabangBaru).map((r) => r.svcRatio));
      const svcPrevAvg = avgSvc(rowsWithSafeMedia.filter((r) => !r.svcPrevDetail?.cabangBaru).map((r) => r.svcRatioPrev));
      const kesNow = avgSvc(rowsWithSafeMedia.filter((r) => !r.kesCurDetail?.cabangBaru).map((r) => r.kesPct));
      const kesPrevAvg = avgSvc(rowsWithSafeMedia.filter((r) => !r.kesPrevDetail?.cabangBaru).map((r) => r.kesPctPrev));

      const negBalanceNow = rowsWithSafeMedia.filter((r) => r.sisa !== null && r.sisa < 0).length;
      const totalKasKeluar = rowsWithSafeMedia.reduce((s, r) => s + r.pengeluaran, 0);
      const keuNowAvg = avgSvc(rowsWithSafeMedia.filter((r) => !r.keuCurDetail?.cabangBaru).map((r) => r.keuCurDetail?.hasData && !r.keuCurDetail?.tidakVisit ? r.keuCurDetail.posisi : null));
      const keuPrevAvg = avgSvc(rowsWithSafeMedia.filter((r) => !r.keuPrevDetail?.cabangBaru).map((r) => r.keuPrevDetail?.hasData && !r.keuPrevDetail?.tidakVisit ? r.keuPrevDetail.posisi : null));

      const kepatuhanRows = rowsWithSafeMedia.filter((r) => r.kepatuhan !== null && !r.kepCurDetail?.cabangBaru);
      const kepatuhanAvg = kepatuhanRows.length ? kepatuhanRows.reduce((s, r) => s + r.kepatuhan, 0) / kepatuhanRows.length : null;

      const totalTemuanKepatuhan = rowsWithSafeMedia.filter((r) => r.kepatuhan !== null && !r.kepCurDetail?.cabangBaru).reduce((s, r) => s + Math.round((1 - r.kepatuhan) * BASELINE), 0);

      const rankedSOP = [...auditedRows].filter((r) => !r.sopCur?.data?.cabang_baru).sort((a, b) => b.sopScore - a.sopScore);

      setProgress("Menyusun slide\u2026");

      // ══════════════ BUILD PPTX ══════════════
      const PptxGenJS = await loadPptxGenJS();
      const pptx = new PptxGenJS();
      pptx.layout = "LAYOUT_WIDE";
      // R4 — shared typography and palette, applied to every generated slide.
      const DESIGN = { font: "Aptos", body: "334155", border: "E2E0EA", background: "F4F3F8" };
      pptx.theme = { headFontFace: DESIGN.font, bodyFontFace: DESIGN.font, lang: "id-ID" };
      function textStyle(o = {}) {
        const next = { ...o, fontFace: DESIGN.font };
        if (["222222", "333333", "444444"].includes(String(next.color).toUpperCase())) next.color = DESIGN.body;
        return next;
      }
      function styleRuns(value) {
        return Array.isArray(value) ? value.map(r => r && typeof r === "object" ? { ...r, options: textStyle(r.options) } : r) : value;
      }
      function applyDesign(slide) {
        const text = slide.addText.bind(slide), table = slide.addTable.bind(slide), chart = slide.addChart.bind(slide);
        slide.addText = (value, opts = {}) => text(styleRuns(value), textStyle(opts));
        slide.addTable = (rows, opts = {}) => {
          const styled = rows.map(row => row.map(cell => typeof cell === "object" && cell !== null
            ? { ...cell, text: styleRuns(cell.text), options: textStyle(cell.options) } : cell));
          return table(styled, { fontSize: 10.5, fontFace: DESIGN.font, color: DESIGN.body,
            border: { type: "solid", color: DESIGN.border, pt: 0.5 }, valign: "mid", ...opts, fontFace: DESIGN.font });
        };
        slide.addChart = (type, data, opts = {}) => chart(type, data, {
          ...opts, catAxisLabelFontFace: DESIGN.font, valAxisLabelFontFace: DESIGN.font,
          dataLabelFontFace: DESIGN.font, legendFontFace: DESIGN.font,
          catAxisLabelFontSize: Math.max(9, opts.catAxisLabelFontSize || 9),
          valAxisLabelFontSize: Math.max(8, opts.valAxisLabelFontSize || 8),
          dataLabelFontSize: Math.max(9, opts.dataLabelFontSize || 9) });
      }
      pptx.author = "KLA Radar";
      pptx.title = `Laporan Audit Internal ${periodeLabel(period)}`;

      const allSlideRefs = [];
      function newSlide() {
        const s = pptx.addSlide();
        applyDesign(s);
        allSlideRefs.push(s);
        return s;
      }

      const PURPLE_DARK = "2E1465";
      const PURPLE_LIGHT = "5B2394";
      function lerpColor(c1, c2, t) {
        const a = parseInt(c1, 16), b = parseInt(c2, 16);
        const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
        const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
        const r = Math.round(ar + (br - ar) * t), g = Math.round(ag + (bg - ag) * t), bl = Math.round(ab + (bb - ab) * t);
        return [r, g, bl].map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase();
      }
      function drawGradientRects(slide, yTop, h) {
        const steps = 40;
        const stepW = 13.33 / steps;
        for (let i = 0; i < steps; i++) {
          const t = i / (steps - 1);
          const c = lerpColor(PURPLE_DARK, PURPLE_LIGHT, t);
          const x = stepW * i;
          const w = i === steps - 1 ? 13.33 - x : stepW + 0.01;
          slide.addShape(pptx.ShapeType.rect, { x, y: yTop, w, h, fill: { color: c } });
        }
      }
      function addGradientHeader(slide, h) {
        drawGradientRects(slide, 0, h);
        slide.addShape(pptx.ShapeType.rect, { x: 0, y: h, w: 13.33, h: 0.04, fill: { color: GOLD } });
      }
      function addGradientBackground(slide) {
        drawGradientRects(slide, 0, 7.5);
      }

      function boldBullet(boldPart, restPart, color) {
        return [
          { text: boldPart, options: { bullet: { code: "2022" }, bold: true, color: color || PURPLE } },
          { text: restPart, options: { breakLine: true, paraSpaceAfter: 8 } },
        ];
      }

      function textBar(pct) {
        const clamped = Math.max(0, Math.min(1, pct));
        const filled = Math.round(clamped * 5);
        return "\u25B0".repeat(filled) + "\u25B1".repeat(5 - filled);
      }

      function addLogo(slide, x, y) {
        slide.addText("KLA", { x, y, w: 1.9, h: 0.36, align: "right", fontSize: 19, bold: true, color: GOLD, margin: 0 });
        slide.addText("COMPUTER", { x, y: y + 0.33, w: 1.9, h: 0.22, align: "right", fontSize: 9, bold: true, color: WHITE, charSpacing: 1, margin: 0 });
      }

      function addHeader(slide, tag) {
        drawGradientRects(slide, 0, 0.55);
        slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0.55, w: 13.33, h: 0.04, fill: { color: GOLD } });
        slide.addText(tag, { x: 0.4, y: 0, w: 7, h: 0.55, fontSize: 13, bold: true, color: WHITE, valign: "middle", margin: 0 });
        slide.addText(periodeLabel(period), { x: 7.5, y: 0, w: 3.0, h: 0.55, fontSize: 11, color: GOLD, align: "right", valign: "middle", margin: 0 });
        slide.addShape(pptx.ShapeType.rect, { x: 10.65, y: 0.13, w: 0.014, h: 0.3, fill: { color: "6b5f96" } });
        // Logo kompak agar tidak melewati tinggi header.
        slide.addText("KLA", { x: 10.9, y: 0.04, w: 1.9, h: 0.28, align: "right", fontSize: 18, bold: true, color: GOLD, margin: 0, valign: "middle" });
        slide.addText("COMPUTER", { x: 10.9, y: 0.33, w: 1.9, h: 0.16, align: "right", fontSize: 8, bold: true, color: WHITE, charSpacing: 1, margin: 0, valign: "middle" });
      }

      function shortMonth(p) {
        const [y, m] = p.split("-");
        const names = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Ags", "Sep", "Okt", "Nov", "Des"];
        return names[parseInt(m, 10) - 1] + " " + y.slice(2);
      }

      function shortDate2(dateStr) {
        if (!dateStr) return "\u2014";
        const d = new Date(dateStr + "T00:00:00");
        if (isNaN(d.getTime())) return "\u2014";
        return d.toLocaleDateString("id-ID", { day: "2-digit", month: "long", year: "numeric" });
      }

      function addTrendChart(s, x, y, w, h, trendArr, decimals) {
        const points = trendPeriods
          .map((p, i) => ({ label: shortMonth(p), value: trendArr[i] }))
          .filter((pt) => pt.value !== null && Number.isFinite(Number(pt.value)));
        if (points.length < 2) {
          s.addText("Data histori belum cukup buat nampilin tren.", { x, y, w, h, fontSize: 9, color: "999999", align: "center", valign: "middle" });
          return;
        }
        const vals = points.map((pt) => Number((pt.value * 100).toFixed(decimals)));
        const vMin = Math.min(...vals), vMax = Math.max(...vals);
        const pad = Math.max((vMax - vMin) * 0.25, decimals > 0 ? 0.5 : 3);
        const axisMin = Math.max(0, Math.floor(vMin - pad));
        const axisMax = Math.max(axisMin + 1, Math.ceil(vMax + pad));
        const cx = x + 0.05, cy = y + 0.05, cw = Math.max(0.5, w - 0.1), ch = Math.max(0.5, h - 0.1);
        const labels = points.map((pt) => pt.label);
        const fmtCode = decimals > 0 ? "0." + "0".repeat(decimals) : "0";

        s.addShape(pptx.ShapeType.roundRect, { x, y, w, h, rectRadius: 0.05, fill: { color: "1A1530" } });

        s.addChart(pptx.ChartType.area, [{ name: "a", labels, values: vals }], {
          x: cx, y: cy, w: cw, h: ch,
          chartColors: ["8B5CF6"], chartColorsOpacity: 40,
          showLegend: false, showTitle: false, showValue: false,
          catAxisLabelFontSize: 8, catAxisLabelColor: "9D94C0", catAxisLineColor: "3A2F5A",
          valAxisLabelFontSize: 7, valAxisLabelColor: "9D94C0", valAxisLineColor: "3A2F5A",
          valAxisMinVal: axisMin, valAxisMaxVal: axisMax,
          valGridLine: { color: "342A52", style: "dash", size: 0.75 },
          catGridLine: { style: "none" },
          chartArea: { fill: { color: "1A1530" } }, plotArea: { fill: { color: "1A1530" } },
        });
        s.addChart(pptx.ChartType.line, [{ name: "b", labels, values: vals }], {
          x: cx, y: cy, w: cw, h: ch,
          chartColors: ["8B5CF6"],
          lineSize: 2, lineDataSymbol: "circle", lineDataSymbolSize: 7,
          lineDataSymbolLineColor: "FFFFFF", lineDataSymbolLineSize: 1.75,
          showLegend: false, showTitle: false, showValue: true,
          dataLabelPosition: "t", dataLabelColor: "FFFFFF", dataLabelFontFace: "Arial",
          dataLabelFontSize: 9, dataLabelFontBold: true, dataLabelFormatCode: fmtCode,
          catAxisHidden: true, valAxisHidden: true,
          valAxisMinVal: axisMin, valAxisMaxVal: axisMax,
          catGridLine: { style: "none" }, valGridLine: { style: "none" },
          chartArea: { fill: { color: "none" } }, plotArea: { fill: { color: "none" } },
        });
      }

      // Filter ketat agar tidak ada nilai null yang masuk ke ChartType.line (penyebab utama XML korup di PPTX)
      function addTrendChartDual(s, x, y, w, h, trendArr1, trendArr2, label1, label2, decimals, fallbackArr) {
        const validPts = trendPeriods
          .map((p, i) => ({ label: shortMonth(p), v1: trendArr1[i], v2: trendArr2[i] }))
          .filter((pt) => pt.v1 !== null && pt.v2 !== null && Number.isFinite(Number(pt.v1)) && Number.isFinite(Number(pt.v2)));
        if (validPts.length < 2) {
          if (fallbackArr) {
            addTrendChart(s, x, y, w, h - 0.22, fallbackArr, decimals);
            s.addText(`Data gabungan (sebelum ${label1}/${label2} dipisah) \u2014 grafik 2 garis muncul otomatis begitu data baru sudah 2 bulan.`, { x, y: y + h - 0.22, w, h: 0.22, fontSize: 7, italic: true, color: "999999", align: "center", valign: "middle" });
            return;
          }
          s.addText("Data histori belum cukup buat nampilin tren.", { x, y, w, h, fontSize: 9, color: "999999", align: "center", valign: "middle" });
          return;
        }
        const labels = validPts.map((pt) => pt.label);
        const vals1 = validPts.map((pt) => Number((pt.v1 * 100).toFixed(decimals)));
        const vals2 = validPts.map((pt) => Number((pt.v2 * 100).toFixed(decimals)));
        const allVals = [...vals1, ...vals2];
        const vMin = Math.min(...allVals), vMax = Math.max(...allVals);
        const pad = Math.max((vMax - vMin) * 0.25, decimals > 0 ? 0.05 : 3);
        const axisMin = Math.max(0, Math.floor((vMin - pad) * 100) / 100);
        const axisMax = Math.max(axisMin + 0.1, Math.ceil((vMax + pad) * 100) / 100);
        const cx = x + 0.05, cy = y + 0.05, cw = Math.max(0.5, w - 0.1), ch = Math.max(0.5, h - 0.1);
        const fmtCode = decimals > 0 ? "0." + "0".repeat(decimals) : "0";

        s.addShape(pptx.ShapeType.roundRect, { x, y, w, h, rectRadius: 0.05, fill: { color: "1A1530" } });

        s.addChart(pptx.ChartType.line, [
          { name: label1, labels, values: vals1 },
          { name: label2, labels, values: vals2 },
        ], {
          x: cx, y: cy, w: cw, h: ch,
          chartColors: ["8B5CF6", "F4B740"],
          lineSize: 2, lineDataSymbol: "circle", lineDataSymbolSize: 6,
          lineDataSymbolLineColor: "FFFFFF", lineDataSymbolLineSize: 1.5,
          showLegend: true, legendPos: "b", legendColor: "D8D0F0", legendFontSize: 8,
          showTitle: false, showValue: true,
          dataLabelPosition: "t", dataLabelColor: "FFFFFF", dataLabelFontFace: "Arial",
          dataLabelFontSize: 8, dataLabelFontBold: true, dataLabelFormatCode: fmtCode,
          catAxisLabelFontSize: 8, catAxisLabelColor: "9D94C0", catAxisLineColor: "3A2F5A",
          valAxisLabelFontSize: 7, valAxisLabelColor: "9D94C0", valAxisLineColor: "3A2F5A",
          valAxisMinVal: axisMin, valAxisMaxVal: axisMax,
          valGridLine: { color: "342A52", style: "dash", size: 0.75 },
          catGridLine: { style: "none" },
          chartArea: { fill: { color: "1A1530" } }, plotArea: { fill: { color: "1A1530" } },
        });
      }

      // ── 1. Cover ──
      {
        const s = newSlide();
        addGradientBackground(s);

        s.addText("KLA", { x: 10.9, y: 0.35, w: 2.1, h: 0.4, align: "right", fontSize: 20, bold: true, color: GOLD, margin: 0 });
        s.addText("COMPUTER", { x: 10.9, y: 0.72, w: 2.1, h: 0.25, align: "right", fontSize: 9, bold: true, color: WHITE, charSpacing: 1, margin: 0 });

        s.addText("K L A   C O M P U T E R", { x: 0, y: 2.15, w: 13.33, h: 0.4, align: "center", fontSize: 15, color: GOLD, bold: true, charSpacing: 3, margin: 0 });
        s.addText("REPORT MONTHLY", { x: 0, y: 2.55, w: 13.33, h: 0.9, align: "center", fontSize: 44, color: WHITE, bold: true, margin: 0 });

        s.addShape(pptx.ShapeType.rect, { x: 1, y: 3.62, w: 11.33, h: 0.022, fill: { color: GOLD } });
        s.addShape(pptx.ShapeType.triangle, { x: 6.43, y: 3.6, w: 0.24, h: 0.13, fill: { color: PURPLE }, line: { color: GOLD, width: 1.25 }, rotate: 180 });

        s.addText([
          { text: "\u{1F4C5}  ", options: { fontSize: 16, color: GOLD } },
          { text: periodeLabel(period), options: { fontSize: 18, color: WHITE, bold: true } },
        ], { x: 0, y: 3.85, w: 13.33, h: 0.45, align: "center", margin: 0 });

        s.addShape(pptx.ShapeType.rect, { x: 5.9, y: 4.42, w: 0.6, h: 0.014, fill: { color: "6b5f96" } });
        s.addShape(pptx.ShapeType.ellipse, { x: 6.62, y: 4.395, w: 0.09, h: 0.09, fill: { color: GOLD } });
        s.addShape(pptx.ShapeType.rect, { x: 6.83, y: 4.42, w: 0.6, h: 0.014, fill: { color: "6b5f96" } });

        s.addText("Divisi Audit Internal \u2014 PT. KLA Teknologi Indonesia", { x: 0, y: 4.6, w: 13.33, h: 0.4, align: "center", fontSize: 13, color: "CFC7E6", margin: 0 });

        const values0 = [
          { icon: "\u{1F6E1}\u{FE0F}", label: "INTEGRITAS" },
          { icon: "\u{1F50D}", label: "PROFESIONAL" },
          { icon: "\u{1F4C8}", label: "AKUNTABEL" },
          { icon: "\u{1F465}", label: "KOLABORATIF" },
        ];
        const vw0 = 2.3, vStartX0 = (13.33 - vw0 * values0.length) / 2, vY0 = 5.55;
        values0.forEach((v, i) => {
          const vx = vStartX0 + i * vw0;
          s.addText(v.icon, { x: vx, y: vY0, w: vw0, h: 0.45, align: "center", fontSize: 22, margin: 0 });
          s.addText(v.label, { x: vx, y: vY0 + 0.5, w: vw0, h: 0.3, align: "center", fontSize: 10.5, bold: true, color: "CFC7E6", charSpacing: 1, margin: 0 });
          if (i > 0) s.addShape(pptx.ShapeType.rect, { x: vx, y: vY0 + 0.05, w: 0.012, h: 0.65, fill: { color: "6b5f96" } });
        });
      }

      // ── 2. Tujuan & Ruang Lingkup ──
      {
        const s = newSlide();
        addGradientHeader(s, 1.15);
        s.addText("TUJUAN DAN RUANG LINGKUP", { x: 0.4, y: 0.15, w: 8, h: 0.45, fontSize: 22, bold: true, color: WHITE, margin: 0 });
        s.addText("AUDIT INTERNAL", { x: 0.4, y: 0.6, w: 6, h: 0.32, fontSize: 13, bold: true, color: GOLD, margin: 0 });
        s.addShape(pptx.ShapeType.roundRect, { x: 7.3, y: 0.38, w: 2.55, h: 0.42, rectRadius: 0.21, fill: { color: "3D2A72" }, line: { color: GOLD, width: 1 } });
        s.addText(`\u{1F4C5}  Periode Audit: ${periodeLabel(period)}`, { x: 7.3, y: 0.38, w: 2.55, h: 0.42, fontSize: 10.5, bold: true, color: WHITE, align: "center", valign: "middle", margin: 0 });
        addLogo(s, 11.3, 0.32);

        function scopeColumn(x, w, icon, title, items) {
          s.addShape(pptx.ShapeType.roundRect, { x: x + 0.42, y: 1.42, w: w - 0.42, h: 0.5, rectRadius: 0.08, fill: { color: PURPLE } });
          s.addShape(pptx.ShapeType.ellipse, { x, y: 1.3, w: 0.72, h: 0.72, fill: { color: WHITE }, line: { color: PURPLE, width: 1.75 } });
          s.addText(icon, { x, y: 1.3, w: 0.72, h: 0.72, fontSize: 22, align: "center", valign: "middle", margin: 0 });
          s.addText(title, { x: x + 0.85, y: 1.42, w: w - 0.95, h: 0.5, fontSize: 13.5, bold: true, color: WHITE, valign: "middle", margin: 0 });

          const cardTop = 2.05;
          const itemH = 0.72;
          const cardH = items.length * itemH + 0.3;
          s.addShape(pptx.ShapeType.roundRect, { x, y: cardTop, w, h: cardH, rectRadius: 0.1, fill: { color: "FBFAFF" }, line: { color: "EDE9F7", width: 1 } });
          items.forEach((it, i) => {
            const yy = cardTop + 0.15 + i * itemH;
            s.addShape(pptx.ShapeType.roundRect, { x: x + 0.18, y: yy + 0.06, w: 0.55, h: 0.55, rectRadius: 0.09, fill: { color: "EDE9FB" } });
            s.addText(it.icon, { x: x + 0.18, y: yy + 0.06, w: 0.55, h: 0.55, fontSize: 17, align: "center", valign: "middle", margin: 0 });
            s.addShape(pptx.ShapeType.rect, { x: x + 0.86, y: yy + 0.08, w: 0.022, h: 0.5, fill: { color: GOLD } });
            s.addText(it.text, { x: x + 1.0, y: yy, w: w - 1.15, h: itemH - 0.06, fontSize: 12, color: "222222", valign: "middle", margin: 0 });
          });
        }

        scopeColumn(0.4, 5.9, "\u{1F3AF}", "TUJUAN AUDIT", [
          { icon: "\u{1F4E6}", text: "Menilai pengelolaan stok barang di seluruh cabang" },
          { icon: "\u{1F6E1}\u{FE0F}", text: "Menilai kesehatan stok dan potensi risiko selisih" },
          { icon: "\u{1F4CB}", text: "Memastikan aset & inventaris tercatat dan terjaga" },
          { icon: "\u{1F4DD}", text: "Menilai kepatuhan SOP Operasional" },
          { icon: "\u{1F45B}", text: "Menilai pengelolaan keuangan & kas kecil" },
          { icon: "\u{1F50D}", text: "Mengidentifikasi temuan & area perbaikan cabang" },
        ]);

        scopeColumn(6.9, 6.0, "\u{1F4CB}", "RUANG LINGKUP AUDIT", [
          { icon: "\u{1F5A5}\u{FE0F}", text: "Audit Stock Opname & Display" },
          { icon: "\u{1F4CB}", text: "Audit Inventaris" },
          { icon: "\u{1F4B5}", text: "Audit Kas Kecil" },
          { icon: "\u2705", text: "Audit Kepatuhan SOP" },
          { icon: "\u{1F3E2}", text: `Audit pada ${auditedRows.length} Cabang` },
        ]);
      }

      // ── 3. Ringkasan Hasil Audit ──
      {
        const s = newSlide();
        addGradientHeader(s, 1.15);
        s.addText("RINGKASAN HASIL AUDIT", { x: 0.4, y: 0.15, w: 9, h: 0.5, fontSize: 24, bold: true, color: WHITE, margin: 0 });
        s.addText([
          { text: `\u{1F4C5} Periode Audit: ${periodeLabel(period)}`, options: { fontSize: 12, color: "E4DCFF", bold: true } },
          { text: "     |     ", options: { fontSize: 12, color: "8A7BC2" } },
          { text: `\u{1F3EA} Total Cabang di Audit: ${auditedRows.length} Cabang`, options: { fontSize: 12, color: "E4DCFF", bold: true } },
        ], { x: 0.4, y: 0.72, w: 9, h: 0.35, margin: 0 });
        addLogo(s, 11.3, 0.32);

        s.addShape(pptx.ShapeType.ellipse, { x: 0.4, y: 1.45, w: 0.55, h: 0.55, fill: { color: PURPLE } });
        s.addText("\u{1F4CB}", { x: 0.4, y: 1.45, w: 0.55, h: 0.55, fontSize: 16, align: "center", valign: "middle", margin: 0 });
        s.addText("SUMMARY AUDIT", { x: 1.05, y: 1.5, w: 4.5, h: 0.45, fontSize: 16, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.line, { x: 1.05, y: 1.98, w: 1.6, h: 0, line: { color: PURPLE, width: 1.5 } });

        const summaryCards = [
          { icon: "\u{1F3E0}", label: "Cabang dengan Data SOP", value: `${auditedRows.length} Cabang`, bg: "EDE9FB", fg: PURPLE },
          { icon: "\u{1F31F}", label: "Sangat Baik (\u226590%)", value: `${kondisiSangatBaik} Cabang`, bg: "E3F6EC", fg: "1a9e6e" },
          { icon: "\u{1F44D}", label: "Baik (80-89%)", value: `${kondisiBaik} Cabang`, bg: "E9F6E9", fg: "2f9e46" },
          { icon: "\u26A0", label: "Cukup (70-79%)", value: `${kondisiPerhatian} Cabang`, bg: "FDF0DC", fg: AMBER },
          { icon: "\u26D4", label: "Perlu Perbaikan (<70%)", value: `${kondisiBerisiko} Cabang`, bg: "FBE4E4", fg: RED },
        ];
        summaryCards.forEach((c, i) => {
          const yy = 2.15 + i * 0.86;
          s.addShape(pptx.ShapeType.roundRect, { x: 0.4, y: yy, w: 5.4, h: 0.75, rectRadius: 0.08, fill: { color: "FBFAFF" }, line: { color: "E9E4F5", width: 1 } });
          s.addShape(pptx.ShapeType.rect, { x: 0.4, y: yy, w: 0.06, h: 0.75, fill: { color: c.fg } });
          s.addShape(pptx.ShapeType.roundRect, { x: 0.62, y: yy + 0.14, w: 0.47, h: 0.47, rectRadius: 0.1, fill: { color: c.bg } });
          s.addText(c.icon, { x: 0.62, y: yy + 0.14, w: 0.47, h: 0.47, fontSize: 15, align: "center", valign: "middle", margin: 0 });
          s.addText(c.label, { x: 1.32, y: yy + 0.09, w: 4.3, h: 0.28, fontSize: 10, color: "444444", margin: 0 });
          s.addText(c.value, { x: 1.32, y: yy + 0.35, w: 4.3, h: 0.38, fontSize: 16, bold: true, color: c.fg, margin: 0 });
        });

        const belumAdaDataCount = rowsWithSafeMedia.filter((r) => !r.sopCur).length;
        const tidakVisitSOPCount = rowsWithSafeMedia.filter((r) => r.tidakVisitSOP).length;
        const cabangBaruSOPCount = rowsWithSafeMedia.filter((r) => r.sopCur && !r.tidakVisitSOP && r.sopCur?.data?.cabang_baru).length;
        const exclNoteParts = [];
        if (cabangBaruSOPCount) exclNoteParts.push(`\u2b50 ${cabangBaruSOPCount} Cabang Baru`);
        if (tidakVisitSOPCount) exclNoteParts.push(`\u{1F6AB} ${tidakVisitSOPCount} Tidak Visit`);
        if (belumAdaDataCount) exclNoteParts.push(`\u23F3 ${belumAdaDataCount} Belum Ada Data`);
        if (exclNoteParts.length) {
          const noteY = 2.15 + summaryCards.length * 0.86 + 0.06;
          s.addText(
            `${exclNoteParts.join("   \u00b7   ")}  \u2014 di luar ${auditedRows.length} cabang di atas (total ${branches.length} cabang)`,
            { x: 0.4, y: noteY, w: 5.4, h: 0.4, fontSize: 9.5, italic: true, color: "888888", margin: 0 }
          );
        }

        s.addShape(pptx.ShapeType.ellipse, { x: 6.9, y: 1.45, w: 0.55, h: 0.55, fill: { color: PURPLE } });
        s.addText("\u2757", { x: 6.9, y: 1.45, w: 0.55, h: 0.55, fontSize: 16, align: "center", valign: "middle", margin: 0, color: WHITE });
        s.addText("TEMUAN TERBANYAK", { x: 7.55, y: 1.5, w: 5.3, h: 0.45, fontSize: 16, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.line, { x: 7.55, y: 1.98, w: 1.6, h: 0, line: { color: PURPLE, width: 1.5 } });
        s.addText("Item checklist yang paling sering TIDAK terpenuhi", { x: 7.55, y: 2.02, w: 5.3, h: 0.28, fontSize: 9, italic: true, color: GREY, margin: 0 });

        if (top5Temuan.length) {
          top5Temuan.forEach((item, i) => {
            const yy = 2.55 + i * 0.98;
            s.addShape(pptx.ShapeType.roundRect, { x: 6.9, y: yy, w: 0.48, h: 0.48, rectRadius: 0.1, fill: { color: PURPLE } });
            s.addText(String(i + 1), { x: 6.9, y: yy, w: 0.48, h: 0.48, fontSize: 16, bold: true, color: WHITE, align: "center", valign: "middle", margin: 0 });
            s.addText(item.text, { x: 7.58, y: yy - 0.03, w: 5.25, h: 0.6, fontSize: 12.5, bold: true, color: "222222", valign: "middle", margin: 0 });
            if (i < top5Temuan.length - 1) {
              s.addShape(pptx.ShapeType.line, { x: 6.9, y: yy + 0.72, w: 5.8, h: 0, line: { color: "DDDDDD", width: 0.75, dashType: "dash" } });
            }
          });
        } else {
          s.addText("Tidak ada temuan signifikan bulan ini.", { x: 6.9, y: 2.55, w: 5.8, h: 0.6, fontSize: 12, color: "666666" });
        }
      }

      // ── 4. Kesehatan Stok ──
      {
        const kesRowsPrevAll = branches.map((b) => rowsWithSafeMedia.find((r) => r.branch.id === b.id)).filter(Boolean);

        const kesTh = [
          { text: "No", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Cabang", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11 } },
          { text: "Sk. Temuan", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Sk. Rugi", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Sk. Total", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Indikator", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "% Sehat", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
        ];
        function kesTableRows(detailKey) {
          const body = kesRowsPrevAll.map((r, i) => {
            const d = r[detailKey];
            if (!d || !d.hasData || d.tidakVisit) {
              return [
                { text: String(i + 1), options: { fontSize: 10.5, align: "center" } },
                { text: r.branch.name, options: { fontSize: 10.5, bold: true } },
                { text: "TIDAK VISIT", options: { colspan: 5, fontSize: 10.5, bold: true, align: "center", fill: { color: "DDE6F7" }, color: PURPLE } },
              ];
            }
            const info = kesehatanStatusInfo(d.pct);
            return [
              { text: String(i + 1), options: { fontSize: 10, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
              { text: r.branch.name, options: { fontSize: 10.5, bold: true } },
              { text: String(d.skorTemuan), options: { fontSize: 10.5, align: "center" } },
              { text: String(d.skorRugi), options: { fontSize: 10.5, align: "center" } },
              { text: String(d.skorTotal), options: { fontSize: 10.5, align: "center", bold: true } },
              { text: info.lbl, options: { fontSize: 10, align: "center", bold: true, color: WHITE, fill: { color: info.color.replace("#", "") } } },
              { text: `${textBar(d.pct)}  ${Math.round(d.pct * 100)}%`, options: { fontSize: 9, align: "center", bold: true, color: d.pct < 0.5 ? RED : "1a9e6e" } },
            ];
          });
          const validPct = kesRowsPrevAll.map((r) => r[detailKey]).filter((d) => d && d.hasData && !d.tidakVisit).map((d) => d.pct);
          const avgPct = validPct.length ? validPct.reduce((s2, v) => s2 + v, 0) / validPct.length : 0;
          const totalSkor = kesRowsPrevAll.map((r) => r[detailKey]).filter((d) => d && d.hasData && !d.tidakVisit).reduce((s2, d) => s2 + d.skorTotal, 0);
          body.push([
            { text: "TOTAL / RATA-RATA", options: { colspan: 4, fontSize: 10.5, bold: true, fill: { color: PURPLE }, color: WHITE } },
            { text: String(totalSkor), options: { fontSize: 10.5, bold: true, align: "center", fill: { color: PURPLE }, color: WHITE } },
            { text: "", options: { fill: { color: PURPLE } } },
            { text: `${Math.round(avgPct * 100)}%`, options: { fontSize: 10.5, bold: true, align: "center", fill: { color: PURPLE }, color: WHITE } },
          ]);
          return body;
        }

        function kesTableSlide(labelBulan, periodLbl, detailKey) {
          const s = newSlide();
          addGradientHeader(s, 0.85);
          s.addText("KESEHATAN STOK CABANG", { x: 0.35, y: 0.08, w: 8.5, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
          s.addText(`${labelBulan} \u2014 ${periodLbl}`, { x: 0.35, y: 0.5, w: 8.5, h: 0.3, fontSize: 13, bold: true, color: GOLD, margin: 0 });
          addLogo(s, 11.3, 0.18);
          s.addTable([kesTh].concat(kesTableRows(detailKey)), { x: 0.35, y: 1.15, w: 12.6, colW: [0.6, 3.2, 1.7, 1.4, 1.5, 2.1, 2.1], border: { type: "solid", color: "E2E0EA", pt: 0.5 }, autoPage: false, margin: [2, 4, 2, 4] });
        }
        kesTableSlide("BULAN LALU", periodeLabel(prevPeriod), "kesPrevDetail");
        kesTableSlide("BULAN INI", periodeLabel(period), "kesCurDetail");

        const s = newSlide();
        addGradientHeader(s, 0.85);
        s.addText("KESEHATAN STOK CABANG \u2014 RINGKASAN", { x: 0.35, y: 0.08, w: 9, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
        s.addText(`${periodeLabel(prevPeriod)} & ${periodeLabel(period)}`, { x: 0.35, y: 0.48, w: 9, h: 0.32, fontSize: 12, color: "E4DCFF", margin: 0 });
        addLogo(s, 11.3, 0.18);

        const cardX = 0.7, cardW = 5.7, cardX2 = 6.9, cardW2 = 5.7;
        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 1.15, w: 2.75, h: 1.4, rectRadius: 0.08, fill: { color: "EEEAFB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText(`RATA-RATA\n${periodeLabel(prevPeriod).toUpperCase()}`, { x: cardX + 0.2, y: 1.24, w: 1.9, h: 0.5, fontSize: 9.5, bold: true, color: "8a80a8", margin: 0 });
        s.addShape(pptx.ShapeType.ellipse, { x: cardX + 2.15, y: 1.24, w: 0.42, h: 0.42, fill: { color: "FFFFFF" } });
        s.addText("\u{1F4C8}", { x: cardX + 2.15, y: 1.24, w: 0.42, h: 0.42, fontSize: 15, align: "center", valign: "middle", margin: 0 });
        s.addText(kesPrevAvg !== null ? `${Math.round(kesPrevAvg * 100)}%` : "\u2014", { x: cardX + 0.2, y: 1.62, w: 2.35, h: 0.55, fontSize: 30, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 0.2, y: 2.28, w: 2.35, h: 0.08, rectRadius: 0.04, fill: { color: "DCD5F0" } });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 0.2, y: 2.28, w: Math.max(0.01, 2.35 * Math.min(1, (kesPrevAvg || 0))), h: 0.08, rectRadius: 0.04, fill: { color: PURPLE } });

        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 2.95, y: 1.15, w: 2.75, h: 1.4, rectRadius: 0.08, fill: { color: "FDF3E6" }, line: { color: "F5E4C8", width: 0.75 } });
        s.addText(`RATA-RATA\n${periodeLabel(period).toUpperCase()}`, { x: cardX + 3.15, y: 1.24, w: 1.9, h: 0.5, fontSize: 9.5, bold: true, color: "b0966a", margin: 0 });
        s.addShape(pptx.ShapeType.ellipse, { x: cardX + 5.1, y: 1.24, w: 0.42, h: 0.42, fill: { color: "FFFFFF" } });
        s.addText("\u{1F4C8}", { x: cardX + 5.1, y: 1.24, w: 0.42, h: 0.42, fontSize: 15, align: "center", valign: "middle", margin: 0 });
        s.addText(kesNow !== null ? `${Math.round(kesNow * 100)}%` : "\u2014", { x: cardX + 3.15, y: 1.62, w: 2.35, h: 0.55, fontSize: 30, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 3.15, y: 2.28, w: 2.35, h: 0.08, rectRadius: 0.04, fill: { color: "F0DFC0" } });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 3.15, y: 2.28, w: Math.max(0.01, 2.35 * Math.min(1, (kesNow || 0))), h: 0.08, rectRadius: 0.04, fill: { color: "b0966a" } });

        const trendUp = kesPrevAvg !== null && kesNow !== null && kesNow >= kesPrevAvg;
        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 2.7, w: cardW, h: 2.1, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("TREN 6 BULAN TERAKHIR", { x: cardX + 0.2, y: 2.82, w: 3.2, h: 0.3, fontSize: 11.5, bold: true, color: PURPLE, margin: 0 });
        if (kesPrevAvg !== null && kesNow !== null) {
          s.addText(`${trendUp ? "\u25B2" : "\u25BC"} ${Math.abs(Math.round((kesNow - kesPrevAvg) * 100))} poin`, { x: cardX + 3.3, y: 2.78, w: 2.2, h: 0.32, fontSize: 12.5, bold: true, color: trendUp ? GREEN : RED, align: "right", margin: 0 });
        }
        addTrendChart(s, cardX + 0.1, 3.2, cardW - 0.2, 1.5, kesTrend, 0);

        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 5.0, w: cardW, h: 2.15, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("RINGKASAN", { x: cardX + 0.2, y: 5.13, w: 4, h: 0.32, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const kesBermasalahBranches = rowsWithSafeMedia.filter((r) => r.kesPct !== null && r.kesPct < 0.7).map((r) => r.branch.name);
        const ringkasanLines = [
          ...(kesPrevAvg !== null && kesNow !== null
            ? boldBullet(`${Math.round(kesPrevAvg * 100)}% \u2192 ${Math.round(kesNow * 100)}%`, ` \u2014 ${trendUp ? "membaik" : "menurun"}`, trendUp ? GREEN : RED)
            : boldBullet("\u2014", " Data pembanding bulan lalu belum lengkap.")),
          ...(kesBermasalahBranches.length
            ? boldBullet(`${kesBermasalahBranches.length} cabang`, ` perlu tindak lanjut: ${kesBermasalahBranches.join(", ")}`, RED)
            : boldBullet("0 cabang", " bermasalah \u2014 semua di atas ambang aman.", GREEN)),
        ];
        s.addText(ringkasanLines, { x: cardX + 0.2, y: 5.5, w: 2.65, h: 1.55, fontSize: 10.5, color: "444444", valign: "top", margin: 0 });

        const kesValid = kesTrend.map((v, i) => ({ v, p: trendPeriods[i] })).filter((o) => o.v !== null);
        if (kesValid.length) {
          const peakO = kesValid.reduce((a, b) => (b.v > a.v ? b : a));
          const lowO = kesValid.reduce((a, b) => (b.v < a.v ? b : a));
          const delta = Math.round((kesValid[kesValid.length - 1].v - kesValid[0].v) * 100);
          const stats = [
            { icon: "\u{1F538}", c: GREEN, l: "PUNCAK", val: `${Math.round(peakO.v * 100)}%`, sub: shortMonth(peakO.p) },
            { icon: "\u{1F53B}", c: RED, l: "TERENDAH", val: `${Math.round(lowO.v * 100)}%`, sub: shortMonth(lowO.p) },
            { icon: "\u{1F4C8}", c: PURPLE, l: "PERUBAHAN", val: `${delta >= 0 ? "+" : ""}${delta}`, sub: "poin, 6 bulan" },
          ];
          const colStep = 0.88;
          stats.forEach((st, i) => {
            const sx = cardX + 3.05 + i * colStep;
            s.addShape(pptx.ShapeType.ellipse, { x: sx, y: 5.42, w: 0.38, h: 0.38, fill: { color: "FBFAFF" }, line: { color: st.c, width: 1.25 } });
            s.addText(st.icon, { x: sx, y: 5.42, w: 0.38, h: 0.38, fontSize: 11, align: "center", valign: "middle", margin: 0 });
            s.addText(st.l, { x: sx - 0.1, y: 5.84, w: colStep, h: 0.2, fontSize: 8, bold: true, color: st.c, margin: 0 });
            s.addText(st.val, { x: sx - 0.1, y: 6.02, w: colStep, h: 0.4, fontSize: 14, bold: true, color: PURPLE, margin: 0 });
            s.addText(st.sub, { x: sx - 0.1, y: 6.44, w: colStep, h: 0.22, fontSize: 8, color: "999999", margin: 0 });
          });
        }

        s.addShape(pptx.ShapeType.roundRect, { x: cardX2, y: 1.15, w: cardW2, h: 6.0, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("KETERANGAN INDIKATOR", { x: cardX2 + 0.2, y: 1.3, w: 5, h: 0.3, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const legendItems = [
          { c: GREEN, icon: "\u{1F6E1}\u{FE0F}", l: "Terkendali", r: "\u226585%", d: "Kondisi sangat baik" },
          { c: "2f9e9e", icon: "\u{1F514}", l: "Terpantau", r: "70-84%", d: "Temuan ringan, masih toleran" },
          { c: AMBER, icon: "\u{1F50D}", l: "Monitoring", r: "50-69%", d: "Perlu tindakan korektif" },
          { c: RED, icon: "\u26A0\u{FE0F}", l: "Perlu Perhatian", r: "<50%", d: "Risiko tinggi, tindak lanjut" },
        ];
        legendItems.forEach((it, i) => {
          const yy = 1.85 + i * 1.15;
          s.addShape(pptx.ShapeType.ellipse, { x: cardX2 + 0.25, y: yy, w: 0.6, h: 0.6, fill: { color: it.c } });
          s.addText(it.icon, { x: cardX2 + 0.25, y: yy, w: 0.6, h: 0.6, fontSize: 20, align: "center", valign: "middle", margin: 0 });
          s.addText(it.l, { x: cardX2 + 1.05, y: yy - 0.02, w: 2.3, h: 0.32, fontSize: 13, bold: true, color: "222222", margin: 0 });
          s.addText(it.r, { x: cardX2 + 1.05, y: yy + 0.3, w: 1.4, h: 0.3, fontSize: 11.5, color: "666666", margin: 0 });
          s.addText(it.d, { x: cardX2 + 1.05, y: yy + 0.6, w: 4.3, h: 0.3, fontSize: 10, color: "777777", margin: 0 });
          if (i < legendItems.length - 1) s.addShape(pptx.ShapeType.rect, { x: cardX2 + 0.25, y: yy + 0.92, w: cardW2 - 0.5, h: 0.012, fill: { color: "EEEAF5" } });
        });
      }

      // ── 4b. Daftar Selisih Barang ──
      {
        const toNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
        const rpS = (n) => `Rp${Math.round(n).toLocaleString("id-ID")}`;
        const selisihList = branches.map((b) => {
          const items = [];
          (beCurRes.data || [])
            .filter((e) => e.branch_id === b.id && !e.tidak_visit)
            .sort((x, y) => (x.audit_date || "").localeCompare(y.audit_date || ""))
            .forEach((e) => {
              const baris = [...(Array.isArray(e.stock_opname_kat1) ? e.stock_opname_kat1 : []), ...(Array.isArray(e.stock_opname_kat2) ? e.stock_opname_kat2 : [])];
              baris.filter((r) => r && r.status === "Selisih").forEach((r) => {
                const adaBarang = Array.isArray(r.barang) && r.barang.length;
                const daftar = adaBarang ? r.barang : [{ nama: "", kategori: r.kategori, merek: r.merek, qty: r.qty, harga: r.harga }];
                daftar.forEach((bg, bi) => {
                  const kosongSemua = !(String(bg.nama || "").trim() || String(bg.kategori || "").trim() || toNum(bg.harga) || !(bg.qty === "" || bg.qty == null));
                  if (daftar.length > 1 && kosongSemua) return;
                  const qtyKosong = bg.qty === "" || bg.qty == null;
                  const qty = qtyKosong ? 1 : toNum(bg.qty);
                  const harga = toNum(bg.harga);
                  items.push({ namaTetap: r.nama || "\u2014", namaHilang: (bg.nama && String(bg.nama).trim()) || "", kategori: bg.kategori || "", qty, qtyKosong, harga, nilai: qty * harga, keterangan: bi === 0 ? (r.keterangan || "") : "" });
                });
              });
            });
          return { branch: b, items, total: items.reduce((s2, it) => s2 + it.nilai, 0) };
        }).filter((x) => x.items.length > 0);

        if (selisihList.length) {
          const th = (t, align) => ({ text: t, options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 12.5, align: align || "center" } });
          const tot = (t, extra) => ({ text: t, options: Object.assign({ fontSize: 12.5, bold: true, fill: { color: PURPLE }, color: WHITE }, extra || {}) });
          const grandTotal = selisihList.reduce((s2, x) => s2 + Math.round(x.total), 0);
          const grandItems = selisihList.reduce((s2, x) => s2 + x.items.length, 0);
          const tblBorder = { type: "solid", color: "E2E0EA", pt: 0.5 };

          function selisihSlideBase(subtitle) {
            const s = newSlide();
            addGradientHeader(s, 0.85);
            s.addText("DAFTAR SELISIH BARANG", { x: 0.35, y: 0.08, w: 8.5, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
            s.addText(subtitle, { x: 0.35, y: 0.5, w: 8.5, h: 0.3, fontSize: 13, bold: true, color: GOLD, margin: 0 });
            addLogo(s, 11.3, 0.18);
            return s;
          }

          {
            const s = selisihSlideBase(`${periodeLabel(period)} \u2014 Ringkasan per Cabang`);
            const body = selisihList.map((x, i) => [
              { text: String(i + 1), options: { fontSize: 12.5, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
              { text: x.branch.name, options: { fontSize: 12.5, bold: true } },
              { text: String(x.items.length), options: { fontSize: 12.5, align: "center" } },
              { text: x.total ? rpS(x.total) : "\u2014", options: { fontSize: 12.5, align: "center", bold: true, color: x.total ? RED : "808080" } },
            ]);
            body.push([
              tot("TOTAL SELISIH BARANG", { colspan: 2 }),
              tot(String(grandItems), { align: "center" }),
              tot(grandTotal ? rpS(grandTotal) : "\u2014", { align: "center" }),
            ]);
            s.addTable([[th("No"), th("Cabang", "left"), th("Jumlah Barang"), th("Nilai Selisih")]].concat(body), { x: 0.35, y: 1.15, w: 12.6, colW: [0.7, 5.5, 3.0, 3.4], border: tblBorder, autoPage: false, margin: [4, 6, 4, 6] });
          }

          const estLines = (txt, cpl) => Math.max(1, Math.ceil(String(txt || "").length / cpl));
          const rowH = (it) => Math.max(estLines(it.namaTetap, 14), estLines(it.namaHilang, 25), estLines(it.kategori, 11), estLines(it.keterangan, 40)) * 0.2 + 0.14;
          const MAX_H = 5.0;
          selisihList.forEach((x) => {
            const halaman = [];
            let cur = [], h = 0;
            x.items.forEach((it) => {
              const rh = rowH(it);
              if (cur.length && h + rh > MAX_H) { halaman.push(cur); cur = []; h = 0; }
              cur.push(it); h += rh;
            });
            if (cur.length) halaman.push(cur);
            let nomor = 0;
            halaman.forEach((chunk, pg) => {
              const s = selisihSlideBase(`${periodeLabel(period)} \u2014 ${x.branch.name}` + (halaman.length > 1 ? ` (${pg + 1}/${halaman.length})` : ""));
              const body = chunk.map((it) => {
                nomor += 1;
                return [
                  { text: String(nomor), options: { fontSize: 12, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
                  { text: it.namaTetap, options: { fontSize: 12, bold: true } },
                  { text: it.namaHilang || "\u2014", options: { fontSize: 11.5 } },
                  { text: it.kategori || "\u2014", options: { fontSize: 11.5 } },
                  { text: it.qtyKosong ? "\u2014" : String(it.qty), options: { fontSize: 12, align: "center" } },
                  { text: it.harga ? rpS(it.harga) : "\u2014", options: { fontSize: 11.5, align: "center" } },
                  { text: it.harga ? rpS(it.nilai) : "\u2014", options: { fontSize: 11.5, align: "center", bold: true, color: RED } },
                  { text: it.keterangan || "", options: { fontSize: 10.5 } },
                ];
              });
              if (pg === halaman.length - 1) {
                body.push([
                  tot(`TOTAL ${x.branch.name.toUpperCase()}`, { colspan: 6 }),
                  tot(rpS(x.total), { align: "center" }),
                  tot(""),
                ]);
              }
              s.addTable([[th("No"), th("Nama Barang Tetap", "left"), th("Nama Barang Hilang", "left"), th("Kategori", "left"), th("Selisih"), th("Harga"), th("Nilai Selisih"), th("Keterangan", "left")]].concat(body),
                { x: 0.35, y: 1.15, w: 12.6, colW: [0.5, 1.7, 3.0, 1.3, 0.8, 1.2, 1.3, 2.8], border: tblBorder, autoPage: false, margin: [3, 5, 3, 5] });
            });
          });
        }
      }

      // ── 5. Service Ratio ──
      {
        const svcRowsAll = branches.map((b) => rowsWithSafeMedia.find((r) => r.branch.id === b.id)).filter(Boolean);

        const svcTh = [
          { text: "No", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Cabang", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11 } },
          { text: "Ratio Laptop", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Ratio Aksesoris", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Status", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
        ];
        function svcTableRows(detailKey) {
          const body = svcRowsAll.map((r, i) => {
            const d = r[detailKey];
            if (!d || !d.hasData || d.tidakVisit) {
              return [
                { text: String(i + 1), options: { fontSize: 10.5, align: "center" } },
                { text: r.branch.name, options: { fontSize: 10.5, bold: true } },
                { text: "TIDAK VISIT", options: { colspan: 3, fontSize: 10.5, bold: true, align: "center", fill: { color: "DDE6F7" }, color: PURPLE } },
              ];
            }
            if (d.isLegacy) {
              const infoLegacy = serviceStatusInfo(d.ratio);
              return [
                { text: String(i + 1), options: { fontSize: 10, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
                { text: r.branch.name, options: { fontSize: 10.5, bold: true } },
                { text: `Data lama (gabungan): ${(d.ratio * 100).toFixed(2)}%`, options: { colspan: 2, fontSize: 9.5, italic: true, align: "center", color: "888888" } },
                { text: infoLegacy.lbl, options: { fontSize: 10, align: "center", bold: true, color: WHITE, fill: { color: infoLegacy.color.replace("#", "") } } },
              ];
            }
            const infoLaptop = laptopStatusInfo(d.ratioLaptop);
            const infoAksesoris = serviceStatusInfo(d.ratioAksesoris);
            const worstInfo = infoLaptop.lbl === "Perlu Perhatian" || infoAksesoris.lbl === "Perlu Perhatian" ? (infoAksesoris.lbl === "Perlu Perhatian" ? infoAksesoris : infoLaptop)
              : infoLaptop.lbl === "Monitoring" || infoAksesoris.lbl === "Monitoring" ? (infoLaptop.lbl === "Monitoring" ? infoLaptop : infoAksesoris)
              : infoLaptop;
            return [
              { text: String(i + 1), options: { fontSize: 10, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
              { text: r.branch.name, options: { fontSize: 10.5, bold: true } },
              { text: `${(d.ratioLaptop * 100).toFixed(2)}%`, options: { fontSize: 10.5, align: "center", bold: true, color: infoLaptop.color.replace("#", "") } },
              { text: `${(d.ratioAksesoris * 100).toFixed(2)}%`, options: { fontSize: 10.5, align: "center", bold: true, color: infoAksesoris.color.replace("#", "") } },
              { text: worstInfo.lbl, options: { fontSize: 10, align: "center", bold: true, color: WHITE, fill: { color: worstInfo.color.replace("#", "") } } },
            ];
          });
          const valid = svcRowsAll.map((r) => r[detailKey]).filter((d) => d && d.hasData && !d.tidakVisit && !d.isLegacy);
          const avgLaptop = valid.length ? valid.reduce((s2, d) => s2 + d.ratioLaptop, 0) / valid.length : null;
          const avgAksesoris = valid.length ? valid.reduce((s2, d) => s2 + d.ratioAksesoris, 0) / valid.length : null;
          body.push([
            { text: "RATA-RATA", options: { colspan: 2, fontSize: 10.5, bold: true, fill: { color: PURPLE }, color: WHITE } },
            { text: avgLaptop === null ? "\u2014" : `${(avgLaptop * 100).toFixed(2)}%`, options: { fontSize: 10.5, bold: true, align: "center", fill: { color: PURPLE }, color: WHITE } },
            { text: avgAksesoris === null ? "\u2014" : `${(avgAksesoris * 100).toFixed(2)}%`, options: { fontSize: 10.5, bold: true, align: "center", fill: { color: PURPLE }, color: WHITE } },
            { text: "", options: { fill: { color: PURPLE } } },
          ]);
          return body;
        }

        function svcTableSlide(labelBulan, periodLbl, detailKey) {
          const s = newSlide();
          addGradientHeader(s, 0.85);
          s.addText("SERVICE RATIO CABANG", { x: 0.35, y: 0.08, w: 8.5, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
          s.addText(`${labelBulan} \u2014 ${periodLbl}`, { x: 0.35, y: 0.5, w: 8.5, h: 0.3, fontSize: 13, bold: true, color: GOLD, margin: 0 });
          addLogo(s, 11.3, 0.18);
          s.addTable([svcTh].concat(svcTableRows(detailKey)), { x: 0.35, y: 1.15, w: 12.6, colW: [0.6, 4.0, 2.6, 2.6, 2.8], border: { type: "solid", color: "E2E0EA", pt: 0.5 }, autoPage: false, margin: [2, 4, 2, 4] });
          s.addText("Status = yang terburuk antara Laptop & Aksesoris (bukan rata-rata) \u2014 audit sebelum periode split ditandai \"Data lama (gabungan)\".", { x: 0.35, y: 6.9, w: 12.6, h: 0.3, fontSize: 8.5, italic: true, color: "999999", margin: 0 });
        }
        svcTableSlide("BULAN LALU", periodeLabel(prevPeriod), "svcPrevDetail");
        svcTableSlide("BULAN INI", periodeLabel(period), "svcCurDetail");

        const s = newSlide();
        addGradientHeader(s, 0.85);
        s.addText("SERVICE RATIO CABANG \u2014 RINGKASAN", { x: 0.35, y: 0.08, w: 9, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
        s.addText(`${periodeLabel(prevPeriod)} & ${periodeLabel(period)}`, { x: 0.35, y: 0.48, w: 9, h: 0.32, fontSize: 12, color: "E4DCFF", margin: 0 });
        addLogo(s, 11.3, 0.18);

        const cardX = 0.7, cardW = 5.7, cardX2 = 6.9, cardW2 = 5.7;
        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 1.15, w: 2.75, h: 1.4, rectRadius: 0.08, fill: { color: "EEEAFB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText(`RATA-RATA\n${periodeLabel(prevPeriod).toUpperCase()}`, { x: cardX + 0.2, y: 1.24, w: 1.9, h: 0.5, fontSize: 9.5, bold: true, color: "8a80a8", margin: 0 });
        s.addShape(pptx.ShapeType.ellipse, { x: cardX + 2.15, y: 1.24, w: 0.42, h: 0.42, fill: { color: "FFFFFF" } });
        s.addText("\u{1F4C9}", { x: cardX + 2.15, y: 1.24, w: 0.42, h: 0.42, fontSize: 15, align: "center", valign: "middle", margin: 0 });
        s.addText(svcPrevAvg !== null ? `${(svcPrevAvg * 100).toFixed(2)}%` : "\u2014", { x: cardX + 0.2, y: 1.62, w: 2.35, h: 0.55, fontSize: 26, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 0.2, y: 2.28, w: 2.35, h: 0.08, rectRadius: 0.04, fill: { color: "DCD5F0" } });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 0.2, y: 2.28, w: Math.max(0.01, 2.35 * Math.min(1, (svcPrevAvg || 0) / 0.005)), h: 0.08, rectRadius: 0.04, fill: { color: PURPLE } });

        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 2.95, y: 1.15, w: 2.75, h: 1.4, rectRadius: 0.08, fill: { color: "FDF3E6" }, line: { color: "F5E4C8", width: 0.75 } });
        s.addText(`RATA-RATA\n${periodeLabel(period).toUpperCase()}`, { x: cardX + 3.15, y: 1.24, w: 1.9, h: 0.5, fontSize: 9.5, bold: true, color: "b0966a", margin: 0 });
        s.addShape(pptx.ShapeType.ellipse, { x: cardX + 5.1, y: 1.24, w: 0.42, h: 0.42, fill: { color: "FFFFFF" } });
        s.addText("\u{1F4C9}", { x: cardX + 5.1, y: 1.24, w: 0.42, h: 0.42, fontSize: 15, align: "center", valign: "middle", margin: 0 });
        s.addText(svcNow !== null ? `${(svcNow * 100).toFixed(2)}%` : "\u2014", { x: cardX + 3.15, y: 1.62, w: 2.35, h: 0.55, fontSize: 26, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 3.15, y: 2.28, w: 2.35, h: 0.08, rectRadius: 0.04, fill: { color: "F0DFC0" } });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 3.15, y: 2.28, w: Math.max(0.01, 2.35 * Math.min(1, (svcNow || 0) / 0.005)), h: 0.08, rectRadius: 0.04, fill: { color: "b0966a" } });

        const svcTrendGood = svcPrevAvg !== null && svcNow !== null && svcNow <= svcPrevAvg;
        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 2.7, w: cardW, h: 2.1, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("TREN 6 BULAN TERAKHIR", { x: cardX + 0.2, y: 2.82, w: 3.2, h: 0.3, fontSize: 11.5, bold: true, color: PURPLE, margin: 0 });
        if (svcPrevAvg !== null && svcNow !== null) {
          s.addText(`${svcTrendGood ? "\u25BC" : "\u25B2"} ${Math.abs((svcNow - svcPrevAvg) * 100).toFixed(2)}%`, { x: cardX + 3.3, y: 2.78, w: 2.2, h: 0.32, fontSize: 12.5, bold: true, color: svcTrendGood ? GREEN : RED, align: "right", margin: 0 });
        }
        addTrendChartDual(s, cardX + 0.1, 3.2, cardW - 0.2, 1.5, svcLaptopTrend, svcAksesorisTrend, "Laptop", "Aksesoris", 2, svcTrend);

        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 5.0, w: cardW, h: 2.15, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("RINGKASAN", { x: cardX + 0.2, y: 5.13, w: 4, h: 0.32, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const svcBermasalahBranches = rowsWithSafeMedia.filter((r) => {
          const d = r.svcCurDetail;
          if (!d || !d.hasData || d.tidakVisit) return false;
          if (d.isLegacy) return serviceStatusInfo(d.ratio || 0).lbl === "Perlu Perhatian";
          return laptopStatusInfo(d.ratioLaptop || 0).lbl === "Perlu Perhatian" || serviceStatusInfo(d.ratioAksesoris || 0).lbl === "Perlu Perhatian";
        }).map((r) => r.branch.name);
        const svcRingkasanLines = [
          ...(svcPrevAvg !== null && svcNow !== null
            ? boldBullet(`${(svcPrevAvg * 100).toFixed(2)}% \u2192 ${(svcNow * 100).toFixed(2)}%`, ` \u2014 ${svcTrendGood ? "membaik" : "meningkat"}`, svcTrendGood ? GREEN : RED)
            : boldBullet("\u2014", " Data pembanding bulan lalu belum lengkap.")),
          ...(svcBermasalahBranches.length
            ? boldBullet(`${svcBermasalahBranches.length} cabang`, ` perlu tindak lanjut: ${svcBermasalahBranches.join(", ")}`, RED)
            : boldBullet("0 cabang", " bermasalah \u2014 semua di atas ambang aman.", GREEN)),
        ];
        s.addText(svcRingkasanLines, { x: cardX + 0.2, y: 5.5, w: 2.65, h: 1.55, fontSize: 10.5, color: "444444", valign: "top", margin: 0 });

        const svcValid = svcTrend.map((v, i) => ({ v, p: trendPeriods[i] })).filter((o) => o.v !== null);
        if (svcValid.length) {
          const lowO = svcValid.reduce((a, b) => (b.v < a.v ? b : a));
          const highO = svcValid.reduce((a, b) => (b.v > a.v ? b : a));
          const delta = ((svcValid[svcValid.length - 1].v - svcValid[0].v) * 100);
          const stats = [
            { icon: "\u{1F538}", c: GREEN, l: "TERBAIK", val: `${(lowO.v * 100).toFixed(2)}%`, sub: shortMonth(lowO.p) },
            { icon: "\u{1F53B}", c: RED, l: "TERBURUK", val: `${(highO.v * 100).toFixed(2)}%`, sub: shortMonth(highO.p) },
            { icon: "\u{1F4C8}", c: PURPLE, l: "PERUBAHAN", val: `${delta >= 0 ? "+" : ""}${delta.toFixed(2)}`, sub: "poin, 6 bulan" },
          ];
          const colStep = 0.88;
          stats.forEach((st, i) => {
            const sx = cardX + 3.05 + i * colStep;
            s.addShape(pptx.ShapeType.ellipse, { x: sx, y: 5.42, w: 0.38, h: 0.38, fill: { color: "FBFAFF" }, line: { color: st.c, width: 1.25 } });
            s.addText(st.icon, { x: sx, y: 5.42, w: 0.38, h: 0.38, fontSize: 11, align: "center", valign: "middle", margin: 0 });
            s.addText(st.l, { x: sx - 0.1, y: 5.84, w: colStep, h: 0.2, fontSize: 8, bold: true, color: st.c, margin: 0 });
            s.addText(st.val, { x: sx - 0.1, y: 6.02, w: colStep, h: 0.4, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
            s.addText(st.sub, { x: sx - 0.1, y: 6.44, w: colStep, h: 0.22, fontSize: 8, color: "999999", margin: 0 });
          });
        }

        s.addShape(pptx.ShapeType.roundRect, { x: cardX2, y: 1.15, w: cardW2, h: 6.0, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("KETERANGAN INDIKATOR", { x: cardX2 + 0.2, y: 1.3, w: 5, h: 0.3, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const svcLegendItems = [
          { c: GREEN, icon: "\u{1F6E1}\u{FE0F}", l: "Terkendali", r: "Laptop \u22641% \u00b7 Aksesoris \u22640,22%", d: "Rasio service sehat" },
          { c: AMBER, icon: "\u{1F50D}", l: "Monitoring", r: "Laptop 1-2% \u00b7 Aksesoris 0,22-0,33%", d: "Perlu dipantau berkala" },
          { c: RED, icon: "\u26A0\u{FE0F}", l: "Perlu Perhatian", r: "Laptop >2% \u00b7 Aksesoris >0,33%", d: "Perlu tindak lanjut" },
        ];
        svcLegendItems.forEach((it, i) => {
          const yy = 1.85 + i * 1.15;
          s.addShape(pptx.ShapeType.ellipse, { x: cardX2 + 0.25, y: yy, w: 0.6, h: 0.6, fill: { color: it.c } });
          s.addText(it.icon, { x: cardX2 + 0.25, y: yy, w: 0.6, h: 0.6, fontSize: 20, align: "center", valign: "middle", margin: 0 });
          s.addText(it.l, { x: cardX2 + 1.05, y: yy - 0.02, w: 2.3, h: 0.32, fontSize: 13, bold: true, color: "222222", margin: 0 });
          s.addText(it.r, { x: cardX2 + 1.05, y: yy + 0.3, w: 4.3, h: 0.3, fontSize: 9.5, color: "666666", margin: 0 });
          s.addText(it.d, { x: cardX2 + 1.05, y: yy + 0.6, w: 4.3, h: 0.3, fontSize: 10, color: "777777", margin: 0 });
          if (i < svcLegendItems.length - 1) s.addShape(pptx.ShapeType.rect, { x: cardX2 + 0.25, y: yy + 0.92, w: cardW2 - 0.5, h: 0.012, fill: { color: "EEEAF5" } });
        });
      }

      // ── 6. Audit Keuangan ──
      {
        const keuColorMap = { good: "#1a9e6e", warn: "#b07212", bad: "#a32020" };
        const keuRowsAll = branches.map((b) => rowsWithSafeMedia.find((r) => r.branch.id === b.id)).filter(Boolean);

        const keuTh = [
          { text: "No", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Cabang", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11 } },
          { text: "Saldo Masuk", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Pengeluaran", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Sisa Saldo", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Indikator", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "% Posisi", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
        ];
        function keuTableRows(detailKey) {
          const body = keuRowsAll.map((r, i) => {
            const d = r[detailKey];
            if (!d || !d.hasData || d.tidakVisit) {
              return [
                { text: String(i + 1), options: { fontSize: 10.5, align: "center" } },
                { text: r.branch.name, options: { fontSize: 10.5, bold: true } },
                { text: "TIDAK VISIT", options: { colspan: 5, fontSize: 10.5, bold: true, align: "center", fill: { color: "DDE6F7" }, color: PURPLE } },
              ];
            }
            const isBaru = d.cabangBaru;
            const barFilled = d.tone === "good" ? 1 : d.tone === "warn" ? 0.6 : 0.2;
            return [
              { text: String(i + 1), options: { fontSize: 10, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
              { text: isBaru ? `\u2b50 ${r.branch.name}` : r.branch.name, options: { fontSize: 10.3, bold: true } },
              { text: `Rp${d.saldoMasuk.toLocaleString("id-ID")}`, options: { fontSize: 10.2, align: "center" } },
              { text: `Rp${d.pengeluaran.toLocaleString("id-ID")}`, options: { fontSize: 10.2, align: "center" } },
              { text: `Rp${d.sisa.toLocaleString("id-ID")}`, options: { fontSize: 10.2, align: "center", color: d.sisa < 0 ? RED : "333333" } },
              isBaru
                ? { text: "CABANG BARU", options: { fontSize: 9, align: "center", bold: true, color: WHITE, fill: { color: "F4B740" } } }
                : { text: d.indikator, options: { fontSize: 9.5, align: "center", bold: true, color: WHITE, fill: { color: keuColorMap[d.tone].replace("#", "") } } },
              { text: `${textBar(barFilled)}  ${(d.posisi * 100).toFixed(1)}%`, options: { fontSize: 9, align: "center", bold: true, color: d.tone === "bad" ? RED : "1a9e6e" } },
            ];
          });
          const valid = keuRowsAll.map((r) => r[detailKey]).filter((d) => d && d.hasData && !d.tidakVisit);
          const avgPosisi = valid.length ? valid.reduce((s2, d) => s2 + d.posisi, 0) / valid.length : 0;
          const totalPengeluaran = valid.reduce((s2, d) => s2 + d.pengeluaran, 0);
          body.push([
            { text: "TOTAL / RATA-RATA", options: { colspan: 3, fontSize: 10.5, bold: true, fill: { color: PURPLE }, color: WHITE } },
            { text: `Rp${totalPengeluaran.toLocaleString("id-ID")}`, options: { fontSize: 10.2, bold: true, align: "center", fill: { color: PURPLE }, color: WHITE } },
            { text: "", options: { fill: { color: PURPLE } } },
            { text: "", options: { fill: { color: PURPLE } } },
            { text: `${(avgPosisi * 100).toFixed(1)}%`, options: { fontSize: 10.5, bold: true, align: "center", fill: { color: PURPLE }, color: WHITE } },
          ]);
          return body;
        }

        function keuTableSlide(labelBulan, periodLbl, detailKey) {
          const s = newSlide();
          addGradientHeader(s, 0.85);
          s.addText("AUDIT KEUANGAN CABANG", { x: 0.35, y: 0.08, w: 8.5, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
          s.addText(`${labelBulan} \u2014 ${periodLbl}`, { x: 0.35, y: 0.5, w: 8.5, h: 0.3, fontSize: 13, bold: true, color: GOLD, margin: 0 });
          addLogo(s, 11.3, 0.18);
          s.addTable([keuTh].concat(keuTableRows(detailKey)), { x: 0.35, y: 1.15, w: 12.6, colW: [0.55, 2.7, 2.15, 2.15, 2.15, 1.5, 1.4], border: { type: "solid", color: "E2E0EA", pt: 0.5 }, autoPage: false, margin: [2, 4, 2, 4] });
        }
        keuTableSlide("BULAN LALU", periodeLabel(prevPeriod), "keuPrevDetail");
        keuTableSlide("BULAN INI", periodeLabel(period), "keuCurDetail");

        const s = newSlide();
        addGradientHeader(s, 0.85);
        s.addText("AUDIT KEUANGAN CABANG \u2014 RINGKASAN", { x: 0.35, y: 0.08, w: 9, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
        s.addText(`${periodeLabel(prevPeriod)} & ${periodeLabel(period)}`, { x: 0.35, y: 0.48, w: 9, h: 0.32, fontSize: 12, color: "E4DCFF", margin: 0 });
        addLogo(s, 11.3, 0.18);

        const cardX = 0.7, cardW = 5.7, cardX2 = 6.9, cardW2 = 5.7;
        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 1.15, w: 2.75, h: 1.4, rectRadius: 0.08, fill: { color: "EEEAFB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText(`RATA-RATA\n${periodeLabel(prevPeriod).toUpperCase()}`, { x: cardX + 0.2, y: 1.24, w: 1.9, h: 0.5, fontSize: 9.5, bold: true, color: "8a80a8", margin: 0 });
        s.addShape(pptx.ShapeType.ellipse, { x: cardX + 2.15, y: 1.24, w: 0.42, h: 0.42, fill: { color: "FFFFFF" } });
        s.addText("\u{1F4B0}", { x: cardX + 2.15, y: 1.24, w: 0.42, h: 0.42, fontSize: 15, align: "center", valign: "middle", margin: 0 });
        s.addText(keuPrevAvg !== null ? `${Math.round(keuPrevAvg * 100)}%` : "\u2014", { x: cardX + 0.2, y: 1.62, w: 2.35, h: 0.55, fontSize: 30, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 0.2, y: 2.28, w: 2.35, h: 0.08, rectRadius: 0.04, fill: { color: "DCD5F0" } });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 0.2, y: 2.28, w: Math.max(0.01, 2.35 * Math.min(1, (keuPrevAvg || 0))), h: 0.08, rectRadius: 0.04, fill: { color: PURPLE } });

        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 2.95, y: 1.15, w: 2.75, h: 1.4, rectRadius: 0.08, fill: { color: "FDF3E6" }, line: { color: "F5E4C8", width: 0.75 } });
        s.addText(`RATA-RATA\n${periodeLabel(period).toUpperCase()}`, { x: cardX + 3.15, y: 1.24, w: 1.9, h: 0.5, fontSize: 9.5, bold: true, color: "b0966a", margin: 0 });
        s.addShape(pptx.ShapeType.ellipse, { x: cardX + 5.1, y: 1.24, w: 0.42, h: 0.42, fill: { color: "FFFFFF" } });
        s.addText("\u{1F4B0}", { x: cardX + 5.1, y: 1.24, w: 0.42, h: 0.42, fontSize: 15, align: "center", valign: "middle", margin: 0 });
        s.addText(keuNowAvg !== null ? `${Math.round(keuNowAvg * 100)}%` : "\u2014", { x: cardX + 3.15, y: 1.62, w: 2.35, h: 0.55, fontSize: 30, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 3.15, y: 2.28, w: 2.35, h: 0.08, rectRadius: 0.04, fill: { color: "F0DFC0" } });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 3.15, y: 2.28, w: Math.max(0.01, 2.35 * Math.min(1, (keuNowAvg || 0))), h: 0.08, rectRadius: 0.04, fill: { color: "b0966a" } });

        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 2.7, w: cardW, h: 2.1, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("TREN POSISI KAS 6 BULAN", { x: cardX + 0.2, y: 2.82, w: 3.2, h: 0.3, fontSize: 11.5, bold: true, color: PURPLE, margin: 0 });
        s.addText(`${negBalanceNow} cabang minus`, { x: cardX + 3.3, y: 2.78, w: 2.2, h: 0.32, fontSize: 12.5, bold: true, color: negBalanceNow > 0 ? RED : GREEN, align: "right", margin: 0 });
        addTrendChart(s, cardX + 0.1, 3.2, cardW - 0.2, 1.5, keuTrend, 0);

        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 5.0, w: cardW, h: 2.15, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("RINGKASAN", { x: cardX + 0.2, y: 5.13, w: 4, h: 0.32, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const keuNegRows = rowsWithSafeMedia.filter((r) => r.sisa !== null && r.sisa < 0).map((r) => r.branch.name);
        const keuRingkasanLines = [
          ...boldBullet(`Rp${totalKasKeluar.toLocaleString("id-ID")}`, " total pengeluaran kas kecil bulan ini"),
          ...(keuNegRows.length
            ? boldBullet(`${keuNegRows.length} cabang`, ` saldo minus: ${keuNegRows.join(", ")}`, RED)
            : boldBullet("0 cabang", " saldo minus bulan ini.", GREEN)),
        ];
        s.addText(keuRingkasanLines, { x: cardX + 0.2, y: 5.5, w: 2.65, h: 1.55, fontSize: 10.5, color: "444444", valign: "top", margin: 0 });

        const keuValid = keuTrend.map((v, i) => ({ v, p: trendPeriods[i] })).filter((o) => o.v !== null);
        if (keuValid.length) {
          const lowO = keuValid.reduce((a, b) => (b.v < a.v ? b : a));
          const highO = keuValid.reduce((a, b) => (b.v > a.v ? b : a));
          const delta = Math.round((keuValid[keuValid.length - 1].v - keuValid[0].v) * 100);
          const stats = [
            { icon: "\u{1F538}", c: GREEN, l: "TERBAIK", val: `${Math.round(lowO.v * 100)}%`, sub: shortMonth(lowO.p) },
            { icon: "\u{1F53B}", c: RED, l: "TERBURUK", val: `${Math.round(highO.v * 100)}%`, sub: shortMonth(highO.p) },
            { icon: "\u{1F4C8}", c: PURPLE, l: "PERUBAHAN", val: `${delta >= 0 ? "+" : ""}${delta}`, sub: "poin, 6 bulan" },
          ];
          const colStep = 0.88;
          stats.forEach((st, i) => {
            const sx = cardX + 3.05 + i * colStep;
            s.addShape(pptx.ShapeType.ellipse, { x: sx, y: 5.42, w: 0.38, h: 0.38, fill: { color: "FBFAFF" }, line: { color: st.c, width: 1.25 } });
            s.addText(st.icon, { x: sx, y: 5.42, w: 0.38, h: 0.38, fontSize: 11, align: "center", valign: "middle", margin: 0 });
            s.addText(st.l, { x: sx - 0.1, y: 5.84, w: colStep, h: 0.2, fontSize: 8, bold: true, color: st.c, margin: 0 });
            s.addText(st.val, { x: sx - 0.1, y: 6.02, w: colStep, h: 0.4, fontSize: 14, bold: true, color: PURPLE, margin: 0 });
            s.addText(st.sub, { x: sx - 0.1, y: 6.44, w: colStep, h: 0.22, fontSize: 8, color: "999999", margin: 0 });
          });
        }

        s.addShape(pptx.ShapeType.roundRect, { x: cardX2, y: 1.15, w: cardW2, h: 6.0, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("KETERANGAN INDIKATOR", { x: cardX2 + 0.2, y: 1.3, w: 5, h: 0.3, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const keuLegendItems = [
          { c: GREEN, icon: "\u{1F6E1}\u{FE0F}", l: "Terkendali / Efisien", r: `\u2264${keuSettings.efisien}%`, d: "Posisi kas aman" },
          { c: AMBER, icon: "\u{1F50D}", l: "Monitoring", r: `${keuSettings.efisien}-${keuSettings.monitoring}%`, d: "Perlu dipantau" },
          { c: RED, icon: "\u26A0\u{FE0F}", l: "Tindak Lanjut / Pengecekan", r: `>${keuSettings.monitoring}%`, d: "Perlu tindak lanjut" },
        ];
        keuLegendItems.forEach((it, i) => {
          const yy = 1.85 + i * 1.15;
          s.addShape(pptx.ShapeType.ellipse, { x: cardX2 + 0.25, y: yy, w: 0.6, h: 0.6, fill: { color: it.c } });
          s.addText(it.icon, { x: cardX2 + 0.25, y: yy, w: 0.6, h: 0.6, fontSize: 20, align: "center", valign: "middle", margin: 0 });
          s.addText(it.l, { x: cardX2 + 1.05, y: yy - 0.02, w: 3.6, h: 0.32, fontSize: 12.5, bold: true, color: "222222", margin: 0 });
          s.addText(it.r, { x: cardX2 + 1.05, y: yy + 0.3, w: 1.8, h: 0.3, fontSize: 11.5, color: "666666", margin: 0 });
          s.addText(it.d, { x: cardX2 + 1.05, y: yy + 0.6, w: 4.3, h: 0.3, fontSize: 10, color: "777777", margin: 0 });
          if (i < keuLegendItems.length - 1) s.addShape(pptx.ShapeType.rect, { x: cardX2 + 0.25, y: yy + 0.92, w: cardW2 - 0.5, h: 0.012, fill: { color: "EEEAF5" } });
        });
      }

      // ── 7. Kepatuhan SOP ──
      {
        const kepRowsAll = branches.map((b) => rowsWithSafeMedia.find((r) => r.branch.id === b.id)).filter(Boolean);

        const kepTh = [
          { text: "No", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Cabang", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11 } },
          { text: "SOP", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Stok", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Keu.", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Aset", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "Total", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          { text: "% Skor", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
        ];
        function kepTableRows(detailKey) {
          const body = kepRowsAll.map((r, i) => {
            const d = r[detailKey];
            if (!d || !d.hasData || d.tidakVisit) {
              return [
                { text: String(i + 1), options: { fontSize: 10.5, align: "center" } },
                { text: r.branch.name, options: { fontSize: 10.5, bold: true } },
                { text: "TIDAK VISIT", options: { colspan: 6, fontSize: 10.5, bold: true, align: "center", fill: { color: "DDE6F7" }, color: PURPLE } },
              ];
            }
            const isBaru = d.cabangBaru;
            const info = kategoriInfo(d.pct);
            return [
              { text: String(i + 1), options: { fontSize: 10, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
              { text: isBaru ? `\u2b50 ${r.branch.name}` : r.branch.name, options: { fontSize: 10.3, bold: true } },
              { text: String(d.sopTemuan), options: { fontSize: 10.5, align: "center" } },
              { text: String(d.stokTemuan), options: { fontSize: 10.5, align: "center" } },
              { text: String(d.keuanganTemuan), options: { fontSize: 10.5, align: "center" } },
              { text: String(d.asetTemuan), options: { fontSize: 10.5, align: "center" } },
              { text: String(d.totalTemuan), options: { fontSize: 10.5, align: "center", bold: true } },
              isBaru
                ? { text: "BARU", options: { fontSize: 9, align: "center", bold: true, color: WHITE, fill: { color: "F4B740" } } }
                : { text: `${textBar(d.pct)} ${Math.round(d.pct * 100)}%`, options: { fontSize: 8.5, align: "center", bold: true, color: WHITE, fill: { color: info.color } } },
            ];
          });
          const valid = kepRowsAll.map((r) => r[detailKey]).filter((d) => d && d.hasData && !d.tidakVisit && !d.cabangBaru);
          const avgPct = valid.length ? valid.reduce((s2, d) => s2 + d.pct, 0) / valid.length : 0;
          const totalTemuanAll = kepRowsAll.map((r) => r[detailKey]).filter((d) => d && d.hasData && !d.tidakVisit && !d.cabangBaru).reduce((s2, d) => s2 + d.totalTemuan, 0);
          body.push([
            { text: "TOTAL / RATA-RATA", options: { colspan: 6, fontSize: 10.5, bold: true, fill: { color: PURPLE }, color: WHITE } },
            { text: String(totalTemuanAll), options: { fontSize: 10.5, bold: true, align: "center", fill: { color: PURPLE }, color: WHITE } },
            { text: `${Math.round(avgPct * 100)}%`, options: { fontSize: 10.5, bold: true, align: "center", fill: { color: PURPLE }, color: WHITE } },
          ]);
          return body;
        }

        function kepTableSlide(labelBulan, periodLbl, detailKey) {
          const s = newSlide();
          addGradientHeader(s, 0.85);
          s.addText("KEPATUHAN SOP CABANG", { x: 0.35, y: 0.08, w: 8.5, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
          s.addText(`${labelBulan} \u2014 ${periodLbl}`, { x: 0.35, y: 0.5, w: 8.5, h: 0.3, fontSize: 13, bold: true, color: GOLD, margin: 0 });
          addLogo(s, 11.3, 0.18);
          s.addTable([kepTh].concat(kepTableRows(detailKey)), { x: 0.35, y: 1.15, w: 12.6, colW: [0.55, 3.4, 1.35, 1.35, 1.35, 1.2, 1.35, 2.05], border: { type: "solid", color: "E2E0EA", pt: 0.5 }, autoPage: false, margin: [2, 4, 2, 4] });
        }
        kepTableSlide("BULAN LALU", periodeLabel(prevPeriod), "kepPrevDetail");
        kepTableSlide("BULAN INI", periodeLabel(period), "kepCurDetail");

        const s = newSlide();
        addGradientHeader(s, 0.85);
        s.addText("KEPATUHAN SOP CABANG \u2014 RINGKASAN", { x: 0.35, y: 0.08, w: 9, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
        s.addText(`${periodeLabel(prevPeriod)} & ${periodeLabel(period)}`, { x: 0.35, y: 0.48, w: 9, h: 0.32, fontSize: 12, color: "E4DCFF", margin: 0 });
        addLogo(s, 11.3, 0.18);

        const cardX = 0.7, cardW = 5.7, cardX2 = 6.9, cardW2 = 5.7;
        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 1.15, w: cardW, h: 1.4, rectRadius: 0.08, fill: { color: "EEEAFB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("SKOR KEPATUHAN BULAN INI", { x: cardX + 0.2, y: 1.28, w: 4, h: 0.32, fontSize: 11, bold: true, color: "8a80a8", margin: 0 });
        s.addText(kepatuhanAvg !== null ? `${Math.round(kepatuhanAvg * 100)}%` : "\u2014", { x: cardX + 0.2, y: 1.6, w: 3, h: 0.85, fontSize: 36, bold: true, color: PURPLE, margin: 0 });
        s.addShape(pptx.ShapeType.ellipse, { x: cardX + 4.6, y: 1.32, w: 0.55, h: 0.55, fill: { color: "FFFFFF" } });
        s.addText("\u{1F4CB}", { x: cardX + 4.6, y: 1.32, w: 0.55, h: 0.55, fontSize: 20, align: "center", valign: "middle", margin: 0 });
        s.addText(`${totalTemuanKepatuhan} Temuan`, { x: cardX + 3.3, y: 1.95, w: 1.85, h: 0.35, fontSize: 11.5, bold: true, color: RED, align: "right", margin: 0 });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 0.2, y: 2.35, w: 5.3, h: 0.08, rectRadius: 0.04, fill: { color: "DCD5F0" } });
        s.addShape(pptx.ShapeType.roundRect, { x: cardX + 0.2, y: 2.35, w: Math.max(0.01, 5.3 * Math.min(1, (kepatuhanAvg || 0))), h: 0.08, rectRadius: 0.04, fill: { color: PURPLE } });

        const kepTrendUp = kepatuhanTrend[4] !== null && kepatuhanTrend[5] !== null && kepatuhanTrend[5] >= kepatuhanTrend[4];
        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 2.7, w: cardW, h: 2.1, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("TREN 6 BULAN TERAKHIR", { x: cardX + 0.2, y: 2.82, w: 3.2, h: 0.3, fontSize: 11.5, bold: true, color: PURPLE, margin: 0 });
        if (kepatuhanTrend[4] !== null && kepatuhanTrend[5] !== null) {
          s.addText(`${kepTrendUp ? "\u25B2" : "\u25BC"} ${Math.abs(Math.round((kepatuhanTrend[5] - kepatuhanTrend[4]) * 100))} poin`, { x: cardX + 3.3, y: 2.78, w: 2.2, h: 0.32, fontSize: 12.5, bold: true, color: kepTrendUp ? GREEN : RED, align: "right", margin: 0 });
        }
        addTrendChart(s, cardX + 0.1, 3.2, cardW - 0.2, 1.5, kepatuhanTrend, 0);

        s.addShape(pptx.ShapeType.roundRect, { x: cardX, y: 5.0, w: cardW, h: 2.15, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("RINGKASAN", { x: cardX + 0.2, y: 5.13, w: 4, h: 0.32, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const kepBermasalahBranches = rowsWithSafeMedia.filter((r) => r.kepatuhan !== null && r.kepatuhan < 0.7).map((r) => r.branch.name);
        const kepRingkasanLines = [
          ...boldBullet(kepatuhanAvg !== null ? `${Math.round(kepatuhanAvg * 100)}%` : "\u2014", ` skor kepatuhan company-wide, ${totalTemuanKepatuhan} temuan`),
          ...(kepBermasalahBranches.length
            ? boldBullet(`${kepBermasalahBranches.length} cabang`, ` perlu tindak lanjut: ${kepBermasalahBranches.join(", ")}`, RED)
            : boldBullet("0 cabang", " bermasalah \u2014 semua di atas ambang aman.", GREEN)),
        ];
        s.addText(kepRingkasanLines, { x: cardX + 0.2, y: 5.5, w: 2.65, h: 1.55, fontSize: 10.5, color: "444444", valign: "top", margin: 0 });

        const kepValid = kepatuhanTrend.map((v, i) => ({ v, p: trendPeriods[i] })).filter((o) => o.v !== null);
        if (kepValid.length) {
          const peakO = kepValid.reduce((a, b) => (b.v > a.v ? b : a));
          const lowO = kepValid.reduce((a, b) => (b.v < a.v ? b : a));
          const delta = Math.round((kepValid[kepValid.length - 1].v - kepValid[0].v) * 100);
          const stats = [
            { icon: "\u{1F538}", c: GREEN, l: "PUNCAK", val: `${Math.round(peakO.v * 100)}%`, sub: shortMonth(peakO.p) },
            { icon: "\u{1F53B}", c: RED, l: "TERENDAH", val: `${Math.round(lowO.v * 100)}%`, sub: shortMonth(lowO.p) },
            { icon: "\u{1F4C8}", c: PURPLE, l: "PERUBAHAN", val: `${delta >= 0 ? "+" : ""}${delta}`, sub: "poin, 6 bulan" },
          ];
          const colStep = 0.88;
          stats.forEach((st, i) => {
            const sx = cardX + 3.05 + i * colStep;
            s.addShape(pptx.ShapeType.ellipse, { x: sx, y: 5.42, w: 0.38, h: 0.38, fill: { color: "FBFAFF" }, line: { color: st.c, width: 1.25 } });
            s.addText(st.icon, { x: sx, y: 5.42, w: 0.38, h: 0.38, fontSize: 11, align: "center", valign: "middle", margin: 0 });
            s.addText(st.l, { x: sx - 0.1, y: 5.84, w: colStep, h: 0.2, fontSize: 8, bold: true, color: st.c, margin: 0 });
            s.addText(st.val, { x: sx - 0.1, y: 6.02, w: colStep, h: 0.4, fontSize: 14, bold: true, color: PURPLE, margin: 0 });
            s.addText(st.sub, { x: sx - 0.1, y: 6.44, w: colStep, h: 0.22, fontSize: 8, color: "999999", margin: 0 });
          });
        }

        s.addShape(pptx.ShapeType.roundRect, { x: cardX2, y: 1.15, w: cardW2, h: 6.0, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("KETERANGAN INDIKATOR", { x: cardX2 + 0.2, y: 1.3, w: 5, h: 0.3, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const kepLegendItems = [
          { c: "1a9e6e", icon: "\u{1F31F}", l: "Sangat Baik", r: "\u226590%", d: "Kepatuhan sangat baik" },
          { c: "2f9e46", icon: "\u2705", l: "Baik", r: "80-89%", d: "Kepatuhan baik" },
          { c: "b07212", icon: "\u{1F50D}", l: "Cukup", r: "70-79%", d: "Perlu ditingkatkan" },
          { c: "a32020", icon: "\u26A0\u{FE0F}", l: "Perlu Perbaikan", r: "<70%", d: "Risiko tinggi" },
        ];
        kepLegendItems.forEach((it, i) => {
          const yy = 1.85 + i * 1.15;
          s.addShape(pptx.ShapeType.ellipse, { x: cardX2 + 0.25, y: yy, w: 0.6, h: 0.6, fill: { color: it.c } });
          s.addText(it.icon, { x: cardX2 + 0.25, y: yy, w: 0.6, h: 0.6, fontSize: 20, align: "center", valign: "middle", margin: 0 });
          s.addText(it.l, { x: cardX2 + 1.05, y: yy - 0.02, w: 2.3, h: 0.32, fontSize: 13, bold: true, color: "222222", margin: 0 });
          s.addText(it.r, { x: cardX2 + 1.05, y: yy + 0.3, w: 1.4, h: 0.3, fontSize: 11.5, color: "666666", margin: 0 });
          s.addText(it.d, { x: cardX2 + 1.05, y: yy + 0.6, w: 4.3, h: 0.3, fontSize: 10, color: "777777", margin: 0 });
          if (i < kepLegendItems.length - 1) s.addShape(pptx.ShapeType.rect, { x: cardX2 + 0.25, y: yy + 0.92, w: cardW2 - 0.5, h: 0.012, fill: { color: "EEEAF5" } });
        });
      }

      // ── 7b. Temuan Berulang per cabang ──
      {
        const analisis = rowsWithSafeMedia
          .filter((r) => auditValid(r.sopCur) || auditValid(r.invCur))
          .map((r) => ({
            branch: r.branch,
            ...analisisBerulang(temuanMapOf(r.sopCur, r.invCur), riwayatCabang(r.branch.id, sopHistRes.data, invHistRes.data)),
          }));

        if (analisis.length) {
          const th = (t, align) => ({ text: t, options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 12, align: align || "center" } });
          const tblBorder = { type: "solid", color: "E2E0EA", pt: 0.5 };
          function berulangSlideBase(subtitle) {
            const s = newSlide();
            addGradientHeader(s, 0.85);
            s.addText("TEMUAN BERULANG", { x: 0.35, y: 0.08, w: 8.5, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
            s.addText(subtitle, { x: 0.35, y: 0.5, w: 8.5, h: 0.3, fontSize: 13, bold: true, color: GOLD, margin: 0 });
            addLogo(s, 11.3, 0.18);
            return s;
          }

          {
            const s = berulangSlideBase(`${periodeLabel(period)} \u2014 Ringkasan per Cabang`);
            const num = (n, color) => ({ text: String(n), options: { fontSize: 12, align: "center", bold: n > 0, color: n > 0 ? color : GREY } });
            const body = analisis.map((a, i) => [
              { text: String(i + 1), options: { fontSize: 11.5, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
              { text: a.branch.name, options: { fontSize: 12, bold: true } },
              { text: a.prevPeriod ? periodeLabel(a.prevPeriod) : "\u2014", options: { fontSize: 11.5, align: "center" } },
              a.adaPembanding ? num(a.prevCount, "333333") : { text: "\u2014", options: { fontSize: 12, align: "center", color: GREY } },
              a.adaPembanding ? num(a.berulang.length, RED) : { text: "\u2014", options: { fontSize: 12, align: "center", color: GREY } },
              a.adaPembanding ? num(a.baru.length, AMBER) : { text: "\u2014", options: { fontSize: 12, align: "center", color: GREY } },
              a.adaPembanding ? num(a.diperbaiki.length, GREEN) : { text: "\u2014", options: { fontSize: 12, align: "center", color: GREY } },
              { text: a.status.lbl, options: { fontSize: 12, bold: true, color: a.status.color } },
            ]);
            s.addTable([[th("No"), th("Cabang", "left"), th("Dibanding Audit"), th("Temuan Lalu"), th("Berulang"), th("Baru"), th("Diperbaiki"), th("Status", "left")]].concat(body),
              { x: 0.35, y: 1.15, w: 12.6, colW: [0.5, 2.3, 1.9, 1.2, 1.1, 0.9, 1.3, 3.4], border: tblBorder, autoPage: false, margin: [3, 5, 3, 5] });
            s.addText("Berulang = temuan yang sama muncul lagi dibanding audit sebelumnya (bulan yang tidak diaudit dilewati), artinya belum ada perubahan di cabang. Dibandingkan: temuan SOP dan item Inventaris yang Rusak.",
              { x: 0.35, y: 6.75, w: 10.8, h: 0.5, fontSize: 10, color: GREY, margin: 0, valign: "top" });
          }

          const estLines = (txt, cpl) => Math.max(1, Math.ceil(String(txt || "").length / cpl));
          const rowH = (r) => Math.max(estLines(r.text, 48), estLines(r.cat, 13), estLines(r.note, 38)) * 0.2 + 0.14;
          const MAX_H = 4.5;
          analisis.filter((a) => a.berulang.length > 0 || a.baru.length > 0).forEach((a) => {
            const baris = [
              ...a.berulang.map((t) => ({ ...t, status: `BERULANG \u00d7${t.streak}`, color: RED })),
              ...a.baru.map((t) => ({ ...t, status: "BARU", color: AMBER })),
              ...a.diperbaiki.map((t) => ({ ...t, note: "", status: "DIPERBAIKI", color: GREEN })),
            ];
            const halaman = [];
            let cur = [], h = 0;
            baris.forEach((r) => {
              const rh = rowH(r);
              if (cur.length && h + rh > MAX_H) { halaman.push(cur); cur = []; h = 0; }
              cur.push(r); h += rh;
            });
            if (cur.length) halaman.push(cur);
            let nomor = 0;
            halaman.forEach((chunk, pg) => {
              const s = berulangSlideBase(`${periodeLabel(period)} \u2014 ${a.branch.name}` + (halaman.length > 1 ? ` (${pg + 1}/${halaman.length})` : ""));
              s.addText(`Dibanding audit ${periodeLabel(a.prevPeriod)}: ${a.prevCount} temuan sebelumnya \u2014 ${a.berulang.length} masih ada, ${a.diperbaiki.length} sudah diperbaiki` + (a.baru.length ? `, ${a.baru.length} temuan baru` : "") + ".",
                { x: 0.35, y: 0.95, w: 12.6, h: 0.3, fontSize: 12, bold: true, color: a.status.color, margin: 0 });
              const body = chunk.map((r) => {
                nomor += 1;
                return [
                  { text: String(nomor), options: { fontSize: 11.5, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
                  { text: r.text, options: { fontSize: 12, bold: true } },
                  { text: r.cat || "\u2014", options: { fontSize: 11 } },
                  { text: r.status, options: { fontSize: 11.5, bold: true, align: "center", color: r.color } },
                  { text: r.note || "", options: { fontSize: 10.5 } },
                ];
              });
              s.addTable([[th("No"), th("Temuan", "left"), th("Asal", "left"), th("Status"), th("Catatan Auditor", "left")]].concat(body),
                { x: 0.35, y: 1.4, w: 12.6, colW: [0.5, 5.4, 1.7, 2.0, 3.0], border: tblBorder, autoPage: false, margin: [3, 5, 3, 5] });
              s.addText("BERULANG \u00d7n = temuan yang sama muncul di n audit berturut-turut (termasuk bulan ini), artinya belum ada perubahan. BARU = hanya muncul di audit bulan ini. DIPERBAIKI = ada di audit sebelumnya, sudah tidak muncul.",
                { x: 0.35, y: 6.75, w: 10.8, h: 0.5, fontSize: 10, color: GREY, margin: 0, valign: "top" });
            });
          });
        }
      }

      // ── 8..N. Temuan per cabang ──
      const branchesWithFindings = rowsWithSafeMedia
        .map((r) => ({ ...r, findings: r.findings.filter((f) => f.media && f.media.length > 0) }))
        .filter((r) => r.findings.length > 0);
      branchesWithFindings.forEach((r) => {
        const bigFindings = r.findings.filter((f) => f.media.length >= 3);
        const findingsAll = r.findings.filter((f) => f.media.length < 3);
        const chunks = [];
        for (let i = 0; i < findingsAll.length; i += 3) chunks.push(findingsAll.slice(i, i + 3));
        if (!chunks.length && bigFindings.length === 0) chunks.push([]);

        bigFindings.forEach((f) => {
          const s = newSlide();
          addGradientHeader(s, 1.15);
          s.addText(`${r.branch.name.toUpperCase()} \u2014 TEMUAN AUDIT`, { x: 0.4, y: 0.15, w: 8.5, h: 0.45, fontSize: 20, bold: true, color: WHITE, margin: 0 });
          s.addText([
            { text: `\u{1F4C5}  Audit Date: ${shortDate2(r.sopCur?.data?.audit_date)}`, options: { fontSize: 11.5, color: "E4DCFF", bold: true } },
            { text: "     |     ", options: { fontSize: 11.5, color: "8A7BC2" } },
            { text: `\u{1F4CD}  Lokasi: Toko ${r.branch.name}`, options: { fontSize: 11.5, color: "E4DCFF", bold: true } },
          ], { x: 0.4, y: 0.72, w: 8.5, h: 0.35, margin: 0 });
          s.addText(periodeLabel(period), { x: 8.6, y: 0.3, w: 2.35, h: 0.4, fontSize: 13, color: GOLD, align: "right", margin: 0 });
          s.addShape(pptx.ShapeType.rect, { x: 11.05, y: 0.28, w: 0.014, h: 0.44, fill: { color: "6b5f96" } });
          addLogo(s, 11.3, 0.18);

          s.addShape(pptx.ShapeType.roundRect, { x: 0.5, y: 1.35, w: 0.46, h: 0.46, rectRadius: 0.08, fill: { color: PURPLE } });
          s.addText("\u2605", { x: 0.5, y: 1.35, w: 0.46, h: 0.46, fontSize: 16, bold: true, color: WHITE, align: "center", valign: "middle", margin: 0 });
          s.addText(f.text.toUpperCase(), { x: 1.08, y: 1.35, w: 11, h: 0.5, fontSize: 15, bold: true, color: PURPLE, valign: "middle", margin: 0 });

          s.addText([
            { text: "\u{1F4CB}  Deskripsi: ", options: { fontSize: 11.5, bold: true, color: PURPLE } },
            { text: f.note || "Tidak ada catatan tambahan dari auditor.", options: { fontSize: 11.5, color: "444444" } },
          ], { x: 0.5, y: 1.95, w: 12.3, h: 0.5, valign: "top", margin: 0 });

          const shown = f.media.slice(0, 6);
          const extra = f.media.length - shown.length;
          const gridTop = 2.65, gridLeft = 1.4, gridW = 10.53, gridH = 4.25;
          const cols = 3, rowsN = shown.length > 3 ? 2 : 1, gap = 0.18;
          const cellW = (gridW - gap * (cols - 1)) / cols;
          const cellH = (rowsN === 1 ? gridH * 0.62 : gridH - gap) / rowsN;
          const gridTopAdj = rowsN === 1 ? gridTop + (gridH - cellH) / 2 : gridTop;
          shown.forEach((media, mi) => {
            const col = mi % cols, row = Math.floor(mi / cols);
            const cx = gridLeft + col * (cellW + gap);
            const cy = gridTopAdj + row * (cellH + gap);
            s.addShape(pptx.ShapeType.rect, { x: cx, y: cy, w: cellW, h: cellH, fill: { color: "F5F3FA" }, line: { color: "E5E0F0", width: 1 } });
            if (media.type === "video") {
              s.addText("\u25B6 Klik buat nonton", { x: cx, y: cy, w: cellW, h: cellH, align: "center", valign: "middle", fontSize: 12, color: PURPLE, hyperlink: { url: media.url } });
            } else {
              try { s.addImage({ path: media.url, x: cx, y: cy, w: cellW, h: cellH, sizing: { type: "contain", w: cellW, h: cellH } }); } catch (e) { /* skip broken image */ }
            }
            if (mi === shown.length - 1 && extra > 0) {
              s.addShape(pptx.ShapeType.rect, { x: cx, y: cy, w: cellW, h: cellH, fill: { color: "000000", transparency: 45 } });
              s.addText(`+${extra}`, { x: cx, y: cy, w: cellW, h: cellH, align: "center", valign: "middle", fontSize: 20, bold: true, color: WHITE, margin: 0 });
            }
          });
          s.addText(`${f.media.length} foto/video terlampir`, { x: gridLeft, y: gridTop + gridH + 0.1, w: gridW, h: 0.3, fontSize: 9.5, italic: true, color: GREY, align: "center", margin: 0 });
        });

        chunks.forEach((chunk, pageIdx) => {
          const s = newSlide();
          addGradientHeader(s, 1.15);
          s.addText(`${r.branch.name.toUpperCase()} \u2014 TEMUAN AUDIT`, { x: 0.4, y: 0.15, w: 8.5, h: 0.45, fontSize: 20, bold: true, color: WHITE, margin: 0 });
          s.addText([
            { text: `\u{1F4C5}  Audit Date: ${shortDate2(r.sopCur?.data?.audit_date)}`, options: { fontSize: 11.5, color: "E4DCFF", bold: true } },
            { text: "     |     ", options: { fontSize: 11.5, color: "8A7BC2" } },
            { text: `\u{1F4CD}  Lokasi: Toko ${r.branch.name}`, options: { fontSize: 11.5, color: "E4DCFF", bold: true } },
          ], { x: 0.4, y: 0.72, w: 8.5, h: 0.35, margin: 0 });
          s.addText(periodeLabel(period), { x: 8.6, y: 0.3, w: 2.35, h: 0.4, fontSize: 13, color: GOLD, align: "right", margin: 0 });
          s.addShape(pptx.ShapeType.rect, { x: 11.05, y: 0.28, w: 0.014, h: 0.44, fill: { color: "6b5f96" } });
          addLogo(s, 11.3, 0.18);

          if (chunk.length === 0) {
            s.addText("Tidak ada temuan pada periode ini.", { x: 0.5, y: 2.5, w: 12.3, h: 0.6, fontSize: 14, color: GREY, align: "center" });
          } else {
            const gap = 0.3;
            const colW = (12.33 - gap * 2) / 3;
            const rowW = chunk.length * colW + (chunk.length - 1) * gap;
            const rowStartX = 0.5 + (12.33 - rowW) / 2;
            chunk.forEach((f, ci) => {
              const x = rowStartX + ci * (colW + gap);
              const cardTop = 1.35;

              s.addShape(pptx.ShapeType.roundRect, { x, y: cardTop, w: 0.46, h: 0.46, rectRadius: 0.08, fill: { color: PURPLE } });
              s.addText(String(pageIdx * 3 + ci + 1).padStart(2, "0"), { x, y: cardTop, w: 0.46, h: 0.46, fontSize: 14, bold: true, color: WHITE, align: "center", valign: "middle", margin: 0 });
              s.addText(f.text.toUpperCase(), { x: x + 0.58, y: cardTop, w: colW - 0.58, h: 0.55, fontSize: 11.5, bold: true, color: PURPLE, valign: "middle", margin: 0 });

              const mediaList = (f.media || []).slice(0, 4);
              const hasMedia = mediaList.length > 0;
              const extraCount = (f.media?.length || 0) - mediaList.length;
              const mediaY = cardTop + 0.62;
              const mediaH = hasMedia ? 2.85 : 0.55;
              if (hasMedia) {
                s.addShape(pptx.ShapeType.rect, { x, y: mediaY, w: colW, h: mediaH, fill: { color: "F5F3FA" }, line: { color: "E5E0F0", width: 1 } });
                if (mediaList.length === 1) {
                  const media = mediaList[0];
                  if (media.type === "video") {
                    s.addText("\u25B6 Klik buat nonton", { x, y: mediaY, w: colW, h: mediaH, align: "center", valign: "middle", fontSize: 14, color: PURPLE, hyperlink: { url: media.url } });
                  } else {
                    try { s.addImage({ path: media.url, x, y: mediaY, w: colW, h: mediaH, sizing: { type: "contain", w: colW, h: mediaH } }); } catch (e) { /* skip broken image */ }
                  }
                } else {
                  const cols = 2;
                  const rowsN = mediaList.length > 2 ? 2 : 1;
                  const cellGap = 0.03;
                  const cellW = (colW - cellGap) / cols;
                  const cellH = (mediaH - cellGap * (rowsN - 1)) / rowsN;
                  mediaList.forEach((media, mi) => {
                    const col = mi % cols, row = Math.floor(mi / cols);
                    const cx = x + col * (cellW + cellGap);
                    const cy = mediaY + row * (cellH + cellGap);
                    if (media.type === "video") {
                      s.addShape(pptx.ShapeType.rect, { x: cx, y: cy, w: cellW, h: cellH, fill: { color: "EDE9F5" } });
                      s.addText("\u25B6", { x: cx, y: cy, w: cellW, h: cellH, align: "center", valign: "middle", fontSize: 16, color: PURPLE, margin: 0, hyperlink: { url: media.url } });
                    } else {
                      try { s.addImage({ path: media.url, x: cx, y: cy, w: cellW, h: cellH, sizing: { type: "contain", w: cellW, h: cellH } }); } catch (e) { /* skip broken image */ }
                    }
                    if (mi === mediaList.length - 1 && extraCount > 0) {
                      s.addShape(pptx.ShapeType.rect, { x: cx, y: cy, w: cellW, h: cellH, fill: { color: "000000", transparency: 45 } });
                      s.addText(`+${extraCount}`, { x: cx, y: cy, w: cellW, h: cellH, align: "center", valign: "middle", fontSize: 15, bold: true, color: WHITE, margin: 0 });
                    }
                  });
                }
              } else {
                s.addText([
                  { text: "\u{1F4F7}  ", options: { fontSize: 11 } },
                  { text: "Tidak ada dokumentasi foto", options: { fontSize: 10, italic: true, color: "999999" } },
                ], { x, y: mediaY, w: colW, h: mediaH, valign: "middle", margin: 0 });
                s.addShape(pptx.ShapeType.rect, { x, y: mediaY + mediaH, w: colW, h: 0.014, fill: { color: "E5E0F0" } });
              }

              const descY = mediaY + mediaH + 0.12;
              const descH = hasMedia ? 0.7 : 2.6;
              s.addText("\u{1F4CB}  Deskripsi", { x, y: descY, w: colW, h: 0.28, fontSize: hasMedia ? 10.5 : 12, bold: true, color: PURPLE, margin: 0 });
              s.addText(f.note || "Tidak ada catatan tambahan dari auditor.", { x, y: descY + 0.3, w: colW, h: descH, fontSize: hasMedia ? 10 : 13, color: "444444", valign: "top", margin: 0 });
            });
          }
          if (chunks.length > 1) s.addText(`Halaman ${pageIdx + 1} / ${chunks.length}`, { x: 9.3, y: 7.05, w: 3.3, h: 0.3, fontSize: 8, color: GREY, align: "right", margin: 0 });
        });
      });

      // ── Ranking Kepatuhan SOP ──
      {
        const s = newSlide();
        addGradientHeader(s, 1.15);
        s.addShape(pptx.ShapeType.ellipse, { x: 0.35, y: 0.2, w: 0.75, h: 0.75, fill: { color: "FFFFFF" }, line: { color: GOLD, width: 2 } });
        s.addText("\u{1F4CB}", { x: 0.35, y: 0.2, w: 0.75, h: 0.75, fontSize: 24, align: "center", valign: "middle", margin: 0 });
        s.addText([
          { text: "RANKING KEPATUHAN ", options: { color: WHITE, bold: true } },
          { text: "SOP", options: { color: GOLD, bold: true } },
        ], { x: 1.3, y: 0.18, w: 8, h: 0.5, fontSize: 24, margin: 0 });
        s.addText(`Periode: ${periodeLabel(period)}`, { x: 1.3, y: 0.65, w: 6, h: 0.35, fontSize: 13, color: "E4DCFF", margin: 0 });
        addLogo(s, 11.3, 0.32);

        function rankingStatusInfo(score) {
          if (score >= 90) return { lbl: "Sangat Baik", color: "1a9e6e", bg: "E3F6EC", icon: "\u2713" };
          return { lbl: "Cukup", color: "b07212", bg: "FDF3E0", icon: "\u25D1" };
        }
        const medals = ["\uD83D\uDC51", "\uD83E\uDD48", "\uD83E\uDD49"];
        const allRankedSOP = rankedSOP;

        const noDataBranches = branches.filter((b) => !allRankedSOP.find((r) => r.branch.id === b.id));
        const fullList = [...allRankedSOP, ...noDataBranches.map((b) => ({ branch: b, sopScore: null }))];

        const rowH = 0.42, colGap = 0.35;
        const perCol = Math.ceil(fullList.length / 2);
        const colW = (12.33 - colGap) / 2;
        fullList.forEach((r, i) => {
          const col = i < perCol ? 0 : 1;
          const rowIdx = i < perCol ? i : i - perCol;
          const x0 = 0.5 + col * (colW + colGap);
          const y = 1.5 + rowIdx * rowH;
          const hasData = r.sopScore != null;
          const info = hasData ? rankingStatusInfo(r.sopScore) : null;
          s.addShape(pptx.ShapeType.roundRect, { x: x0, y, w: colW, h: rowH - 0.05, rectRadius: 0.05, fill: { color: i < 3 ? "FFFBF0" : "FBFAFD" }, line: { color: i < 3 ? GOLD : "EDEAF5", width: 0.75 } });
          s.addText(medals[i] || String(i + 1), { x: x0 + 0.08, y, w: 0.42, h: rowH - 0.05, fontSize: medals[i] ? 13 : 10.5, bold: true, color: PURPLE, align: "center", valign: "middle", margin: 0 });
          s.addText(r.branch.name, { x: x0 + 0.52, y, w: colW * 0.42, h: rowH - 0.05, fontSize: 10, bold: true, color: PURPLE, valign: "middle", margin: 0 });
          if (hasData) {
            s.addShape(pptx.ShapeType.roundRect, { x: x0 + colW * 0.5, y: y + 0.11, w: colW * 0.3, h: 0.14, rectRadius: 0.04, fill: { color: "E5E1EF" } });
            s.addShape(pptx.ShapeType.roundRect, { x: x0 + colW * 0.5, y: y + 0.11, w: Math.max(0.01, colW * 0.3 * Math.min(1, r.sopScore / 100)), h: 0.14, rectRadius: 0.04, fill: { color: PURPLE } });
            s.addText(`${r.sopScore}%`, { x: x0 + colW * 0.82, y, w: colW * 0.18, h: rowH - 0.05, fontSize: 10, bold: true, color: info.color, align: "right", valign: "middle", margin: 0 });
          } else {
            s.addText("Belum ada data", { x: x0 + colW * 0.5, y, w: colW * 0.5, h: rowH - 0.05, fontSize: 8.5, italic: true, color: "999999", valign: "middle", margin: 0 });
          }
        });
        if (!fullList.length) s.addText("Belum ada cabang yang diaudit periode ini.", { x: 0.6, y: 1.7, w: 12, h: 0.6, fontSize: 14, color: GREY });

        const barBotY = 6.55;
        s.addShape(pptx.ShapeType.roundRect, { x: 0.5, y: barBotY, w: 12.33, h: 0.72, rectRadius: 0.08, fill: { color: PURPLE_DARK } });
        s.addText("\u{1F4C8}", { x: 0.7, y: barBotY, w: 0.5, h: 0.72, fontSize: 18, align: "center", valign: "middle", margin: 0 });
        s.addText([
          { text: "Kepatuhan SOP adalah kunci operasional yang unggul. ", options: { color: WHITE } },
          { text: "Terus pertahankan dan tingkatkan!", options: { color: GOLD, bold: true } },
        ], { x: 1.3, y: barBotY, w: 4.6, h: 0.72, fontSize: 10.5, valign: "middle", margin: 0 });
        s.addShape(pptx.ShapeType.rect, { x: 6.05, y: barBotY + 0.12, w: 0.014, h: 0.48, fill: { color: "6b5f96" } });
        s.addText("KETERANGAN INDIKATOR", { x: 6.25, y: barBotY + 0.06, w: 3, h: 0.25, fontSize: 8.5, bold: true, color: "CFC7E6", margin: 0 });
        const legendKeys = [
          { icon: "\u2713", c: "1a9e6e", l: "\u226590%", d: "Sangat Baik" },
          { icon: "\u25D1", c: GOLD, l: "<90%", d: "Cukup" },
        ];
        legendKeys.forEach((it, i) => {
          const lx = 6.15 + i * 2.2;
          s.addShape(pptx.ShapeType.ellipse, { x: lx, y: barBotY + 0.35, w: 0.24, h: 0.24, fill: { color: it.c } });
          s.addText(it.icon, { x: lx, y: barBotY + 0.35, w: 0.24, h: 0.24, fontSize: 8, align: "center", valign: "middle", color: WHITE, margin: 0 });
          s.addText(`${it.l} ${it.d}`, { x: lx + 0.28, y: barBotY + 0.34, w: 1.4, h: 0.28, fontSize: 7.8, bold: true, color: WHITE, valign: "middle", margin: 0 });
        });
      }

      // ── KPI Audit Internal ──
      {
        const kpiData = (kpiRes.data || []).map((k) => {
          const prof = (profRes.data || []).find((p) => p.id === k.auditor_id);
          return { name: prof?.full_name || "\u2014", ...k };
        });

        const kpiIcons = { coverage: "\u{1F3E2}", kepatuhan_sop: "\u{1F4CB}", temuan_berulang: "\u{1F50D}", temuan_audit: "\u{1F4C4}", ketepatan_laporan: "\u{1F550}" };

        function kpiSlideFor(auditorName, realisasiMap) {
          const { results, total } = calcKPI(realisasiMap, period);
          const totalInfo = totalKpiInfo(total);

          const s = newSlide();
          addGradientHeader(s, 1.15);
          s.addShape(pptx.ShapeType.rect, { x: 0.4, y: 0.35, w: 0.05, h: 0.5, fill: { color: GOLD } });
          s.addText([
            { text: "KPI ", options: { color: GOLD, bold: true } },
            { text: "AUDIT INTERNAL", options: { color: WHITE, bold: true } },
          ], { x: 0.6, y: 0.15, w: 8.5, h: 0.5, fontSize: 26, margin: 0 });
          s.addText(`Auditor: ${auditorName} \u2014 ${periodeLabel(period)}`, { x: 0.6, y: 0.68, w: 8.5, h: 0.3, fontSize: 12.5, color: "E4DCFF", margin: 0 });
          addLogo(s, 11.3, 0.18);

          s.addShape(pptx.ShapeType.roundRect, { x: 0.5, y: 1.4, w: 12.33, h: 0.5, rectRadius: 0.06, fill: { color: "6b3fa0" } });
          s.addText("KPI AUDIT INTERNAL", { x: 0.5, y: 1.4, w: 12.33, h: 0.5, fontSize: 14, bold: true, color: WHITE, align: "center", valign: "middle", margin: 0 });

          const th = [
            { text: "No", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
            { text: "KPI", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11 } },
            { text: "Bobot", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
            { text: "Target", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
            { text: "Realisasi", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
            { text: "Presentase Realisasi", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
            { text: "Hasil", options: { fill: { color: PURPLE }, color: WHITE, bold: true, fontSize: 11, align: "center" } },
          ];
          const fmtTarget = (item) => item.targetIsPercent ? `${Math.round(item.target * 100)}%` : String(item.target);
          const fmtReal = (item, real) => (item.targetIsPercent && item.type !== "crossref") ? `${Math.round(real * 100)}%` : String(real);
          const body = kpiItemsFor(period).map((item, i) => {
            const r = results[item.key];
            const pctColor = r.pctReal >= 0.9 ? GREEN : r.pctReal >= 0.5 ? AMBER : RED;
            return [
              { text: String(i + 1), options: { fontSize: 11, align: "center", bold: true, fill: { color: PURPLE }, color: WHITE } },
              { text: `${kpiIcons[item.key] || ""}  ${item.label}`, options: { fontSize: 11 } },
              { text: `${Math.round(item.bobot * 100)}%`, options: { fontSize: 11, align: "center", bold: true, color: PURPLE } },
              { text: fmtTarget(item), options: { fontSize: 11, align: "center" } },
              { text: fmtReal(item, r.real), options: { fontSize: 11, align: "center" } },
              { text: `${textBar(r.pctReal)}  ${Math.round(r.pctReal * 100)}%`, options: { fontSize: 10, align: "center", bold: true, color: pctColor } },
              { text: `${Math.round(r.hasil * 100)}%`, options: { fontSize: 11, align: "center", bold: true, fill: { color: pctColor === GREEN ? "E3F6EC" : pctColor === AMBER ? "FDF0DC" : "FBE4E4" }, color: pctColor } },
            ];
          });
          body.push([
            { text: "TOTAL KPI", options: { colspan: 5, fontSize: 13, bold: true, fill: { color: PURPLE }, color: WHITE, align: "center" } },
            { text: "", options: { fill: { color: PURPLE } } },
            { text: `${Math.round(total * 100)}%`, options: { fontSize: 15, bold: true, align: "center", fill: { color: GOLD }, color: PURPLE } },
          ]);
          s.addTable([th].concat(body), { x: 0.5, y: 1.95, w: 12.33, colW: [0.7, 4.8, 1.2, 1.3, 1.4, 1.9, 1.03], border: { type: "solid", color: "E2E0EA", pt: 0.5 }, autoPage: false, margin: [4, 5, 4, 5] });

          s.addShape(pptx.ShapeType.ellipse, { x: 0.5, y: 6.55, w: 0.22, h: 0.22, fill: { color: totalInfo.color } });
          s.addText(`Status KPI: ${totalInfo.lbl}`, { x: 0.82, y: 6.5, w: 6, h: 0.32, fontSize: 12.5, bold: true, color: totalInfo.color, valign: "middle", margin: 0 });
        }

        if (!kpiData.length) {
          const s = newSlide();
          addGradientHeader(s, 1.15);
          s.addText([{ text: "KPI ", options: { color: GOLD, bold: true } }, { text: "AUDIT INTERNAL", options: { color: WHITE, bold: true } }], { x: 0.6, y: 0.3, w: 8.5, h: 0.5, fontSize: 26, margin: 0 });
          addLogo(s, 11.3, 0.18);
          s.addText("Belum ada data KPI periode ini.", { x: 0.6, y: 2, w: 12, h: 0.5, fontSize: 14, color: GREY });
        } else {
          kpiData.forEach((k) => {
            kpiSlideFor(k.name, {
              coverage: k.realisasi_coverage,
              kepatuhan_sop: k.realisasi_kepatuhan_sop,
              temuan_berulang: k.realisasi_temuan_berulang,
              temuan_audit: k.realisasi_temuan_audit,
              ketepatan_laporan: k.realisasi_ketepatan_laporan,
            });
          });
        }
      }

      // ── Analisis Toko: executive digest per cabang + halaman lanjutan ──
      {
        const summaries = branches.map(branch => {
          const entries = analisisByBranch[branch.id] || [];
          const confirmed = entries.filter(r => r.data?.dikonfirmasi === true);
          return { branch, entries, confirmed };
        });
        const active = summaries.filter(x => x.confirmed.length);
        const clean = v => String(v ?? "").replace(/\s+/g, " ").trim();
        const rect = (s,x,y,w,h,fill,line=fill) => s.addShape(pptx.ShapeType.rect,{x,y,w,h,fill:{color:fill},line:{color:line,width:0.6}});
        const txt = (s,t,x,y,w,h,size,color=PURPLE,bold=false) => s.addText(t,{x,y,w,h,fontSize:size,color,bold,margin:0, valign:"top",breakLine:false});
        const base = (tag,title,sub) => { const s = newSlide(); rect(s,0,0.59,13.33,6.91,DESIGN.background); addHeader(s,tag); txt(s,title,0.45,0.82,12.4,0.45,25,PURPLE,true); txt(s,sub,0.45,1.32,12.4,0.35,11,GREY); return s; };
        for(let offset=0;offset<summaries.length;offset+=15){
          const s=base("ANALISIS TOKO | COVERAGE","Cakupan Analisis Toko","Status dokumentasi, bukan penilaian risiko cabang. | Export AT-20261210-R4");
          const metrics=[["Cabang dipilih",summaries.length,PURPLE],["Terkonfirmasi",active.length,GREEN],["Hanya draft",summaries.filter(x=>x.entries.length&&!x.confirmed.length).length,AMBER],["Belum ada",summaries.filter(x=>!x.entries.length).length,GREY]];
          metrics.forEach(([label,n,c],i)=>{const x=0.45+i*3.13;rect(s,x,1.8,2.98,0.95,WHITE,"E1DDEA");txt(s,String(n),x+0.15,1.92,2.7,0.43,26,c,true);txt(s,label,x+0.15,2.42,2.7,0.25,11,GREY);});
          summaries.slice(offset,offset+15).forEach((v,i)=>{const x=0.45+Math.floor(i/5)*4.17,y=3.0+(i%5)*0.77;rect(s,x,y,4.02,0.67,WHITE,"E1DDEA");txt(s,v.branch.name,x+0.12,y+0.08,3.78,0.28,11,PURPLE,true);txt(s,v.confirmed.length?`${v.confirmed.length} final · ${v.entries.length-v.confirmed.length} draft`:v.entries.length?"Hanya draft":"Belum ada analisis",x+0.12,y+0.37,3.78,0.23,10,v.confirmed.length?GREEN:v.entries.length?AMBER:GREY);});
        }
        // Satu catatan final terbaru per cabang; seluruh catatan tetap tersimpan di aplikasi.
        const cards=active.map(v=>({...v,d:normalizeAnalisis(v.confirmed[0].data)}));
        // R3: ukur baris berdasarkan lebar kolom, tanpa pemotongan karakter.
        // Coba beberapa ukuran dan layout, lalu pilih yang membutuhkan halaman paling sedikit.
        const wrapCtx = document.createElement("canvas").getContext("2d");
        const bulletLines = items => items.filter(x => clean(x)).map(x => `• ${String(x).trim()}`).join("\n");
        const labeled = (label, value) => clean(value) ? `${label}: ${String(value).trim()}` : "";
        const joinLines = items => items.filter(x => clean(x)).join("\n");
        const digestLeft = 0.45, digestWidth = 12.43, colGap = 0.18;
        const pageTop = 2.09, pageBottom = 6.84, pad = 0.16, gap = 0.13;
        const labelH = 0.23, fixedH = pad * 2 + labelH + 0.09;
        function wrapDigest(value, font, width) {
          if (wrapCtx) wrapCtx.font = `${font * 96 / 72}px Aptos, Arial, sans-serif`;
          const fits = t => wrapCtx ? wrapCtx.measureText(t).width <= width * 96 * 0.91
            : Array.from(t).length <= Math.floor(width * 72 / (font * 0.65));
          const lines = [];
          String(value ?? "").replace(/\r\n?/g, "\n").split("\n").forEach(paragraph => {
            let line = "";
            const words = paragraph.trim().split(/\s+/).filter(Boolean);
            if (!words.length) { if (lines.length && lines[lines.length-1] !== "") lines.push(""); return; }
            for (const word of words) {
              if (line && fits(`${line} ${word}`)) { line += ` ${word}`; continue; }
              if (line) { lines.push(line); line = ""; }
              if (!fits(word)) {
                let part = "";
                for (const ch of Array.from(word)) {
                  if (part && !fits(part + ch)) { lines.push(part); part = ""; }
                  part += ch;
                }
                line = part;
              } else line = word;
            }
            if (line) lines.push(line);
          });
          while (lines[lines.length-1] === "") lines.pop();
          return lines;
        }
        // Keep complete paragraphs and recommendation groups together whenever they fit.
        // If a single paragraph exceeds an entire column, split at wrapped lines;
        // no character is discarded. Fixed type size across all branches.
        function paginateDigest(fields, font, cols) {
          const w = (digestWidth - (cols - 1) * colGap) / cols;
          const textW = w - 0.42, lineH = font * 1.28 / 72;
          const maxLines = Math.floor((pageBottom-pageTop-fixedH)/lineH);
          const pages = [[]]; let col = 0, y = pageTop;
          function nextColumn() { if (++col === cols) { col = 0; pages.push([]); } y = pageTop; }
          for (const [label,value,color] of fields) {
            const groups = String(value).replace(/\r\n?/g,"\n").split(/\n\s*\n/).filter(t=>clean(t));
            let pending = groups.flatMap(group => {
              const lines = wrapDigest(group,font,textW);
              if (lines.length <= maxLines) return [lines];
              // Oversize groups are continued on the next column or page.
              return Array.from({length:Math.ceil(lines.length/maxLines)},(_,i)=>lines.slice(i*maxLines,(i+1)*maxLines));
            });
            let partNo=0;
            while(pending.length) {
              const cap = Math.floor((pageBottom-y-fixedH+1e-8)/lineH);
              if (cap < 1 || pending[0].length > cap) { nextColumn(); continue; }
              const lines = pending.shift().slice();
              while(pending.length && lines.length+1+pending[0].length <= cap) lines.push("",...pending.shift());
              const h=fixedH+lines.length*lineH;
              pages[pages.length-1].push({label:partNo++ ? `${label} (LANJUTAN)` : label,color,lines,x:digestLeft+col*(w+colGap),y,w,h,textW,lineH});
              y+=h+gap;
            }
          }
          return {pages,font,cols};
        }
        function chooseDigest(fields) {
          const variants=[paginateDigest(fields,12,2),paginateDigest(fields,12,1)];
          variants.sort((a,b)=>a.pages.length-b.pages.length || b.cols-a.cols);
          return variants[0];
        }
        function digestMetrics(v) {
          const r = rowsWithSafeMedia.find(r => String(r.branch.id) === String(v.branch.id));
          const pct = n => n == null || !Number.isFinite(Number(n)) ? "—" : `${Math.round(Number(n)*1000)/10}%`;
          return [["SKOR SOP",r?.sopScore == null ? "—" : `${r.sopScore}%`], ["KESEHATAN STOK",pct(r?.kesPct)], ["SERVICE RATIO",pct(r?.svcRatio)]];
        }
        cards.forEach(v => {
          const d = v.d;
          const facts = d.fakta.filter(f => f?.kepastian !== "dugaan" && clean(f?.isi));
          const chosen = d.versiWorkspace >= 3 ? facts.filter(f => f.ppt) : facts.filter(f => f.menonjol);
          const evidence = chosen.length ? bulletLines(chosen.map(f => f.isi)) : "";
          const plan = d.rencana || {};
          const mainPlan = joinLines([plan.dipilih, labeled("PIC", plan.pendamping), clean(plan.durasi) ? `Durasi: ${plan.durasi} minggu` : "", labeled("Ukuran keberhasilan", plan.ukuran)]);
          const additional = d.rencanaTambahan.filter(r => r && [r.dipilih,r.pendamping,r.durasi,r.ukuran].some(x => clean(x))).map((r,i) => joinLines([`${i+1}. ${clean(r.dipilih) || "Rekomendasi"}`, labeled("PIC",r.pendamping), labeled("Target evaluasi",r.durasi), labeled("Indikator keberhasilan",r.ukuran)]));
          const fields = [];
          if (clean(evidence)) fields.push(["BUKTI UTAMA", evidence, GREEN]);
          if (clean(d.pptRingkas) && clean(d.pptRingkas) !== clean(d.kesimpulan)) fields.push(["RINGKASAN KHUSUS PPT", d.pptRingkas, PURPLE]);
          fields.push(["KESIMPULAN AUDITOR", d.kesimpulan || d.pptRingkas, PURPLE]);
          if (clean(mainPlan)) fields.push(["TINDAK LANJUT", mainPlan, PURPLE]);
          additional.forEach((value,i)=>fields.push([`REKOMENDASI ${i+1}`, value, PURPLE]));
          // Hanya ringkasan anonim yang dipilih auditor untuk dokumentasi;
          // jangan ekspor identitas/peran, bukti mentah, atau catatan wawancara lain.
          const insights = (d.insightWawancara || []).filter(x => x?.laporan === true && clean(x.ringkasan));
          if (insights.length) fields.push(["INSIGHT WAWANCARA — TERPISAH DARI TEMUAN AUDIT", bulletLines(insights.map(x => `[${clean(x.jenis) || "Informasi"}] ${x.ringkasan} — Validasi: ${clean(x.validasi) || "Disampaikan narasumber"}${clean(x.divisi) ? ` | Divisi tujuan: ${x.divisi}` : ""}`)), GREEN]);
          if (d.eskalasi) fields.push(["ESKALASI MANAJEMEN", d.diminta || "Eskalasi ditandai; dukungan belum dirinci", AMBER]);
          if (bulletLines(d.belumDiketahui)) fields.push(["BATAS BUKTI", bulletLines(d.belumDiketahui), AMBER]);
          const {pages,font} = chooseDigest(fields.filter(f=>clean(f[1])));
          pages.forEach((blocks, i) => {
            const s = base("ANALISIS TOKO | EXECUTIVE DIGEST", v.branch.name,
              `Analisis & Tindak Lanjut · Halaman ${i+1}/${pages.length} · ${d.keyakinan === "fakta" ? "Fakta" : "Dugaan"} · ${v.confirmed.length} catatan final (terbaru ditampilkan)`);
            const metrics = digestMetrics(v), mw = (digestWidth-2*colGap)/3;
            metrics.forEach(([label,value],j)=>{
              const x=digestLeft+j*(mw+colGap);
              rect(s,x,1.68,mw,0.32,"EAE5F3");
              txt(s,label,x+0.12,1.755,mw-1.35,0.18,9,PURPLE,true);
              s.addText(value,{x:x+mw-1.18,y:1.71,w:1.05,h:0.25,fontFace:"Arial",fontSize:12,bold:true,color:PURPLE,align:"right",valign:"middle",margin:0});
            });
            blocks.forEach(block => {
              const {x,y,w,h,textW,lineH} = block;
              rect(s,x,y,w,h,WHITE,"E1DDEA");
              rect(s,x,y,0.055,h,block.color);
              txt(s,block.label,x+0.20,y+pad,w-0.40,labelH,11,block.color,true);
              // One editable text box per block. Metadata is a separate, subordinate run.
              const bodyRuns=block.lines.map((line,j)=>({text:line || " ",options:{breakLine:j<block.lines.length-1,
                bold:/^(PIC|Durasi|Target evaluasi|Indikator keberhasilan|Ukuran keberhasilan):/.test(line)}}));
              s.addText(bodyRuns,{x:x+0.20,y:y+pad+labelH+0.09,w:textW,h:block.lines.length*lineH+0.05,
                fontSize:font,color:DESIGN.body,margin:0,valign:"top",wrap:false,lineSpacing:font*1.28,paraSpaceAfter:0});
            });
          });
        });
      }

      // ── Kesimpulan & Rekomendasi Audit ──
      {
        const s = newSlide();
        addGradientHeader(s, 1.15);
        s.addText("KESIMPULAN & REKOMENDASI AUDIT", { x: 0.4, y: 0.15, w: 9, h: 0.5, fontSize: 22, bold: true, color: WHITE, margin: 0 });
        s.addText([
          { text: `\u{1F4C5}  Periode Audit: ${periodeLabel(period)}`, options: { fontSize: 12, color: "E4DCFF", bold: true } },
          { text: "     |     ", options: { fontSize: 12, color: "8A7BC2" } },
          { text: `\u{1F3EA}  Total Cabang Diaudit: ${auditedRows.length} Cabang`, options: { fontSize: 12, color: "E4DCFF", bold: true } },
        ], { x: 0.4, y: 0.72, w: 9, h: 0.35, margin: 0 });
        addLogo(s, 11.3, 0.32);

        function ribbon(x, w, icon, title) {
          s.addShape(pptx.ShapeType.roundRect, { x: x + 0.42, y: 1.32, w: w - 0.42, h: 0.44, rectRadius: 0.07, fill: { color: PURPLE } });
          s.addShape(pptx.ShapeType.ellipse, { x, y: 1.21, w: 0.64, h: 0.64, fill: { color: WHITE }, line: { color: PURPLE, width: 1.5 } });
          s.addText(icon, { x, y: 1.21, w: 0.64, h: 0.64, fontSize: 19, align: "center", valign: "middle", margin: 0 });
          s.addText(title, { x: x + 0.76, y: 1.32, w: w - 0.85, h: 0.44, fontSize: 12.5, bold: true, color: WHITE, valign: "middle", margin: 0 });
        }

        const lx = 0.3, lw = 6.25;
        ribbon(lx, lw, "\u{1F4CB}", "KESIMPULAN AUDIT");
        s.addShape(pptx.ShapeType.roundRect, { x: lx, y: 1.95, w: lw, h: 4.85, rectRadius: 0.08, fill: { color: "FBFAFF" }, line: { color: "EDE9F7", width: 1 } });

        s.addText("KONDISI UMUM", { x: lx + 0.2, y: 2.08, w: lw - 0.4, h: 0.25, fontSize: 10, bold: true, color: PURPLE, margin: 0 });
        const kondisiUmum = [
          { b: `${auditedRows.length} cabang`, r: " diaudit sesuai ruang lingkup audit." },
          { b: `${kondisiSangatBaik + kondisiBaik}/${auditedRows.length} cabang`, r: " kondisi baik (stok & inventaris)." },
          { b: kepatuhanAvg !== null ? `${Math.round(kepatuhanAvg * 100)}%` : "\u2014", r: " kepatuhan SOP operasional." },
        ];
        kondisiUmum.forEach((item, i) => {
          const yy = 2.36 + i * 0.42;
          s.addText("\u2713", { x: lx + 0.2, y: yy, w: 0.25, h: 0.36, fontSize: 10, bold: true, color: PURPLE, margin: 0 });
          s.addText([
            { text: item.b, options: { bold: true, color: PURPLE } },
            { text: item.r, options: {} },
          ], { x: lx + 0.48, y: yy - 0.03, w: lw - 0.7, h: 0.42, fontSize: 9.8, color: "333333", valign: "top", margin: 0 });
        });

        s.addText("HASIL AUDIT", { x: lx + 0.2, y: 3.72, w: lw - 0.4, h: 0.25, fontSize: 10, bold: true, color: PURPLE, margin: 0 });
        const hasilAudit = [
          { c: PURPLE, n: auditedRows.length, l: "Cabang Diaudit" },
          { c: GREEN, n: kondisiSangatBaik + kondisiBaik, l: "Cabang Kondisi Baik" },
          { c: AMBER, n: kondisiPerhatian, l: "Cabang Perlu Perhatian" },
          { c: RED, n: kondisiBerisiko, l: "Cabang Risiko Tinggi" },
        ];
        hasilAudit.forEach((h, i) => {
          const yy = 3.98 + i * 0.34;
          s.addShape(pptx.ShapeType.roundRect, { x: lx + 0.2, y: yy, w: 0.28, h: 0.28, rectRadius: 0.06, fill: { color: h.c } });
          s.addText(String(h.n), { x: lx + 0.2, y: yy, w: 0.28, h: 0.28, fontSize: 9.5, bold: true, color: WHITE, align: "center", valign: "middle", margin: 0 });
          s.addText(h.l, { x: lx + 0.58, y: yy + 0.02, w: 2.6, h: 0.26, fontSize: 9, bold: true, color: "333333", valign: "middle", margin: 0 });
        });

        s.addText("TEMUAN DOMINAN", { x: lx + 0.2, y: 5.42, w: lw - 0.4, h: 0.25, fontSize: 10, bold: true, color: PURPLE, margin: 0 });
        const dominanW = (lw - 0.4) / 5;
        (top5Domain.length ? top5Domain : ["Tidak ada temuan signifikan"]).slice(0, 5).forEach((label, i) => {
          const xx = lx + 0.2 + i * dominanW;
          s.addShape(pptx.ShapeType.ellipse, { x: xx + dominanW / 2 - 0.28, y: 5.72, w: 0.56, h: 0.56, fill: { color: PURPLE } });
          s.addText("\u26A0\uFE0F", { x: xx + dominanW / 2 - 0.28, y: 5.72, w: 0.56, h: 0.56, fontSize: 16, align: "center", valign: "middle", margin: 0 });
          s.addText(label, { x: xx + 0.03, y: 6.32, w: dominanW - 0.06, h: 0.42, fontSize: 8.3, bold: true, color: "333333", align: "center", margin: 0 });
        });

        const rx = 6.78, rw = 6.0;
        ribbon(rx, rw, "\u{1F3AF}", "REKOMENDASI");
        s.addShape(pptx.ShapeType.roundRect, { x: rx, y: 1.95, w: rw, h: 4.85, rectRadius: 0.08, fill: { color: "FBFAFF" }, line: { color: "EDE9F7", width: 1 } });

        const stokBermasalah = rowsWithSafeMedia.filter((r) => r.kesPct !== null && r.kesPct < 0.7).map((r) => r.branch.name);
        const keuBermasalah = rowsWithSafeMedia.filter((r) => r.sisa !== null && r.sisa < 0).map((r) => r.branch.name);

        const rekBlocks = [
          {
            bg: "E9F7EF", c: GREEN, icon: "\u{1F4C5}", t: "JANGKA PENDEK (0-30 HARI)",
            items: [
              stokBermasalah.length ? `${stokBermasalah.length} cabang perlu selesaikan selisih stok: ${stokBermasalah.slice(0, 3).join(", ")}${stokBermasalah.length > 3 ? ", dst." : "."}` : "Menyelesaikan seluruh selisih stok yang tercatat.",
              keuBermasalah.length ? `${keuBermasalah.length} cabang perlu tindak lanjut kas kecil minus: ${keuBermasalah.slice(0, 3).join(", ")}${keuBermasalah.length > 3 ? ", dst." : "."}` : "Memastikan seluruh saldo kas kecil dalam kondisi aman.",
              "Melakukan penataan ulang area display & pricetag yang belum lengkap.",
            ],
          },
          {
            bg: "FDF3E0", c: AMBER, icon: "\u{1F5D3}\uFE0F", t: "JANGKA MENENGAH (1-3 BULAN)",
            items: [
              kondisiBerisiko > 0 ? `${kondisiBerisiko} cabang berisiko tinggi perlu monitoring intensif.` : "Menjaga konsistensi cabang yang sudah berada dalam kondisi baik.",
              "Melakukan stock opname berkala di seluruh cabang.",
              top5Domain.length ? `Melaksanakan refresh SOP untuk kategori \"${top5Domain[0]}\" ke seluruh tim toko.` : "Melaksanakan refresh SOP ke seluruh tim toko.",
            ],
          },
          {
            bg: "EEEAFB", c: PURPLE, icon: "\u{1F4C8}", t: "JANGKA PANJANG",
            items: [
              "Digitalisasi monitoring audit di seluruh cabang.",
              "Membangun dashboard kesehatan stok company-wide.",
              "Evaluasi KPI Store Leader berdasarkan hasil audit bulanan.",
              "Monitoring temuan berulang (repeat finding) tiap bulan.",
            ],
          },
        ];
        let ry = 2.1;
        rekBlocks.forEach((b) => {
          const bh = 0.42 + b.items.length * 0.36;
          s.addShape(pptx.ShapeType.roundRect, { x: rx + 0.15, y: ry, w: rw - 0.3, h: bh, rectRadius: 0.06, fill: { color: b.bg } });
          s.addShape(pptx.ShapeType.roundRect, { x: rx + 0.15, y: ry, w: 0.05, h: bh, fill: { color: b.c } });
          s.addText(`${b.icon}  ${b.t}`, { x: rx + 0.35, y: ry + 0.08, w: rw - 0.6, h: 0.28, fontSize: 10, bold: true, color: b.c, margin: 0 });
          s.addText(b.items.map((t) => ({ text: t, options: { bullet: true, breakLine: true, paraSpaceAfter: 3 } })), { x: rx + 0.4, y: ry + 0.38, w: rw - 0.65, h: b.items.length * 0.36, fontSize: 9, color: "333333", margin: 0 });
          ry += bh + 0.13;
        });

        s.addShape(pptx.ShapeType.rect, { x: 0, y: 7.0, w: 12.6, h: 0.5, fill: { color: PURPLE } });
        s.addText("\u{1F4A1} RINGKASAN EKSEKUTIF:", { x: 0.3, y: 7.0, w: 2.3, h: 0.5, fontSize: 9.5, bold: true, color: GOLD, valign: "middle", margin: 0 });
        const kesInfo = kesNow !== null ? kesehatanStatusInfo(kesNow) : null;
        const kepInfo = kepatuhanAvg !== null ? kategoriInfo(kepatuhanAvg) : null;
        const eksekutif = [
          kesInfo ? `Kesehatan Stok: ${kesInfo.lbl} (${Math.round(kesNow * 100)}%)` : "Kesehatan Stok: belum ada data",
          kepInfo ? `Kepatuhan SOP: ${kepInfo.lbl} (${Math.round(kepatuhanAvg * 100)}%)` : "Kepatuhan SOP: belum ada data",
          `Risiko Cabang: ${kondisiBerisiko > 0 ? kondisiBerisiko + " cabang perlu perhatian" : "Aman"}`,
          `Tindak Lanjut: ${totalTemuanKepatuhan > 0 ? totalTemuanKepatuhan + " temuan perlu dituntaskan" : "Tidak ada temuan terbuka"}`,
        ].join("    \u2022    ");
        s.addText(eksekutif, { x: 2.7, y: 7.0, w: 9.6, h: 0.5, fontSize: 8.7, color: "E4DCFF", valign: "middle", margin: 0 });
      }

      // ── Terima kasih ──
      {
        const s = newSlide();
        addGradientBackground(s);
        addLogo(s, 11.3, 0.3);
        s.addShape(pptx.ShapeType.rect, { x: 11.05, y: 0.32, w: 0.014, h: 0.5, fill: { color: "8a7bc2" } });

        for (let i = 0; i < 4; i++) {
          for (let j = 0; j < 3; j++) {
            s.addShape(pptx.ShapeType.ellipse, { x: 0.3 + i * 0.16, y: 0.3 + j * 0.16, w: 0.04, h: 0.04, fill: { color: "FFFFFF" } });
          }
        }
        for (let i = 0; i < 3; i++) {
          for (let j = 0; j < 3; j++) {
            s.addShape(pptx.ShapeType.ellipse, { x: 12.4 + i * 0.16, y: 4.7 + j * 0.16, w: 0.04, h: 0.04, fill: { color: "FFFFFF" } });
          }
        }

        s.addShape(pptx.ShapeType.ellipse, { x: 6.07, y: 0.65, w: 1.2, h: 1.2, fill: { color: "1f1147" }, line: { color: GOLD, width: 2.5 } });
        s.addText("\u{1F4CB}", { x: 6.07, y: 0.65, w: 1.2, h: 1.2, fontSize: 40, align: "center", valign: "middle", margin: 0 });

        s.addText("TERIMA KASIH", { x: 0, y: 2.15, w: 13.33, h: 1.0, align: "center", fontSize: 52, color: WHITE, bold: true, margin: 0 });

        s.addShape(pptx.ShapeType.rect, { x: 1.2, y: 3.35, w: 4.5, h: 0.018, fill: { color: GOLD } });
        s.addShape(pptx.ShapeType.triangle, { x: 6.43, y: 3.32, w: 0.24, h: 0.14, fill: { color: PURPLE_LIGHT }, line: { color: GOLD, width: 1.25 }, rotate: 180 });
        s.addShape(pptx.ShapeType.rect, { x: 7.63, y: 3.35, w: 4.5, h: 0.018, fill: { color: GOLD } });

        s.addText([
          { text: "Divisi ", options: { color: WHITE } },
          { text: "Audit Internal", options: { color: GOLD, bold: true } },
          { text: " \u2014 PT. KLA Teknologi Indonesia", options: { color: WHITE } },
        ], { x: 0, y: 3.6, w: 13.33, h: 0.4, align: "center", fontSize: 15, margin: 0 });

        const values = [
          { icon: "\u{1F3AF}", label: "INTEGRITAS", desc: "Menjaga kejujuran dan\nobjektivitas dalam setiap audit" },
          { icon: "\u{1F6E1}\u{FE0F}", label: "PROFESIONALISME", desc: "Bekerja cermat, independen,\ndan sesuai standar terbaik" },
          { icon: "\u{1F4C8}", label: "PERBAIKAN BERKELANJUTAN", desc: "Terus memberikan nilai tambah\nuntuk kemajuan perusahaan" },
        ];
        const vw = 13.33 / 3;
        values.forEach((v, i) => {
          const vx = i * vw;
          s.addShape(pptx.ShapeType.ellipse, { x: vx + 0.55, y: 5.55, w: 0.75, h: 0.75, fill: { color: "1f1147" }, line: { color: GOLD, width: 2 } });
          s.addText(v.icon, { x: vx + 0.55, y: 5.55, w: 0.75, h: 0.75, fontSize: 24, align: "center", valign: "middle", margin: 0 });
          s.addText(v.label, { x: vx + 1.45, y: 5.6, w: vw - 1.6, h: 0.3, fontSize: 12, bold: true, color: GOLD, margin: 0 });
          s.addText(v.desc, { x: vx + 1.45, y: 5.92, w: vw - 1.6, h: 0.6, fontSize: 10.5, color: "D8D2EC", margin: 0 });
          if (i < 2) s.addShape(pptx.ShapeType.rect, { x: vx + vw - 0.15, y: 5.6, w: 0.012, h: 1.1, fill: { color: "6b5f96" } });
        });
      }

      allSlideRefs.forEach((s, i) => {
        s.addShape(pptx.ShapeType.ellipse, { x: 12.52, y: 6.99, w: 0.36, h: 0.36, fill: { color: PURPLE }, line: { color: GOLD, width: 1.25 } });
        s.addText(String(i + 1), { x: 12.52, y: 6.99, w: 0.36, h: 0.36, fontSize: 12.5, bold: true, color: WHITE, align: "center", valign: "middle", margin: 0 });
      });

      setProgress("Menyimpan file\u2026");
      await pptx.writeFile({ fileName: `Laporan Audit ${periodeLabel(period)}.pptx` });
      setDone(true);
    } catch (err) {
      setError("Gagal membuat laporan: " + err.message);
    } finally {
      setGenerating(false);
      setProgress("");
    }
  }

  return (
    <div style={{ flex: 1 }}>
      <div style={{ background: "var(--surface)", padding: "18px 28px", borderBottom: "1px solid var(--border)" }}>
        <div className="display" style={{ fontSize: 20, fontWeight: 600 }}>Laporan Bulanan</div>
        <div style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>Generate presentasi PPT gabungan semua modul, otomatis dari data audit</div>
      </div>

      <div style={{ padding: 24, maxWidth: 560 }}>
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 24 }}>
          <label style={{ display: "block", fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)", marginBottom: 6 }}>Periode Laporan</label>
          <div style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 8, padding: "4px 6px", width: "fit-content", marginBottom: 20 }}>
            <button className="btn-ghost" onClick={() => changePeriod(-1)} style={{ padding: "6px 10px" }}>{"<"}</button>
            <div className="mono" style={{ fontWeight: 600, minWidth: 150, textAlign: "center", fontSize: 14 }}>{periodeLabel(period)}</div>
            <button className="btn-ghost" onClick={() => changePeriod(1)} style={{ padding: "6px 10px" }}>{">"}</button>
          </div>

          <label style={{ display: "block", fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)", marginBottom: 6 }}>Cabang</label>
          <div style={{ marginBottom: 20 }}>
            <BranchMultiSelect
              branches={allBranches}
              selectedIds={selectedBranchIds}
              onChange={(ids) => {
                setSelectedBranchIds(ids);
                setShowPicker(false);
                setPendingMultiAudit([]);
                setMultiAuditChoices({});
                setDone(false);
              }}
            />
          </div>

          {error && <div style={{ background: "var(--danger-bg)", border: "1px solid rgba(248,113,113,0.35)", color: "var(--danger-text)", padding: "10px 14px", borderRadius: 8, fontSize: 13, marginBottom: 16 }}>{error}</div>}
          {done && !generating && <div style={{ background: "var(--success-bg)", border: "1px solid rgba(26,158,110,0.35)", color: "var(--success-text)", padding: "10px 14px", borderRadius: 8, fontSize: 13, marginBottom: 16 }}>&#10003; Laporan berhasil dibuat & didownload.</div>}

          {showPicker ? (
            <div>
              <div style={{ background: "var(--warning-bg, #fdf6e3)", border: "1px solid rgba(176,114,18,0.35)", color: "var(--warning-text, #b07212)", padding: "10px 14px", borderRadius: 8, fontSize: 13, marginBottom: 14 }}>
                {pendingMultiAudit.length} cabang punya lebih dari 1 audit bulan ini di beberapa modul. Pilih audit mana yang mau dipakai buat laporan ini sebelum lanjut.
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
                {pendingMultiAudit.map((p) => {
                  const key = `${p.branchId}|${p.moduleKey}`;
                  return (
                    <div key={key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 10, padding: "10px 14px" }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{p.branchName}</div>
                        <div style={{ fontSize: 11, color: "var(--text-faint)" }}>{p.moduleLabel}</div>
                      </div>
                      <select
                        className="input"
                        style={{ width: 220 }}
                        value={multiAuditChoices[key] || p.options[0]?.id || ""}
                        onChange={(e) => setMultiAuditChoices((prev) => ({ ...prev, [key]: e.target.value }))}
                      >
                        {p.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                      </select>
                    </div>
                  );
                })}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn-ghost" onClick={() => { setShowPicker(false); setPendingMultiAudit([]); }}>Batal</button>
                <button
                  className="btn"
                  style={{ flex: 1 }}
                  onClick={() => {
                    const filled = { ...multiAuditChoices };
                    pendingMultiAudit.forEach((p) => {
                      const key = `${p.branchId}|${p.moduleKey}`;
                      if (!filled[key]) filled[key] = p.options[0]?.id;
                    });
                    setMultiAuditChoices(filled);
                    generate(filled);
                  }}
                >
                  Lanjutkan Export
                </button>
              </div>
            </div>
          ) : (
            <>
              <button className="btn" disabled={generating} onClick={() => generate()} style={{ width: "100%" }}>
                {generating ? (progress || "Memproses\u2026") : "Generate Laporan PPT"}
              </button>
              <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 10 }}>
                Proses ini bisa makan waktu beberapa detik sampai 1-2 menit tergantung jumlah cabang & foto temuan. Jangan tutup halaman selagi proses berjalan. Kalau ada cabang dengan lebih dari 1 audit bulan ini, kamu akan diminta memilih dulu sebelum laporan dibuat.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
