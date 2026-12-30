import { useState, useEffect } from "react";
import { supabase } from "../lib/supabaseClient";
import { sortBranches } from "../lib/branchOrder";
import { nowPeriode, periodeLabel, addMonthsToPeriod } from "../lib/sopConfig";

// Analisis Toko. Pertahankan kontrak audit_generic dan ekspor laporan bulanan.
const MODULE = "analisis_toko";

// ------------------------------------------------------------
// Konstanta & bank pertanyaan
// Catatan: id pertanyaan (L1.., S1.., A1..) JANGAN diubah agar data lama tetap terbaca.
// ------------------------------------------------------------

export const JENIS = {
  bulanan: {
    label: "Analisis rutin",
    hint: "Membaca kondisi menyeluruh toko pada kunjungan bulan ini.",
  },
  pendalaman: {
    label: "Pendalaman masalah",
    hint: "Menggali satu pola menonjol, seperti mismatch SN berulang atau selisih kas kecil.",
  },
  tiru_acuan: {
    label: "Tiru cabang acuan",
    hint: "Membandingkan kebiasaan harian cabang acuan yang rapi dengan cabang ini.",
  },
};

export const ASPEK = [
  "Stok & SN",
  "Selisih barang",
  "Kas kecil",
  "Kepatuhan SOP",
  "Gudang",
  "Display",
  "Service & teknisi",
  "Proses harian",
  "Store leader",
  "Tim",
  "Konteks toko",
];

export const SUMBER = [
  "Data KLA Radar",
  "Pengamatan",
  "Wawancara",
  "Info dari bos",
  "Dokumen",
];

export const PERTANYAAN_PEMANTIK = [
  { id: "p1", teks: "Apa yang berubah di toko ini dalam 3 bulan terakhir?" },
  { id: "p2", teks: "Di bagian mana toko ini paling berbeda dari toko lain yang mirip?" },
  { id: "p3", teks: "Kalau satu orang atau satu hal hilang dari toko ini, apa yang paling mudah rusak?" },
];

export const PEMBUKA =
  "Saya ingin berdiskusi sebentar mengenai kegiatan sehari-hari di toko, apa yang sudah berjalan baik, dan apa yang bisa kita tingkatkan bersama.";

export const PERTANYAAN = {
  leader: [
    { id: "L1", kel: "Gambaran umum", inti: true, teks: "Bagaimana kondisi toko bulan ini menurutmu? Apa yang berjalan baik, dan apa yang belum?" },
    { id: "L2", kel: "Gambaran umum", teks: "Kalau harus menyebut satu hal yang paling menyita waktumu, apa itu?" },
    { id: "L3", kel: "Kendala", inti: true, teks: "Apa kendala terbesar yang kamu hadapi sekarang?" },
    { id: "L4", kel: "Kendala", teks: "Ada hal yang sudah kamu laporkan ke pusat tapi belum ditanggapi?" },
    { id: "L5", kel: "Kendala", teks: "Ada hal di luar kendalimu yang mempengaruhi hasil toko? (alat, jumlah staf, kebijakan, pasokan)" },
    { id: "L6", kel: "Tim", inti: true, teks: "Bagaimana kondisi tim sekarang? Siapa yang paling bisa diandalkan, dan bagaimana kalau orang itu libur?" },
    { id: "L7", kel: "Tim", teks: "Ada anggota tim yang kesulitan menjalankan tugasnya? Apa yang menurutmu menyulitkannya?" },
    { id: "L8", kel: "Tim", teks: "Bagaimana anggota baru belajar cara kerja di sini?" },
    { id: "L9", kel: "Rutinitas dan stok", teks: "Ceritakan satu hari kerja biasa, dari buka sampai tutup." },
    { id: "L10", kel: "Rutinitas dan stok", inti: true, teks: "Terakhir kali ada selisih stok atau SN tidak cocok dengan sistem, apa yang terjadi? Bagaimana tahu dan menanganinya?" },
    { id: "L11", kel: "Tindak lanjut audit", inti: true, teks: "Dari hasil audit bulan lalu, apa yang sudah dikerjakan dan apa yang belum? Apa yang menghambat?" },
    { id: "L12", kel: "Penutup", inti: true, teks: "Apa yang ingin kamu sampaikan ke pusat atau ke tim audit?" },
    { id: "L13", kel: "Penutup", teks: "Kalau satu hal bisa diubah bulan depan, apa itu?" },
  ],
  sales: [
    { id: "S1", kel: "Pembuka", teks: "Sudah berapa lama di sini, dan tugas harianmu apa?" },
    { id: "S2", kel: "Kendala", inti: true, teks: "Apa yang paling menyulitkan dalam pekerjaanmu minggu ini?" },
    { id: "S3", kel: "Stok", inti: true, teks: "Kalau barang masuk, apa yang kamu lakukan pertama kali? Kapan dan bagaimana SN dicatat?" },
    { id: "S4", kel: "Stok", inti: true, teks: "Kalau barang di rak tidak sama dengan sistem, biasanya bagaimana?" },
    { id: "S5", kel: "SOP", inti: true, teks: "Ada bagian SOP yang sulit dijalankan atau tidak jelas? Yang mana?" },
    { id: "S6", kel: "Dukungan", inti: true, teks: "Kalau ada kesulitan, kamu biasanya tanya ke siapa?" },
    { id: "S7", kel: "Fasilitas", teks: "Ada alat atau fasilitas yang sering bermasalah?" },
    { id: "S8", kel: "Penutup", inti: true, teks: "Kalau kamu bisa mengubah satu hal di toko ini, apa itu?" },
  ],
  acuan: [
    { id: "A1", kel: "Kebiasaan acuan", inti: true, teks: "Apa yang kalian lakukan setiap hari supaya stok dan SN tetap sesuai?" },
    { id: "A2", kel: "Kebiasaan acuan", inti: true, teks: "Kalau ada selisih, apa yang terjadi pertama kali?" },
    { id: "A3", kel: "Kebiasaan acuan", inti: true, teks: "Kalau ada anggota baru, bagaimana mereka diajari cara kerja di sini?" },
    { id: "A4", kel: "Kebiasaan acuan", inti: true, teks: "Apa yang berubah dan apa yang tetap setelah leader diganti?" },
    { id: "A5", kel: "Kebiasaan acuan", inti: true, teks: "Kebiasaan mana yang kalau dihentikan, toko ini akan cepat kacau?" },
    { id: "A6", kel: "Serah terima leader", teks: "(Leader) Apa yang diwariskan saat serah terima, dan apa yang kamu pertahankan? Kenapa?" },
  ],
};

// Pertanyaan universal lama (U1–U6) dipertahankan untuk riwayat jawaban.
const PERTANYAAN_UNIVERSAL_LAMA = [
  { id: "U1", inti: true, teks: "Menurutmu, bagaimana pekerjaan di toko ini berjalan belakangan ini? Apa yang sudah berjalan baik?" },
  { id: "U2", inti: true, teks: "Apakah ada kendala dalam pekerjaan sehari-hari? Jika ada, boleh ceritakan?" },
  { id: "U3", inti: true, teks: "Apa yang menurutmu perlu dipertahankan atau ditingkatkan dari cara kerja di toko ini?" },
  { id: "U4", inti: false, teks: "Bagaimana biasanya kamu menjalankan dan memastikan pekerjaanmu selesai dengan baik?" },
  { id: "U5", inti: false, teks: "Bagaimana pembagian tugas dan koordinasi tim dalam pekerjaan sehari-hari?" },
  { id: "U6", inti: false, teks: "Apakah ada perubahan atau dukungan yang memengaruhi pekerjaanmu akhir-akhir ini? Jika ada, bagaimana pengaruhnya?" },
];

// ID baru untuk redaksi baru: tidak mengubah arti jawaban yang sudah tersimpan.
const PERTANYAAN_UMUM_SEBELUMNYA = [
  { id: "Q1", inti: true, teks: "Bagaimana kondisi dan aktivitas toko belakangan ini menurutmu?" },
  { id: "Q2", inti: true, teks: "Apa yang sudah berjalan baik dan apakah ada kendala dalam pekerjaan sehari-hari?" },
  { id: "Q3", inti: true, teks: "Apa yang menurutmu perlu dipertahankan atau ditingkatkan dari cara kerja toko saat ini?" },
];

const PERTANYAAN_PERAN_SEBELUMNYA = {
  leader: [
    { id: "PL1", inti: false, khusus: true, teks: "Bagaimana kamu memastikan kegiatan operasional toko berjalan sesuai harapan?" },
    { id: "PL2", inti: false, khusus: true, teks: "Bagaimana kamu mengatur pembagian tugas dan koordinasi tim?" },
    { id: "PL3", inti: false, khusus: true, teks: "Dukungan apa yang menurutmu diperlukan agar operasional toko berjalan lebih baik?" },
  ],
  sales: [
    { id: "PS1", inti: false, khusus: true, teks: "Bagaimana biasanya kamu menjalankan pekerjaan sehari-hari?" },
    { id: "PS2", inti: false, khusus: true, teks: "Bagaimana komunikasi dan koordinasi dengan Leader serta rekan kerja selama ini?" },
    { id: "PS3", inti: false, khusus: true, teks: "Apa yang membantu kamu menjalankan pekerjaan dengan baik?" },
  ],
};

export const PERTANYAAN_UNIVERSAL = [
  { id: "NQ1", inti: true, teks: "Bagaimana kondisi toko belakangan ini?" },
  { id: "NQ2", inti: true, teks: "Selama bekerja di sini, apa saja yang sudah berjalan dengan baik? Apakah ada kendala yang dihadapi?" },
  { id: "NQ3", inti: true, teks: "Menurutmu, apa yang perlu dipertahankan atau ditingkatkan dari cara kerja di toko ini?" },
];
export const PERTANYAAN_PERAN = {
  leader: [
    { id: "NL1", khusus: true, teks: "Bagaimana biasanya kegiatan operasional toko dipantau sehari-hari?" },
    { id: "NL2", khusus: true, teks: "Bagaimana pembagian tugas dan kerja sama tim selama ini?" },
    { id: "NL3", khusus: true, teks: "Dukungan apa yang sekiranya dapat membantu kegiatan operasional toko?" },
  ],
  sales: [
    { id: "NS1", khusus: true, teks: "Boleh ceritakan bagaimana aktivitas pekerjaan sehari-hari di toko?" },
    { id: "NS2", khusus: true, teks: "Bagaimana komunikasi dan kerja sama dengan Leader dan rekan kerja selama ini?" },
    { id: "NS3", khusus: true, teks: "Apa saja yang membantu pekerjaan sehari-hari agar berjalan lebih baik?" },
  ],
  pelanggan: [
    { id: "CP4", khusus: true, teks: "Apakah informasi yang diberikan membantu Bapak/Ibu menentukan pilihan?" },
    { id: "CP5", khusus: true, teks: "Apa yang menjadi pertimbangan Bapak/Ibu memilih toko ini?" },
    { id: "CP6", khusus: true, teks: "Jika pernah berkunjung sebelumnya, bagaimana pengalaman kali ini dibandingkan kunjungan sebelumnya?" },
  ],
};
export const PERTANYAAN_PELANGGAN = [
  { id: "CP1", inti: true, teks: "Bagaimana pengalaman Bapak/Ibu selama berkunjung ke toko ini?" },
  { id: "CP2", inti: true, teks: "Bagaimana pelayanan dan informasi produk yang Bapak/Ibu terima?" },
  { id: "CP3", inti: true, teks: "Apakah ada hal yang berkesan atau menurut Bapak/Ibu bisa ditingkatkan?" },
];
export const PERTANYAAN_LANJUTAN = [
  "Boleh ceritakan lebih lanjut?",
  "Biasanya seperti apa prosesnya?",
  "Apakah ada contoh kejadiannya?",
  "Selama ini bagaimana cara mengatasinya?",
  "Menurutmu, apa yang bisa membantu?",
  "Apakah ada hal lain yang ingin disampaikan?",
];
const PEMBUKA_PELANGGAN = "Kami ingin memahami pengalaman Bapak/Ibu saat berkunjung. Jika berkenan, boleh berbagi pengalaman sebentar? Tidak perlu menyebutkan nama.";

export const DIAMATI = [
  "Alur barang masuk & pencocokan SN fisik vs surat jalan sebelum masuk rak",
  "Serah terima kas kecil, kelengkapan nota, & posisi saldo saat buka/tutup",
  "Kondisi gudang: penataan box, kelembaban, serta potensi barang tertukar",
  "Kondisi display laptop, aksesoris, kelengkapan pricetag, & kebersihan area",
  "Pencatatan & identitas unit service pelanggan di meja teknisi",
  "Briefing pagi & koordinasi tim saat jam ramai",
];

export const TEMA_UMUM = [
  "Scan / pencatatan SN",
  "Pengelolaan kas kecil",
  "Penataan gudang",
  "Alat / fasilitas",
  "Jumlah staf / beban kerja",
  "SOP tidak jelas",
  "Pelatihan anggota baru",
  "Serah terima shift",
  "Komunikasi dengan pusat",
  "Tindak lanjut temuan",
];

export const CONTOH_HIPOTESIS = [
  [
    "Input barang <24 jam patuh, tapi SN fisik sering tertukar dengan sistem",
    "Scan SN tidak dilakukan per unit saat barang dipindahkan ke rak gudang",
    "Benar jika box di rak tidak urut SN; salah jika SN acak terjadi pada barang lama",
  ],
  [
    "Saldo kas kecil minus dan pengeluaran melampaui limit bulanan",
    "Ada talangan operasional mendadak atau nota reimburse telat diajukan",
    "Benar jika ditemukan nota belum diklaim; salah jika pengeluaran rutin memang melebihi plafon",
  ],
  [
    "Jawaban tim berbeda-beda saat ditanya alur penerimaan barang",
    "SOP penerimaan barang tidak dipahami seragam oleh staf baru",
    "Benar jika praktik tiap shift berbeda; salah jika aturan tertulis memang belum ada",
  ],
];

export const OPSI_TIRU = [
  ["ya", "Ya, kebiasaan"],
  ["pendampingan", "Perlu pendampingan"],
  ["konteks", "Tidak, konteks"],
  ["belum", "Belum tahu"],
];

export const STATUS_HIPOTESIS = [
  ["belum", "Belum diuji"],
  ["didukung", "Didukung"],
  ["sebagian", "Didukung sebagian"],
  ["gugur", "Gugur"],
];

