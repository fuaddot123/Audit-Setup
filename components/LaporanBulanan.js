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
  const lines=[
    `${validSop.length} dari ${branches.length} cabang dalam pilihan memiliki pemeriksaan SOP tercatat (termasuk cabang baru); ${branches.length-validSop.length} belum memiliki pemeriksaan SOP valid pada periode ini.`,
    sopRated.length?`${sopRated.filter(r=>r.sopScore>=80).length} dari ${sopRated.length} cabang non-baru dengan data SOP berkategori Baik atau Sangat Baik.`:"Belum ada data SOP non-baru yang dapat diringkas.",
    previous?`${notRepeated} dari ${previous} temuan sebelumnya tidak ditemukan kembali pada sumber yang dapat dibandingkan; ${comparisonRows.reduce((n,r)=>n+r.berulang.length,0)} temuan berulang (kejadian per cabang).` : "Belum tersedia pembanding temuan sebelumnya yang memadai.",
    patterns.length?`Pola berulang terluas: ${patterns[0].text} (${patterns[0].branches.length} cabang; hingga ${patterns[0].streak} audit). Penyebab lintas cabang masih perlu diuji.`:"Tidak ada temuan berulang yang teridentifikasi pada data pembanding yang tersedia.",
    `${cash.length} cabang dengan saldo kas kecil negatif (dari ${rows.filter(r=>r.sisa!==null).length} cabang dengan data kas); ${stock.length} cabang dengan kesehatan stok di bawah 70% (dari ${rows.filter(r=>r.kesPct!==null).length} dengan data stok); ${service.length} cabang dengan indikator service perlu perhatian; ${damaged.length} cabang memiliki inventaris berstatus rusak. Angka hanya dari sumber tersedia, bukan penetapan tingkat risiko.`
  ];
  const actions=[];
  const action=(title,body,pic="")=>actions.push({id:"rec-"+actions.length,title,body,pic,priority:"Belum ditentukan",target:""});
  if(cash.length)action("Kas kecil",`Rekonsiliasi saldo negatif pada ${cash.map(r=>r.branch.name).join(", ")}; periksa bukti transaksi dan saldo fisik.`,"Finance / Leader");
  if(patterns.length)action("Temuan berulang",`Evaluasi pengendalian terkait ${patterns[0].text}; verifikasi pelaksanaan dan bukti pada audit berikutnya.`,"Operasional / Leader");
  if(stock.length)action("Persediaan",`Telusuri penyebab indikator kesehatan stok di bawah 70% pada ${stock.map(r=>r.branch.name).join(", ")}.`,"Operasional");
  if(service.length)action("Service",`Evaluasi indikator service yang perlu perhatian pada ${service.map(r=>r.branch.name).join(", ")}.`,"Tim Service");
  if(damaged.length)action("Inventaris",`Periksa kerusakan inventaris pada ${damaged.map(r=>r.branch.name).join(", ")}; prioritaskan dampak keamanan atau operasional.`,"Maintenance");
  if(findings.length)action("Kepatuhan","Tindak lanjuti temuan yang tercatat dan verifikasi bukti perbaikan.","Leader / Auditor");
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
    initial:{conclusion:lines.join("\n\n"),actions,selected:Object.fromEntries(items.map(x=>[x.id,x.selected])),custom:[],confirmed:false}};
}

