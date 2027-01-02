// Rumus skor audit per cabang. Dipindah apa adanya dari components/DashboardAudit.js supaya
// layar Dashboard Audit dan API baca (/api/v1/audit-cabang) memakai SATU rumus.
import { CATS, calcWeightedFromRecord, isCriticalItem } from "./sopConfig.js";
import { SERVICE_THRESHOLDS, LAPTOP_THRESHOLDS } from "./stokConfig.js";

export const BOBOT = { sop: 0.3, kesehatan: 0.3, service: 0.2, keuangan: 0.2 };

// Skor Audit Kas Kecil — dulu (SALAH) pakai formula "makin dikit kepake makin bagus", padahal
// kas kecil emang wajar banyak kepake buat operasional. Sekarang ngikutin tingkatan status ASLI
// dari `computeStatus()` di AuditKeuangan.js (dibanding ke ambang batas dinamis dari
// `settings_keuangan`, bukan bikin formula sendiri): Terkendali/Efisien = bagus, Monitoring =
// perlu dipantau, Tindak Lanjut/saldo minus = butuh perhatian.
export function keuanganScoreOf(entry, settings) {
  if (!entry) return null;
  const sb = parseFloat(entry.saldo_sebelumnya) || 0;
  const sm = parseFloat(entry.saldo_masuk) || 0;
  const pk = parseFloat(entry.pengeluaran) || 0;
  const total = sb + sm;
  const hasManualSisa = entry.sisa_saldo !== undefined && entry.sisa_saldo !== null && entry.sisa_saldo !== "";
  const sisa = hasManualSisa ? (parseFloat(entry.sisa_saldo) || 0) : total - pk;
  if (sisa < 0) {
    // Minus proporsional sama gede-nya defisit dibanding total kas yang harusnya ada — minus
    // dikit ~25%, minus parah turun ke 0. Bukan angka flat lagi kayak sebelumnya.
    const defisitRatio = total > 0 ? Math.min(1, Math.abs(sisa) / total) : 1;
    return Math.max(0, 25 - defisitRatio * 25);
  }
  const posisi = total > 0 ? pk / total : 0;
  if (posisi * 100 <= settings.terkendali) return 100;
  if (posisi * 100 <= settings.efisien) return 90;
  if (posisi * 100 <= settings.monitoring) return 65;
  return 35;
}

// "Saldo masuk melebihi limit" — SENGAJA nggak ngaruh ke skor (bisa aja bukan salah cabangnya,
// misal HO kirim lebih buat kebutuhan mendadak). Cuma penanda visual di tabel.
export function keuanganOverLimit(entry) {
  if (!entry) return false;
  const sm = parseFloat(entry.saldo_masuk) || 0;
  const lim = parseFloat(entry.limit_kas) || 0;
  return lim > 0 && sm > lim;
}

// Skor Service Ratio — BERJENJANG (bukan lagi 3 tier 100/70/40 yang bikin hampir semua cabang
// "Terkendali" nempel di 100). Ratio KECIL itu BAGUS (dikit yang perlu diservis), jadi skor turun
// mulus mengikuti ratio, memakai batas dari stokConfig (bukan angka yang ditulis ulang di sini):
//   0 .. batas Terkendali          : 100 -> 90
//   batas Terkendali .. Monitoring : 90  -> 70
//   di atas batas Monitoring       : 70  -> 40 (turun habis di 2x batas Monitoring, lantai 40)
// Skala 100/90/70/40 ini ASUMSI (bukan definisi resmi modul) — perlu disetujui pimpinan.
// Laptop & Aksesoris punya batas BEDA (Laptop barang lebih kompleks), jadi dihitung sendiri-sendiri.
function skorBerjenjang(ratio, terkendali, monitoring) {
  const r = Number(ratio);
  if (!Number.isFinite(r) || r < 0) return null;
  if (r <= terkendali) return terkendali > 0 ? 100 - 10 * (r / terkendali) : 100;
  if (r <= monitoring) return 90 - 20 * ((r - terkendali) / (monitoring - terkendali));
  return Math.max(40, 70 - 30 * ((r - monitoring) / monitoring));
}
function tierScoreOfAksesoris(ratio) {
  return skorBerjenjang(ratio, SERVICE_THRESHOLDS.terkendali, SERVICE_THRESHOLDS.monitoring);
}
function tierScoreOfLaptop(ratio) {
  return skorBerjenjang(ratio, LAPTOP_THRESHOLDS.terkendali, LAPTOP_THRESHOLDS.monitoring);
}
// Data BARU (udah dipisah Laptop/Aksesoris): klasifikasi skor MASING-MASING dulu (Laptop &
// Aksesoris kena tier sendiri-sendiri, threshold beda), BARU dirata-ratain skornya — bukan
// rata-ratain ratio mentahnya dulu baru diklasifikasi 1x (itu bisa nutupin kalau salah satu
// kategori jelek tapi yang lain bagus, mirip kasus "rata-rata nutupin masalah" yang udah dibahas).
// Data LAMA (pre-split, cuma punya `ratio` gabungan): fallback ke threshold Aksesoris (yang
// lama emang dikalibrasi buat ratio gabungan itu).
export function serviceScoreOf(rec) {
  const d = rec?.data;
  if (!d) return null;
  if (d.ratio_laptop != null || d.ratio_aksesoris != null) {
    const scores = [];
    const sl = d.ratio_laptop != null ? tierScoreOfLaptop(d.ratio_laptop) : null;
    const sa = d.ratio_aksesoris != null ? tierScoreOfAksesoris(d.ratio_aksesoris) : null;
    if (sl != null) scores.push(sl);
    if (sa != null) scores.push(sa);
    return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  }
  if (d.ratio != null) return tierScoreOfAksesoris(d.ratio);
  return null;
}

