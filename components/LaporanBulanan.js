import { readMonthlyDisplay, performanceRows, reportTables, riskRowsFor, latestBA, stockSnapshot, valid, pct as reportPct, money as reportMoney, avg as reportAvg } from "../lib/monthlyReport";
import { useState, useEffect, useRef } from "react";
import { supabase } from "../lib/supabaseClient";
import { calcWeightedFromRecord, CATS, CONDITION_ITEMS, isLegacyChecklistRecord, listFailedItems, nowPeriode, periodeLabel, addMonthsToPeriod } from "../lib/sopConfig";
import { kesehatanStatusInfo, serviceStatusInfo, laptopStatusInfo } from "../lib/stokConfig";
import { INVENTARIS_CATEGORIES } from "./AuditInventaris";
import { bentukPerItem, statusKategori } from "../lib/format-ba";
import { normalizeAnalisis, KECUKUPAN_KONTROL, PELAKSANAAN_KONTROL, VALIDASI_PRAKTIK, CAKUPAN_PRAKTIK, masalahPengendalian, masalahBestPractice } from "./AnalisisToko";
import BranchMultiSelect from "./BranchMultiSelect";
import { sortBranches } from "../lib/branchOrder";
import { kpiItemsFor, calcKPI, totalKpiInfo } from "../lib/kpiConfig";

