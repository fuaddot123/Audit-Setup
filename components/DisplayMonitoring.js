// components/DisplayMonitoring.js
// ============================================================
// SECTION "MONITORING DISPLAY" — dipasang di dalam form Berita Acara,
// sebaris dengan Audit Stock Opname dan Inventaris.
//
// Pola yang diikuti sengaja sama dengan InventarisChecklist:
// state dipegang komponen induk (BeritaAcara), berkas ini cuma merender
// dan menyediakan fungsi muat/simpan. Jadi tombol Simpan yang sudah ada
// di Berita Acara tetap satu-satunya tombol simpan.
//
// DAFTAR UNIT PER BULAN: tiap bulan dimulai KOSONG, sama seperti Stock Opname.
// Unit muncul di daftar bulan itu kalau auditor menambah atau mengimpornya
// (tercatat di tabel display_unit_periode). Daftar bulan lalu TIDAK terbawa.
// Umur dihitung pada tanggal audit dari tanggal pajang periode tersebut.
// Impor ulang memperbarui umur dan memakai ulang unit dengan SN yang sama.
// Reset dan hapus audit hanya menyentuh bulan yang dibuka.
// ============================================================

import { useState } from "react";
import { supabase } from "../lib/supabaseClient";
import { compressImage } from "./AuditInventaris";
import { pecahTeksTabel, olahMatriks, cariTanggalAcuan, kunciSerialDisplay } from "../lib/impor-display";
import { hitungSkorDisplayBA, mulaiSetelahBA } from "../lib/baris-display";

// ── Bantuan ────────────────────────────────────────────────────────────

// Nilai penanda di dropdown untuk "istilah yang belum ada di daftar".
export const OPSI_BARU = "__baru__";

