import { useState, useEffect } from "react";
import { supabase } from "../lib/supabaseClient";
import { calcWeightedFromRecord, CATS, CONDITION_ITEMS, isLegacyChecklistRecord, listFailedItems, nowPeriode, periodeLabel, addMonthsToPeriod } from "../lib/sopConfig";
import { kesehatanStatusInfo, serviceStatusInfo, laptopStatusInfo } from "../lib/stokConfig";
import { INVENTARIS_CATEGORIES } from "./AuditInventaris";
import { bentukPerItem, statusKategori } from "../lib/format-ba";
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

function cleanHex(c, fallback = PURPLE) {
  const s = String(c || "").replace("#", "").trim();
  return /^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(s) ? s : fallback;
}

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
  { key: "keu", label: "Audit Kas Kecil" },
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
  const v = (Number(pct) || 0) * 100;
  if (v >= 90) return { lbl: "Sangat Baik", color: "1a9e6e" };
  if (v >= 80) return { lbl: "Baik", color: "2f9e46" };
  if (v >= 70) return { lbl: "Cukup", color: "b07212" };
  return { lbl: "Perlu Perbaikan", color: "a32020" };
}
function countSopTemuan(sopRecord) {
  if (!sopRecord) return 0;
  return listFailedItems(sopRecord.data).length;
}
function countStokTemuan(stokRecord) {
  if (!stokRecord || stokRecord.data?.tidak_visit) return 0;
  return Number(stokRecord.data?.temuan_count) || 0;
}
// Kategori Inventaris yang konsepnya tumpang tindih sama item 🔧 "Kondisi Aset/Fasilitas"
// di checklist SOP — dikecualikan di sini biar nggak ke-hitung dobel sama kondisiTemuan.
const OVERLAP_INVENTARIS_CATS = ["Penerangan", "Furniture & Fixture", "Listrik & Utilitas"];
function countRusakNonOverlap(inventarisData) {
  if (!inventarisData) return 0;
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
      existing.addEventListener("load", () => {
        if (window.PptxGenJS) resolve(window.PptxGenJS);
        else reject(new Error("pptxgenjs dimuat tapi tidak ditemukan di window."));
      });
      existing.addEventListener("error", () => {
        existing.remove();
        reject(new Error("Gagal memuat pustaka pptxgenjs dari CDN."));
      });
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
    script.onerror = () => {
      script.remove();
      reject(new Error("Gagal memuat pustaka pptxgenjs dari CDN. Cek koneksi internet."));
    };
    document.head.appendChild(script);
  });
}

// Pre-fetch & validasi foto bukti sebelum masuk ke PPTX supaya gambar rusak / 404 / 0-byte
// tidak ikut masuk ke arsip .pptx dan memicu [Repaired] di PowerPoint.
async function preloadValidImages(urls) {
  const uniqueUrls = [...new Set((urls || []).filter((u) => typeof u === "string" && /^https?:\/\//i.test(u.trim())))];
  const cache = new Map();
  if (!uniqueUrls.length) return cache;

  await Promise.allSettled(
    uniqueUrls.map(async (url) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return;
        const blob = await res.blob();
        if (!blob || blob.size === 0 || !blob.type.startsWith("image/")) return;
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
          cache.set(url, dataUrl);
        }
      } catch {
        // Biarkan kosong di cache; slide akan menampilkan placeholder rapi
      } finally {
        clearTimeout(timer);
      }
    })
  );
  return cache;
}

// ── Temuan Berulang: helper (permintaan atasan) ──
const normTemuan = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function auditValid(rec) { return !!rec && !rec.data?.tidak_visit; }

function temuanMapOf(sopRec, invRec) {
  const map = new Map();
  const has = { sop: auditValid(sopRec), inv: auditValid(invRec) };
  let perItem;
  if (has.sop) {
    const notes = sopRec.data?.notes || {};
    listFailedItems(sopRec.data).forEach(({ key, text, catLabel }) => {
      map.set("sop|" + normTemuan(text), { src: "sop", text, cat: catLabel, note: notes[key] || "" });
    });
  }
  if (has.inv) {
    const cats = invRec.data?.categories || {};
    perItem = bentukPerItem(cats);
    Object.keys(cats).forEach((name) => {
      if (cats[name]?.status === "Rusak") {
        map.set("inv|" + normTemuan(name), { src: "inv", text: name.replace("|", " \u2013 "), cat: "Inventaris", note: cats[name].keterangan || "", perItem, catKey: "inv|" + normTemuan(name.split("|")[0]) });
      }
    });
  }
  return { map, has, perItem };
}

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