// ── Warna & style ──
const PURPLE = "21133F";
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
  { key: "keu", label: "Audit Kas Kecil" },
  { key: "inv", label: "Inventaris" },
  { key: "ba", label: "Berita Acara (Opname & Display)" },
];
function dateOfEntry(moduleKey, entry) {
  if (!entry) return null;
  return ["keu","ba"].includes(moduleKey) ? entry.audit_date : entry.data?.audit_date;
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
      el.onerror = error => { URL.revokeObjectURL(objUrl); reject(error); };
      el.src = objUrl;
    });
    const rawW=img.naturalWidth||img.width||800,rawH=img.naturalHeight||img.height||600;
    const scale=Math.min(1,1920/Math.max(rawW,rawH));
    const w=Math.max(1,Math.round(rawW*scale)),h=Math.max(1,Math.round(rawH*scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(objUrl);
    return { data: canvas.toDataURL("image/jpeg", 0.85), width:w, height:h };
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

// V3.1: normalize duplicate drawing IDs in the generated OOXML before download.
async function saveStablePptx(pptx, fileName) {
  if (!window.JSZip) {
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
      script.onload = resolve;
      script.onerror = () => reject(new Error("Gagal memuat validator PPTX (JSZip)."));
      document.head.appendChild(script);
    });
  }
  const zip = await window.JSZip.loadAsync(await pptx.write({ outputType: "arraybuffer" }));
  const parser = new DOMParser();
  const serializer = new XMLSerializer();
  for (const name of Object.keys(zip.files)) {
    if (!/\.(xml|rels)$/.test(name) || zip.files[name].dir) continue;
    const raw = await zip.file(name).async("string");
    const doc = parser.parseFromString(raw, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("XML PPTX tidak valid: " + name);
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue;
    const nodes = Array.from(doc.getElementsByTagNameNS("http://schemas.openxmlformats.org/presentationml/2006/main", "cNvPr"));
    const used = new Set();
    let next = Math.max(0, ...nodes.map(n => Number(n.getAttribute("id")) || 0)) + 1;
    let changed = false;
    for (const node of nodes) {
      const id = node.getAttribute("id");
      if (!id || used.has(id)) { node.setAttribute("id", String(next++)); changed = true; }
      used.add(node.getAttribute("id"));
    }
    if (changed) zip.file(name, serializer.serializeToString(doc));
  }
  const blob = await zip.generateAsync({type:"blob", compression:"DEFLATE", mimeType:"application/vnd.openxmlformats-officedocument.presentationml.presentation"});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Monthly Audit Review: only confirmed Analisis Toko, no writes to source audit records.
const reviewText = v => typeof v === "string" ? v.trim() : "";
const reviewPct = v => v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(1)}%`;
const reviewLabel = (opts, value) => opts.find(([key]) => key === value)?.[1] || "Belum ditentukan";
const reviewMean = values => { const valid = values.filter(v => Number.isFinite(v)); return valid.length ? valid.reduce((a,b)=>a+b,0)/valid.length : null; };

function buildMonthlyReview({period, branches, allBr, rows, analisisByBranch, sopHist, invHist, baRows, kpiRows, profiles, kepatuhanAvg, kesNow}) {
  const scoped = new Set(branches.map(b=>String(b.id)));
  const validSop = rows.filter(r=>auditValid(r.sopCur));
  const comparisonRows = rows.filter(r=>auditValid(r.sopCur)||auditValid(r.invCur)).map(r=>({branch:r.branch,...analisisBerulang(temuanMapOf(r.sopCur,r.invCur),riwayatCabang(r.branch.id,sopHist,invHist))}));
  const previous = comparisonRows.reduce((n,r)=>n+r.prevCount,0);
  const notRepeated = comparisonRows.reduce((n,r)=>n+r.diperbaiki.length,0);
  const dominant = new Map(), recurring = new Map();
  const add = (map, f, branch, streak=0) => {
    const key = `${f.src}|${normTemuan(f.text)}`;
    if (!map.has(key)) map.set(key,{key,text:f.text,source:f.src,branches:[],streak:0});
    const x=map.get(key); if(!x.branches.includes(branch)) x.branches.push(branch); x.streak=Math.max(x.streak,streak);
  };
  rows.forEach(r=>temuanMapOf(r.sopCur,r.invCur).map.forEach(f=>add(dominant,f,r.branch.name)));
  comparisonRows.forEach(r=>r.berulang.forEach(f=>add(recurring,f,r.branch.name,f.streak)));
  const sorted = map=>[...map.values()].sort((a,b)=>b.branches.length-a.branches.length||b.streak-a.streak||a.text.localeCompare(b.text));
  const patterns=sorted(recurring), findings=sorted(dominant);
  const cash=rows.filter(r=>r.sisa!==null&&r.sisa<0);
  const stock=rows.filter(r=>r.kesPct!==null&&r.kesPct<0.7);
  const service=rows.filter(r=>{const d=r.svcCurDetail;if(!d?.hasData||d.tidakVisit||d.cabangBaru)return false;return d.isLegacy?(d.totalUnit>0&&serviceStatusInfo(d.ratio).lbl==="Perlu Perhatian"):((d.totalUnitLaptop>0&&laptopStatusInfo(d.ratioLaptop).lbl==="Perlu Perhatian")||(d.totalUnitAksesoris>0&&serviceStatusInfo(d.ratioAksesoris).lbl==="Perlu Perhatian"));});
  const damaged=rows.filter(r=>auditValid(r.invCur)&&Object.values(r.invCur.data?.categories||{}).some(x=>x?.status==="Rusak"));
  const validBA=(baRows||[]).filter(e=>scoped.has(String(e.branch_id))&&!e.tidak_visit);
  const baBranches=new Set(validBA.map(e=>String(e.branch_id)));
  const stockLines=validBA.flatMap(e=>[...(Array.isArray(e.stock_opname_kat1)?e.stock_opname_kat1:[]),...(Array.isArray(e.stock_opname_kat2)?e.stock_opname_kat2:[])]).filter(r=>r&&reviewText(r.nama));
  const target=kpiItemsFor(period).find(k=>k.key==="coverage")?.target;
  const kpi=(kpiRows||[]).map(k=>{
    const name=(profiles||[]).find(p=>p.id===k.auditor_id)?.full_name||"Auditor";
    const {total,results}=calcKPI({coverage:k.realisasi_coverage,kepatuhan_sop:k.realisasi_kepatuhan_sop,temuan_berulang:k.realisasi_temuan_berulang,temuan_audit:k.realisasi_temuan_audit,ketepatan_laporan:k.realisasi_ketepatan_laporan},period);
    return {name,total,coverage:k.realisasi_coverage,temuan:k.realisasi_temuan_audit,detail:kpiItemsFor(period).map(item=>({label:item.short||item.label,target:item.targetIsPercent?`${item.target*100}%`:String(item.target),real:results[item.key]?.real,achievement:results[item.key]?.pctReal,weight:item.bobot,result:results[item.key]?.hasil}))};
  });
  const insights=[], controls=[], practices=[];
  const push=(arr,id,branch,title,body,selected,status="")=>{if(reviewText(body))arr.push({id,branch,title,body,status,selected});};
  let confirmedCount=0,draftCount=0;
  branches.forEach(b=>{
    const entries=analisisByBranch[b.id]||[];
    const entry=entries.find(e=>e.data?.dikonfirmasi===true);
    if(!entry){if(entries.length)draftCount++;return;}
    confirmedCount++;
    const d=normalizeAnalisis(entry.data);
    const prefix=String(b.id)+":"+String(entry.id);
    // Hanya materi untuk laporan dari analisis yang telah dikonfirmasi.
    const addBlock=(key,title,body,status="")=>push(insights,prefix+":"+key,b.name,title,body,true,status);
    const facts=d.fakta.filter(x=>x.ppt===true && (x.kepastian==="fakta"||!x.kepastian) && reviewText(x.isi));
    const hypotheses=d.fakta.filter(x=>x.ppt===true && x.kepastian==="dugaan" && reviewText(x.isi));
    addBlock("facts","Fakta audit",facts.map(x=>x.isi).join("\n"));
    addBlock("hypotheses","Dugaan awal",hypotheses.map(x=>x.isi).join("\n"));
    if(!reviewText(d.pptRingkas) && d.pola!==d.kesimpulan)addBlock("pattern","Pola yang diamati",d.pola);
    const summary=reviewText(d.ringkasanWawancaraPpt);
    addBlock("summary","Ringkasan wawancara",summary,"Keterangan narasumber");
    d.insightWawancara.filter(x=>x?.laporan===true && reviewText(x.ringkasan)).forEach((x,i)=>{
      const customer=x.peran==="Pelanggan";
      const body=[!summary.includes(reviewText(x.ringkasan))&&x.ringkasan,x.dampak&&"Dampak yang disampaikan — "+x.dampak,x.rekomendasi&&"Usulan — "+x.rekomendasi].filter(Boolean).join("\n");
      addBlock("interview:"+i,customer?"Pengalaman pelanggan":"Insight wawancara",body,(x.validasi||"Keterangan narasumber")+(customer?" · Pengalaman individu":""));
    });
    addBlock("analysis","Analisis auditor",reviewText(d.pptRingkas)||d.kesimpulan,d.keyakinan==="fakta"?"Fakta":"Dugaan awal");
    (d.evaluasiPengendalian||[]).forEach((x,i)=>{
      if(masalahPengendalian(x,d.fakta))return;
      const status=`Kecukupan: ${reviewLabel(KECUKUPAN_KONTROL,x.kecukupan)} · Pelaksanaan: ${reviewLabel(PELAKSANAAN_KONTROL,x.pelaksanaan)}`;
      push(controls,prefix+":control:"+i,b.name,`${x.area} — ${x.proses}`,[`Pengendalian: ${x.kontrol}`,status,x.bukti&&`Bukti/lingkup uji: ${x.bukti}`,x.kesimpulan&&`Kesimpulan auditor: ${x.kesimpulan}`].filter(Boolean).join("\n"),x.kecukupan!=="belum"||x.pelaksanaan!=="belum");
    });
    (d.bestPractice||[]).forEach((x,i)=>{
      if(masalahBestPractice(x,d.fakta))return;
      const status=reviewLabel(VALIDASI_PRAKTIK,x.validasi);
      push(practices,prefix+":practice:"+i,b.name,x.area,[x.praktik,`Validasi: ${status}`,x.sumber.length&&`Sumber: ${x.sumber.join(", ")}`,x.bukti&&`Bukti/lingkup uji: ${x.bukti}`,x.manfaat&&`Manfaat: ${x.manfaat}`,`Potensi penerapan: ${reviewLabel(CAKUPAN_PRAKTIK,x.cakupan)}`,x.catatan&&`Catatan: ${x.catatan}`].filter(Boolean).join("\n"),x.validasi==="validasi",status);
    });
  });
  const sopRated=validSop.filter(r=>!r.sopCur?.data?.cabang_baru&&Number.isFinite(r.sopScore));
  const actions=[];
  const action=(title,body,pic="")=>actions.push({id:"rec-"+actions.length,title,body,pic,priority:"Belum ditentukan",target:""});
  if(cash.length)action("Kas kecil",`Rekonsiliasi saldo negatif pada ${cash.map(r=>r.branch.name).join(", ")}; periksa bukti transaksi dan saldo fisik.`,"Finance / Leader");
  if(patterns.length&&/mismatch barang|ketidaksesuaian barang/i.test(patterns[0].text))action("Pencocokan barang dengan sistem","Cocokkan tipe dan nomor seri fisik dengan catatan penerimaan, pengeluaran, dan sistem di "+patterns[0].branches.join(", ")+". Periksa bukti koreksi pada audit berikutnya.","Operasional dan kepala toko");
  else if(patterns.length)action("Temuan berulang",`Periksa kembali proses yang terkait dengan temuan “${patterns[0].text}” di ${patterns[0].branches.join(", ")}. Verifikasi bukti tindak lanjut pada audit berikutnya.`,"Operasional / Leader");
  if(stock.length)action("Persediaan",`Telusuri penyebab indikator kesehatan stok di bawah 70% pada ${stock.map(r=>r.branch.name).join(", ")}.`,"Operasional");
  if(service.length)action("Service",`Evaluasi indikator service yang perlu perhatian pada ${service.map(r=>r.branch.name).join(", ")}.`,"Tim Service");
  if(damaged.length)action("Inventaris",`Periksa kerusakan inventaris pada ${damaged.map(r=>r.branch.name).join(", ")}. Utamakan kerusakan yang mengganggu keamanan atau operasional.`,"Maintenance");
  if(findings.length&&!actions.length)action("Kepatuhan","Tindak lanjuti temuan yang tercatat dan verifikasi bukti perbaikan.","Leader / Auditor");
  if(!actions.length)action("Verifikasi","Lanjutkan monitoring dan lengkapi data yang belum tersedia sebelum menyimpulkan kondisi risiko.","Auditor");
  const sourceCount=(k)=>rows.filter(r=>r[k]?.hasData&&!r[k]?.tidakVisit).length;
  const svcValid=rows.map(r=>r.svcCurDetail).filter(d=>d?.hasData&&!d.tidakVisit&&!d.cabangBaru);
  const svcLaptopAvg=reviewMean(svcValid.filter(d=>!d.isLegacy&&d.totalUnitLaptop>0).map(d=>d.ratioLaptop));
  const svcAksesorisAvg=reviewMean(svcValid.filter(d=>!d.isLegacy&&d.totalUnitAksesoris>0).map(d=>d.ratioAksesoris));
  const svcLegacyAvg=reviewMean(svcValid.filter(d=>d.isLegacy&&d.totalUnit>0).map(d=>d.ratio));
  const metrics=[
    ["Master cabang",String(allBr.length)], ["Cabang dipilih",String(branches.length)], ["Target KPI coverage",target==null?"—":`${target} cabang`],
    ["SOP tercatat",`${validSop.length}/${branches.length}`], ["Cakupan master (SOP)",allBr.length?reviewPct(validSop.length/allBr.length):"—"],
    ["Rata-rata skor Audit SOP",reviewPct(reviewMean(sopRated.map(r=>r.sopScore/100)))], ["Kepatuhan gabungan",reviewPct(kepatuhanAvg)], ["Kesehatan stok",reviewPct(kesNow)],
    ["Service Ratio",`${sourceCount("svcCurDetail")} cabang dengan data`], ["Rata-rata service laptop",reviewPct(svcLaptopAvg)], ["Rata-rata service aksesoris",reviewPct(svcAksesorisAvg)], ...(svcLegacyAvg===null?[]:[["Rata-rata service format lama",reviewPct(svcLegacyAvg)]]), ["Kas kecil",`${sourceCount("keuCurDetail")} cabang dengan data · ${cash.length} minus`],
    ["Inventaris",`${rows.filter(r=>auditValid(r.invCur)).length} cabang dengan data · ${damaged.length} rusak`], ["Stock opname (BA)",`${baBranches.size} cabang · ${stockLines.filter(r=>r.status==="Selisih").length} baris selisih dari ${stockLines.length} baris tercatat`],
    ["Analisis Toko",`${confirmedCount} cabang terkonfirmasi · ${draftCount} hanya draf`], ["Monitoring Display","Skor belum tersedia di sumber laporan ini"]
  ];
  return {period, metrics,kpi, findings,patterns,comparisonRows,previous,notRepeated,insights,controls,practices,confirmedCount,draftCount, scope:branches.map(b=>b.name), master:allBr.length,
    initial:{conclusion:"",actions,custom:[],confirmed:false}};
}

function monthlyReviewErrors(draft) {
  if(!reviewText(draft?.summary))return "Isi ringkasan untuk manajemen.";
  if(!reviewText(draft?.conclusion))return "Isi kesimpulan audit.";
  if(!draft.actions?.length||draft.actions.some(x=>!reviewText(x.title)||!reviewText(x.body)))return "Isi minimal satu rekomendasi dengan judul dan isi yang lengkap.";
  return "";
}

// The same chart titles and ordering are used in preview and export.
const REPORT_TREND_TITLES = {
  "Audit SOP & Kepatuhan": "Tren kepatuhan gabungan — 6 bulan",
  "Persediaan & Stock Opname": "Tren kesehatan stok — 6 bulan",
  "Service Ratio": "Tren Service Ratio — 6 bulan",
  "Audit Kas Kecil": "Tren posisi kas kecil — 6 bulan",
};
// Persiapan, review dan ekspor menggunakan satu salinan data periode terpilih.
const pengaturanAwal = {format:"management"};
const gayaBaris = {display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"};
const gayaPanel = {background:"var(--surface)",border:"1px solid var(--border)",borderRadius:12,padding:16,minWidth:0};
const gayaKecil = {fontSize:12.5,lineHeight:1.6,color:"var(--text-secondary)"};
function kelengkapan(review,analisis) {
  const p=review.performance;
  return [
    ["Berita Acara",x=>!!x.stock],
    ["Audit SOP",x=>x.sop!=null],
    ["Inventaris",x=>x.invTotal!=null],
    ["Kas kecil",x=>x.cash!=null],
    ["Kesehatan stok",x=>x.kes!=null],
    ["Service Ratio",x=>[x.svc.l,x.svc.a,x.svc.legacy].some(Number.isFinite)],
    ["Stock Opname",x=>!!x.stock?.total],
    ["Monitoring Display",x=>x.display.skor_display!=null],
    ["Analisis Toko terkonfirmasi",x=>(analisis[x.id]||[]).some(e=>e.data?.dikonfirmasi===true)]
  ].map(([nama,ok])=>({nama,kurang:p.filter(x=>!ok(x)).map(x=>x.name)}));
}
// Urutan yang sama untuk pratinjau dan file PowerPoint.
function bagianUtama(r,d) {
  const plan=[];
  const table=(id,title,note,filter,columns)=>{
    const t=r.tables.find(t=>t.title===id);
    if(!t)return;
    let rows=filter?t.rows.filter(filter):t.rows;
    if(!rows.length)return;
    if(id==="Recurring Findings")rows=rows.map(row=>row.map((v,j)=>j===1&&/^\d{4}-\d{2}$/.test(v)?periodeLabel(v):v));
    const keep=t.headers.map((_,i)=>i).filter(i=>rows.some(row=>row[i]!==null&&row[i]!==undefined&&row[i]!==""&&row[i]!=="—"));
    const trim=row=>keep.map(i=>row[i]);
    if(keep.length<2)return;
    const tren=r.previewTrend[id]?.rows.some(row=>row.slice(1).some(v=>v!=="—"))?id:null;
    plan.push({tabel:{title,note:note??t.note,headers:trim(columns||t.headers).map(x=>x==="Aksesoris"?"Aksesori":x),rows:rows.map(trim)},tren,id});
  };
  table("Branch Performance Overview","Ringkasan kinerja cabang","",null,
    ["Cabang","Audit SOP","Kepatuhan","Stok sehat","Opname","Kas kecil","Display"]);
  if(r.significant.some(x=>d.significantSelected[x.id]))plan.push({prioritas:true});
  if(r.performance.some(x=>x.sop!=null&&!x.sopNew))plan.push({frekuensi:true});
  else table("Key Audit Findings","Temuan yang paling sering muncul","");
  table("Audit SOP & Kepatuhan","Audit SOP dan kepatuhan","");
  table("Persediaan & Stock Opname","Kesehatan stok dan hasil opname","Opname dihitung dari proporsi baris lengkap pada Berita Acara. Kesehatan stok dihitung terpisah.");
  table("Selisih barang","Selisih barang per cabang","Satu baris dapat memiliki beberapa indikasi. Nilai tercatat dari Berita Acara masih perlu diverifikasi sebelum dinyatakan sebagai kerugian.");
  table("Service Ratio","Rasio servis","Rasio laptop dan aksesori dihitung terpisah. Status mengikuti kategori yang paling perlu diperhatikan.");
  table("Audit Kas Kecil","Kas kecil","Posisi kas menunjukkan pengeluaran dibandingkan dana tersedia. Saldo negatif perlu direkonsiliasi.");

  table("Inventaris & fasilitas","Inventaris dan fasilitas","Jumlah entri berdasarkan kategori atau item pada audit masing-masing cabang.");
  table("Monitoring Display","Monitoring display","Usia dan kondisi unit mengikuti tanggal pemeriksaan pada Berita Acara. Skor hanya mencakup unit yang dinilai.",row=>row[5]!=="—");
  table("Recurring Findings","Temuan berulang",r.previous?`${r.notRepeated} dari ${r.previous} temuan sebelumnya tidak muncul lagi. Status perbaikan tetap perlu diverifikasi.`:"Perbandingan menggunakan audit terakhir yang tersedia.",row=>row[2]!=="—");
  if(r.lastAuditTable.rows.length) {
    const pairs=r.scope.map(name=>{
      const data=r.lastAuditTable.rows.filter(x=>x[0]===name);
      const pair=k=>{const row=data.find(x=>x[1]===k);return row?row[2]+"  ·  "+row[3]+" → "+row[4]:"—";};
      return [name,pair("Audit SOP"),pair("Kesehatan stok")];
    }).filter(x=>x[1]!=="—"||x[2]!=="—");
    if(pairs.length)plan.push({tabel:{title:"Perkembangan sejak audit terakhir",note:"Bulan pembanding mengikuti data terakhir tiap cabang. Angka di sebelah kanan menunjukkan hasil periode ini.",headers:["Cabang","Audit SOP","Kesehatan stok"],rows:pairs}});
  }
  table("Cross-Branch Analysis","Analisis lintas cabang","Kolom terakhir menunjukkan jumlah audit berurutan tertinggi pada satu cabang. Penyebab bersama masih perlu diuji.",row=>row[2]>1);
  table("Branch Risk Mapping","Risiko yang telah dinilai","Hanya area yang sudah dikonfirmasi. Skor tertinggi mewakili area yang dinilai.",row=>row[1]!=="—");
  table("Cakupan audit & KPI","Kinerja auditor","KPI mengikuti cakupan auditor pada periode ini dan tetap sama saat cabang disaring.");
  return plan;
}
function narasi(r){
  const p=r.performance, t=r.patterns[0], stock=p.filter(x=>x.stock?.total);
  const issues=p.filter(x=>x.damaged>0), cash=p.filter(x=>x.cash<0);
  const sop=p.filter(x=>x.sop!=null&&!x.sopNew);
  const late=p.filter(x=>Number.isFinite(x.display.unit_dalam_batas)&&Number.isFinite(x.display.unit_dinilai)&&x.display.unit_dinilai>x.display.unit_dalam_batas);
  const title=t?.text.replace(/^Ada /i,"").replace(/mismatch barang vs sistem/i,"perbedaan barang fisik dan catatan sistem");

  const ringkas=[
    sop.length?`Rata-rata skor SOP mencapai ${reportPct(reportAvg(sop.map(x=>x.sop))/100).replace(".",",")} dari ${sop.length} cabang yang dinilai.`:`Pemeriksaan mencakup ${p.length} cabang.`,
    t?`Temuan berulang di ${t.branches.length} cabang terkait ${title}.`:r.findings.length?`Temuan yang paling sering tercatat adalah ${r.findings[0].text.replace(/^Ada /i,"")} (${r.findings[0].branches.length} cabang).`:"",
    stock.length?`Dari ${stock.length} cabang dengan data opname, ${stock.filter(x=>x.stock.lines).length} mencatat selisih pada Berita Acara.`:"",
    r.previous?`${r.comparisonRows.reduce((n,x)=>n+x.berulang.length,0)} dari ${r.previous} temuan sebelumnya berulang. Status perbaikan temuan lainnya perlu diverifikasi.`:"",
    late.length?`${late.reduce((s,x)=>s+x.display.unit_dinilai-x.display.unit_dalam_batas,0)} unit melewati batas usia pajang di ${late.length} cabang.`:"",
  ];
  const kesimpulan=[
    sop.length&&(sop.every(x=>x.sop>=90)?`Skor SOP mencapai 90% atau lebih di ${sop.length} cabang yang dinilai.`:`Skor SOP berkisar dari ${Math.min(...sop.map(x=>x.sop))}% hingga ${Math.max(...sop.map(x=>x.sop))}% di ${sop.length} cabang yang dinilai.`),
    t&&`Temuan terkait ${title} kembali tercatat di ${t.branches.join(", ")}. Pengulangan terpanjang mencapai ${t.streak} audit pada satu cabang.`,
    r.previous&&`${r.notRepeated} dari ${r.previous} temuan sebelumnya tidak muncul lagi. Penyelesaian tindakan perbaikan masih memerlukan verifikasi.`,
    cash.length&&`Saldo kas kecil negatif di ${cash.map(x=>x.name).join(", ")} perlu direkonsiliasi.`,
    issues.length&&`Kerusakan inventaris tercatat di ${issues.length} cabang.`,
    late.length&&`Sebanyak ${late.reduce((s,x)=>s+x.display.unit_dinilai-x.display.unit_dalam_batas,0)} unit melewati batas usia pajang di ${late.length} cabang.`,
  ];
  return {summary:ringkas.filter(Boolean).join("\n"),conclusion:kesimpulan.filter(Boolean).join("\n")||"Cakupan pemeriksaan terbatas pada data yang tersedia pada periode ini."};
}
function mediaLaporan(review,draft) {
  return review.photos.filter(f=>draft.photoSelected[f.id]).map(f=>({
    ...f,media:f.media.filter((m,i)=>draft.excludedMedia?.[f.id+"|"+i]!==true)
  })).filter(f=>f.media.length);
}
function daftarPilihan(review,draft) {
  const penting=review.significant.filter(x=>draft.significantSelected[x.id]);
  return {penting,utama:mediaLaporan(review,draft),insight:review.insights,kontrol:review.controls.filter(x=>x.selected),praktik:review.practices.filter(x=>x.selected)};
}
function hitungBukti(list) { return list.reduce((n,f)=>n+f.media.length,0); }
function ruangDraf(profile,period) {
  if(!profile?.id || !profile.role || profile.liatSebagai) return "";
  return "kla.laporan."+JSON.stringify([profile.id,profile.role,profile.roleAsli||"",period])+".";
}
function kunciDraf(prefix,ids,choices) {
  if(!prefix)return "";
  return prefix+JSON.stringify([ids.map(String).sort(),Object.entries(choices).sort(([a],[b])=>a.localeCompare(b))]);
}
// Hanya teks pilihan auditor dan identitas cakupan yang disimpan. Tidak menyimpan file media, URL, atau jawaban mentah.
function daftarDraf(prefix) {
  if(!prefix || typeof window==="undefined")return [];
  const hasil=[];
  try {
    for(let i=0;i<window.localStorage.length;i++) {
      const key=window.localStorage.key(i);
      if(!key?.startsWith(prefix))continue;
      try {
        const v=JSON.parse(window.localStorage.getItem(key));
        if(!v?.ids?.length || !v.draft || !v.choices || kunciDraf(prefix,v.ids,v.choices)!==key)continue;
        if(typeof v.draft.summary!=="string" || typeof v.draft.conclusion!=="string" || !Array.isArray(v.draft.actions)||!Array.isArray(v.draft.custom))continue;
        hasil.push({...v,key});
      } catch { /* abaikan entri lokal yang tidak dapat dibaca */ }
    }
  } catch { return []; }
  return hasil.sort((a,b)=>b.time-a.time);
}
async function penandaSumber(review,extra) {
  try {
    const bytes=new TextEncoder().encode(JSON.stringify([review,extra]));
    const hasil=await window.crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(hasil),x=>x.toString(16).padStart(2,"0")).join("");
  } catch { return ""; }
}
function pulihkanDraf(review,item) {
  const d=item.draft;
  const sama=!!review.penanda && item.penanda===review.penanda;
  const isi={...review.initial,summary:d.summary,conclusion:d.conclusion,custom:d.custom,actions:d.actions,nextPlan:reviewText(d.nextPlan),confirmed:false};
  if(sama){
    isi.excludedMedia=d.excludedMedia||{};
    isi.significantSelected=d.significantSelected||{};
    isi.photoSelected=d.photoSelected||{};
  }else{
    // ID temuan dan foto menggunakan indeks. Setelah perubahan data, jangan pakai pilihan lama.
    isi.significantSelected={}; isi.photoSelected={}; isi.excludedMedia={};
  }
  return {isi,sama};
}
function Lipatan({judul,info,children,awal=false}){
  const [buka,setBuka]=useState(awal);
  return <div style={{...gayaPanel,padding:0,marginTop:10}}>
    <button type="button" onClick={()=>setBuka(v=>!v)} aria-expanded={buka}
      style={{...gayaBaris,textAlign:"left",cursor:"pointer",background:"transparent",color:"inherit",padding:"15px 16px",border:0,width:"100%"}}>
      <span aria-hidden="true">{buka?"▾":"▸"}</span><strong style={{flex:"1 1 180px",fontSize:14}}>{judul}</strong>
      <span style={gayaKecil}>{info}</span>
    </button>
    {buka&&<div style={{padding:"0 14px 14px"}}>{children}</div>}
  </div>;
}
function summaryCounts(review,draft) {
  const rows=review.performance;
  const media=mediaLaporan(review,draft).flatMap(x=>x.media);
  const videos=media.filter(m=>m.type==="video").length;
  const sum=values=>values.length?values.reduce((t,n)=>t+n,0):"—";
  const late=rows.map(x=>x.display).filter(x=>Number.isFinite(x.unit_dinilai)&&Number.isFinite(x.unit_dalam_batas)&&x.unit_dinilai>0);
  const avg=vs=>vs.length?reportPct(reportAvg(vs)).replace(".",","):"—";
  return [
    ["Cakupan",rows.length+" dari "+review.master],
    ["Rata-rata SOP",avg(rows.filter(x=>!x.sopNew&&Number.isFinite(x.sop)).map(x=>x.sop/100))],
    ["Kesehatan stok",avg(rows.map(x=>x.kes).filter(Number.isFinite))],
    ["Temuan berulang",review.previous?review.comparisonRows.reduce((s,x)=>s+x.berulang.length,0)+" dari "+review.previous:"—"],
    ["Lewat usia pajang",sum(late.map(x=>Math.max(0,x.unit_dinilai-x.unit_dalam_batas)))],
    ["Inventaris rusak",sum(rows.filter(x=>x.invTotal>0&&Number.isFinite(x.damaged)).map(x=>x.damaged))],
    ["Dokumentasi",media.length-videos+" foto"+(videos?" + "+videos+" video":"")]
  ];
}
function auditWarnings(review){
  const missing=review.kelengkapan.filter(x=>x.kurang.length);
  return [...(review.perubahan?[review.perubahan]:[]),...missing.map(x=>x.nama+" belum tersedia "+(x.kurang.length===review.scope.length?"di semua cabang.":"di "+x.kurang.join(", ")+ ".")),...review.warnings,...(!review.kpi.length?["KPI auditor belum tersedia."]:[])];
}
// Pratinjau mengambil perintah gambar dari penyusun PPT yang sama, tanpa unggahan.
function SlidePreview({slides,close}){
  const [index,setIndex]=useState(0);
  const slide=slides[index];
  const unit=n=>n*7.5+"cqw";
  return <div style={{...gayaPanel,padding:10}} role="region" aria-label="Pratinjau PPT">
    <div style={{...gayaBaris,marginBottom:10}}>
      <button className="btn-ghost" disabled={!index} onClick={()=>setIndex(index-1)}>Sebelumnya</button>
      <select className="input" aria-label="Halaman PPT" style={{flex:"1 1 170px",width:"auto"}} value={index} onChange={e=>setIndex(Number(e.target.value))}>
        {slides.map((x,i)=><option key={i} value={i}>{i+1}. {x.name||"Halaman "+(i+1)}</option>)}
      </select>
      <button className="btn-ghost" disabled={index>=slides.length-1} onClick={()=>setIndex(index+1)}>Berikutnya</button>
      <button className="btn-ghost" onClick={close}>Tutup</button>
    </div>
    <div style={{position:"relative",containerType:"inline-size",aspectRatio:"16 / 9",overflow:"hidden",background:"#"+slide.bg}}>
      {slide.items.map(({kind,value,o},i)=>{
        const style={position:"absolute",left:unit(o.x),top:unit(o.y),width:unit(o.w),height:unit(o.h),boxSizing:"border-box"};
        if(kind==="img")return <img key={i} alt={o.altText??"Dokumentasi audit"} src={o.data} style={{...style,objectFit:"contain"}}/>;
        if(kind==="shape")return <div key={i} style={{...style,transform:o.rotate?"rotate("+o.rotate+"deg)":undefined,borderRadius:value==="ellipse"?"50%":0,background:o.fill?.color&&o.fill?.transparency!==100?"#"+o.fill.color:"transparent",border:o.line?.color&&o.line.transparency!==100?unit((o.line.width||1)/72)+" solid #"+o.line.color:"none"}}/>;
        const link=o.hyperlink?.url;
        return <div key={i} style={{...style,display:"flex",flexDirection:"column",justifyContent:"center",fontFamily:o.fontFace||"Arial",letterSpacing:unit((o.charSpacing||0)/72),fontStyle:o.italic?"italic":"normal",fontSize:unit(o.fontSize/72),fontWeight:o.bold?700:400,whiteSpace:o.wrap===false?"pre":"pre-line",overflowWrap:"anywhere",lineHeight:1.12,textAlign:o.align||"left",color:"#"+o.color}}>{link?<a style={{color:"inherit"}} href={link} target="_blank" rel="noreferrer">{value}</a>:value}</div>
      })}
    </div>
    <div style={gayaKecil}>Halaman {index+1} dari {slides.length}. Ukuran dan pemenggalan teks dapat sedikit berbeda di PowerPoint.</div>
  </div>;
}

function MonthlyAuditReview({review,draft,setDraft,onExport,options,generating,progress,onSave,notice,slides,closePreview}) {

  const update=fn=>setDraft(old=>({...fn(old),confirmed:false}));
  const panel={background:"var(--surface)",border:"1px solid var(--border)",borderRadius:14,padding:18,minWidth:0};
  const muted={fontSize:12,color:"var(--text-secondary)",lineHeight:1.55};
  const textArea={width:"100%",fontFamily:"inherit",lineHeight:1.6,resize:"vertical"};
  const newId=()=>typeof crypto!=="undefined"&&crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random()}`;
  const pilih=daftarPilihan(review,draft);

  const tanda=monthlyReviewErrors(draft);
  const patch=(id,field,value)=>update(d=>({...d,actions:d.actions.map(x=>x.id===id?{...x,[field]:value}:x)}));
  const addAction=()=>update(d=>({...d,actions:[...d.actions,{id:newId(),title:"",body:"",pic:"",target:"",priority:"Belum ditentukan"}]}));
  const edit=(k,n)=> <textarea className="input" aria-label={k==="summary"?"Ringkasan":k==="nextPlan"?"Rencana bulan berikutnya":"Kesimpulan"} style={textArea} rows={n} disabled={generating} value={draft[k]} onChange={e=>update(d=>({...d,[k]:e.target.value}))}/>;
  const counts=summaryCounts(review,draft);
  const warnings=auditWarnings(review);
  const showStatus=(ok,label)=><span style={{color:ok?"var(--success-text,#22b786)":"var(--text-secondary)"}}>{ok?label:"—"}</span>;
  const [tab,pilihTab]=useState("summary");
  const [opened,setOpened]=useState({});
  const tabs=[["summary","Ringkasan"],["conclusion","Kesimpulan"],["actions","Rekomendasi"],["nextPlan","Rencana berikutnya"]];
  const mediaCount=hitungBukti(pilih.utama);
  const included=(f,i)=>!!draft.photoSelected[f.id]&&!draft.excludedMedia?.[f.id+"|"+i];
  const toggleMedia=(f,index,checked)=>update(d=>{
    const excludedMedia={...d.excludedMedia};
    if(!d.photoSelected[f.id])f.media.forEach((_,i)=>{excludedMedia[f.id+"|"+i]=true;});
    excludedMedia[f.id+"|"+index]=!checked;
    return {...d,photoSelected:{...d.photoSelected,[f.id]:true},excludedMedia};
  });
  return <section className="kla-monthly" style={{display:"grid",gap:14,minWidth:0,gridTemplateColumns:"minmax(0,1fr)",containerType:"inline-size"}}>
    <style>{`
      .kla-monthly *{box-sizing:border-box}
      .kla-monthly .input{width:100%;max-width:100%;font-family:inherit}
      .kla-monthly .input:focus-visible,.kla-monthly button:focus-visible,.kla-monthly summary:focus-visible{outline:2px solid #ab82fa;outline-offset:3px}
      .kla-monthly h3{font-size:16px;margin:0}
      .kla-monthly summary{cursor:pointer;font-size:14px;line-height:1.6;padding:9px 0}
      .kla-monthly button{white-space:normal;cursor:pointer}
      .kla-monthly button:disabled{cursor:default;opacity:.58}
      .kla-monthly summary small,.kla-monthly label{color:var(--text-secondary);font-size:13px}
      .kla-monthly label{display:grid;gap:6px;min-width:0}
      .kla-monthly label:has(input[type=checkbox]){cursor:pointer}
      .kla-monthly input[type=checkbox]{accent-color:#8651e5;width:16px;height:16px;vertical-align:middle;flex-shrink:0}
      .kla-monthly p{line-height:1.55;margin:6px 0}
      .kla-monthly .lb-metrics{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:14px 8px;margin:20px 0}
      .kla-monthly .lb-metrics>div{border-left:2px solid #a07ae588;padding-left:12px}
      .kla-monthly .lb-metrics b{font-size:clamp(19px,2.1cqw,29px);letter-spacing:-.04em;display:block;margin-top:5px}
      .kla-monthly .lb-columns{display:grid;grid-template-columns:minmax(0,1.8fr) minmax(280px,1fr);gap:14px;align-items:start}
      .kla-monthly .lb-tabs{display:flex;flex-wrap:wrap;gap:4px 14px;border-bottom:1px solid var(--border);margin-bottom:16px}
      .kla-monthly .lb-tabs button{font:inherit;font-size:14px;color:var(--text-secondary);font-weight:600;border:0;background:none;padding:10px 1px;border-bottom:3px solid transparent}
      .kla-monthly .lb-tabs button[aria-pressed=true]{color:inherit;border-color:#9968ee}
      .kla-monthly .lb-tools{background:linear-gradient(120deg,#361c69,#241742);color:#fff}
      .kla-monthly .lb-tools button{background:#ffffff0c;color:white;padding:10px 15px;border-radius:9px;border:1px solid #ffffff40;font:inherit;font-size:14px;font-weight:600}
      .kla-monthly .lb-tools .btn{background:#ffcf68;color:#241342;border-color:#ffcf68}
      .kla-monthly .lb-tools button:hover{filter:brightness(1.1);border-color:#ffcf68}
      .kla-monthly .lb-meta{display:flex;justify-content:space-between;align-items:baseline;gap:10px;border-top:1px solid var(--border);padding:11px 0;font-size:14px}
      .kla-monthly .lb-meta b{text-align:right;font-size:13px;font-weight:600}
      .kla-monthly td,.kla-monthly th{border-bottom:1px solid var(--border);padding:9px 5px;text-align:left}
      .kla-monthly textarea.input{padding:14px;line-height:1.65;font-size:14px;min-height:100px}
      .kla-monthly .lb-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      @container(max-width:890px){.kla-monthly .lb-columns{grid-template-columns:minmax(0,1fr)}.kla-monthly .lb-metrics{grid-template-columns:repeat(3,minmax(0,1fr))}}
      @container(max-width:480px){.kla-monthly .lb-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.kla-monthly .lb-pair{grid-template-columns:1fr}.kla-monthly .lb-tools button{padding:9px;font-size:13px}}
    `}</style>
    <div className="lb-tools" style={{...gayaBaris,justifyContent:"space-between",padding:"16px 18px",borderRadius:14}}>
      <div><strong>{periodeLabel(review.period)}</strong><p style={{color:"#e1d4fa",fontSize:13}}>{review.scope.length} dari {review.master} cabang · {counts[6][1]}</p></div>
      <div style={gayaBaris}>
        {onSave&&<button className="btn-ghost" disabled={generating} onClick={onSave}>Simpan draf</button>}
        <button className="btn-ghost" disabled={generating||!!tanda} onClick={()=>onExport(true)}>Pratinjau PPT</button>
        <button className="btn" disabled={generating||!!tanda} onClick={()=>onExport(false)}>{generating?(progress||"Memproses…"):"Export PPT"}</button>
      </div>
    </div>
    {tanda&&<p role="alert">{tanda}</p>}
    {notice&&<div role="status" style={gayaKecil}>{notice}</div>}
    {review.perubahan&&<div role="alert">{review.perubahan}</div>}
    {slides&&<SlidePreview slides={slides} close={closePreview}/>}
    <div style={panel}>
      <h3>Hasil audit</h3>
      <div className="lb-metrics">{counts.slice(0,6).map(([k,v])=><div key={k}><span style={muted}>{k}</span><b>{v}</b></div>)}</div>
      <details style={{borderTop:"1px solid var(--border)"}}>
        <summary>Rincian cabang <small> · {review.scope.length<=5?review.scope.join(", "):review.scope.length+" cabang"}</small></summary>
        <div style={{overflowX:"auto"}}><table style={{fontSize:13,width:"100%",borderCollapse:"collapse"}}><thead><tr><th>Cabang</th><th>Audit SOP</th><th>Berita Acara</th><th>Data indeks yang kurang</th><th>Analisis Toko</th></tr></thead>
        <tbody>{review.performance.map(x=><tr key={x.id}><td>{x.name}</td><td>{showStatus(x.sop!=null,x.sopNew?"Baru":reportPct(x.sop/100).replace(".",","))}</td><td>{showStatus(!!x.stock,"Ada")}</td><td>{x.kepMissing?.join(", ")||"Lengkap"}</td><td>{showStatus(review.approvedIds.includes(x.id),"Terkonfirmasi")}</td></tr>)}</tbody></table></div>
      </details>
    </div>
    <div className="lb-columns">
      <div style={panel}>
        <div className="lb-tabs" role="group" aria-label="Catatan laporan">
          {tabs.map(([id,title])=><button type="button" key={id} aria-pressed={tab===id} onClick={()=>pilihTab(id)}>{title}{id==="actions"?" ("+draft.actions.length+")":""}</button>)}
        </div>
        {tab!=="actions"?<label>{tab==="nextPlan"?"Opsional. Slide rencana hanya muncul bila diisi.":tab==="summary"?"Sorotan audit untuk manajemen":"Kesimpulan auditor"}{edit(tab,8)}</label>:
          <div>{draft.actions.map((x,i)=><details key={x.id} open={opened[x.id]??(!x.body||!x.title)} onToggle={e=>{const open=e.currentTarget.open;setOpened(v=>v[x.id]===open?v:{...v,[x.id]:open});}} style={{borderBottom:"1px solid var(--border)"}}>
            <summary><strong>{i+1}. {x.title||"Rekomendasi baru"}</strong> <small>{x.pic}</small></summary>
            <div style={{display:"grid",gap:12,paddingBottom:14}}>
              <label>Judul<input className="input" value={x.title} disabled={generating} onChange={e=>patch(x.id,"title",e.target.value)}/></label>
              <label>Tindakan<textarea className="input" style={textArea} rows={3} value={x.body} disabled={generating} onChange={e=>patch(x.id,"body",e.target.value)}/></label>
              <div className="lb-pair">{[["pic","Usulan penanggung jawab"],["target","Usulan target"]].map(([k,l])=><label key={k}>{l}<input className="input" value={x[k]||""} disabled={generating} onChange={e=>patch(x.id,k,e.target.value)}/></label>)}</div>
              <label>Prioritas<select className="input" disabled={generating} value={x.priority} onChange={e=>patch(x.id,"priority",e.target.value)}>{["Belum ditentukan","Tinggi","Sedang","Rendah"].map(v=><option key={v}>{v}</option>)}</select></label>
              <button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,actions:d.actions.filter(y=>y.id!==x.id)}))}>Hapus rekomendasi</button>
            </div>
          </details>)}<button style={{marginTop:12}} className="btn-ghost" disabled={generating} onClick={addAction}>+ Rekomendasi</button></div>}
        {tab!=="nextPlan"&&<p style={muted}>Teks otomatis bisa disunting. Perubahan hanya berlaku untuk laporan ini.</p>}
      </div>
      <aside style={panel}>
        <h3 style={{marginBottom:14}}>Isi PowerPoint</h3>
        {[["Grafik tren 6 bulan",bagianUtama(review,draft).filter(x=>x.tren).length+" grafik"],["Analisis toko",new Set(pilih.insight.map(x=>x.branch)).size+" cabang"],["Wawancara",pilih.insight.filter(x=>/wawancara|pelanggan/i.test(x.title)).length+" ringkasan"],["Dokumentasi",counts[6][1]]].map(([k,v])=><div className="lb-meta" key={k}><span>{k}</span><b>{v}</b></div>)}
        <details><summary>Analisis dan wawancara</summary>
          <p style={muted}>Analisis terkonfirmasi dan ringkasan wawancara untuk PPT tampil sebelum kesimpulan. Kelola isinya di Analisis Toko.</p>
          {pilih.insight.map(x=><div key={x.id} style={{fontSize:13,overflowWrap:"anywhere",marginTop:12}}><b>{x.branch} · {x.title}</b><p>{x.body}</p></div>)}
        </details>
        {!!warnings.length&&<details><summary>Kelengkapan data <small> · {warnings.length} catatan</small></summary>{warnings.map((w,i)=><p key={i} style={muted}>{w}</p>)}</details>}
        {!!review.multiCount&&<p style={muted}>Audit terbaru dipakai untuk {review.multiCount} pilihan ganda.</p>}
      </aside>
    </div>
    <Lipatan judul="Pengaturan lanjutan" info="Opsional">
      {options}
      <details><summary>Temuan prioritas <small> · {pilih.penting.length} dipilih</small></summary>
        {review.significant.map(f=><label key={f.id} style={{display:"flex",alignItems:"start",gap:10,padding:"9px 0"}}><input type="checkbox" disabled={generating} checked={!!draft.significantSelected[f.id]} onChange={e=>update(d=>({...d,significantSelected:{...d.significantSelected,[f.id]:e.target.checked}}))}/><span><b>{f.branch}</b> · {f.title}</span></label>)}
        {!review.significant.length&&<p style={muted}>Belum ada temuan.</p>}
      </details>
      <details><summary>Dokumentasi foto dan video <small> · {mediaCount} dari {hitungBukti(review.photos)} disertakan</small></summary>
        <p style={muted}>Lepas centang untuk mengecualikan foto atau video dari PPT.</p>
        {review.photos.map(f=><div key={f.id} style={{marginTop:14}}><strong>{f.branch} · {f.title}</strong>
          {f.note&&<p style={muted}>{f.note}</p>}<div style={{...gayaBaris,marginTop:8}}>{f.media.map((m,i)=><div key={i}>
            {m.type==="video"?<a href={m.url} target="_blank" rel="noreferrer">Buka video</a>:<img src={m.url} alt={"Bukti "+(i+1)} loading="lazy" style={{width:132,height:94,objectFit:"contain",borderRadius:6,opacity:included(f,i)?1:.45}}/>}
            <label style={gayaBaris}><input type="checkbox" checked={included(f,i)} disabled={generating} onChange={e=>toggleMedia(f,i,e.target.checked)}/>{m.type==="video"?"Video ":"Foto "}{i+1}</label>
          </div>)}</div></div>)}
      </details>
      <button className="btn-ghost" style={{marginTop:12}} disabled={generating} onClick={()=>{if(window.confirm("Kembalikan ringkasan, kesimpulan, dan rekomendasi otomatis?"))update(d=>({...d,summary:review.initial.summary,conclusion:review.initial.conclusion,actions:review.initial.actions}));}}>Pulihkan teks otomatis</button>
    </Lipatan>
  </section>;
}