// Kode kolom dibuat dari labelnya supaya terbaca saat dilihat langsung di
// database ("engsel_longgar"), bukan deretan acak.
function buatKode(label) {
  const dasar = String(label || "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  return dasar || "opsi";
}

const samaLabel = (a, b) =>
  String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

// Menambahkan istilah baru ke master data — atau memakai yang sudah ada.
//
// Tiga lapis pencocokan, dan ketiganya perlu:
//   1. daftar yang sedang dimuat di layar  — menangkap yang paling umum
//   2. query ke database                   — auditor lain mungkin baru menambah
//   3. tangkapan galat unique index        — dua auditor menyimpan bersamaan
// Tanpa lapis ketiga, dua orang yang mengetik istilah sama pada detik yang
// sama akan membuat salah satunya gagal menyimpan seluruh Berita Acara.
async function pastikanOpsi({ tabel, label, tambahan, daftar, userId }) {
  const bersih = String(label || "").trim();
  if (!bersih) throw new Error("Istilah baru tidak boleh kosong.");

  const diLayar = (daftar || []).find((o) => samaLabel(o.label, bersih));
  if (diLayar) return diLayar.kode;

  const cari = await supabase.from(tabel).select("kode,label").ilike("label", bersih);
  const diDb = (cari.data || []).find((o) => samaLabel(o.label, bersih));
  if (diDb) return diDb.kode;

  const kode = buatKode(bersih);
  const isi = { kode, label: bersih, urutan: 90, aktif: true, usulan: true, diusulkan_oleh: userId, ...tambahan };
  const { data, error } = await supabase.from(tabel).insert(isi).select("kode").single();
  if (!error) return data.kode;

  const ulang = await supabase.from(tabel).select("kode,label").ilike("label", bersih);
  const ketemu = (ulang.data || []).find((o) => samaLabel(o.label, bersih));
  if (ketemu) return ketemu.kode;

  // Label beda tapi kode bentrok (mis. "Lecet-berat" vs "Lecet berat").
  const isi2 = { ...isi, kode: kode.slice(0, 36) + "_2" };
  const { data: d2, error: e2 } = await supabase.from(tabel).insert(isi2).select("kode").single();
  if (e2) throw new Error(`Gagal menambah "${bersih}" ke daftar: ${e2.message}`);
  return d2.kode;
}

export function barisDisplayBaru(tanggalPajang = new Date().toISOString().slice(0, 10)) {
  return {
    id: null,                 // null = unit baru, belum ada di database
    kondisi_id: null,         // id baris display_kondisi periode ini (kalau sudah pernah disimpan)
    brand: "",
    model: "",
    serial_number: "",
    sku: "",
    program_brand: false,
    program_nama: "",
    tanggal_pajang: tanggalPajang,
    tanggal_awal_sn: null,
    tanggal_sumber_nexa: null,
    umur_hari: 0,
    batas_hari: null,
    status_umur: "Aman",
    masih_dipajang: true,
    kondisi_kode: "",
    kondisi_baru_label: "",
    kondisi_baru_setara: "",
    kondisi_catatan: "",
    photos: [],
    turun: false,
    perlakuan_kode: "",
    perlakuan_baru_label: "",
    perlakuan_catatan: "",
    harga_jual_display: "",
    baru: true,
  };
}

const WARNA_STATUS = {
  "Lewat Batas": "#a32020",
  "Mendekati Batas": "#d98324",
  "Aman": "#1a9e6e",
};

function warnaStatus(status) {
  return WARNA_STATUS[status] || "#888";
}

// ── Penanda unit per bulan (tabel display_unit_periode) ────────────────
// Satu baris = "unit ini terdaftar di daftar bulan X". Dipisah dari
// display_kondisi karena unit yang BELUM DICEK tidak punya catatan kondisi,
// tapi tetap harus muncul di daftar bulannya dan ikut terhapus saat reset.

function potong(arr, n = 100) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// Id unit (dari `ids`) yang terdaftar di `period`.
async function ambilUnitPeriode({ period, ids }) {
  const hasil = new Map();
  for (const bagian of potong(ids, 150)) {
    const { data, error } = await supabase.from("display_unit_periode")
      .select("*").eq("period", period).in("display_unit_id", bagian);
    if (error) throw error;
    (data || []).forEach((r) => hasil.set(r.display_unit_id, r));
  }
  return hasil;
}

// ── Reset / hapus Monitoring Display untuk SATU periode ────────────────
// Dipakai tombol "Reset bulan ini" DAN deleteRecord() di BeritaAcara.js.
// Hanya menyentuh periode yang diminta; bulan lain tidak berubah:
//   - Unit yang HANYA ada di periode ini (tidak punya catatan kondisi atau
//     penanda di bulan lain) berarti baru lahir bulan ini -> dihapus TOTAL,
//     supaya impor ulang bisa memperbaiki tanggal pajang yang salah input.
//   - Unit yang punya jejak di bulan lain -> hanya catatan kondisi dan
//     penanda periode ini yang dihapus; kalau ia ditandai "turun" PAS di
//     periode ini, itu di-undo balik jadi "masih dipajang".
// Foto kondisi periode ini ikut dibersihkan dari Storage.
// isolate/userId: hanya unit dan catatan milik auditor ini (dicatat_oleh)
// yang disentuh, sama seperti muatDisplay.
export async function hapusDisplayUntukPeriode({ branchId, period, isolate, userId }) {
  let unitQ = supabase.from("display_unit").select("id, tanggal_turun").eq("branch_id", branchId);
  if (isolate && userId) unitQ = unitQ.eq("dicatat_oleh", userId);
  const { data: unitRows, error: uErr } = await unitQ;
  if (uErr) throw uErr;
  const unitIds = (unitRows || []).map((u) => u.id);
  if (!unitIds.length) return;

  const terdaftar = await ambilUnitPeriode({ period, ids: unitIds });

  const kondisiPeriodeIni = [];
  for (const bagian of potong(unitIds, 150)) {
    let kq = supabase.from("display_kondisi").select("id, display_unit_id, photos")
      .eq("period", period).in("display_unit_id", bagian);
    if (isolate && userId) kq = kq.eq("dicatat_oleh", userId);
    const { data, error } = await kq;
    if (error) throw error;
    kondisiPeriodeIni.push(...(data || []));
  }

  const unitIdsPeriodeIni = [...new Set([...terdaftar.keys(), ...kondisiPeriodeIni.map((k) => k.display_unit_id)])];
  if (!unitIdsPeriodeIni.length) return;

  const punyaJejakLain = new Set();
  for (const bagian of potong(unitIdsPeriodeIni, 150)) {
    let rq = supabase.from("display_kondisi").select("display_unit_id")
      .in("display_unit_id", bagian).neq("period", period);
    if (isolate && userId) rq = rq.eq("dicatat_oleh", userId);
    const r1 = await rq;
    if (r1.error) throw r1.error;
    (r1.data || []).forEach((r) => punyaJejakLain.add(r.display_unit_id));

    const r2 = await supabase.from("display_unit_periode").select("display_unit_id")
      .in("display_unit_id", bagian).neq("period", period);
    if (r2.error) throw r2.error;
    (r2.data || []).forEach((r) => punyaJejakLain.add(r.display_unit_id));
  }

  const idUnitBaruLahir = unitIdsPeriodeIni.filter((id) => !punyaJejakLain.has(id));
  const idUnitLama = unitIdsPeriodeIni.filter((id) => punyaJejakLain.has(id));

  const semuaFoto = kondisiPeriodeIni.flatMap((k) => Array.isArray(k.photos) ? k.photos : []);
  if (semuaFoto.length) {
    const paths = semuaFoto.map((m) => {
      const idx = m.url.indexOf("/findings/");
      return idx === -1 ? null : m.url.slice(idx + "/findings/".length);
    }).filter(Boolean);
    if (paths.length) await supabase.storage.from("findings").remove(paths);
  }

  for (const bagian of potong(unitIdsPeriodeIni)) {
    const dk = await supabase.from("display_kondisi").delete().eq("period", period).in("display_unit_id", bagian);
    if (dk.error) throw dk.error;
    const dp = await supabase.from("display_unit_periode").delete().eq("period", period).in("display_unit_id", bagian);
    if (dp.error) throw dp.error;
  }

  for (const bagian of potong(idUnitBaruLahir)) {
    const du = await supabase.from("display_unit").delete().in("id", bagian);
    if (du.error) throw du.error;
  }

  const idUnitTurunBulanIni = (unitRows || [])
    .filter((u) => idUnitLama.includes(u.id) && (u.tanggal_turun || "").slice(0, 7) === period)
    .map((u) => u.id);
  for (const bagian of potong(idUnitTurunBulanIni)) {
    const up = await supabase.from("display_unit").update({
      tanggal_turun: null, perlakuan_kode: null, perlakuan_tanggal: null,
      perlakuan_catatan: null, harga_jual_display: null,
    }).in("id", bagian);
    if (up.error) throw up.error;
  }
}

// ── (TIDAK dipakai lagi oleh tombol Reset di layar — sekarang Reset hanya untuk bulan yang
// dibuka, lewat hapusDisplayUntukPeriode. Dibiarkan ada untuk keperluan darurat manual.)
// ── Reset TOTAL Monitoring Display buat 1 cabang (semua unit, semua periode) ──
// BEDA dari hapusDisplayUntukPeriode di atas: fungsi itu ngurusin 1 audit
// yang dihapus (cuma nyentuh catatan periode itu). Ini tombol TERPISAH —
// "Reset Monitoring Display" — buat auditor yang mau isi ulang dari nol
// pakai Impor Excel baru. Karena display_unit TIDAK tersimpan per-periode
// (1 unit bisa kepajang lewat berbulan-bulan), reset ini OTOMATIS ngelibas
// SEMUA bulan cabang tsb sekaligus, bukan cuma periode yang lagi dibuka —
// nggak ada cara lain, karena tabelnya sendiri nggak kenal konsep "bulan"
// per unit. Cabang lain sama sekali nggak kesentuh (query selalu pakai
// branch_id). Foto-foto kondisi ikut dibersihkan dari Storage.
// isolate/userId: kalau isolate true, yang direset cuma unit yang
// dicatat_oleh === userId — biar konsisten sama apa yang KELIHATAN di
// layar auditor itu (muatDisplay dengan isolate yang sama). Tanpa ini,
// tombol "Reset semua" bisa ngapus punya auditor lain yang nggak keliatan
// sama sekali di layar, padahal confirm dialog-nya cuma nunjukin jumlah
// yang keliatan doang — jumlah bisa nggak sinkron sama yang beneran kehapus.
export async function resetDisplayUntukCabang({ branchId, isolate, userId }) {
  let q = supabase.from("display_unit").select("id").eq("branch_id", branchId);
  if (isolate && userId) q = q.eq("dicatat_oleh", userId);
  const { data: unitRows, error: uErr } = await q;
  if (uErr) throw uErr;
  const unitIds = (unitRows || []).map((u) => u.id);
  if (!unitIds.length) return;

  const { data: semuaKondisi, error: kErr } = await supabase
    .from("display_kondisi").select("photos").in("display_unit_id", unitIds);
  if (kErr) throw kErr;

  const semuaFoto = (semuaKondisi || []).flatMap((k) => Array.isArray(k.photos) ? k.photos : []);
  if (semuaFoto.length) {
    const paths = semuaFoto.map((m) => {
      const idx = m.url.indexOf("/findings/");
      return idx === -1 ? null : m.url.slice(idx + "/findings/".length);
    }).filter(Boolean);
    if (paths.length) await supabase.storage.from("findings").remove(paths);
  }

  await supabase.from("display_kondisi").delete().in("display_unit_id", unitIds);

  // .select() dipaksa di sini SUPAYA ketauan kalau RLS diem-diem nge-block
  // DELETE-nya — Supabase nggak ngelempar error buat itu (baris yang
  // ke-block cuma nggak ikut kehapus), jadi tanpa .select() kelihatannya
  // "berhasil" padahal 0 baris yang beneran kehapus (pernah kejadian di
  // tabel lain, gara-gara policy DELETE cuma ngunci ke super_admin).
  const { data: terhapus, error: dErr } = await supabase
    .from("display_unit").delete().in("id", unitIds).select("id");
  if (dErr) throw dErr;
  if ((terhapus || []).length < unitIds.length) {
    throw new Error(
      `Cuma ${(terhapus || []).length} dari ${unitIds.length} unit yang kehapus — sisanya keblokir. ` +
      `Kemungkinan besar policy DELETE di tabel display_unit (Supabase) cuma ngizinin super_admin, ` +
      `bukan role auditor. Cek RLS policy-nya, jangan diulang-ulang klik reset.`
    );
  }
}

// ── Muat data ──────────────────────────────────────────────────────────

// isolate/userId: kalau isolate true, unit yang ditampilkan cuma yang
// dicatat_oleh === userId. Dipanggil dari BeritaAcara.js dengan aturan
// isolasi yang SAMA kayak modul lain (auditor, period >= ISOLATION_START_PERIOD).
// CATATAN: v_display_monitoring (view) TIDAK punya kolom dicatat_oleh,
// jadi filternya nggak bisa langsung di query view itu — harus ambil dulu
// id unit yang dicatat_oleh-nya cocok dari tabel display_unit ASLI, baru
// filter view-nya pakai .in("id", ...).
export async function muatDisplay({ branchId, period, isolate, userId }) {
  let idTerisolasi = null;
  if (isolate && userId) {
    const { data: ownRows, error: ownErr } = await supabase
      .from("display_unit").select("id").eq("branch_id", branchId).eq("dicatat_oleh", userId);
    if (ownErr) throw ownErr;
    idTerisolasi = (ownRows || []).map((u) => u.id);
    if (!idTerisolasi.length) {
      // Nggak ada unit punya auditor ini di cabang ini — nggak usah query
      // view-nya sama sekali, langsung balikin kosong.
      const [perlakuanRes0, kondisiOpsiRes0] = await Promise.all([
        supabase.from("display_perlakuan").select("*").eq("aktif", true).order("urutan"),
        supabase.from("display_kondisi_opsi").select("*").eq("aktif", true).order("urutan"),
      ]);
      if (perlakuanRes0.error) throw perlakuanRes0.error;
      if (kondisiOpsiRes0.error) throw kondisiOpsiRes0.error;
      return { rows: [], perlakuanOpsi: perlakuanRes0.data || [], kondisiOpsi: kondisiOpsiRes0.data || [] };
    }
  }

  let unitQ = supabase.from("v_display_monitoring").select("*")
    .eq("branch_id", branchId).order("umur_hari", { ascending: false });
  if (idTerisolasi) unitQ = unitQ.in("id", idTerisolasi);
  const [unitRes, perlakuanRes, kondisiOpsiRes, standarRes] = await Promise.all([
    unitQ,
    supabase.from("display_perlakuan").select("*").eq("aktif", true).order("urutan"),
    supabase.from("display_kondisi_opsi").select("*").eq("aktif", true).order("urutan"),
    supabase.from("display_standar").select("peringatan_sebelum_hari").eq("id", 1).maybeSingle(),
  ]);
  if (unitRes.error) throw unitRes.error;
  if (perlakuanRes.error) throw perlakuanRes.error;
  if (kondisiOpsiRes.error) throw kondisiOpsiRes.error;
  if (standarRes.error) throw standarRes.error;

  const semuaUnit = unitRes.data || [];

  // Yang ditampilkan: unit yang TERDAFTAR di periode ini (ditambah/diimpor
  // bulan ini), DITAMBAH unit yang diturunkan pada periode ini (supaya
  // perlakuannya masih bisa dikoreksi sebelum bulan ditutup). Bulan baru
  // dimulai kosong: unit bulan lalu tidak ikut terbawa.
  const terdaftarPeriode = await ambilUnitPeriode({ period, ids: semuaUnit.map((u) => u.id) });
  const relevan = semuaUnit.filter(
    (u) => terdaftarPeriode.has(u.id) || (u.tanggal_turun || "").slice(0, 7) === period
  );

  // Catatan kondisi yang SUDAH tersimpan untuk periode ini — supaya form
  // tidak menampilkan kosong padahal auditor sudah pernah mengisi.
  // Diisolasi juga (dicatat_oleh === userId): kalau nggak, unit yang baru
  // "diambil alih" tapi kebetulan udah dicek auditor SEBELUMNYA di periode
  // yang sama bakal keliatan "udah dicek" punya orang lain — padahal buat
  // auditor yang sekarang, unit itu belum pernah dicek fisiknya sendiri.
  let kondisiPeriode = [];
  if (relevan.length) {
    let kq = supabase.from("display_kondisi").select("*")
      .eq("period", period).in("display_unit_id", relevan.map((u) => u.id));
    if (isolate && userId) kq = kq.eq("dicatat_oleh", userId);
    const res = await kq;
    if (res.error) throw res.error;
    kondisiPeriode = res.data || [];
  }
  const kondisiByUnit = {};
  kondisiPeriode.forEach((k) => { kondisiByUnit[k.display_unit_id] = k; });

  // Catatan perlakuan TIDAK ada di view v_display_monitoring, jadi diambil terpisah dari tabel.
  // Tanpa ini, catatan yang sudah tersimpan tampil kosong lagi setelah simpan (kelihatan seperti
  // tidak tersimpan) dan nggak bisa dikoreksi. Kalau query-nya gagal, dianggap kosong (aman).
  const catatanPerlakuan = {};
  const idTurun = relevan.filter((u) => !u.masih_dipajang).map((u) => u.id);
  if (idTurun.length) {
    const cr = await supabase.from("display_unit").select("id, perlakuan_catatan").in("id", idTurun);
    (cr.data || []).forEach((c) => { catatanPerlakuan[c.id] = c.perlakuan_catatan || ""; });
  }

  const rows = relevan.map((u) => {
    const k = kondisiByUnit[u.id] || null;
    const catatanUmur = terdaftarPeriode.get(u.id);
    return {
      id: u.id,
      kondisi_id: k ? k.id : null,
      brand: u.brand || "",
      model: u.model || "",
      serial_number: u.serial_number || "",
      sku: u.sku || "",
      program_brand: !!u.program_brand,
      program_nama: u.program_nama || "",
      tanggal_pajang: catatanUmur?.tanggal_pajang ?? u.tanggal_pajang,
      tanggal_awal_sn: catatanUmur?.tanggal_awal_sn ?? null,
      tanggal_sumber_nexa: catatanUmur?.tanggal_sumber_nexa ?? null,
      tanggal_turun: u.tanggal_turun,
      batas_hari: u.batas_hari,
      peringatan_sebelum_hari: standarRes.data?.peringatan_sebelum_hari,
      masih_dipajang: u.masih_dipajang,
      kondisi_kode: k ? k.kondisi_kode : "",
      kondisi_baru_label: "",
      kondisi_baru_setara: "",
      kondisi_catatan: k ? (k.catatan || "") : "",
      photos: k && Array.isArray(k.photos) ? k.photos : [],
      turun: !u.masih_dipajang,
      perlakuan_kode: u.perlakuan_kode || "",
      perlakuan_baru_label: "",
      perlakuan_catatan: catatanPerlakuan[u.id] || "",
      harga_jual_display: u.harga_jual_display == null ? "" : String(u.harga_jual_display),
      // Nilai tersimpan saat form dimuat — buat mendeteksi koreksi pada unit yang SUDAH diturunkan
      perlakuan_kode_asli: u.perlakuan_kode || "",
      perlakuan_catatan_asli: catatanPerlakuan[u.id] || "",
      harga_jual_display_asli: u.harga_jual_display == null ? "" : String(u.harga_jual_display),
      baru: false,
    };
  });

  return {
    rows,
    perlakuanOpsi: perlakuanRes.data || [],
    kondisiOpsi: kondisiOpsiRes.data || [],
  };
}

export async function muatSkorDisplayBA({ branchId, period, batasTanggal }) {
  const [standarRes, brandRes] = await Promise.all([
    supabase.from("display_standar").select("maks_hari_pajang,bobot_umur,bobot_kondisi").eq("id", 1).maybeSingle(),
    supabase.from("display_standar_brand").select("brand,maks_hari_pajang"),
  ]);
  if (standarRes.error) throw standarRes.error;
  if (brandRes.error) throw brandRes.error;
  if (!standarRes.data) return null;

  const catatan = [];
  const ukuranHalaman = 500;
  for (let offset = 0; ; offset += ukuranHalaman) {
    const { data, error } = await supabase.from("display_kondisi")
      .select("id,display_unit_id,audit_date,skor_saat_audit,batas_hari_saat_audit,unit:display_unit!inner(tanggal_pajang,brand),opsi:display_kondisi_opsi(skor)")
      .eq("period", period)
      .eq("unit.branch_id", branchId)
      .order("audit_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(offset, offset + ukuranHalaman - 1);
    if (error) throw error;
    catatan.push(...data);
    if (data.length < ukuranHalaman) break;
  }
  const umurPeriode = await ambilUnitPeriode({ period, ids: [...new Set(catatan.map((row) => row.display_unit_id))] });
  for (const row of catatan) {
    const tanggal = umurPeriode.get(row.display_unit_id)?.tanggal_pajang;
    if (tanggal) row.unit = { ...row.unit, tanggal_pajang: tanggal };
  }
  const batasBrand = new Map(brandRes.data.map((row) => [row.brand, row.maks_hari_pajang]));
  return hitungSkorDisplayBA(catatan, standarRes.data, batasBrand, batasTanggal);
}

// ── Periksa sebelum simpan ─────────────────────────────────────────────
// Database sudah punya pagar (constraint display_unit_turun_wajib_perlakuan),
// tapi galat dari Postgres tidak enak dibaca auditor. Diperiksa dulu di sini
// supaya pesannya jelas; constraint tetap jadi jaring terakhir.

export function periksaDisplay(rows, batasTanggal) {
  const galat = [];
  rows.forEach((r, i) => {
    const nama = `${r.brand} ${r.model}`.trim() || `Baris ${i + 1}`;
    if (r.baru) {
      if (!r.brand.trim()) galat.push(`${nama}: brand belum diisi.`);
      if (!r.model.trim()) galat.push(`${nama}: model belum diisi.`);
      if (r.program_brand && !r.program_nama.trim())
        galat.push(`${nama}: ditandai ikut program brand tapi nama programnya kosong.`);
    }
    if (r.baru || r.umur_diperbarui) {
      if (!r.tanggal_pajang) galat.push(`${nama}: tanggal mulai pajang belum diisi.`);
      else if (mulaiSetelahBA(r, batasTanggal)) galat.push(`${nama}: tanggal mulai pajang melewati batas BA (${batasTanggal}).`);
    }
    if (r.turun && !r.perlakuan_kode)
      galat.push(`${nama}: ditandai turun display tapi perlakuannya belum dipilih.`);
    // Catatan & foto kondisi cuma tersimpan bersama pilihan Kondisi (kolom kondisi_kode wajib diisi).
    // Dulu kalau kondisinya belum dipilih, catatannya dibuang diam-diam.
    if (!r.turun && !r.kondisi_kode && (String(r.kondisi_catatan || "").trim() || (r.photos || []).length))
      galat.push(`${nama}: ada catatan atau foto kondisi, tapi kondisinya belum dipilih (pilih dulu di kolom Kondisi).`);
    if (r.kondisi_kode === OPSI_BARU) {
      if (!r.kondisi_baru_label.trim())
        galat.push(`${nama}: kondisi baru dipilih tapi istilahnya belum ditulis.`);
      // Tanpa padanan, skornya tidak diketahui dan unit ini akan hilang dari
      // rata-rata kondisi — skor cabang jadi salah tanpa gejala.
      if (!r.kondisi_baru_setara)
        galat.push(`${nama}: kondisi baru "${r.kondisi_baru_label.trim()}" belum dipilih setara dengan tingkat apa.`);
    }
    if (r.turun && r.perlakuan_kode === OPSI_BARU && !r.perlakuan_baru_label.trim())
      galat.push(`${nama}: perlakuan baru dipilih tapi istilahnya belum ditulis.`);
    if (r.harga_jual_display !== "" && isNaN(Number(r.harga_jual_display)))
      galat.push(`${nama}: harga jual display bukan angka.`);
  });
  return galat;
}

// ── Simpan ─────────────────────────────────────────────────────────────
// Dipanggil dari saveRecord() milik BeritaAcara, sesudah berita_acara
// tersimpan. Dibuat per baris supaya satu unit gagal tidak menjatuhkan
// seluruh kunjungan.

export async function simpanDisplay({ rows, branchId, period, auditDate, userId, kondisiOpsi, perlakuanOpsi }) {
  const hasil = [];
  // Istilah baru didaftarkan ke master lebih dulu, sekali per label, supaya
  // tiga unit yang diberi kondisi baru yang sama tidak membuat tiga baris.
  const petaKondisi = {};
  const petaPerlakuan = {};
  for (const r of rows) {
    if (r.kondisi_kode === OPSI_BARU) {
      const kunci = r.kondisi_baru_label.trim().toLowerCase();
      if (!petaKondisi[kunci]) {
        const setara = (kondisiOpsi || []).find((k) => k.kode === r.kondisi_baru_setara);
        petaKondisi[kunci] = await pastikanOpsi({
          tabel: "display_kondisi_opsi", label: r.kondisi_baru_label,
          tambahan: { skor: setara ? setara.skor : 50 },
          daftar: kondisiOpsi, userId,
        });
      }
    }
    if (r.turun && r.perlakuan_kode === OPSI_BARU) {
      const kunci = r.perlakuan_baru_label.trim().toLowerCase();
      if (!petaPerlakuan[kunci]) {
        petaPerlakuan[kunci] = await pastikanOpsi({
          tabel: "display_perlakuan", label: r.perlakuan_baru_label,
          tambahan: {}, daftar: perlakuanOpsi, userId,
        });
      }
    }
  }
  const kodeKondisi = (r) => r.kondisi_kode === OPSI_BARU
    ? petaKondisi[r.kondisi_baru_label.trim().toLowerCase()] : r.kondisi_kode;
  const kodePerlakuan = (r) => r.perlakuan_kode === OPSI_BARU
    ? petaPerlakuan[r.perlakuan_baru_label.trim().toLowerCase()] : r.perlakuan_kode;

  for (const r of rows) {
    let unitId = r.id;

    if (r.baru) {
      // Unit ini mungkin UDAH tercatat di database — entah oleh auditor lain
      // yang nggak keliatan di layar kita (terisolasi), ATAU malah di CABANG
      // LAIN sekalian. Constraint uq_display_unit_sn_aktif itu UNIK LINTAS
      // CABANG (syaratnya cuma tanggal_turun IS NULL, TIDAK ada branch_id
      // sama sekali) — jadi 1 SN cuma boleh ada 1 baris aktif di cabang
      // MANAPUN, bukan cuma di cabang ini. Makanya pengecekannya juga harus
      // lintas cabang (dulu sempat cuma .eq("branch_id", branchId) — itu
      // yang bikin masih kebobolan nabrak constraint kalau SN-nya ternyata
      // aktif di cabang lain). Kalau ketemu, kita AMBIL ALIH (dicatat_oleh +
      // branch_id dipindah ke sini) daripada nyoba insert baris baru.
      let existingId = null;
      const sn = r.serial_number.trim();
      if (sn) {
        const snDasar = kunciSerialDisplay(sn);
        const { data: candidates, error: findErr } = await supabase
          .from("display_unit").select("id")
          .in("serial_number", [...new Set([sn, snDasar, `${snDasar}-`])]).is("tanggal_turun", null);
        if (findErr) throw new Error(`${r.brand} ${r.model}: ${findErr.message}`);
        if (candidates.length > 1) throw new Error(`${r.brand} ${r.model}: lebih dari satu unit aktif dengan SN ${sn}.`);
        const existing = candidates[0];
        if (existing) existingId = existing.id;
      }

      if (existingId) {
        // Cabang dan auditor aktif mengikuti lokasi pada audit ini.
        const dataUpdate = {
          dicatat_oleh: userId,
          branch_id: branchId,
          brand: r.brand.trim(),
          model: r.model.trim(),
          sku: r.sku.trim() || null,
          program_brand: r.program_brand,
          program_nama: r.program_brand ? r.program_nama.trim() : null,
        };
        // Tanggal terbaru diselaraskan melalui baris periode setelah upsert.

        // .select() dipaksa biar ketauan kalau RLS diem-diem nge-block
        // UPDATE-nya (Supabase nggak ngelempar error buat itu, cuma 0 baris
        // yang beneran keupdate) — tanpa ini, "ambil alih" bisa "berhasil"
        // padahal nggak nulis apa-apa, dan abis reload keliatan kayak
        // balik ke kondisi lama/kosong lagi.
        const { data: terupdate, error } = await supabase.from("display_unit")
          .update(dataUpdate).eq("id", existingId).select("id");
        if (error) throw new Error(`${r.brand} ${r.model}: ${error.message}`);
        if (!terupdate || !terupdate.length) {
          throw new Error(
            `${r.brand} ${r.model}: gagal ambil alih unit ini — kemungkinan besar policy UPDATE ` +
            `di tabel display_unit (Supabase) belum ngizinin role auditor nge-update baris punya ` +
            `auditor lain. Cek RLS policy-nya.`
          );
        }
        unitId = existingId;
      } else {
        const { data, error } = await supabase.from("display_unit").insert({
          branch_id: branchId,
          brand: r.brand.trim(),
          model: r.model.trim(),
          serial_number: sn || null,
          sku: r.sku.trim() || null,
          program_brand: r.program_brand,
          program_nama: r.program_brand ? r.program_nama.trim() : null,
          tanggal_pajang: r.tanggal_pajang,
          kondisi_awal: kodeKondisi(r) || null,
          dicatat_oleh: userId,
        }).select("id").single();
        if (error) throw new Error(`${r.brand} ${r.model}: ${error.message}`);
        unitId = data.id;
      }
    }

    // Daftarkan unit di periode ini, SUDAH DICEK ATAU BELUM, supaya tetap
    // muncul di daftar bulan ini setelah halaman dimuat ulang dan ikut
    // terhapus kalau bulan ini direset.
    if (unitId) {
      const payload = { display_unit_id: unitId, period, dicatat_oleh: userId,
        tanggal_pajang: r.tanggal_pajang, tanggal_awal_sn: r.tanggal_awal_sn ?? null,
        tanggal_sumber_nexa: r.tanggal_sumber_nexa ?? null };
      const { error: errDaftar } = await supabase.from("display_unit_periode")
        .upsert(payload, { onConflict: "display_unit_id,period", ignoreDuplicates: !(r.umur_diperbarui || r.baru) });
      if (errDaftar) throw new Error(`${r.brand} ${r.model}: gagal mencatat unit di periode ini — ${errDaftar.message}`);
    }

    // Unit ditandai turun pada kunjungan ini
    if (r.turun && r.masih_dipajang) {
      const { error } = await supabase.from("display_unit").update({
        tanggal_turun: auditDate,
        perlakuan_kode: kodePerlakuan(r),
        perlakuan_tanggal: auditDate,
        perlakuan_catatan: r.perlakuan_catatan.trim() || null,
        harga_jual_display: r.harga_jual_display === "" ? null : Number(r.harga_jual_display),
      }).eq("id", unitId);
      if (error) throw new Error(`${r.brand} ${r.model}: ${error.message}`);
    }

    // Unit yang SUDAH diturunkan (mis. di kunjungan sebelumnya pada periode ini): perlakuannya
    // masih boleh dikoreksi. Dulu blok di atas cuma jalan untuk unit yang baru diturunkan sekarang
    // (masih_dipajang), jadi koreksi pada unit lama dilewati diam-diam dan setelah simpan kembali
    // ke nilai lama. Cuma menulis kalau ada yang berubah, dan error kalau diblok izin database.
    if (r.turun && !r.masih_dipajang && !r.baru && unitId) {
      const kodeBaru = kodePerlakuan(r) || null;
      const kodeAsli = r.perlakuan_kode_asli || null;
      const hargaAsli = r.harga_jual_display_asli === "" || r.harga_jual_display_asli == null ? null : Number(r.harga_jual_display_asli);
      const hargaIsi = r.harga_jual_display === "" ? null : Number(r.harga_jual_display);
      const hargaBaru = kodeBaru === "dijual_display" ? hargaIsi : null;
      const catatanBaru = r.perlakuan_catatan.trim();
      const catatanBerubah = catatanBaru !== (r.perlakuan_catatan_asli || "").trim();
      if (kodeBaru !== kodeAsli || hargaBaru !== hargaAsli || catatanBerubah) {
        const dataUbah = { perlakuan_kode: kodeBaru, harga_jual_display: hargaBaru };
        if (catatanBerubah) dataUbah.perlakuan_catatan = catatanBaru || null;
        const { data: terubah, error } = await supabase.from("display_unit").update(dataUbah).eq("id", unitId).select("id");
        if (error) throw new Error(`${r.brand} ${r.model}: ${error.message}`);
        if (!terubah || !terubah.length) {
          throw new Error(
            `${r.brand} ${r.model}: gagal mengubah perlakuan — kemungkinan besar policy UPDATE ` +
            `di tabel display_unit (Supabase) belum mengizinkan role auditor mengubah baris ini. Cek RLS policy-nya.`
          );
        }
      }
    }

    // Catatan kondisi kunjungan ini
    if (r.kondisi_kode) {
      // Skor & batas DIBEKUKAN di sini. Kalau nanti Super Admin mengubah
      // master data, Berita Acara yang sudah tercetak tidak ikut berubah —
      // master hanya berlaku untuk audit berikutnya.
      const opsiTerpakai = (kondisiOpsi || []).find((k) => k.kode === kodeKondisi(r));
      const skorBeku = r.kondisi_kode === OPSI_BARU
        ? ((kondisiOpsi || []).find((k) => k.kode === r.kondisi_baru_setara) || {}).skor
        : (opsiTerpakai || {}).skor;
      const isi = {
        display_unit_id: unitId,
        audit_date: auditDate,
        period,
        kondisi_kode: kodeKondisi(r),
        skor_saat_audit: skorBeku == null ? null : skorBeku,
        batas_hari_saat_audit: r.batas_hari == null ? null : r.batas_hari,
        catatan: r.kondisi_catatan.trim() || null,
        photos: r.photos,
        dicatat_oleh: userId,
      };
      // Sama kayak unit di atas: r.kondisi_id cuma keisi kalau kondisi
      // periode ini punya KITA (muatDisplay udah diisolasi). Bisa aja
      // sebenernya udah ada baris punya auditor LAIN buat unit+periode yang
      // sama, yang kita nggak liat — cek dulu biar nggak nabrak constraint
      // unik (1 unit cuma boleh 1 baris kondisi per periode), ambil alih
      // (dicatat_oleh pindah ke kita, isinya ketimpa data kita) kalau ketemu.
      let kondisiId = r.kondisi_id;
      if (!kondisiId) {
        const { data: existingK, error: findKErr } = await supabase
          .from("display_kondisi").select("id")
          .eq("display_unit_id", unitId).eq("period", period).maybeSingle();
        if (findKErr) throw new Error(`${r.brand} ${r.model}: ${findKErr.message}`);
        if (existingK) kondisiId = existingK.id;
      }
      // Sama kayak di atas: .select() buat nangkep kalau RLS diem-diem
      // nge-block UPDATE-nya pas ambil alih kondisi punya auditor lain.
      const res = kondisiId
        ? await supabase.from("display_kondisi").update(isi).eq("id", kondisiId).select("id")
        : await supabase.from("display_kondisi").insert(isi).select("id");
      if (res.error) throw new Error(`${r.brand} ${r.model}: ${res.error.message}`);
      if (!res.data || !res.data.length) {
        throw new Error(
          `${r.brand} ${r.model}: gagal simpan kondisi — kemungkinan besar policy UPDATE ` +
          `di tabel display_kondisi (Supabase) belum ngizinin role auditor nge-update baris ` +
          `punya auditor lain. Cek RLS policy-nya.`
        );
      }
    }

    hasil.push(unitId);
  }
  return hasil;
}

// ── Unggah foto ────────────────────────────────────────────────────────
// Logika kompresi + batas ukuran sengaja memakai compressImage dari
// AuditInventaris. Catatan untuk nanti: blok unggah serupa sudah ada di
// AuditInventaris dan SopAuditCabang — kalau ada waktu, ketiganya layak
// ditarik jadi satu modul di lib/.

export async function uploadDisplayMedia({ branchId, period, idx, fileList }) {
  const files = Array.from(fileList || []);
  const uploaded = [];
  for (const file of files) {
    const isImage = file.type.startsWith("image/");
    const isVideo = file.type.startsWith("video/");
    if (!isImage && !isVideo) continue;

    let uploadFile = file;
    let ext = file.name.split(".").pop() || (isVideo ? "mp4" : "jpg");
    if (isImage) {
      try {
        const compressed = await compressImage(file, 0.75);
        if (compressed.size < file.size) { uploadFile = compressed; ext = "jpg"; }
      } catch (err) {
        // Kompresi gagal — lanjut pakai berkas asli, jangan sampai gagal total.
      }
    }
    const maxSize = isVideo ? 30 * 1024 * 1024 : 5 * 1024 * 1024;
    if (uploadFile.size > maxSize)
      throw new Error(`Ukuran ${isVideo ? "video" : "foto"} maksimal ${isVideo ? "30MB" : "5MB"}.`);

    const path = `display/${branchId}/${period}/unit-${idx}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
    const { error: upErr } = await supabase.storage.from("findings")
      .upload(path, uploadFile, { upsert: true, contentType: isImage ? "image/jpeg" : file.type });
    if (upErr) throw upErr;
    const { data: pub } = supabase.storage.from("findings").getPublicUrl(path);
    uploaded.push({ url: pub.publicUrl, type: isVideo ? "video" : "image" });
  }
  return uploaded;
}

// ============================================================
// TAMPILAN
// ============================================================

// ============================================================
// Impor Excel — layar dalam section, bukan modal tersendiri.
// ============================================================

function PanelImpor({ onMasuk, onTutup, cabang, tanggalAcuan }) {
  const [pratinjau, setPratinjau] = useState(null);
  const [galat, setGalat] = useState(null);
  const [sibuk, setSibuk] = useState(false);
  const [tanggalLaporan, setTanggalLaporan] = useState(tanggalAcuan);
  const [sumber, setSumber] = useState(null);

  function proses(matriks, tanggalBerkas, tanggal) {
    const hasil = olahMatriks(matriks, { cabang, tanggalBerkas, tanggalAcuan: tanggal });
    if (hasil.galat) { setGalat(hasil.galat); setPratinjau(null); }
    else { setGalat(null); setPratinjau(hasil); }
  }

  async function olahBerkas(file) {
    setSibuk(true); setGalat(null); setPratinjau(null);
    setSumber(null);
    try {
      const nama = (file.name || "").toLowerCase();
      let matriks;
      if (nama.endsWith(".csv") || nama.endsWith(".txt")) {
        matriks = pecahTeksTabel(await file.text());
      } else {
        // Dimuat di sini saja — lihat catatan di kepala berkas.
        const XLSX = await import("xlsx");
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: "array" });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        // raw:false supaya tanggal keluar sebagai teks yang sudah
        // diformat; angka serial mentah tetap ditangani tanggalDari().
        matriks = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });
      }
      const tanggalBerkas = cariTanggalAcuan([[nama]]);
      setSumber({ matriks, tanggalBerkas });
      proses(matriks, tanggalBerkas, tanggalLaporan);
    } catch (err) {
      setGalat("Berkasnya tidak bisa dibaca: " + (err?.message || String(err)));
    } finally {
      setSibuk(false);
    }
  }

  function olahTempelan(teks) {
    setGalat(null);
    if (!teks.trim()) { setPratinjau(null); setSumber(null); return; }
    const matriks = pecahTeksTabel(teks);
    setSumber({ matriks, tanggalBerkas: null });
    proses(matriks, null, tanggalLaporan);
  }

  return (
    <div style={{ border: "1px solid var(--border)", background: "var(--surface-alt)", borderRadius: 10, padding: 14, marginBottom: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <b style={{ fontSize: 13 }}>Impor unit display dari Excel</b>
        <button className="btn-ghost" style={{ fontSize: 12 }} onClick={onTutup}>Tutup</button>
      </div>
      <div style={{ fontSize: 11.5, color: "var(--text-faint)", lineHeight: 1.55, marginBottom: 10 }}>
        Dua bentuk berkas dikenali. <b>(a)</b> Laporan monitoring display: kolom
        <b> Nama</b>, <b>SN</b>, <b>Umur Display</b>, <b>Cabang</b> — baris judul boleh ada di
        atasnya. Tanggal Display dipakai jika tersedia; jika hanya ada Umur Display,
        tanggal mulai pajang dihitung mundur dari tanggal laporan Nexa. Umur SN hanya keterangan.
        <b> (b)</b> Susunan sendiri: kolom <b>Brand</b>, <b>Model</b>, <b>Serial</b>,
        <b> Tanggal Pajang</b>. Urutan kolom bebas.
        <br />Kondisi fisik sengaja <b>tidak</b> diimpor — itu hasil pemeriksaan di tempat,
        bukan isi berkas.
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, marginBottom: 10 }}>
        Tanggal laporan Nexa (jika tidak tercantum di Excel)
        <input className="input" type="date" value={tanggalLaporan} onChange={(e) => {
          const tanggal = e.target.value;
          setTanggalLaporan(tanggal);
          if (sumber) proses(sumber.matriks, sumber.tanggalBerkas, tanggal);
        }} />
      </label>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <input type="file" accept=".xlsx,.xls,.csv,.txt" disabled={sibuk}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) olahBerkas(f); e.target.value = ""; }} />
        {sibuk && <span style={{ fontSize: 12, color: "var(--text-faint)" }}>membaca…</span>}
      </div>
      <textarea className="input" rows={3} placeholder="…atau tempel langsung dari Excel (Ctrl+V)"
        style={{ width: "100%", fontSize: 12, marginBottom: 10 }}
        onChange={(e) => olahTempelan(e.target.value)} />

      {galat && (
        <div style={{ fontSize: 12, color: "var(--danger-text)", background: "rgba(163,32,32,.08)", border: "1px solid rgba(163,32,32,.3)", borderRadius: 8, padding: "8px 11px" }}>
          ⚠ {galat}
        </div>
      )}

      {pratinjau && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
            {pratinjau.terbaca} baris terbaca · {pratinjau.rows.length} siap dimasukkan
            {pratinjau.ditolak.length > 0 && <span style={{ color: "var(--danger-text)" }}> · {pratinjau.ditolak.length} ditolak</span>}
          </div>

          {/* Tanggal acuan WAJIB terlihat. Seluruh tanggal mulai pajang
              dihitung mundur dari sini; kalau acuannya salah, semuanya
              meleset serentak dan tidak ada satu pun galat yang muncul. */}
          {pratinjau.acuan && (
            <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginBottom: 6 }}>
              Tanggal laporan Nexa <b>{pratinjau.acuan}</b>. SN yang sudah tercatat akan diperbarui sesuai laporan ini.
            </div>
          )}

          {/* Brand tidak ada di berkas monitoring display — ia ditebak dari
              nama produk. Batas umur bisa berbeda per brand, jadi tebakan
              yang salah memasang batas yang salah. Harus diperiksa mata. */}
          {pratinjau.bentuk === "stok-serial" && (
            <div style={{ fontSize: 11.5, color: "#b06a12", background: "rgba(176,106,18,.08)", border: "1px solid rgba(176,106,18,.3)", borderRadius: 7, padding: "7px 10px", marginBottom: 8, lineHeight: 1.55 }}>
              Berkas ini tidak memuat kolom Brand. Brand <b>ditebak dari nama produk</b> —
              periksa kolom Brand di bawah sebelum memasukkan, karena batas umur pajang
              bisa berbeda per brand.
              {pratinjau.brandKosong > 0 && (
                <> <b>{pratinjau.brandKosong} unit tidak ketebak</b> dan brand-nya dibiarkan
                kosong — isi sendiri di daftar unit sesudah diimpor.</>
              )}
            </div>
          )}

          {pratinjau.cabangLain && Object.keys(pratinjau.cabangLain).length > 0 && (
            <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginBottom: 8 }}>
              Baris cabang lain dilewati:{" "}
              {Object.entries(pratinjau.cabangLain).map(([c, n]) => `${c} (${n})`).join(", ")}.
            </div>
          )}
          <div style={{ maxHeight: 190, overflow: "auto", border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
              <thead><tr>
                {["Brand", "Nama / Model", "Serial", "Umur Display", "Umur SN", "Mulai Pajang"].map((h) => (
                  <th key={h} style={{ textAlign: "left", padding: "5px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-faint)", fontWeight: 600 }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {pratinjau.rows.map((r, i) => (
                  <tr key={i}>
                    <td style={{ padding: "4px 8px" }}>
                      {r.brand ? (
                        <span title={r._brandDitebak ? "ditebak dari nama produk" : ""}>
                          {r.brand}{r._brandDitebak && <span style={{ color: "#b06a12" }}> ?</span>}
                        </span>
                      ) : (
                        <span style={{ color: "var(--danger-text)" }}>belum ada</span>
                      )}
                    </td>
                    <td style={{ padding: "4px 8px" }}>{r.model}</td>
                    <td style={{ padding: "4px 8px" }}>{r.serial_number || "-"}</td>
                    <td style={{ padding: "4px 8px" }}>
                      {r._umurDisplay == null ? "-" : `${r._umurDisplay} hr`}
                    </td>
                    <td style={{ padding: "4px 8px" }}>{r._umurSn == null ? "-" : `${r._umurSn} hr`}</td>
                    <td style={{ padding: "4px 8px" }}>{r.tanggal_pajang}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Baris yang ditolak DITAMPILKAN beserta sebabnya. Yang dibuang
              diam-diam akan dikira tidak pernah ada di berkasnya. */}
          {pratinjau.ditolak.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--text-faint)", lineHeight: 1.6 }}>
              {pratinjau.ditolak.map((d, i) => (
                <div key={i}>Baris {d.baris} — {d.isi}: <b>{d.sebab}</b></div>
              ))}
            </div>
          )}

          <button className="btn" style={{ marginTop: 10, fontSize: 12 }}
            disabled={!pratinjau.rows.length}
            onClick={() => onMasuk(pratinjau.rows)}>
            Masukkan {pratinjau.rows.length} unit ke daftar
          </button>
        </div>
      )}
    </div>
  );
}

export function DisplaySection({
  rows, perlakuanOpsi, kondisiOpsi, canEdit, uploadingIdx,
  onUpdate, onAdd, onRemove, onUploadFoto, onHapusFoto, onImpor, onReset,
  cabang, tanggalAudit, periodeLabel,
}) {
  const [filter, setFilter] = useState("all"); // "all" | "perhatian" | "belum"
  const [bukaImpor, setBukaImpor] = useState(false);

  // Reset HANYA bulan yang lagi dibuka — 1x confirm, pesannya menyebut bulannya
  // dan apa saja yang ikut terhapus.
  function handleResetClick() {
    if (!onReset) return;
    const bulan = periodeLabel || "bulan ini";
    if (!window.confirm(
      `Reset Monitoring Display cabang ${cabang} untuk ${bulan}?\n\n` +
      `Yang dihapus HANYA data ${bulan}: daftar unit, catatan kondisi, dan foto bulan ini. ` +
      `Unit yang baru didaftarkan di bulan ini dan belum punya riwayat bulan lain ikut dihapus. ` +
      `Data bulan lain dan cabang lain tidak tersentuh.\n\n` +
      `Lanjut?`
    )) return;
    onReset();
  }

  const unitDipajang = rows.filter((r) => !r.turun && !r.setelahBA);
  const dipajang = unitDipajang.length;
  const lewat = unitDipajang.filter((r) => r.status_umur === "Lewat Batas").length;
  const mendekati = unitDipajang.filter((r) => r.status_umur === "Mendekati Batas").length;
  const batasBelumDiketahui = unitDipajang.filter((r) => r.status_umur === "Belum diketahui").length;
  const belumDicek = rows.filter((r) => !r.kondisi_kode).length;

  const indexed = rows.map((row, i) => ({ row, i: row.indeksForm ?? i }));
  const shown =
    filter === "perhatian"
      ? indexed.filter(({ row }) => !row.setelahBA && (row.turun || ["Lewat Batas", "Mendekati Batas"].includes(row.status_umur)))
      : filter === "belum"
      ? indexed.filter(({ row }) => !row.kondisi_kode)
      : indexed;

  // Tandai semua unit yang belum dicek sebagai kondisi terbaik yang tersedia —
  // jawaban untuk "kalau memang masih sama, tinggal duplicate".
  function tandaiSemuaSama() {
    const terbaik = kondisiOpsi[0];
    if (!terbaik) return;
    indexed.forEach(({ row, i }) => {
      if (!row.kondisi_kode && !row.turun && !row.setelahBA) onUpdate(i, "kondisi_kode", terbaik.kode);
    });
  }

  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 20, marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
        <div style={{ fontWeight: 700, fontSize: 14 }}>🖥️ Monitoring Display</div>
        {canEdit && (
          <div style={{ display: "flex", gap: 8 }}>
            {belumDicek > 0 && (
              <button className="btn-ghost" onClick={tandaiSemuaSama} style={{ fontSize: 12 }}>
                ✓ Semua masih sama ({belumDicek})
              </button>
            )}
            <button className="btn-ghost" onClick={onAdd} style={{ fontSize: 12 }}>+ Tambah Unit</button>
            {onImpor && (
              <button className="btn-ghost" onClick={() => setBukaImpor((b) => !b)} style={{ fontSize: 12 }}>
                ⬆ Impor Excel
              </button>
            )}
            {onReset && rows.length > 0 && (
              <button className="btn-ghost" onClick={handleResetClick}
                style={{ fontSize: 12, color: "var(--danger-text)", borderColor: "var(--danger-text)" }}>
                🗑️ Reset bulan ini
              </button>
            )}
          </div>
        )}
      </div>

      {canEdit && bukaImpor && onImpor && (
        <PanelImpor onTutup={() => setBukaImpor(false)}
          cabang={cabang} tanggalAcuan={tanggalAudit}
          onMasuk={(rows) => { onImpor(rows); setBukaImpor(false); }} />
      )}

      {/* Ringkasan hidup — pola sama dengan ringkasan Stock Opname di atasnya */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 10, padding: "10px 16px", marginBottom: 14 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>
          {dipajang} unit dipajang
          {lewat > 0 && <> &middot; <span style={{ color: WARNA_STATUS["Lewat Batas"] }}>{lewat} lewat batas</span></>}
          {mendekati > 0 && <> &middot; <span style={{ color: WARNA_STATUS["Mendekati Batas"] }}>{mendekati} mendekati</span></>}
          {batasBelumDiketahui > 0 && <> &middot; {batasBelumDiketahui} belum ada batas umur</>}
          {lewat === 0 && mendekati === 0 && batasBelumDiketahui === 0 && dipajang > 0 && <> &middot; semua dalam batas umur</>}
          {tanggalAudit && <> &middot; per {tanggalAudit}</>}
        </span>
        {rows.length > 0 && (
          <div style={{ display: "flex", gap: 4, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: 3 }}>
            <FilterBtn aktif={filter === "all"} onClick={() => setFilter("all")} warna="#7c3aed">Semua ({rows.length})</FilterBtn>
            {(lewat + mendekati) > 0 && (
              <FilterBtn aktif={filter === "perhatian"} onClick={() => setFilter("perhatian")} warna="#a32020">Perlu perhatian ({lewat + mendekati})</FilterBtn>
            )}
            {belumDicek > 0 && (
              <FilterBtn aktif={filter === "belum"} onClick={() => setFilter("belum")} warna="#d98324">Belum dicek ({belumDicek})</FilterBtn>
            )}
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--text-faint)" }}>
          Belum ada unit display di {periodeLabel || "bulan ini"}. Klik &ldquo;+ Tambah Unit&rdquo; atau &ldquo;Impor Excel&rdquo; untuk mengisi.
          Tiap bulan dimulai kosong &mdash; daftar bulan lalu tidak ikut terbawa.
        </div>
      ) : shown.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--text-faint)" }}>Tidak ada unit yang cocok dengan saringan ini.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {shown.map(({ row, i }) => (
            <KartuUnit
              key={row.id || `baru-${i}`}
              row={row}
              idx={i}
              canEdit={canEdit}
              kondisiOpsi={kondisiOpsi}
              perlakuanOpsi={perlakuanOpsi}
              mengunggah={uploadingIdx === i}
              onUpdate={onUpdate}
              onRemove={onRemove}
              onUploadFoto={onUploadFoto}
              onHapusFoto={onHapusFoto}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function FilterBtn({ aktif, onClick, warna, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ border: "none", background: aktif ? warna : "transparent", color: aktif ? "#fff" : "var(--text-secondary)", fontSize: 11, fontWeight: 600, padding: "4px 10px", borderRadius: 6, cursor: "pointer" }}
    >
      {children}
    </button>
  );
}

function KartuUnit({ row, idx, canEdit, kondisiOpsi, perlakuanOpsi, mengunggah, onUpdate, onRemove, onUploadFoto, onHapusFoto }) {
  const umur = row.umur_hari;
  const warna = row.turun ? "#888" : warnaStatus(row.status_umur);
  const sisa = row.batas_hari == null ? null : row.batas_hari - umur;

  return (
    <div style={{ background: "var(--surface-alt)", padding: "12px 12px 12px 14px", borderRadius: 10, borderLeft: `3px solid ${warna}` }}>
      {row.setelahBA && <p style={{ fontSize: 12, color: WARNA_STATUS["Lewat Batas"] }}>Tanggal mulai pajang setelah batas BA. Sesuaikan tanggal untuk memasukkan unit ini.</p>}
      {row.umur_sn_hari != null && <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginBottom: 5 }}>Umur SN: {row.umur_sn_hari} hari</div>}

      {/* Baris identitas unit */}
      {row.baru ? (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr 1fr auto", gap: 8, alignItems: "center", marginBottom: 8 }}>
          <input className="input" placeholder="Brand *" value={row.brand} disabled={!canEdit}
            onChange={(e) => onUpdate(idx, "brand", e.target.value)} style={{ fontSize: 12.5 }} />
          <input className="input" placeholder="Model *" value={row.model} disabled={!canEdit}
            onChange={(e) => onUpdate(idx, "model", e.target.value)} style={{ fontSize: 12.5 }} />
          <input className="input" placeholder="Serial Number" value={row.serial_number} disabled={!canEdit}
            onChange={(e) => onUpdate(idx, "serial_number", e.target.value)} style={{ fontSize: 12.5 }} />
          {canEdit && (
            <span onClick={() => onRemove(idx)} title="Hapus baris"
              style={{ cursor: "pointer", color: "var(--danger-text)", fontSize: 18, textAlign: "center" }}>&times;</span>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
          <div>
            <span style={{ fontSize: 13.5, fontWeight: 700 }}>{row.brand} {row.model}</span>
            {row.serial_number && (
              <span style={{ fontSize: 11, color: "var(--text-faint)", marginLeft: 8 }}>SN {row.serial_number}</span>
            )}
            {row.program_brand && (
              <span style={{ fontSize: 10.5, fontWeight: 700, marginLeft: 8, padding: "2px 8px", borderRadius: 20, background: "#7c3aed22", color: "#7c3aed" }}>
                Program {row.program_nama}
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 11, color: "var(--text-faint)" }}>pajang {row.tanggal_pajang}</span>
            <span style={{ fontSize: 10.5, fontWeight: 700, padding: "3px 9px", borderRadius: 20, background: `${warna}22`, color: warna }}>
              Display {umur} hari
              {row.batas_hari != null && ` / ${row.batas_hari}`}
              {sisa != null && sisa < 0 && ` · lewat ${Math.abs(sisa)} hari`}
            </span>
          </div>
        </div>
      )}

      {/* Baris tambahan khusus unit baru: tanggal pajang, SKU, program */}
      {row.baru && (
        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto 1.4fr", gap: 8, alignItems: "center", marginBottom: 8 }}>
          <span style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>Mulai pajang</span>
          <input className="input" type="date" value={row.tanggal_pajang} disabled={!canEdit}
            onChange={(e) => onUpdate(idx, "tanggal_pajang", e.target.value)} style={{ fontSize: 12.5 }} />
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)", cursor: canEdit ? "pointer" : "default", whiteSpace: "nowrap" }}>
            <input type="checkbox" checked={row.program_brand} disabled={!canEdit}
              onChange={(e) => onUpdate(idx, "program_brand", e.target.checked)} />
            Program brand
          </label>
          <input className="input" placeholder={row.program_brand ? "Nama program *" : "Nama program"}
            value={row.program_nama} disabled={!canEdit || !row.program_brand}
            onChange={(e) => onUpdate(idx, "program_nama", e.target.value)} style={{ fontSize: 12.5 }} />
        </div>
      )}

      {/* Kondisi fisik kunjungan ini */}
      {!row.turun && (
        <div style={{ display: "grid", gridTemplateColumns: "auto 1.2fr 1.6fr auto", gap: 8, alignItems: "center" }}>
          <span style={{ fontSize: 11.5, color: "var(--text-secondary)", whiteSpace: "nowrap" }}>Kondisi</span>
          <select className="input" value={row.kondisi_kode} disabled={!canEdit}
            onChange={(e) => onUpdate(idx, "kondisi_kode", e.target.value)} style={{ fontSize: 12.5 }}>
            <option value="">— belum dicek —</option>
            {kondisiOpsi.map((k) => <option key={k.kode} value={k.kode}>{k.label}</option>)}
            <option value={OPSI_BARU}>+ Kondisi lain…</option>
          </select>
          <input className="input" placeholder="Catatan kondisi" value={row.kondisi_catatan} disabled={!canEdit}
            onChange={(e) => onUpdate(idx, "kondisi_catatan", e.target.value)} style={{ fontSize: 12.5 }} />
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {canEdit && (
              <label className="btn-ghost" style={{ fontSize: 11.5, cursor: "pointer", whiteSpace: "nowrap" }}>
                {mengunggah ? "Mengunggah…" : "📷 Foto"}
                <input type="file" accept="image/*,video/*" multiple hidden disabled={mengunggah}
                  onChange={(e) => { onUploadFoto(idx, e.target.files); e.target.value = ""; }} />
              </label>
            )}
            {canEdit && (
              <button type="button" className="btn-ghost" onClick={() => onUpdate(idx, "turun", true)}
                style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>
                ↓ Turunkan
              </button>
            )}
          </div>
        </div>
      )}

      {/* Kondisi baru — muncul kalau auditor memilih "+ Kondisi lain…" */}
      {!row.turun && row.kondisi_kode === OPSI_BARU && (
        <div style={{ marginTop: 8, padding: "10px 12px", background: "var(--surface)", border: "1px dashed var(--border)", borderRadius: 9 }}>
          <div style={{ display: "grid", gridTemplateColumns: "auto 1.6fr auto 1.4fr", gap: 8, alignItems: "center" }}>
            <span style={{ fontSize: 11.5, color: "var(--text-secondary)", whiteSpace: "nowrap" }}>Kondisi baru</span>
            <input className="input" placeholder="Tulis kondisinya, mis. Engsel longgar" value={row.kondisi_baru_label}
              disabled={!canEdit} onChange={(e) => onUpdate(idx, "kondisi_baru_label", e.target.value)} style={{ fontSize: 12.5 }} />
            <span style={{ fontSize: 11.5, color: "var(--text-secondary)", whiteSpace: "nowrap" }}>Setara dengan</span>
            <select className="input" value={row.kondisi_baru_setara} disabled={!canEdit}
              onChange={(e) => onUpdate(idx, "kondisi_baru_setara", e.target.value)} style={{ fontSize: 12.5 }}>
              <option value="">— pilih tingkat —</option>
              {kondisiOpsi.map((k) => <option key={k.kode} value={k.kode}>{k.label}</option>)}
            </select>
          </div>
          <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 7, lineHeight: 1.5 }}>
            Istilah ini otomatis masuk daftar pilihan setelah disimpan, jadi audit berikutnya
            tinggal memilihnya. <b>Setara dengan</b> menentukan nilainya dalam hitungan skor —
            tanpa itu unit ini tidak ikut dihitung.
          </div>
        </div>
      )}

      {/* Foto temuan */}
      {row.photos.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
          {row.photos.map((m, mi) => (
            <div key={mi} style={{ position: "relative" }}>
              {m.type === "video" ? (
                <video src={m.url} style={{ width: 60, height: 60, objectFit: "cover", borderRadius: 6 }} />
              ) : (
                <img src={m.url} alt="" style={{ width: 60, height: 60, objectFit: "cover", borderRadius: 6 }} />
              )}
              {canEdit && (
                <span onClick={() => onHapusFoto(idx, mi)}
                  style={{ position: "absolute", top: -6, right: -6, background: "var(--danger-text)", color: "#fff", width: 18, height: 18, borderRadius: "50%", fontSize: 12, lineHeight: "18px", textAlign: "center", cursor: "pointer" }}>&times;</span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Perlakuan pasca display — muncul begitu unit ditandai turun */}
      {row.turun && (
        <div style={{ marginTop: 8, paddingTop: 10, borderTop: "1px dashed var(--border)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-secondary)" }}>Perlakuan pasca display</span>
            {canEdit && row.masih_dipajang && (
              <button type="button" className="btn-ghost" onClick={() => onUpdate(idx, "turun", false)} style={{ fontSize: 11.5 }}>
                Batal turunkan
              </button>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1.6fr", gap: 8, alignItems: "center" }}>
            <select className="input" value={row.perlakuan_kode} disabled={!canEdit}
              onChange={(e) => onUpdate(idx, "perlakuan_kode", e.target.value)} style={{ fontSize: 12.5 }}>
              <option value="">— pilih perlakuan * —</option>
              {perlakuanOpsi.map((p) => <option key={p.kode} value={p.kode}>{p.label}</option>)}
              <option value={OPSI_BARU}>+ Perlakuan lain…</option>
            </select>
            <input className="input" type="text" inputMode="numeric" placeholder="Harga jual display"
              value={row.harga_jual_display} disabled={!canEdit || row.perlakuan_kode !== "dijual_display"}
              onChange={(e) => onUpdate(idx, "harga_jual_display", e.target.value.replace(/[^\d]/g, ""))}
              style={{ fontSize: 12.5 }} />
            <input className="input" placeholder="Catatan perlakuan" value={row.perlakuan_catatan} disabled={!canEdit}
              onChange={(e) => onUpdate(idx, "perlakuan_catatan", e.target.value)} style={{ fontSize: 12.5 }} />
          </div>
          {row.perlakuan_kode === OPSI_BARU && (
            <div style={{ marginTop: 8, padding: "10px 12px", background: "var(--surface)", border: "1px dashed var(--border)", borderRadius: 9 }}>
              <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 8, alignItems: "center" }}>
                <span style={{ fontSize: 11.5, color: "var(--text-secondary)", whiteSpace: "nowrap" }}>Perlakuan baru</span>
                <input className="input" placeholder="Tulis perlakuannya, mis. Dipinjamkan ke pameran" value={row.perlakuan_baru_label}
                  disabled={!canEdit} onChange={(e) => onUpdate(idx, "perlakuan_baru_label", e.target.value)} style={{ fontSize: 12.5 }} />
              </div>
              <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 7 }}>
                Otomatis masuk daftar pilihan setelah disimpan.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