// Alur analisis sesuai urutan kerja auditor di lapangan
export const LANGKAH = [
  {id:"temuan",label:"1. Catatan audit",ringkas:"Mulai dari fakta yang diperiksa dan sumbernya. Hasil yang sesuai juga bisa menjadi fakta."},
  {id:"pendalaman",label:"2. Analisis dan kesimpulan",ringkas:"Tulis kesimpulan sesuai lingkup bukti. Buka wawancara, hipotesis atau evaluasi pengendalian hanya jika relevan."},
  {id:"kesimpulan",label:"3. Tinjau dan simpan",ringkas:"Simpan draf kapan saja. Periksa bukti dan anonimitas ringkasan wawancara sebelum mengonfirmasi untuk laporan bulanan."},
];

export const POLA_PIKIR = [
  ["Temuan adalah gejala, bukan akar masalah", "Angka mismatch atau kas minus menunjukkan apa yang terjadi; tugas analisis adalah menemukan alur kerja yang menyebabkannya."],
  ["Periksa kecukupan bukti", "Gabungkan angka laporan, pengamatan fisik, dan wawancara. Bukti langsung yang memadai dapat menetapkan fakta; akar penyebab memerlukan bukti yang relevan."],
  ["Uji dugaan dengan bukti penggugur", "Jangan hanya mencari bukti yang membenarkan dugaan awal; cari juga tanda yang bisa menggugurkannya."],
  ["Tanyakan kejadian nyata", "Meminta cerita kejadian terakhir jauh lebih akurat daripada menanyakan apakah tim patuh SOP."],
  ["Fokus pada proses, bukan watak orang", "Catat perilaku atau alur kerja yang terlihat, hindari label sifat pribadi."],
];

export const EMPAT_LAPIS = [
  ["Hasil", "Indikator performa", "Skor SOP, Kesehatan Stok, Kas Kecil, Service Ratio"],
  ["Proses", "Alur kerja harian", "Cara terima barang, scan SN, serah terima kas, penataan gudang"],
  ["Orang", "Kebiasaan & peran tim", "Kontrol store leader, pembagian shift, pendampingan staf baru"],
  ["Konteks", "Kondisi situasional", "Usia toko, masa jabatan leader, jumlah staf, renovasi"],
];

export const STANDAR = [
  "Pisahkan Fakta (ada bukti/data terverifikasi) dan Dugaan (kesimpulan sementara auditor).",
  "Gunakan bukti yang memadai untuk setiap kesimpulan; triangulasi jika diperlukan.",
  "Wawancara dicatat dengan kode (Leader, Sales A, Pelanggan A), bukan nama asli.",
  "Setiap hipotesis mencantumkan indikator jika benar dan jika salah untuk mencegah bias konfirmasi.",
  "Ukuran keberhasilan rencana uji ditetapkan sebelum penerapan dimulai.",
  "Cantumkan batas bukti (jumlah kunjungan dan siapa yang belum sempat diwawancarai).",
  "Hanya analisis yang sudah dicentang konfirmasi auditor yang dibawa ke presentasi manajemen.",
];

export const SUMBER_HIPOTESIS = [
  ["Perubahan terbaru", "Pergantian leader, staf baru, renovasi, atau sistem baru."],
  ["Kontras antar sumber", "Skor SOP tinggi tetapi masih ada mismatch SN atau kas kecil minus."],
  ["Titik rawan alur kerja", "Proses dari barang datang, scan SN, masuk rak, penjualan, hingga setor kas."],
  ["Cabang acuan", "Kebiasaan harian cabang 100% SOP & Stok yang belum berjalan di cabang ini."],
];

// ------------------------------------------------------------
// Struktur data & fungsi murni
// ------------------------------------------------------------

function uid() {
  return (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// Tambahan opsional dalam JSON data analisis yang sama; tanpa migrasi tabel.
export const AREA_PENGENDALIAN = ["Persediaan", "Keuangan", "Operasional", "Aset & keamanan", "Display", "Service", "Tim & koordinasi", "Lainnya"];
export const KECUKUPAN_KONTROL = [["belum", "Belum diuji"], ["memadai", "Memadai"], ["sebagian", "Sebagian memadai"], ["tidak", "Tidak memadai"]];
export const PELAKSANAAN_KONTROL = [["belum", "Belum diuji"], ["konsisten", "Konsisten pada sampel"], ["tidak", "Tidak konsisten pada sampel"]];
export const VALIDASI_PRAKTIK = [["indikasi", "Indikasi awal"], ["sebagian", "Teruji sebagian"], ["validasi", "Tervalidasi pada lingkup uji"]];
export const CAKUPAN_PRAKTIK = [["belum", "Belum ditentukan"], ["sendiri", "Cabang sendiri"], ["tertentu", "Cabang tertentu"], ["seluruh", "Seluruh cabang (usulan)"]];
export const SUMBER_PRAKTIK = ["Data KLA Radar", "Pengamatan", "Wawancara", "Dokumen"];
const teksIsi = (v) => typeof v === "string" ? v.trim() : "";
const opsiValid = (v, opsi, fallback) => opsi.some(([k]) => k === v) ? v : fallback;
const daftarId = (v) => Array.isArray(v) ? [...new Set(v.filter(x => typeof x === "string" && x))] : [];
const labelOpsi = (v, opsi) => opsi.find(([k]) => k === v)?.[1] || "Belum ditentukan";

export function freshEvaluasiPengendalian(id = uid()) {
  return { id, area: "", proses: "", faktaIds: [], kontrol: "", kecukupan: "belum", pelaksanaan: "belum", bukti: "", kesimpulan: "" };
}
export function freshBestPractice(id = uid()) {
  return { id, area: "", praktik: "", faktaIds: [], sumber: [], bukti: "", manfaat: "", validasi: "indikasi", cakupan: "belum", catatan: "" };
}
function normalisasiBaris(raw, factory, jenis) {
  if (!Array.isArray(raw)) return [];
  const ids = new Set();
  return raw.filter(x => x && typeof x === "object" && !Array.isArray(x)).map((x, i) => {
    let id = teksIsi(x.id) || `${jenis}-${i + 1}`;
    while (ids.has(id)) id += "-ulang";
    ids.add(id);
    const f = factory(id);
    const out = { ...x, ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === "string" ? (typeof x[k] === "string" ? x[k] : v) : v])), id, faktaIds: daftarId(x.faktaIds) };
    if (jenis === "kontrol") {
      out.kecukupan = opsiValid(x.kecukupan, KECUKUPAN_KONTROL, "belum");
      out.pelaksanaan = opsiValid(x.pelaksanaan, PELAKSANAAN_KONTROL, "belum");
    } else {
      out.sumber = daftarId(x.sumber).filter(v => SUMBER_PRAKTIK.includes(v));
      out.validasi = opsiValid(x.validasi, VALIDASI_PRAKTIK, "indikasi");
      out.cakupan = opsiValid(x.cakupan, CAKUPAN_PRAKTIK, "belum");
    }
    return out;
  });
}
function normalisasiPengendalian(raw) { return normalisasiBaris(raw, freshEvaluasiPengendalian, "kontrol"); }
function normalisasiBestPractice(raw) { return normalisasiBaris(raw, freshBestPractice, "praktik"); }

export function masalahPengendalian(x, fakta = []) {
  if (!teksIsi(x.area) || !teksIsi(x.proses) || !teksIsi(x.kontrol)) return "Isi area, proses, dan pengendalian yang tersedia (atau tulis belum diketahui).";
  if ((x.kecukupan !== "belum" || x.pelaksanaan !== "belum") && !teksIsi(x.bukti)) return "Jelaskan bukti dan lingkup pengujian sebelum menilai pengendalian.";
  if (daftarId(x.faktaIds).some(id => !fakta.some(f => f.id === id && teksIsi(f.isi)))) return "Ada catatan terkait yang dihapus atau kosong. Periksa kembali tautannya.";
  return "";
}
export function masalahBestPractice(x, fakta = []) {
  if (!teksIsi(x.area) || !teksIsi(x.praktik) || !x.sumber?.length) return "Isi area, praktik kerja, dan sumber informasi.";
  if (x.validasi !== "indikasi" && !teksIsi(x.bukti)) return "Jelaskan bukti efektivitas dan lingkup uji sebelum memilih status teruji.";
  if (daftarId(x.faktaIds).some(id => !fakta.some(f => f.id === id && teksIsi(f.isi)))) return "Ada catatan terkait yang dihapus atau kosong. Periksa kembali tautannya.";
  return "";
}
// Simpan draf tetap boleh. Konfirmasi final meminta bagian yang ditambahkan dilengkapi.
export function masalahKonfirmasiAnalisis(data) {
  const fakta = data.fakta || [];
  const kontrol = data.evaluasiPengendalian || [];
  const praktik = data.bestPractice || [];
  for (let i = 0; i < kontrol.length; i++) {
    const pesan = masalahPengendalian(kontrol[i], fakta);
    if (pesan) return `Evaluasi pengendalian ${i + 1}: ${pesan}`;
  }
  for (let i = 0; i < praktik.length; i++) {
    const pesan = masalahBestPractice(praktik[i], fakta);
    if (pesan) return `Best Practice ${i + 1}: ${pesan}`;
  }
  const adaCatatan = fakta.some(f => teksIsi(f.isi)) || (data.insightWawancara || []).some(x => teksIsi(x.ringkasan)) || kontrol.some(x => teksIsi(x.bukti)) || praktik.length > 0;
  if (!teksIsi(data.kesimpulan) || !adaCatatan) return "Isi kesimpulan dan minimal satu catatan audit, insight, bukti pengendalian, atau praktik kerja yang dicatat.";
  return "";
}

export function freshAnalisis() {
  return {
    jenis: "bulanan",
    tanggal: "",
    konteks: { leader: "", leaderSejak: "", usiaToko: "", ukuran: "", jumlahStaf: "", perubahan: "" },
    acuanId: "",
    acuanCatatan: "Ditetapkan sebagai cabang acuan.",
    pemantik: { p1: "", p2: "", p3: "" },
    fakta: [],
    pola: "",
    wawancara: [],
    ringkasanWawancaraPpt: "",
    insightWawancara: [],
    evaluasiPengendalian: [],
    bestPractice: [],
    hipotesis: [],
    kebiasaan: [],
    rencana: { dipilih: "", pendamping: "", durasi: "", ukuran: "" },
    kesimpulan: "",
    keyakinan: "dugaan",
    diminta: "",
    eskalasi: false,
    rencanaTambahan: [],
    topikAnalisis: [],
    pptRingkas: "",
    versiWorkspace: 3,
    belumDiketahui: [],
    dikonfirmasi: false,
  };
}

export function normalizeAnalisis(raw) {
  const f = freshAnalisis();
  if (!raw || typeof raw !== "object") return f;
  return {
    ...f,
    ...raw,
    versiWorkspace: raw.versiWorkspace || 2,
    eskalasi: raw.eskalasi ?? !!raw.diminta?.trim(),
    rencanaTambahan: Array.isArray(raw.rencanaTambahan) ? raw.rencanaTambahan : [],
    topikAnalisis: Array.isArray(raw.topikAnalisis) ? raw.topikAnalisis : [],
    konteks: { ...f.konteks, ...(raw.konteks || {}) },
    pemantik: { ...f.pemantik, ...(raw.pemantik || {}) },
    rencana: { ...f.rencana, ...(raw.rencana || {}) },
    fakta: barisCatatanLama(raw.fakta),
    insightWawancara: Array.isArray(raw.insightWawancara) ? raw.insightWawancara : [],
    evaluasiPengendalian: normalisasiPengendalian(raw.evaluasiPengendalian),
    bestPractice: normalisasiBestPractice(raw.bestPractice),
    wawancara: Array.isArray(raw.wawancara) ? raw.wawancara : [],
    hipotesis: Array.isArray(raw.hipotesis) ? raw.hipotesis : [],
    kebiasaan: Array.isArray(raw.kebiasaan) ? raw.kebiasaan : [],
    belumDiketahui: Array.isArray(raw.belumDiketahui) ? raw.belumDiketahui : [],
  };
}

export function kodeBerikut(wawancara, peran) {
  const kode = new Set((wawancara || []).map(w=>w.kode));
  let i = 0, calon;
  do {
    calon = peran === "leader" ? (i ? "Leader " + (i+1) : "Leader")
      : (peran === "pelanggan" ? "Pelanggan " : "Sales ") + String.fromCharCode(65 + i%26) + (i>=26 ? Math.floor(i/26)+1 : "");
    i++;
  } while (kode.has(calon));
  return calon;
}

export function hitungTema(wawancara) {
  const peta = new Map();
  (wawancara || []).forEach((w) => {
    Object.entries(w.jawaban || {}).forEach(([qid, j]) => {
      const nama = String(j?.tema || "").trim();
      if (!nama || !teksIsi(j.teks)) return;
      const key = nama.toLowerCase();
      if (!peta.has(key)) peta.set(key, { tema: nama, orang: new Set(), kutipan: [] });
      const e = peta.get(key);
      e.orang.add(w.id);
      if (j.teks && j.teks.trim()) e.kutipan.push({ kode: w.kode, qid, teks: j.teks.trim() });
    });
  });
  return [...peta.values()]
    .map((e) => ({ tema: e.tema, orang: e.orang.size, kutipan: e.kutipan }))
    .sort((a, b) => b.orang - a.orang || a.tema.localeCompare(b.tema));
}

export function hitungSumberIndependen(data) {
  const setSumber = new Set();
  (data.fakta || []).forEach((f) => {
    if (f.isi && f.isi.trim() && f.sumber) setSumber.add(f.sumber);
  });
  const adaWawancara = (data.wawancara || []).some((w) =>
    teksIsi(w.tambahan) || Object.values(w.jawaban || {}).some((j) => teksIsi(j?.teks))
  );
  if (adaWawancara || teksIsi(data.ringkasanWawancaraPpt) ||
      (data.insightWawancara || []).some(x=>teksIsi(x.ringkasan))) setSumber.add("Wawancara");
  return [...setSumber];
}

export function bankPertanyaan(jenis, peran, versi) {
  const khusus = PERTANYAAN_PERAN[peran] || [];
  const umum = peran === "pelanggan" ? PERTANYAAN_PELANGGAN : PERTANYAAN_UNIVERSAL;
  return versi === "inti" ? [...umum] : [...umum, ...khusus];
}

export function pertanyaanWawancara(jenis, w, versi) {
  const adaIsi = id => Boolean(w.jawaban?.[id]?.teks || w.jawaban?.[id]?.tema);
  const aktif = bankPertanyaan(jenis, w.peran, "lengkap");
  const daftar = aktif.filter(q => versi === "lengkap" || q.inti || adaIsi(q.id));
  // Jawaban lama (termasuk U1–U6) tetap tampil bersama redaksi ASLI.
  // Pertanyaan khusus yang telah dijawab juga tidak hilang saat kembali ke Ringkas.
  const aktifIds = new Set(aktif.map(q => q.id));
  const riwayat = [...PERTANYAAN.leader, ...PERTANYAAN.sales, ...PERTANYAAN.acuan,
    ...PERTANYAAN_UNIVERSAL_LAMA, ...PERTANYAAN_UMUM_SEBELUMNYA, ...PERTANYAAN_PERAN_SEBELUMNYA.leader, ...PERTANYAAN_PERAN_SEBELUMNYA.sales]
    .filter(q => !aktifIds.has(q.id) && adaIsi(q.id)).map(q => ({ ...q, riwayat: true }));
  return [...daftar, ...(w.pertanyaanTambahan || []), ...riwayat];
}