export default function LaporanBulanan({ profile, riskSnapshot }) {
  // Remount on a change of effective account/role; no review draft crosses account boundaries.
  return <LaporanBulananWorkspace key={`${profile?.id||""}|${profile?.role||""}|${profile?.roleAsli||""}|${!!profile?.liatSebagai}`} profile={profile} riskSnapshot={riskSnapshot}/>;
}

function LaporanBulananWorkspace({ profile, riskSnapshot }) {
  const [period, setPeriod] = useState(nowPeriode());
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [pendingMultiAudit, setPendingMultiAudit] = useState([]); // [{branchId,branchName,moduleKey,moduleLabel,options:[{date,label}]}]
  const [multiAuditChoices, setMultiAuditChoices] = useState({}); // `${branchId}|${moduleKey}` -> audit_date terpilih
  const [slides,setSlides]=useState(null);
  const [allBranches, setAllBranches] = useState([]);
  const [selectedBranchIds, setSelectedBranchIds] = useState(null); // null = semua cabang
  const [reviewData, setReviewData] = useState(null);
  const [reviewDraft, setReviewDraft] = useState(null);
  const runExportRef = useRef(null);
  const opsi=pengaturanAwal;
  const [filterIds,setFilterIds]=useState(null);
  const [notice,setNotice]=useState("");
  const [tersedia,setTersedia]=useState([]);
  const berubah=useRef(false);
  const prefix=ruangDraf(profile,period);
  const drafPeriode=tersedia.filter(item=>prefix && item.key.startsWith(prefix));
  useEffect(()=>{setTersedia(daftarDraf(prefix));},[prefix]);
  useEffect(()=>{
    const cek=e=>{if(prefix && berubah.current){e.preventDefault();e.returnValue="";}};
    window.addEventListener("beforeunload",cek);
    return ()=>window.removeEventListener("beforeunload",cek);
  },[prefix]);
  function ubahDraf(fn) {
    if(generating)return;
    berubah.current=true;
    setSlides(null);setReviewDraft(fn);setNotice("");setDone(false);setError(null);
  }
  function simpanLokal() {
    if(!prefix||!reviewData||!reviewDraft||generating)return;
    try {
      const {summary,conclusion,nextPlan,actions,custom,excludedMedia,photoSelected,significantSelected,format}=reviewDraft;
      const draft={summary,conclusion,nextPlan,actions,custom,excludedMedia,photoSelected,significantSelected,format};
      const key=reviewData.draftKey;
      const lama=window.localStorage.getItem(key);
      if(lama && JSON.parse(lama).time!==runExportRef.current?.waktuDraf &&
         !window.confirm("Draf lain dengan cakupan yang sama sudah tersimpan. Ganti isinya dengan perubahan saat ini?"))return;
      const stamp=Date.now();
      window.localStorage.setItem(key,JSON.stringify({draft,ids:reviewData.ids,choices:reviewData.choices,penanda:reviewData.penanda,time:stamp}));
      if(runExportRef.current)runExportRef.current.waktuDraf=stamp;
      setTersedia(daftarDraf(prefix));berubah.current=false;
      setNotice("Draf tersimpan di browser ini pada "+new Date(stamp).toLocaleTimeString("id-ID")+". Buka kembali dari pilihan periode.");
    } catch {
      setNotice("Draf gagal disimpan. Periksa izin atau ruang penyimpanan browser. Jangan tutup halaman sebelum menyalin perubahan.");
    }
  }
  function clearReview() {
    setSlides(null);runExportRef.current=null;setReviewData(null);setReviewDraft(null);setDone(false);setNotice("");
    berubah.current=false;
  }
  function bolehGanti(){
    return !berubah.current||window.confirm("Muat ulang laporan dan abaikan perubahan yang belum disimpan?");
  }
  function bukaLokal(item) {
    const cabang=item.ids.map(id=>allBranches.find(b=>String(b.id)===String(id)));
    if(cabang.some(b=>!b)){setError("Sebagian cabang draf sudah tidak tersedia untuk akun ini.");return;}
    const ids=cabang.map(b=>b.id);
    reload(ids,item.choices,item);
  }
  async function exportReviewed(previewOnly=false) {
    if(generating||!runExportRef.current||!reviewDraft||!reviewData||reviewData.period!==period)return;
    if(!previewOnly && (reviewData.perubahan||reviewData.performance.some(x=>x.display.error))){
      const ringkas=reviewData.kelengkapan.filter(x=>x.kurang.length).map(x=>x.nama+" ("+x.kurang.length+" cabang)");
      const pesan=[reviewData.perubahan,ringkas.length&&"Belum lengkap: "+ringkas.join(", ")+".",
        reviewData.warnings.length&&"Catatan sumber: "+reviewData.warnings.length+".",!reviewData.kpi.length&&"KPI auditor belum tersedia.",
        "Bagian tanpa data dilewati. Pilih OK untuk lanjut ekspor atau Batal untuk memeriksa kelengkapan laporan."].filter(Boolean);
      if(!window.confirm(pesan.join("\n\n")))return;
    }
    const invalid=monthlyReviewErrors(reviewDraft);
    if(invalid){setError(invalid);return;}
    setGenerating(true);setDone(false);setError(null);
    try {
      const result=await runExportRef.current(reviewDraft,previewOnly);
      if(previewOnly){setSlides(result);setNotice("");return;}
      setDone(true);
      setNotice("PPT selesai dibuat. Periksa unduhan di browser."+(prefix && berubah.current ? " Gunakan Simpan draf untuk menyimpan perubahan di browser." : ""));
    }
    catch(err){setError("Gagal membuat laporan: "+err.message);setNotice("Gagal membuat laporan: "+err.message);}
    finally{setGenerating(false);setProgress("");}
  }


  useEffect(()=>{
    if(!profile?.id)return;
    const timer=window.setTimeout(()=>generate({},null,null),0);
    return ()=>window.clearTimeout(timer);
  },[period,profile?.id]);

  function addMonths(p, d) { return addMonthsToPeriod(p, d); }

  function changePeriod(next) {
    if(generating||!/^\d{4}-(0[1-9]|1[0-2])$/.test(next)||period===next||!bolehGanti())return;
    clearReview();setSelectedBranchIds(null);setFilterIds(null);setPeriod(next);
    setPendingMultiAudit([]);setMultiAuditChoices({});setError(null);
  }

  async function generate(choicesOverride,pemulihanDipilih=null,daftarCabang=selectedBranchIds) {
    if(generating)return;
    clearReview();
    const choices = {...(choicesOverride || multiAuditChoices)};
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
      const sourceResults=[brRes,sopCurRes,sopPrevRes,svcCurRes,svcPrevRes,kesCurRes,kesPrevRes,keuCurRes,keuPrevRes,invCurRes,invPrevRes,kpiRes,profRes,keuSettingsRes,kesTrendRes,svcTrendRes,keuTrendRes,sopTrendRes,invTrendRes,beCurRes,sopHistRes,invHistRes];
      const sourceNames=["Master cabang","SOP periode ini","SOP sebelumnya","Service periode ini","Service sebelumnya","Stok periode ini","Stok sebelumnya","Kas periode ini","Kas sebelumnya","Inventaris periode ini","Inventaris sebelumnya","KPI","Profil auditor","Pengaturan keuangan","Tren stok","Tren service","Tren kas","Tren SOP","Tren inventaris","Berita Acara","Riwayat SOP","Riwayat inventaris"];
      sourceResults.forEach((r,i)=>{if(r.error)throw new Error(`${sourceNames[i]}: ${r.error.message}`);});
      const keuSettings = keuSettingsRes.data || { terkendali: 70, efisien: 95, monitoring: 105 };

      const allBr = sortBranches(brRes.data || []);
      setAllBranches(allBr);setFilterIds(daftarCabang);
      if (!allBr.length) throw new Error("Belum ada data cabang.");

      // Cakupan otomatis hanya menggunakan pemeriksaan periode ini yang dapat dibaca akun aktif.
      const audited=new Set([sopCurRes,beCurRes,svcCurRes,kesCurRes,keuCurRes,invCurRes]
        .flatMap(res=>(res.data||[]).filter(valid).map(r=>String(r.branch_id))));
      const branches=daftarCabang?.length?allBr.filter(b=>daftarCabang.includes(b.id)&&audited.has(String(b.id))):allBr.filter(b=>audited.has(String(b.id)));
      if(!branches.length)throw Error("Belum ada pemeriksaan untuk periode ini. Pilih periode lain atau periksa pilihan cabang.");
      if(daftarCabang?.length && branches.length!==daftarCabang.length) throw Error("Sebagian cabang pilihan tidak memiliki pemeriksaan aktif pada periode ini. Gunakan cakupan otomatis atau periksa kembali pilihan cabang.");
      const selectedBranchIdSet = new Set(branches.map((b) => b.id));
      setFilterIds(branches.map(b=>b.id));

      // Analisis Toko mengikuti isolasi auditor pada modul sumber (semua periode).
      let analisisQuery = supabase.from("audit_generic").select("*")
        .eq("module", "analisis_toko").eq("period", period)
        .in("branch_id", branches.map((b) => b.id));
      if (isolate) analisisQuery = analisisQuery.eq("submitted_by", profile.id);
      const { data: analisisRows, error: analisisError } = await analisisQuery
        .order("created_at", { ascending: false }).order("id", { ascending: false });
      if (analisisError) throw new Error("Gagal mengambil Analisis Toko: " + analisisError.message);
      const analisisByBranch = groupByBranch(analisisRows || []);


      // Kelompokkan per cabang (sekarang bisa lebih dari 1 audit per cabang per bulan)
      const groupedCur = {
        sop: groupByBranch(sopCurRes.data), svc: groupByBranch(svcCurRes.data), kes: groupByBranch(kesCurRes.data),
        keu: groupByBranch(keuCurRes.data), inv: groupByBranch(invCurRes.data), ba: groupByBranch(beCurRes.data),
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
          if (!branches.some(b=>String(b.id)===String(branchId))) return;
          const entries = grouped[branchId];
          if (entries.length <= 1) return;
          const key = `${branchId}|${m.key}`;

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

      for(const m of needsChoice){
        const key=m.branchId+"|"+m.moduleKey;
        if(!m.options.some(o=>o.id===String(choices[key]))){
          if(pemulihanDipilih&&choices[key]!=null)throw Error("Audit yang tersimpan dalam draf sudah berubah. Muat laporan baru.");
          choices[key]=m.options[0].id;
        }
      }
      setPendingMultiAudit(needsChoice);setMultiAuditChoices(choices);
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
            return d && !d.tidak_visit && !d.cabang_baru && d[valueKey] != null && d[valueKey] !== "" && Number.isFinite(Number(d[valueKey]));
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
          const valid = Object.values(byBranch).filter((r) => r.data && !r.data.tidak_visit && !r.data.cabang_baru && Number(r.data[valueKey === "ratio_laptop" ? "total_unit_laptop" : "total_unit_aksesoris"]) > 0 && r.data[valueKey] != null && r.data[valueKey] !== "" && Number.isFinite(Number(r.data[valueKey])));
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
          const valid = Object.values(byBranch).filter((r) => !r.tidak_visit && !r.cabang_baru && (Number(r.saldo_sebelumnya)||0)+(Number(r.saldo_masuk)||0)>0);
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
            ratioLaptop: rec.data?.ratio_laptop==null||rec.data?.ratio_laptop===""?null:Number(rec.data.ratio_laptop),
            ratioAksesoris: rec.data?.ratio_aksesoris==null||rec.data?.ratio_aksesoris===""?null:Number(rec.data.ratio_aksesoris),
            stokService: Number(rec.data?.stok_service) || 0,
            totalUnit: Number(rec.data?.total_unit_cabang) || 0,
            ratio: rec.data?.ratio==null||rec.data?.ratio===""?null:Number(rec.data.ratio),
          };
        };
        const svcCurDetail = svcDetail(svcCur);
        const svcPrevDetail = svcDetail(svcPrev);

        const kesPct = kesCur && !kesCur.data?.tidak_visit && kesCur.data?.kesehatan_pct!=null && kesCur.data?.kesehatan_pct!=="" && Number.isFinite(Number(kesCur.data.kesehatan_pct)) ? Number(kesCur.data.kesehatan_pct) : null;
        const kesPctPrev = kesPrev && !kesPrev.data?.tidak_visit && kesPrev.data?.kesehatan_pct!=null && kesPrev.data?.kesehatan_pct!=="" && Number.isFinite(Number(kesPrev.data.kesehatan_pct)) ? Number(kesPrev.data.kesehatan_pct) : null;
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
          branch: b, sopCur, sopPrev, invCur, kesCur, keuCur, svcCur, sopScore, sopScorePrev, tidakVisitSOP,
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

      const avgSvc = (list) => { const v = list.filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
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

      const selectedBA = branches.map(b=>resolveEntry("ba",b.id,groupedCur.ba,choices)).filter(Boolean);
      const review = buildMonthlyReview({period, branches, allBr, rows, analisisByBranch, sopHist:sopHistRes.data, invHist:invHistRes.data, baRows:selectedBA, kpiRows:kpiRes.data, profiles:profRes.data, kepatuhanAvg, kesNow});
      setProgress("Memuat Monitoring Display…");
      const display=await readMonthlyDisplay({branches,baRows:selectedBA,period,profile});
      const risk=riskRowsFor(riskSnapshot,profile,period,branches);
      review.performance=performanceRows(rows,selectedBA,display,risk);
      review.metrics=review.metrics.map(x=>x[0]==="Monitoring Display"?[x[0],`${review.performance.filter(r=>r.display.skor_display!=null).length} cabang dinilai`]:x);
      review.tables=reportTables(review);
      review.photos=rows.flatMap(r=>[...r.findings.map((f,i)=>({id:`${r.branch.id}:${i}`,branch:r.branch.name,title:f.text,note:f.note,media:(Array.isArray(f.media)?f.media:[]).map(m=>typeof m==="string"?{type:"image",url:m}:m).filter(m=>m?.url)})).filter(f=>f.media.length),...(display[r.branch.id]?.evidence||[]).map(f=>({...f,branch:r.branch.name}))]);
      review.significant=rows.flatMap(r=>r.findings.map((f,i)=>({id:`${r.branch.id}:${i}`,branch:r.branch.name,title:f.text,note:f.note,cat:f.cat})));
      review.initial={...review.initial,photoSelected:{},excludedMedia:{},significantSelected:{}};
      const displayErrors=review.performance.filter(x=>x.display.error).map(x=>x.name+": "+x.display.error);
      review.warnings=displayErrors;
      const parsial=review.performance.filter(x=>x.svc.status?.includes("(parsial)")).map(x=>x.name);
      if(parsial.length)review.warnings.push("Service Ratio tersedia untuk sebagian kategori di "+parsial.join(", ")+".");
      
      if(!risk.some(x=>x.count))review.warnings.push("Risk Assessment terkonfirmasi untuk sesi/periode ini belum tersedia.");
      const samePair=(label,getNow,getPrev,decimals=1)=>{const paired=rows.map(r=>[getNow(r),getPrev(r)]).filter(x=>x.every(Number.isFinite));return [label,paired.length,reportPct(reportAvg(paired.map(x=>x[1])),decimals),reportPct(reportAvg(paired.map(x=>x[0])),decimals)];};
      review.tables.splice(9,0,{title:"Perbandingan cabang yang sama",note:"Hanya cabang dengan data valid pada kedua bulan kalender. Jika tidak ada pasangan, tidak menyimpulkan kenaikan/penurunan. Tren bulanan berbeda cakupan.",headers:["Indikator","Cabang sebanding",periodeLabel(prevPeriod),periodeLabel(period)],rows:[samePair("Kesehatan stok",r=>r.kesCurDetail?.cabangBaru?null:r.kesPct,r=>r.kesPrevDetail?.cabangBaru?null:r.kesPctPrev),samePair("Audit SOP",r=>r.sopCur?.data?.cabang_baru?null:r.sopScore==null?null:r.sopScore/100,r=>r.sopPrev?.data?.cabang_baru||r.sopScorePrev==null?null:r.sopScorePrev/100),samePair("Kepatuhan gabungan",r=>r.kepCurDetail?.cabangBaru?null:r.kepatuhan,r=>r.kepPrevDetail?.hasData&&!r.kepPrevDetail.tidakVisit&&!r.kepPrevDetail.cabangBaru?r.kepPrevDetail.pct:null),samePair("Laptop",r=>r.svcCurDetail?.totalUnitLaptop>0&&!r.svcCurDetail.cabangBaru?r.svcCurDetail.ratioLaptop:null,r=>r.svcPrevDetail?.totalUnitLaptop>0&&!r.svcPrevDetail.cabangBaru?r.svcPrevDetail.ratioLaptop:null,2),samePair("Aksesoris",r=>r.svcCurDetail?.totalUnitAksesoris>0&&!r.svcCurDetail.cabangBaru?r.svcCurDetail.ratioAksesoris:null,r=>r.svcPrevDetail?.totalUnitAksesoris>0&&!r.svcPrevDetail.cabangBaru?r.svcPrevDetail.ratioAksesoris:null,2)]});
      const histLast=(list,bid,ok)=>list.filter(e=>String(e.branch_id)===String(bid)&&e.period<period&&ok(e)).sort((a,b)=>b.period.localeCompare(a.period)||(b.data?.audit_date||b.audit_date||"").localeCompare(a.data?.audit_date||a.audit_date||"")||String(b.created_at||"").localeCompare(String(a.created_at||"")))[0];
      const lastAuditRows=[];
      for(const r of rows){const b=r.branch, add=(name,now,history,extract,validHistory,decimals=1)=>{if(!Number.isFinite(now))return;const last=histLast(history,b.id,validHistory);if(last)lastAuditRows.push([b.name,name,periodeLabel(last.period),reportPct(extract(last),decimals),reportPct(now,decimals)]);};
        add("Audit SOP",r.sopCur?.data?.cabang_baru||r.sopScore==null?null:r.sopScore/100,sopHistRes.data||[],e=>calcWeightedFromRecord(e.data)/100,e=>auditValid(e)&&!e.data?.cabang_baru);
        add("Kesehatan stok",r.kesCurDetail?.cabangBaru?null:r.kesPct,kesTrendRes.data||[],e=>Number(e.data.kesehatan_pct),e=>auditValid(e)&&!e.data?.cabang_baru&&e.data?.kesehatan_pct!=null&&Number.isFinite(Number(e.data.kesehatan_pct)));
      }
      review.lastAuditTable={title:"Audit terakhir cabang yang sama",note:"Pembanding SOP hingga 12 bulan sebelumnya; stok hingga 5 bulan sebelumnya sesuai riwayat yang dimuat. Tidak ada baris = belum ditemukan pembanding valid.",headers:["Cabang","Indikator","Pembanding","Sebelumnya","Saat ini"],rows:lastAuditRows};
      const trendInputs={
        "Audit SOP & Kepatuhan": {series:[{name:"Kepatuhan gabungan",values:kepatuhanTrend}],decimals:1,note:"Indeks gabungan existing; sumber tidak lengkap dapat memengaruhi interpretasi."},
        "Persediaan & Stock Opname": {series:[{name:"Kesehatan stok",values:kesTrend}],decimals:1,note:"Rata-rata kesehatan stok cabang dengan data valid pada periode terkait."},
        "Service Ratio": {series:[{name:"Laptop",values:svcLaptopTrend},{name:"Aksesori",values:svcAksesorisTrend}],decimals:2,note:"Laptop dan Aksesoris ditampilkan terpisah. Data lama gabungan dan penyebut tidak valid tidak dicampurkan."},
        "Audit Kas Kecil": {series:[{name:"Posisi kas kecil",values:keuTrend}],decimals:1,note:"Rata-rata posisi kas sesuai rumus existing; bukan ukuran selisih fisik kas."},
      };
      review.kelengkapan=kelengkapan(review,analisisByBranch);
      review.approvedIds=review.performance.filter(x=>(analisisByBranch[x.id]||[]).some(e=>e.data?.dikonfirmasi===true)).map(x=>x.id);
      review.multiCount=needsChoice.length;
      review.kepatuhan=kepatuhanAvg;
      review.ids=branches.map(b=>b.id);
      review.choices={...choices};
      review.draftKey=kunciDraf(prefix,review.ids,review.choices);
      review.previewTrend=Object.fromEntries(Object.entries(trendInputs).map(([k,t])=>[k,{
        title:REPORT_TREND_TITLES[k],note:t.note,headers:["Bulan",...t.series.map(s=>s.name)],
        rows:trendPeriods.map((p,i)=>[periodeLabel(p),...t.series.map(s=>reportPct(s.values[i],t.decimals))])
      }]));
      const nSop=review.performance.filter(x=>x.sop!=null).length;

      Object.assign(review.initial,narasi(review));
      review.initial.photoSelected=Object.fromEntries(review.photos.map(f=>[f.id,true]));
      review.initial={...review.initial,...opsi,nextPlan:"",confirmed:false};
      const expired=review.performance.filter(x=>Number.isFinite(x.display.unit_dalam_batas)&&Number.isFinite(x.display.unit_dinilai)&&x.display.unit_dinilai>x.display.unit_dalam_batas);
      if(expired.length)review.initial.actions.push({id:"rec-display",title:"Usia pajang",body:"Tinjau unit yang melewati batas usia pajang di "+expired.map(x=>x.name).join(", ")+". Dokumentasikan tindak lanjut per unit.",priority:"Belum ditentukan",pic:"Kepala toko",target:""});
      if(!nSop && !review.performance.some(x=>x.invTotal!=null||x.kes!=null||x.cash!=null||x.stock?.total||
          x.display.skor_display!=null||[x.svc.l,x.svc.a,x.svc.legacy].some(Number.isFinite))) {
        review.initial.conclusion="Data pemeriksaan pada cakupan ini belum memadai untuk menilai kondisi cabang.";
        review.initial.actions=[{id:"rec-data",title:"Kelengkapan sumber",body:"Periksa kembali periode, cabang, dan ketersediaan hasil audit sebelum menarik kesimpulan.",pic:"Auditor",target:"",priority:"Belum ditentukan"}];
      }
      // Perubahan urutan entri, temuan, atau bukti perlu ditinjau ulang.
      const {initial,draftKey,...sumber}=review;
      review.penanda=await penandaSumber(sumber,[rows.map(x=>[x.branch.id,x.sopCur?.id,x.invCur?.id]),selectedBA,
        branches.map(b=>analisisByBranch[b.id]?.find(e=>e.data?.dikonfirmasi)?.data),initial.summary,initial.conclusion]);
      let mulai=initial;
      if(pemulihanDipilih){
        if(!prefix || pemulihanDipilih.key!==draftKey)throw Error("Cakupan atau pilihan audit berubah. Muat sebagai laporan baru.");
        const hasil=pulihkanDraf(review,pemulihanDipilih);
        mulai=hasil.isi;
        if(!hasil.sama){
          review.perubahan="Sumber berubah. Periksa angka draf dan pilih ulang foto serta temuan prioritas di Pengaturan lanjutan.";
          berubah.current=true;
        }
        setNotice("Draf dibuka. Periksa kembali catatan sebelum ekspor.");
      }
      // Export retains the prepared data and the audit choices; it never re-queries during finalization.
      const dataUrlCache = new Map();
      runExportRef.current = async (reviewed,previewOnly=false) => {
      // Pre-convert gambar temuan ke data URL JPEG yang aman agar tidak merusak XML PPTX
      setProgress("Menyiapkan gambar temuan\u2026");
      const allMediaUrls = new Set();
      mediaLaporan(review,reviewed).forEach((f) => {
          (f.media || []).forEach((m) => {
            if (m && m.type !== "video" && m.url) allMediaUrls.add(m.url);
          });
      });
      const urls=[...allMediaUrls].filter(url=>!dataUrlCache.get(url)?.data);
      for(let i=0;i<urls.length;i+=4){
        setProgress("Menyiapkan foto "+Math.min(i+4,urls.length)+" dari "+urls.length+"…");
        await Promise.all(urls.slice(i,i+4).map(async url=>dataUrlCache.set(url,await toSafeDataUrl(url))));
      }
      setProgress("Menyusun slide\u2026");

      // ══════════════ BUILD PPTX ══════════════
      const PptxGenJS = await loadPptxGenJS();
      const pptx = new PptxGenJS();
      pptx.layout = "LAYOUT_WIDE";
      pptx.author = "KLA Radar";
      pptx.title = `Laporan Audit Internal ${periodeLabel(period)}`;

      const allSlideRefs = [], frames=[];
      function newSlide() {
        const s = pptx.addSlide();
        allSlideRefs.push(s);
        const safeText = value => typeof value === "string" ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "") : value;
        const safeRuns = value => Array.isArray(value) ? value.map(safeRuns) : value && typeof value === "object" && "text" in value ? {...value, text: safeRuns(value.text)} : safeText(value);
        const addText = s.addText.bind(s);
        s.addText = (text, options) => addText(safeRuns(text), {fontFace:"Arial", ...options});
        const addTable = s.addTable.bind(s);
        s.addTable = (rows, options) => addTable(safeRuns(rows), options);
        if(previewOnly){
          const frame={items:[],name:"",get bg(){return s.background?.color||WHITE}};
          frames.push(frame);
          for(const [method,kind] of [["addText","text"],["addImage","img"],["addShape","shape"]]){
            const original=s[method].bind(s);
            s[method]=(...args)=>{
              const o=kind==="img"?args[0]:args[1];
              const value=kind==="img"?"":args[0];
              if(!frame.name&&kind==="text")frame.name=value;
              if(kind==="text"){
                const style={...o};
                const width=(o.w-.012)*96, height=o.h*96;
                let size=o.fontSize;
                while(size>6){
                  ctx.font=(o.italic?"italic ":"")+(o.bold?"bold ":"")+size*4/3+"px "+(o.fontFace||"Arial");
                  const measure=t=>ctx.measureText(t).width+(o.charSpacing||0)*4/3*Math.max(0,t.length-1);
                  let lines=0,wide=0;
                  for(const para of String(value).split("\n")){
                    lines++;
                    if(o.wrap===false){wide=Math.max(wide,measure(para));continue;}
                    let line="";
                    for(const word of para.split(/\s+/)){
                      const next=line?line+" "+word:word;
                      if(line&&measure(next)>width){lines++;line=word;}else line=next;
                      wide=Math.max(wide,measure(line));
                    }
                  }
                  if(wide<=width&&lines*size*4/3*1.13<=height)break;
                  size-=.5;
                }
                style.fontSize=size;
                frame.items.push({kind,value,o:style});
                return original(...args);
              }
              frame.items.push({kind,value,o:{...o}});
              return original(...args);
            };
          }
        }
        return s;
      }

      function shortMonth(p) {
        const [y, m] = p.split("-");
        const names = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Ags", "Sep", "Okt", "Nov", "Des"];
        return names[parseInt(m, 10) - 1] + " " + y.slice(2);
      }
      const ctx=document.createElement("canvas").getContext("2d");
      const ink="21133F",muted="574E66",lilac="EFE8FB",accent="6026B8";
      const box=(s,x,y,w,h,color)=>s.addShape(pptx.ShapeType.rect,{x,y,w,h,fill:{color},line:{transparency:100}});
      const label=(s,text,x,y,w,h,size=14,color=ink,bold=false,align="left",extra={})=>{
        if(text==null||text==="")return;
        s.addText(String(text).replace(/(\d)\.(\d{1,2})%/g,"$1,$2%"),{x,y,w,h,fontSize:size,color,bold,align,margin:0,valign:"middle",fit:"shrink",paraSpaceAfter:0,paraSpaceBefore:0,...extra});
      };
      const paper="FCFAF6",night="20113E",light="E4D7F8",gold="FFCF68";
      const serif={fontFace:"Georgia",italic:true};
      // Coordinates match the 1280 × 720 reference. All labels remain editable in PowerPoint.
      const tau=2*Math.PI, backgrounds=new Map();
      function art(s,key,draw){
        if(!backgrounds.has(key)){
          const canvas=document.createElement("canvas");
          canvas.width=1920;canvas.height=1080;
          const g=canvas.getContext("2d");
          g.scale(1.5,1.5);
          draw(g);
          backgrounds.set(key,canvas.toDataURL(key==="night"?"image/jpeg":"image/png",.96));
          canvas.width=canvas.height=1;
        }
        s.addImage({data:backgrounds.get(key),x:0,y:0,w:13.333333,h:7.5,altText:""});
      }
      function wash(g,x,y,w,h,stops){
        g.save();g.translate(x,y);g.scale(w,h);
        const fill=g.createRadialGradient(0,0,0,0,0,1);
        stops.forEach(([p,c])=>fill.addColorStop(p,c));
        g.fillStyle=fill;g.fillRect(-1,-1,2,2);g.restore();
      }
      function arc(g,x,y,r,col,width=0,a=0,b=tau){
        g.beginPath();g.arc(x,y,r,a,b);
        if(width){g.strokeStyle=col;g.lineWidth=width;g.stroke();}
        else {g.fillStyle=col;g.fill();}
      }
      function base(title,detail="",page=1,dark=false){
        const s=newSlide();s.background={color:dark?night:paper};
        if(title.startsWith("Dokumentasi"))s.background={color:"1F133C"};
        else if(dark)art(s,"night",g=>{
          const fill=g.createLinearGradient(0,0,1030,580);
          fill.addColorStop(0,"#29124d");fill.addColorStop(1,"#160e34");
          g.fillStyle=fill;g.fillRect(0,0,1280,720);
          wash(g,166,0,933,600,[[0,"#592ca5"],[1,"#592ca500"]]);
        });
        s.addShape(pptx.ShapeType.rect,{x:.71,y:.48,w:.114,h:.26,rotate:17,fill:{color:"E9AD37"},line:{transparency:100}});
        label(s,title.toLocaleUpperCase("id-ID"),.96,.402,9.27,.43,14,dark?WHITE:ink,true,"left",{charSpacing:1.3,wrap:false});
        label(s,periodeLabel(period),10.27,.40,2.4,.43,15,dark?light:muted,false,"right");
        box(s,.67,.96,12,.011,dark?"694F90":"DBD4E4");
        const desc=[detail,page>1?"Lanjutan "+page:""].filter(Boolean).join("   /   ");
        if(desc)label(s,desc,.67,1,11.9,.26,11,dark?light:muted);
        return s;
      }
      function bookend(end){
        const s=newSlide();s.background={color:"1B0F37"};
        const n=review.scope.length,cx=939.52,cy=360;
        const marks=review.scope.map((name,i)=>{
          let x,y,tx,ty;
          const dense=n>8;
          const size=dense?12:n>4?15:17;
          ctx.font=size*4/3+"px Arial";
          const w=Math.min(dense?188:n>4?201:255,ctx.measureText(name).width+29), h=dense?30:37;
          if(dense){
            const left=i<Math.ceil(n/2),side=left?-1:1;
            const j=left?i:i-Math.ceil(n/2),m=left?Math.ceil(n/2):Math.floor(n/2);
            y=cy+(j-(m-1)/2)*Math.min(78,476/(m-1));
            x=cx+side*(128+14*Math.cos((y-cy)/83));
            tx=x+side*(w/2+16);ty=y;
          }else{
            const degrees=[[],[0],[-46,134],[0,-127,127],[-45,45,-135,135],
              [-48,48,-112,112,180],[-44,44,-90,90,-136,136],
              [-54,0,54,-90,90,-136,136],[-53,0,53,-90,90,-127,180,127]][n];
            const a=degrees[i]*Math.PI/180;
            x=cx+Math.sin(a)*208;y=cy-Math.cos(a)*208;
            tx=x;ty=y+(y<cy-1?-45:45);
          }
          tx=Math.max(574+w/2,Math.min(1266-w/2,tx));
          return {name,x,y,tx,ty,w,h,size};
        });
        art(s,end?"closing":"radar",g=>{
          g.fillStyle=end?"#1c0e39":"#100924";g.fillRect(0,0,1280,720);
          if(end){
            wash(g,1152,360,700,700,[[0,"#663ec7"],[1,"#663ec700"]]);
            const fade=g.createLinearGradient(550,0,1280,0);
            fade.addColorStop(0,"#f0d79c00");fade.addColorStop(1,"#f0d79caa");
            for(let r=26;r<810;r+=38.4)arc(g,1242,324,r,fade,1.55);
            return;
          }
          wash(g,192,797,715,510,[[0,"#4a227a"],[1,"#4a227a00"]]);
          wash(g,960,360,810,635,[[0,"#6339b4"],[.56,"#351862"],[1,"#35186200"]]);
          for(const r of [474,397,346,307]){
            arc(g,cx,cy,r,"#9e61ff0e");arc(g,cx,cy,r,"#d9bfff32",1);
          }
          const face=g.createRadialGradient(cx-93,cy-219,5,cx,cy,307);
          face.addColorStop(0,"#7345b2");face.addColorStop(.57,"#3f217c");face.addColorStop(1,"#1d0e45");
          arc(g,cx,cy,307,face);arc(g,cx,cy,307,"#d4afed55",1);
          g.save();g.translate(cx,cy);
          for(let j=0;j<180;j++){
            g.rotate(tau/180);g.fillStyle=j%5?"#ffebbead":"#fff5df";g.fillRect(-.62,286,1.24,12);
            if(j%15===0){g.fillStyle="#e5d4ff3d";g.fillRect(-.55,0,1.1,274);}
          }
          g.restore();
          for(let j=1;j<=3;j++)arc(g,cx,cy,69*j,j===3?"#fcd992a3":"#d8baf079",1.35);
          const start=-150*Math.PI/180;
          for(let j=0;j<560;j++){
            const a=start+j*Math.PI/900;
            g.beginPath();g.moveTo(cx,cy);g.lineTo(cx+274*Math.cos(a),cy+274*Math.sin(a));
            g.lineWidth=1.66;g.strokeStyle=j>515?"rgba(255,232,167,"+(.27+.015*(j-515))+")":j>340?"rgba(255,190,105,"+(.09+.00084*(j-340))+")":"rgba(193,138,255,"+j*.00036+")";g.stroke();
          }
          const rim=g.createLinearGradient(cx-183,cy-225,cx+205,cy+245);
          ["#cb8d42","#fff7d7","#a86e3c","#ffdf88","#fff4c1","#c58736","#fff1c5"].forEach((c,i)=>rim.addColorStop(i/6,c));
          arc(g,cx,cy,274,rim,5.2);
          g.shadowColor="#08021dbb";g.shadowBlur=40;g.shadowOffsetY=12;
          arc(g,cx,cy,115,"#361c65");g.shadowBlur=g.shadowOffsetY=0;
          arc(g,cx,cy,115,"#fce6ff47",1);
          const hub=g.createRadialGradient(cx,cy-93,1,cx,cy,105);
          hub.addColorStop(0,"#6037a1");hub.addColorStop(1,"#251345");
          arc(g,cx,cy,104,hub);arc(g,cx,cy,104,"#ffd171ab",1.5);
          marks.forEach(({x,y,tx,ty,w,h})=>{
            const r=n>8?5:8;
            g.shadowColor="#ffbc4e";g.shadowBlur=26;arc(g,x,y,r*2,"#ffc95e55");g.shadowBlur=0;
            arc(g,x,y,r*2,"#ffdc8c99",1.3);arc(g,x,y,r,"#fff6cb");
            g.fillStyle="#291449ef";g.beginPath();
            if(g.roundRect)g.roundRect(tx-w/2,ty-h/2,w,h,5);else g.rect(tx-w/2,ty-h/2,w,h);
            g.fill();
          });
        });
        label(s,"KLA",.73,.5,1.24,.7,34,gold,true,"left",{italic:true,charSpacing:-1.3});
        label(s,"COMPUTER",2.01,.62,3.22,.48,15,WHITE,true,"left",{charSpacing:2.9});
        if(!end){
          box(s,.75,2.13,.59,.018,gold);
          label(s,"LAPORAN BULANAN",1.53,1.915,4.2,.44,15,light,true,"left",{charSpacing:2.5});
          label(s,"Audit",.64,2.4,5.08,1.55,110,WHITE,true,"left",{charSpacing:-4.4,wrap:false});
          label(s,"Internal",.60,3.78,5.83,1.76,113,gold,false,"left",{...serif,charSpacing:-4.3,wrap:false});
          label(s,periodeLabel(period),.75,6.39,5.25,.52,25,WHITE);
          label(s,n,cx/96-1,cy/96-.766,2,1.09,72,"FFDF8D",false,"center",{fontFace:"Georgia"});
          label(s,"cabang",cx/96-.9,cy/96+.32,1.8,.39,16,WHITE,false,"center",{charSpacing:.7});
          for(const m of marks)label(s,m.name,(m.tx-m.w/2+3)/96,(m.ty-m.h/2-1)/96,(m.w-6)/96,m.h/96,m.size,WHITE,false,"center",{wrap:false});
        }else{
          label(s,"Terima",.69,2.14,4.12,1.33,83,WHITE,true,"left",{charSpacing:-3,wrap:false});
          label(s,"kasih.",4.64,2.12,4.7,1.35,88,gold,false,"left",serif);
          label(s,"Divisi Audit Internal\nPT KLA Teknologi Indonesia",.76,3.84,8.7,1,23,WHITE);
          label(s,"Integritas     /     Profesionalisme     /     Perbaikan berkelanjutan",.76,6.49,10.6,.4,15,light);
        }
      }
      bookend(false);
      function wrap(value,w,pt,bold=false){
        ctx.font=(bold?"bold ":"")+pt*96/72+"px Arial";
        const max=w*96*.92,lines=[];
        for(const p of String(value??"—").split(/\r?\n/)){
          let line="";
          for(const word of p.trim().split(/\s+/).filter(Boolean)){
            if(line&&ctx.measureText(line+" "+word).width<=max){line+=" "+word;continue;}
            if(line)lines.push(line);
            line="";
            for(const c of word){
              if(line&&ctx.measureText(line+c).width>max){lines.push(line);line="";}
              line+=c;
            }
          }
          if(line)lines.push(line);
        }
        return lines;
      }
      function section(title,blocks,detail=""){
        let slide,y=0,page=0;
        const next=()=>{
          slide=base(title,detail,++page);
          y=1.32;
          
        };
        for(const b of blocks){
          const lines=[...wrap(b.title||"",11.55,16,true).map(t=>[t,16,PURPLE,true]),
            ...wrap(b.status||"",11.55,12,true).map(t=>[t,12,accent,true]),
            ...wrap(b.body||"",11.55,15).map(t=>[t,15,ink,false])];
          if(!lines.length)continue;
          let pos=0;
          if(!slide)next();
          if(y>1.35&&lines.length<=17&&y+lines.length*.303+.21>6.89)next();
          while(pos<lines.length){
            if(y+.51>6.89)next();
            const count=Math.min(lines.length-pos,Math.floor((6.89-y-.19)/.303));
            const h=.18+count*.303;
            box(slide,.67,y,11.99,.012,"DBD4E4");
            
            lines.slice(pos,pos+count).forEach(([t,pt,col,strong],j)=>label(slide,t,.71,y+.09+j*.303,11.92,.30,pt,col,strong,"left",{wrap:false}));
            y+=h+.13;pos+=count;
            if(pos<lines.length)next();
          }
        }
      }
      const picked=daftarPilihan(review,reviewed);
      const photos=mediaLaporan(review,reviewed);
      const failed=photos.filter(f=>f.media.some(m=>m.type!=="video"&&!dataUrlCache.get(m.url)?.data));
      if(failed.length)throw Error("Foto gagal dimuat pada "+failed.map(f=>f.branch+" ("+f.title+")").join(", ")+". Coba lagi atau atur pilihan di Pengaturan lanjutan, lalu Dokumentasi foto.");

      const p=review.performance;
      const plan=bagianUtama(review,reviewed);
      const sopRated=p.filter(x=>x.sop!=null&&!x.sopNew);
      const percent=(v,d=1)=>reportPct(v,d).replace(".",",");
      const count=review.previous?review.comparisonRows.reduce((n,x)=>n+x.berulang.length,0):review.scope.length;
      const total=review.previous||review.master;
      const overview=base("Ringkasan manajemen");
      const ratio=total?count/total:0;
      const disc=document.createElement("canvas");disc.width=disc.height=900;
      const pen=disc.getContext("2d");
      const segments=Math.min(90,Math.max(1,total)),step=tau/segments, gap=Math.min(.024,step*.1);
      for(let i=0;i<segments;i++){
        const a=-Math.PI/2+step*i, b=a+step-gap;
        arc(pen,450,450,387,"#E5DCF3",101,a,b);
        const v=Math.min(1,segments*ratio-i);
        if(v>0)arc(pen,450,450,387,"#6026B8",101,a,a+(b-a)*v);
      }
      overview.addImage({data:disc.toDataURL("image/png"),x:.6,y:1.54,w:4.94,h:4.94});
      disc.width=disc.height=1;
      const ratioWidth=String(count).length>1?1.76:1.24;
      const leftRatio=3.07-(ratioWidth+1.46)/2;
      label(overview,count,leftRatio,3.11,ratioWidth,1.18,74,ink,true,"right",{charSpacing:-2,wrap:false});
      label(overview,"/ "+total,leftRatio+ratioWidth+.07,3.46,1.54,.75,37,muted,false,"left",{wrap:false});
      label(overview,review.previous?"temuan berulang":"cakupan cabang",1.36,4.27,3.42,.42,16,muted,false,"center");
      const comparisonPeriods=new Set(review.comparisonRows.map(x=>x.prevPeriod).filter(Boolean));
      const prevText=comparisonPeriods.size===1?periodeLabel([...comparisonPeriods][0]).split(" ")[0]:"sebelumnya";
      const headline=review.previous?
        [ratio===0?"Tidak ada temuan":ratio===1?"Semua temuan":ratio===.5?"Separuh temuan":ratio>=.4&&ratio<.5?"Hampir separuh temuan":count+" dari "+total+" temuan",prevText+(ratio===0?" yang berulang.":" muncul lagi.")]:
        ["Cakupan audit",periodeLabel(period)];
      label(overview,headline[0],5.96,1.36,6.66,.71,38,ink,true,"left",{charSpacing:-1.1,wrap:false});
      label(overview,headline[1],5.94,2.03,6.71,.73,39,accent,false,"left",{...serif,wrap:false});
      const summarySize=wrap(reviewed.summary,6.67,19).length<=9?19:16;
      const summaryLines=wrap(reviewed.summary,6.67,summarySize);
      const hero=summaryLines.splice(0,11);
      const stride=summarySize===19?.384:.324;
      hero.forEach((a,i)=>label(overview,a,5.98,3.05+i*stride,6.7,stride,summarySize,muted,false,"left",{wrap:false}));
      label(overview,"Laporan mencakup "+p.length+" dari "+review.master+" cabang.",.67,6.8,11.3,.36,13,muted);
      if(summaryLines.length)section("Ringkasan manajemen (lanjutan)",[{body:summaryLines.join(" ")}]);
      function frekuensi(){
        const s=base("Hasil pemeriksaan SOP","",1,true);
        const good=sopRated.filter(x=>x.sop>=90).length;
        label(s,good+" / "+sopRated.length,.64,1.79,4.9,1.34,81,gold,true,"left",{charSpacing:-2.8,wrap:false});
        label(s,"cabang mencapai skor SOP minimal 90%.",.69,3.23,4.71,1.42,28,WHITE,true);
        label(s,"Rata-rata SOP  "+percent(reportAvg(sopRated.map(x=>x.sop))/100),.70,5.18,4.69,.56,22,light,false,"left",serif);
        label(s,"Jumlah cabang per temuan",5.78,1.5,6.9,.53,20,gold,true);
        if(!review.findings.length)label(s,"Tidak ada temuan tercatat.",5.78,2.48,6.8,.64,16,WHITE);
        review.findings.slice(0,5).forEach((f,i)=>{
          const y=2.24+i*.82;
          box(s,5.78,y,6.88,.012,"775998");
          label(s,f.text,5.78,y+.04,6.06,.71,16,WHITE);
          label(s,f.branches.length,11.94,y+.08,.71,.6,23,gold,true,"right");
        });
        label(s,"Satu cabang bisa memiliki beberapa jenis temuan.",.67,6.77,11.3,.4,13,light);
      }
      function trendPanel(key){
        const data=trendInputs[key],series=data.series.filter(q=>q.values.some(Number.isFinite));
        if(!series.length)return;
        const s=base(REPORT_TREND_TITLES[key],"",1,true);
        const vals=series.flatMap(q=>q.values).filter(Number.isFinite);
        const max=Math.max(.0001,...vals.map(Math.abs),key==="Service Ratio"?0.001:1);
        const dual=series.length===2;
        series.forEach((q,k)=>{
          const x=.66+k*6.17;
          label(s,percent(q.values[5],data.decimals),x,1.18,5.86,1.33,78,k?"D1B8FF":gold,true,"left",{charSpacing:-2.7,wrap:false});
          if(dual)label(s,q.name,x+.07,2.62,5.83,.39,18,k?"D1B8FF":gold,true);
        });
        if(!dual){
          const q=series[0],v=q.values.filter(Number.isFinite),current=q.values[5];
          const what=key==="Audit SOP & Kepatuhan"&&p.some(x=>x.kep!=null&&!x.kepComplete)?"Indeks gabungan periode ini masih sementara.":
            key==="Service Ratio"?"Rasio servis "+q.name.toLowerCase()+" tersedia untuk "+v.length+" bulan.":
            v.length>=2&&Number.isFinite(current)&&current>Math.max(...q.values.slice(0,5).filter(Number.isFinite))?"Rata-rata bulan ini tertinggi dari "+v.length+" bulan dengan data.":
            "Data tersedia untuk "+v.length+" dari 6 bulan.";
          label(s,what,6.24,1.27,6.38,1.39,27,WHITE,false,"left",serif);
        }
        const low=Math.min(0,...vals),scale=2.21/(max-low),zero=5.9+low*scale;
        box(s,.67,zero,12,.014,"8870A4");
        trendPeriods.forEach((month,i)=>{
          const cx=1.67+2*i;
          label(s,shortMonth(month),cx-.94,6.03,1.88,.38,14,light,true,"center");
          series.forEach((q,k)=>{
            const v=q.values[i],cx2=cx+(dual?(k?.46:-.46):0),w=dual?.72:1.19;
            const y=Number.isFinite(v)?zero-v*scale:zero;
            const color=dual?(k?"C8AEFF":gold):i===5?gold:"C8AEFF";
            if(Number.isFinite(v)&&v!==0)box(s,cx2-w/2,Math.min(y,zero),w,Math.abs(v)*scale,color);
            label(s,percent(v,data.decimals),cx2-(dual?.456:.94),y-.398,dual?.912:1.88,.34,dual?11.5:15,v<0?ink:WHITE,true,"center");
          });
        });
        label(s,"Cakupan cabang dapat berbeda setiap bulan."+(series.some(q=>q.values.some(v=>!Number.isFinite(v)))?" Tanda pisah berarti data tidak tersedia.":""),.67,6.78,11.35,.38,12,light);
      }
      function missingNote(list){
        const groups=new Map();
        list.filter(x=>x.kep!=null).forEach(x=>(x.kepMissing||[]).forEach(k=>{
          if(!groups.has(k))groups.set(k,[]);
          groups.get(k).push(x.name);
        }));
        if(!groups.size)return "";
        const parts=Array.from(groups,([key,names])=>key.toLowerCase()+" di "+(names.length===p.length?"seluruh cabang":names.length>5?names.length+" cabang":names.join(", ")));
        return "* Data "+parts.join(" serta ")+" belum tersedia.";
      }
      function tableLead(t){
        const sum=fn=>p.reduce((acc,x)=>acc+(fn(x)||0),0);
        const avgSop=reportAvg(sopRated.map(x=>x.sop));
        const top=(get,order=-1)=>p.filter(x=>Number.isFinite(get(x))).sort((x,y)=>order*(get(x)-get(y)))[0];
        const stock=p.filter(x=>x.stock?.total);
        const good=top(x=>x.sopNew?null:x.sop);
        const late=p.filter(x=>Number.isFinite(x.display.unit_dinilai)&&Number.isFinite(x.display.unit_dalam_batas));
        switch(t.title){
          case "Ringkasan kinerja cabang":{
            const s=good?.sop;
            const leaders=sopRated.filter(x=>x.sop===s);
            if(leaders.length===1&&sopRated.length>1){
              const bestStock=top(x=>x.kes),lowDisplay=top(x=>x.display.skor_display,1);
              const both=bestStock===good&&p.filter(x=>x.kes===good.kes).length===1&&p.filter(x=>x.kes!=null).length>1;
              return [good.name+(both?" unggul dalam SOP dan stok":" meraih skor SOP tertinggi"),lowDisplay===good&&p.filter(x=>x.display.skor_display!=null).length>1&&p.filter(x=>x.display.skor_display===good.display.skor_display).length===1?"tetapi skor display terendah.":both?"dengan skor SOP "+percent(s/100)+".":"sebesar "+percent(s/100)+".",false];
            }
            return [p.length+" / "+review.master,"cabang tercakup dalam laporan bulan ini."];
          }
          case "Audit SOP dan kepatuhan":return avgSop==null?["Cabang baru","Hasil pemeriksaan awal.",false]:[percent(avgSop/100),"Rata-rata skor pemeriksaan SOP di "+sopRated.length+" cabang."];
          case "Kesehatan stok dan hasil opname":return stock.length?[sum(x=>x.stock?.ok??((x.stock?.total||0)-(x.stock?.lines||0)))+" / "+sum(x=>x.stock?.total),"baris lengkap dalam Berita Acara "+stock.length+" cabang."]:[percent(reportAvg(p.map(x=>x.kes))),"Rata-rata kesehatan stok."];
          case "Selisih barang per cabang":return ["Auditor mencatat "+sum(x=>x.stock?.lines)+" baris selisih","di "+t.rows.length+" cabang.",false];
          case "Rasio servis":{
            const watch=t.rows.filter(r=>/monitoring|pantau|perhatian/i.test(r.join(" ")));
            return watch.length?["Rasio servis perlu ditinjau",watch.length<=2?"di "+watch.map(r=>r[0]).join(" dan ")+".":"di "+watch.length+" cabang.",false]:[String(t.rows.length),"cabang memiliki data rasio servis."];
          }
          case "Kas kecil":return [p.filter(x=>x.cash<0).length+" / "+t.rows.length,"cabang mencatat saldo kas kecil negatif."];
          case "Inventaris dan fasilitas":return [sum(x=>x.damaged)+" / "+sum(x=>x.invTotal),"entri inventaris berstatus rusak."];
          case "Monitoring display":return late.length?[late.reduce((n,x)=>n+x.display.unit_dinilai-x.display.unit_dalam_batas,0)+" / "+late.reduce((n,x)=>n+x.display.unit_dinilai,0),"unit melewati batas usia pajang."]:[String(t.rows.length),"cabang memiliki skor display."];
          case "Analisis lintas cabang":return [t.rows[0][2]+" / "+p.length,"cabang kembali mencatat temuan “"+t.rows[0][0].replace(/^Ada /i,"")+"”."];
          case "Temuan berulang":return review.previous?[count+" / "+review.previous,"temuan sebelumnya muncul kembali."]:[String(t.rows.length),"cabang memiliki data pembanding."];
          case "Perkembangan sejak audit terakhir":{
            const diff=review.lastAuditTable.rows.map(([name,key,,a,b])=>({name,key,delta:Math.round((parseFloat(b)-parseFloat(a))*10)/10})).filter(x=>Number.isFinite(x.delta)).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta))[0];
            return diff?.delta?[diff.key+" "+diff.name,(diff.delta>0?"naik ":"turun ")+String(Math.abs(diff.delta)).replace(".",",")+" poin persentase.",false]:[String(t.rows.length),"cabang memiliki audit pembanding."];
          }
          case "Risiko yang telah dinilai":return [String(t.rows.length),"cabang memiliki penilaian risiko terkonfirmasi."];
          case "Kinerja auditor":return [String(t.rows.length),"auditor memiliki catatan KPI bulan ini."];
          default:return [String(t.rows.length),"jenis temuan berdasarkan jumlah cabang."];
        }
      }
      function reportTable(t){
        if(!t.rows.length)return;
        const weights=t.headers.map((a,i)=>/^(Temuan|Pola berulang|Jenis|Area terkonfirmasi|Data belum)/.test(a)?3.25:
          t.title.startsWith("Perkembangan")?i?2.2:1.2:
          /^(Cabang|Auditor|Indikator|Catatan|Status|Audit pembanding)/.test(a)?1.65:/^Jumlah|^Maks/.test(a)?.9:1.22);
        const total=weights.reduce((a,b)=>a+b,0), widths=weights.map(v=>12*v/total);
        const fs=t.headers.length>5?15:17;
        const rows=t.rows.map(r=>r.map((v,j)=>wrap(v,widths[j]-.21,fs,true)));
        const header=t.headers.map((v,j)=>wrap(v,widths[j]-.21,13,true));
        const depth=row=>Math.max(1,...row.map(a=>a.length));
        const headerH=Math.max(.51,.12+depth(header)*.225);
        const focus=t.headers.findIndex(col=>/^(Display|Baris lengkap|Baris selisih|Aksesori|Rusak|Lewat umur|Berulang|Sisa saldo|Jumlah|Skor maks\.|KPI)$/.test(col));
        const selected=t.title.startsWith("Perkembangan")&&t.headers.includes("Kesehatan stok")?t.headers.indexOf("Kesehatan stok"):focus>0?focus:1;
        const vals=t.rows.map(row=>{const v=String(row[selected]);return v.includes("/")?NaN:parseFloat(v.replace(",","."));});
        const nums=vals.filter(Number.isFinite);
        const extreme=/Display|Sisa saldo/.test(t.headers[selected])?Math.min(...nums):Math.max(...nums);
        const dataRows=rows.map((row,i)=>({row,i,h:Math.max(rows.length<=5?.652:.46,depth(row)*fs*.0176+.11)}));
        const [lead,caption,numeric=true]=tableLead(t);
        let s,y,page=0,names=[];
        const footer=()=>{
          const scope=p.filter(x=>names.includes(x.name));
          const note=t.title==="Ringkasan kinerja cabang"?missingNote(scope):t.note;
          if(note)label(s,note,.67,6.54,11.25,.62,12,muted);
        };
        function paint(row,h,head,i){
          let x=.67;
          box(s,x,y,12,h,head?"29164E":paper);
          row.forEach((lines,j)=>{
            const value=lines.join("\n"),col=t.headers[j];
            const key=!head&&j===selected&&nums.length>1&&Math.min(...nums)!==Math.max(...nums)&&vals[i]===extreme;
            const hl=!head&&j===selected;
            if(hl)box(s,x,y,widths[j],h,key?"FFE7AF":lilac);
            const color=head?WHITE:key?"49260C":hl?"522398":ink;
            const align=!j||/^(Jenis|Catatan|Data belum|Area terkonfirmasi|Status)/.test(col)?"left":"right";
            label(s,value,x+.105,y+.018,widths[j]-.21,h-.036,head?13:fs,color,head||!j||hl,align);
            x+=widths[j];
          });
          y+=h;
          if(!head)box(s,.67,y-.011,12,.011,"DCD4E5");
        }
        function next(){
          if(s)footer();
          s=base(t.title,"",++page);names=[];
          if(page===1){
            if(numeric){
              const w=lead.includes(" / ")?Math.min(6.2,lead.length*.5+.15):Math.min(6.2,Math.max(2.12,lead.length*.57+.51));
              const match=lead.match(/^(\d+) \/ (\d+)$/);
              if(match){
                const left=match[1].length*.64+.13;
                label(s,match[1],.61,1.14,left,1.36,82,accent,true,"left",{charSpacing:-2.9,wrap:false});
                label(s,"/ "+match[2],.74+left,1.57,w-left-.09,.85,44,accent,false,"left",{charSpacing:-1.3,wrap:false});
              }else label(s,lead,.61,1.14,w,1.36,76,accent,true,"left",{charSpacing:-2.9,wrap:false});
              label(s,caption,.94+w,1.14,11.7-w,1.36,26,ink,true);
            }else{
              label(s,lead,.65,1.095,11.98,.695,36,ink,true,"left",{charSpacing:-1.2,wrap:false});
              label(s,caption,.64,1.78,12.01,.7,37,accent,false,"left",{...serif,wrap:false});
            }
            y=2.71;
          }else y=1.41;
          paint(header,headerH,true,0);
        }
        next();
        for(const {row,i,h} of dataRows){
          const branch=String(t.rows[i][0]).replace(/ \(baru\)$/,"");
          if(y+h>6.49&&names.length)next();
          let start=0;
          const rowStep=fs*.0176;
          while(start<depth(row)){
            const room=Math.max(1,Math.floor((6.49-y-.107)/rowStep));
            const n=Math.min(room,depth(row)-start);
            const cells=row.map(a=>a.slice(start,start+n));
            if(start&&!cells[0].length)cells[0]=[branch];
            names.push(branch);
            paint(cells,Math.min(6.49-y,Math.max(.43,n*rowStep+.107,h<1?h:0)),false,i);
            start+=n;
            if(start<depth(row))next();
          }
        }
        footer();
      }
      function renderPhotos(items){
        const groups=new Map();
        const max=4;
        const drawMedia=(s,m,x,y,w,h)=>{
          box(s,x,y,w,h,"120E25");
          if(m.type==="video"){
            if(!/^https?:\/\//i.test(m.url))throw Error("Tautan video tidak valid.");
            label(s,"Buka video",x+.04,y,w-.08,h,15,gold,true,"center",{hyperlink:{url:m.url}});
          }else{
            const img=dataUrlCache.get(m.url),scale=Math.min(w/img.width,h/img.height);
            const iw=img.width*scale,ih=img.height*scale;
            s.addImage({data:img.data,x:x+(w-iw)/2,y:y+(h-ih)/2,w:iw,h:ih});
          }
        };
        const notes=[];
        for(const f of items){
          if(!groups.has(f.branch))groups.set(f.branch,[]);
          const pages=Math.ceil(f.media.length/max);
          const long=wrap(f.note||"",3.75,12).length>4;
          if(long)notes.push({title:f.branch+" · "+f.title,body:f.note});
          for(let i=0;i<pages;i++){
            groups.get(f.branch).push({text:f.title+(pages>1?" ("+(i+1)+"/"+pages+")":""),note:long?"Lihat catatan lengkap setelah dokumentasi.":f.note,media:f.media.slice(i*max,(i+1)*max)});
          }
        }
        // Kelompokkan maksimal tiga temuan kecil, tanpa memisahkan urutan bukti suatu temuan.
        for(const [branch,entries] of groups){
          let i=0;
          while(i<entries.length){
            const first=entries[i++];
            const slot=[first];
            if(first.media.length===1){
              while(slot.length<3 && i<entries.length && entries[i].media.length===1 && wrap(entries[i].text,3.78,15,true).length<=3 && wrap(first.text,3.78,15,true).length<=3)slot.push(entries[i++]);
            }
            const s=base("Dokumentasi   /   "+branch,"",1,true);
            if(slot.length>1){
              const width=(12-.24*(slot.length-1))/slot.length;
              slot.forEach((f,j)=>{
                const x=.67+(width+.24)*j;
                label(s,f.text,x,1.4,width,.67,15,WHITE,true);
                drawMedia(s,f.media[0],x,2.2,width,slot.some(a=>a.note)?3.49:4.34);
                label(s,f.note,x,5.79,width,1.02,12,light);
              });
            }else{
              const m=first.media;
              if(m.length===1){
                drawMedia(s,m[0],.6,1.47,5.67,5.22);
                label(s,first.text,6.65,first.note?1.84:2.28,5.85,first.note?1.58:3.22,28,gold,true);
                label(s,first.note,6.67,3.64,5.85,1.88,16,WHITE);
              }else{
                label(s,first.text,.67,1.23,12,.66,26,WHITE,true);
                const h=first.note?3.96:4.54;
                const portrait=m.every(a=>a.type==="video"||dataUrlCache.get(a.url).height>dataUrlCache.get(a.url).width);
                const slots=(m.length===2||portrait)?m.map((_,idx)=>[.67+idx*12.16/m.length,2,12.16/m.length-.16,h]):
                  m.length===3?[[.57,2,6.2,3.96],[6.98,2,5.78,1.91],[6.98,4.05,5.78,1.91]]:
                  [[.57,2,5.99,1.91],[6.76,2,5.99,1.91],[.57,4.05,5.99,1.91],[6.76,4.05,5.99,1.91]];
                m.forEach((v,k)=>drawMedia(s,v,...slots[k]));
                label(s,first.note,.67,6.1,11.94,.76,15,light);
              }
            }
          }
        }
        section("Keterangan bukti",notes);
      }
      // A single narrative layout for cross-branch patterns, store analysis and conclusions.
      function brief(title,lead,emphasis,items,dark=true,foot=""){
        const textColor=dark?WHITE:ink,subColor=dark?light:muted,focus=dark?gold:accent;
        const pages=[];let group=[],used=0;
        const flush=()=>{if(group.length)pages.push({group,used});group=[];used=0;};
        for(const item of items){
          const lines=[...wrap(item.title||"",6.41,18,true).map(t=>[t,18,textColor,true]),
            ...wrap(item.status||"",6.41,13,true).map(t=>[t,13,focus,true]),
            ...wrap(item.body||"",6.41,17).map(t=>[t,17,subColor,false])];
          let start=0;
          while(start<lines.length){
            const len=Math.min(lines.length-start,14);
            const height=len*.34+.30;
            if(used+height>5.16)flush();
            group.push(lines.slice(start,start+len));used+=height;start+=len;
          }
        }
        flush();
        pages.forEach(({group,used},i)=>{
          const s=base(title,"",i+1,dark);
          const numeric=/^\d+ \/ \d+$/.test(lead);
          const long=emphasis.length>46;
          label(s,lead,.65,1.82,4.76,1.75,numeric?78:43,numeric?focus:textColor,true,"left",{charSpacing:numeric?-2.6:-1.4,wrap:!numeric});
          label(s,emphasis,.66,3.49,4.79,1.78,long?27:34,focus,false,"left",serif);
          let y=4-used/2;
          group.forEach((block,k)=>{
            if(k)box(s,5.96,y,6.71,.012,dark?"735692":"DBD4E4");
            y+=.13;
            block.forEach(([line,pt,col,strong])=>{
              label(s,line,5.96,y,6.71,.335,pt,col,strong,"left",{wrap:false});
              y+=.34;
            });
            y+=.17;
          });
          if(foot)label(s,foot,.67,6.65,11.28,.52,12,subColor);
        });
      }
      for(const part of plan){
        if(part.frekuensi)frekuensi();
        else if(part.prioritas)section("Temuan prioritas",picked.penting.map(f=>({title:f.branch+"  •  "+f.title,status:f.cat,body:f.note})),"Pilihan auditor");
        else if(part.id==="Cross-Branch Analysis"){
          const patterns=review.patterns.filter(x=>x.branches.length>1);
          if(patterns.length)brief("Analisis lintas cabang",patterns[0].branches.length+" / "+p.length,
            "cabang kembali mencatat "+patterns[0].text.replace(/^ada /i,"")+".",
            patterns.map(x=>({title:x.branches.join(", "),body:x.text.replace(/^ada /i,"")+" · Pengulangan terpanjang di satu cabang mencapai "+x.streak+" audit."})),
            true,"Riwayat temuan menunjukkan pola berulang. Penyebabnya perlu diperiksa di tiap cabang.");
        }else {
          reportTable(part.tabel);
          if(part.tren)trendPanel(part.tren);
        }
      }
      for(const branch of review.scope){
        const blocks=picked.insight.filter(x=>x.branch===branch);
        if(!blocks.length)continue;
        const inc=blocks.some(x=>/wawancara|pelanggan/i.test(x.title));
        brief(inc?"Analisis toko dan insight wawancara":"Analisis toko",branch,inc?"Hasil audit dan wawancara":"Analisis auditor",blocks,false);
      }
      const chosen=items=>items.map(x=>({...x,title:x.branch+"   /   "+x.title}));
      section("Evaluasi pengendalian internal",chosen(picked.kontrol));
      section("Praktik kerja positif",chosen(picked.praktik));
      {
        const paragraphs=reviewed.conclusion.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
        const first=paragraphs[0];
        const useFirst=paragraphs.length>1&&first.length<=92;
        const words=useFirst?first.split(/\s+/):[];
        const pivot=first.startsWith("Skor SOP mencapai ")?3:Math.ceil(words.length*.47);
        const lead=useFirst?words.slice(0,pivot).join(" "):"Hasil audit";
        const emphasis=useFirst?words.slice(pivot).join(" "):periodeLabel(period);
        const group=paragraphs.slice(useFirst?1:0).map(body=>{
          const title=/pengulangan|muncul|temuan sebelumnya|perbaikan/i.test(body)?"Perkembangan temuan":
            /mismatch|persediaan|barang|opname/i.test(body)?"Persediaan":
            /inventaris|pajang|display/i.test(body)?"Fasilitas dan display":
            /kas kecil/i.test(body)?"Kas kecil":/SOP/.test(body)?"Kepatuhan SOP":"";
          return {title,body};
        });
        brief("Kesimpulan audit",lead,emphasis,group,true,p.length<=5?"Cakupan audit meliputi "+review.scope.join(", ")+".":"Cakupan audit meliputi "+p.length+" cabang.");
        const actions=[];
        for(const [j,a] of reviewed.actions.entries()){
          const info=[a.priority&&a.priority!=="Belum ditentukan"&&"Prioritas "+a.priority,a.target&&"Target "+a.target].filter(Boolean).join("    /    ");
          const content=wrap(a.body,7.98,16).map(t=>[t,16,ink]);
          const details=wrap(info,7.98,13).map(t=>[t,13,accent]);
          const all=content.concat(details);
          for(let i=0;i<all.length;i+=4)actions.push([String(j+1).padStart(2,"0"),a.title+(i?" (lanjutan)":""),a.pic,all.slice(i,i+4)]);
        }
        for(let i=0;i<actions.length;i+=3){
          const s=base("Rekomendasi audit","",1+i/3);
          label(s,reviewed.actions.length+" tindakan",.67,1.19,reviewed.actions.length>9?2.99:2.6,.79,36,ink,true,"left",{charSpacing:-1,wrap:false});
          label(s,"yang disarankan",reviewed.actions.length>9?3.72:3.32,1.16,7.62,.85,38,accent,false,"left",serif);
          actions.slice(i,i+3).forEach(([num,title,pic,lines],j)=>{
            const y=2.16+j*1.48;
            box(s,.67,y,12,.013,"DBD4E4");
            label(s,num,.67,y+.09,.81,.71,34,accent,false,"left",serif);
            label(s,title,1.61,y+.08,2.71,.79,18,ink,true);
            label(s,pic,1.62,y+.87,2.72,.49,13,muted);
            lines.forEach(([t,pt,c],k)=>label(s,t,4.57,y+.115+.31*k,8.09,.31,pt,c,false,"left",{wrap:false}));
          });
          if(reviewed.actions.some(a=>a.pic||a.target))label(s,"Penanggung jawab dan target merupakan usulan auditor.",.67,6.8,11.29,.37,12,muted);
        }
      }
      if(reviewText(reviewed.nextPlan))section("Rencana audit berikutnya",[{title:periodeLabel(addMonths(period,1)),body:reviewed.nextPlan}]);
      renderPhotos(picked.utama);
      bookend(true);
      allSlideRefs.forEach((s,i)=>{
        if(i===0||i===allSlideRefs.length-1)return;
        label(s,String(i+1).padStart(2,"0"),12.14,6.84,.54,.30,13,[night,"1F133C"].includes(s.background?.color)?gold:accent,true,"right");
      });

      if(previewOnly){frames[0].name="Sampul";frames[frames.length-1].name="Penutup";return frames;}
      setProgress("Menyimpan file\u2026");
      await saveStablePptx(pptx, `Laporan Audit ${periodeLabel(period)}.pptx`);
      }; // end deferred export
      runExportRef.current.waktuDraf=pemulihanDipilih?.time;
      setReviewDraft(mulai);
      setReviewData(review);
    } catch (err) {
      setError("Gagal memuat laporan: " + err.message);
    } finally {
      setGenerating(false);
      setProgress("");
    }
  }

  function reload(ids,chosen,item=null){
    if(generating||!bolehGanti())return;
    setSelectedBranchIds(ids);setMultiAuditChoices(chosen);setPendingMultiAudit([]);
    return generate(chosen,item,ids);
  }
  const options=<div style={{display:"grid",gap:10,marginTop:12}}>
    {!!pendingMultiAudit.length&&<details><summary>Tanggal audit ganda ({pendingMultiAudit.length})</summary>
      <p style={gayaKecil}>Secara otomatis laporan memakai audit terbaru tiap modul. Mengubah tanggal akan memuat ulang ringkasan.</p>
      {pendingMultiAudit.map(m=>{
        const k=m.branchId+"|"+m.moduleKey;
        return <label key={k} style={{display:"block",marginBottom:8}}>{m.branchName} · {m.moduleLabel}
          <select className="input" disabled={generating} value={multiAuditChoices[k]||m.options[0].id} onChange={e=>reload(selectedBranchIds,{...multiAuditChoices,[k]:e.target.value})}>
            {m.options.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}
          </select></label>;
      })}
    </details>}
    <details><summary>Atur cakupan cabang</summary>
      <BranchMultiSelect branches={allBranches} selectedIds={filterIds} onChange={ids=>{if(!generating)setFilterIds(ids)}}/>
      <div style={gayaBaris}>
        <button className="btn" disabled={generating||!filterIds?.length} onClick={()=>reload(filterIds,{})}>Terapkan pilihan</button>
        <button className="btn-ghost" disabled={generating} onClick={()=>reload(null,{})}>Cakupan otomatis</button>
      </div>
    </details>

  </div>;
  return <div style={{flex:1,minWidth:0}}>
    <div style={{width:"100%",boxSizing:"border-box",padding:"18px clamp(10px, 2%, 26px) 40px",textAlign:"left"}}>
      <div style={{...gayaBaris,justifyContent:"space-between",marginBottom:14}}>
        <div className="display" style={{fontSize:21,fontWeight:600}}>Laporan Bulanan</div>
        <div style={{...gayaBaris,gap:5}}>
          <button aria-label="Bulan sebelumnya" className="btn-ghost" disabled={generating} onClick={()=>changePeriod(addMonths(period,-1))}>‹</button>
          <input aria-label="Periode laporan" type="month" className="input" value={period} style={{width:"min(170px,46vw)"}} disabled={generating} onChange={e=>changePeriod(e.target.value)}/>
          <button aria-label="Bulan berikutnya" className="btn-ghost" disabled={generating} onClick={()=>changePeriod(addMonths(period,1))}>›</button>
          <button className="btn-ghost" aria-label="Perbarui data audit" title="Perbarui data audit" disabled={generating} onClick={()=>reload(selectedBranchIds,multiAuditChoices)}>↻</button>
        </div>
      </div>
      {done&&!notice&&!generating&&<p role="status">Unduhan PPT sudah disiapkan.</p>}
      {generating&&<p role="status">{progress||"Memuat ringkasan…"}</p>}
      {error&&<div role="alert" style={{...gayaPanel,marginBottom:12,color:"var(--danger-text)"}}>{error}</div>}
                {prefix && drafPeriode.length>0&&<details style={{marginBottom:16}}>
            <summary style={{cursor:"pointer",fontSize:14,fontWeight:600}}>Lanjutkan draf di browser ini ({drafPeriode.length})</summary>
            {drafPeriode.map(item=><div key={item.key} style={{...gayaPanel,marginTop:8}}>
              <strong style={{fontSize:13}}>{new Date(item.time).toLocaleString("id-ID")}</strong>
              <p style={gayaKecil}>{item.ids.map(id=>allBranches.find(b=>String(b.id)===String(id))?.name||"Cabang tidak tersedia").join(", ")}</p>
              <div style={gayaBaris}>
                <button className="btn" onClick={()=>bukaLokal(item)} disabled={generating||!allBranches.length}>Buka draf</button>
                <button className="btn-ghost" disabled={generating} onClick={()=>{
                  if(window.confirm("Hapus draf laporan ini dari browser? Data audit tetap tersimpan.")){
                    try {window.localStorage.removeItem(item.key);setTersedia(daftarDraf(prefix));}
                    catch {setError("Browser tidak mengizinkan penghapusan draf.");}
                  }
                }}>Hapus draf</button>
              </div>
            </div>)}
          </details>}

      {reviewData&&reviewDraft?<MonthlyAuditReview key={reviewData.draftKey||period} review={reviewData} draft={reviewDraft} setDraft={ubahDraf} notice={notice} onSave={prefix?simpanLokal:null} onExport={exportReviewed} options={options} generating={generating} progress={progress} slides={slides} closePreview={()=>setSlides(null)}/>:
        !generating&&<button className="btn" disabled={!profile?.id} onClick={()=>reload(null,{})}>Muat ulang ringkasan</button>}
    </div>
  </div>;
}