function punyaTemuan(t, v, k) {
  if (t.map.has(k)) return true;
  if (v.src === "inv" && t.perItem !== undefined && t.perItem !== v.perItem) {
    for (const x of t.map.values()) if (x.src === "inv" && x.catKey === v.catKey) return true;
  }
  return false;
}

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
        if (!hist[i].has[v.src]) continue;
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
  const [pendingMultiAudit, setPendingMultiAudit] = useState([]);
  const [multiAuditChoices, setMultiAuditChoices] = useState({});
  const [showPicker, setShowPicker] = useState(false);
  const [allBranches, setAllBranches] = useState([]);
  const [selectedBranchIds, setSelectedBranchIds] = useState(null);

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

      const trendPeriods = [];
      for (let i = 5; i >= 0; i--) trendPeriods.push(addMonths(period, -i));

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

      const groupedCur = {
        sop: groupByBranch(sopCurRes.data), svc: groupByBranch(svcCurRes.data), kes: groupByBranch(kesCurRes.data),
        keu: groupByBranch(keuCurRes.data), inv: groupByBranch(invCurRes.data),
      };
      const groupedPrev = {
        sop: groupByBranch(sopPrevRes.data), svc: groupByBranch(svcPrevRes.data), kes: groupByBranch(kesPrevRes.data),
        keu: groupByBranch(keuPrevRes.data), inv: groupByBranch(invPrevRes.data),
      };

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

      // ── Ringkasan company-wide ──
      const auditedRows = rows.filter((r) => r.sopScore !== null && !r.sopCur?.data?.cabang_baru);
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

      const avgSvc = (list) => { const v = list.filter((x) => x !== null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
      const svcNow = avgSvc(rows.filter((r) => !r.svcCurDetail?.cabangBaru).map((r) => r.svcRatio));
      const svcPrevAvg = avgSvc(rows.filter((r) => !r.svcPrevDetail?.cabangBaru).map((r) => r.svcRatioPrev));
      const kesNow = avgSvc(rows.filter((r) => !r.kesCurDetail?.cabangBaru).map((r) => r.kesPct));
      const kesPrevAvg = avgSvc(rows.filter((r) => !r.kesPrevDetail?.cabangBaru).map((r) => r.kesPctPrev));

      const negBalanceNow = rows.filter((r) => r.sisa !== null && r.sisa < 0).length;
      const totalKasKeluar = rows.reduce((s, r) => s + r.pengeluaran, 0);
      const keuNowAvg = avgSvc(rows.filter((r) => !r.keuCurDetail?.cabangBaru).map((r) => r.keuCurDetail?.hasData && !r.keuCurDetail?.tidakVisit ? r.keuCurDetail.posisi : null));
      const keuPrevAvg = avgSvc(rows.filter((r) => !r.keuPrevDetail?.cabangBaru).map((r) => r.keuPrevDetail?.hasData && !r.keuPrevDetail?.tidakVisit ? r.keuPrevDetail.posisi : null));

      const kepatuhanRows = rows.filter((r) => r.kepatuhan !== null && !r.kepCurDetail?.cabangBaru);
      const kepatuhanAvg = kepatuhanRows.length ? kepatuhanRows.reduce((s, r) => s + r.kepatuhan, 0) / kepatuhanRows.length : null;

      const totalTemuanKepatuhan = rows.filter((r) => r.kepatuhan !== null && !r.kepCurDetail?.cabangBaru).reduce((s, r) => s + Math.round((1 - r.kepatuhan) * BASELINE), 0);

      const rankedSOP = [...auditedRows].filter((r) => !r.sopCur?.data?.cabang_baru).sort((a, b) => b.sopScore - a.sopScore);

      // Kumpulkan semua URL foto dari temuan dan validasi lebih dulu agar tidak ada gambar rusak di PPTX
      setProgress("Memvalidasi dokumentasi foto\u2026");
      const allPhotoUrls = [];
      rows.forEach((r) => {
        r.findings.forEach((f) => {
          (f.media || []).forEach((m) => {
            if (m && m.type !== "video" && m.url) allPhotoUrls.push(m.url);
          });
        });
      });
      const validImageMap = await preloadValidImages(allPhotoUrls);

      setProgress("Menyusun slide\u2026");

      // ══════════════ BUILD PPTX ══════════════
      const PptxGenJS = await loadPptxGenJS();
      const pptx = new PptxGenJS();
      pptx.layout = "LAYOUT_WIDE";
      pptx.author = "KLA Radar";
      pptx.title = `Laporan Audit Internal ${periodeLabel(period)}`;

      const allSlideRefs = [];
      function newSlide() {
        const s = pptx.addSlide();
        allSlideRefs.push(s);
        return s;
      }

      // Helper progress bar aman: mencegah roundRect dengan w <= 0 yang menghasilkan
      // nilai "Infinity" pada atribut XML PowerPoint dan memicu [Repaired].
      function addProgressBar(slide, x, y, w, h, ratio, trackColor, fillColor) {
        const radius = Math.min(h / 2, 0.04);
        slide.addShape(pptx.ShapeType.roundRect, {
          x, y, w, h, rectRadius: radius, fill: { color: cleanHex(trackColor, "DCD5F0") },
        });
        const pct = Math.max(0, Math.min(1, Number(ratio) || 0));
        if (pct > 0) {
          const fillW = Math.min(w, Math.max(h, w * pct));
          slide.addShape(pptx.ShapeType.roundRect, {
            x, y, w: fillW, h, rectRadius: radius, fill: { color: cleanHex(fillColor, PURPLE) },
          });
        }
      }

      function renderPhotoBox(slide, media, x, y, w, h, fallbackFontSize = 9) {
        const rawUrl = typeof media?.url === "string" ? media.url.trim() : "";
        const validData = rawUrl ? validImageMap.get(rawUrl) : null;
        if (validData) {
          try {
            slide.addImage({ data: validData, x, y, w, h, sizing: { type: "contain", w, h } });
            return;
          } catch {
            // Fallback ke kotak placeholder jika gagal disisipkan
          }
        }
        slide.addShape(pptx.ShapeType.rect, { x, y, w, h, fill: { color: "EDE9F5" }, line: { color: "DCD5F0", width: 0.75 } });
        slide.addText("Foto tidak tersedia", { x, y, w, h, align: "center", valign: "middle", fontSize: fallbackFontSize, italic: true, color: GREY, margin: 2 });
      }

      const PURPLE_DARK = "2E1465";
      const PURPLE_LIGHT = "5B2394";
      function addGradientHeader(slide, h) {
        const steps = 40;
        for (let i = 0; i < steps; i++) {
          const t = i / (steps - 1);
          const c = lerpColor(PURPLE_DARK, PURPLE_LIGHT, t);
          slide.addShape(pptx.ShapeType.rect, { x: (13.33 / steps) * i, y: 0, w: 13.33 / steps + 0.02, h, fill: { color: c } });
        }
        slide.addShape(pptx.ShapeType.rect, { x: 0, y: h, w: 13.33, h: 0.04, fill: { color: GOLD } });
      }
      function lerpColor(c1, c2, t) {
        const a = parseInt(c1, 16), b = parseInt(c2, 16);
        const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
        const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
        const r = Math.round(ar + (br - ar) * t), g = Math.round(ag + (bg - ag) * t), bl = Math.round(ab + (bb - ab) * t);
        return [r, g, bl].map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase();
      }

      function boldBullet(boldPart, restPart, color) {
        return [
          { text: String(boldPart ?? ""), options: { bullet: { code: "2022" }, bold: true, color: cleanHex(color, PURPLE) } },
          { text: String(restPart ?? ""), options: { breakLine: true, paraSpaceAfter: 8 } },
        ];
      }

      function textBar(pct) {
        const raw = Number(pct);
        const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
        const filled = Math.round(clamped * 5);
        return "\u25B0".repeat(filled) + "\u25B1".repeat(5 - filled);
      }

      function addLogo(slide, x, y) {
        slide.addText("KLA", { x, y, w: 1.9, h: 0.36, align: "right", fontSize: 19, bold: true, color: GOLD, margin: 0 });
        slide.addText("COMPUTER", { x, y: y + 0.33, w: 1.9, h: 0.22, align: "right", fontSize: 9, bold: true, color: WHITE, charSpacing: 1, margin: 0 });
      }

      function shortMonth(p) {
        const [y, m] = String(p || "").split("-");
        const names = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Ags", "Sep", "Okt", "Nov", "Des"];
        return (names[parseInt(m, 10) - 1] || m || "") + " " + String(y || "").slice(2);
      }

      function shortDate2(dateStr) {
        if (!dateStr) return "\u2014";
        const clean = String(dateStr).slice(0, 10);
        const d = new Date(clean + "T00:00:00");
        if (isNaN(d.getTime())) return "\u2014";
        return d.toLocaleDateString("id-ID", { day: "2-digit", month: "long", year: "numeric" });
      }

      function addTrendChart(s, x, y, w, h, trendArr, decimals) {
        const points = trendPeriods
          .map((p, i) => ({ label: shortMonth(p), value: trendArr[i] }))
          .filter((pt) => pt.value !== null && Number.isFinite(pt.value));
        if (points.length < 2) {
          s.addText("Data histori belum cukup buat nampilin tren.", { x, y, w, h, fontSize: 9, color: "999999", align: "center", valign: "middle" });
          return;
        }
        const vals = points.map((pt) => Number((pt.value * 100).toFixed(decimals)));
        const vMin = Math.min(...vals), vMax = Math.max(...vals);
        const pad = Math.max((vMax - vMin) * 0.25, decimals > 0 ? 0.5 : 3);
        const axisMin = vMin >= 0 ? Math.max(0, Math.floor(vMin - pad)) : Math.floor(vMin - pad);
        let axisMax = Math.ceil(vMax + pad);
        if (axisMax <= axisMin) axisMax = axisMin + 1;
        const cx = x + 0.05, cy = y + 0.05, cw = w - 0.1, ch = h - 0.1;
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
          chartArea: { fill: { color: "1A1530", transparency: 100 } },
          plotArea: { fill: { color: "1A1530", transparency: 100 } },
        });
      }

      function addTrendChartDual(s, x, y, w, h, trendArr1, trendArr2, label1, label2, decimals, fallbackArr) {
        const validPoints = trendPeriods
          .map((p, i) => ({ label: shortMonth(p), v1: trendArr1[i], v2: trendArr2[i] }))
          .filter((pt) => pt.v1 !== null && Number.isFinite(pt.v1) && pt.v2 !== null && Number.isFinite(pt.v2));

        if (validPoints.length < 2) {
          if (fallbackArr) {
            addTrendChart(s, x, y, w, h - 0.22, fallbackArr, decimals);
            s.addText(`Data gabungan (sebelum ${label1}/${label2} dipisah) \u2014 grafik 2 garis muncul otomatis begitu data baru sudah 2 bulan.`, { x, y: y + h - 0.22, w, h: 0.22, fontSize: 7, italic: true, color: "999999", align: "center", valign: "middle" });
            return;
          }
          s.addText("Data histori belum cukup buat nampilin tren.", { x, y, w, h, fontSize: 9, color: "999999", align: "center", valign: "middle" });
          return;
        }
        const labels = validPoints.map((pt) => pt.label);
        const vals1 = validPoints.map((pt) => Number((pt.v1 * 100).toFixed(decimals)));
        const vals2 = validPoints.map((pt) => Number((pt.v2 * 100).toFixed(decimals)));
        const allVals = [...vals1, ...vals2];
        const vMin = Math.min(...allVals), vMax = Math.max(...allVals);
        const pad = Math.max((vMax - vMin) * 0.25, decimals > 0 ? 0.05 : 3);
        const axisMin = vMin >= 0 ? Math.max(0, Math.floor((vMin - pad) * 100) / 100) : Math.floor((vMin - pad) * 100) / 100;
        let axisMax = Math.ceil((vMax + pad) * 100) / 100;
        if (axisMax <= axisMin) axisMax = axisMin + 0.1;
        const cx = x + 0.05, cy = y + 0.05, cw = w - 0.1, ch = h - 0.1;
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

      function addGradientBackground(slide) {
        const steps = 40;
        for (let i = 0; i < steps; i++) {
          const t = i / (steps - 1);
          const c = lerpColor(PURPLE_DARK, PURPLE_LIGHT, t);
          slide.addShape(pptx.ShapeType.rect, { x: (13.33 / steps) * i, y: 0, w: 13.33 / steps + 0.02, h: 7.5, fill: { color: c } });
        }
      }

      // ── 1. Cover ──
      {
        const s = newSlide();
        addGradientBackground(s);

        s.addText("KLA", { x: 10.9, y: 0.35, w: 2.1, h: 0.4, align: "right", fontSize: 20, bold: true, color: GOLD, margin: 0 });
        s.addText("COMPUTER", { x: 10.9, y: 0.72, w: 2.1, h: 0.25, align: "right", fontSize: 9, bold: true, color: WHITE, charSpacing: 1, margin: 0 });

        s.addText("K L A   C O M P U T E R", { x: 0, y: 2.15, w: 13.33, h: 0.4, align: "center", fontSize: 15, color: GOLD, bold: true, charSpacing: 3, margin: 0 });
        s.addText("REPORT MONTHLY", { x: 0, y: 2.55, w: 13.
