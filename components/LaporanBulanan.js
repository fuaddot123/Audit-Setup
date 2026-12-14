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
    const {total}=calcKPI({coverage:k.realisasi_coverage,kepatuhan_sop:k.realisasi_kepatuhan_sop,temuan_berulang:k.realisasi_temuan_berulang,temuan_audit:k.realisasi_temuan_audit,ketepatan_laporan:k.realisasi_ketepatan_laporan},period);
    return {name,total,coverage:k.realisasi_coverage,temuan:k.realisasi_temuan_audit};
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
    push(insights,prefix+":summary",b.name,"Ringkasan wawancara",d.ringkasanWawancaraPpt,true,"Keterangan narasumber; bukan fakta otomatis");
    d.insightWawancara.filter(x=>x.laporan&&reviewText(x.ringkasan)).forEach((x,i)=>push(insights,prefix+":interview:"+i,b.name,"Insight wawancara",[x.ringkasan,x.dampak&&`Dampak yang disampaikan: ${x.dampak}`,x.rekomendasi&&`Usulan: ${x.rekomendasi}`,x.divisi&&`Divisi: ${x.divisi}`,x.pic&&`PIC usulan: ${x.pic}`,x.target&&`Target: ${x.target}`].filter(Boolean).join("\n"),true,x.validasi||"Disampaikan narasumber"));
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
  if(!reviewText(draft?.conclusion))return "Isi kesimpulan audit.";
  if(!draft.actions?.length||draft.actions.some(x=>!reviewText(x.title)||!reviewText(x.body)))return "Isi minimal satu rekomendasi dengan judul dan isi yang lengkap.";
  if(draft.custom?.some(x=>!reviewText(x.body)))return "Lengkapi atau hapus insight tambahan yang masih kosong.";
  if(!draft.confirmed)return "Konfirmasi bahwa isi laporan telah ditinjau.";
  return "";
}