const LABEL_KEYAKINAN = { fakta: "Fakta", dugaan: "Dugaan" };

export function buatRingkasan({ data, namaCabang, periode, namaAcuan }) {
  const d = normalizeAnalisis(data);
  const L = [];
  L.push(`ANALISIS TOKO — ${namaCabang} (${periode})`);
  L.push(`Jenis: ${JENIS[d.jenis]?.label || d.jenis}${d.tanggal ? ` | Kunjungan: ${d.tanggal}` : ""}`);
  if (namaAcuan) L.push(`Cabang acuan: ${namaAcuan}${d.acuanCatatan ? ` (${d.acuanCatatan})` : ""}`);

  const k = d.konteks;
  const kons = [
    k.leader && `leader ${k.leader}${k.leaderSejak ? ` (sejak ${k.leaderSejak})` : ""}`,
    k.usiaToko && `usia toko ${k.usiaToko}`,
    k.ukuran && `ukuran ${k.ukuran}`,
    k.jumlahStaf && `${k.jumlahStaf} staf`,
    k.perubahan && `perubahan terakhir: ${k.perubahan}`,
  ].filter(Boolean);
  if (kons.length) L.push(`Konteks: ${kons.join("; ")}`);

  const fakta = d.fakta.filter((f) => f.isi && f.isi.trim());
  const barisFakta = (f) => `- ${teksIsi(f.aspek) ? "["+teksIsi(f.aspek)+"] " : ""}${f.isi.trim()} (${teksIsi(f.sumber) || "sumber belum dicatat"})${f.menonjol ? " *menonjol*" : ""}`;
  const f1 = fakta.filter((f) => f.kepastian !== "dugaan");
  const f2 = fakta.filter((f) => f.kepastian === "dugaan");
  if (f1.length) { L.push("", "YANG DIKETAHUI (FAKTA)"); f1.forEach((f) => L.push(barisFakta(f))); }
  if (f2.length) { L.push("", "DUGAAN AWAL"); f2.forEach((f) => L.push(barisFakta(f))); }
  if (d.pola.trim()) L.push("", "POLA / PERUBAHAN", d.pola.trim());
  if (teksIsi(d.pptRingkas)) L.push("", "RINGKASAN KHUSUS PPT", teksIsi(d.pptRingkas));
  // Teks wawancara yang sedang disunting dapat memuat salinan jawaban.
  // Tampilkan hanya di pratinjau auditor, di luar teks yang disalin.

  const orang = d.wawancara.filter((w) => teksIsi(w.tambahan) || Object.values(w.jawaban || {}).some((j) => teksIsi(j?.teks)));
  const tema = hitungTema(d.wawancara).filter((t) => t.orang >= 2);
  if (tema.length) {
    L.push("", "TEMA YANG DISEBUT LEBIH DARI SATU ORANG");
    tema.forEach((t) => L.push(`- ${t.tema} (${t.orang} orang)`));
  }

  const insight = d.insightWawancara.filter(x => x.laporan && x.ringkasan?.trim());
  if (insight.length) {
    L.push("", "INSIGHT WAWANCARA (TERPISAH DARI TEMUAN AUDIT)");
    insight.forEach(x => {
      L.push(`- [${x.jenis || "Informasi"}] ${x.ringkasan.trim()} — ${x.validasi || "Disampaikan narasumber"}`);
      if (x.divisi) L.push(`  Divisi tujuan: ${x.divisi}`);
    });
  }
  const hip = d.hipotesis.filter((h) => h.teks && h.teks.trim());
  if (hip.length) {
    L.push("", "HIPOTESIS DAN HASIL UJI");
    const lbl = Object.fromEntries(STATUS_HIPOTESIS);
    hip.forEach((h, i) => {
      L.push(`${i + 1}. ${h.teks.trim()} — ${lbl[h.status] || h.status}`);
      if (h.bukti && h.bukti.trim()) L.push(`   Bukti: ${h.bukti.trim()}`);
    });
  }

  const keb = d.kebiasaan.filter((x) => x.kebiasaan && x.kebiasaan.trim());
  if (keb.length) {
    const lbl = Object.fromEntries(OPSI_TIRU);
    L.push("", "KEBIASAAN YANG DIBANDINGKAN");
    keb.forEach((x) =>
      L.push(`- ${x.kebiasaan.trim()}: acuan "${(x.diAcuan || "-").trim()}", cabang ini "${(x.diCabang || "-").trim()}" -> ${lbl[x.bisaDitiru] || "-"}`)
    );
  }

  const kontrol = d.evaluasiPengendalian.filter(x => teksIsi(x.proses) || teksIsi(x.kontrol));
  const praktik = d.bestPractice.filter(x => teksIsi(x.praktik));
  const catatanTerkait = (x) => daftarId(x.faktaIds).map(id => {
    const i = d.fakta.findIndex(f => f.id === id && teksIsi(f.isi));
    return i < 0 ? "catatan tidak tersedia" : `catatan ${i + 1} (${d.fakta[i].aspek || "tanpa aspek"}, ${d.fakta[i].kepastian === "dugaan" ? "dugaan" : "fakta"})`;
  }).join(", ");
  if (kontrol.length) {
    L.push("", "EVALUASI PENGENDALIAN INTERNAL");
    kontrol.forEach(x => {
      L.push(`- [${x.area || "Belum dipilih"}] ${x.proses || "Proses belum diisi"}`);
      L.push(`  Pengendalian: ${teksIsi(x.kontrol) || "Belum dicatat"}`);
      L.push(`  Kecukupan: ${labelOpsi(x.kecukupan, KECUKUPAN_KONTROL)} | Pelaksanaan: ${labelOpsi(x.pelaksanaan, PELAKSANAAN_KONTROL)}`);
      if (catatanTerkait(x)) L.push(`  Rujukan: ${catatanTerkait(x)}`);
      if (teksIsi(x.bukti)) L.push(`  Bukti/lingkup uji: ${teksIsi(x.bukti)}`);
      if (teksIsi(x.kesimpulan)) L.push(`  Catatan auditor: ${teksIsi(x.kesimpulan)}`);
      if (masalahPengendalian(x, d.fakta)) L.push("  Draf belum lengkap — jangan dianggap hasil uji final.");
    });
  }
  if (praktik.length) {
    L.push("", "BEST PRACTICE / PRAKTIK KERJA POSITIF");
    praktik.forEach(x => {
      L.push(`- [${x.area || "Belum dipilih"}] ${teksIsi(x.praktik)}`);
      L.push(`  Validasi: ${labelOpsi(x.validasi, VALIDASI_PRAKTIK)} | Potensi penerapan: ${labelOpsi(x.cakupan, CAKUPAN_PRAKTIK)}`);
      if (x.sumber.length) L.push(`  Sumber: ${x.sumber.join(", ")}`);
      if (catatanTerkait(x)) L.push(`  Rujukan: ${catatanTerkait(x)}`);
      if (teksIsi(x.bukti)) L.push(`  Bukti/lingkup uji: ${teksIsi(x.bukti)}`);
      if (teksIsi(x.manfaat)) L.push(`  Manfaat yang diamati/diharapkan: ${teksIsi(x.manfaat)}`);
      if (teksIsi(x.catatan)) L.push(`  Catatan auditor: ${teksIsi(x.catatan)}`);
      if (masalahBestPractice(x, d.fakta)) L.push("  Draf belum lengkap — jangan dianggap praktik tervalidasi.");
    });
  }

  const r = d.rencana;
  if ([r.dipilih,r.ukuran,r.pendamping,r.durasi].some(v=>String(v??"").trim())) {
    L.push("", "RENCANA UJI");
    if (r.dipilih.trim()) L.push(`Kebiasaan yang dicoba: ${r.dipilih.trim()}`);
    if (r.pendamping.trim()) L.push(`Pendamping: ${r.pendamping.trim()}`);
    if (String(r.durasi).trim()) L.push(`Durasi: ${String(r.durasi).trim()} minggu`);
    if (r.ukuran.trim()) L.push(`Ukuran berhasil: ${r.ukuran.trim()}`);
  }

  d.rencanaTambahan.forEach((item,i)=>{
    const isi=[item.dipilih,item.pendamping,item.durasi,item.ukuran].map(v=>String(v??"").trim()).filter(Boolean);
    if(isi.length) L.push("", "REKOMENDASI " + (i+1), isi.join(" · "));
  });
  d.topikAnalisis.forEach((item,i)=>{
    const isi=[item.judul,item.analisis,item.kesimpulan,item.rekomendasi].map(teksIsi).filter(Boolean);
    if(isi.length) L.push("", "TOPIK " + (i+1), ...isi);
  });

  if (d.kesimpulan.trim()) L.push("", `KESIMPULAN (${LABEL_KEYAKINAN[d.keyakinan] || "Dugaan"})`, d.kesimpulan.trim());
  if (d.eskalasi && d.diminta.trim()) L.push("", "ESKALASI MANAJEMEN", d.diminta.trim());

  const belum = d.belumDiketahui.filter((x) => x && x.trim());
  if (belum.length) { L.push("", "BELUM DIKETAHUI"); belum.forEach((x) => L.push(`- ${x.trim()}`)); }

  const lead = orang.filter((w) => w.peran === "leader").length;
  const sales = orang.filter((w) => w.peran === "sales").length;
  const pelanggan = orang.filter((w) => w.peran === "pelanggan").length;
  const sumberAktif = hitungSumberIndependen(d);
  const cakupan = orang.length ? `diwawancarai ${lead} leader, ${sales} sales${pelanggan ? ` dan ${pelanggan} pelanggan (kualitatif, tidak mewakili seluruh pelanggan)` : ""}` : "jumlah narasumber tidak dicatat";
  L.push(
    "",
    `BATAS BUKTI: ${d.tanggal ? "Kunjungan " + d.tanggal : "Tanggal belum dicatat"}; ${sumberAktif.length} jenis sumber (${sumberAktif.join(", ") || "belum ada"}); ${cakupan}.${d.dikonfirmasi ? "" : " Belum dikonfirmasi auditor."}`
  );
  return L.join("\n");
}

// ------------------------------------------------------------
// Komponen UI kecil
// ------------------------------------------------------------

const lbl = { display: "block", fontSize: 11, color: "var(--text-secondary)", marginBottom: 3 };
const kartu = { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: "14px 16px", marginBottom: 12 };
const judulKartu = { fontWeight: 600, fontSize: 13.5, marginBottom: 8 };
const kecil = { fontSize: 12, color: "var(--text-secondary)" };

function Field({ label, children, style }) {
  return (
    <div style={style}>
      <label style={lbl}>{label}</label>
      {children}
    </div>
  );
}

function Teks({ value, onChange, disabled, placeholder, rows, type = "text" }) {
  return rows ? (
    <textarea className="input" rows={rows} value={value || ""} disabled={disabled} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} style={{ resize: "vertical" }} />
  ) : (
    <input className="input" type={type} value={value || ""} disabled={disabled} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
  );
}

function Pilih({ value, onChange, disabled, opsi }) {
  return (
    <select className="input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {opsi.map((o) => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o} value={o}>{o}</option>))}
    </select>
  );
}

// ------------------------------------------------------------
// Tab Panduan & Landasan Metodologi
// ------------------------------------------------------------