export function latestFor(records, branchId, period) {
  const matches = records.filter((r) => r.branch_id === branchId && r.period === period);
  if (!matches.length) return null;
  return [...matches].sort((a, b) => (b.data?.audit_date || b.audit_date || "").localeCompare(a.data?.audit_date || a.audit_date || ""))[0];
}

// Skor 1 cabang di 1 periode, gabungan 4 sumber sesuai bobot KPI.
export function skorCabang({ sopRecords, kesRecords, svcRecords, keuEntries, keuSettings }, branchId, p) {
  const sopRec = latestFor(sopRecords, branchId, p);
  const kesRec = latestFor(kesRecords, branchId, p);
  const svcRec = latestFor(svcRecords, branchId, p);
  const keuRec = keuEntries.filter((e) => e.branch_id === branchId && e.period === p).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))[0];

  const sopOk = sopRec && !sopRec.data?.tidak_visit;
  const kesOk = kesRec && !kesRec.data?.tidak_visit;
  const svcOk = svcRec && !svcRec.data?.tidak_visit;
  const keuOk = keuRec && !keuRec.tidak_visit;

  const sopScore = sopOk ? calcWeightedFromRecord(sopRec.data) : null;
  const kesScore = kesOk ? (kesRec.data?.kesehatan_pct != null ? kesRec.data.kesehatan_pct * 100 : null) : null;
  const svcScore = svcOk ? serviceScoreOf(svcRec) : null;
  const keuScore = keuOk ? keuanganScoreOf(keuRec, keuSettings) : null;
  const keuOverLimit = keuOk ? keuanganOverLimit(keuRec) : false;

  const parts = [
    sopScore != null ? { v: sopScore, w: BOBOT.sop } : null,
    kesScore != null ? { v: kesScore, w: BOBOT.kesehatan } : null,
    svcScore != null ? { v: svcScore, w: BOBOT.service } : null,
    keuScore != null ? { v: keuScore, w: BOBOT.keuangan } : null,
  ].filter(Boolean);
  const wSum = parts.reduce((s, x) => s + x.w, 0);
  const total = wSum > 0 ? parts.reduce((s, x) => s + x.v * x.w, 0) / wSum : null;

  return { sopRec, kesRec: kesOk ? kesRec : null, svcRec: svcOk ? svcRec : null, keuRec: keuOk ? keuRec : null, sopScore, kesScore, svcScore, keuScore, keuOverLimit, total, hasAny: !!(sopOk || kesOk || svcOk || keuOk) };
}

// Item checklist SOP yang gagal di 1 record: item kritis = major, sisanya minor.
export function temuanSop(sopRec) {
  if (!sopRec || sopRec.data?.tidak_visit) return [];
  const checks = sopRec.data?.checks || {};
  return CATS.flatMap((c) => c.items
    .map((_, i) => ({ key: c.id + "_" + i, major: isCriticalItem(c.id, i) }))
    .filter((x) => !checks[x.key]));
}