function MonthlyAuditReview({review,draft,setDraft,onExport,onBack,generating,progress}) {
  const [tab,setTab]=useState("summary");
  const tabs=[["summary","Ringkasan Audit"],["patterns","Temuan & Pola"],["insights","Key Audit Insights"],["controls","Pengendalian & Best Practice"],["final","Kesimpulan & Rekomendasi"]];
  const update=fn=>setDraft(old=>({...fn(old),confirmed:false}));
  const panel={background:"var(--surface)",border:"1px solid var(--border)",borderRadius:14,padding:18,minWidth:0};
  const muted={fontSize:12,color:"var(--text-secondary)",lineHeight:1.55};
  const textArea={width:"100%",fontFamily:"inherit",lineHeight:1.6,resize:"vertical"};
  const selection=(items,empty)=>items.length?items.map(x=><label key={x.id} style={{...panel,padding:14,display:"flex",alignItems:"flex-start",gap:12,cursor:"pointer"}}><input type="checkbox" disabled={generating} checked={!!draft.selected[x.id]} onChange={e=>update(d=>({...d,selected:{...d.selected,[x.id]:e.target.checked}}))}/><span style={{flex:1,minWidth:0}}><strong>{x.branch} · {x.title}</strong>{x.status&&<div style={{...muted,marginTop:4,color:"var(--warning-text)"}}>{x.status}</div>}<div style={{fontSize:13,whiteSpace:"pre-wrap",overflowWrap:"anywhere",lineHeight:1.6,marginTop:8}}>{x.body}</div></span></label>):<div style={muted}>{empty}</div>;
  const table=(items,repeat)=>items.length?<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr>{["Temuan","Sumber","Jumlah cabang","Cabang",...(repeat?["Pengulangan tertinggi"]:[])].map(t=><th key={t} style={{textAlign:"left",padding:10,background:"var(--surface-alt)",borderBottom:"1px solid var(--border)"}}>{t}</th>)}</tr></thead><tbody>{items.map(x=><tr key={x.key}>{[x.text,x.source==="sop"?"SOP":"Inventaris",x.branches.length,x.branches.join(", "),...(repeat?[`${x.streak} audit`]:[])].map((v,i)=><td key={i} style={{padding:10,borderBottom:"1px solid var(--border)",verticalAlign:"top"}}>{v}</td>)}</tr>)}</tbody></table></div>:<p style={muted}>Tidak ada temuan teridentifikasi dari data yang tersedia.</p>;
  const newId=()=>typeof crypto!=="undefined"&&crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random()}`;
  return <section style={{padding:"0 24px 28px",maxWidth:1440}}><div style={panel}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:16,flexWrap:"wrap"}}><div><div className="display" style={{fontSize:25,fontWeight:600}}>Monthly Audit Review</div><p style={{...muted,margin:"6px 0"}}>{periodeLabel(review.period)} · {review.scope.length} cabang dipilih · Draf dalam sesi halaman ini</p></div><button className="btn-ghost" disabled={generating} onClick={onBack}>Kembali ke pilihan laporan</button></div>
    <div style={{...muted,margin:"12px 0",padding:10,borderRadius:8,background:"var(--surface-alt)"}}>Review menggunakan snapshot data yang sama dengan export PPT. Jika data sumber berubah, kembali dan muat ulang review. Belum tersimpan permanen. Cakupan SOP bukan pengganti realisasi KPI/visit.</div>
    <nav aria-label="Bagian review" style={{display:"flex",flexWrap:"wrap",gap:7,margin:"16px 0 20px"}}>{tabs.map(([id,name])=><button key={id} className={tab===id?"btn":"btn-ghost"} disabled={generating} onClick={()=>setTab(id)}>{name}</button>)}</nav>
    {tab==="summary"&&<><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(175px,1fr))",gap:10}}>{review.metrics.map(([l,v])=><div key={l} style={{...panel,background:"var(--surface-alt)",padding:14}}><div style={muted}>{l}</div><div style={{fontWeight:600,fontSize:17,marginTop:6}}>{v}</div></div>)}</div><h3>KPI tercatat</h3>{review.kpi.length?review.kpi.map((k,i)=><div key={i} style={{...panel,marginBottom:8}}><strong>{k.name}</strong><div style={muted}>KPI {reviewPct(k.total)} · Cakupan tercatat: {k.coverage??"—"} · Temuan tercatat: {k.temuan??"—"}. KPI mengikuti catatan auditor per periode, tidak disesuaikan ke filter cabang laporan.</div></div>):<p style={muted}>Belum ada data KPI periode ini.</p>}<details><summary style={{cursor:"pointer",marginTop:14}}>Cabang dalam cakupan ({review.scope.length})</summary><p style={muted}>{review.scope.join(", ")}</p></details><p style={muted}>Rata-rata indikator mengikuti laporan existing (cabang baru tidak masuk rata-rata jika dikecualikan di modul sumber). Data kosong tidak membuktikan tidak ada risiko.</p></>}
    {tab==="patterns"&&<><h3>Temuan dominan</h3><p style={muted}>Jumlah cabang dengan temuan SOP/Inventaris yang tercatat pada audit terpilih. Tidak dijumlahkan sebagai kerugian.</p>{table(review.findings,false)}<h3>Temuan berulang</h3><p style={muted}>{review.previous?`${review.notRepeated} dari ${review.previous} temuan sebelumnya tidak ditemukan kembali pada sumber yang dapat dibandingkan.`:"Belum tersedia temuan pembanding sebelumnya yang memadai."} Pengulangan dihitung dari audit yang dapat dibandingkan, bukan bulan kalender berturut-turut.</p>{table(review.patterns,true)}<details style={{marginTop:14}}><summary>Riwayat per cabang</summary>{review.comparisonRows.map(x=><div key={x.branch.id} style={{...panel,marginTop:8}}><strong>{x.branch.name}</strong><div style={muted}>Pembanding: {x.prevPeriod||"Belum ada"} · Berulang: {x.berulang.length} · Tidak ditemukan kembali: {x.diperbaiki.length}</div>{x.berulang.map((f,i)=><div key={i} style={{fontSize:13,marginTop:5}}>{f.text} · {f.streak} audit</div>)}</div>)}</details></>}
    {tab==="insights"&&<><p style={muted}>Pilih insight untuk slide manajemen. Ringkasan wawancara yang dipilih menggantikan bagian wawancara pada slide analisis cabang; jawaban mentah tidak diekspor. Fakta dan kesimpulan per cabang tetap ada dalam bagian Analisis Toko.</p><div style={{display:"grid",gap:9}}>{selection(review.insights,"Belum ada insight terkonfirmasi yang tersedia.")}</div><h3>Insight tambahan auditor</h3>{draft.custom.map(x=><div key={x.id} style={{...panel,marginBottom:8}}><textarea className="input" style={textArea} rows={3} value={x.body} disabled={generating} placeholder="Insight dan dasar buktinya" onChange={e=>update(d=>({...d,custom:d.custom.map(y=>y.id===x.id?{...y,body:e.target.value}:y)}))}/><button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,custom:d.custom.filter(y=>y.id!==x.id)}))}>Hapus</button></div>)}<button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,custom:[...d.custom,{id:newId(),body:""}]}))}>+ Tambah insight</button></>}
    {tab==="controls"&&<><h3>Evaluasi Pengendalian Internal</h3><p style={muted}>Diambil dari analisis cabang terkonfirmasi terbaru. Pilih hasil yang layak dilaporkan; status belum diuji tetap ditampilkan sebagai belum diuji.</p><div style={{display:"grid",gap:9}}>{selection(review.controls,"Belum ada evaluasi pengendalian lengkap pada analisis terkonfirmasi.")}</div><h3>Best Practice</h3><p style={muted}>Hanya praktik tervalidasi pada lingkup uji yang dipilih otomatis. Indikasi awal boleh ditinjau tetapi tidak dianggap terbukti.</p><div style={{display:"grid",gap:9}}>{selection(review.practices,"Belum ada praktik kerja lengkap pada analisis terkonfirmasi.")}</div></>}
    {tab==="final"&&<><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}><h3>Kesimpulan audit</h3><button className="btn-ghost" disabled={generating} onClick={()=>{if(window.confirm("Kembalikan kesimpulan dan rekomendasi ke draf otomatis?"))update(d=>({...d,conclusion:review.initial.conclusion,actions:review.initial.actions}));}}>Kembalikan draf otomatis</button></div><textarea className="input" style={textArea} rows={9} value={draft.conclusion} disabled={generating} onChange={e=>update(d=>({...d,conclusion:e.target.value}))}/><h3>Rekomendasi audit</h3>{draft.actions.map((x,i)=><div key={x.id} style={{...panel,marginBottom:10}}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}><strong>Rekomendasi {i+1}</strong><button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,actions:d.actions.filter(y=>y.id!==x.id)}))}>Hapus</button></div><div style={{display:"grid",gap:9,marginTop:9}}>{[["title","Judul"],["body","Usulan perbaikan"],["pic","Divisi / PIC usulan"],["target","Target perbaikan (opsional)"]].map(([key,label])=><label key={key} style={muted}>{label}{key==="body"?<textarea className="input" style={textArea} rows={3} value={x[key]} disabled={generating} onChange={e=>update(d=>({...d,actions:d.actions.map(y=>y.id===x.id?{...y,[key]:e.target.value}:y)}))}/>:<input className="input" value={x[key]} disabled={generating} onChange={e=>update(d=>({...d,actions:d.actions.map(y=>y.id===x.id?{...y,[key]:e.target.value}:y)}))}/>}</label>)}<label style={muted}>Prioritas<select className="input" value={x.priority} disabled={generating} onChange={e=>update(d=>({...d,actions:d.actions.map(y=>y.id===x.id?{...y,priority:e.target.value}:y)}))}>{["Belum ditentukan","Tinggi","Sedang","Rendah"].map(v=><option key={v}>{v}</option>)}</select></label></div></div>)}<button className="btn-ghost" disabled={generating} onClick={()=>update(d=>({...d,actions:[...d.actions,{id:newId(),title:"",body:"",pic:"",target:"",priority:"Belum ditentukan"}]}))}>+ Tambah rekomendasi</button><div style={{...panel,marginTop:20,background:"var(--surface-alt)"}}><h3 style={{marginTop:0}}>Ringkasan pilihan laporan</h3><p style={muted}>{review.insights.filter(x=>draft.selected[x.id]).length+draft.custom.length} insight · {review.controls.filter(x=>draft.selected[x.id]).length} evaluasi pengendalian · {review.practices.filter(x=>draft.selected[x.id]).length} praktik kerja · {draft.actions.length} rekomendasi.</p><details><summary style={{cursor:"pointer",fontSize:13,marginBottom:10}}>Pratinjau insight dan pengendalian yang dipilih</summary>{[...review.insights,...review.controls,...review.practices].filter(x=>draft.selected[x.id]).map(x=><div key={x.id} style={{fontSize:13,lineHeight:1.5,margin:"10px 0",whiteSpace:"pre-wrap"}}><strong>{x.branch} · {x.title}</strong>{x.status&&<div style={muted}>{x.status}</div>}<div>{x.body}</div></div>)}{draft.custom.map(x=><div key={x.id} style={{fontSize:13,whiteSpace:"pre-wrap",margin:"10px 0"}}><strong>Insight auditor</strong><div>{x.body}</div></div>)}</details><label style={{display:"flex",gap:10,alignItems:"flex-start",fontSize:13,lineHeight:1.5,marginTop:12}}><input type="checkbox" disabled={generating} checked={draft.confirmed} onChange={e=>setDraft(d=>({...d,confirmed:e.target.checked}))}/>Saya telah meninjau cakupan, insight, kesimpulan, rekomendasi, dan informasi yang boleh dimasukkan ke laporan manajemen.</label><p style={muted}>{monthlyReviewErrors(draft)||"Review siap diekspor."}</p><button className="btn" disabled={generating||!!monthlyReviewErrors(draft)} onClick={onExport}>{generating?(progress||"Memproses…"):"Finalisasi & Export PPT"}</button></div></>}
    {tab!=="final"&&<div style={{display:"flex",justifyContent:"flex-end",marginTop:18}}><button className="btn" disabled={generating} onClick={()=>setTab(tabs[tabs.findIndex(t=>t[0]===tab)+1][0])}>Lanjutkan review →</button></div>}
  </div></section>;
}


export default function LaporanBulanan({ profile }) {
  // Remount on a change of effective account/role; no review draft crosses account boundaries.
  return <LaporanBulananWorkspace key={`${profile?.id||""}|${profile?.role||""}|${profile?.roleAsli||""}|${!!profile?.liatSebagai}`} profile={profile}/>;
}

function LaporanBulananWorkspace({ profile }) {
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
  function clearReview() { runExportRef.current=null; setReviewData(null); setReviewDraft(null); setDone(false); }
  function backToSelection() {
    if(generating)return;
    if(reviewData&&!window.confirm("Kembali ke pilihan laporan? Perubahan draf review dalam sesi ini akan dilepas."))return;
    clearReview(); setError(null);
  }
  async function exportReviewed() {
    if(generating||!runExportRef.current||!reviewDraft)return;
    const invalid=monthlyReviewErrors(reviewDraft);
    if(invalid){setError(invalid);return;}
    setGenerating(true);setDone(false);setError(null);
    try { await runExportRef.current(reviewDraft); setDone(true); }
    catch(err){setError("Gagal membuat laporan: "+err.message);}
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

  async function generate(choicesOverride) {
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
          const valid = Object.values(byBranch).filter((r) => r.data && !r.data.tidak_visit && !r.data.cabang_baru && r.data[valueKey] != null && r.data[valueKey] !== "" && Number.isFinite(Number(r.data[valueKey])));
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

      const review = buildMonthlyReview({period, branches, allBr, rows, analisisByBranch, sopHist:sopHistRes.data, invHist:invHistRes.data, baRows:beCurRes.data, kpiRows:kpiRes.data, profiles:profRes.data, kepatuhanAvg, kesNow});
      // Export retains the prepared data and the audit choices; it never re-queries during finalization.
      runExportRef.current = async (reviewed) => {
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
        const left=x+0.48,right=x+w-0.30,top=y+0.23,bottom=y+h-0.43;
        const px=i=>left+(right-left)*i/5;
        const min=values.length?Math.min(...values):0,max=values.length?Math.max(...values):1;
        const pad=Math.max((max-min)*0.25,decimals?0.05:2);
        const lo=Math.min(min,Math.max(0,min-pad)),hi=Math.max(lo+pad,max+pad);
        const py=v=>bottom-(v-lo)/(hi-lo)*(bottom-top);
        for(let j=0;j<3;j++){const v=lo+(hi-lo)*j/2, yy=py(v);line(left,yy,right,yy,"E4DFF2",0.6);text(fmt(v),x+0.01,yy-0.075,0.45,0.15,6.5,"77738A");}
        trendPeriods.forEach((p,i)=>text(shortMonth(p),px(i)-0.32,bottom+0.05,0.64,0.18,7.5,"666177"));
        data.forEach((q,k)=>{
          const color=colors[k];
          q.values.forEach((v,i)=>{if(v===null)return;if(i>0&&q.values[i-1]!==null)line(px(i-1),py(q.values[i-1]),px(i),py(v),color,1.8);});
          q.values.forEach((v,i)=>{if(v===null)return;const xx=px(i),yy=py(v);s.addShape(pptx.ShapeType.ellipse,{x:xx-0.035,y:yy-0.035,w:0.07,h:0.07,fill:{color},line:{color:"FFFFFF",width:0.8}});const other=data[1-k]?.values[i];const close=other!=null&&Math.abs(py(other)-yy)<0.22;const below=close&&k===1;text(fmt(v),xx-0.33,below?yy+0.04:yy-0.19,0.66,0.16,7.5,color,true);});
        });
        const missing=trendPeriods.some((_,i)=>data.some(q=>q.values[i]===null));
        
        if(data.length>1){text("● "+data[0].name,x+0.15,y+h-0.17,w*0.24,0.15,7,colors[0]);text("● "+data[1].name,x+w*0.26,y+h-0.17,w*0.27,0.15,7,colors[1]);}
        if(missing)text(values.length?"Kosong = belum ada data":"Belum ada data",x+w*0.54,y+h-0.17,w*0.44,0.15,7,"77738A");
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
          { icon: "\u{1F45B}", text: "Menilai pengelolaan kas kecil" },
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
          s.addTable([kesTh].concat(kesTableRows(detailKey)), { x: 0.35, y: 1.15, w: 12.6, colW: [0.6, 3.2, 1.7, 1.4, 1.5, 2.1, 2.1], border: { type: "solid", color: "E5E5E5", pt: 0.5 }, autoPage: false, margin: [2, 4, 2, 4] });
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
            { icon: "\u{1F4C8}", c: PURPLE, l: "PERUBAHAN", val: `${delta >= 0 ? "+" : ""}${delta}`, sub: "poin, data tersedia" },
          ];
          const colStep = 0.88;
          stats.forEach((st, i) => {
            const sx = cardX + 3.05 + i * colStep;
            s.addShape(pptx.ShapeType.ellipse, { x: sx, y: 5.42, w: 0.38, h: 0.38, fill: { color: "FBFAFF" }, line: { color: st.c, width: 1.25 } });
            s.addText(st.icon, { x: sx, y: 5.42, w: 0.38, h: 0.38, fontSize: 11, align: "center", valign: "middle", margin: 0 });
            s.addText(st.l, { x: sx - 0.1, y: 5.84, w: colStep, h: 0.2, fontSize: 6.5, bold: true, color: st.c, margin: 0 });
            s.addText(st.val, { x: sx - 0.1, y: 6.02, w: colStep, h: 0.4, fontSize: 14, bold: true, color: PURPLE, margin: 0 });
            s.addText(st.sub, { x: sx - 0.1, y: 6.44, w: colStep, h: 0.22, fontSize: 6.5, color: "999999", margin: 0 });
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
          const tblBorder = { type: "solid", color: "E5E5E5", pt: 0.5 };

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
          s.addTable([svcTh].concat(svcTableRows(detailKey)), { x: 0.35, y: 1.15, w: 12.6, colW: [0.6, 4.0, 2.6, 2.6, 2.8], border: { type: "solid", color: "E5E5E5", pt: 0.5 }, autoPage: false, margin: [2, 4, 2, 4] });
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
            { icon: "\u{1F4C8}", c: PURPLE, l: "PERUBAHAN", val: `${delta >= 0 ? "+" : ""}${delta.toFixed(2)}`, sub: "poin, data tersedia" },
          ];
          const colStep = 0.88;
          stats.forEach((st, i) => {
            const sx = cardX + 3.05 + i * colStep;
            s.addShape(pptx.ShapeType.ellipse, { x: sx, y: 5.42, w: 0.38, h: 0.38, fill: { color: "FBFAFF" }, line: { color: st.c, width: 1.25 } });
            s.addText(st.icon, { x: sx, y: 5.42, w: 0.38, h: 0.38, fontSize: 11, align: "center", valign: "middle", margin: 0 });
            s.addText(st.l, { x: sx - 0.1, y: 5.84, w: colStep, h: 0.2, fontSize: 6.5, bold: true, color: st.c, margin: 0 });
            s.addText(st.val, { x: sx - 0.1, y: 6.02, w: colStep, h: 0.4, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
            s.addText(st.sub, { x: sx - 0.1, y: 6.44, w: colStep, h: 0.22, fontSize: 6.5, color: "999999", margin: 0 });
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

      // ── 6. Audit Kas Kecil ──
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
          s.addText("AUDIT KAS KECIL CABANG", { x: 0.35, y: 0.08, w: 8.5, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
          s.addText(`${labelBulan} \u2014 ${periodLbl}`, { x: 0.35, y: 0.5, w: 8.5, h: 0.3, fontSize: 13, bold: true, color: GOLD, margin: 0 });
          addLogo(s, 11.3, 0.18);
          s.addTable([keuTh].concat(keuTableRows(detailKey)), { x: 0.35, y: 1.15, w: 12.6, colW: [0.55, 2.7, 2.15, 2.15, 2.15, 1.5, 1.4], border: { type: "solid", color: "E5E5E5", pt: 0.5 }, autoPage: false, margin: [2, 4, 2, 4] });
        }
        keuTableSlide("BULAN LALU", periodeLabel(prevPeriod), "keuPrevDetail");
        keuTableSlide("BULAN INI", periodeLabel(period), "keuCurDetail");

        const s = newSlide();
        addGradientHeader(s, 0.85);
        s.addText("AUDIT KAS KECIL CABANG \u2014 RINGKASAN", { x: 0.35, y: 0.08, w: 9, h: 0.42, fontSize: 20, bold: true, color: WHITE, margin: 0 });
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
        s.addText("TREN POSISI KAS KECIL 6 BULAN", { x: cardX + 0.2, y: 2.82, w: 3.2, h: 0.3, fontSize: 11.5, bold: true, color: PURPLE, margin: 0 });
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
            { icon: "\u{1F4C8}", c: PURPLE, l: "PERUBAHAN", val: `${delta >= 0 ? "+" : ""}${delta}`, sub: "poin, data tersedia" },
          ];
          const colStep = 0.88;
          stats.forEach((st, i) => {
            const sx = cardX + 3.05 + i * colStep;
            s.addShape(pptx.ShapeType.ellipse, { x: sx, y: 5.42, w: 0.38, h: 0.38, fill: { color: "FBFAFF" }, line: { color: st.c, width: 1.25 } });
            s.addText(st.icon, { x: sx, y: 5.42, w: 0.38, h: 0.38, fontSize: 11, align: "center", valign: "middle", margin: 0 });
            s.addText(st.l, { x: sx - 0.1, y: 5.84, w: colStep, h: 0.2, fontSize: 6.5, bold: true, color: st.c, margin: 0 });
            s.addText(st.val, { x: sx - 0.1, y: 6.02, w: colStep, h: 0.4, fontSize: 14, bold: true, color: PURPLE, margin: 0 });
            s.addText(st.sub, { x: sx - 0.1, y: 6.44, w: colStep, h: 0.22, fontSize: 6.5, color: "999999", margin: 0 });
          });
        }

        s.addShape(pptx.ShapeType.roundRect, { x: cardX2, y: 1.15, w: cardW2, h: 6.0, rectRadius: 0.08, fill: { color: "F7F6FB" }, line: { color: "E4DFF2", width: 0.75 } });
        s.addText("KETERANGAN INDIKATOR", { x: cardX2 + 0.2, y: 1.3, w: 5, h: 0.3, fontSize: 13, bold: true, color: PURPLE, margin: 0 });
        const keuLegendItems = [
          { c: GREEN, icon: "\u{1F6E1}\u{FE0F}", l: "Terkendali / Efisien", r: `\u2264${keuSettings.efisien}%`, d: "Posisi kas kecil aman" },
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
          s.addTable([kepTh].concat(kepTableRows(detailKey)), { x: 0.35, y: 1.15, w: 12.6, colW: [0.55, 3.4, 1.35, 1.35, 1.35, 1.2, 1.35, 2.05], border: { type: "solid", color: "E5E5E5", pt: 0.5 }, autoPage: false, margin: [2, 4, 2, 4] });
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
            { icon: "\u{1F4C8}", c: PURPLE, l: "PERUBAHAN", val: `${delta >= 0 ? "+" : ""}${delta}`, sub: "poin, data tersedia" },
          ];
          const colStep = 0.88;
          stats.forEach((st, i) => {
            const sx = cardX + 3.05 + i * colStep;
            s.addShape(pptx.ShapeType.ellipse, { x: sx, y: 5.42, w: 0.38, h: 0.38, fill: { color: "FBFAFF" }, line: { color: st.c, width: 1.25 } });
            s.addText(st.icon, { x: sx, y: 5.42, w: 0.38, h: 0.38, fontSize: 11, align: "center", valign: "middle", margin: 0 });
            s.addText(st.l, { x: sx - 0.1, y: 5.84, w: colStep, h: 0.2, fontSize: 6.5, bold: true, color: st.c, margin: 0 });
            s.addText(st.val, { x: sx - 0.1, y: 6.02, w: colStep, h: 0.4, fontSize: 14, bold: true, color: PURPLE, margin: 0 });
            s.addText(st.sub, { x: sx - 0.1, y: 6.44, w: colStep, h: 0.22, fontSize: 6.5, color: "999999", margin: 0 });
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
          const tblBorder = { type: "solid", color: "E5E5E5", pt: 0.5 };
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
              try { s.addImage({ data: media.url, x: cx, y: cy, w: cellW, h: cellH, sizing: { type: "contain", w: cellW, h: cellH } }); } catch (e) { /* skip broken image */ }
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
                    try { s.addImage({ data: media.url, x, y: mediaY, w: colW, h: mediaH, sizing: { type: "contain", w: colW, h: mediaH } }); } catch (e) { /* skip broken image */ }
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
                      try { s.addImage({ data: media.url, x: cx, y: cy, w: cellW, h: cellH, sizing: { type: "contain", w: cellW, h: cellH } }); } catch (e) { /* skip broken image */ }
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
          s.addTable([th].concat(body), { x: 0.5, y: 1.95, w: 12.33, colW: [0.7, 4.8, 1.2, 1.3, 1.4, 1.9, 1.03], border: { type: "solid", color: "E5E5E5", pt: 0.5 }, autoPage: false, margin: [4, 5, 4, 5] });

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

      // ── Analisis Toko: analisis lengkap (1 cabang per slide) ──
      {
        const summaries = branches.map(branch => {
          const entries = analisisByBranch[branch.id] || [];
          const confirmed = entries.filter(r => r.data?.dikonfirmasi === true);
          return { branch, entries, confirmed };
        });
        const active = summaries.filter(x => x.confirmed.length);
        const clean = v => String(v ?? "").replace(/\s+/g, " ").trim();
        const short = (v, n) => { const t = clean(v); if (!t) return "Belum dicatat"; if (t.length <= n) return t; const cut = t.slice(0,n-1); return (cut.lastIndexOf(" ") > n*0.65 ? cut.slice(0,cut.lastIndexOf(" ")) : cut) + "…"; };
        const rect = (s,x,y,w,h,fill,line=fill) => s.addShape(pptx.ShapeType.rect,{x,y,w,h,fill:{color:fill},line:{color:line,width:0.6}});
        const txt = (s,t,x,y,w,h,size,color=PURPLE,bold=false) => s.addText(t,{x,y,w,h,fontSize:size,color,bold,margin:0, valign:"top",breakLine:false});
        const base = (tag,title,sub) => { const s = newSlide(); rect(s,0,0.59,13.33,6.91,"F5F3F9"); addHeader(s,tag); txt(s,title,0.45,0.82,12.4,0.45,25,PURPLE,true); txt(s,sub,0.45,1.32,12.4,0.35,11,GREY); return s; };
        for(let offset=0;offset<summaries.length;offset+=15){
          const s=base("ANALISIS TOKO | COVERAGE","Ringkasan Eksekutif Analisis Toko","Cakupan analisis terkonfirmasi; bukan penilaian risiko cabang.");
          const metrics=[["Cabang dipilih",summaries.length,PURPLE],["Terkonfirmasi",active.length,GREEN],["Hanya draft",summaries.filter(x=>x.entries.length&&!x.confirmed.length).length,AMBER],["Belum ada",summaries.filter(x=>!x.entries.length).length,GREY]];
          metrics.forEach(([label,n,c],i)=>{const x=0.45+i*3.13;rect(s,x,1.8,2.98,0.95,WHITE,"E1DDEA");txt(s,String(n),x+0.15,1.92,2.7,0.43,26,c,true);txt(s,label,x+0.15,2.42,2.7,0.25,11,GREY);});
          summaries.slice(offset,offset+15).forEach((v,i)=>{const x=0.45+Math.floor(i/5)*4.17,y=3.0+(i%5)*0.77;rect(s,x,y,4.02,0.67,WHITE,"E1DDEA");txt(s,short(v.branch.name,38),x+0.12,y+0.08,3.78,0.25,13,PURPLE,true);txt(s,v.confirmed.length?`${v.confirmed.length} final · ${v.entries.length-v.confirmed.length} draft`:v.entries.length?"Hanya draft":"Belum ada analisis",x+0.12,y+0.37,3.78,0.23,10,v.confirmed.length?GREEN:v.entries.length?AMBER:GREY);});
        }
        // V3.3: wrap explicitly, measure conservatively, paginate before drawing.
        const fontSize = 13, lineH = 0.25, sectionH = 0.29, gap = 0.10;
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.font = `${fontSize * 96 / 72}px Arial`;
        function wrap(value, width) {
          const max = width * 96 * 0.88;
          const lines = []; let line = "";
          for (const word of clean(value).split(" ").filter(Boolean)) {
            if (line && ctx.measureText(line + " " + word).width <= max) { line += " " + word; continue; }
            if (line) { lines.push(line); line = ""; }
            for (const ch of Array.from(word)) {
              if (line && ctx.measureText(line + ch).width > max) { lines.push(line); line = ""; }
              line += ch;
            }
          }
          if (line) lines.push(line);
          return lines;
        }
        const cards = active.map(v => {
          const d = normalizeAnalisis(v.confirmed[0].data);
          const facts = d.fakta.filter(f => f?.kepastian !== "dugaan" && clean(f?.isi));
          const chosen = d.versiWorkspace >= 3 ? facts.filter(f => f.ppt) : facts.filter(f => f.menonjol);
          const actions = [d.rencana, ...(d.rencanaTambahan || [])].map(r => [r.dipilih, r.pendamping && `PIC: ${r.pendamping}`, r.durasi && `Target evaluasi: ${r.durasi} minggu`, r.ukuran && `Indikator: ${r.ukuran}`].filter(Boolean).join(" · ")).filter(Boolean);
          const narrative = clean(d.kesimpulan || d.pptRingkas);
          const labels = Object.fromEntries(STATUS_HIPOTESIS);
          const hypotheses = d.hipotesis.filter(h => clean(h.teks));
          const initial = d.fakta.filter(f => f.kepastian === "dugaan" && clean(f.isi) && (d.versiWorkspace >= 3 ? f.ppt : f.menonjol));
          const unique = values => [...new Set(values.map(clean).filter(Boolean))].join(" · ");
          return {...v, d, fields: [
            ["FAKTA AUDIT", unique(chosen.map(f=>f.isi)), GREEN],
            ["POLA TEMUAN", d.pola, PURPLE],
            ["DUGAAN AWAL", unique([...initial.map(f=>f.isi), ...hypotheses.map(h=>h.teks)]), AMBER],
            ["HASIL UJI DUGAAN", hypotheses.map(h=>`${clean(h.teks)} — ${labels[h.status || "belum"] || h.status || "Belum diuji"}${clean(h.bukti) ? `; bukti: ${clean(h.bukti)}` : ""}`).join(" · "), AMBER],
            ["KESIMPULAN AUDITOR", narrative, PURPLE],
            ["REKOMENDASI PRIORITAS", [...new Set(actions)].join(" · "), PURPLE],
            ["ESKALASI MANAJEMEN", d.eskalasi ? d.diminta : "", AMBER],
            ["KETERBATASAN ANALISIS", (d.belumDiketahui || []).join(" · "), GREY]
          ].filter(([,value]) => clean(value))};
        });
        function paginate(card, w) {
          const pages = []; let blocks = [], used = 0;
          const budget = 4.12;
          const flush = () => { if (blocks.length) pages.push(blocks); blocks = []; used = 0; };
          for (const [label,value,color] of card.fields) {
            const lines = wrap(value,w-0.55); let offset = 0;
            while (offset < lines.length) {
              let count = Math.floor((budget-used-sectionH-gap+1e-6)/lineH);
              if (count < 1) { flush(); continue; }
              count = Math.min(count,lines.length-offset);
              blocks.push({label: label+(offset ? " (LANJUTAN)" : ""),color,lines:lines.slice(offset,offset+count)});
              used += sectionH+count*lineH+gap; offset += count;
              if (offset < lines.length) flush();
            }
          }
          flush(); return pages.length ? pages : [[]];
        }
        const queue = [];
        for (const card of cards) {
          const full = paginate(card,12.39);
          full.forEach((blocks,i)=>queue.push([{card,blocks,w:12.39,part:i+1,total:full.length}]));
        }
        queue.forEach((items,i)=>{
          const s=base("ANALISIS TOKO | EXECUTIVE DIGEST","Analisis & Tindak Lanjut",`Bagian ${i+1}/${queue.length} · Catatan final terbaru per cabang · Detail lengkap di KLA Radar`);
          items.forEach(({card:v,blocks,w,part,total},j)=>{
            const x=0.45+j*6.27,d=v.d;
            rect(s,x,1.8,w,5.28,WHITE,"E1DDEA"); rect(s,x,1.8,w,0.72,PURPLE);
            txt(s,v.branch.name,x+0.16,1.91,w-0.32,0.34,20,WHITE,true);
            txt(s,`${d.keyakinan==="fakta"?"Kesimpulan berstatus fakta":"Kesimpulan berstatus dugaan"}${total>1?` · ${part}/${total}`:""}`,x+0.16,2.27,w-0.32,0.2,10,GOLD);
            let y=2.66;
            for (const block of blocks) {
              const h=sectionH+block.lines.length*lineH;
              rect(s,x+0.15,y,0.045,h,block.color);
              txt(s,block.label,x+0.28,y,w-0.55,0.25,11,block.color,true);
              block.lines.forEach((line,k)=>s.addText(line,{x:x+0.28,y:y+sectionH+k*lineH,w:w-0.55,h:lineH,fontSize,fontFace:"Arial",color:"333333",margin:0,valign:"mid",wrap:false}));
              y+=h+gap;
            }
          });
        });
      }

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
        section("KEY AUDIT INSIGHTS",[...chosen(review.insights),...reviewed.custom.map(x=>({title:"Insight auditor",body:x.body}))]);
        section("EVALUASI PENGENDALIAN INTERNAL",chosen(review.controls));
        section("BEST PRACTICE / PRAKTIK KERJA POSITIF",chosen(review.practices));
        section("KESIMPULAN AUDIT KESELURUHAN",[{body:reviewed.conclusion}]);
        section("REKOMENDASI AUDIT",reviewed.actions.map(x=>({title:x.title,body:[x.body,x.priority!=="Belum ditentukan"&&`Prioritas: ${x.priority}`,reviewText(x.pic)&&`Divisi / PIC usulan: ${x.pic}`,reviewText(x.target)&&`Target usulan: ${x.target}`].filter(Boolean).join("\n")})));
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
      setReviewDraft(review.initial);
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
        <div style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>Review hasil audit, konfirmasi kesimpulan, dan export laporan PPT</div>
      </div>

      <div style={{ padding: 24, maxWidth: reviewData ? 1440 : 560 }}>
        {reviewData && error && <div role="alert" style={{ background:"var(--danger-bg)",color:"var(--danger-text)",padding:12,borderRadius:8 }}>{error}</div>}
        {reviewData && done && <div role="status" style={{background:"var(--success-bg)",color:"var(--success-text)",padding:12,borderRadius:8}}>Laporan berhasil dibuat & didownload.</div>}
        {reviewData && generating && <div role="status" style={{color:"var(--text-secondary)"}}>{progress||"Memproses…"}</div>}
        {!reviewData && (
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 24 }}>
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
                  Lanjutkan Review
                </button>
              </div>
            </div>
          ) : (
            <>
              <button className="btn" disabled={generating} onClick={() => generate()} style={{ width: "100%" }}>
                {generating ? (progress || "Memproses\u2026") : "Review Laporan Bulanan"}
              </button>
              <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 10 }}>
                Pilih periode dan cabang. Jika tersedia beberapa audit, pilih audit yang digunakan. Hasilnya dapat ditinjau sebelum PPT dibuat.
              </div>
            </>
          )}
        </div>)}
      </div>
      {reviewData&&reviewDraft&&<MonthlyAuditReview review={reviewData} draft={reviewDraft} setDraft={setReviewDraft} onExport={exportReviewed} onBack={backToSelection} generating={generating} progress={progress}/>}
    </div>
  );
}