function Panduan() {
  return (
    <div style={{ padding: 24, maxWidth: 900 }}>
      <div style={kartu}>
        <div style={judulKartu}>Alur Analisis Toko</div>
        <div style={{ fontSize: 13, lineHeight: 1.6, marginBottom: 8 }}>
          Dirancang agar bisa diselesaikan dalam <b>satu hari kunjungan</b> tanpa mengorbankan ketajaman bukti. Aplikasi hanya menyiapkan struktur dan menjaga privasi; <b>kesimpulan tetap ditulis dan dikonfirmasi auditor</b>.
        </div>
        {LANGKAH.map((l) => (
          <div key={l.id} style={{ display: "flex", gap: 10, padding: "6px 0", borderTop: "1px solid var(--border)", fontSize: 13 }}>
            <div style={{ fontWeight: 600, minWidth: 195 }}>{l.label}</div>
            <div style={{ color: "var(--text-secondary)" }}>{l.ringkas}</div>
          </div>
        ))}
      </div>

      <div style={kartu}>
        <div style={judulKartu}>Pola Pikir &amp; Pencegahan Bias</div>
        {POLA_PIKIR.map(([a, b]) => (
          <div key={a} style={{ marginBottom: 8, fontSize: 13 }}><b>{a}.</b> <span style={{ color: "var(--text-secondary)" }}>{b}</span></div>
        ))}
      </div>

      <div style={kartu}>
        <div style={judulKartu}>Empat Lapis Pembacaan Toko</div>
        {EMPAT_LAPIS.map(([a, b, c]) => (
          <div key={a} style={{ display: "flex", gap: 10, padding: "5px 0", fontSize: 13 }}>
            <div style={{ fontWeight: 600, minWidth: 75 }}>{a}</div>
            <div style={{ flex: 1 }}>{b}</div>
            <div style={{ flex: 1, color: "var(--text-secondary)" }}>{c}</div>
          </div>
        ))}
      </div>

      <div style={kartu}>
        <div style={judulKartu}>Contoh Uji Hipotesis Berimbang (Benar vs Salah)</div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
            <thead>
              <tr>{["Gejala di Data", "Dugaan Penyebab Flow", "Indikator Uji (Benar vs Salah)"].map((h) => (
                <th key={h} style={{ textAlign: "left", padding: "6px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-secondary)", fontWeight: 600 }}>{h}</th>
              ))}</tr>
            </thead>
            <tbody>
              {CONTOH_HIPOTESIS.map((r) => (
                <tr key={r[0]}>{r.map((c, i) => <td key={i} style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)", verticalAlign: "top" }}>{c}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div style={kartu}>
        <div style={judulKartu}>Panduan pencatatan</div>
        {STANDAR.map((s) => <div key={s} style={{ fontSize: 13, marginBottom: 6 }}>• {s}</div>)}
      </div>

      <div style={kartu}>
        <div style={judulKartu}>Kalimat Pembuka Wawancara</div>
        <div style={{ fontSize: 13, fontStyle: "italic" }}>"{PEMBUKA}"</div>
        <div style={{ ...kecil, marginTop: 8 }}>Pertanyaan lanjutan berbasis kejadian: {PERTANYAAN_LANJUTAN.join(" · ")}</div>
      </div>
    </div>
  );
}

// Alur ringkas memakai kolom yang sama dengan analisis sebelumnya.
const barisAksi = {display:"flex", flexWrap:"wrap", alignItems:"center", gap:8};
const gridForm = {display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,185px),1fr))", gap:10};
const judulBagian = {fontWeight:700, fontSize:15, marginBottom:10};

function Bagian({ judul, info, awal = false, children }) {
  const [buka, setBuka] = useState(awal);
  return <div style={{borderTop:"1px solid var(--border)"}}>
    <button type="button" onClick={()=>setBuka(v=>!v)} aria-expanded={buka}
      style={{...barisAksi, textAlign:"left", cursor:"pointer", width:"100%", padding:"11px 0", background:"transparent", color:"inherit", border:0, fontSize:13, fontWeight:600}}>
      <span aria-hidden="true" style={{width:10}}>{buka ? "▾" : "▸"}</span>
      <span style={{flex:"1 1 180px"}}>{judul}</span>
      {info && <span style={{...kecil,fontWeight:500}}>{info}</span>}
    </button>
    {buka && <div style={{paddingBottom:10}}>{children}</div>}
  </div>;
}

function tanggalAwal(periode) {
  const t = new Date();
  const hari = [t.getFullYear(), String(t.getMonth()+1).padStart(2,"0"), String(t.getDate()).padStart(2,"0")].join("-");
  return hari.startsWith(periode + "-") ? hari : "";
}

function barisCatatanLama(rows) {
  const ids = new Set();
  return (Array.isArray(rows) ? rows : []).filter(x=>x && typeof x==="object").map((x,i)=>{
    let id = x.id || "catatan-" + (i+1);
    while(ids.has(id)) id += "-salinan";
    ids.add(id);
    return {...x,id};
  });
}
// ------------------------------------------------------------
// Komponen Utama
// ------------------------------------------------------------

export default function AnalisisToko({ profile }) {
  const punyaAkses = (profile?.role === "auditor" || profile?.role === "super_admin") && !profile?.liatSebagai;
  const isolate = profile?.role === "auditor";

  const [tab, setTab] = useState("analisis"); // analisis | panduan
  const [branches, setBranches] = useState([]);
  const [loadingBranches, setLoadingBranches] = useState(true);
  const [viewPeriod, setViewPeriod] = useState(nowPeriode());
  const [ringkasList, setRingkasList] = useState({});
  const [selectedBranch, setSelectedBranch] = useState(null);

  const [entries, setEntries] = useState([]);
  const [entryId, setEntryId] = useState(null);
  const [data, setData] = useState(freshAnalisis());
  const [aktif,setAktif] = useState(null);
  const [massal,setMassal] = useState(false);
  const [versi, setVersi] = useState("inti");
  const [cari, setCari] = useState("");
  const [filterStatus, setFilterStatus] = useState("semua");
  const [saving, setSaving] = useState(false);
  const canEdit = punyaAkses && !saving;
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState(null);
  const [loadingEntry, setLoadingEntry] = useState(false);
  const [disalin, setDisalin] = useState(false);
  const [bulkFakta,setBulkFakta]=useState("");
  const [cariFakta,setCariFakta]=useState("");
  const [pilihanFakta,setPilihanFakta]=useState([]);
  const [aspekMassal,setAspekMassal]=useState("");
  const [sumberMassal,setSumberMassal]=useState("");
  const [statusMassal,setStatusMassal]=useState("dugaan");
  const [narasumberAktif,setNarasumberAktif]=useState("");

  const [draftPulih, setDraftPulih] = useState(false);
  const [bukaPemantik, setBukaPemantik] = useState(false);

  const draftKey = selectedBranch ? `kla_analisis_draft_${profile?.id || "anon"}_${selectedBranch.id}_${viewPeriod}` : null;

  useEffect(() => { loadBranches(); }, []);
  useEffect(() => { if (!selectedBranch) loadRingkas(); }, [viewPeriod, selectedBranch]);

  // Auto-save draf lokal setiap ada perubahan yang belum tersimpan ke server
  useEffect(() => {
    if (!draftKey || !canEdit || saved || loadingEntry) return;
    try { localStorage.setItem(draftKey, JSON.stringify({ entryId, data, ts: Date.now() })); } catch {}
  }, [data, saved, draftKey, canEdit, entryId, loadingEntry]);

  async function loadBranches() {
    setLoadingBranches(true);
    const { data: rows, error: err } = await supabase.from("branches").select("*").order("name");
    if (err) setError(err.message); else setBranches(sortBranches(rows || []));
    setLoadingBranches(false);
  }

  function queryAnalisis(extra) {
    let q = supabase.from("audit_generic").select("*").eq("module", MODULE).eq("period", viewPeriod);
    if (isolate) q = q.eq("submitted_by", profile.id);
    return extra ? extra(q) : q;
  }

  async function loadRingkas() {
    const { data: rows, error: err } = await queryAnalisis();
    if (err) { setError(err.message); return; }
    const peta = {};
    (rows || []).forEach((r) => {
      const e = peta[r.branch_id] || { count: 0, final: false };
      e.count += 1;
      if (r.data?.dikonfirmasi) e.final = true;
      peta[r.branch_id] = e;
    });
    setRingkasList(peta);
  }

  async function pickBranch(b) {
    setSelectedBranch(b);
    setLoadingEntry(true);
    setError(null);
    setDraftPulih(false);

    const { data: rows, error: err } = await queryAnalisis((q) => q.eq("branch_id", b.id).order("created_at", { ascending: false }));
    if (err) { setError(err.message); setSelectedBranch(null); setLoadingEntry(false); return; }
    const list = rows || [];
    setEntries(list);

    const key = `kla_analisis_draft_${profile?.id || "anon"}_${b.id}_${viewPeriod}`;
    let lokal = null;
    try {
      const rawDraft = localStorage.getItem(key);
      if (rawDraft) lokal = JSON.parse(rawDraft);
    } catch {}

    if (lokal && lokal.data && canEdit) {
      setEntryId(lokal.entryId ?? null);
      setData(normalizeAnalisis(lokal.data));
      setSaved(false);
      setDraftPulih(true);
    } else if (list.length) {
      setEntryId(list[0].id);
      setData(normalizeAnalisis(list[0].data));
      setSaved(true);
    } else {
      setEntryId(null);
      setData({ ...freshAnalisis(), tanggal: tanggalAwal(viewPeriod) });
      setSaved(true);
    }
    setLoadingEntry(false);
  }

  function pilihEntry(id) {
    if ((!saved || bulkFakta.trim()) && !window.confirm("Ada perubahan yang belum disimpan. Tetap pindah catatan?")) return;
    setDraftPulih(false);
    if (id === "baru") {
      setEntryId(null);
      setData({ ...freshAnalisis(), tanggal: tanggalAwal(viewPeriod) });
      setSaved(true);
      return;
    }
    const e = entries.find((x) => x.id === id);
    if (e) { setEntryId(e.id); setData(normalizeAnalisis(e.data)); setSaved(true); }
  }

  function backToList() {
    if ((!saved || bulkFakta.trim()) && !window.confirm("Ada perubahan yang belum disimpan. Tetap keluar?")) return;
    setSelectedBranch(null);
  }

  useEffect(()=>{
    setBulkFakta(""); setPilihanFakta([]); setCariFakta(""); setNarasumberAktif("");
    setAktif(null); setMassal(false); setBukaPemantik(false); setVersi("inti");
    setAspekMassal(""); setSumberMassal(""); setStatusMassal("dugaan");
  }, [selectedBranch,entryId]);
  const ubah = (fn) => { setError(null); setData((d) => ({ ...fn(d), dikonfirmasi: false })); setSaved(false); };
  const set = (k, v) => { if (k === "dikonfirmasi") { setData((d) => ({ ...d, dikonfirmasi: v })); setSaved(false); } else ubah((d) => ({ ...d, [k]: v })); };
  const setIn = (k, sub, v) => ubah((d) => ({ ...d, [k]: { ...d[k], [sub]: v } }));
  const ubahItem = (k, id, patch) => ubah((d) => ({ ...d, [k]: d[k].map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const hapusItem = (k, id) => ubah((d) => ({ ...d, [k]: d[k].filter((x) => x.id !== id) }));

  async function simpan() {
    if (!canEdit || loadingEntry || saving) return;
    if (bulkFakta.trim()) {
      setMassal(true);
      setError("Tambahkan catatan massal ke daftar atau kosongkan teks sebelum menyimpan.");
      return;
    }
    const masalah = masalahKonfirmasiAnalisis(data);
    if (data.dikonfirmasi && masalah) { setError(masalah); return; }
    setSaving(true);
    setError(null);
    try {
      const user = (await supabase.auth.getUser()).data.user;
      const isi = { ...data, auditor_name: profile?.full_name || null };
      let row;
      if (entryId) {
        const res = await supabase.from("audit_generic").update({ data: isi, status: "submitted" }).eq("id", entryId).select().single();
        if (res.error) throw res.error;
        row = res.data;
      } else {
        const res = await supabase.from("audit_generic").insert({ module: MODULE, branch_id: selectedBranch.id, period: viewPeriod, status: "submitted", submitted_by: user.id, data: isi }).select().single();
        if (res.error) throw res.error;
        row = res.data;
      }
      setEntryId(row.id);
      setEntries((prev) => [row, ...prev.filter((e) => e.id !== row.id)]);
      setSaved(true);
      setDraftPulih(false);
      if (draftKey) { try { localStorage.removeItem(draftKey); } catch {} }
    } catch (e) {
      setError(e.message || String(e));
    }
    setSaving(false);
  }

  async function hapus() {
    if (!entryId || !canEdit || loadingEntry || saving) return;
    if (!window.confirm("Hapus analisis ini? Tindakan ini tidak bisa dibatalkan.")) return;
    const { error: err } = await supabase.from("audit_generic").delete().eq("id", entryId);
    if (err) { setError(err.message); return; }
    if (draftKey) { try { localStorage.removeItem(draftKey); } catch {} }
    const sisa = entries.filter((e) => e.id !== entryId);
    setEntries(sisa);
    if (sisa.length) { setEntryId(sisa[0].id); setData(normalizeAnalisis(sisa[0].data)); }
    else { setEntryId(null); setData({ ...freshAnalisis(), tanggal: tanggalAwal(viewPeriod) }); }
    setSaved(true);
    setDraftPulih(false);
  }

  const namaAcuan = branches.find((b) => b.id === data.acuanId)?.name || "";
  const ringkasan = selectedBranch ? buatRingkasan({ data, namaCabang: selectedBranch.name, periode: periodeLabel(viewPeriod), namaAcuan }) : "";
  const tema = hitungTema(data.wawancara);
  const sumberAktif = hitungSumberIndependen(data);
  const isOwnerOrAdmin = profile?.role === "super_admin" || profile?.role === "auditor";

  async function salinRingkasan() {
    try { await navigator.clipboard.writeText(ringkasan); setDisalin(true); setTimeout(() => setDisalin(false), 2000); }
    catch { setError("Tidak bisa menyalin otomatis. Blok teks ringkasan lalu salin manual."); }
  }

  // ── Header & Tab ──
  const header = (
    <div style={{ background: "var(--surface)", padding: "18px 28px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
      <div>
        <div className="display" style={{ fontSize: 20, fontWeight: 600 }}>Analisis Toko</div>
        <div style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>Catatan lapangan, evaluasi pengendalian, dan kesimpulan auditor</div>
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <button className={tab === "analisis" ? "btn" : "btn-ghost"} onClick={() => setTab("analisis")}>Analisis</button>
        <button className={tab === "panduan" ? "btn" : "btn-ghost"} onClick={() => setTab("panduan")}>Panduan</button>
      </div>
    </div>
  );

  if (tab === "panduan") return <div style={{ flex: 1 }}>{header}<Panduan /></div>;

  // ── Pilih Cabang ──
  if (!selectedBranch) {
    return (
      <div style={{ flex: 1 }}>
        {header}
        <div style={{ padding: "14px 28px 0", display: "flex", justifyContent: "flex-end" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 8, padding: "4px 6px" }}>
            <button className="btn-ghost" onClick={() => setViewPeriod(addMonthsToPeriod(viewPeriod, -1))} style={{ padding: "6px 10px" }}>{"<"}</button>
            <div className="mono" style={{ fontWeight: 600, minWidth: 130, textAlign: "center", fontSize: 13.5 }}>{periodeLabel(viewPeriod)}</div>
            <button className="btn-ghost" onClick={() => setViewPeriod(addMonthsToPeriod(viewPeriod, 1))} style={{ padding: "6px 10px" }}>{">"}</button>
          </div>
        </div>
        <div style={{ padding: 24 }}>
          {error && <div style={{ color: "var(--danger-text)", fontSize: 13, marginBottom: 12 }}>{error}</div>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, marginBottom: 16 }}>
          {[["Total cabang", branches.length], ["Dikonfirmasi", branches.filter(b => ringkasList[b.id]?.final).length], ["Draft", branches.filter(b => ringkasList[b.id] && !ringkasList[b.id].final).length], ["Belum ada", branches.filter(b => !ringkasList[b.id]).length]].map(([label,n]) => <div key={label} style={{...kartu, marginBottom:0}}><div style={kecil}>{label}</div><div style={{fontSize:26,fontWeight:700}}>{n}</div></div>)}
          </div>
          <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:16}}><input className="input" placeholder="Cari cabang…" value={cari} onChange={e=>setCari(e.target.value)} /><select className="input" value={filterStatus} onChange={e=>setFilterStatus(e.target.value)}><option value="semua">Semua status</option><option value="final">Dikonfirmasi</option><option value="draft">Draft</option><option value="kosong">Belum ada</option></select></div>
          {loadingBranches ? (
            <div style={{ color: "var(--text-secondary)" }}>Memuat cabang…</div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12 }}>
              {branches.filter(b => b.name.toLowerCase().includes(cari.toLowerCase()) && (filterStatus === "semua" || (filterStatus === "final" ? ringkasList[b.id]?.final : filterStatus === "draft" ? ringkasList[b.id] && !ringkasList[b.id].final : !ringkasList[b.id]))).map((b) => {
                const r = ringkasList[b.id];
                return (
                  <div key={b.id} onClick={() => pickBranch(b)} style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "16px 18px", cursor: "pointer" }}>
                    <div style={{ fontWeight: 600, fontSize: 14.5, marginBottom: 6 }}>{b.name}</div>
                    {r ? (
                      <span style={{ display: "inline-block", padding: "2px 9px", borderRadius: 20, fontSize: 11, fontWeight: 600, background: r.final ? "#1a9e6e22" : "#F4B74022", color: r.final ? "#1a9e6e" : "#b8860b" }}>
                        {r.final ? "Dikonfirmasi" : "Draft"}{r.count > 1 ? ` · ${r.count}` : ""}
                      </span>
                    ) : (
                      <div style={{ fontSize: 11.5, color: "var(--text-faint)" }}>Belum ada &middot; Mulai &rarr;</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  const jenisTiru = data.jenis === "tiru_acuan";
  const mendalam = data.jenis === "pendalaman";
  const terisi = data.fakta.filter(f=>teksIsi(f.isi));
  const dugaan = terisi.filter(f=>f.kepastian==="dugaan");
  const jumlahFakta = terisi.length - dugaan.length;
  const siap = masalahKonfirmasiAnalisis(data);
  const statusDokumen = data.dikonfirmasi
    ? (saved ? "Dikonfirmasi" : "Konfirmasi belum disimpan")
    : (saved && entryId ? "Draf tersimpan" : "Draf");
  const teksSimpan = saving ? "Menyimpan…" : data.dikonfirmasi ? "Simpan konfirmasi" : "Simpan draf";
  const rekomendasiAda = Object.values(data.rencana).some(v=>String(v ?? "").trim()) || data.rencanaTambahan.length>0;
  const adaKonteks = Object.values(data.konteks).some(Boolean) || Object.values(data.pemantik).some(Boolean);
  const kendali = data.evaluasiPengendalian.length + data.bestPractice.length;
  const isiWawancara = data.wawancara.length || data.insightWawancara.length || teksIsi(data.ringkasanWawancaraPpt);
  const daftarTampil = data.fakta.filter(f=>!massal || [f.isi,f.aspek,f.sumber].join(" ").toLowerCase().includes(cariFakta.toLowerCase()));
  function tambahCatatan(kepastian, topik = "") {
    const id = uid();
    setAktif(id);
    setCariFakta("");
    ubah(d=>({...d,fakta:[...d.fakta,{id,kepastian,aspek:topik ? "Proses harian" : "",sumber:topik ? "Pengamatan" : "",isi:"",menonjol:false,ppt:false,topik}]}));
  }
  function tambahNarasumber(peran) {
    const id=uid();
    setNarasumberAktif(id);
    ubah(d=>({...d,wawancara:[...d.wawancara,{id,peran,kode:kodeBerikut(d.wawancara,peran),jawaban:{},tambahan:""}]}));
  }
  const panelTemuan = (
    <>
      <div style={kartu}>
        <div style={gridForm}>
          <Field label="Jenis analisis">
            <Pilih value={data.jenis} disabled={!canEdit} onChange={v=>set("jenis",v)} opsi={Object.entries(JENIS).map(([k,v])=>[k,v.label])}/>
          </Field>
          <Field label="Tanggal kunjungan"><Teks type="date" value={data.tanggal} disabled={!canEdit} onChange={v=>set("tanggal",v)}/></Field>
        </div>
        <div style={{...kecil, margin:"8px 0 12px"}}>{JENIS[data.jenis]?.hint}</div>
        {(jenisTiru || data.acuanId) && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 10, marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
            <Field label="Cabang acuan">
              <Pilih value={data.acuanId} disabled={!canEdit} onChange={(v) => set("acuanId", v)} opsi={[["", "— pilih cabang acuan —"], ...branches.filter((b) => b.id !== selectedBranch.id).map((b) => [b.id, b.name])]} />
            </Field>
            <Field label="Catatan acuan"><Teks value={data.acuanCatatan} disabled={!canEdit} onChange={(v) => set("acuanCatatan", v)} /></Field>
          </div>
        )}

        <Bagian judul="Profil dan konteks toko" info={adaKonteks ? "Ada catatan" : "Opsional"}>
          <div style={gridForm}>
          <Field label="Store leader"><Teks value={data.konteks.leader} disabled={!canEdit} onChange={(v) => setIn("konteks", "leader", v)} /></Field>
          <Field label="Menjabat sejak"><Teks value={data.konteks.leaderSejak} disabled={!canEdit} placeholder="mis. Agt 2026" onChange={(v) => setIn("konteks", "leaderSejak", v)} /></Field>
          <Field label="Usia toko"><Teks value={data.konteks.usiaToko} disabled={!canEdit} placeholder="mis. Lebih dari 3 tahun" onChange={(v) => setIn("konteks", "usiaToko", v)} /></Field>
          <Field label="Ukuran toko"><Teks value={data.konteks.ukuran} disabled={!canEdit} onChange={v=>setIn("konteks","ukuran",v)} placeholder="Kecil / sedang / besar" /></Field>
          <Field label="Jumlah staf"><Teks value={data.konteks.jumlahStaf} disabled={!canEdit} placeholder="mis. 5 orang" onChange={(v) => setIn("konteks", "jumlahStaf", v)} /></Field>

          </div>
        <Field label="Perubahan terakhir (staf baru, renovasi, sistem baru, promo besar)" style={{ marginTop: 10 }}>
          <Teks rows={2} value={data.konteks.perubahan} disabled={!canEdit} placeholder="Kosongkan jika kondisi toko stabil" onChange={(v) => setIn("konteks", "perubahan", v)} />
        </Field>

        <div style={{ marginTop: 8 }}>
          <button className="btn-ghost" style={{ fontSize: 12 }} onClick={() => setBukaPemantik(!bukaPemantik)}>
            {bukaPemantik ? "▾ Sembunyikan pertanyaan pemantik" : "▸ Butuh pemantik arah analisis? (3 pertanyaan cepat)"}
          </button>
          {bukaPemantik && (
            <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
              {PERTANYAAN_PEMANTIK.map((p) => (
                <Field key={p.id} label={p.teks} style={{ marginBottom: 8 }}>
                  <Teks rows={1} value={data.pemantik[p.id]} disabled={!canEdit} onChange={(v) => setIn("pemantik", p.id, v)} />
                </Field>
              ))}
            </div>
          )}
        </div>

        </Bagian>
      </div>
      <div style={kartu}>
        <div style={{...barisAksi,justifyContent:"space-between",marginBottom:8}}>
          <div style={{...judulBagian,margin:0}}>1. Catatan audit</div>
          <div style={kecil}>{jumlahFakta} fakta · {dugaan.length} dugaan awal</div>
        </div>
        <div style={{...kecil,lineHeight:1.65,marginBottom:12}}>
          <b>Fakta</b> mencatat yang sudah diperiksa, termasuk kondisi yang sesuai.
          {" "}<b>Dugaan awal</b> adalah penjelasan yang masih perlu diuji.
          {" "}Jika penyebab belum diketahui, cukup catat batas bukti di bagian kesimpulan.
        </div>
        <datalist id="aspek-analisis">{ASPEK.map(x=><option key={x} value={x}/>)}</datalist>
        <datalist id="sumber-analisis">{SUMBER.map(x=><option key={x} value={x}/>)}</datalist>
        {massal && <div style={{padding:12,background:"var(--surface-alt)",borderRadius:10,marginBottom:12}}>
        {canEdit && <div style={{display:"grid",gap:8,marginBottom:12}}>
          <Teks rows={3} value={bulkFakta} onChange={setBulkFakta} placeholder="Tempel satu catatan per baris. Awali dengan [Aspek] jika perlu." />
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:8}}>
            <Field label="Aspek default (bebas)"><Teks value={aspekMassal} onChange={setAspekMassal} /></Field>
            <Field label="Sumber default (bebas)"><Teks value={sumberMassal} onChange={setSumberMassal} /></Field>
            <Field label="Status awal"><Pilih value={statusMassal} onChange={setStatusMassal} opsi={[["dugaan","Dugaan / belum diverifikasi"],["fakta","Fakta terverifikasi"]]} /></Field>
          </div>
          <button className="btn-ghost" disabled={!bulkFakta.trim()} onClick={()=>{const rows=bulkFakta.split(/\r?\n/).map(x=>x.replace(/^\s*(?:[-•*]|\d+[.)])\s*/,"").trim()).filter(Boolean).map(x=>{const m=x.match(/^\[([^\]]+)\]\s*(.*)$/);return {id:uid(),aspek:m?m[1]:aspekMassal,isi:m?m[2]:x,sumber:sumberMassal,kepastian:statusMassal,menonjol:false,ppt:false};});ubah(d=>({...d,versiWorkspace:3,fakta:[...d.fakta,...rows]}));setBulkFakta("");setCariFakta("");}}>+ Tambahkan semua catatan</button>
        </div>}
        <Teks value={cariFakta} onChange={v=>{setAktif(null);setCariFakta(v)}} placeholder="Cari isi, aspek, sumber..." />
        {canEdit && <div style={{display:"flex",gap:8,flexWrap:"wrap",margin:"8px 0"}}>
          <button className="btn-ghost" onClick={()=>setPilihanFakta(data.fakta.filter(f=>`${f.isi} ${f.aspek} ${f.sumber}`.toLowerCase().includes(cariFakta.toLowerCase())).map(f=>f.id))}>Pilih hasil pencarian</button>
          <button className="btn-ghost" onClick={()=>setPilihanFakta([])}>Batal pilih</button>
          <button className="btn-ghost" disabled={!pilihanFakta.length} onClick={()=>ubah(d=>({...d,fakta:d.fakta.map(f=>pilihanFakta.includes(f.id)?{...f,aspek:aspekMassal||f.aspek,sumber:sumberMassal||f.sumber,kepastian:statusMassal}:f)}))}>Terapkan aspek/sumber/status default</button>
          <button className="btn-ghost" disabled={!pilihanFakta.length} onClick={()=>ubah(d=>({...d,versiWorkspace:3,fakta:d.fakta.map(f=>pilihanFakta.includes(f.id)?{...f,ppt:true}:f)}))}>Tandai prioritas PPT</button>
        </div>}

          {canEdit && <div style={{...kecil,marginBottom:8}}>Pilih catatan yang ingin diubah bersama. Periksa status awal sebelum menerapkan perubahan.</div>}
        </div>}
        {daftarTampil.map(f=>{
          const fakta = f.kepastian !== "dugaan";
          const edit = (key,v)=>ubahItem("fakta",f.id,{[key]:v});
          const buka = aktif===f.id;
          return <div key={f.id} style={{borderTop:"1px solid var(--border)",padding:"10px 0"}}>
            <div style={{display:"flex",alignItems:"flex-start",gap:8}}>
              {massal && canEdit && <input type="checkbox" aria-label="Pilih catatan" checked={pilihanFakta.includes(f.id)}
                onChange={e=>setPilihanFakta(old=>e.target.checked?[...old,f.id]:old.filter(x=>x!==f.id))}/>}
              <button type="button" aria-expanded={buka} onClick={()=>setAktif(buka?null:f.id)}
                style={{display:"block",padding:0,flex:1,minWidth:0,cursor:"pointer",background:"transparent",border:0,textAlign:"left",color:"inherit",lineHeight:1.5}}>
                <span style={barisAksi}>
                  <span style={{background:fakta?"#1a9e6e22":"#f4b74022",padding:"2px 8px",borderRadius:6,fontSize:12,fontWeight:700}}>{fakta?"Fakta":"Dugaan awal"}</span>
                  <span style={{...kecil,flex:1,overflowWrap:"anywhere"}}>{[f.aspek,f.sumber,f.menonjol?"Menonjol":"",f.ppt?"Prioritas PPT":""].filter(Boolean).join(" · ")}</span>
                  <span style={kecil}>{buka?"Tutup":canEdit?"Edit":"Lihat"}</span>
                </span>
                {!buka && <span style={{display:"block",fontSize:13,whiteSpace:"pre-wrap",overflowWrap:"anywhere",marginTop:5}}>{f.isi||"Catatan kosong"}</span>}
              </button>
            </div>
            {buka && <div style={{display:"grid",gap:10,marginTop:10}}>
              <Field label={f.topik || (fakta ? "Apa yang sudah diperiksa?" : "Apa yang masih perlu dibuktikan?")}>
                <Teks rows={3} value={f.isi} disabled={!canEdit} onChange={v=>edit("isi",v)}
                  placeholder={fakta?"Tuliskan hasil pemeriksaan dan lingkupnya.":"Tuliskan kemungkinan yang ingin diuji."}/>
              </Field>
              <div style={gridForm}>
                <Field label="Sumber atau referensi">
                  <input className="input" list="sumber-analisis" placeholder="Pilih atau ketik sumber" value={f.sumber||""} disabled={!canEdit} onChange={e=>edit("sumber",e.target.value)}/>
                </Field>
                <Field label="Aspek (opsional)">
                  <input className="input" list="aspek-analisis" placeholder="Pilih atau ketik aspek" value={f.aspek||""} disabled={!canEdit} onChange={e=>edit("aspek",e.target.value)}/>
                </Field>
                <Field label="Jenis catatan">
                  <Pilih value={fakta?"fakta":"dugaan"} disabled={!canEdit} onChange={v=>edit("kepastian",v)} opsi={[["fakta","Fakta"],["dugaan","Dugaan awal"]]}/>
                </Field>
              </div>
              {f.sumber==="Wawancara" && <div style={kecil}>Tulis sebagai keterangan narasumber. Pastikan ada bukti pendukung sebelum menyimpulkan penyebab.</div>}
              <div style={{...barisAksi,fontSize:12}}>
                <label><input type="checkbox" checked={!!f.menonjol} disabled={!canEdit} onChange={e=>edit("menonjol",e.target.checked)}/> Menonjol / berulang</label>
                <label><input type="checkbox" checked={!!f.ppt} disabled={!canEdit} onChange={e=>edit("ppt",e.target.checked)}/> Prioritas PPT</label>
                {canEdit && <button type="button" className="btn-ghost" style={{marginLeft:"auto",color:"var(--danger-text)"}} onClick={()=>{
                  const terkait=[...data.topikAnalisis,...data.evaluasiPengendalian,...data.bestPractice].some(x=>x.faktaIds?.includes(f.id));
                  if(window.confirm(terkait?"Catatan ini masih dirujuk. Hapus catatan dan lepaskan tautannya?":"Hapus catatan ini?")) {
                    ubah(d=>{
                      const next={...d,fakta:d.fakta.filter(x=>x.id!==f.id)};
                      for(const k of ["topikAnalisis","evaluasiPengendalian","bestPractice"]) next[k]=d[k].map(x=>x.faktaIds?.includes(f.id)?{...x,faktaIds:x.faktaIds.filter(id=>id!==f.id)}:x);
                      return next;
                    });
                    setAktif(null);
                    setPilihanFakta(old=>old.filter(x=>x!==f.id));
                  }
                }}>Hapus catatan</button>}
                <button type="button" className="btn-ghost" onClick={()=>setAktif(null)}>Selesai</button>
              </div>
            </div>}
          </div>;
        })}
        <div style={{...barisAksi,marginTop:6}}>
          {canEdit && <>
            <button className="btn" onClick={()=>tambahCatatan("fakta")}>+ Fakta</button>
            <button className="btn-ghost" onClick={()=>tambahCatatan("dugaan")}>+ Dugaan awal</button>
          </>}
          <button className="btn-ghost" aria-expanded={massal} onClick={()=>{setMassal(!massal);setCariFakta("");setPilihanFakta([]);}}>
            {massal?"Tutup alat catatan":canEdit?"Cari / input massal":"Cari catatan"}
          </button>
        </div>
        {canEdit && <details style={{marginTop:12}}>
          <summary style={{...kecil,cursor:"pointer"}}>Tambah dari panduan pengamatan</summary>
          <div style={{...barisAksi,marginTop:6}}>
            {DIAMATI.map(t=><button key={t} className="btn-ghost" onClick={()=>tambahCatatan("fakta",t)}>+ {t}</button>)}
          </div>
        </details>}
      </div>
    </>
  );
  const panelWawancara = (
    <>
      <div style={kartu}>
        <div style={judulKartu}>Panduan Wawancara</div>
        <div style={{ fontSize: 13, fontStyle: "italic" }}>"{PEMBUKA}"</div>
        <div style={{ ...kecil, marginTop: 6 }}>Gunakan pertanyaan lanjutan hanya jika relevan: {PERTANYAAN_LANJUTAN.join(" · ")}</div>
        <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span style={kecil}>Daftar pertanyaan:</span>
          <button className={versi === "inti" ? "btn" : "btn-ghost"} style={{ fontSize: 12 }} onClick={() => { setVersi("inti"); }}>Ringkas</button>
          <button className={versi === "lengkap" ? "btn" : "btn-ghost"} style={{ fontSize: 12 }} onClick={() => { setVersi("lengkap"); }}>Dengan pertanyaan tambahan</button>
        </div>
        {canEdit && (
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            {["leader","sales","pelanggan"].map(peran=><button key={peran} className="btn-ghost" onClick={()=>tambahNarasumber(peran)}>+ Wawancara {peran==="leader"?"Leader":peran==="sales"?"Sales":"Pelanggan"}</button>)}
          </div>
        )}
        <div style={{ ...kecil, marginTop: 8 }}>Identitas otomatis memakai kode, bukan nama. Leader dan Sales memiliki tiga pertanyaan umum yang sama. Pelanggan memiliki pertanyaan sesuai pengalaman berkunjung. Pertanyaan tambahan disesuaikan dengan peran. Kolom <b>Tema</b> opsional. Pelanggan diwawancarai secara sukarela, singkat (sekitar 2–3 menit), tanpa mengganggu transaksi; hasilnya bukan skor kepuasan.</div>
      </div>

      {tema.length > 0 && (
        <div style={kartu}>
          <div style={judulKartu}>Rekap Tema Lintas Narasumber</div>
          {tema.map((t) => (
            <div key={t.tema} style={{ padding: "5px 0", borderBottom: "1px solid var(--border)", fontSize: 13 }}>
              <b>{t.tema}</b>{" "}
              <span style={{ display: "inline-block", marginLeft: 6, padding: "1px 8px", borderRadius: 20, fontSize: 11, fontWeight: 600, background: t.orang >= 2 ? "#1a9e6e22" : "var(--surface-alt)", color: t.orang >= 2 ? "#1a9e6e" : "var(--text-secondary)" }}>
                {t.orang} orang {t.orang >= 2 ? "(tema berulang)" : ""}
              </span>
              <div style={{ ...kecil, marginTop: 2 }}>{t.kutipan.slice(0, 3).map((k) => `${k.kode}: ${k.teks}`).join(" · ")}</div>
            </div>
          ))}
        </div>
      )}

      <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{data.wawancara.map(w=><button key={w.id} className="btn-ghost" onClick={()=>setNarasumberAktif(w.id)}>{w.kode}</button>)}</div>
      {data.wawancara.filter(w=>w.id===(data.wawancara.some(x=>x.id===narasumberAktif)?narasumberAktif:data.wawancara[0]?.id)).map((w) => {
        const qs = pertanyaanWawancara(data.jenis, w, versi);
        return (
          <div key={w.id} style={kartu}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <div style={{ fontWeight: 600 }}>{w.kode} <span style={{ ...kecil, fontWeight: 400 }}>({w.peran === "leader" ? "store leader" : w.peran === "pelanggan" ? "pelanggan" : "sales"})</span></div>
              {canEdit && <button className="btn-ghost" style={{ fontSize: 12, color: "var(--danger-text)" }} onClick={() => { if (window.confirm(`Hapus catatan wawancara ${w.kode}?`)) hapusItem("wawancara", w.id); }}>Hapus</button>}
            </div>
            {w.peran === "pelanggan" && <div style={{...kecil, marginBottom:8}}>{PEMBUKA_PELANGGAN} Catat pengalaman secara anonim; hindari nomor kontak dan identitas pribadi.</div>}
            {qs.map((q, i) => {
              const j = w.jawaban?.[q.id] || { teks: "", tema: "" };
              return (
                <div key={q.id} style={{ marginBottom: 10, paddingTop: 6, borderTop: "1px solid var(--border)" }}>
                  {i === 0 && q.inti && !q.riwayat && <div style={{ ...kecil, marginBottom: 8, fontWeight: 600 }}>{w.peran === "pelanggan" ? "Pertanyaan pengalaman pelanggan" : "Pertanyaan umum · Leader & Sales"}</div>}
                  {q.khusus && !q.riwayat && (i === 0 || !qs[i - 1].khusus) && <div style={{ ...kecil, marginBottom: 8, fontWeight: 600 }}>Pertanyaan khusus {w.peran === "leader" ? "Store Leader" : w.peran === "pelanggan" ? "Pelanggan" : "Sales"}</div>}
                  {q.riwayat && <div style={{ ...kecil, marginBottom: 4 }}>Pertanyaan sebelumnya · riwayat jawaban</div>}
                  <div style={{ fontSize: 13, marginBottom: 4 }}>{q.teks}</div>
                  <Teks rows={2} value={j.teks} disabled={!canEdit} placeholder="Catat inti jawaban sesuai ucapan narasumber..."
                    onChange={(v) => ubahItem("wawancara", w.id, { jawaban: { ...w.jawaban, [q.id]: { ...j, teks: v } } })} />
                  <input className="input" list="tema-umum" placeholder="Tema (opsional, mis. koordinasi tim / cara kerja)" value={j.tema || ""} disabled={!canEdit}
                    onChange={(e) => ubahItem("wawancara", w.id, { jawaban: { ...w.jawaban, [q.id]: { ...j, tema: e.target.value } } })}
                    style={{ marginTop: 4, fontSize: 12 }} />
                </div>
              );
            })}
            {canEdit&&<button className="btn-ghost" onClick={()=>{const teks=window.prompt("Pertanyaan tambahan");if(teks?.trim())ubahItem("wawancara",w.id,{pertanyaanTambahan:[...(w.pertanyaanTambahan||[]),{id:uid(),teks:teks.trim()}]});}}>+ Pertanyaan sendiri</button>}
            <Field label="Catatan tambahan di luar daftar">
              <Teks rows={2} value={w.tambahan} disabled={!canEdit} onChange={(v) => ubahItem("wawancara", w.id, { tambahan: v })} />
            </Field>
          </div>
        );
      })}

      <div style={kartu}>
        <div style={judulKartu}>Ringkasan Hasil Wawancara untuk PPT</div>
        <div style={{ ...kecil, marginBottom: 8 }}>Opsional. Tulis ringkasan anonim atau sunting jawaban terpilih. Setelah konfirmasi dan penyimpanan, ringkasan tersedia untuk dipilih di laporan bulanan.</div>
        {canEdit && <div style={{ marginBottom: 10 }}>
          <div style={{ ...kecil, marginBottom: 6 }}>Pilih jawaban relevan untuk ditambahkan ke draft. Periksa dan hapus identitas atau informasi sensitif sebelum konfirmasi. Keterangan narasumber bukan bukti terverifikasi.</div>
          {data.wawancara.flatMap(w => Object.entries(w.jawaban || {}).filter(([, j]) => typeof j?.teks === "string" && j.teks.trim()).map(([qid, j]) => (
            <div key={`${w.id}-${qid}`} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
              <div style={{ fontSize: 13, whiteSpace: "pre-wrap" }}>{j.teks}</div>
              <button type="button" className="btn-ghost" onClick={() => {
                const draft = String(data.ringkasanWawancaraPpt || "").trim();
                const entry = `${w.peran === "pelanggan" ? "Keterangan pelanggan (kualitatif)" : "Keterangan narasumber"}: ${j.teks.trim()}`;
                if (!draft.split("\n").includes(entry)) set("ringkasanWawancaraPpt", [draft, entry].filter(Boolean).join("\n"));
              }}>+ Tambahkan ke draft PPT</button>
            </div>
          )))}
        </div>}
        <Teks rows={4} value={data.ringkasanWawancaraPpt || ""} disabled={!canEdit} placeholder="Berdasarkan keterangan narasumber, ..." onChange={(v) => set("ringkasanWawancaraPpt", v)} />
      </div>
      <datalist id="tema-umum">{TEMA_UMUM.map((t) => <option key={t} value={t} />)}</datalist>
    </>
  );

  const panelHipotesis = (
      <div style={kartu}>
        <div style={judulKartu}>Uji Dugaan Penyebab ({data.hipotesis.length})</div>
        <div style={{ ...kecil, marginBottom: 8 }}>
          Gunakan berita acara, laporan SOP, observasi atau wawancara yang sudah tersedia untuk menilai dugaan. Tidak perlu mengulang audit. Bedakan hasil uji penyebab dari monitoring perbaikan.
        </div>
        {canEdit && dugaan.filter(f=>!data.hipotesis.some(h=>h.catatanId===f.id || teksIsi(h.teks)===teksIsi(f.isi))).map(f=>
          <button type="button" key={f.id} className="btn-ghost" style={{whiteSpace:"normal",textAlign:"left",marginBottom:6,overflowWrap:"anywhere"}}
            onClick={()=>ubah(d=>({...d,hipotesis:[...d.hipotesis,{id:uid(),catatanId:f.id,teks:f.isi,jikaBenar:"",jikaSalah:"",status:"belum",bukti:""}]}))}>
            Gunakan dugaan awal · {f.isi}
          </button>)}
        {data.hipotesis.map((h, i) => (
          <details key={h.id} open={true} style={{ borderTop: "1px solid var(--border)", padding: "10px 0" }}><summary style={{cursor:"pointer"}}>{h.teks||"Dugaan baru"} · {labelOpsi(h.status||"belum",STATUS_HIPOTESIS)}</summary>
            <Field label={`Dugaan ${i + 1} (mungkin X terjadi karena Y)`}>
              <Teks rows={2} value={h.teks} disabled={!canEdit} placeholder="mis. Mismatch SN terjadi karena barang masuk langsung ditaruh ke rak tanpa scan SN per unit" onChange={(v) => ubahItem("hipotesis", h.id, { teks: v })} />
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8, marginTop: 6 }}>
              <Field label="Jika benar, akan terlihat…"><Teks rows={1} value={h.jikaBenar} disabled={!canEdit} onChange={(v) => ubahItem("hipotesis", h.id, { jikaBenar: v })} /></Field>
              <Field label="Jika salah, akan terlihat…"><Teks rows={1} value={h.jikaSalah} disabled={!canEdit} onChange={(v) => ubahItem("hipotesis", h.id, { jikaSalah: v })} /></Field>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 8, marginTop: 6 }}>
              <Field label="Hasil uji"><Pilih value={h.status || "belum"} disabled={!canEdit} onChange={(v) => ubahItem("hipotesis", h.id, { status: v })} opsi={STATUS_HIPOTESIS} /></Field>
              <Field label="Bukti dan hasil pemeriksaan"><Teks value={h.bukti} disabled={!canEdit} onChange={(v) => ubahItem("hipotesis", h.id, { bukti: v })} /></Field>
            </div>
            {canEdit && <button className="btn-ghost" style={{ fontSize: 12, color: "var(--danger-text)", marginTop: 6 }} onClick={() => hapusItem("hipotesis", h.id)}>Hapus dugaan</button>}
          </details>
        ))}
        {canEdit && (
          <button className="btn-ghost" style={{ fontSize: 12, marginTop: 4 }}
            onClick={() => ubah((d) => ({ ...d, hipotesis: [...d.hipotesis, { id: uid(), teks: "", jikaBenar: "", jikaSalah: "", status: "belum", bukti: "" }] }))}>
            + Tambah hipotesis
          </button>
        )}
      </div>

  );
  const panelAcuan = (
    <>
      {(jenisTiru || data.kebiasaan.length > 0) && (
        <div style={kartu}>
          <div style={judulKartu}>Perbandingan Kebiasaan {namaAcuan ? `(${namaAcuan} vs ${selectedBranch.name})` : ""}</div>
          <div style={{ ...kecil, marginBottom: 8 }}>Bandingkan rutinitas harian konkret antara cabang acuan dan cabang ini.</div>
          {data.kebiasaan.map((x) => (
            <div key={x.id} style={{ borderTop: "1px solid var(--border)", padding: "8px 0" }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(175px, 1fr))", gap: 8 }}>
                <Field label="Kebiasaan harian"><Teks value={x.kebiasaan} disabled={!canEdit} placeholder="mis. Scan SN saat terima barang" onChange={(v) => ubahItem("kebiasaan", x.id, { kebiasaan: v })} /></Field>
                <Field label={`Di ${namaAcuan || "cabang acuan"}`}><Teks value={x.diAcuan} disabled={!canEdit} onChange={(v) => ubahItem("kebiasaan", x.id, { diAcuan: v })} /></Field>
                <Field label={`Di ${selectedBranch.name}`}><Teks value={x.diCabang} disabled={!canEdit} onChange={(v) => ubahItem("kebiasaan", x.id, { diCabang: v })} /></Field>
                <Field label="Bisa ditiru?"><Pilih value={x.bisaDitiru || "belum"} disabled={!canEdit} onChange={(v) => ubahItem("kebiasaan", x.id, { bisaDitiru: v })} opsi={OPSI_TIRU} /></Field>
              </div>
              {canEdit && <button className="btn-ghost" style={{ fontSize: 12, color: "var(--danger-text)", marginTop: 4 }} onClick={() => hapusItem("kebiasaan", x.id)}>Hapus</button>}
            </div>
          ))}
          {canEdit && (
            <button className="btn-ghost" style={{ fontSize: 12, marginTop: 4 }}
              onClick={() => ubah((d) => ({ ...d, kebiasaan: [...d.kebiasaan, { id: uid(), kebiasaan: "", diAcuan: "", diCabang: "", bisaDitiru: "belum" }] }))}>
              + Tambah perbandingan kebiasaan
            </button>
          )}
        </div>
      )}

    </>
  );
  const panelRencana = (
    <>
      <div style={kartu}>
        <div style={judulKartu}>Rencana Uji Perbaikan di Toko</div>
        <Field label="Kebiasaan / prosedur yang akan diuji coba" style={{ marginBottom: 8 }}>
          <Teks rows={2} value={data.rencana.dipilih} disabled={!canEdit} placeholder="mis. Wajib scan & cocokkan SN fisik vs surat jalan sebelum barang masuk rak gudang" onChange={(v) => setIn("rencana", "dipilih", v)} />
        </Field>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 10 }}>
          <Field label="Pendamping"><Teks value={data.rencana.pendamping} disabled={!canEdit} placeholder="Nama store leader" onChange={(v) => setIn("rencana", "pendamping", v)} /></Field>
          <Field label="Durasi (minggu)"><Teks type="number" value={data.rencana.durasi} disabled={!canEdit} placeholder="4" onChange={(v) => setIn("rencana", "durasi", v)} /></Field>
          <Field label="Ukuran berhasil (tetapkan di awal)"><Teks value={data.rencana.ukuran} disabled={!canEdit} placeholder="mis. 0 selisih SN bulan depan" onChange={(v) => setIn("rencana", "ukuran", v)} /></Field>
        </div>
      </div>

      <div style={kartu}><div style={judulKartu}>Rekomendasi tambahan</div>{data.rencanaTambahan.map((r,i)=><details key={r.id}><summary>{r.dipilih||`Rekomendasi ${i+1}`}</summary>{[["dipilih","Rekomendasi"],["pendamping","Usulan penanggung jawab"],["durasi","Target evaluasi"],["ukuran","Indikator keberhasilan"]].map(([k,label])=><Field key={k} label={label}><Teks rows={2} value={r[k]} disabled={!canEdit} onChange={v=>ubahItem("rencanaTambahan",r.id,{[k]:v})}/></Field>)}{canEdit&&<button className="btn-ghost" onClick={()=>hapusItem("rencanaTambahan",r.id)}>Hapus</button>}</details>)}{canEdit&&<button className="btn-ghost" onClick={()=>ubah(d=>({...d,rencanaTambahan:[...d.rencanaTambahan,{id:uid(),dipilih:"",pendamping:"",durasi:"",ukuran:""}]}))}>+ Rekomendasi</button>}</div>
          <Field label="Eskalasi Manajemen (opsional)"><label><input type="checkbox" checked={data.eskalasi} disabled={!canEdit} onChange={e=>set("eskalasi",e.target.checked)}/> Memerlukan perhatian manajemen</label>{data.eskalasi&&<>
            <Teks value={data.diminta} disabled={!canEdit} placeholder="mis. Persetujuan reimburse kas kecil minus & aturan wajib scan SN" onChange={(v) => set("diminta", v)} /></>}
          </Field>

    </>
  );
  const panelPpt = (
    <>
      <div style={kartu}><div style={judulKartu}>Topik analisis (opsional)</div>{data.topikAnalisis.map(t=><details key={t.id}><summary>{t.judul||"Topik baru"}</summary><Field label="Judul"><Teks value={t.judul} disabled={!canEdit} onChange={v=>ubahItem("topikAnalisis",t.id,{judul:v})}/></Field><Field label="Fakta terkait">{data.fakta.map(f=><label key={f.id} style={{display:"block"}}><input type="checkbox" disabled={!canEdit} checked={(t.faktaIds||[]).includes(f.id)} onChange={e=>ubahItem("topikAnalisis",t.id,{faktaIds:e.target.checked?[...(t.faktaIds||[]),f.id]:(t.faktaIds||[]).filter(x=>x!==f.id)})}/> {f.isi}</label>)}</Field>{[["analisis","Analisis & dampak"],["kesimpulan","Kesimpulan"],["rekomendasi","Rekomendasi"]].map(([k,label])=><Field key={k} label={label}><Teks rows={4} value={t[k]} disabled={!canEdit} onChange={v=>ubahItem("topikAnalisis",t.id,{[k]:v})}/></Field>)}{canEdit&&<button className="btn-ghost" onClick={()=>hapusItem("topikAnalisis",t.id)}>Hapus topik</button>}</details>)}{canEdit&&<button className="btn-ghost" onClick={()=>ubah(d=>({...d,topikAnalisis:[...d.topikAnalisis,{id:uid(),judul:"",faktaIds:[],analisis:"",kesimpulan:"",rekomendasi:""}]}))}>+ Topik</button>}</div>
      <div style={kartu}><div style={judulKartu}>Ringkasan khusus PPT (opsional)</div><div style={kecil}>Tulis sendiri ringkasan analisis dan dampak untuk manajemen. Jika kosong, export menggunakan kesimpulan auditor.</div><Teks rows={5} value={data.pptRingkas} disabled={!canEdit} onChange={v=>set("pptRingkas",v)}/></div>

    </>
  );
  const panelInsight = (
    <>
      <div style={kartu}>
        <div style={judulKartu}>Insight Wawancara</div>
        <div style={kecil}>Opsional. Catat informasi positif maupun negatif sesuai hasil wawancara aktual. Tidak memengaruhi skor SOP dan tidak wajib terkait temuan audit.</div>
        <details style={{marginTop:10}}><summary>Pertanyaan terbuka (opsional)</summary>
          <p>Apa yang berjalan baik dalam pekerjaan sehari-hari?</p><p>Apa yang perlu ditingkatkan, jika ada?</p><p>Dukungan atau ide apa yang ingin disampaikan?</p>
        </details>
      </div>
      {data.insightWawancara.map((x,i) => {
        const edit = (k,v) => ubahItem("insightWawancara",x.id,{[k]:v});
        return <div key={x.id} style={kartu}>
          <div style={judulKartu}>Insight {i+1}</div>
          <Field label="Jenis insight"><Pilih value={x.jenis} disabled={!canEdit} onChange={v=>edit("jenis",v)} opsi={[["","Pilih jenis"],...["Hambatan","Aspirasi","Usulan","Praktik positif","Kebutuhan","Informasi lainnya"].map(v=>[v,v])]}/></Field>
          <Field label="Peran narasumber (tanpa nama)"><Pilih value={x.peran} disabled={!canEdit} onChange={v=>edit("peran",v)} opsi={[["","Pilih peran"],...["Sales","Leader","Pelanggan","Admin","Teknisi","Tim toko","Lainnya"].map(v=>[v,v])]}/></Field>
          <Field label="Ringkasan informasi anonim"><Teks rows={4} value={x.ringkasan} disabled={!canEdit} onChange={v=>edit("ringkasan",v)} placeholder="Catat informasi aktual tanpa nama atau rincian yang mengidentifikasi narasumber."/></Field>
          <Field label="Status validasi"><Pilih value={x.validasi} disabled={!canEdit} onChange={v=>edit("validasi",v)} opsi={["Disampaikan narasumber","Didukung beberapa narasumber","Terverifikasi","Tidak terkonfirmasi"].map(v=>[v,v])}/></Field>
          <details><summary>Pendalaman & tindak lanjut (opsional)</summary>
            {[["dampak","Dampak yang disampaikan"],["bukti","Dasar validasi (anonim)"],["rekomendasi","Rekomendasi auditor"],["divisi","Divisi tujuan"],["pic","PIC usulan"],["target","Target"],["penyelesaian","Bukti penyelesaian (anonim)"]].map(([k,label])=><Field key={k} label={label}><Teks rows={2} value={x[k]} disabled={!canEdit} onChange={v=>edit(k,v)}/></Field>)}
            <Field label="Status tindak lanjut"><Pilih value={x.tindakLanjut} disabled={!canEdit} onChange={v=>edit("tindakLanjut",v)} opsi={["Tidak diperlukan","Belum ditetapkan","Menunggu tindak lanjut","Dalam proses","Selesai"].map(v=>[v,v])}/></Field>
          </details>
          <label style={{display:"block",marginTop:10}}><input type="checkbox" checked={!!x.laporan} disabled={!canEdit} onChange={e=>edit("laporan",e.target.checked)}/> Sertakan insight anonim dalam dokumentasi dan pilihan laporan bulanan</label>
          <div style={kecil}>Jangan simpan informasi sensitif atau identitas pribadi di sini. Hak akses database mengikuti sistem lama.</div>
          {canEdit && <button className="btn-ghost" onClick={()=>{if(window.confirm("Hapus insight ini?"))hapusItem("insightWawancara",x.id);}}>Hapus insight</button>}
        </div>;
      })}
      {canEdit && <button className="btn" onClick={()=>ubah(d=>({...d,insightWawancara:[...d.insightWawancara,{id:uid(),jenis:"",peran:"",ringkasan:"",validasi:"Disampaikan narasumber",dampak:"",bukti:"",rekomendasi:"",divisi:"",pic:"",target:"",penyelesaian:"",tindakLanjut:"Belum ditetapkan",laporan:false}]}))}>+ Tambah insight</button>}
    </>
  );

  // Bagian ini opsional: tidak ada isian yang dibuat otomatis atau dihitung sebagai skor SOP.
  const pilihanCatatan = (jenis, x) => {
    const ids = daftarId(x.faktaIds);
    const tersedia = data.fakta.filter(f => f.id && teksIsi(f.isi));
    const hilang = ids.filter(id => !tersedia.some(f => f.id === id));
    return <details style={{ marginBottom: 10 }}>
      <summary style={{ cursor: "pointer", fontSize: 13 }}>Catatan terkait ({ids.length} dipilih) · opsional</summary>
      <div style={{ maxHeight: 200, overflowY: "auto", marginTop: 8 }}>
        {!tersedia.length && <div style={kecil}>Belum ada catatan di bagian Catatan audit. Tambahkan bukti langsung bila diperlukan.</div>}
        {tersedia.map(f => <label key={f.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, padding: "5px 0" }}>
          <input type="checkbox" checked={ids.includes(f.id)} disabled={!canEdit} onChange={e => ubahItem(jenis, x.id, { faktaIds: e.target.checked ? [...ids, f.id] : ids.filter(id => id !== f.id) })} />
          <span><b>{f.aspek || "Catatan"}</b> · {f.kepastian === "dugaan" ? "Dugaan" : "Fakta"}{f.sumber ? ` · ${f.sumber}` : ""}<br />{f.isi}</span>
        </label>)}
        {hilang.length > 0 && <div style={{ ...kecil, color: "var(--danger-text)" }}>Ada {hilang.length} catatan yang tidak tersedia. {canEdit && <button className="btn-ghost" onClick={() => ubahItem(jenis, x.id, { faktaIds: ids.filter(id => !hilang.includes(id)) })}>Hapus rujukan yang tidak tersedia</button>}</div>}
      </div>
    </details>;
  };
  const gridKontrol = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 215px), 1fr))", gap: 10, marginBottom: 10 };
  const panelPengendalian = (
    <>
      <div style={{ ...kartu, borderLeft: "4px solid var(--gold)" }}>
        <div style={judulKartu}>Pengendalian &amp; Best Practice</div>
        <div style={kecil}>Isi hanya jika relevan. Gunakan catatan yang sudah ada, lalu tambahkan bukti yang diperlukan. Penilaian ini tidak mengubah skor audit, SOP, atau Berita Acara.</div>
      </div>
      <section style={kartu}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div><div style={judulKartu}>Evaluasi Pengendalian Internal</div><div style={kecil}>Bedakan kecukupan kontrol dan pelaksanaannya. Belum diuji bukan berarti kontrol buruk.</div></div>
          {canEdit && <button className="btn" onClick={() => ubah(d => ({ ...d, evaluasiPengendalian: [...d.evaluasiPengendalian, freshEvaluasiPengendalian()] }))}>+ Tambah evaluasi</button>}
        </div>
        {!data.evaluasiPengendalian.length && <div style={{ ...kecil, marginTop: 12 }}>Belum ada evaluasi. Bagian ini boleh dilewati.</div>}
        {data.evaluasiPengendalian.map((x, i) => {
          const edit = (k,v) => ubahItem("evaluasiPengendalian", x.id, { [k]:v });
          const masalah = masalahPengendalian(x, data.fakta);
          return <div key={x.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 14, marginTop: 12, display: "grid", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}><strong style={{ fontSize: 13 }}>Evaluasi {i+1}{x.proses ? ` · ${x.proses}` : ""}</strong><span style={{ ...kecil, color: masalah ? "var(--warning-text)" : "var(--success-text)" }}>{masalah ? "Draf belum lengkap" : "Catatan lengkap"}</span></div>
            <div style={gridKontrol}>
              <Field label="Area"><Pilih value={x.area} disabled={!canEdit} onChange={v => edit("area",v)} opsi={[["", "Pilih area"], ...AREA_PENGENDALIAN.map(v => [v,v])]} /></Field>
              <Field label="Proses yang diperiksa"><Teks value={x.proses} disabled={!canEdit} onChange={v => edit("proses",v)} placeholder="mis. Penerimaan barang" /></Field>
            </div>
            {pilihanCatatan("evaluasiPengendalian",x)}
            <Field label="Pengendalian yang tersedia"><Teks rows={2} value={x.kontrol} disabled={!canEdit} onChange={v => edit("kontrol",v)} placeholder="Mekanisme aktual; tulis belum diketahui jika belum diperiksa." /></Field>
            <div style={gridKontrol}>
              <Field label="Kecukupan pengendalian"><Pilih value={x.kecukupan} disabled={!canEdit} onChange={v => edit("kecukupan",v)} opsi={KECUKUPAN_KONTROL} /></Field>
              <Field label="Konsistensi pelaksanaan"><Pilih value={x.pelaksanaan} disabled={!canEdit} onChange={v => edit("pelaksanaan",v)} opsi={PELAKSANAAN_KONTROL} /></Field>
            </div>
            <Field label="Bukti pengujian & batas sampel"><Teks rows={3} value={x.bukti} disabled={!canEdit} onChange={v => edit("bukti",v)} placeholder="Apa yang diperiksa, kapan, berapa sampel dan hasilnya. Wajib jika memilih hasil uji selain Belum diuji." /></Field>
            <Field label="Kesimpulan / catatan auditor (opsional)"><Teks rows={2} value={x.kesimpulan} disabled={!canEdit} onChange={v => edit("kesimpulan",v)} placeholder="Pisahkan kelemahan desain, pelaksanaan, dan hal yang belum diketahui." /></Field>
            {masalah && <div style={{ ...kecil, color: "var(--warning-text)" }}>{masalah}</div>}
            {canEdit && <button className="btn-ghost" style={{ justifySelf: "start", color: "var(--danger-text)" }} onClick={() => { if (window.confirm("Hapus evaluasi pengendalian ini?")) hapusItem("evaluasiPengendalian",x.id); }}>Hapus evaluasi</button>}
          </div>;
        })}
      </section>
      <section style={kartu}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div><div style={judulKartu}>Best Practice</div><div style={kecil}>Catat praktik kerja yang berpotensi efektif. Skor tinggi saja bukan bukti efektivitas.</div></div>
          {canEdit && <button className="btn" onClick={() => ubah(d => ({ ...d, bestPractice: [...d.bestPractice, freshBestPractice()] }))}>+ Tambah Best Practice</button>}
        </div>
        {!data.bestPractice.length && <div style={{ ...kecil, marginTop: 12 }}>Belum ada praktik kerja yang dicatat. Bagian ini boleh dilewati.</div>}
        {data.bestPractice.map((x,i) => {
          const edit = (k,v) => ubahItem("bestPractice",x.id,{[k]:v});
          const masalah = masalahBestPractice(x,data.fakta);
          return <div key={x.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 14, marginTop: 12, display: "grid", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}><strong style={{fontSize:13}}>Praktik {i+1}</strong><span style={{ ...kecil, color: masalah ? "var(--warning-text)" : "var(--success-text)" }}>{masalah ? "Draf belum lengkap" : "Catatan lengkap"}</span></div>
            <Field label="Area"><Pilih value={x.area} disabled={!canEdit} onChange={v => edit("area",v)} opsi={[["", "Pilih area"], ...AREA_PENGENDALIAN.map(v => [v,v])]} /></Field>
            <Field label="Praktik kerja yang ditemukan"><Teks rows={3} value={x.praktik} disabled={!canEdit} onChange={v => edit("praktik",v)} placeholder="Jelaskan tindakan atau kebiasaan konkret yang benar-benar ditemukan." /></Field>
            {pilihanCatatan("bestPractice",x)}
            <Field label="Sumber informasi"><div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 12.5 }}>{SUMBER_PRAKTIK.map(v => <label key={v}><input type="checkbox" checked={x.sumber.includes(v)} disabled={!canEdit} onChange={e => edit("sumber",e.target.checked ? [...x.sumber,v] : x.sumber.filter(k => k!==v))} /> {v}</label>)}</div></Field>
            <Field label="Manfaat (opsional)"><Teks rows={2} value={x.manfaat} disabled={!canEdit} onChange={v => edit("manfaat",v)} placeholder="Bedakan manfaat yang sudah diamati dan yang masih diharapkan." /></Field>
            <Field label="Bukti efektivitas & batas uji"><Teks rows={3} value={x.bukti} disabled={!canEdit} onChange={v => edit("bukti",v)} placeholder="Hasil pengamatan, sampel, atau perbandingan relevan. Wajib bila memilih teruji/tervalidasi." /></Field>
            <div style={gridKontrol}>
              <Field label="Status validasi"><Pilih value={x.validasi} disabled={!canEdit} onChange={v => edit("validasi",v)} opsi={VALIDASI_PRAKTIK} /></Field>
              <Field label="Potensi penerapan"><Pilih value={x.cakupan} disabled={!canEdit} onChange={v => edit("cakupan",v)} opsi={CAKUPAN_PRAKTIK} /></Field>
            </div>
            <div style={kecil}>Potensi penerapan bukan persetujuan implementasi lintas cabang. Sesuaikan dengan konteks dan hasil validasi.</div>
            <Field label="Catatan / rekomendasi auditor (opsional)"><Teks rows={2} value={x.catatan} disabled={!canEdit} onChange={v => edit("catatan",v)} placeholder="Prasyarat, cabang yang relevan, atau usulan pengujian lanjutan." /></Field>
            {masalah && <div style={{ ...kecil, color: "var(--warning-text)" }}>{masalah}</div>}
            {canEdit && <button className="btn-ghost" style={{ justifySelf: "start", color: "var(--danger-text)" }} onClick={() => { if(window.confirm("Hapus catatan praktik ini?")) hapusItem("bestPractice",x.id); }}>Hapus Best Practice</button>}
          </div>;
        })}
      </section>
      <div style={kecil}>Gunakan bukti anonim jika berasal dari wawancara. Simpan draf kapan saja. Konfirmasikan hasil di bagian Tinjau dan simpan.</div>
    </>
  );

  return (
    <div style={{ flex: 1 }}>
      <div className="analisis-toko-header" style={{ background: "var(--surface)", padding: "16px 28px", borderBottom: "1px solid var(--border)", position: "sticky", top: 0, zIndex: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div>
            <button className="btn-ghost" style={{ marginBottom: 6, fontSize: 12.5 }} disabled={saving} onClick={backToList}>&larr; Pilih cabang lain</button>
            <div className="display" style={{ fontSize: 19, fontWeight: 600 }}>{selectedBranch.name}</div>
            <div style={{ ...kecil }}>
              Analisis Toko &middot; {periodeLabel(viewPeriod)}{" "}
              {!saved && <span style={{ color: "#b8860b", fontWeight: 600 }}>· belum disimpan</span>}
              {draftPulih && <span style={{ color: "#1a9e6e", fontWeight: 600 }}> (draf lokal dipulihkan)</span>}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            {entries.length > 0 && (
              <select className="input" disabled={saving || loadingEntry} value={entryId || "baru"} onChange={(e) => pilihEntry(e.target.value)} style={{ maxWidth: 220 }}>
                {entries.map((e) => <option key={e.id} value={e.id}>{(e.data?.auditor_name || "Auditor")} — {e.data?.tanggal || "tanpa tanggal"}</option>)}
                {canEdit && <option value="baru">+ Analisis baru</option>}
              </select>
            )}
            {canEdit && <button className="btn" disabled={saving || loadingEntry} onClick={simpan}>{teksSimpan}</button>}
            {canEdit && entryId && isOwnerOrAdmin && <button className="btn-ghost" disabled={saving || loadingEntry} onClick={hapus} style={{ color: "var(--danger-text)" }}>Hapus</button>}
          </div>
        </div>
      </div>

      <div style={{ padding: "16px clamp(10px, 3vw, 24px)", maxWidth: 920, margin: "0 auto" }}>
        {error && <div style={{ color: "var(--danger-text)", fontSize: 13, marginBottom: 12 }}>{error}</div>}
        {loadingEntry ? (
          <div style={{ color: "var(--text-secondary)" }}>Memuat…</div>
        ) : (
          <>
            <div key={entryId||"baru"} className="analisis-toko-form">
              <style>{`
                .analisis-toko-form .input {width:100%;min-width:0;box-sizing:border-box}
                .analisis-toko-form summary {cursor:pointer}
                .analisis-toko-form pre,.analisis-toko-form summary {overflow-wrap:anywhere}
                .analisis-toko-form .btn-ghost,.analisis-toko-form .btn {white-space:normal}
                @media(max-width:600px) {
                  .analisis-toko-form div[style*="grid-template-columns"] {grid-template-columns:minmax(0,1fr)!important}
                  .analisis-toko-header {position:static!important;padding:12px!important}
                }
              `}</style>
              {panelTemuan}
              <div style={kartu}>
                <div style={judulBagian}>2. Analisis dan kesimpulan</div>
                <div style={{...kecil,marginBottom:8,lineHeight:1.6}}>
                  {mendalam ? "Telusuri satu masalah berdasarkan bukti. Bila penyebab belum jelas, catat apa yang masih perlu diperiksa." :
                    jenisTiru ? "Bandingkan praktik kedua cabang dan catat kondisi yang memengaruhi penerapannya." :
                    "Untuk kunjungan rutin, kamu bisa langsung menulis kesimpulan. Buka bagian tambahan sesuai kebutuhan."}
                </div>
                <Bagian judul="Pola atau perubahan" info={teksIsi(data.pola)?"Terisi":"Opsional"}>
                  <Teks rows={2} value={data.pola} disabled={!canEdit} placeholder="Apa yang berubah atau berulang? Sebutkan periode pembanding jika ada." onChange={v=>set("pola",v)}/>
                </Bagian>
                <Bagian judul="Wawancara dan insight" info={isiWawancara ? data.wawancara.length+" narasumber · "+data.insightWawancara.length+" insight" : "Opsional"}>
                  {panelWawancara}
                  {panelInsight}
                </Bagian>
                <Bagian key={"uji-"+data.jenis} judul="Hipotesis dan hasil uji" awal={mendalam} info={data.hipotesis.length ? data.hipotesis.length+" hipotesis" : "Opsional"}>
                  {panelHipotesis}
                </Bagian>
                {(jenisTiru || data.kebiasaan.length>0) &&
                  <Bagian key={"acuan-"+data.jenis} judul="Perbandingan cabang acuan" awal={jenisTiru} info={data.kebiasaan.length+" praktik"}>
                    {panelAcuan}
                  </Bagian>}
                <Bagian judul="Pengendalian dan praktik positif" info={kendali ? kendali+" catatan" : "Opsional"}>
                  {panelPengendalian}
                </Bagian>
                <div style={{borderTop:"1px solid var(--border)",padding:"16px 0 12px"}}>
                  <Field label="Kesimpulan auditor">
                    <Teks rows={3} value={data.kesimpulan} disabled={!canEdit} onChange={v=>set("kesimpulan",v)}
                      placeholder="Apa yang dapat disimpulkan dari pemeriksaan? Sebutkan dampak jika ada."/>
                  </Field>
                  <div style={{...gridForm,marginTop:10,alignItems:"center"}}>
                    <Field label="Tingkat keyakinan atas kesimpulan">
                      <Pilih value={data.keyakinan} disabled={!canEdit} onChange={v=>set("keyakinan",v)}
                        opsi={[["fakta","Fakta · bukti memadai"],["dugaan","Dugaan · perlu diuji"]]}/>
                    </Field>
                    <div style={{...kecil,lineHeight:1.55}}>Kejadian bisa dipastikan meski penyebabnya belum diketahui. Batasi kesimpulan pada hal yang didukung bukti.</div>
                  </div>
                  {data.keyakinan==="fakta" && jumlahFakta===0 &&
                    <div style={{...kecil,marginTop:8}}>Belum ada catatan berlabel fakta. Periksa dasar kesimpulan sebelum konfirmasi.</div>}
                </div>
                <Bagian judul="Batas bukti dan hal yang belum diketahui" info={data.belumDiketahui.length ? "Ada catatan" : "Opsional"}>
                  <Teks rows={2} value={data.belumDiketahui.join("\n")} disabled={!canEdit}
                    onChange={v=>set("belumDiketahui",v?v.split("\n"):[])}
                    placeholder="Contoh: penyebab belum dapat dipastikan dari bukti yang tersedia."/>
                </Bagian>
                <Bagian judul="Tindak lanjut, rekomendasi dan eskalasi" info={rekomendasiAda||data.eskalasi?"Terisi":"Opsional"}>
                  {panelRencana}
                </Bagian>
                <Bagian judul="Topik dan ringkasan khusus PPT" info={data.topikAnalisis.length||teksIsi(data.pptRingkas)?"Terisi":"Opsional"}>
                  {panelPpt}
                </Bagian>
              </div>

              <div style={kartu}>
                <div style={{...barisAksi,justifyContent:"space-between",marginBottom:10}}>
                  <div style={{...judulBagian,marginBottom:0}}>3. Tinjau dan simpan</div>
                  <span style={kecil}>{statusDokumen}</span>
                </div>
                <div style={{...kecil,lineHeight:1.6,marginBottom:10}}>
                  Laporan bulanan membaca analisis yang sudah dikonfirmasi dan disimpan.
                  {teksIsi(data.pptRingkas) ? " Ringkasan khusus PPT sudah terisi. Periksa kembali jika kesimpulan berubah." : " Kesimpulan dipakai jika ringkasan khusus PPT kosong."}
                  {" "}Tanda prioritas tidak menyembunyikan fakta lain dari lampiran.
                </div>
                {teksIsi(data.ringkasanWawancaraPpt) && <p style={kecil}>Periksa anonimitas ringkasan wawancara untuk PPT di pratinjau.</p>}
                {terisi.some(f=>!teksIsi(f.sumber)) && <p style={kecil}>Ada catatan tanpa sumber. Periksa kembali rujukan buktinya.</p>}
                {data.hipotesis.some(h=>h.status && h.status!=="belum" && !teksIsi(h.bukti)) &&
                  <p style={kecil}>Ada hasil uji tanpa bukti tertulis. Periksa bagian Hipotesis dan hasil uji.</p>}
                {bulkFakta.trim() && <div role="alert" style={{...kecil,marginBottom:10}}>Teks massal belum menjadi catatan. Pilih “Tambahkan semua catatan” atau kosongkan teks sebelum menyimpan.</div>}
                <Bagian judul="Pratinjau dokumentasi" info={sumberAktif.length+" jenis sumber"}>
                  <pre style={{whiteSpace:"pre-wrap",fontFamily:"inherit",fontSize:12.5,lineHeight:1.6,background:"var(--surface-alt)",borderRadius:8,padding:12,margin:0}}>{ringkasan}</pre>
                  {teksIsi(data.ringkasanWawancaraPpt) && <div style={{fontSize:13,whiteSpace:"pre-wrap",overflowWrap:"anywhere",marginTop:12}}>
                    <b>Ringkasan wawancara untuk PPT</b>
                    <div style={kecil}>Bagian ini terpisah dari teks yang disalin. Hapus nama dan rincian pribadi sebelum konfirmasi.</div>
                    {data.ringkasanWawancaraPpt}
                  </div>}
                  <button className="btn-ghost" onClick={salinRingkasan} style={{marginTop:8}}>{disalin?"Tersalin ✓":"Salin teks"}</button>
                </Bagian>
                <div style={{...barisAksi,justifyContent:"space-between",borderTop:"1px solid var(--border)",paddingTop:12}}>
                  <label style={{...barisAksi,fontSize:13}}>
                    <input type="checkbox" checked={!!data.dikonfirmasi} disabled={!canEdit || saving || (!data.dikonfirmasi && !!siap)} onChange={e=>set("dikonfirmasi",e.target.checked)}/>
                    Saya sudah meninjau dan mengonfirmasi analisis ini
                  </label>
                  {canEdit && <button className="btn" onClick={simpan} disabled={saving}>{teksSimpan}</button>}
                </div>
                {!data.dikonfirmasi && siap && <div style={{...kecil,marginTop:8}}>{siap}</div>}
                {error && <div role="alert" style={{color:"var(--danger-text)",fontSize:13,marginTop:8}}>{error}</div>}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
