import { readMonthlyDisplay, performanceRows, reportTables, riskRowsFor, latestBA, stockSnapshot, valid, pct as reportPct, money as reportMoney, avg as reportAvg } from "../lib/monthlyReport";
import { useState, useEffect, useRef } from "react";
import { supabase } from "../lib/supabaseClient";
import { calcWeightedFromRecord, CATS, CONDITION_ITEMS, isLegacyChecklistRecord, listFailedItems, nowPeriode, periodeLabel, addMonthsToPeriod } from "../lib/sopConfig";
import { kesehatanStatusInfo, serviceStatusInfo, laptopStatusInfo } from "../lib/stokConfig";
import { INVENTARIS_CATEGORIES } from "./AuditInventaris";
import { bentukPerItem, statusKategori } from "../lib/format-ba";
import { normalizeAnalisis, STATUS_HIPOTESIS, KECUKUPAN_KONTROL, PELAKSANAAN_KONTROL, VALIDASI_PRAKTIK, CAKUPAN_PRAKTIK, masalahPengendalian, masalahBestPractice } from "./AnalisisToko";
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
  if(patterns.length)push(insights,"pattern", "Lintas cabang", "Pola temuan berulang", `${patterns[0].text}: ${patterns[0].branches.join(", ")} (hingga ${patterns[0].streak} audit). Indikasi pola, bukan bukti penyebab sistemik.`,false);
  if(previous)push(insights,"comparison","Lintas cabang","Perbandingan audit",`${notRepeated} dari ${previous} temuan sebelumnya tidak ditemukan kembali pada sumber yang dapat dibandingkan.`,false);
  let confirmedCount=0,draftCount=0;
  branches.forEach(b=>{
    const entries=analisisByBranch[b.id]||[];
    const entry=entries.find(e=>e.data?.dikonfirmasi===true);
    if(!entry){if(entries.length)draftCount++;return;}
    confirmedCount++;
    const d=normalizeAnalisis(entry.data);
    const prefix=String(b.id)+":"+String(entry.id);
    // Ringkasan yang telah dipilih auditor; jangan ekspor jawaban wawancara mentah.
    push(insights,prefix+":summary",b.name,"Ringkasan wawancara",d.ringkasanWawancaraPpt,false,"Keterangan narasumber; bukan fakta otomatis");
    d.insightWawancara.filter(x=>x.laporan&&reviewText(x.ringkasan)).forEach((x,i)=>push(insights,prefix+":interview:"+i,b.name,x.peran==="Pelanggan"?"Insight pelanggan (kualitatif)":"Insight wawancara",[x.ringkasan,x.dampak&&`Dampak yang disampaikan: ${x.dampak}`,x.rekomendasi&&`Usulan: ${x.rekomendasi}`,x.divisi&&`Divisi: ${x.divisi}`,x.pic&&`PIC usulan: ${x.pic}`,x.target&&`Target: ${x.target}`].filter(Boolean).join("\n"),true,(x.validasi||"Disampaikan narasumber")+(x.peran==="Pelanggan"?" · Tidak mewakili seluruh pelanggan":"")));
    push(insights,prefix+":analysis",b.name,"Insight analisis",d.pptRingkas||d.kesimpulan,false,d.keyakinan==="fakta"?"Kesimpulan berstatus fakta":"Kesimpulan berstatus dugaan");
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
  const items=[...insights,...controls,...practices];
  return {period, metrics,kpi, findings,patterns,comparisonRows,previous,notRepeated,insights,controls,practices,confirmedCount,draftCount, scope:branches.map(b=>b.name), master:allBr.length,
    initial:{conclusion:"",actions,selected:Object.fromEntries(items.map(x=>[x.id,x.selected])),custom:[],confirmed:false}};
}

function monthlyReviewErrors(draft) {
  if(!reviewText(draft?.summary))return "Isi ringkasan untuk manajemen.";
  if(!reviewText(draft?.conclusion))return "Isi kesimpulan audit.";
  if(!draft.actions?.length||draft.actions.some(x=>!reviewText(x.title)||!reviewText(x.body)))return "Isi minimal satu rekomendasi dengan judul dan isi yang lengkap.";
  if(draft.custom?.some(x=>!reviewText(x.body)))return "Lengkapi atau hapus insight tambahan yang masih kosong.";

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
const pengaturanAwal = {format:"management",showTrend:true,showPhotos:true,photoPerSlide:4};
const gayaBaris = {display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"};
const gayaPanel = {background:"var(--surface)",border:"1px solid var(--border)",borderRadius:12,padding:16,minWidth:0};
const gayaKecil = {fontSize:12.5,lineHeight:1.6,color:"var(--text-secondary)"};
function OpsiLaporan({value,onChange,disabled}) {
  return <div style={{display:"grid",gap:10,margin:"10px 0 16px",fontSize:13}}>
    <label>Format laporan
      <select className="input" style={{display:"block",width:"100%",marginTop:5}} disabled={disabled} value={value.format} onChange={e=>onChange({format:e.target.value})}>
        <option value="complete">Lengkap</option><option value="management">Manajemen</option>
      </select>
    </label>
    <div style={gayaKecil}>{value.format==="complete"?"Laporan manajemen dengan tambahan rincian audit yang tersedia.":"Ikhtisar cabang, pola berulang dan materi pilihan, tanpa lampiran detail."}</div>
    <div style={gayaBaris}>
      <label><input type="checkbox" disabled={disabled} checked={value.showTrend} onChange={e=>onChange({showTrend:e.target.checked})}/> Grafik tren 6 bulan</label>
      <label><input type="checkbox" disabled={disabled} checked={value.showPhotos} onChange={e=>onChange({showPhotos:e.target.checked})}/> Dokumentasi foto</label>
    </div>
    <div style={gayaKecil}>{!value.showPhotos?"Foto dan tautan video tidak disertakan.":value.format==="complete"?"Foto pilihan di laporan utama. Sisanya masuk lampiran.":"Semua bukti dipilih saat membuat laporan baru. Atur pilihan di Dokumentasi foto."}</div>
  </div>;
}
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
    const tren=d.showTrend&&r.previewTrend[id]?.rows.some(row=>row.slice(1).some(v=>v!=="—"))?id:null;
    plan.push({tabel:{title,note:note||t.note,headers:trim(columns||t.headers).map(x=>x==="Aksesoris"?"Aksesori":x),rows:rows.map(trim)},tren,id});
  };
  table("Branch Performance Overview","Ringkasan kinerja cabang","* Cabang baru jika di samping nama, sumber belum lengkap jika di samping skor. Tanda — berarti data belum tersedia.",null,
    ["Cabang","Audit SOP","Kepatuhan","Stok sehat","Opname","Kas kecil","Display"]);
  if(r.significant.some(x=>d.significantSelected[x.id]))plan.push({prioritas:true});
  else if(d.format==="complete"||!r.performance.some(x=>x.sop!=null&&!x.sopNew))table("Key Audit Findings","Temuan yang paling sering muncul","Diurutkan berdasarkan jumlah cabang. Auditor menentukan prioritas berdasarkan dampak dan bukti.");
  table("Audit SOP & Kepatuhan","Audit SOP dan kepatuhan","Skor SOP berdasarkan pemeriksaan. Indeks gabungan memakai dasar 150 poin. Perhatikan kelengkapan sumber sebelum menilai indeks.");
  table("Persediaan & Stock Opname","Kesehatan stok dan hasil opname","Opname dihitung dari proporsi baris lengkap pada Berita Acara. Kesehatan stok dihitung terpisah.");
  table("Selisih barang","Selisih barang per cabang","Satu baris dapat memiliki beberapa indikasi. Nilai tercatat dari Berita Acara masih perlu diverifikasi sebelum dinyatakan sebagai kerugian.");
  table("Service Ratio","Rasio servis","Rasio laptop dan aksesori dihitung terpisah. Status mengikuti kategori yang paling perlu diperhatikan.");
  table("Audit Kas Kecil","Kas kecil","Posisi kas menunjukkan pengeluaran dibandingkan dana tersedia. Saldo negatif perlu direkonsiliasi.");

  table("Inventaris & fasilitas","Inventaris dan fasilitas","Jumlah entri berdasarkan kategori atau item pada audit masing-masing cabang.");
  table("Monitoring Display","Monitoring display","Usia dan kondisi unit mengikuti tanggal pemeriksaan pada Berita Acara. Skor hanya mencakup unit yang dinilai.",row=>row[5]!=="—");
  table("Recurring Findings","Temuan berulang",r.previous?`${r.notRepeated} dari ${r.previous} temuan sebelumnya tidak muncul lagi. Status perbaikan tetap perlu diverifikasi.`:"Perbandingan menggunakan audit terakhir yang tersedia.",row=>row[2]!=="—");
  table("Cross-Branch Analysis","Pola temuan lintas cabang","Kolom terakhir menunjukkan jumlah audit berurutan tertinggi pada satu cabang. Penyebab bersama masih perlu diuji.",row=>row[2]>1);
  table("Branch Risk Mapping","Risiko yang telah dinilai","Hanya area yang sudah dikonfirmasi. Skor tertinggi mewakili area yang dinilai.",row=>row[1]!=="—");
  table("Cakupan audit & KPI","Kinerja auditor","KPI mengikuti cakupan auditor pada periode ini dan tetap sama saat cabang disaring.");
  if(d.format==="complete")table("Perbandingan cabang yang sama","Perbandingan dua bulan","Hanya cabang dengan data pada kedua bulan yang dibandingkan.",row=>row[1]>0);
  else if(r.lastAuditTable.rows.length) {
    const pairs=r.scope.map(name=>{
      const data=r.lastAuditTable.rows.filter(x=>x[0]===name);
      const pair=k=>{const row=data.find(x=>x[1]===k);return row?row[2]+"  ·  "+row[3]+" → "+row[4]:"—";};
      return [name,pair("Audit SOP"),pair("Kesehatan stok")];
    }).filter(x=>x[1]!=="—"||x[2]!=="—");
    if(pairs.length)plan.push({tabel:{title:"Perubahan sejak audit terakhir",note:"Bulan pembanding mengikuti data terakhir tiap cabang. Angka di sebelah kanan menunjukkan hasil periode ini.",headers:["Cabang","Audit SOP","Kesehatan stok"],rows:pairs}});
  }
  return plan;
}
function sorotan(r){
  const p=r.performance, u=p.filter(x=>x.sop!=null&&!x.sopNew);
  return [
    ["Cabang dalam laporan",String(p.length)],
    u.length&&["Rata-rata audit SOP",reportPct(reportAvg(u.map(x=>x.sop))/100)],
    p.some(x=>x.kes!=null)&&["Kesehatan stok",reportPct(reportAvg(p.map(x=>x.kes)))],
    r.previous>0&&["Temuan berulang",r.comparisonRows.reduce((s,x)=>s+x.berulang.length,0)+" / "+r.previous],
    p.some(x=>x.stock?.total)&&["Baris selisih",String(p.reduce((n,x)=>n+(x.stock?.lines||0),0))]
  ].filter(Boolean).slice(0,4);
}
function narasi(r){
  const p=r.performance, t=r.patterns[0], stock=p.filter(x=>x.stock?.total);
  const issues=p.filter(x=>x.damaged>0), cash=p.filter(x=>x.cash<0);
  const sop=p.filter(x=>x.sop!=null&&!x.sopNew);
  const late=p.filter(x=>Number.isFinite(x.display.unit_dalam_batas)&&Number.isFinite(x.display.unit_dinilai)&&x.display.unit_dinilai>x.display.unit_dalam_batas);
  const title=t?.text.replace(/^Ada /i,"");

  const ringkas=[
    `Laporan mencakup ${p.length} dari ${r.master} cabang. Pemeriksaan SOP tercatat di ${p.filter(x=>x.sop!=null).length} cabang.`,
    t?`Temuan berulang di ${t.branches.length} cabang terkait ${title}.`:r.findings.length?`Temuan yang paling sering tercatat adalah ${r.findings[0].text.replace(/^Ada /i,"")} (${r.findings[0].branches.length} cabang).`:"",
    stock.length?`Dari ${stock.length} cabang dengan data opname, ${stock.filter(x=>x.stock.lines).length} mencatat selisih pada Berita Acara.`:"",
    r.previous?`${r.comparisonRows.reduce((n,x)=>n+x.berulang.length,0)} dari ${r.previous} temuan sebelumnya berulang. Status perbaikan temuan lainnya perlu diverifikasi.`:"",
    late.length?`${late.reduce((s,x)=>s+x.display.unit_dinilai-x.display.unit_dalam_batas,0)} unit melewati batas usia pajang di ${late.length} cabang.`:"",
    !r.confirmedCount?"Belum ada analisis toko yang dikonfirmasi untuk cakupan ini.":""
  ];
  const kesimpulan=[
    sop.length&&`Skor SOP berkisar dari ${Math.min(...sop.map(x=>x.sop))}% hingga ${Math.max(...sop.map(x=>x.sop))}% di ${sop.length} cabang yang dinilai.`,
    t&&`Temuan terkait ${title} kembali tercatat di ${t.branches.join(", ")}. Pengulangan terpanjang mencapai ${t.streak} audit pada satu cabang.`,
    r.previous&&`${r.notRepeated} dari ${r.previous} temuan sebelumnya tidak muncul lagi. Penyelesaian tindakan perbaikan masih memerlukan verifikasi.`,
    cash.length&&`Saldo kas kecil negatif di ${cash.map(x=>x.name).join(", ")} perlu direkonsiliasi.`,
    issues.length&&`Kerusakan inventaris tercatat di ${issues.length} cabang.`,
    late.length&&`Sebanyak ${late.reduce((s,x)=>s+x.display.unit_dinilai-x.display.unit_dalam_batas,0)} unit melewati batas usia pajang di ${late.length} cabang.`,
    p.some(x=>x.kep!=null&&!x.kepComplete)&&"Sebagian sumber indeks kepatuhan gabungan belum lengkap. Gunakan skor SOP untuk membaca hasil pemeriksaan SOP."
  ];
  return {summary:ringkas.filter(Boolean).join("\n"),conclusion:kesimpulan.filter(Boolean).join("\n")||"Cakupan pemeriksaan terbatas pada data yang tersedia. Periksa kelengkapan sumber sebelum menyimpulkan kondisi cabang."};
}
function mediaLaporan(review,draft) {
  return draft.showPhotos ? review.photos.filter(f=>draft.format==="complete"||draft.photoSelected[f.id]) : [];
}
function daftarPilihan(review,draft) {
  const pilih=a=>a.filter(x=>draft.selected[x.id]);
  const penting=review.significant.filter(x=>draft.significantSelected[x.id]);
  const media=mediaLaporan(review,draft);
  const utama=media.filter(f=>draft.photoSelected[f.id]);
  const lainnya=media.filter(f=>!draft.photoSelected[f.id]);
  return {penting,utama,lainnya,insight:pilih(review.insights),kontrol:pilih(review.controls),praktik:pilih(review.practices)};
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
  const opsi={format:d.format==="management"?"management":"complete",showTrend:d.showTrend!==false,
    showPhotos:d.showPhotos!==false,photoPerSlide:[1,2,4].includes(d.photoPerSlide)?d.photoPerSlide:4};
  const sama=!!review.penanda && item.penanda===review.penanda;
  const isi={...review.initial,...opsi,summary:d.summary,conclusion:d.conclusion,custom:d.custom,actions:d.actions,nextPlan:reviewText(d.nextPlan),confirmed:false};
  if(sama){
    isi.selected=d.selected||{};
    isi.significantSelected=d.significantSelected||{};
    isi.photoSelected=d.photoSelected||{};
  }else{
    // ID temuan dan foto menggunakan indeks. Setelah perubahan data, jangan pakai pilihan lama.
    isi.selected={}; isi.significantSelected={}; isi.photoSelected={};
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
    ["Dokumentasi",draft.showPhotos?media.length-videos+" foto"+(videos?" + "+videos+" video":""):"Nonaktif"]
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
        if(kind==="img")return <img key={i} alt="Dokumentasi audit" src={o.data} style={{...style,objectFit:"contain"}}/>;
        if(kind==="shape")return <div key={i} style={{...style,borderRadius:value==="ellipse"?"50%":0,background:o.fill?.color&&o.fill?.transparency!==100?"#"+o.fill.color:"transparent",border:o.line?.color&&o.line.transparency!==100?unit((o.line.width||1)/72)+" solid #"+o.line.color:"none"}}/>;
        const link=o.hyperlink?.url;
        return <div key={i} style={{...style,display:"flex",flexDirection:"column",justifyContent:"center",fontFamily:o.fontFace||"Arial",fontStyle:o.italic?"italic":"normal",fontSize:unit(o.fontSize/72),fontWeight:o.bold?700:400,whiteSpace:"pre-line",overflowWrap:"anywhere",lineHeight:1.12,textAlign:o.align||"left",color:"#"+o.color}}>{link?<a style={{color:"inherit"}} href={link} target="_blank" rel="noreferrer">{value}</a>:value}</div>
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
  const selection=(items,empty)=>items.length?items.map(x=><label key={x.id} style={{...panel,padding:14,display:"flex",alignItems:"flex-start",gap:12,cursor:"pointer"}}><input type="checkbox" disabled={generating} checked={!!draft.selected[x.id]} onChange={e=>update(d=>({...d,selected:{...d.selected,[x.id]:e.target.checked}}))}/><span style={{flex:1,minWidth:0}}><strong>{x.branch} · {x.title}</strong>{x.status&&<div style={{...muted,marginTop:4,color:"var(--warning-text)"}}>{x.status}</div>}<div style={{fontSize:13,whiteSpace:"pre-wrap",overflowWrap:"anywhere",lineHeight:1.6,marginTop:8}}>{x.body}</div></span></label>):<div style={muted}>{empty}</div>;
  const newId=()=>typeof crypto!=="undefined"&&crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random()}`;
  const pilih=daftarPilihan(review,draft);

  const full=draft.format==="complete", tanda=monthlyReviewErrors(draft);
  const statusFoto=draft.showPhotos?hitungBukti(pilih.utama)+" bukti utama"+(full?" · "+hitungBukti(pilih.lainnya)+" di lampiran":""):"Tanpa foto";

  const patch=(id,field,value)=>update(d=>({...d,actions:d.actions.map(x=>x.id===id?{...x,[field]:value}:x)}));
  const addAction=()=>update(d=>({...d,actions:[...d.actions,{id:newId(),title:"",body:"",pic:"",target:"",priority:"Belum ditentukan"}]}));
  const edit=(k,n)=> <textarea className="input" aria-label={k==="summary"?"Ringkasan":k==="nextPlan"?"Rencana bulan berikutnya":"Kesimpulan"} style={textArea} rows={n} disabled={generating} value={draft[k]} onChange={e=>update(d=>({...d,[k]:e.target.value}))}/>;
  const counts=summaryCounts(review,draft);
  const warnings=auditWarnings(review);
  const showStatus=(ok,label)=><span style={{color:ok?"var(--success-text,#22b786)":"var(--text-secondary)"}}>{ok?label:"—"}</span>;
  return <section className="kla-monthly" style={{display:"grid",gap:12,minWidth:0,gridTemplateColumns:"minmax(0,1fr)"}}>
    <style>{`.kla-monthly .input{width:100%;max-width:100%;box-sizing:border-box}.kla-monthly summary{cursor:pointer}.kla-monthly h3{font-size:15px;margin:0 0 10px}.kla-monthly textarea{min-height:60px;margin-top:8px}.kla-monthly button{white-space:normal}.kla-monthly details{padding:8px 0}.kla-monthly p{line-height:1.5}.kla-monthly td,.kla-monthly th{border-bottom:1px solid var(--border);padding:8px 4px;text-align:center}.kla-monthly td:first-child,.kla-monthly th:first-child{text-align:left}.kla-monthly summary{font-size:14px}.kla-monthly summary small{color:var(--text-secondary)}`}</style>
    <div style={panel}>
      <div style={{...gayaBaris,justifyContent:"space-between",marginBottom:8}}>
        <strong>Ringkasan hasil audit</strong>
        <span style={muted}>{review.scope.length} cabang dalam laporan</span>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(136px,1fr))",gap:10,padding:"8px 0"}}>
        {counts.map(([k,v])=><div key={k} style={{minWidth:0}}><div style={muted}>{k}</div><b style={{fontSize:18}}>{v}</b></div>)}
      </div>
      <details><summary>Cakupan audit <small> · {review.scope.length<=5?review.scope.join(", "):review.scope.length+" cabang"}</small></summary>
        <div style={{overflowX:"auto"}}><table style={{fontSize:13,width:"100%",borderCollapse:"collapse"}}><thead><tr><th>Cabang</th><th>SOP</th><th>Berita Acara</th><th>Analisis</th></tr></thead>
          <tbody>{review.performance.map(x=><tr key={x.id}><td>{x.name}</td><td>{showStatus(x.sop!=null,x.sopNew?"Baru":reportPct(x.sop/100).replace(".",","))}</td><td>{showStatus(!!x.stock,"Ada")}</td><td>{showStatus(review.approvedIds.includes(x.id),"Terkonfirmasi")}</td></tr>)}</tbody></table></div>
        <div style={muted}>Tanda — berarti data belum tersedia atau belum terkonfirmasi.</div>
      </details>
    </div>
    <div style={panel}>
      <h3>Sorotan audit</h3>
      {!!review.multiCount&&<p style={muted}>{review.multiCount} pilihan audit ganda. Tanggal dapat diubah di Pengaturan lanjutan.</p>}
      <div style={{fontSize:14,lineHeight:1.6,whiteSpace:"pre-line",overflowWrap:"anywhere"}}>{draft.summary}</div>
      <details><summary>Ubah ringkasan</summary>{edit("summary",5)}</details>
    </div>
    <div style={panel}>
      <h3>Catatan auditor</h3>
      <details><summary>Kesimpulan audit <small> · Edit</small></summary>{edit("conclusion",5)}</details>
      <details><summary>Rekomendasi audit <small> · {draft.actions.length} tindakan</small></summary>
      {draft.actions.map((x,i)=><details key={x.id} open={!x.body||!x.title?true:undefined}>
        <summary>{i+1}. <b>{x.title||"Rekomendasi baru"}</b> · {x.body}</summary>
        <div style={{display:"grid",gap:9,marginTop:10}}>
          {[["title","Judul"],["body","Tindakan"],["pic","Penanggung jawab usulan"],["target","Target usulan"]].map(([k,l])=><label key={k} style={muted}>{l}{k==="body"?<textarea className="input" style={textArea} rows={3} value={x[k]} disabled={generating} onChange={e=>patch(x.id,k,e.target.value)}/>:<input className="input" disabled={generating} value={x[k]} onChange={e=>patch(x.id,k,e.target.value)}/>}</label>)}
          <label style={muted}>Prioritas<select className="input" disabled={generating} value={x.priority} onChange={e=>patch(x.id,"priority",e.target.value)}>{["Belum ditentukan","Tinggi","Sedang","Rendah"].map(v=><option key={v}>{v}</option>)}</select></label>
          <button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,actions:d.actions.filter(y=>y.id!==x.id)}))}>Hapus rekomendasi</button>
        </div>
      </details>)}
      <button className="btn-ghost" disabled={generating} onClick={addAction}>+ Rekomendasi</button>
      </details>
      <details><summary>Rencana bulan berikutnya <small> · {draft.nextPlan?.trim()?"Edit":"Opsional"}</small></summary>
        <p style={muted}>Bagian ini masuk PPT jika diisi.</p>{edit("nextPlan",4)}
      </details>
    </div>
    {warnings.length>0&&<details style={panel}><summary>Kelengkapan laporan <small> · {warnings.length} catatan</small></summary>
      {warnings.map((w,i)=><p key={i} style={muted}>{w}</p>)}
    </details>}
    {review.perubahan&&<div role="alert">{review.perubahan}</div>}
    <Lipatan judul="Pengaturan lanjutan" info={full?"Lengkap":"Manajemen"}>
      {options}
      <details><summary><b>Temuan prioritas</b> · {pilih.penting.length?pilih.penting.length+" dipilih":"Pilih bila perlu"}</summary>
        <p style={muted}>Tanpa pilihan, laporan menampilkan temuan berdasarkan frekuensi dan tidak menetapkan prioritas.</p>
        {review.significant.map(f=><label key={f.id} style={{display:"block",padding:"9px 0"}}><input type="checkbox" disabled={generating} checked={!!draft.significantSelected[f.id]} onChange={e=>update(d=>({...d,significantSelected:{...d.significantSelected,[f.id]:e.target.checked}}))}/> <b>{f.branch}</b> · {f.title}<div style={muted}>{f.note}</div></label>)}
        {!review.significant.length&&<p style={muted}>Tidak ada temuan yang bisa dipilih.</p>}
      </details>
      <OpsiLaporan value={draft} disabled={generating} onChange={patch=>update(d=>({...d,...patch}))}/>
      <button className="btn-ghost" disabled={generating} onClick={()=>{if(window.confirm("Kembalikan ringkasan, kesimpulan, dan rekomendasi otomatis?"))update(d=>({...d,summary:review.initial.summary,conclusion:review.initial.conclusion,actions:review.initial.actions}));}}>Pulihkan teks otomatis</button>
          <Lipatan judul="Analisis toko dan insight wawancara" info={pilih.insight.length+draft.custom.length+" dipilih"}>
      <p style={muted}>Pilih hasil analisis dan ringkasan anonim yang boleh dibagikan. Jawaban mentah tidak diambil dari formulir wawancara.</p><div style={{display:"grid",gap:9}}>{selection(review.insights,"Belum ada insight terkonfirmasi yang tersedia.")}</div><h3>Insight tambahan auditor</h3>{draft.custom.map(x=><div key={x.id} style={{...panel,marginBottom:8}}><textarea className="input" style={textArea} rows={3} value={x.body} disabled={generating} placeholder="Insight dan dasar buktinya" onChange={e=>update(d=>({...d,custom:d.custom.map(y=>y.id===x.id?{...y,body:e.target.value}:y)}))}/><button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,custom:d.custom.filter(y=>y.id!==x.id)}))}>Hapus</button></div>)}<button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,custom:[...d.custom,{id:newId(),body:""}]}))}>+ Tambah insight</button>
    </Lipatan>
    {!!(review.controls.length+review.practices.length)&&<Lipatan judul="Pengendalian dan praktik positif" info={pilih.kontrol.length+pilih.praktik.length+" dipilih"}>
      <h3>Evaluasi Pengendalian Internal</h3><p style={muted}>Diambil dari analisis cabang terkonfirmasi terbaru. Pilih hasil yang layak dilaporkan; status belum diuji tetap ditampilkan sebagai belum diuji.</p><div style={{display:"grid",gap:9}}>{selection(review.controls,"Belum ada evaluasi pengendalian lengkap pada analisis terkonfirmasi.")}</div><h3>Best Practice</h3><p style={muted}>Hanya praktik tervalidasi pada lingkup uji yang dipilih otomatis. Indikasi awal boleh ditinjau tetapi tidak dianggap terbukti.</p><div style={{display:"grid",gap:9}}>{selection(review.practices,"Belum ada praktik kerja lengkap pada analisis terkonfirmasi.")}</div>
    </Lipatan>}
    {draft.showPhotos&&<Lipatan judul="Dokumentasi foto" info={statusFoto}>
      <h3>Dokumentasi foto</h3><p style={muted}>{full?"Dokumentasi yang tidak dipilih tetap masuk lampiran.":"Hanya dokumentasi terpilih yang masuk PPT manajemen."} {statusFoto}.</p><label>Maksimal bukti per temuan dalam satu slide <select className="input" value={draft.photoPerSlide} onChange={e=>update(d=>({...d,photoPerSlide:Number(e.target.value)}))} disabled={generating}>{[1,2,4].map(n=><option key={n} value={n}>{n}</option>)}</select></label>{review.photos.map(f=><div key={f.id} style={{...panel,marginTop:10}}><label><input type="checkbox" checked={!!draft.photoSelected[f.id]} disabled={generating} onChange={e=>update(d=>({...d,photoSelected:{...d.photoSelected,[f.id]:e.target.checked}}))}/> <strong>{f.branch} · {f.title}</strong> ({f.media.length} bukti)</label><p style={muted}>{f.note}</p><div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{f.media.map((m,i)=>m.type==="video"?<a key={i} href={m.url} target="_blank" rel="noreferrer">Video {i+1}</a>:<img key={i} src={m.url} alt={`Bukti ${i+1}`} loading="lazy" style={{width:112,height:84,objectFit:"contain",background:"var(--surface-alt)"}}/>)}</div></div>)}{!review.photos.length&&<p style={muted}>Belum ada dokumentasi pada data audit terpilih.</p>}
    </Lipatan>}

    </Lipatan>
    {tanda&&<p role="alert">{tanda}</p>}
    {notice&&<div role="status" style={gayaKecil}>{notice}</div>}
    {slides&&<SlidePreview slides={slides} close={closePreview}/>}
    <div style={{...gayaBaris,justifyContent:"flex-end",paddingBottom:12}}>
      {onSave&&<button className="btn-ghost" disabled={generating} onClick={onSave}>Simpan draf</button>}
      <button className="btn-ghost" disabled={generating||!!tanda} onClick={()=>onExport(true)}>Pratinjau PPT</button>
      <button className="btn" disabled={generating||!!tanda} onClick={()=>onExport(false)}>{generating?(progress||"Memproses…"):"Export PPT"}</button>
    </div>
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
      const {summary,conclusion,nextPlan,actions,custom,selected,photoSelected,significantSelected,format,showTrend,showPhotos,photoPerSlide}=reviewDraft;
      const draft={summary,conclusion,nextPlan,actions,custom,selected,photoSelected,significantSelected,format,showTrend,showPhotos,photoPerSlide};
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
    const warnings=auditWarnings(reviewData);
    if(!previewOnly && warnings.length){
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
      review.initial={...review.initial,photoSelected:{},significantSelected:{}};
      // Condensed, auditor-editable executive summary; preserve detailed analysis selection.
      review.insights=review.insights.map(x=>({...x,selected:x.id.endsWith(":analysis")||x.selected}));
      review.insights.forEach(x=>{if(x.id.endsWith(":analysis"))review.initial.selected[x.id]=true;});
      const displayErrors=review.performance.filter(x=>x.display.error).map(x=>x.name+": "+x.display.error);
      review.warnings=displayErrors;
      const parsial=review.performance.filter(x=>x.svc.status?.includes("(parsial)")).map(x=>x.name);
      if(parsial.length)review.warnings.push("Service Ratio tersedia untuk sebagian kategori di "+parsial.join(", ")+".");
      if(review.performance.some(x=>x.kep!=null&&!x.kepComplete))review.warnings.push("Indeks kepatuhan gabungan memiliki sumber tidak lengkap. Interpretasikan dengan hati-hati.");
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
      review.insights.filter(x=>x.id.endsWith(":summary")&&!review.insights.some(y=>y.id.startsWith(x.id.slice(0,-7)+"interview:"))).forEach(x=>{review.initial.selected[x.id]=true;});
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
          review.perubahan="Sumber berubah. Periksa angka draf dan pilih ulang materi di Pengaturan lanjutan sebelum ekspor.";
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
      const ink="30294B",muted="625C78",lilac="F2EFFB",accent="6339B1";
      const box=(s,x,y,w,h,color)=>s.addShape(pptx.ShapeType.rect,{x,y,w,h,fill:{color},line:{transparency:100}});
      const label=(s,text,x,y,w,h,size=14,color=ink,bold=false,align="left",extra={})=>{
        if(text==null||text==="")return;
        s.addText(String(text).replace(/(\d)\.(\d{1,2})%/g,"$1,$2%"),{x,y,w,h,fontSize:size,color,bold,align,margin:0,valign:"middle",fit:"shrink",paraSpaceAfter:0,paraSpaceBefore:0,...extra});
      };
      const paper="FCFAF6",night="20113E",light="E4D7F8",gold="FFCF68";
      const circle=(s,cx,cy,r,color,line,width=1)=>s.addShape(pptx.ShapeType.ellipse,{
        x:cx-r,y:cy-r,w:r*2,h:r*2,fill:color?{color}:{transparency:100},line:line?{color:line,width}:{transparency:100}
      });
      const serif={fontFace:"Georgia",italic:true};
      function base(title,detail="",page=1,dark=false){
        const s=newSlide();
        s.background={color:dark?night:paper};
        const c=dark?WHITE:PURPLE;
        label(s,title,.56,.20,9.52,.58,24,c,true);
        label(s,periodeLabel(period),10.15,.29,2.6,.37,13,dark?gold:accent,true,"right");
        box(s,.56,.94,12.18,.012,dark?"5D467F":"DDD5E6");
        box(s,.56,.92,1,.05,gold);
        const desc=[detail,page>1?"Lanjutan "+page:""].filter(Boolean).join("   /   ");
        if(desc)label(s,desc,.57,.99,12.14,.27,11,dark?light:muted);
        return s;
      }
      function bookend(end){
        const s=newSlide();s.background={color:"1B0F37"};
        label(s,"KLA  COMPUTER",.73,.52,5.5,.46,17,gold,true);
        const cx=9.87,cy=3.69;
        [[3.43,"27144D","452876"],[3.12,"341C64","684BA2"],[2.84,"3F217F","F6C561"],[2.25,"4B2790","9273CA"],[1.62,"55309B","C0A2F6"],[1.11,"261149","F9D277"]].forEach(([r,c,l])=>circle(s,cx,cy,r,c,l));
        for(let i=0;i<60;i++){
          const a=i*Math.PI/30;circle(s,cx+2.98*Math.sin(a),cy-2.98*Math.cos(a),i%5?.013:.027,i%5?"B798DF":gold);
        }
        if(!end){
          label(s,"Laporan bulanan",.76,1.86,5.2,.38,16,light);
          label(s,"Audit",.65,2.34,5.55,1.08,74,WHITE,true);
          label(s,"Internal",.63,3.32,5.69,1.29,75,gold,false,"left",serif);
          label(s,periodeLabel(period),.76,5.04,5.4,.5,21,WHITE);
          label(s,String(review.scope.length),cx-.85,cy-.66,1.7,.86,56,gold,true,"center");
          label(s,"cabang",cx-.88,cy+.24,1.76,.38,16,WHITE,false,"center");
          const n=review.scope.length;
          const spread=n<=4;
          const marks=n;
          for(let i=0;i<marks;i++){
            const a=i*2*Math.PI/marks+(n===4?Math.PI/4:0);
            const x=cx+Math.sin(a)*2.12,y=cy-Math.cos(a)*2.12;
            circle(s,x,y,.13,"6F4FA1",gold,.7);circle(s,x,y,.063,gold);
            if(spread)label(s,review.scope[i],x-1.18,y+(y<cy?-.61:.22),2.36,.35,13,WHITE,true,"center");
          }
        }else{
          label(s,"Terima",.67,2.41,5.43,1,62,WHITE,true);
          label(s,"kasih",.67,3.34,5.43,1.25,70,gold,false,"left",serif);
          label(s,"KLA",cx-.87,cy-.36,1.74,.72,34,gold,true,"center",{italic:true});
          label(s,periodeLabel(period),.75,5.0,5.5,.44,20,WHITE);
        }
        label(s,"Divisi Audit Internal   /   PT KLA Teknologi Indonesia",.75,6.66,5.6,.38,12,light);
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
            box(slide,.46,y,12.36,h,b.title?"F6F4FB":"FAF9FD");
            box(slide,.46,y,.065,h,b.color||accent);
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
      circle(overview,3.03,3.91,2.28,"E4DBF3");
      const points=Math.min(60,total);
      for(let j=0;j<points;j++){
        const a=j*2*Math.PI/points;
        circle(overview,3.03+2.08*Math.sin(a),3.91-2.08*Math.cos(a),Math.min(.19,5.7/points),j<Math.round(count*points/total)?accent:"BFB1D9");
      }
      circle(overview,3.03,3.91,1.78,paper);
      label(overview,count+" / "+total,1.38,3.15,3.3,.89,43,PURPLE,true,"center");
      label(overview,review.previous?"temuan berulang":"cakupan cabang",1.48,4.06,3.1,.45,15,accent,true,"center");
      const summaryLines=wrap(reviewed.summary,6.84,16);
      const hero=summaryLines.splice(0,14);
      const top=3.9-hero.length*.17;
      hero.forEach((a,i)=>label(overview,a,5.8,top+i*.34,6.95,.34,16,ink));
      const unavailable=review.kelengkapan.filter(x=>x.kurang.length&&x.nama!=="Analisis Toko terkonfirmasi").map(x=>x.nama+(x.kurang.length<p.length?" ("+x.kurang.length+" cabang)":""));
      if(!review.kpi.length)unavailable.push("KPI auditor");
      const caveats=[unavailable.length?"Data belum lengkap: "+unavailable.join(", ")+".":"",p.some(x=>x.kep!=null&&!x.kepComplete)?"Sebagian sumber indeks kepatuhan belum lengkap.":""].filter(Boolean);
      label(overview,caveats.join(" ")||"Cakupan mengikuti pemeriksaan yang tersedia untuk periode laporan.",.6,6.53,11.7,.56,11,muted);
      if(summaryLines.length)section("Ringkasan manajemen (lanjutan)",[{body:summaryLines.join(" ")}]);
      if(sopRated.length){
        const s=base("Hasil pemeriksaan SOP","",1,true);
        const good=sopRated.filter(x=>x.sop>=90).length;
        label(s,good+" / "+sopRated.length,.69,1.92,4.65,1.22,62,gold,true);
        label(s,"cabang mencapai skor SOP minimal 90%",.72,3.18,4.55,1.35,24,WHITE,true);
        label(s,"Rata-rata SOP  "+percent(reportAvg(sopRated.map(x=>x.sop))/100),.74,4.96,4.69,.49,17,light);
        label(s,"Temuan menurut jumlah cabang",5.7,1.53,7,.5,18,gold,true);
        if(!review.findings.length)label(s,"Tidak ada temuan tercatat.",5.7,2.48,6.85,.64,16,WHITE);
        review.findings.slice(0,5).forEach((f,i)=>{
          const y=2.34+i*.82;
          box(s,5.7,y,6.97,.012,"64498E");
          label(s,f.text,5.7,y+.05,6.06,.7,15,WHITE);
          label(s,f.branches.length,11.91,y+.08,.71,.6,22,gold,true,"right");
        });
        label(s,"Jumlah cabang menunjukkan frekuensi temuan. Prioritas tindak lanjut mengikuti dampak dan bukti.",.71,6.74,11.65,.35,11,light);
      }
      function trendPanel(key){
        const data=trendInputs[key],series=data.series.filter(q=>q.values.some(Number.isFinite));
        if(!series.length)return;
        const s=base(REPORT_TREND_TITLES[key],"",1,true);
        const vals=series.flatMap(q=>q.values).filter(Number.isFinite);
        const max=Math.max(.0001,...vals.map(Math.abs),key==="Service Ratio"?0.01:1);
        const dual=series.length===2;
        series.forEach((q,k)=>{
          const x=.7+k*6.12;
          label(s,q.name+"   /   "+periodeLabel(period),x,1.37,5.99,.38,15,light,true);
          label(s,percent(q.values[5],data.decimals),x,1.87,5.6,.82,44,k?"D1B8FF":gold,true);
        });
        if(!dual)label(s,series[0].values.filter(Number.isFinite).length+" dari 6 bulan memiliki data",6.38,1.78,6.12,.66,21,WHITE,false,"left",serif);
        const low=Math.min(0,...vals),scale=2.25/(max-low),zero=5.68+low*scale;
        box(s,.66,zero,12,.014,"8870A4");
        trendPeriods.forEach((month,i)=>{
          const cx=1.66+2*i;
          label(s,shortMonth(month),cx-.94,5.88,1.88,.3,13,light,true,"center");
          series.forEach((q,k)=>{
            const v=q.values[i],cx2=cx+(dual?(k? .47:-.47):0),w=dual?.7:1.05;
            const y=Number.isFinite(v)?zero-v*scale:zero;
            const color=dual?(k?"C8AEFF":gold):i===5?gold:"C8AEFF";
            if(Number.isFinite(v)&&v!==0)box(s,cx2-w/2,Math.min(y,zero),w,Math.abs(v)*scale,color);
            label(s,percent(v,data.decimals),cx2-(dual?.46:.9),y-.38,dual?.92:1.8,.33,dual?11:14,WHITE,true,"center");
          });
        });
        const note=key==="Audit SOP & Kepatuhan"&&p.some(x=>!x.kepComplete)?"Sumber indeks gabungan belum lengkap. ":key==="Audit Kas Kecil"?"Posisi kas membandingkan pengeluaran dengan dana tersedia. ":"";
        label(s,note+"Cakupan cabang dapat berbeda tiap bulan. Tanda pisah berarti data tidak tersedia.",.7,6.49,11.77,.57,12,light);
      }
      function reportTable(t){
        if(!t.rows.length)return;
        const weights=t.headers.map((a,i)=>/^(Temuan|Pola berulang|Jenis|Area terkonfirmasi)/.test(a)?3.2:
          t.title.startsWith("Perubahan")?i?2.1:1.25:
          /^(Cabang|Auditor|Indikator|Catatan|Status)/.test(a)?1.7:/^Jumlah|^Maks/.test(a) ? .85:1.22);
        const total=weights.reduce((a,b)=>a+b,0), widths=weights.map(v=>12.37*v/total);
        const fs=t.headers.length>5?12:13;
        const rows=t.rows.map(r=>r.map((v,j)=>wrap(v,widths[j]-.19,fs,j===0)));
        const header=t.headers.map((v,j)=>wrap(v,widths[j]-.19,12,true));
        const depth=row=>Math.max(1,...row.map(a=>a.length));
        const headerH=Math.max(.43,.11+depth(header)*.21);
        let s,y,page=0;
        const note=(()=>{
          const p=review.performance;
          const sum=fn=>p.reduce((acc,x)=>acc+(fn(x)||0),0);
          switch(t.title){
            case "Selisih barang per cabang":return sum(x=>x.stock?.lines)+" baris selisih tercatat pada "+t.rows.length+" cabang. Periksa rincian dan bukti setiap baris pada Berita Acara.";
            case "Inventaris dan fasilitas":return sum(x=>x.damaged)+" entri berstatus rusak dari "+sum(x=>x.invTotal)+" entri inventaris yang diperiksa.";
            case "Monitoring display":return t.rows.every(row=>Number.isFinite(Number(row[2])))&&t.headers[2]==="Lewat umur"?t.rows.reduce((n,row)=>n+Number(row[2]),0)+" unit melewati batas usia pajang dari "+sum(x=>x.display.unit_dinilai)+" unit yang dinilai.":"";
            case "Pola temuan lintas cabang":return "Pola terluas mencakup "+t.rows[0][2]+" cabang. Periksa bukti di setiap cabang sebelum menyimpulkan penyebabnya.";
            case "Temuan berulang":return review.previous?"Sebanyak "+review.comparisonRows.reduce((n,x)=>n+x.berulang.length,0)+" dari "+review.previous+" temuan sebelumnya muncul kembali pada pemeriksaan ini.":"";
            case "Ringkasan kinerja cabang":return p.some(x=>x.kep!=null&&!x.kepComplete)?"Indeks kepatuhan bertanda * menggunakan sumber yang belum lengkap. Lihat skor audit SOP untuk hasil pemeriksaan checklist.":"";
            default:return "";
          }
        })();
        function paint(row,h,head,i){
          let x=.46;
          s.addShape(pptx.ShapeType.rect,{x,y,w:12.37,h,fill:{color:head?PURPLE:i%2?"F4F0FA":WHITE},line:{color:"E5E5E5",width:.5}});
          row.forEach((lines,j)=>{
            const value=lines.join("\n"),col=t.headers[j];
            const warn=(/Berulang|Lewat umur|Rusak/.test(col)&&Number(value)>0)||/Perlu Perhatian|Tinggi|^−|^-Rp/.test(value);
            const flag=/Monitoring|Belum lengkap|Sedang/.test(value);
            const good=/Terkendali|^Ya$|Rendah/.test(value);
            const color=head?WHITE:warn?RED:flag?AMBER:good?"117459":j===0?PURPLE:ink;
            label(s,value,x+.095,y+.03,widths[j]-.19,h-.06,head?12:fs,color,head||!j||warn||good||flag,j&&widths[j]<2.6?"center":"left");
            if(!head)box(s,x,y,.009,h,"E5E5E5");
            x+=widths[j];
          });
          y+=h;
        }
        function next(){
          page++;
          s=base(t.title,"",page);
          y=1.34;
          label(s,t.note,.51,6.57,11.6,.6,11,muted);
          paint(header,headerH,true,0);
        }
        next();
        rows.forEach((row,i)=>{
          let remaining=depth(row),start=0;
          const step=fs===12 ? .212:.225;
          while(remaining>0){
            let room=Math.floor((6.48-y-.078)/step);
            if(room<1||(remaining>room&&remaining*step+.09<=5.13-headerH)){
              next();room=Math.floor((6.48-y-.078)/step);
            }
            const n=Math.min(remaining,room);
            const minH=Math.max(.34,Math.min(.89,(note?3.4:4.45)/Math.max(1,rows.length)));
            const cells=row.map(a=>a.slice(start,start+n));
            if(start&&!cells[0].length)cells[0]=["Lanjutan"];
            paint(cells,Math.min(6.48-y,Math.max(minH,n*step+.077)),false,i);
            start+=n;remaining-=n;
          }
        });
        if(note&&page===1&&y<=5.46){
          box(s,.46,5.62,12.37,.79,lilac);
          box(s,.46,5.62,.07,.79,accent);
          label(s,note,.7,5.69,11.91,.62,14,PURPLE,true);
        }
      }

      function renderPhotos(items,tag){
        const groups=new Map();
        const max=reviewed.photoPerSlide||4;
        const drawMedia=(s,m,x,y,w,h)=>{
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
          const long=wrap(f.note||"",3.95,11).length>5;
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
              while(slot.length<3 && i<entries.length && entries[i].media.length===1)slot.push(entries[i++]);
            }
            const s=base("Dokumentasi "+branch,tag,1,true);
            if(slot.length>1){
              const width=(12.23-.24*(slot.length-1))/slot.length;
              slot.forEach((f,j)=>{
                const x=.55+(width+.24)*j;
                label(s,f.text,x,1.4,width,.67,15,WHITE,true);
                drawMedia(s,f.media[0],x,2.2,width,3.49);
                label(s,f.note,x,5.79,width,1.02,12,light);
              });
            }else{
              const m=first.media;
              if(m.length===1){
                drawMedia(s,m[0],.6,1.47,5.67,5.22);
                label(s,first.text,6.65,2.02,5.85,1.48,25,gold,true);
                label(s,first.note||"Dokumentasi pemeriksaan lapangan",6.67,3.64,5.85,1.88,16,WHITE);
              }else{
                label(s,first.text,.58,1.33,12.12,.57,20,WHITE,true);
                const slots=m.length===2?[[.57,2,5.99,3.96],[6.76,2,5.99,3.96]]:
                  m.length===3?[[.57,2,6.2,3.96],[6.98,2,5.78,1.91],[6.98,4.05,5.78,1.91]]:
                  [[.57,2,5.99,1.91],[6.76,2,5.99,1.91],[.57,4.05,5.99,1.91],[6.76,4.05,5.99,1.91]];
                m.forEach((v,k)=>drawMedia(s,v,...slots[k]));
                label(s,first.note,.62,6.1,12,.76,13,light);
              }
            }
          }
        }
        section("Keterangan bukti",notes);
      }
      for(const part of plan){
        if(part.prioritas)section("TEMUAN PRIORITAS",picked.penting.map(f=>({title:f.branch+"  •  "+f.title,status:f.cat,body:f.note,color:AMBER})),"Pilihan auditor");
        else {
          reportTable(part.tabel);
          if(part.tren)trendPanel(part.tren);
        }
      }
      const chosen=items=>items.filter(x=>reviewed.selected[x.id]).map(x=>({title:x.branch+" / "+x.title,status:x.status,body:x.body,color:/wawancara|pelanggan/i.test(x.title)?AMBER:accent}));
      section("Analisis toko dan wawancara",[...chosen(review.insights),...reviewed.custom.map(x=>({title:"Catatan auditor",body:x.body}))]);
      section("Evaluasi pengendalian internal",chosen(review.controls));
      section("Praktik kerja positif",chosen(review.practices));
      {
        const lines=wrap(reviewed.conclusion,7.14,16);
        const metrics=sorotan(review);
        for(let n=0;n<lines.length;n+=15){
          const s=base("Kesimpulan audit","",1+n/15,true);
          metrics.forEach(([k,v],i)=>{
            const y=1.32+i*1.4;
            label(s,v,.71,y,4.11,.77,34,gold,true);
            label(s,k,.73,y+.78,4.11,.41,15,light);
          });
          box(s,5.02,1.48,.02,5.21,"7A589D");
          const group=lines.slice(n,n+15);
          group.forEach((t,i)=>label(s,t,5.47,4.05-.17*group.length+i*.34,7.23,.34,16,WHITE));
        }
        const actions=[];
        for(const [j,a] of reviewed.actions.entries()){
          const info=[a.priority&&a.priority!=="Belum ditentukan"&&"Prioritas "+a.priority,a.pic&&"Usulan PIC: "+a.pic,a.target&&"Target: "+a.target].filter(Boolean).join("    /    ");
          const content=wrap(a.body,8.12,14).map(t=>[t,14,ink]);
          const details=wrap(info,8.12,12).map(t=>[t,12,accent]);
          const all=content.concat(details);
          for(let i=0;i<all.length;i+=5)actions.push([String(j+1).padStart(2,"0"),a.title+(i?" (lanjutan)":""),all.slice(i,i+5)]);
        }
        for(let i=0;i<actions.length;i+=3){
          const s=base("Rekomendasi audit","Penanggung jawab dan target merupakan usulan.",1+i/3);
          actions.slice(i,i+3).forEach(([num,title,lines],j)=>{
            const y=1.54+j*1.76;
            label(s,num,.58,y,.91,.72,30,accent,false,"left",serif);
            label(s,title,1.67,y,2.52,1.23,16,PURPLE,true);
            lines.forEach(([t,pt,c],k)=>label(s,t,4.47,y+.285*k,8.21,.285,pt,c));
            if(j<2)box(s,.56,y+1.57,12.18,.014,"E1D9E9");
          });
        }
      }
      if(reviewText(reviewed.nextPlan))section("Rencana audit berikutnya",[{title:periodeLabel(addMonths(period,1)),body:reviewed.nextPlan}]);
      renderPhotos(picked.utama,"Dokumentasi audit");
      {
        if(reviewed.format==="complete"){
          reportTable(review.lastAuditTable);
          reportTable({title:"Rincian KPI auditor",note:"Bobot, target dan capaian mengikuti template KPI yang berlaku pada periode tersebut.",headers:["Auditor","Indikator","Bobot","Target","Realisasi","Capaian","Hasil"],rows:review.kpi.flatMap(k=>k.detail.map(d=>[k.name,d.label,reportPct(d.weight),d.target,d.real,reportPct(d.achievement),reportPct(d.result)]))});
          section("LAMPIRAN | SELISIH BARANG",selectedBA.filter(valid).flatMap(ba=>[...ba.stock_opname_kat1||[],...ba.stock_opname_kat2||[]].filter(r=>r?.status==="Selisih").map(r=>({title:`${branches.find(b=>b.id===ba.branch_id)?.name||ba.branch_id} — ${r.nama||"Baris selisih"}`,body:[r.keterangan,(Array.isArray(r.barang)&&r.barang.length?r.barang:[r]).map(x=>[x.nama,x.kategori,x.qty!=null&&x.qty!==""?`Qty: ${x.qty}`:"",x.harga?`Harga: ${reportMoney(Number(x.harga))}`:""].filter(Boolean).join(" · ")).filter(Boolean).join("\n")].filter(Boolean).join("\n")}))));
          section("LAMPIRAN | TEMUAN AUDIT",rows.flatMap(r=>r.findings.map(f=>({title:`${r.branch.name} — ${f.text}`,status:f.cat,body:f.note||""}))));
          section("LAMPIRAN | RIWAYAT TEMUAN",review.comparisonRows.flatMap(r=>[...r.berulang.map(f=>({...f,label:`Berulang ×${f.streak}`})),...r.baru.map(f=>({...f,label:"Baru"})),...r.diperbaiki.map(f=>({...f,label:"Tidak ditemukan kembali"}))].map(f=>({title:`${r.branch.name} — ${f.text}`,status:f.label,body:`Pembanding ${r.prevPeriod||"—"} · ${f.note||""}`}))));
          section("LAMPIRAN | ANALISIS TOKO",branches.flatMap(b=>{const e=(analisisByBranch[b.id]||[]).find(e=>e.data?.dikonfirmasi===true);if(!e||!reviewed.selected[String(b.id)+":"+String(e.id)+":analysis"])return [];const d=normalizeAnalisis(e.data);return [{title:b.name,status:d.keyakinan==="fakta"?"Kesimpulan berstatus fakta":"Kesimpulan berstatus dugaan",body:["Fakta audit: "+d.fakta.filter(f=>f.kepastian!=="dugaan").map(f=>f.isi).join("; "),d.pola&&"Pola: "+d.pola,...d.hipotesis.map(h=>`${h.teks} · ${reviewLabel(STATUS_HIPOTESIS,h.status||"belum")} · ${h.bukti||""}`),d.kesimpulan&&"Kesimpulan: "+d.kesimpulan,...[d.rencana,...d.rencanaTambahan||[]].filter(Boolean).map(r=>[r.dipilih,r.pendamping,r.durasi,r.ukuran].filter(Boolean).join(" · ")),(d.belumDiketahui||[]).join("; ")].filter(Boolean).join("\n")}];}));
          renderPhotos(photos.filter(f=>!reviewed.photoSelected[f.id]),"Lampiran dokumentasi");
        }
      }

      bookend(true);
      allSlideRefs.forEach((s,i)=>{
        if(i===0||i===allSlideRefs.length-1)return;
        label(s,String(i+1).padStart(2,"0"),12.18,7.08,.56,.25,11,s.background?.color===night?gold:accent,true,"right");
      });

      if(previewOnly)return frames;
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
    <button className="btn-ghost" disabled={generating} onClick={()=>reload(selectedBranchIds,multiAuditChoices)}>Perbarui data audit</button>
  </div>;
  return <div style={{flex:1,minWidth:0}}>
    <div style={{maxWidth:980,margin:"0 auto",padding:"18px 14px 40px"}}>
      <div style={{...gayaBaris,justifyContent:"space-between",marginBottom:14}}>
        <div className="display" style={{fontSize:21,fontWeight:600}}>Laporan Bulanan</div>
        <div style={{...gayaBaris,gap:5}}>
          <button aria-label="Bulan sebelumnya" className="btn-ghost" disabled={generating} onClick={()=>changePeriod(addMonths(period,-1))}>‹</button>
          <input aria-label="Periode laporan" type="month" className="input" value={period} style={{width:175}} disabled={generating} onChange={e=>changePeriod(e.target.value)}/>
          <button aria-label="Bulan berikutnya" className="btn-ghost" disabled={generating} onClick={()=>changePeriod(addMonths(period,1))}>›</button>
        </div>
      </div>
      {done&&!notice&&!generating&&<p role="status">Unduhan PPT sudah disiapkan.</p>}
      {generating&&<p role="status">{progress||"Memuat ringkasan…"}</p>}
      {error&&<div role="alert" style={{...gayaPanel,marginBottom:12,color:"var(--danger-text)"}}>{error}</div>}
                {prefix && drafPeriode.length>0&&<details style={{marginBottom:16}}>
            <summary style={{cursor:"pointer",fontSize:14,fontWeight:600}}>Lanjutkan draf di browser ini ({drafPeriode.length})</summary>
            {drafPeriode.map(item=><div key={item.key} style={{...gayaPanel,marginTop:8}}>
              <strong style={{fontSize:13}}>{new Date(item.time).toLocaleString("id-ID")} · {item.draft.format==="management"?"Manajemen":"Lengkap"}</strong>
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

      {reviewData&&reviewDraft?<MonthlyAuditReview key={period} review={reviewData} draft={reviewDraft} setDraft={ubahDraf} notice={notice} onSave={prefix?simpanLokal:null} onExport={exportReviewed} options={options} generating={generating} progress={progress} slides={slides} closePreview={()=>setSlides(null)}/>:
        !generating&&<button className="btn" disabled={!profile?.id} onClick={()=>reload(null,{})}>Muat ulang ringkasan</button>}
    </div>
  </div>;
}