function monthlyReviewErrors(draft) {
  if(!reviewText(draft?.summary))return "Isi Executive Summary.";
  if(!reviewText(draft?.conclusion))return "Isi kesimpulan audit.";
  if(!draft.actions?.length||draft.actions.some(x=>!reviewText(x.title)||!reviewText(x.body)))return "Isi minimal satu rekomendasi dengan judul dan isi yang lengkap.";
  if(draft.custom?.some(x=>!reviewText(x.body)))return "Lengkapi atau hapus insight tambahan yang masih kosong.";
  if(!draft.confirmed)return "Konfirmasi bahwa isi laporan telah ditinjau.";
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
const pengaturanAwal = {format:"complete",showTrend:true,showPhotos:true,photoPerSlide:2};
const gayaBaris = {display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"};
const gayaPanel = {background:"var(--surface)",border:"1px solid var(--border)",borderRadius:12,padding:16,minWidth:0};
const gayaKecil = {fontSize:12.5,lineHeight:1.6,color:"var(--text-secondary)"};
function Tahapan({aktif}) {
  return <ol aria-label="Tahapan laporan" style={{...gayaBaris,padding:0,listStyle:"none",margin:"0 0 18px"}}>
    {["Persiapan","Review hasil audit","Finalisasi"].map((nama,i)=>
      <li key={nama} aria-current={aktif===i+1?"step":undefined} style={{flex:"1 1 100px",padding:"9px 0",fontSize:13,fontWeight:aktif===i+1?700:500,
        color:aktif===i+1?"inherit":"var(--text-secondary)",borderBottom:"3px solid "+(aktif===i+1?"#9165e8":aktif>i+1?"#159869":"var(--border)")}}>
        {aktif>i+1?"✓":i+1} · {nama}
      </li>)}
  </ol>;
}
function OpsiLaporan({value,onChange,disabled}) {
  return <div style={{display:"grid",gap:10,margin:"10px 0 16px",fontSize:13}}>
    <label>Format laporan
      <select className="input" style={{display:"block",width:"100%",marginTop:5}} disabled={disabled} value={value.format} onChange={e=>onChange({format:e.target.value})}>
        <option value="complete">Lengkap</option><option value="management">Manajemen</option>
      </select>
    </label>
    <div style={gayaKecil}>{value.format==="complete"?"Semua tabel dan lampiran audit.":"Ikhtisar cabang, pola berulang dan materi pilihan, tanpa lampiran detail."}</div>
    <div style={gayaBaris}>
      <label><input type="checkbox" disabled={disabled} checked={value.showTrend} onChange={e=>onChange({showTrend:e.target.checked})}/> Grafik tren 6 bulan</label>
      <label><input type="checkbox" disabled={disabled} checked={value.showPhotos} onChange={e=>onChange({showPhotos:e.target.checked})}/> Dokumentasi foto</label>
    </div>
    <div style={gayaKecil}>{!value.showPhotos?"Foto dan tautan video tidak disertakan.":value.format==="complete"?"Foto pilihan di laporan utama. Sisanya masuk lampiran.":"Hanya dokumentasi yang kamu pilih yang akan disertakan."}</div>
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
function bagianUtama(review,draft) {
  const isi=[];
  for(const tabel of review.tables){
    if(draft.format==="complete") isi.push({tabel});
    else if(tabel.title==="Branch Performance Overview")
      isi.push({tabel:{...tabel,title:"Ringkasan kinerja cabang",note:"Tanda — berarti data belum tersedia atau tidak dinilai. * pada nama menandai cabang baru. * pada kepatuhan menandai sumber belum lengkap."}});
    if(draft.showTrend && REPORT_TREND_TITLES[tabel.title]) isi.push({tren:tabel.title});
  }
  if(draft.format==="management" && review.patterns.length) {
    isi.push({tabel:{title:"Temuan berulang",note:"Berdasarkan audit yang dapat dibandingkan. Frekuensi tidak menentukan tingkat risiko.",
      headers:["Temuan","Sumber","Cabang","Maks. audit"],rows:review.patterns.slice(0,5).map(x=>[x.text,x.source==="sop"?"SOP":"Inventaris",x.branches.join(", "),x.streak])}});
  }
  return isi;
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
    showPhotos:d.showPhotos!==false,photoPerSlide:[1,2,4].includes(d.photoPerSlide)?d.photoPerSlide:2};
  const sama=!!review.penanda && item.penanda===review.penanda;
  const isi={...review.initial,...opsi,summary:d.summary,conclusion:d.conclusion,custom:d.custom,actions:d.actions,confirmed:false};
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
function MonthlyAuditReview({review,draft,setDraft,onExport,onBack,generating,progress,onSave,notice}) {
  const [akhir,setAkhir]=useState(false);
  const [preview,setPreview]=useState(false);
  const top=useRef(null);
  function pindah(v) {
    setAkhir(v);setPreview(false);
    top.current?.scrollIntoView({block:"start"});
  }
  const update=fn=>setDraft(old=>({...fn(old),confirmed:false}));
  const panel={background:"var(--surface)",border:"1px solid var(--border)",borderRadius:14,padding:18,minWidth:0};
  const muted={fontSize:12,color:"var(--text-secondary)",lineHeight:1.55};
  const textArea={width:"100%",fontFamily:"inherit",lineHeight:1.6,resize:"vertical"};
  const selection=(items,empty)=>items.length?items.map(x=><label key={x.id} style={{...panel,padding:14,display:"flex",alignItems:"flex-start",gap:12,cursor:"pointer"}}><input type="checkbox" disabled={generating} checked={!!draft.selected[x.id]} onChange={e=>update(d=>({...d,selected:{...d.selected,[x.id]:e.target.checked}}))}/><span style={{flex:1,minWidth:0}}><strong>{x.branch} · {x.title}</strong>{x.status&&<div style={{...muted,marginTop:4,color:"var(--warning-text)"}}>{x.status}</div>}<div style={{fontSize:13,whiteSpace:"pre-wrap",overflowWrap:"anywhere",lineHeight:1.6,marginTop:8}}>{x.body}</div></span></label>):<div style={muted}>{empty}</div>;
  const table=(items,repeat)=>items.length?<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr>{["Temuan","Sumber","Jumlah cabang","Cabang",...(repeat?["Pengulangan tertinggi"]:[])].map(t=><th key={t} style={{textAlign:"left",padding:10,background:"var(--surface-alt)",borderBottom:"1px solid var(--border)"}}>{t}</th>)}</tr></thead><tbody>{items.map(x=><tr key={x.key}>{[x.text,x.source==="sop"?"SOP":"Inventaris",x.branches.length,x.branches.join(", "),...(repeat?[`${x.streak} audit`]:[])].map((v,i)=><td key={i} style={{padding:10,borderBottom:"1px solid var(--border)",verticalAlign:"top"}}>{v}</td>)}</tr>)}</tbody></table></div>:<p style={muted}>Tidak ada temuan teridentifikasi dari data yang tersedia.</p>;
  const dataTable=t=><div key={t.title} style={{...panel,marginBottom:12}}><h3 style={{margin:"0 0 6px"}}>{t.title}</h3><p style={muted}>{t.note}</p><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr>{t.headers.map((v,i)=><th key={i} style={{padding:9,background:"var(--surface-alt)",textAlign:"left"}}>{v}</th>)}</tr></thead><tbody>{t.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j} style={{padding:9,borderBottom:"1px solid var(--border)",verticalAlign:"top"}}>{String(v??"—")}</td>)}</tr>)}</tbody></table>{!t.rows.length&&<p style={muted}>Belum ada data yang dapat ditampilkan.</p>}</div></div>;
  const newId=()=>typeof crypto!=="undefined"&&crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random()}`;

  const pilih=daftarPilihan(review,draft);
  const kurang=review.kelengkapan.filter(x=>x.kurang.length);
  const semua=hitungBukti(review.photos);
  const utama=hitungBukti(pilih.utama);
  const lampiran=hitungBukti(pilih.lainnya);
  const full=draft.format==="complete";
  const tanda=monthlyReviewErrors(draft);
  const blocks=[
    ["Temuan signifikan",pilih.penting.map(x=>({...x,body:x.note,status:x.cat}))],
    ["Analisis toko dan insight",[...pilih.insight,...draft.custom.map(x=>({...x,title:"Insight auditor"}))]],
    ["Evaluasi pengendalian",pilih.kontrol],["Praktik positif",pilih.praktik]
  ];
  const statusFoto=draft.showPhotos ? utama+" bukti utama · "+lampiran+" di lampiran" : "Dokumentasi dinonaktifkan";
  return <section ref={top} className="kla-monthly" style={{padding:"0 16px 32px",maxWidth:1040,margin:"0 auto",overflowWrap:"anywhere"}}>
    <style>{`.kla-monthly .input{box-sizing:border-box;max-width:100%}.kla-monthly summary{cursor:pointer}.kla-monthly table{min-width:480px}
      .kla-monthly button{white-space:normal}.kla-monthly h3{font-size:15px}.kla-monthly textarea{min-height:80px}`}</style>
    <Tahapan aktif={akhir?3:2}/>
    <div style={{...gayaBaris,justifyContent:"space-between",marginBottom:14}}>
      <div><strong style={{fontSize:18}}>{periodeLabel(review.period)}</strong>
        <div style={muted}>{review.scope.length} dari {review.master} cabang dipilih · Laporan {full?"lengkap":"manajemen"}</div>
      </div>
      <div style={gayaBaris}>
        <button className="btn-ghost" disabled={generating} onClick={akhir?()=>pindah(false):onBack}>← {akhir?"Review hasil":"Persiapan"}</button>
        {onSave&&<button className="btn-ghost" disabled={generating} onClick={onSave}>Simpan draf</button>}
        {!akhir&&<button className="btn" disabled={generating} onClick={()=>pindah(true)}>Lanjut ke finalisasi →</button>}
      </div>
    </div>
    {notice&&<div role="status" style={{...muted,padding:10,marginBottom:12,background:"var(--surface-alt)",borderRadius:8}}>{notice}</div>}
    {review.perubahan&&<p role="alert" style={{...muted,color:"var(--warning-text)"}}>{review.perubahan}</p>}
    {!akhir?<><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,155px),1fr))",gap:10}}>
      {[["SOP tercatat",review.performance.filter(x=>x.sop!=null).length+"/"+review.scope.length],
        ["Kepatuhan gabungan",reviewPct(review.kepatuhan)],["Kesehatan stok",reportPct(reportAvg(review.performance.map(x=>x.kes)))],
        ["Baris selisih stok",review.performance.some(x=>x.stock?.total)?review.performance.reduce((a,x)=>a+(x.stock?.lines||0),0):"—"],
        ["Analisis dikonfirmasi",review.confirmedCount+"/"+review.scope.length]].map(([l,v])=>
        <div key={l} style={gayaPanel}><div style={muted}>{l}</div><strong style={{fontSize:22}}>{v}</strong></div>)}
    </div>
    <Lipatan judul="Kelengkapan sumber" info={kurang.length?kurang.length+" sumber perlu diperiksa":"Semua sumber tersedia"} awal={kurang.length>0||!!review.warnings.length}>
      {review.warnings.map((w,i)=><div key={i} style={{...muted,color:"var(--warning-text)"}}>{w}</div>)}
      <p style={muted}>Kelengkapan dihitung dari cabang terpilih. Data kosong atau belum dinilai tidak berarti bebas temuan. Kamu tetap bisa melanjutkan.</p>
      {review.kelengkapan.map(x=><div key={x.nama} style={{...gayaBaris,padding:"6px 0",borderTop:"1px solid var(--border)",fontSize:13}}>
        <span style={{flex:"1 1 165px"}}>{x.nama}</span><b>{review.scope.length-x.kurang.length}/{review.scope.length}</b>
        <span style={{...muted,flex:"2 1 185px",color:x.kurang.length?"var(--warning-text)":"var(--text-secondary)"}}>{x.kurang.join(", ")||"Tersedia"}</span>
      </div>)}
      <details><summary style={muted}>Cabang terpilih</summary><p style={muted}>{review.scope.join(", ")}</p></details>
    </Lipatan>
    <Lipatan judul="Kinerja audit dan KPI" info={draft.showTrend?"Tren 6 bulan aktif":"Tren nonaktif"}>
      <p style={muted}>KPI mengikuti catatan auditor per periode. Cakupan SOP dan jumlah cabang yang dipilih tidak menggantikan realisasi kunjungan.</p>
      {review.tables.slice(0,10).map(dataTable)}{dataTable(review.lastAuditTable)}
    </Lipatan>
    <Lipatan judul="Temuan dan risiko" info={pilih.penting.length+" dipilih · "+review.patterns.length+" pola berulang"}>
      <h3>Temuan signifikan pilihan auditor</h3><p style={muted}>Frekuensi bukan materialitas. Pilih temuan yang layak mendapat perhatian manajemen; detail semua temuan tetap tersedia pada laporan lengkap.</p>{review.significant.map(f=><label key={f.id} style={{...panel,display:"block",padding:10,marginBottom:6}}><input type="checkbox" disabled={generating} checked={!!draft.significantSelected[f.id]} onChange={e=>update(d=>({...d,significantSelected:{...d.significantSelected,[f.id]:e.target.checked}}))}/> <b>{f.branch} · {f.title}</b>{f.note&&<div style={muted}>{f.note}</div>}</label>)}<h3>Temuan dominan</h3><p style={muted}>Jumlah cabang dengan temuan SOP/Inventaris yang tercatat pada audit terpilih. Tidak dijumlahkan sebagai kerugian.</p>{table(review.findings,false)}<h3>Temuan berulang</h3><p style={muted}>{review.previous?`${review.notRepeated} dari ${review.previous} temuan sebelumnya tidak ditemukan kembali pada sumber yang dapat dibandingkan.`:"Belum tersedia temuan pembanding sebelumnya yang memadai."} Pengulangan dihitung dari audit yang dapat dibandingkan, bukan bulan kalender berturut-turut.</p>{table(review.patterns,true)}<details style={{marginTop:14}}><summary>Riwayat per cabang</summary>{review.comparisonRows.map(x=><div key={x.branch.id} style={{...panel,marginTop:8}}><strong>{x.branch.name}</strong><div style={muted}>Pembanding: {x.prevPeriod||"Belum ada"} · Berulang: {x.berulang.length} · Tidak ditemukan kembali: {x.diperbaiki.length}</div>{x.berulang.map((f,i)=><div key={i} style={{fontSize:13,marginTop:5}}>{f.text} · {f.streak} audit</div>)}</div>)}</details>
      {review.tables.slice(10).filter(x=>x.title==="Branch Risk Mapping"||x.title==="Recurring Findings").map(dataTable)}
    </Lipatan>
    <Lipatan judul="Analisis toko dan insight wawancara" info={pilih.insight.length+draft.custom.length+" dipilih"}>
      <p style={muted}>Pilih hasil analisis dan ringkasan anonim yang boleh dibagikan. Jawaban mentah tidak diambil dari formulir wawancara.</p><div style={{display:"grid",gap:9}}>{selection(review.insights,"Belum ada insight terkonfirmasi yang tersedia.")}</div><h3>Insight tambahan auditor</h3>{draft.custom.map(x=><div key={x.id} style={{...panel,marginBottom:8}}><textarea className="input" style={textArea} rows={3} value={x.body} disabled={generating} placeholder="Insight dan dasar buktinya" onChange={e=>update(d=>({...d,custom:d.custom.map(y=>y.id===x.id?{...y,body:e.target.value}:y)}))}/><button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,custom:d.custom.filter(y=>y.id!==x.id)}))}>Hapus</button></div>)}<button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,custom:[...d.custom,{id:newId(),body:""}]}))}>+ Tambah insight</button>
    </Lipatan>
    {!!(review.controls.length+review.practices.length)&&<Lipatan judul="Pengendalian dan praktik positif" info={pilih.kontrol.length+pilih.praktik.length+" dipilih"}>
      <h3>Evaluasi Pengendalian Internal</h3><p style={muted}>Diambil dari analisis cabang terkonfirmasi terbaru. Pilih hasil yang layak dilaporkan; status belum diuji tetap ditampilkan sebagai belum diuji.</p><div style={{display:"grid",gap:9}}>{selection(review.controls,"Belum ada evaluasi pengendalian lengkap pada analisis terkonfirmasi.")}</div><h3>Best Practice</h3><p style={muted}>Hanya praktik tervalidasi pada lingkup uji yang dipilih otomatis. Indikasi awal boleh ditinjau tetapi tidak dianggap terbukti.</p><div style={{display:"grid",gap:9}}>{selection(review.practices,"Belum ada praktik kerja lengkap pada analisis terkonfirmasi.")}</div>
    </Lipatan>}
    {draft.showPhotos&&<Lipatan judul="Dokumentasi foto" info={statusFoto}>
      <h3>Dokumentasi foto</h3><p style={muted}>{full?"Dokumentasi yang tidak dipilih tetap masuk lampiran.":"Hanya dokumentasi terpilih yang masuk PPT manajemen."} {statusFoto}.</p><label>Foto per slide <select className="input" value={draft.photoPerSlide} onChange={e=>update(d=>({...d,photoPerSlide:Number(e.target.value)}))} disabled={generating}>{[1,2,4].map(n=><option key={n} value={n}>{n}</option>)}</select></label>{review.photos.map(f=><div key={f.id} style={{...panel,marginTop:10}}><label><input type="checkbox" checked={!!draft.photoSelected[f.id]} disabled={generating} onChange={e=>update(d=>({...d,photoSelected:{...d.photoSelected,[f.id]:e.target.checked}}))}/> <strong>{f.branch} · {f.title}</strong> ({f.media.length} bukti)</label><p style={muted}>{f.note}</p><div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{f.media.map((m,i)=>m.type==="video"?<a key={i} href={m.url} target="_blank" rel="noreferrer">Video {i+1}</a>:<img key={i} src={m.url} alt={`Bukti ${i+1}`} loading="lazy" style={{width:112,height:84,objectFit:"contain",background:"var(--surface-alt)"}}/>)}</div></div>)}{!review.photos.length&&<p style={muted}>Belum ada dokumentasi pada data audit terpilih.</p>}
    </Lipatan>}
    <div style={{...gayaBaris,marginTop:16,justifyContent:"space-between"}}>
      <span style={muted}>Data dimuat saat persiapan. Ulangi persiapan jika sumber berubah.</span>
      <button className="btn" disabled={generating} onClick={()=>pindah(true)}>Lanjut ke finalisasi →</button>
    </div>
    </>:<>
      <div style={panel}>
        <p style={muted}>Periksa draf otomatis dan sesuaikan dengan bukti. Ringkasan menyajikan angka utama. Kesimpulan menjelaskan makna dan batas pemeriksaan.</p>
        <h3>Executive Summary</h3><textarea className="input" style={textArea} rows={5} value={draft.summary} disabled={generating} onChange={e=>update(d=>({...d,summary:e.target.value}))}/><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}><h3>Kesimpulan audit</h3><button className="btn-ghost" disabled={generating} onClick={()=>{if(window.confirm("Kembalikan kesimpulan dan rekomendasi ke draf otomatis?"))update(d=>({...d,conclusion:review.initial.conclusion,actions:review.initial.actions}));}}>Kembalikan draf otomatis</button></div><textarea className="input" style={textArea} rows={6} value={draft.conclusion} disabled={generating} onChange={e=>update(d=>({...d,conclusion:e.target.value}))}/><h3>Rekomendasi audit</h3>{draft.actions.map((x,i)=><div key={x.id} style={{...panel,marginBottom:10}}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}><strong>Rekomendasi {i+1}</strong><button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,actions:d.actions.filter(y=>y.id!==x.id)}))}>Hapus</button></div><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,230px),1fr))",gap:9,marginTop:9}}>{[["title","Judul"],["body","Usulan perbaikan"],["pic","Divisi / PIC usulan"],["target","Target perbaikan (opsional)"]].map(([key,label])=><label key={key} style={muted}>{label}{key==="body"?<textarea className="input" style={textArea} rows={3} value={x[key]} disabled={generating} onChange={e=>update(d=>({...d,actions:d.actions.map(y=>y.id===x.id?{...y,[key]:e.target.value}:y)}))}/>:<input className="input" value={x[key]} disabled={generating} onChange={e=>update(d=>({...d,actions:d.actions.map(y=>y.id===x.id?{...y,[key]:e.target.value}:y)}))}/>}</label>)}<label style={muted}>Prioritas<select className="input" value={x.priority} disabled={generating} onChange={e=>update(d=>({...d,actions:d.actions.map(y=>y.id===x.id?{...y,priority:e.target.value}:y)}))}>{["Belum ditentukan","Tinggi","Sedang","Rendah"].map(v=><option key={v}>{v}</option>)}</select></label></div></div>)}<button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,actions:[...d.actions,{id:newId(),title:"",body:"",pic:"",target:"",priority:"Belum ditentukan"}]}))}>+ Tambah rekomendasi</button>
      </div>
      <Lipatan judul="Pengaturan laporan" info={statusFoto}>
        <OpsiLaporan value={draft} disabled={generating} onChange={patch=>update(d=>({...d,...patch}))}/>
      </Lipatan>
      <div style={{...panel,marginTop:14}}>
        <div style={{...gayaBaris,justifyContent:"space-between"}}>
          <b>{full?"Laporan lengkap":"Laporan manajemen"} · {review.scope.length} cabang</b>
          <button className="btn-ghost" aria-expanded={preview} onClick={()=>setPreview(v=>!v)}>{preview?"Tutup pratinjau":"Pratinjau laporan"}</button>
        </div>
        <p style={muted}>{pilih.penting.length} temuan pilihan · {pilih.insight.length+draft.custom.length} insight · {draft.actions.length} rekomendasi · {statusFoto}</p>
        {kurang.length>0&&<p style={muted}>Sumber yang belum lengkap atau belum dinilai untuk sebagian cabang: {kurang.map(x=>x.nama).join(", ")}.</p>}
        {draft.showPhotos&&!full&&semua>0&&!utama&&<p style={{...muted,color:"var(--warning-text)"}}>Belum ada dokumentasi yang dipilih. Kembali ke review untuk menyertakan foto.</p>}
        {preview&&<div style={{fontSize:13,lineHeight:1.6,whiteSpace:"pre-wrap"}}>
          <div style={{background:"#2b2051",color:"#fff",borderRadius:10,padding:20}}>
            <strong style={{color:"#ffc251"}}>LAPORAN AUDIT BULANAN · {periodeLabel(review.period)}</strong>
            <div>{review.scope.join(" · ")}</div>
          </div>
          <p style={muted}>Pratinjau isi dan urutan. Jumlah halaman menyesuaikan panjang teks dan dokumentasi di PowerPoint.</p>
          <h3>Executive Summary</h3>{draft.summary}
          {bagianUtama(review,draft).map(x=>x.tabel?<details key={x.tabel.title}><summary>{x.tabel.title}</summary>{dataTable(x.tabel)}</details>:
            <details key={x.tren}><summary>{REPORT_TREND_TITLES[x.tren]}</summary>{dataTable(review.previewTrend[x.tren])}</details>)}
          {pilih.utama.length>0&&<div><h3>Dokumentasi pilihan</h3>{pilih.utama.map(f=><div key={f.id}>{f.branch} · {f.title} ({f.media.length} bukti)</div>)}</div>}
          {blocks.filter(([,items])=>items.length).map(([title,items])=><div key={title}><h3>{title}</h3>{items.map(x=><div key={x.id} style={{marginBottom:10}}>
            <b>{[x.branch,x.title].filter(Boolean).join(" · ")}</b><div style={muted}>{x.status}</div>{x.body}
          </div>)}</div>)}
          <h3>Kesimpulan audit</h3>{draft.conclusion}
          <h3>Rekomendasi audit</h3>{draft.actions.map(x=><p key={x.id}><b>{x.title}</b><br/>{x.body}<br/>{[x.priority,x.pic,x.target].filter(Boolean).join(" · ")}</p>)}
          {full&&<p>Lampiran audit · Detail pemeriksaan, analisis terkonfirmasi dan {lampiran} bukti tambahan.</p>}
          <p>Penutup</p>
        </div>}
        <label style={{display:"flex",gap:10,fontSize:13,marginTop:16,alignItems:"flex-start"}}>
          <input type="checkbox" checked={!!draft.confirmed} disabled={generating} onChange={e=>setDraft(d=>({...d,confirmed:e.target.checked}))}/>
          Saya telah memeriksa cakupan, bukti, isi laporan, dan informasi yang boleh dibagikan kepada manajemen.
        </label>
        <p style={muted}>{tanda||"Laporan siap diekspor."}</p>
        <div style={{...gayaBaris,justifyContent:"flex-end"}}>
          {onSave&&<button className="btn-ghost" disabled={generating} onClick={onSave}>Simpan draf</button>}
          <button className="btn" disabled={generating||!!tanda} onClick={onExport}>{generating?(progress||"Memproses…"):"Ekspor PPT"}</button>
        </div>
        {notice&&<div style={muted}>{notice}</div>}
      </div>
    </>}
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
  const [showPicker, setShowPicker] = useState(false);
  const [allBranches, setAllBranches] = useState([]);
  const [selectedBranchIds, setSelectedBranchIds] = useState(null); // null = semua cabang
  const [reviewData, setReviewData] = useState(null);
  const [reviewDraft, setReviewDraft] = useState(null);
  const runExportRef = useRef(null);
  const [opsi,setOpsi]=useState(pengaturanAwal);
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
    setReviewDraft(fn);setNotice("");setDone(false);setError(null);
  }
  function simpanLokal() {
    if(!prefix||!reviewData||!reviewDraft||generating)return;
    try {
      const {summary,conclusion,actions,custom,selected,photoSelected,significantSelected,format,showTrend,showPhotos,photoPerSlide}=reviewDraft;
      const draft={summary,conclusion,actions,custom,selected,photoSelected,significantSelected,format,showTrend,showPhotos,photoPerSlide};
      const key=reviewData.draftKey;
      const lama=window.localStorage.getItem(key);
      if(lama && JSON.parse(lama).time!==runExportRef.current?.waktuDraf &&
         !window.confirm("Draf lain dengan cakupan yang sama sudah tersimpan. Ganti isinya dengan perubahan saat ini?"))return;
      const stamp=Date.now();
      window.localStorage.setItem(key,JSON.stringify({draft,ids:reviewData.ids,choices:reviewData.choices,penanda:reviewData.penanda,time:stamp}));
      if(runExportRef.current)runExportRef.current.waktuDraf=stamp;
      setTersedia(daftarDraf(prefix));berubah.current=false;
      setNotice("Draf tersimpan di browser ini pada "+new Date(stamp).toLocaleTimeString("id-ID")+". Lanjutkan dari Persiapan pada periode yang sama.");
    } catch {
      setNotice("Draf gagal disimpan. Periksa izin atau ruang penyimpanan browser. Jangan tutup halaman sebelum menyalin perubahan.");
    }
  }
  function clearReview() {
    runExportRef.current=null;setReviewData(null);setReviewDraft(null);setDone(false);setNotice("");
    berubah.current=false;
  }
  function backToSelection() {
    if(generating)return;
    if(berubah.current&&!window.confirm("Kembali dan abaikan perubahan draf yang belum disimpan?"))return;
    if(reviewDraft){
      const {format,showTrend,showPhotos,photoPerSlide}=reviewDraft;
      setOpsi({format,showTrend,showPhotos,photoPerSlide});
    }
    clearReview();setMultiAuditChoices({});setError(null);
  }
  function bukaLokal(item) {
    const cabang=item.ids.map(id=>allBranches.find(b=>String(b.id)===String(id)));
    if(cabang.some(b=>!b)){setError("Sebagian cabang draf sudah tidak tersedia untuk akun ini.");return;}
    const ids=cabang.map(b=>b.id);
    setSelectedBranchIds(ids);setMultiAuditChoices(item.choices);
    setShowPicker(false);setPendingMultiAudit([]);
    generate(item.choices,item,ids);
  }
  async function exportReviewed() {
    if(generating||!runExportRef.current||!reviewDraft)return;
    const invalid=monthlyReviewErrors(reviewDraft);
    if(invalid){setError(invalid);return;}
    setGenerating(true);setDone(false);setError(null);
    try {
      await runExportRef.current(reviewDraft);
      setDone(true);
      setNotice("PPT selesai dibuat. Periksa unduhan di browser."+(prefix && berubah.current ? " Gunakan Simpan draf untuk menyimpan perubahan di browser." : ""));
    }
    catch(err){setError("Gagal membuat laporan: "+err.message);setNotice("Gagal membuat laporan: "+err.message);}
    finally{setGenerating(false);setProgress("");}
  }


  useEffect(() => {
    supabase.from("branches").select("*").order("name").then(({ data }) => setAllBranches(sortBranches(data || [])));
  }, []);

  function addMonths(p, d) { return addMonthsToPeriod(p, d); }

  function changePeriod(delta) {
    if(generating)return;
    clearReview();
    setPeriod((p) => addMonths(p, delta));
    setShowPicker(false);
    setPendingMultiAudit([]);
    setMultiAuditChoices({});
    setDone(false);
    setError(null);
  }

  async function generate(choicesOverride,pemulihanDipilih=null,daftarCabang=selectedBranchIds) {
    if(generating)return;
    clearReview();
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
      const sourceResults=[brRes,sopCurRes,sopPrevRes,svcCurRes,svcPrevRes,kesCurRes,kesPrevRes,keuCurRes,keuPrevRes,invCurRes,invPrevRes,kpiRes,profRes,keuSettingsRes,kesTrendRes,svcTrendRes,keuTrendRes,sopTrendRes,invTrendRes,beCurRes,sopHistRes,invHistRes];
      const sourceNames=["Master cabang","SOP periode ini","SOP sebelumnya","Service periode ini","Service sebelumnya","Stok periode ini","Stok sebelumnya","Kas periode ini","Kas sebelumnya","Inventaris periode ini","Inventaris sebelumnya","KPI","Profil auditor","Pengaturan keuangan","Tren stok","Tren service","Tren kas","Tren SOP","Tren inventaris","Berita Acara","Riwayat SOP","Riwayat inventaris"];
      sourceResults.forEach((r,i)=>{if(r.error)throw new Error(`${sourceNames[i]}: ${r.error.message}`);});
      const keuSettings = keuSettingsRes.data || { terkendali: 70, efisien: 95, monitoring: 105 };

      const allBr = sortBranches(brRes.data || []);
      if (!allBr.length) throw new Error("Belum ada data cabang.");
      const branches=(!daftarCabang || !daftarCabang.length) ? allBr : allBr.filter(b=>daftarCabang.includes(b.id));
      if(daftarCabang?.length && branches.length!==daftarCabang.length) throw Error("Pilihan cabang berubah. Periksa kembali cakupan laporan.");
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
          if (choices[key] && entries.some(e=>String(e.id)===String(choices[key]))) return;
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
        if(pemulihanDipilih) {
           setMultiAuditChoices({});
          throw Error("Pilihan audit ganda berubah. Periksa tanggal audit dan muat kembali sebagai laporan baru.");
        }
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
      review.photos=rows.flatMap(r=>[...r.findings.map((f,i)=>({id:`${r.branch.id}:${i}`,branch:r.branch.name,title:f.text,note:f.note,media:(f.media||[]).filter(m=>m?.url)})).filter(f=>f.media.length),...(display[r.branch.id]?.evidence||[]).map(f=>({...f,branch:r.branch.name}))]);
      review.significant=rows.flatMap(r=>r.findings.map((f,i)=>({id:`${r.branch.id}:${i}`,branch:r.branch.name,title:f.text,note:f.note,cat:f.cat})));
      review.initial={...review.initial,photoSelected:{},significantSelected:{}};
      // Condensed, auditor-editable executive summary; preserve detailed analysis selection.
      review.insights=review.insights.map(x=>({...x,selected:x.id.endsWith(":analysis")||x.selected}));
      review.insights.forEach(x=>{if(x.id.endsWith(":analysis"))review.initial.selected[x.id]=true;});
      const displayErrors=review.performance.filter(x=>x.display.error).map(x=>x.name+": "+x.display.error);
      review.warnings=displayErrors;
      const parsial=review.performance.filter(x=>x.svc.status?.includes("(parsial)")).map(x=>x.name);
      if(parsial.length)review.warnings.push("Service Ratio tersedia untuk sebagian kategori di "+parsial.join(", ")+".");
      if(review.performance.some(x=>x.kep!=null&&!x.kepComplete))review.warnings.push("Indeks kepatuhan gabungan memiliki sumber tidak lengkap; angka existing tidak diubah.");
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
        "Service Ratio": {series:[{name:"Laptop",values:svcLaptopTrend},{name:"Aksesoris",values:svcAksesorisTrend}],decimals:2,note:"Laptop dan Aksesoris ditampilkan terpisah. Data lama gabungan dan penyebut tidak valid tidak dicampurkan."},
        "Audit Kas Kecil": {series:[{name:"Posisi kas kecil",values:keuTrend}],decimals:1,note:"Rata-rata posisi kas sesuai rumus existing; bukan ukuran selisih fisik kas."},
      };
      review.kelengkapan=kelengkapan(review,analisisByBranch);
      review.kepatuhan=kepatuhanAvg;
      review.ids=branches.map(b=>b.id);
      review.choices={...choices};
      review.draftKey=kunciDraf(prefix,review.ids,review.choices);
      review.previewTrend=Object.fromEntries(Object.entries(trendInputs).map(([k,t])=>[k,{
        title:REPORT_TREND_TITLES[k],note:t.note,headers:["Bulan",...t.series.map(s=>s.name)],
        rows:trendPeriods.map((p,i)=>[periodeLabel(p),...t.series.map(s=>reportPct(s.values[i],t.decimals))])
      }]));
      const nSop=review.performance.filter(x=>x.sop!=null).length;
      const nStock=review.performance.filter(x=>x.stock?.total);
      const nMissing=review.kelengkapan.filter(x=>x.kurang.length);
      review.initial.summary=[
        `Laporan mencakup ${branches.length} dari ${allBr.length} cabang. Data SOP tersedia untuk ${nSop} cabang terpilih.`,
        nStock.length ? `Dari ${nStock.length} cabang dengan data stock opname, ${nStock.filter(x=>x.stock.lines>0).length} mencatat selisih.` : "Data stock opname belum tersedia.",
        review.patterns.length ? `Temuan berulang di ${review.patterns[0].branches.length} cabang: ${review.patterns[0].text}.` :
          review.previous ? "Tidak ada pengulangan pada temuan yang dapat dibandingkan." : "Belum ada pembanding temuan yang memadai.",
        nMissing.length ? `Data belum lengkap atau belum dinilai di sebagian cabang untuk ${nMissing.map(x=>x.nama).join(", ")}.` : ""
      ].filter(Boolean).join("\n\n");
      review.initial={...review.initial,...opsi,confirmed:false};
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
          review.perubahan="Sumber berubah atau belum dapat dicocokkan. Teks draf lama dipulihkan. Periksa kembali angka dan pilih ulang temuan, insight, serta dokumentasi sebelum konfirmasi.";
          berubah.current=true;
        }
        setNotice("Draf dibuka. Tinjau dan konfirmasikan kembali sebelum ekspor.");
      }
      // Export retains the prepared data and the audit choices; it never re-queries during finalization.
      runExportRef.current = async (reviewed) => {
      // Pre-convert gambar temuan ke data URL JPEG yang aman agar tidak merusak XML PPTX
      setProgress("Menyiapkan gambar temuan\u2026");
      const dataUrlCache = new Map();
      const allMediaUrls = new Set();
      mediaLaporan(review,reviewed).forEach((f) => {
          (f.media || []).forEach((m) => {
            if (m && m.type !== "video" && m.url) allMediaUrls.add(m.url);
          });
      });
      await Promise.all(
        Array.from(allMediaUrls).map(async (url) => {
          const safe = await toSafeDataUrl(url);
          dataUrlCache.set(url, safe);
        })
      );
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
        const safeText = value => typeof value === "string" ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "") : value;
        const safeRuns = value => Array.isArray(value) ? value.map(safeRuns) : value && typeof value === "object" && "text" in value ? {...value, text: safeRuns(value.text)} : safeText(value);
        const addText = s.addText.bind(s);
        s.addText = (text, options) => addText(safeRuns(text), {fontFace:"Arial", ...options});
        const addTable = s.addTable.bind(s);
        s.addTable = (rows, options) => addTable(safeRuns(rows), options);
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
        slide.addText("KLA", { x: 10.9, y: 0.015, w: 1.9, h: 0.30, fontSize: 17, bold: true, color: GOLD, align: "right", margin: 0 });
        slide.addText("COMPUTER", { x: 10.9, y: 0.32, w: 1.9, h: 0.17, fontSize: 8, bold: true, color: WHITE, align: "right", margin: 0 });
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

      // V3.2: grafik editable berbasis shape, tanpa chart bertumpuk atau warna "none".
      // Enam bulan selalu tampil; data kosong memutus garis, bukan menjadi nol.
      function drawTrend(s, x, y, w, h, series, decimals) {
        const colors = ["7651C9", "B07212"];
        const fmt = v => v.toFixed(decimals).replace(".", ",") + "%";
        const data = series.map(q => ({...q, values: trendPeriods.map((_, i) => {
          const v = q.values[i];
          return v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v)*100;
        })}));
        const values = data.flatMap(q => q.values).filter(v => v !== null);
        s.addShape(pptx.ShapeType.rect,{x,y,w,h,fill:{color:"FFFFFF"},line:{color:"E4DFF2",width:0.7}});
        const text = (t,xx,yy,ww,hh,size,color=PURPLE,bold=false) => s.addText(t,{x:xx,y:yy,w:ww,h:hh,fontFace:"Arial",fontSize:size,color,bold,align:"center",valign:"middle",margin:0});
        const line = (x1,y1,x2,y2,color,width) => s.addShape(pptx.ShapeType.line,{x:Math.min(x1,x2),y:Math.min(y1,y2),w:Math.abs(x2-x1),h:Math.abs(y2-y1),flipV:(x2-x1)*(y2-y1)<0,line:{color,width}});
        const large=w>10;
        const left=x+(large ? .80 : .48),right=x+w-(large ? .55 : .30),top=y+(large ? .46 : .23),bottom=y+h-(large ? .70 : .43);
        const px=i=>left+(right-left)*i/5;
        const min=values.length?Math.min(...values):0,max=values.length?Math.max(...values):1;
        const pad=Math.max((max-min)*0.25,decimals?0.05:2);
        const lo=Math.min(min,Math.max(0,min-pad)),hi=Math.max(lo+pad,max+pad);
        const py=v=>bottom-(v-lo)/(hi-lo)*(bottom-top);
        for(let j=0;j<3;j++){const v=lo+(hi-lo)*j/2, yy=py(v);line(left,yy,right,yy,"E4DFF2",0.6);text(fmt(v),x+0.01,yy-(large ? .11 : .075),large ? .76 : .45,large ? .22 : .15,large?10:6.5,"77738A");}
        trendPeriods.forEach((p,i)=>text(shortMonth(p),px(i)-(large ? .55 : .32),bottom+0.05,large?1.1:.64,large ? .28 : .18,large?11:7.5,"666177"));
        data.forEach((q,k)=>{
          const color=colors[k];
          q.values.forEach((v,i)=>{if(v===null)return;if(i>0&&q.values[i-1]!==null)line(px(i-1),py(q.values[i-1]),px(i),py(v),color,1.8);});
          q.values.forEach((v,i)=>{if(v===null)return;const xx=px(i),yy=py(v);s.addShape(pptx.ShapeType.ellipse,{x:xx-0.035,y:yy-0.035,w:0.07,h:0.07,fill:{color},line:{color:"FFFFFF",width:0.8}});const other=data[1-k]?.values[i];const close=other!=null&&Math.abs(py(other)-yy)<(large ? .34 : .22);const below=close&&k===1;text(fmt(v),xx-(large ? .48 : .33),below?yy+0.06:yy-(large ? .28 : .19),large ? .96 : .66,large ? .24 : .16,large?11:7.5,color,true);});
        });
        const missing=trendPeriods.some((_,i)=>data.some(q=>q.values[i]===null));

        if(data.length>1){text("● "+data[0].name,x+0.15,y+h-(large ? .30 : .17),w*0.24,large ? .24 : .15,large?10:7,colors[0]);text("● "+data[1].name,x+w*0.26,y+h-(large ? .30 : .17),w*0.27,large ? .24 : .15,large?10:7,colors[1]);}
        if(!values.length)text("Belum ada data historis yang dapat dinilai",x+.8,y+h*.46,w-1.6,.35,large?14:10,"77738A",true);
        else if(missing)text("Kosong = belum ada data",x+w*0.54,y+h-(large ? .30 : .17),w*0.44,large ? .24 : .15,large?10:7,"77738A");
      }
      function addTrendChart(s,x,y,w,h,trendArr,decimals){drawTrend(s,x,y,w,h,[{name:"Tren",values:trendArr}],decimals);}
      function addTrendChartDual(s,x,y,w,h,trendArr1,trendArr2,label1,label2,decimals,fallbackArr){
        const hasSplit=[...trendArr1,...trendArr2].some(v=>v!=null&&v!==""&&Number.isFinite(Number(v)));
        if(!hasSplit&&fallbackArr){addTrendChart(s,x,y,w,h-0.18,fallbackArr,decimals);s.addText("Data gabungan (format lama)",{x,y:y+h-0.18,w,h:0.18,fontSize:7,color:GREY,align:"center",margin:0});return;}
        drawTrend(s,x,y,w,h,[{name:label1,values:trendArr1},{name:label2,values:trendArr2}],decimals);
      }

      // ── 1. Cover ──
      {
        const s = newSlide();
        addGradientBackground(s);

        s.addText("KLA", { x: 10.9, y: 0.35, w: 2.1, h: 0.4, align: "right", fontSize: 20, bold: true, color: GOLD, margin: 0 });
        s.addText("COMPUTER", { x: 10.9, y: 0.72, w: 2.1, h: 0.25, align: "right", fontSize: 9, bold: true, color: WHITE, charSpacing: 1, margin: 0 });

        s.addText("K L A   C O M P U T E R", { x: 0, y: 2.15, w: 13.33, h: 0.4, align: "center", fontSize: 15, color: GOLD, bold: true, charSpacing: 3, margin: 0 });
        s.addText("LAPORAN AUDIT BULANAN", { x: 0, y: 2.55, w: 13.33, h: 0.9, align: "center", fontSize: 44, color: WHITE, bold: true, margin: 0 });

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

      // New management report, one snapshot shared by preview and export.
      function reportBase(title,note="",tag="MONTHLY AUDIT REPORT"){
        const s=newSlide();s.background={color:"F7F6FA"};addHeader(s,tag);
        s.addText(title,{x:.45,y:.75,w:12.1,h:.53,fontSize:25,bold:true,color:PURPLE,margin:0,fit:"shrink"});
        s.addText(note,{x:.48,y:1.35,w:12.1,h:.65,fontSize:12,color:"625B72",margin:0,fit:"shrink",valign:"top"});return s;
      }
      function reportTable(t){
        const width=12.36,n=t.headers.length;
        const weights=t.headers.map((h,i)=>i===0?1.45:/Cabang|Jenis|Area terkonfirmasi|Sumber belum/.test(h)?1.65:1);
        const widths=weights.map(w=>w/weights.reduce((a,b)=>a+b,0)*width);
        const split=(v,max)=>{const text=String(v??"—");if(!text)return [""];const a=[];for(let i=0;i<text.length;){let end=Math.min(i+max,text.length);if(end<text.length){const w=text.lastIndexOf(" ",end);if(w>i+max*.55)end=w;}a.push(text.slice(i,end));i=end;while(text[i]===" ")i++;}return a;};
        const expanded=t.rows.flatMap(row=>{const parts=row.map((v,i)=>split(v,Math.max(18,Math.floor(widths[i]*10*2))));const n=Math.max(...parts.map(a=>a.length));return Array.from({length:n},(_,k)=>parts.map(a=>a[k]||""));});
        const pages=[];for(let i=0;i<expanded.length;i+=6)pages.push(expanded.slice(i,i+6));if(!pages.length)pages.push([t.headers.map((_,i)=>i?"":"Belum ada data")]);
        pages.forEach((page,i)=>{const s=reportBase(t.title+(pages.length>1?` · ${i+1}/${pages.length}`:""),t.note);const head=t.headers.map(h=>({text:h,options:{fill:{color:PURPLE},color:WHITE,bold:true}}));const body=page.map((row,j)=>row.map(v=>({text:String(v),options:{fill:{color:j%2?"F0EDF6":WHITE}}})));s.addTable([head,...body],{x:.48,y:2.12,w:width,colW:widths,fontFace:"Arial",fontSize:11.5,color:"333333",border:{type:"solid",color:"E1DDEA",pt:.5},margin:[5,5,5,5],rowH:.64,autoPage:false, valign:"mid"});});
      }
      const photos=mediaLaporan(review,reviewed);
      // Abort rather than silently omit any requested documentation.
      const needed=photos.flatMap(f=>f.media.filter(m=>m.type!=="video"));
      if(needed.some(m=>!dataUrlCache.get(m.url)))throw Error("Sebagian foto tidak dapat dimuat. Periksa koneksi/izin bukti foto, lalu ulangi export. Tidak ada foto yang dibuang diam-diam.");
      function renderPhotos(items,tag){for(const f of items){const count=reviewed.photoPerSlide||2;for(let i=0;i<f.media.length;i+=count){const s=reportBase(f.branch+" — "+f.title,`${tag} | Bukti ${i+1}–${Math.min(i+count,f.media.length)} dari ${f.media.length}`,"DOKUMENTASI FOTO");const batch=f.media.slice(i,i+count),cols=count===1?1:2,lines=count===4?2:1;const cw=12.0/cols,ch=3.5/lines;batch.forEach((m,j)=>{const x=.62+j%cols*cw,y=2.02+Math.floor(j/cols)*ch;if(m.type==="video")s.addText("Buka video bukti",{x,y,w:cw-.15,h:ch-.12,color:PURPLE,align:"center",hyperlink:{url:m.url}});else{const img=dataUrlCache.get(m.url),scale=Math.min((cw-.15)/img.width,(ch-.12)/img.height),w=img.width*scale,h=img.height*scale;s.addImage({data:img.data,x:x+(cw-.15-w)/2,y:y+(ch-.12-h)/2,w,h});}});s.addText(f.note||"Tidak ada catatan tambahan.",{x:.62,y:5.63,w:12.0,h:1.05,fontSize:12,color:"333333",margin:0,fit:"shrink",valign:"top"});}}}
      // Executive summary and coverage cards, followed by compact performance tables.
      {
        const s=reportBase("Executive Summary","Hasil pemeriksaan periode terpilih · cakupan terhadap cabang yang dipilih");
        const cards=[["SOP tercatat",`${review.performance.filter(x=>x.sop!=null).length}/${review.scope.length}`],["KPI tercatat",review.kpi.length===1?reviewPct(review.kpi[0].total):`${review.kpi.length} auditor`],["Kesehatan stok",reportPct(reportAvg(review.performance.map(x=>x.kes)))],["Kepatuhan gabungan",reportPct(kepatuhanAvg)]];
        cards.forEach(([l,v],i)=>{const x=.48+i*3.11;s.addShape(pptx.ShapeType.rect,{x,y:2.03,w:2.98,h:1.03,fill:{color:WHITE},line:{color:"E1DDEA"}});s.addText(v,{x:x+.12,y:2.13,w:2.72,h:.5,fontSize:27,bold:true,color:PURPLE,margin:0});s.addText(l,{x:x+.12,y:2.69,w:2.72,h:.25,fontSize:11,color:GREY,margin:0});});
        s.addText(reviewed.summary,{x:.55,y:3.22,w:12.08,h:3.4,fontSize:16,color:"333333",margin:0,fit:"shrink",valign:"top"});
      }

      for(const bagian of bagianUtama(review,reviewed)){
        if(bagian.tabel){reportTable(bagian.tabel);continue;}
        const trend=trendInputs[bagian.tren];
        const s=reportBase(REPORT_TREND_TITLES[bagian.tren],trend.note+" Cakupan cabang dapat berbeda setiap bulan.","AUDIT PERFORMANCE");
        drawTrend(s,.60,2.05,12.1,3.85,trend.series,trend.decimals);
        s.addText("Perbandingan hasil antarbulan bukan bukti perubahan pada cabang yang sama. Bulan tanpa data valid ditampilkan kosong, bukan 0%.",{x:.65,y:6.08,w:12,h:.58,fontSize:11,color:GREY,margin:0,fit:"shrink"});
      }
      renderPhotos(photos.filter(f=>reviewed.photoSelected[f.id]),"Temuan terpilih");
      // Monthly review uses the exact approved draft; no regeneration of conclusion or recommendations.
      {
        const ctx=document.createElement("canvas").getContext("2d");
        const font=15, lineH=.30, left=.80, width=11.75, bottom=6.83;
        ctx.font=`${font*96/72}px Arial`;
        const limit=width*96*.87;
        function wrapReview(value){
          const out=[];
          String(value??"").split(/\r?\n/).forEach(para=>{
            let line="";
            for(const word of para.trim().split(/\s+/).filter(Boolean)){
              if(line&&ctx.measureText(line+" "+word).width<=limit){line+=" "+word;continue;}
              if(line){out.push(line);line="";}
              for(const ch of Array.from(word)){
                if(line&&ctx.measureText(line+ch).width>limit){out.push(line);line="";}
                line+=ch;
              }
            }
            if(line)out.push(line);else if(!para.trim())out.push("");
          });
          return out;
        }
        function section(title,blocks){
          if(!blocks.length)return;
          let slide=null,y=1.47,page=0;
          function next(){slide=newSlide();page++;y=1.47;addGradientHeader(slide,1.15);slide.addText(title,{x:.45,y:.13,w:10.5,h:.47,fontSize:24,fontFace:"Arial",color:WHITE,bold:true,margin:0});slide.addText(`${periodeLabel(period)} | ${page>1?"Lanjutan "+page:"Hasil review auditor"}`,{x:.45,y:.69,w:10.4,h:.26,fontSize:12,color:GOLD,margin:0});addLogo(slide,11.3,.25);}
          for(const b of blocks){
            // Title, qualifiers, and body all wrap; a very long entry continues on another slide.
            const lines=wrapReview([b.title,b.status,b.body].filter(Boolean).join("\n"));
            // Geser blok yang masih muat utuh di halaman berikutnya.
            const kapasitas=Math.floor((bottom-1.47-.18)/lineH);
            if(slide && y>1.47 && Math.floor((bottom-y-.18)/lineH)<Math.min(kapasitas,lines.length)) next();
            let pos=0;
            while(pos<lines.length){
              if(!slide||Math.floor((bottom-y-.18)/lineH)<1)next();
              let count=Math.min(lines.length-pos,Math.floor((bottom-y-.18)/lineH));
              if(count<1){next();continue;}
              const h=count*lineH+.16;
              slide.addShape(pptx.ShapeType.rect,{x:.48,y:y-.03,w:12.36,h,fill:{color:"F5F3F9"},line:{color:"F5F3F9"}});
              slide.addShape(pptx.ShapeType.rect,{x:.48,y:y-.03,w:.06,h,fill:{color:GOLD},line:{color:GOLD}});
              lines.slice(pos,pos+count).forEach((line,i)=>{if(line)slide.addText(line,{x:left,y:y+i*lineH,w:width,h:lineH,fontSize:font,fontFace:"Arial",bold:pos+i===0&&!!b.title,color:pos+i===0&&b.title?PURPLE:"333333",margin:0,valign:"mid",wrap:false});});
              pos+=count;y+=h+.15;
              if(pos<lines.length)next();
            }
          }
        }
        const chosen=items=>items.filter(x=>reviewed.selected[x.id]).map(x=>({title:`${x.branch} — ${x.title}`,status:x.status,body:x.body}));
        section("TEMUAN SIGNIFIKAN PILIHAN AUDITOR",review.significant.filter(f=>reviewed.significantSelected[f.id]).map(f=>({title:`${f.branch} — ${f.title}`,status:f.cat,body:f.note||"Tidak ada catatan tambahan."})));
        section("ANALISIS TOKO & KEY AUDIT INSIGHTS",[...chosen(review.insights),...reviewed.custom.map(x=>({title:"Insight auditor",body:x.body}))]);
        section("EVALUASI PENGENDALIAN INTERNAL",chosen(review.controls));
        section("BEST PRACTICE / PRAKTIK KERJA POSITIF",chosen(review.practices));
        section("KESIMPULAN AUDIT KESELURUHAN",[{body:reviewed.conclusion}]);
        section("REKOMENDASI AUDIT",reviewed.actions.map(x=>({title:x.title,body:[x.body,x.priority!=="Belum ditentukan"&&`Prioritas: ${x.priority}`,reviewText(x.pic)&&`Divisi / PIC usulan: ${x.pic}`,reviewText(x.target)&&`Target usulan: ${x.target}`].filter(Boolean).join("\n")})));
        if(reviewed.format==="complete"){
          reportBase("Lampiran audit","Detail pemeriksaan dan dokumentasi pendukung · sumber data snapshot yang sama","LAMPIRAN");
          reportTable(review.lastAuditTable);
          reportTable({title:"Rincian KPI auditor",note:"Bobot, target dan capaian mengikuti template KPI yang berlaku pada periode tersebut.",headers:["Auditor","Indikator","Bobot","Target","Realisasi","Capaian","Hasil"],rows:review.kpi.flatMap(k=>k.detail.map(d=>[k.name,d.label,reportPct(d.weight),d.target,d.real,reportPct(d.achievement),reportPct(d.result)]))});
          section("LAMPIRAN | SELISIH BARANG",selectedBA.filter(valid).flatMap(ba=>[...ba.stock_opname_kat1||[],...ba.stock_opname_kat2||[]].filter(r=>r?.status==="Selisih").map(r=>({title:`${branches.find(b=>b.id===ba.branch_id)?.name||ba.branch_id} — ${r.nama||"Baris selisih"}`,body:[r.keterangan,(Array.isArray(r.barang)&&r.barang.length?r.barang:[r]).map(x=>[x.nama,x.kategori,x.qty!=null&&x.qty!==""?`Qty: ${x.qty}`:"",x.harga?`Harga: ${reportMoney(Number(x.harga))}`:""].filter(Boolean).join(" · ")).filter(Boolean).join("\n")].filter(Boolean).join("\n")}))));
          section("LAMPIRAN | TEMUAN AUDIT",rows.flatMap(r=>r.findings.map(f=>({title:`${r.branch.name} — ${f.text}`,status:f.cat,body:f.note||"Tidak ada catatan tambahan."}))));
          section("LAMPIRAN | RIWAYAT TEMUAN",review.comparisonRows.flatMap(r=>[...r.berulang.map(f=>({...f,label:`Berulang ×${f.streak}`})),...r.baru.map(f=>({...f,label:"Baru"})),...r.diperbaiki.map(f=>({...f,label:"Tidak ditemukan kembali"}))].map(f=>({title:`${r.branch.name} — ${f.text}`,status:f.label,body:`Pembanding ${r.prevPeriod||"—"} · ${f.note||""}`}))));
          section("LAMPIRAN | ANALISIS TOKO",branches.flatMap(b=>{const e=(analisisByBranch[b.id]||[]).find(e=>e.data?.dikonfirmasi===true);if(!e)return [];const d=normalizeAnalisis(e.data);return [{title:b.name,status:d.keyakinan==="fakta"?"Kesimpulan berstatus fakta":"Kesimpulan berstatus dugaan",body:["Fakta audit: "+d.fakta.filter(f=>f.kepastian!=="dugaan").map(f=>f.isi).join("; "),d.pola&&"Pola: "+d.pola,...d.hipotesis.map(h=>`${h.teks} · ${reviewLabel(STATUS_HIPOTESIS,h.status||"belum")} · ${h.bukti||""}`),d.kesimpulan&&"Kesimpulan: "+d.kesimpulan,...[d.rencana,...d.rencanaTambahan||[]].filter(Boolean).map(r=>[r.dipilih,r.pendamping,r.durasi,r.ukuran].filter(Boolean).join(" · ")),(d.belumDiketahui||[]).join("; ")].filter(Boolean).join("\n")}];}));
          section("LAMPIRAN | PENGENDALIAN & PRAKTIK KERJA",[...review.controls,...review.practices].filter(x=>!reviewed.selected[x.id]).map(x=>({title:`${x.branch} — ${x.title}`,status:x.status,body:x.body})));
          renderPhotos(photos.filter(f=>!reviewed.photoSelected[f.id]),"Lampiran dokumentasi");
        }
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
        s.addShape(pptx.ShapeType.ellipse, { x: 12.78, y: 6.95, w: 0.4, h: 0.4, fill: { color: PURPLE }, line: { color: GOLD, width: 1.25 } });
        s.addText(String(i + 1), { x: 12.78, y: 6.95, w: 0.4, h: 0.4, fontSize: 12.5, bold: true, color: WHITE, align: "center", valign: "middle", margin: 0 });
      });

      setProgress("Menyimpan file\u2026");
      await saveStablePptx(pptx, `Laporan Audit ${periodeLabel(period)}.pptx`);
      }; // end deferred export
      runExportRef.current.waktuDraf=pemulihanDipilih?.time;
      setReviewDraft(mulai);
      setReviewData(review);
    } catch (err) {
      setError("Gagal menyiapkan review: " + err.message);
    } finally {
      setGenerating(false);
      setProgress("");
    }
  }

  return (
    <div style={{ flex: 1 }}>
      <div style={{ background: "var(--surface)", padding: "18px 28px", borderBottom: "1px solid var(--border)" }}>
        <div className="display" style={{ fontSize: 20, fontWeight: 600 }}>Laporan Bulanan</div>
        <div style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>Pilih cakupan, tinjau hasil audit, lalu ekspor ke PowerPoint.</div>
      </div>

      <div style={{ padding: reviewData ? "10px 16px" : "16px", maxWidth: reviewData ? 1040 : 640, margin:"0 auto" }}>
        {reviewData && error && <div role="alert" style={{ background:"var(--danger-bg)",color:"var(--danger-text)",padding:12,borderRadius:8 }}>{error}</div>}
        {reviewData && done && <div role="status" style={{background:"var(--success-bg)",color:"var(--success-text)",padding:12,borderRadius:8}}>PPT selesai dibuat. Periksa unduhan di browser.</div>}
        {reviewData && generating && <div role="status" style={{color:"var(--text-secondary)"}}>{progress||"Memproses…"}</div>}
        {!reviewData && (
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 24 }}>
          <Tahapan aktif={1}/>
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
          <label style={{ display: "block", fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)", marginBottom: 6 }}>Periode Laporan</label>
          <div style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 8, padding: "4px 6px", width: "fit-content", marginBottom: 20 }}>
            <button className="btn-ghost" disabled={generating} onClick={() => changePeriod(-1)} style={{ padding: "6px 10px" }}>{"<"}</button>
            <div className="mono" style={{ fontWeight: 600, minWidth: 150, textAlign: "center", fontSize: 14 }}>{periodeLabel(period)}</div>
            <button className="btn-ghost" disabled={generating} onClick={() => changePeriod(1)} style={{ padding: "6px 10px" }}>{">"}</button>
          </div>

          <label style={{ display: "block", fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)", marginBottom: 6 }}>Cabang</label>
          <div style={{ marginBottom: 20 }}>
            <BranchMultiSelect
              branches={allBranches}
              selectedIds={selectedBranchIds}
              onChange={(ids) => {
                if(generating)return;
                clearReview();
                setSelectedBranchIds(ids);
                setShowPicker(false);
                setPendingMultiAudit([]);
                setMultiAuditChoices({});
                setDone(false);
              }}
            />
          </div>

          <OpsiLaporan value={opsi} disabled={generating} onChange={x=>setOpsi(v=>({...v,...x}))}/>
          {prefix&&<p style={gayaKecil}>Draf dapat disimpan di browser perangkat ini. Gunakan perangkat pribadi untuk menyimpan isi laporan.</p>}
          {error && <div style={{ background: "var(--danger-bg)", border: "1px solid rgba(248,113,113,0.35)", color: "var(--danger-text)", padding: "10px 14px", borderRadius: 8, fontSize: 13, marginBottom: 16 }}>{error}</div>}
          {done && !generating && <div style={{ background: "var(--success-bg)", border: "1px solid rgba(26,158,110,0.35)", color: "var(--success-text)", padding: "10px 14px", borderRadius: 8, fontSize: 13, marginBottom: 16 }}>&#10003; PPT selesai dibuat. Periksa unduhan di browser.</div>}

          {showPicker ? (
            <div>
              <div style={{ background: "var(--warning-bg, #fdf6e3)", border: "1px solid rgba(176,114,18,0.35)", color: "var(--warning-text, #b07212)", padding: "10px 14px", borderRadius: 8, fontSize: 13, marginBottom: 14 }}>
                Ada {pendingMultiAudit.length} pilihan audit ganda. Periksa tanggal yang digunakan untuk setiap cabang dan modul.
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
                        disabled={generating}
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
                <button className="btn-ghost" disabled={generating} onClick={() => {  setShowPicker(false); setPendingMultiAudit([]); }}>Batal</button>
                <button
                  className="btn"
                  style={{ flex: 1 }}
                  disabled={generating}
                  onClick={() => {
                    const filled = { ...multiAuditChoices };
                    pendingMultiAudit.forEach((p) => {
                      const key = `${p.branchId}|${p.moduleKey}`;
                      if (!p.options.some(o=>o.id===filled[key])) filled[key] = p.options[0]?.id;
                    });
                    setMultiAuditChoices(filled);
                    generate(filled);
                  }}
                >
                  {generating ? (progress || "Memuat…") : "Lanjutkan Review"}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button className="btn" disabled={generating} onClick={() => generate()} style={{ width: "100%" }}>
                {generating ? (progress || "Memproses\u2026") : "Muat Data Laporan"}
              </button>
              <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 10 }}>
                Pilih periode dan cabang. Jika tersedia beberapa audit, pilih audit yang digunakan. Hasilnya dapat ditinjau sebelum PPT dibuat.
              </div>
            </>
          )}
        </div>)}
      </div>
      {reviewData&&reviewDraft&&<MonthlyAuditReview review={reviewData} draft={reviewDraft} setDraft={ubahDraf} notice={notice} onSave={prefix?simpanLokal:null} onExport={exportReviewed} onBack={backToSelection} generating={generating} progress={progress}/>}
    </div>
  );
}
