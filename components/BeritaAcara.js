import { TEMPORARY_ADJUST_FILTER } from "../lib/stockAdjustFilter";
import { useState, useEffect } from "react";
import { supabase } from "../lib/supabaseClient";
import { sortBranches } from "../lib/branchOrder";
import {
  INVENTARIS_CATEGORIES, freshInventaris, normalizeInventaris, countRusak,
  uploadInventarisMedia, InventarisChecklist, deleteMediaFromStorage, deleteMediaListFromStorage,
  freshInventarisUntuk, normalizeInventarisUntuk, kunciTerpakai,
  itemBelumTersedia, skorInventaris,
} from "./AuditInventaris";
import { pakaiFormatBaru, namaPeriode, INVENTARIS_ITEMS, kunciItem, statusKategori } from "../lib/format-ba";
import { cetakBaruHtml } from "./BeritaAcaraCetakBaru";
import { NexaImportedRow } from "./NexaOpnameImport";
import { nexaBaReference, nexaAppendixHtml } from "../lib/nexaOpnameImport";
import { barisDisplayHtml, batasTanggalPajangBA, displaySaatAudit, mulaiSetelahBA, umurTerhadap } from "../lib/baris-display";
import {
  DisplaySection, muatDisplay, muatSkorDisplayBA, simpanDisplay, periksaDisplay,
  barisDisplayBaru, uploadDisplayMedia, hapusDisplayUntukPeriode,
} from "./DisplayMonitoring";
import { listFailedItems, scoreInfo, formatRupiah, getCatsForRecord, isCriticalItem, isLegacyChecklistRecord } from "../lib/sopConfig";
import { formatRatioPct, formatKesehatanPct } from "../lib/stokConfig";
import { computeStatus as computeStatusKeuangan } from "./AuditKeuangan";

function nowPeriode() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}`;
}
function periodFromDate(dateStr) {
  if (!dateStr) return nowPeriode();
  return dateStr.slice(0, 7); // 'YYYY-MM-DD' -> 'YYYY-MM'
}
function periodeLabel(p) {
  if (!p) return "\u2014";
  const [y, m] = p.split("-");
  return new Date(+y, +m - 1).toLocaleDateString("id-ID", { month: "long", year: "numeric" });
}
function addMonthsToPeriod(period, delta) {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function newStockRow() { return { nama: "", status: "Lengkap", keterangan: "" }; }
// Service manual berada di JSON baris stok, terpisah dari row.barang (selisih).
// Status Lengkap/Selisih tetap keputusan auditor untuk keseluruhan baris.
const POSISI_SERVICE = {
  toko: "Di toko (menunggu penjemputan)",
  kirim: "Dalam pengiriman",
  pusat: "Pusat servis",
  distributor: "Distributor",
};

function daftarService(row) {
  return !row.nexa && Array.isArray(row.barangService) ? row.barangService : [];
}
function serviceBaru(jenis) {
  return { jenis, nama: "", sn: "", qty: 1, posisi: "", bukti: "", tanggal: "", verifikasiPada: "" };
}
function isiService(v) { return String(v ?? "").trim(); }
function masalahService(s, auditDate) {
  if (!auditDate) return "Isi tanggal audit.";
  if (!["Laptop", "Aksesori"].includes(s.jenis) || !isiService(s.nama)) return "Isi jenis dan nama barang.";
  if (s.jenis === "Laptop" && !isiService(s.sn)) return "Isi nomor seri laptop.";
  if (!Number.isSafeInteger(Number(s.qty)) || Number(s.qty) < 1) return "Jumlah harus berupa bilangan bulat positif.";
  if ((s.jenis === "Laptop" || isiService(s.sn)) && Number(s.qty) !== 1) return "Gunakan satu baris untuk setiap nomor seri.";
  if (!Object.prototype.hasOwnProperty.call(POSISI_SERVICE, s.posisi)) return "Pilih posisi barang.";
  if (!isiService(s.bukti)) return "Isi referensi bukti sesuai posisi barang.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.tanggal) || !Number.isFinite(Date.parse(s.tanggal)) ||
      new Date(s.tanggal).toISOString().slice(0, 10) !== s.tanggal || s.tanggal > auditDate)
    return "Tanggal bukti harus valid dan tidak melewati tanggal audit.";
  return "";
}
function rekapService(rows, auditDate) {
  const items = [], serials = new Set();
  const jumlah = { Laptop: 0, Aksesori: 0 };
  const posisi = { toko: 0, kirim: 0, pusat: 0, distributor: 0 };
  const errors = [];
  for (const row of rows) {
    const daftar = daftarService(row);
    if (!daftar.length) continue;
    const nama = isiService(row.nama);
    if (!nama) errors.push("Isi nama barang/brand pada baris stok yang memuat service.");
    if (row.status === "Selisih" && !daftarBarangSelisih(row).some(b => isiService(b.nama))) {
      errors.push(nama + " • Isi nama barang yang selisih saat audit. Jika semua sudah sesuai saat itu, pilih Lengkap.");
    }
    daftar.forEach((s, i) => {
      const sn = isiService(s.sn).replace(/\s/g, "").toUpperCase();
      let masalah = masalahService(s, auditDate);
      if (!masalah && sn && serials.has(sn)) masalah = "SN " + isiService(s.sn) + " sudah tercatat dalam BA ini.";
      if (sn) serials.add(sn);
      if (!masalah && s.verifikasiPada !== auditDate) masalah = "Konfirmasi hasil pemeriksaan barang service.";
      if (masalah) errors.push(nama + " • Service " + (i + 1) + " • " + masalah);
      else {
        jumlah[s.jenis] += Number(s.qty);
        posisi[s.posisi] += Number(s.qty);
      }
      items.push({ ...s, baris: nama });
    });
  }
  return { items, jumlah, posisi, total: jumlah.Laptop + jumlah.Aksesori, error: errors[0] || "" };
}
function ringkasService(data) {
  return data.total + " unit service terverifikasi (" + data.jumlah.Laptop + " laptop, " + data.jumlah.Aksesori + " aksesori)";
}
function catatanService(row) {
  const list = daftarService(row);
  if (!list.length) return "";
  return '<div style="color:#09634c;font-weight:700">' +
    list.reduce((n,s) => n + Number(s.qty), 0) + " unit service terverifikasi</div>";
}
function ringkasanCetakService(data, span, selisih) {
  if (!data.items.length) return "";
  const info = selisih ? "Selisih terpisah pada " + selisih + " baris." : "Tidak ada baris berstatus selisih.";
  return '<tr><td colspan="' + span + '" style="background:#ecf8f1;color:#075941;padding:6px;text-align:left">' +
    '<b>' + ringkasService(data) + '.</b> Service terverifikasi tidak mengurangi skor. ' + info +
    ' Lihat lampiran barang service.</td></tr>';
}

// Lampiran mandiri di luar blok pengaturan tinggi halaman utama, setelah lampiran yang sudah ada.
function denganLampiranService(html, data, cabang, auditDate) {
  if (!data.items.length) return html;
  if (data.error) throw new Error(data.error);
  const tgl = d => d.split("-").reverse().join("/");
  const lokasi = Object.entries(POSISI_SERVICE).filter(([k]) => data.posisi[k])
    .map(([k,label]) => label + " " + data.posisi[k] + " unit").join(" · ");
  const tabel = ["Laptop", "Aksesori"].map(jenis => {
    const items = data.items.filter(s => s.jenis === jenis);
    if (!items.length) return "";
    return `<table><colgroup><col style="width:26%"><col style="width:20%"><col style="width:8%"><col style="width:20%"><col style="width:26%"></colgroup>
      <thead><tr><th colspan="5" class="ba-svc-title">${jenis} · ${data.jumlah[jenis]} unit terverifikasi</th></tr>
      <tr><th>Barang / baris stok</th><th>Nomor seri</th><th>Unit</th><th>Posisi</th><th>Bukti / tanggal</th></tr></thead>
      <tbody>${items.map(s => `<tr><td><b>${esc(s.nama)}</b><br>${esc(s.baris)}</td>
        <td>${esc(isiService(s.sn) || "Tanpa SN")}</td><td>${Number(s.qty)}</td><td>${esc(POSISI_SERVICE[s.posisi])}</td>
        <td>${esc(s.bukti)}<br>${esc(tgl(s.tanggal))}</td></tr>`).join("")}</tbody></table>`;
  }).join("");
  const lampiran = `<style>
    #ba-svc {page-break-before:always;break-before:page;box-sizing:border-box;width:100%;padding:4mm 3mm;
      font:10pt/1.45 Arial,sans-serif;color:#292244;overflow-wrap:anywhere;print-color-adjust:exact;-webkit-print-color-adjust:exact}
    #ba-svc .ba-svc-head {padding:12px 14px;border-bottom:3px solid #f5b535;background:#2b2051;color:white;break-after:avoid}
    #ba-svc table {width:100%;border-collapse:collapse;table-layout:fixed;margin:14px 0;break-inside:auto}
    #ba-svc thead {display:table-header-group} #ba-svc tr {break-inside:avoid;page-break-inside:avoid}
    #ba-svc th,#ba-svc td {text-align:left;vertical-align:top;font:9pt/1.4 Arial,sans-serif;color:#24203e;
      padding:6px 5px;border-bottom:1px solid #ded9ee;white-space:normal;overflow-wrap:anywhere}
    #ba-svc th {font-weight:bold;background:#f1eff7} #ba-svc .ba-svc-title {color:#fff;background:#382b62}
    #ba-svc .ba-svc-count {background:#ebf8f3;color:#085e46;padding:10px;margin:12px 0;font-weight:bold}
    </style><section id="ba-svc">
    <div class="ba-svc-head"><b style="font-size:14pt">Lampiran barang service</b><br>${esc(cabang)} · Audit ${esc(tgl(auditDate))}</div>
    <div class="ba-svc-count">${ringkasService(data)}</div>
    <div>${esc(lokasi)}</div>${tabel}
    <div>Auditor telah mencocokkan status Service di Nexa dengan identitas, jumlah, posisi, dan bukti setiap barang. ${data.posisi.toko ? "Unit di toko telah diperiksa secara fisik. " : ""}Barang service terverifikasi tidak mengurangi skor kelengkapan stok.</div>
    </section>`;
  const idx = html.toLowerCase().lastIndexOf("</body");
  return idx < 0 ? html + lampiran : html.slice(0, idx) + lampiran + html.slice(idx);
}

// Catatan manual melekat pada baris BA. Tidak membuat transaksi di Nexa.
// Satu pertukaran = satu pasangan keluar/masuk dengan jumlah yang sama.
const ARAH_STOK={keluar:"Adjust Out",masuk:"Adjust In",pasangan:"Adjust Out & In"};
const duaArah=m=>m.tujuan==="tukar"||m.tujuan==="pasangan";
const masukSaja=m=>m.tujuan==="masuk";
const umum=m=>Object.prototype.hasOwnProperty.call(ARAH_STOK,m.tujuan);
const TUJUAN_MUTASI = {
  ...ARAH_STOK,
  inventaris: "Alih inventaris",
  rusak: "Rusak tidak bisa diservis",
  tukar: "Barang tertukar",
  retur: "Retur",
};
const HASIL_MUTASI = {
  sesuai: "Sesuai saat pemeriksaan",
  koreksi: "Selisih saat audit, kemudian dikoreksi",
  terbuka: "Selisih belum selesai",
  dokumen: "Stok sesuai, bukti belum lengkap",
};
// Berlaku untuk catatan baru. Catatan lama tidak membuktikan adanya persetujuan CEO.
const TAHAP_BA = {
  belum:"Belum diajukan",
  area:"Diajukan Store Manager, menunggu Area Manager",
  ceo:"Diketahui Area Manager, menunggu persetujuan CEO",
  setuju:"Disetujui CEO",
  tolak:"Ditolak CEO",
};
// Retur dicatat manual. Verifikasi tidak mengirim transaksi ke Nexa.
const TAHAP_RETUR = {
  belum:"Belum diajukan", ceo:"Menunggu persetujuan CEO",
  setuju:"Disetujui CEO", tolak:"Ditolak CEO"
};
const POSISI_RETUR = {
  toko:"Masih di toko", kirim:"Dalam pengiriman", mitra:"Diterima distributor atau pemasok",
  tidak:"Belum ditemukan"
};
const HASIL_RETUR = {
  tunggu:"Belum ditentukan", ganti:"Menunggu barang pengganti",
  terima:"Barang pengganti diterima", out:"Adjust Out tanpa penggantian"
};
const NEXA_RETUR = {
  cek:"Belum diperiksa", belum:"Stok belum berkurang", selesai:"Stok sudah berkurang"
};
const retur=m=>m.tujuan==="retur";
const adaPengganti=m=>retur(m)&&m.hasilRetur==="terima";
const tahapPengajuan=m=>retur(m)?TAHAP_RETUR:umum(m)?{cek:"Belum dikonfirmasi",...TAHAP_BA}:TAHAP_BA;
const JENIS_BUKTI = {
  ba:"Berita acara", wa:"Screenshot WhatsApp", email:"Email pengajuan",
  form:"Form pengajuan internal", lainnya:"Dokumen lainnya", tanpa:"Belum ada bukti",
};
// Pertahankan nomorBA sebagai kunci JSON agar referensi lama tidak hilang.
// Jangan menyimpulkan jenis bukti hanya dari nomor yang pernah dicatat.
const buktiLama=m=>!Object.prototype.hasOwnProperty.call(m,"jenisBukti")&&!!isiService(m.nomorBA);
const tanpaBukti=m=>baruBA(m)&&m.tahapBA!=="belum"&&m.jenisBukti==="tanpa";
const LOKASI_BA = {
  toko:"Di toko", kirim:"Dikirim ke pusat", pusat:"Diterima pusat",
  lain:"Di lokasi lain", tidak:"Belum ditemukan",
};
const POSISI_INVENTARIS={
  dipakai:"Di toko, sudah digunakan", tersedia:"Di toko, belum digunakan", ...LOKASI_BA
};
function posisiMutasi(m){
  if(retur(m))return POSISI_RETUR;
  if(umum(m))return masukSaja(m)?LOKASI_BA:{...LOKASI_BA,dipakai:"Di toko, sudah digunakan",keluar:"Sudah keluar"};
  if(m.tujuan!=="inventaris")return LOKASI_BA;
  return Object.fromEntries(Object.entries(POSISI_INVENTARIS).filter(([k])=>k!=="toko"||m.posisiBA==="toko"));
}
// Untuk entri baru, hasil pemeriksaan fisik dicatat sekali di baris stok.
// Nilai lama disimpan agar catatan pemeriksaan dan koreksi tetap terbaca.
const REKON_BA = {
  baris:"Mengikuti status baris stok",
  cocok:"Fisik tersedia dan sesuai sistem",
  luar:"Fisik di lokasi lain dengan bukti terverifikasi",
  cek:"Keberadaan barang masih perlu dikonfirmasi",
  selisih:"Selisih aktual",
  koreksi:"Selisih aktual yang telah dikoreksi",
};
const EKSEKUSI_BA = {
  belum:"Belum diproses", selesai:"Sudah tercatat di Nexa",
  out:"Baru Adjust Out", masuk:"Baru Adjust In",
};
const baruBA=m=>Object.prototype.hasOwnProperty.call(m,"tahapBA");
const eksternalBA=m=>["kirim","pusat","lain","mitra"].includes(m.posisiBA);
const pilihanFisik=m=>m.rekonBA==="cocok"&&eksternalBA(m)?"luar":m.rekonBA;
const lokasiGabungan=m=>m.posisiBA==="lain"&&!Object.prototype.hasOwnProperty.call(m,"lokasiLain");
function masalahBukti(m){
  if(!["baris","cocok"].includes(m.rekonBA))return null;
  if(!m.posisiBA||m.posisiBA==="tidak")return ["posisiBA","Periksa posisi barang sebelum menyatakan stok sesuai."];
  if(umum(m)&&m.posisiBA==="keluar"){
    const ref=kunciSN(m.buktiPendukung);
    if(!ref||[m.nomorBA,m.persetujuan].some(x=>ref===kunciSN(x)))
      return ["buktiPendukung","Cantumkan bukti pengeluaran barang. Jika belum tersedia, catat tindak lanjut."];
  }
  if(!eksternalBA(m))return null;
  if(retur(m)){
    const ref=kunciSN(m.buktiKirim);
    if(!ref||[m.nomorBA,m.mitraRetur,m.persetujuan].some(x=>ref===kunciSN(x)))
      return ["buktiKirim",m.posisiBA==="mitra"?"Isi bukti penerimaan oleh distributor atau pemasok.":"Isi resi atau surat jalan untuk menelusuri barang retur."];
    return null;
  }
  if(m.posisiBA==="lain"&&!lokasiGabungan(m)&&!isiService(m.lokasiLain))return ["lokasiLain","Isi nama lokasi tempat barang berada."];
  if(!isiService(m.buktiKirim)||(isiService(m.lokasiLain)&&kunciSN(m.buktiKirim)===kunciSN(m.lokasiLain))||
    (isiService(m.nomorBA)&&kunciSN(m.buktiKirim)===kunciSN(m.nomorBA)))
    return ["buktiKirim","Isi referensi resi, surat jalan, atau bukti serah terima. Nama lokasi dan referensi pengajuan saja belum cukup."];
  if(m.posisiBA==="pusat"&&!isiService(m.buktiTerima))return ["buktiTerima","Isi bukti penerimaan pusat. Jika baru ada bukti kirim, pilih Dikirim ke pusat."];
  return null;
}
function kendalaFisik(m){
  if(!baruBA(m))return null;
  if(m.rekonBA==="cek")return ["posisiBA","Konfirmasi keberadaan barang dari catatan sebelumnya."];
  if(m.rekonBA==="baris"&&lokasiGabungan(m))return ["lokasiLain","Pisahkan nama lokasi dan referensi bukti terlebih dahulu."];
  return masalahBukti(m);
}
// Jika sudah keluar dan belum dibukukan pada saat audit, koreksi berikutnya
// tidak mengganti status atau detail selisih awal pada baris stok.
const keluarBelumDicatat=(m,tanggal)=>umum(m)&&m.posisiBA==="keluar"&&
  (["belum","masuk"].includes(m.nexaBA)||!!(tanggal&&m.tanggalOut&&m.tanggalOut>tanggal));
const selisihKeluar=(m,tanggal)=>!!m.selisihKeluarAwal||keluarBelumDicatat(m,tanggal);
function hambatanLengkap(row,auditDate){
  return daftarMutasi(row).flatMap((m,i)=>{
    const selisih=selisihSaatAudit(m)||selisihKeluar(m,auditDate);
    const masalah=baruBA(m)&&row.status==="Selisih"&&lokasiGabungan(m)&&m.rekonBA==="cocok"?
      ["lokasiLain","Pisahkan nama lokasi dan referensi bukti sebelum memilih Lengkap."]:kendalaFisik(m);
    if(!selisih&&!masalah)return [];
    const jenis=TUJUAN_MUTASI[m.tujuan]||"Verifikasi";
    const label=jenis+" "+(i+1)+(isiService(m.nama)?" · "+m.nama:"");
    const kondisi=baruBA(m)?REKON_BA[pilihanFisik(m)]:HASIL_MUTASI[m.hasil];
    const pesan=selisihKeluar(m,auditDate)?"Barang sudah keluar dan Adjust Out belum tercatat saat audit. Pertahankan Selisih dan lengkapi rinciannya.":selisih?"Riwayat audit mencatat “"+kondisi+"”. Pertahankan Selisih dan catat tindak lanjut pada verifikasi ini.":masalah[1];
    return [{i,label,pesan,key:selisih?(baruBA(m)?"catatan":"hasil"):masalah[0]}];
  });
}
function fokusBukti(tombol,{i,key}){
  const input=tombol?.closest?.(".ba-stok-manual")?.querySelector('[data-ba-verifikasi="'+i+'-'+key+'"]');
  if(input){const detail=input.closest?.("details");if(detail)detail.open=true;input.focus({preventScroll:true});input.scrollIntoView({block:"center",behavior:"smooth"});}
}
const adaOut=m=>!masukSaja(m)&&["selesai","out"].includes(m.nexaBA);
const adaIn=m=>(duaArah(m)||masukSaja(m))&&["selesai","masuk"].includes(m.nexaBA);
const waktuBA=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
// Satu retur tetap dihitung sekali, termasuk bila SN pengganti berbeda.
const adaSusulan=m=>retur(m)&&["toko","kirim"].includes(m.posisiBA)&&!!(isiService(m.buktiSusulan)&&m.tanggalSusulan);
function cekStatusRetur(m){
  if(tanpaBukti(m))return "Perlu konfirmasi";
  if(kendalaFisik({...m,rekonBA:"baris"}))return "Lokasi atau bukti retur perlu dikonfirmasi";
  if(m.nexaBA==="selesai"&&m.tahapBA!=="setuju")return "Stok berkurang sebelum persetujuan terkonfirmasi";
  if(m.tahapBA!=="setuju")return TAHAP_RETUR[m.tahapBA]||"Pengajuan belum lengkap";
  if(!isiService(m.persetujuan)||!tanggalValid(m.tanggalCEO))return "Perlu bukti persetujuan CEO";
  if(m.nexaBA==="belum")return "Disetujui CEO, stok belum berkurang";
  if(m.nexaBA!=="selesai")return "Periksa pengurangan stok di Nexa";
  if(!isiService(m.refOut)||!tanggalValid(m.tanggalOut))return "Bukti pengurangan stok belum lengkap";
  if(m.tanggalOut<m.tanggalCEO)return "Periksa urutan persetujuan dan transaksi";
  if(m.posisiBA==="toko"&&!adaSusulan(m))return "Stok berkurang, barang masih di toko";
  if(m.posisiBA!=="mitra"&&!adaSusulan(m))return "Menunggu konfirmasi penerimaan retur";
  if(m.hasilRetur==="out")return "";
  if(m.hasilRetur==="ganti")return HASIL_RETUR.ganti;
  if(!adaPengganti(m))return "Menunggu penyelesaian retur";
  if(isiService(m.sn)&&kunciSN(m.sn)===kunciSN(m.snIn))return "Periksa SN pengganti yang sama";
  if(!isiService(m.refIn))return "Periksa pencatatan pengganti di Nexa";
  return "";
}
function cekRetur(m,auditDate){
  if(isiService(m.buktiSusulan)||m.tanggalSusulan){
    if(!adaSusulan(m)||!tanggalValid(m.tanggalSusulan)||m.tanggalSusulan>waktuBA()||(auditDate&&m.tanggalSusulan<=auditDate))
      return "Lengkapi bukti dan tanggal penerimaan pemasok setelah audit.";
    if([m.nomorBA,m.buktiKirim,m.persetujuan,m.mitraRetur].some(v=>kunciSN(v)===kunciSN(m.buktiSusulan)))
      return "Isi referensi bukti penerimaan susulan dari pemasok.";
  }
  const ada=k=>!!isiService(m[k]);
  if(!ada("mitraRetur")||!ada("alasanRetur"))return "Isi distributor atau pemasok dan alasan retur.";
  if(!Object.prototype.hasOwnProperty.call(HASIL_RETUR,m.hasilRetur))return "Pilih penyelesaian retur.";
  if(adaPengganti(m)){
    if(!ada("namaIn")||(m.jenis==="Laptop"&&!ada("snIn")))return "Lengkapi identitas pengganti termasuk SN untuk laptop.";
    if(!tanggalValid(m.tanggalIn)||m.tanggalIn>waktuBA())return "Periksa tanggal penerimaan pengganti.";
  }
  if(ada("tanggalOut")&&(!tanggalValid(m.tanggalOut)||m.tanggalOut>waktuBA()))return "Periksa tanggal stok berkurang di Nexa.";
  return "";
}
function statusProses(m) {
  if(retur(m))return cekStatusRetur(m)||cekRetur(m)||(m.rekonBA==="koreksi"?"Koreksi terverifikasi":"Retur terverifikasi");
  if(!baruBA(m))return HASIL_MUTASI[m.hasil]||"";
  if(tanpaBukti(m))return "Perlu konfirmasi";
  if(m.rekonBA==="selisih")return "Selisih belum selesai";
  if(m.rekonBA==="baris"&&kendalaFisik(m))return "Perlu klarifikasi";
  if(m.rekonBA==="cek"||m.posisiBA==="tidak")return "Perlu klarifikasi";
  if(m.nexaBA&&m.nexaBA!=="belum"&&m.tahapBA!=="setuju")return "Perlu klarifikasi eksekusi Nexa";
  if(m.tahapBA==="tolak")return "Pengajuan ditolak";
  if(m.tahapBA==="cek")return "Persetujuan CEO belum dikonfirmasi";
  if(m.tahapBA==="belum")return "Belum diajukan";
  if(m.tahapBA==="area")return "Menunggu Area Manager";
  if(m.tahapBA==="ceo")return "Menunggu persetujuan CEO";
  if(m.tahapBA!=="setuju"||!m.nexaBA||!m.rekonBA)return "Belum lengkap";
  if(m.nexaBA==="belum")return "Menunggu eksekusi Accounting Manager";
  if(m.nexaBA!=="selesai")return "Transaksi baru sebagian";
  if(umum(m)&&m.selisihKeluarAwal)return "Koreksi terverifikasi";
  if(m.rekonBA==="baris"&&m.statusBaris==="Selisih")return "Transaksi terverifikasi · baris tetap Selisih";
  return m.rekonBA==="koreksi"?"Koreksi terverifikasi":"Terverifikasi";
}
function hasilBA(m){
  if(umum(m)&&m.selisihKeluarAwal)return siapMutasi(m)?"koreksi":"terbuka";
  if(m.rekonBA==="selisih")return "terbuka";
  if(m.rekonBA==="koreksi")return "koreksi";
  return siapMutasi(m)?"sesuai":"dokumen";
}
function siapMutasi(m){
  if(retur(m))return !cekStatusRetur(m)&&!cekRetur(m);
  if(!baruBA(m))return ["sesuai","koreksi"].includes(m.hasil);
  return !tanpaBukti(m)&&m.tahapBA==="setuju"&&m.nexaBA==="selesai"&&m.posisiBA!=="tidak"&&
    ["cocok","koreksi","baris"].includes(m.rekonBA)&&!(m.rekonBA==="baris"&&kendalaFisik(m));
}
function butuhCatatan(m) {
  if(retur(m)){
    return tanpaBukti(m)||!!kendalaFisik({...m,rekonBA:"baris"})||m.rekonBA==="koreksi"||
      ["tolak","belum","cek"].includes(m.tahapBA)||(m.tahapBA==="setuju"&&m.nexaBA==="belum")||
      (m.nexaBA==="selesai"&&(m.tahapBA!=="setuju"||(m.posisiBA==="toko"&&!adaSusulan(m))||
        !isiService(m.refOut)||!m.tanggalOut||m.tanggalOut<m.tanggalCEO))||
      (adaPengganti(m)&&!!isiService(m.sn)&&kunciSN(m.sn)===kunciSN(m.snIn));
  }
  if(!baruBA(m))return m.hasil!=="sesuai";
  return tanpaBukti(m)||!["cocok","baris"].includes(m.rekonBA)||
    (m.rekonBA==="baris"&&!!kendalaFisik(m))||["tolak","belum","cek"].includes(m.tahapBA)||
    (m.tahapBA!=="setuju"&&m.nexaBA!=="belum");
}
function ubahProses(m,patch){
  const n={...m,verifikasiPada:"",...patch};
  if(!baruBA(n))return n;
  if(patch.verifikasiPada&&keluarBelumDicatat(n,patch.verifikasiPada))n.selisihKeluarAwal=true;
  // Ganti arah hanya pada draf. Jangan bawa transaksi atau persetujuan ke arah baru.
  if("arahStok" in patch&&patch.arahStok!==m.arahStok){
    const awal=mutasiBaru(n.arahStok||"adjust",m.jenis);
    return {...awal,nama:m.nama,sn:m.sn,qty:m.qty,catatan:m.catatan,peruntukan:m.peruntukan||""};
  }
  // Nilai lama memadukan lokasi dan bukti. Jangan menyimpulkan ada bukti dari nama lokasi.
  if(lokasiGabungan(m)&&("rekonBA" in patch||"posisiBA" in patch||"lokasiLain" in patch||"buktiKirim" in patch)){
    n.catatanLokasiLama=m.buktiKirim||"";
    n.lokasiLain=patch.lokasiLain??"";
    n.buktiKirim=patch.buktiKirim??"";
  }
  if("posisiBA" in patch&&m.posisiBA!==n.posisiBA&&!("rekonBA" in patch)&&m.rekonBA==="cocok"&&
    !(["kirim","pusat"].includes(m.posisiBA)&&["kirim","pusat"].includes(n.posisiBA)))n.rekonBA="baris";
  if("posisiBA" in patch&&m.posisiBA!==n.posisiBA&&(m.posisiBA==="lain"||n.posisiBA==="lain")&&!("buktiKirim" in patch))n.buktiKirim="";
  if(n.rekonBA==="luar")n.rekonBA="cocok";
  if(n.posisiBA!=="lain")n.lokasiLain="";
  if(!n.rekonBA)n.rekonBA="baris";
  if(["belum","cek"].includes(n.tahapBA)||!n.tahapBA){n.nomorBA="";n.tanggalBA="";n.jenisBukti="";}
  if(n.tahapBA!=="setuju"){n.persetujuan="";n.tanggalCEO="";}
  if(!eksternalBA(n))n.buktiKirim="";
  if(n.posisiBA!=="pusat")n.buktiTerima="";
  if(!adaOut(n)){n.refOut="";n.tanggalOut="";}
  if(retur(n)){
    if(!["toko","kirim"].includes(n.posisiBA)){n.buktiSusulan="";n.tanggalSusulan="";}
    if(!adaPengganti(n)){n.namaIn="";n.snIn="";n.refIn="";n.tanggalIn="";}
    if("posisiBA" in patch&&m.posisiBA!==n.posisiBA&&!("buktiKirim" in patch))n.buktiKirim="";
  }else if(!adaIn(n)){n.refIn="";n.tanggalIn="";}
  return {...n,hasil:hasilBA(n)};
}
function cekProses(m,auditDate){
  const ada=k=>!!isiService(m[k]);
  const validDate=k=>tanggalValid(m[k])&&m[k]<=waktuBA();
  const opsi=(map,k)=>Object.prototype.hasOwnProperty.call(map,m[k]);
  if(!opsi(posisiMutasi(m),"posisiBA"))return "Pilih posisi saat audit.";
  if(m.rekonBA==="luar"||!opsi(REKON_BA,"rekonBA"))return "Periksa posisi barang dan konfirmasi ulang catatan stok.";
  if(!opsi(tahapPengajuan(m),"tahapBA"))return "Pilih tahap pengajuan.";
  if(!opsi(retur(m)?NEXA_RETUR:EKSEKUSI_BA,"nexaBA"))return "Pilih status transaksi Nexa.";
  if(!duaArah(m)&&["out","masuk"].includes(m.nexaBA))return "Status sebagian hanya berlaku untuk Adjust Out & In.";
  if(!["belum","cek"].includes(m.tahapBA)){
    if(!buktiLama(m)&&!opsi(JENIS_BUKTI,"jenisBukti"))return "Pilih jenis bukti pengajuan atau Belum ada bukti.";
    if((!tanpaBukti(m)||ada("tanggalBA"))&&!validDate("tanggalBA"))return "Periksa tanggal pengajuan.";
    if(tanpaBukti(m)&&!ada("catatan"))return "Jelaskan bukti yang belum tersedia dan tindak lanjutnya.";
  }
  if(m.tahapBA==="setuju"){
    if(!ada("persetujuan")||!validDate("tanggalCEO"))return "Isi referensi dan tanggal persetujuan CEO.";
    if(m.tanggalBA&&m.tanggalCEO<m.tanggalBA)return "Tanggal persetujuan mendahului pengajuan.";
  }
  const masalah=masalahBukti(m);
  if(masalah&&m.rekonBA!=="baris")return masalah[1];
  if(m.rekonBA==="koreksi"&&m.rekonSebelumnya==="baris"){
    const masalahAwal=kendalaFisik({...m,rekonBA:"baris"});
    if(masalahAwal)return masalahAwal[1];
  }
  if(m.rekonBA==="koreksi"&&(m.nexaBA!=="selesai"||m.tahapBA!=="setuju"))return "Koreksi belum lengkap. Catat selisih awal sampai persetujuan dan transaksi selesai.";
  if(retur(m)){
    const error=cekRetur(m,auditDate);
    if(error)return error;
    if(m.rekonBA==="koreksi"&&!siapMutasi(m))return "Pastikan retur telah terverifikasi sebelum menandai koreksi.";
  }
  if(!retur(m))for(const k of ["Out","In"]){
    if(!(k==="Out"?adaOut(m):adaIn(m)))continue;
    const date=m["tanggal"+k];
    if(!ada("ref"+k)||!validDate("tanggal"+k))return "Lengkapi nomor dan tanggal Adjust "+k+".";
    if(m.tahapBA==="setuju"&&date<m.tanggalCEO)return "Tanggal Adjust "+k+" mendahului persetujuan CEO. Periksa bukti dan urutan transaksi.";
  }
  if(butuhCatatan(m)&&!ada("catatan"))return "Isi kondisi awal dan tindak lanjut.";
  if(m.hasil!==hasilBA(m))return "Periksa status baris dan konfirmasi ulang catatan.";
  return "";
}
function infoProses(m){
  if(!baruBA(m))return "";
  const tanggal=t=>t?t.split("-").reverse().join("/"):"";
  return [retur(m)?"Saat audit · "+posisiMutasi(m)[m.posisiBA]:posisiMutasi(m)[m.posisiBA],
    m.selisihKeluarAwal&&"Saat audit barang sudah keluar dan Adjust Out belum tercatat.",
    adaSusulan(m)&&"Diterima pemasok setelah audit · "+tanggal(m.tanggalSusulan)+" · "+m.buktiSusulan,m.posisiBA==="lain"&&m.lokasiLain,
    m.buktiKirim&&(lokasiGabungan(m)?"Lokasi / bukti tercatat · ":"Bukti kirim / serah terima · ")+m.buktiKirim,
    m.buktiTerima&&"Diterima · "+m.buktiTerima,m.rekonBA==="baris"?"Status baris stok · "+m.statusBaris:
      lokasiGabungan(m)&&m.rekonBA==="cocok"?"Identitas dan jumlah cocok setelah ditelusuri":REKON_BA[pilihanFisik(m)],
    m.tahapBA!=="belum"&&m.tanggalBA&&"Tanggal pengajuan · "+tanggal(m.tanggalBA),
    m.tahapBA!=="belum"&&JENIS_BUKTI[m.jenisBukti]&&"Bukti pengajuan · "+JENIS_BUKTI[m.jenisBukti],
    isiService(m.nomorBA)&&"Referensi pengajuan · "+m.nomorBA,
    retur(m)?TAHAP_RETUR[m.tahapBA]:m.tahapBA==="ceo"&&statusProses(m)==="Menunggu persetujuan CEO"?"Diketahui Area Manager":tahapPengajuan(m)[m.tahapBA],
    m.tahapBA==="setuju"&&"Bukti CEO · "+m.persetujuan+" · "+tanggal(m.tanggalCEO),
    !retur(m)&&m.nexaBA!=="belum"&&"Nexa · "+EKSEKUSI_BA[m.nexaBA],
    !retur(m)&&m.tahapBA==="setuju"&&m.nexaBA!=="belum"&&"Pelaksana · Accounting Manager"
  ].filter(x=>x&&x!==statusProses(m)).map(esc).join("<br>");
}

function daftarMutasi(row) {
  return !row.nexa && Array.isArray(row.verifikasiBarang) ? row.verifikasiBarang : [];
}
function mutasiBaru(tujuan, jenis) {
  return {tujuan, jenis, nama:"", sn:"", qty:1, refOut:"", tanggalOut:"",
    persetujuan:"", hasil:"dokumen", catatan:"", verifikasiPada:"",
    tahapBA:"",jenisBukti:"",posisiBA:"",lokasiLain:"",rekonBA:"baris",nexaBA:"",nomorBA:"",tanggalBA:"",tanggalCEO:"",buktiKirim:"",buktiTerima:"",
    ...(tujuan==="adjust"?{arahStok:""}:
        Object.prototype.hasOwnProperty.call(ARAH_STOK,tujuan)?
          {arahStok:tujuan,peruntukan:"",lokasi:"",buktiPendukung:"",namaIn:"",snIn:"",refIn:"",tanggalIn:""}:
        tujuan==="retur"?{mitraRetur:"",alasanRetur:"",hasilRetur:"tunggu",namaIn:"",snIn:"",refIn:"",tanggalIn:"",nexaBA:"cek"}:
        tujuan==="inventaris" ? {peruntukan:"",lokasi:""} :
        tujuan==="rusak" ? {kerusakan:"",buktiTeknis:""} :
        {namaIn:"",snIn:"",refIn:"",tanggalIn:""})};
}
const kunciSN = value => isiService(value).replace(/\s/g,"").toUpperCase();
const mutasiTerbuka = m => !siapMutasi(m);
const selisihSaatAudit = m => ["koreksi","terbuka"].includes(m.hasil) || (baruBA(m)&&["selisih","koreksi"].includes(m.rekonBA));
function tanggalValid(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0,10) === v;
}
function cekMutasi(m,auditDate) {
  const ada=k=>!!isiService(m[k]);
  const tukar=duaArah(m);
  if(!tanggalValid(auditDate))return "Isi tanggal audit.";
  if(m.tujuan==="adjust")return "Pilih jenis transaksi Adjust Stock.";
  if(umum(m)){
    if(!baruBA(m)||m.arahStok!==m.tujuan)return "Periksa jenis transaksi.";
    if(!ada("peruntukan"))return "Isi peruntukan barang.";
  }
  if(!Object.prototype.hasOwnProperty.call(TUJUAN_MUTASI,m.tujuan))return "Pilih tujuan verifikasi.";
  if(!["Laptop","Aksesori"].includes(m.jenis)||!ada("nama"))return "Lengkapi jenis dan nama barang.";
  if(retur(m)&&!baruBA(m))return "Periksa tahap pengajuan retur.";
  if(baruBA(m)){
    const masalah=cekProses(m,auditDate);
    if(masalah)return masalah;
  }
  const pending=mutasiTerbuka(m);
  if(tukar&&(!pending||adaIn(m))&&!ada("namaIn"))return "Isi nama dan tipe barang masuk.";
  if(m.jenis==="Laptop"&&(!ada("sn")||(tukar&&(!pending||adaIn(m))&&!ada("snIn"))))return "Lengkapi nomor seri laptop.";
  if(!Number.isSafeInteger(Number(m.qty))||Number(m.qty)<1)return "Jumlah unit harus bilangan bulat positif.";
  if((m.jenis==="Laptop"||ada("sn")||((tukar||adaPengganti(m))&&ada("snIn")))&&Number(m.qty)!==1)return "Gunakan satu catatan per nomor seri.";
  if(tukar&&kunciSN(m.nama)===kunciSN(m.namaIn)&&kunciSN(m.sn)===kunciSN(m.snIn))
    return "Nama, tipe dan SN sama. Periksa kembali identitas kedua barang.";
  if(m.tujuan==="inventaris"&&(!ada("peruntukan")||!ada("lokasi")))return "Lengkapi peruntukan dan lokasi inventaris.";
  if(m.tujuan==="rusak"&&!ada("kerusakan"))return "Jelaskan kerusakan barang.";
  if(!Object.prototype.hasOwnProperty.call(HASIL_MUTASI,m.hasil))return "Pilih hasil pemeriksaan.";
  if(!baruBA(m)&&m.hasil!=="sesuai"&&!ada("catatan"))return "Jelaskan kondisi awal dan tindak lanjut atau bukti yang masih kurang.";
  if(!pending&&!ada("persetujuan"))return "Isi referensi persetujuan.";
  if(!pending&&m.tujuan==="rusak"&&!ada("buktiTeknis"))return "Isi referensi hasil pemeriksaan teknis.";
  const arah=masukSaja(m)?["In"]:tukar||adaPengganti(m)?["Out","In"]:["Out"];
  const hariIni=new Date(Date.now()+7*60*60*1000).toISOString().slice(0,10); // WIB
  if(!retur(m))for(const k of arah){
    const t=m["tanggal"+k];
    if(!pending&&(!ada("ref"+k)||!t))return "Lengkapi nomor dan tanggal Adjust "+k+".";
    if(t&&!tanggalValid(t))return "Periksa tanggal Adjust "+k+".";
    if(t&&t>hariIni)return "Tanggal Adjust "+k+" belum terjadi.";
    if(!baruBA(m)&&t&&m.hasil==="sesuai"&&t>auditDate)return "Transaksi setelah tanggal audit tidak dapat dinyatakan sesuai saat pemeriksaan.";
  }
  if(m.hasil==="koreksi"&&!arah.some(k=>m["tanggal"+k]>=auditDate))return "Periksa tanggal koreksi. Setidaknya satu transaksi harus terjadi saat atau setelah audit.";
  return "";
}
function rekapVerifikasi(rows,auditDate) {
  const data=rekapService(rows,auditDate);
  const serials=new Set(data.items.map(x=>kunciSN(x.sn)).filter(Boolean));
  const mutasi=[], jumlahMutasi={inventaris:0,rusak:0,tukar:0,retur:0};
  const tanpaSN=new Set();
  let tertunda=0,koreksi=0;
  for(const row of rows) {
    const list=daftarMutasi(row);
    if(!list.length)continue;
    const baris=isiService(row.nama);
    if(!baris)data.error||="Isi nama barang atau brand pada baris stok.";
    if(row.status==="Selisih"&&!daftarBarangSelisih(row).some(b=>isiService(b.nama)))
      data.error||=baris+" · Isi detail barang yang selisih saat audit.";
    list.forEach((m,i)=>{
      let masalah=cekMutasi(m,auditDate);
      const id=baris+" · "+(TUJUAN_MUTASI[m.tujuan]||"Verifikasi")+" "+(i+1)+" · ";
      const sns=new Set([kunciSN(m.sn),(duaArah(m)||adaPengganti(m))?kunciSN(m.snIn):""].filter(Boolean));
      for(const sn of sns){
        if(serials.has(sn))masalah||="SN "+sn+" sudah tercatat pada verifikasi lain di BA ini.";
        serials.add(sn);
      }
      if(!sns.size&&(isiService(m.refOut)||isiService(m.refIn)||isiService(m.nomorBA))){
        const key=JSON.stringify([m.refOut||m.refIn||m.nomorBA,m.nama,m.tujuan,m.namaIn,m.refIn,m.lokasi,m.peruntukan,m.buktiTeknis,m.mitraRetur,m.hasilRetur,retur(m)?m.buktiKirim:""].map(kunciSN));
        if(tanpaSN.has(key))masalah||="Rincian transaksi yang sama sudah ada. Gabungkan jumlah aksesori tanpa SN.";
        tanpaSN.add(key);
      }
      if(baruBA(m)&&m.rekonBA==="baris"&&!["Lengkap","Selisih"].includes(row.status))masalah||="Tentukan status baris stok.";
      if(row.status==="Lengkap"&&m.rekonBA==="baris")masalah||=kendalaFisik(m)?.[1];
      if((selisihSaatAudit(m)||selisihKeluar(m,auditDate))&&row.status!=="Selisih")masalah||="Pilih Selisih dan catat kondisi awal saat audit.";
      if(m.verifikasiPada!==auditDate)masalah||="Konfirmasi catatan auditor.";
      if(masalah)data.error||=id+masalah;
      else if(mutasiTerbuka(m))tertunda++;
      else {
        jumlahMutasi[m.tujuan]=(jumlahMutasi[m.tujuan]||0)+Number(m.qty);
        if(m.hasil==="koreksi")koreksi++;
      }
      mutasi.push({...m,baris,statusBaris:row.status});
    });
  }
  return {...data,mutasi,jumlahMutasi,tertunda,koreksi,ada:data.items.length>0||mutasi.length>0};
}
function ringkasVerifikasi(data) {
  const tahap=new Map();
  for(const m of data.mutasi){
    if(baruBA(m)&&mutasiTerbuka(m)){
      const label=(retur(m)?"Retur · ":umum(m)?ARAH_STOK[m.tujuan]+" · ":"")+statusProses(m);
      tahap.set(label,(tahap.get(label)||0)+1);
    }
  }
  return [data.total?ringkasService(data):"",
    ...Object.entries(data.jumlahMutasi).filter(([,v])=>v).map(([k,v])=>
      TUJUAN_MUTASI[k]+" "+v+((k==="tukar"||k==="pasangan")?" pasang":" unit")+" terverifikasi"),
    data.koreksi&&data.koreksi+" catatan dikoreksi setelah temuan",
    data.tertunda&&data.tertunda+" catatan belum tuntas", ...Array.from(tahap,([k,n])=>k+" ("+n+")")
  ].filter(Boolean).join(" · ");
}
function catatanVerifikasi(row){
  const list=daftarMutasi(row);
  return catatanService(row)+Object.entries(TUJUAN_MUTASI).map(([k,nama])=>{
    const group=list.filter(m=>m.tujuan===k);
    if(!group.length)return "";
    const pending=group.filter(mutasiTerbuka).length;
    const qty=group.filter(m=>!mutasiTerbuka(m)).reduce((n,m)=>n+Number(m.qty),0);
    const info=[qty&&qty+((k==="tukar"||k==="pasangan")?" pasang":" unit")+" terverifikasi",pending&&pending+" catatan belum tuntas"].filter(Boolean).join(", ");
    return '<div style="font-weight:600;color:'+(pending?"#985107":"#413366")+'">'+nama+" · "+info+"</div>";
  }).join("");
}
function ringkasanCetakVerifikasi(data,span,selisih){
  if(!data.mutasi.length)return ringkasanCetakService(data,span,selisih);
  return '<tr><td colspan="'+span+'" style="background:#f3effb;color:#39245b;padding:6px;text-align:left"><b>'+
    esc(ringkasVerifikasi(data))+'</b><br>Skor mengikuti status baris saat audit. Lihat lampiran verifikasi barang.</td></tr>';
}
function lampiranVerifikasi(html,data,cabang,auditDate) {
  if(data.error)throw new Error(data.error);
  const service=denganLampiranService(html,data,cabang,auditDate);
  if(!data.mutasi.length)return service;
  const teks=x=>esc(isiService(x)||"—");
  const tgl=v=>v?teks(v.split("-").reverse().join("/")):"—";
  const transaksi=(m,arah)=>baruBA(m)&&!(arah==="In"?adaIn(m):adaOut(m))
    ? "Adjust "+arah+" belum diproses"
    : "<b>Adjust "+arah+"</b><br>"+teks(m["ref"+arah])+" · "+tgl(m["tanggal"+arah])+(m["tanggal"+arah]>auditDate?" (setelah audit)":"");
  const barang=(m,k)=>"<b>"+teks(m["nama"+k])+"</b><br>"+teks(m.jenis)+(m["sn"+k]?" · SN "+teks(m["sn"+k]):"");
  const tabel=Object.entries(TUJUAN_MUTASI).map(([k,title])=>{
    const items=data.mutasi.filter(m=>m.tujuan===k);
    if(!items.length)return "";
    const tukar=k==="tukar"||k==="pasangan";
    const rows=items.map(m=>{
      if(retur(m)){
        const tanggal=t=>tgl(t)+(t>auditDate?" (setelah audit)":"");
        const stok=[teks(NEXA_RETUR[m.nexaBA]),m.refOut&&teks(m.refOut),m.tanggalOut&&tanggal(m.tanggalOut)].filter(Boolean).join(" · ");
        const pengganti=adaPengganti(m)?"<br>"+barang(m,"In")+"<br>Diterima · "+tanggal(m.tanggalIn)+
          "<br>Nexa · "+(isiService(m.refIn)?teks(m.refIn):"Belum dikonfirmasi"):"";
        return '<tr><td><b>'+teks(m.baris)+'</b><br>'+Number(m.qty)+' unit<br>'+teks(m.mitraRetur)+'</td><td>'+
          barang(m,"")+'<br>'+teks(m.alasanRetur)+'<br>'+stok+'</td><td>'+teks(HASIL_RETUR[m.hasilRetur])+pengganti+
          '</td><td><b>'+teks(statusProses(m))+'</b><br>'+infoProses(m)+(isiService(m.catatan)?"<br>"+teks(m.catatan):"")+'</td></tr>';
      }
      if(umum(m)){
        const arah=masukSaja(m)?"In":"Out";
        const alasan=[teks(m.peruntukan),m.lokasi&&"Lokasi · "+teks(m.lokasi),m.buktiPendukung&&"Bukti · "+teks(m.buktiPendukung)].filter(Boolean).join("<br>");
        const detail=tukar?barang(m,"In")+"<br>"+transaksi(m,"In")+"<br>"+alasan:alasan;
        return '<tr><td><b>'+teks(m.baris)+'</b><br>'+Number(m.qty)+(tukar?" pasang":" unit")+'</td><td>'+
          barang(m,"")+'<br>'+transaksi(m,arah)+'</td><td>'+detail+
          '</td><td><b>'+teks(statusProses(m))+'</b><br>'+infoProses(m)+(isiService(m.catatan)?"<br>"+teks(m.catatan):"")+'</td></tr>';
      }
      const detail=tukar?barang(m,"In")+"<br>"+transaksi(m,"In"):
        k==="inventaris"?teks(m.peruntukan)+"<br>Lokasi · "+teks(m.lokasi):
        teks(m.kerusakan)+"<br>Bukti teknis · "+teks(m.buktiTeknis);
      return '<tr><td><b>'+teks(m.baris)+'</b><br>'+Number(m.qty)+(tukar?" pasang":" unit")+
        '</td><td>'+barang(m,"")+"<br>"+transaksi(m,"Out")+'</td><td>'+detail+
        '</td><td><b style="color:'+(mutasiTerbuka(m)?"#925009":"#322358")+'">'+teks(statusProses(m))+
         '</b><br>'+(baruBA(m)?infoProses(m):'Persetujuan · '+teks(m.persetujuan))+(isiService(m.catatan)?"<br>"+teks(m.catatan):"")+'</td></tr>';
    }).join("");
    return '<table><colgroup><col style="width:16%"><col style="width:28%"><col style="width:27%"><col style="width:29%"></colgroup>'+
      '<thead><tr><th colspan="4" class="ba-mut-title">'+title+'</th></tr><tr><th>Baris stok</th><th>'+(k==='retur'?'Barang retur':k==='masuk'?'Barang masuk':'Barang keluar')+'</th><th>'+
      (k==="retur"?"Penyelesaian":k==="keluar"||k==="masuk"?"Peruntukan":k==="pasangan"?"Barang masuk dan peruntukan":tukar?"Barang masuk":k==="inventaris"?"Penggunaan":"Kerusakan")+'</th><th>Hasil pemeriksaan</th></tr></thead><tbody>'+rows+'</tbody></table>';
  }).join("");
  const lampiran=`<style>
    #ba-mut{break-before:page;page-break-before:always;font:10pt/1.45 Arial,sans-serif;color:#292244;padding:4mm 3mm;overflow-wrap:anywhere;print-color-adjust:exact;-webkit-print-color-adjust:exact}
    #ba-mut header{background:#2b2051;color:#fff;padding:13px;border-bottom:3px solid #efb439}
    #ba-mut table{border-collapse:collapse;table-layout:fixed;width:100%;margin:14px 0;break-inside:auto}
    #ba-mut thead{display:table-header-group} #ba-mut tr{break-inside:avoid;page-break-inside:avoid}
    #ba-mut td,#ba-mut th{font:9pt/1.4 Arial,sans-serif;padding:7px 5px;text-align:left;vertical-align:top;overflow-wrap:anywhere;white-space:normal;border-bottom:1px solid #dcd8ea}
    #ba-mut th{font-weight:bold;background:#f2effa;color:#322358} #ba-mut .ba-mut-title{color:white;background:#422d6f}
    </style><section id="ba-mut"><header><b style="font-size:14pt">Lampiran verifikasi barang</b><br>${teks(cabang)} · Audit ${tgl(auditDate)}</header>
    <p>${teks(ringkasVerifikasi({...data,total:0}))}</p>${tabel}
    <p>Skor mengikuti kondisi awal saat audit.${data.mutasi.some(m=>m.tujuan==="tukar")?" Satu pasangan Adjust Out dan Adjust In dihitung sebagai satu pertukaran.":""}${data.tertunda?" Catatan belum tuntas tidak termasuk jumlah terverifikasi.":""}</p></section>`;
  const idx=service.toLowerCase().lastIndexOf("</body");
  return idx<0?service+lampiran:service.slice(0,idx)+lampiran+service.slice(idx);
}

// Satu baris Stock Opname berstatus "Selisih" bisa memuat BEBERAPA barang (row.barang = [{nama,
// kategori, merek, qty, harga}]). Baris lama (tanpa row.barang) dibaca sebagai 1 barang dari
// field kategori/merek/qty/harga di baris itu sendiri, jadi data lama tetap aman.
function barangKosong() { return { nama: "", kategori: "", qty: "", harga: "" }; }
function daftarBarangSelisih(row) {
  if (Array.isArray(row.barang) && row.barang.length) return row.barang;
  return [{ nama: "", kategori: row.kategori || "", merek: row.merek || "", qty: row.qty ?? "", harga: row.harga ?? "" }];
}
function qtyBarang(b) { return b.qty === "" || b.qty == null ? 1 : Number(b.qty) || 0; }
// Nilai 1 barang = Jumlah × Harga satuan (Jumlah kosong dianggap 1).
function nilaiBarang(b) { return qtyBarang(b) * (Number(b.harga) || 0); }
// Nilai selisih 1 baris Stock Opname = jumlah nilai semua barang di baris itu.
// Dipakai di form (tampilan) DAN di slide "Daftar Selisih Barang" Laporan Bulanan.
function nilaiSelisihRow(row) {
  return daftarBarangSelisih(row).reduce((t, b) => t + nilaiBarang(b), 0);
}
// Apakah detail barang (nama / kategori / jumlah / harga) sudah diisi? (Merek sudah tidak dipakai.)
function adaDetailBarang(b) {
  return !!(String(b.nama || "").trim() || String(b.kategori || "").trim() || (Number(b.harga) || 0) || !(b.qty === "" || b.qty == null));
}
function adaDetailSelisih(row) {
  return daftarBarangSelisih(row).some(adaDetailBarang);
}
// Format baku 1 barang selisih (dipakai di cetak PDF & teks WhatsApp):
// "Nama barang - kategori - jumlah - harga - total harga" (bagian yang kosong dilewati).
function teksBarang(b, namaCadangan) {
  const bagian = [String(b.nama || "").trim() || String(namaCadangan || "").trim() || "\u2014"];
  const kategori = String(b.kategori || "").trim();
  if (kategori) bagian.push(kategori);
  if (adaDetailBarang(b)) bagian.push(String(qtyBarang(b)));
  const harga = Number(b.harga) || 0;
  if (harga) {
    bagian.push(`Rp${harga.toLocaleString("id-ID")}`);
    bagian.push(`Rp${nilaiBarang(b).toLocaleString("id-ID")}`);
  }
  return bagian.join(" - ");
}
// Daftar teks per barang untuk 1 baris Selisih (barang kosong di baris multi-barang dilewati).
function teksSelisihList(row) {
  const daftar = daftarBarangSelisih(row);
  const pakai = daftar.length > 1 ? daftar.filter(adaDetailBarang) : daftar;
  return (pakai.length ? pakai : daftar).map((b) => teksBarang(b, row.nama));
}
function teksSelisih(row) { return teksSelisihList(row).join("; "); }
// 1 baris Selisih untuk teks WhatsApp, RINGKAS: "NAMA BARIS: nama barang ×jumlah; ..." Jumlah cuma
// tampil kalau diisi. Kalau belum ada nama barang, pakai keterangan yang diketik; kalau itu juga
// kosong, cukup nama barisnya. Keterangan yang sama dengan nama barang tidak diulang.
function ringkasSelisihWA(row) {
  const norm = (t) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const namaBaris = String(row.nama || "").trim() || "\u2014";
  const ket = String(row.keterangan || "").trim();
  const barang = daftarBarangSelisih(row)
    .filter((b) => String(b.nama || "").trim())
    .map((b) => `${String(b.nama).trim()}${b.qty === "" || b.qty == null ? "" : ` \u00d7${Number(b.qty) || 0}`}`);
  if (barang.length) {
    const ketPakai = ket && !barang.some((t) => norm(t).startsWith(norm(ket))) ? ` (${ket})` : "";
    return `${namaBaris}: ${barang.join("; ")}${ketPakai}`;
  }
  return ket ? `${namaBaris}: ${ket}` : namaBaris;
}
// Item Inventaris yang Rusak BESERTA catatannya, buat teks WhatsApp (1 item per baris).
// Format baru (Sept 2026 ke atas): per item ("Kategori \u2013 Item"); format lama: per kategori.
function detailInventarisRusak(inv, period) {
  if (!pakaiFormatBaru(period)) {
    return INVENTARIS_CATEGORIES
      .filter((cat) => statusKategori(inv, cat) === "Rusak")
      .map((cat) => ({ label: cat, ket: String(inv[cat]?.keterangan || "").trim() }));
  }
  const out = [];
  INVENTARIS_ITEMS.forEach((g) => {
    g.items.forEach((nama) => {
      const d = inv[kunciItem(g.kategori, nama)];
      if (d?.status === "Rusak") out.push({ label: `${g.kategori} \u2013 ${nama}`, ket: String(d.keterangan || "").trim() });
    });
  });
  return out;
}
// Item Inventaris yang Berfungsi TAPI ada catatannya (mis. "kabel agak longgar", "perlu diservis bulan depan"),
// buat teks WhatsApp. Hanya yang ADA keterangannya; item Berfungsi tanpa catatan tidak ditulis satu per satu.
function detailInventarisBerfungsiCatatan(inv, period) {
  if (!pakaiFormatBaru(period)) {
    return INVENTARIS_CATEGORIES
      .filter((cat) => statusKategori(inv, cat) !== "Rusak")
      .map((cat) => ({ label: cat, ket: String(inv[cat]?.keterangan || "").trim() }))
      .filter((r) => r.ket);
  }
  const out = [];
  INVENTARIS_ITEMS.forEach((g) => {
    g.items.forEach((nama) => {
      const d = inv[kunciItem(g.kategori, nama)];
      const ket = String(d?.keterangan || "").trim();
      if (d?.status === "Berfungsi" && ket) out.push({ label: `${g.kategori} \u2013 ${nama}`, ket });
    });
  });
  return out;
}
function shortDate(d) {
  if (!d) return "\u2014";
  return new Date(d + "T00:00:00").toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
}
function todayInputValue() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
}

// Sama persis dengan pola threshold di components/sop/SopKepatuhan.js
function kategoriInfo(pct) {
  const v = pct * 100;
  if (v >= 90) return { lbl: "Sangat Baik", color: "#1a9e6e" };
  if (v >= 80) return { lbl: "Baik", color: "#2f9e46" };
  if (v >= 70) return { lbl: "Cukup", color: "#b07212" };
  return { lbl: "Perlu Perbaikan", color: "#a32020" };
}

// Mencari pasangan Inventaris untuk 1 entri Berita Acara, secara DETERMINISTIK.
// Urutan: (1) baris yang menyimpan berita_acara_id = id entri ini;
// (2) baris lama (belum punya tautan) dengan tanggal audit sama — kalau ada
//     beberapa Berita Acara di tanggal yang sama, dipasangkan berurutan
//     berdasarkan waktu dibuat; (3) kalau periode itu cuma ada 1 Berita Acara
//     dan 1 Inventaris yang belum bertautan, keduanya dianggap pasangan.
// Tidak pernah memilih baris yang sudah bertautan ke Berita Acara lain.
function cariPasanganInventaris(be, invEntries, beEntries) {
  const invs = invEntries || [];
  if (!be || !invs.length) return null;
  const byCreated = (a, b) => (a.created_at || "").localeCompare(b.created_at || "");
  const bertaut = invs.find((iv) => iv.data?.berita_acara_id === be.id);
  if (bertaut) return bertaut;
  const lama = invs.filter((iv) => !iv.data?.berita_acara_id).sort(byCreated);
  if (!lama.length) return null;
  const beSemua = beEntries || [];
  const beTanggalSama = beSemua.filter((b) => b.audit_date === be.audit_date).sort(byCreated);
  const idx = beTanggalSama.findIndex((b) => b.id === be.id);
  const kandidat = lama.filter((iv) => iv.data?.audit_date === be.audit_date);
  if (idx >= 0 && kandidat[idx]) return kandidat[idx];
  if (beSemua.length <= 1 && lama.length === 1) return lama[0];
  return null;
}

export default function BeritaAcara({ profile }) {
  // Mode "lihat sebagai": seluruh isian dikunci. Pagar sungguhannya ada di
  // RLS — submitted_by wajib sama dengan pengguna yang benar-benar login.
  const canEdit = (profile?.role === "auditor" || profile?.role === "super_admin") && !profile?.liatSebagai;
  // Isolasi per-auditor mulai Agustus 2026 ke depan (Jan-Jul 2026 tetep gabungan semua kayak biasa).
  const ISOLATION_START_PERIOD = "2026-08";

  const [branches, setBranches] = useState([]);
  const [loadingBranches, setLoadingBranches] = useState(true);
  const [latestByBranchPeriod, setLatestByBranchPeriod] = useState({});
  const [viewPeriod, setViewPeriod] = useState(nowPeriode());
  const [selectedBranch, setSelectedBranch] = useState(null);

  const [entriesThisPeriod, setEntriesThisPeriod] = useState([]);
  const [selectedEntryId, setSelectedEntryId] = useState(null);
  const [selectedInventarisEntryId, setSelectedInventarisEntryId] = useState(null);

  const [auditDate, setAuditDate] = useState(todayInputValue());
  const [waktuAudit, setWaktuAudit] = useState("");
  const [kegiatan, setKegiatan] = useState("Audit Stock Opname, SOP, Inventaris, Kas Kecil, dan Report Penjualan");
  const [perlengkapan, setPerlengkapan] = useState("Laptop dan Scanner");
  const [stockKat1, setStockKat1] = useState([]);
  const [stockKat2, setStockKat2] = useState([]);
  const [inventaris, setInventaris] = useState(freshInventaris());
  const [storeManagerName, setStoreManagerName] = useState("");
  const [storeLeaderName, setStoreLeaderName] = useState("");
  const [tidakVisit, setTidakVisit] = useState(false);
  const [cabangBaru, setCabangBaru] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);
  const [loadingRecord, setLoadingRecord] = useState(false);
  const [uploadingKey, setUploadingKey] = useState(null);

  const [prevMonthData, setPrevMonthData] = useState(null); // { stockKat1, stockKat2, inventarisCategories, periodLabel } | null
  const [showCopyBanner, setShowCopyBanner] = useState(false);
  const [stockFilter, setStockFilter] = useState("all"); // "all" | "selisih"
  const [invFilter, setInvFilter] = useState("all"); // "all" | "rusak"

  const barisStokBA = [...stockKat1, ...stockKat2];
  const verifikasiBA = rekapVerifikasi(barisStokBA, auditDate);
  const jumlahSelisihBA = barisStokBA.filter(r => r.status === "Selisih").length;
  const skorStokBA = barisStokBA.length
    ? Math.round(100 * (barisStokBA.length - jumlahSelisihBA) / barisStokBA.length) : 0;
  const filterAktif = jumlahSelisihBA && !verifikasiBA.error ? stockFilter : "all";

  function blokirVerifikasiBelumValid() {
    if (tidakVisit || !verifikasiBA.error) return false;
    setStockFilter("all");
    document.getElementById("ba-verifikasi-error")?.scrollIntoView({ block: "center" });
    return true;
  }

  // ── Monitoring Display ──
  // displayRows tidak diketik ulang tiap bulan: unit yang masih dipajang
  // datang sendiri dari tabel display_unit lewat view v_display_monitoring.
  const [displayRows, setDisplayRows] = useState([]);
  const [perlakuanOpsi, setPerlakuanOpsi] = useState([]);
  const [kondisiOpsi, setKondisiOpsi] = useState([]);
  const [displayUploadIdx, setDisplayUploadIdx] = useState(null);
  const [displayError, setDisplayError] = useState(null);
  const batasTanggalDisplay = batasTanggalPajangBA(viewPeriod, auditDate);
  const displayRowsForm = displayRows.flatMap((row, indeksForm) => {
    const setelahBA = mulaiSetelahBA(row, batasTanggalDisplay);
    if (setelahBA && !row.baru) return [];
    return [{ ...displaySaatAudit(row, auditDate), indeksForm, setelahBA }];
  });
  const displayRowsSaatAudit = displayRowsForm.filter((row) => !row.setelahBA);

  // ── Laporan Kunjungan (teks ringkas buat WA/chat ke bos) ──
  const [laporanKunjunganTeks, setLaporanKunjunganTeks] = useState(null);
  const [laporanKunjunganDisalin, setLaporanKunjunganDisalin] = useState(false);
  const [buatLaporanLoading, setBuatLaporanLoading] = useState(false);

  useEffect(() => { loadBranches(); }, []);

  // Ringkasan lama tidak boleh disalin lagi setelah data stok berubah.
  useEffect(() => {
    setLaporanKunjunganTeks(null);
    setLaporanKunjunganDisalin(false);
  }, [stockKat1, stockKat2, auditDate]);

  async function loadBranches() {
    setLoadingBranches(true);
    const { data, error: err } = await supabase.from("branches").select("*").order("name");
    if (!err) setBranches(sortBranches(data || []));
    let recQuery = supabase.from("berita_acara").select("*");
    if (profile?.role === "auditor") {
      recQuery = recQuery.or(`period.lt.${ISOLATION_START_PERIOD},submitted_by.eq.${profile.id}`);
    }
    const { data: recs, error: recErr } = await recQuery;
    if (!recErr) {
      const sorted = [...(recs || [])].sort((a, b) => (b.audit_date || "").localeCompare(a.audit_date || ""));
      const map = {};
      sorted.forEach((r) => {
        const key = `${r.branch_id}|${r.period}`;
        if (!map[key]) map[key] = { entry: r, count: 1 };
        else map[key].count += 1;
      });
      setLatestByBranchPeriod(map);
    } else {
      setError("Gagal memuat data: " + recErr.message);
    }
    setLoadingBranches(false);
  }

  function applyEntryToForm(entry, invEntry) {
    setStockFilter("all");
    setWaktuAudit(entry.waktu_audit || "");
    setKegiatan(entry.kegiatan || "Audit Stock Opname, SOP, Inventaris, Kas Kecil, dan Report Penjualan");
    setPerlengkapan(entry.perlengkapan || "Laptop dan Scanner");
    setStockKat1(Array.isArray(entry.stock_opname_kat1) ? entry.stock_opname_kat1 : []);
    setStockKat2(Array.isArray(entry.stock_opname_kat2) ? entry.stock_opname_kat2 : []);
    setStoreManagerName(entry.store_manager_name || "");
    setStoreLeaderName(entry.store_leader_name || "");
    setTidakVisit(!!entry.tidak_visit);
    setCabangBaru(!!entry.cabang_baru);
    setAuditDate(entry.audit_date || todayInputValue());
    setSelectedEntryId(entry.id);
    // Bentuknya mengikuti periode ENTRI ITU. Audit Agustus yang dibuka hari
    // ini harus tetap terbaca 10 kategori, bukan dipaksa jadi 36 item.
    setInventaris(normalizeInventarisUntuk(invEntry?.data?.categories, entry.period || viewPeriod));
    setSelectedInventarisEntryId(invEntry?.id || null);
    setShowCopyBanner(false);
  }

  function startNewEntry(period) {
    setStockFilter("all");
    setWaktuAudit("");
    setKegiatan("Audit Stock Opname, SOP, Inventaris, Kas Kecil, dan Report Penjualan");
    setPerlengkapan("Laptop dan Scanner");
    setStockKat1([]);
    setStockKat2([]);
    setInventaris(freshInventarisUntuk(period));
    setStoreManagerName("");
    setStoreLeaderName("");
    setTidakVisit(false);
    setCabangBaru(false);
    setAuditDate(period === nowPeriode() ? todayInputValue() : period + "-01");
    setSelectedEntryId(null);
    setSelectedInventarisEntryId(null);
    setSaved(false);
    setShowCopyBanner(!!prevMonthData);
  }

  async function pickBranch(b) {
    setSelectedBranch(b);
    setSaved(false);
    setError(null);
    setLoadingRecord(true);
    const period = viewPeriod;
    const isolate = profile?.role === "auditor";
    let beQuery = supabase.from("berita_acara").select("*").eq("branch_id", b.id).eq("period", period);
    if (isolate && period >= ISOLATION_START_PERIOD) beQuery = beQuery.eq("submitted_by", profile.id);
    let invQuery = supabase.from("audit_generic").select("*").eq("module", "inventaris").eq("branch_id", b.id).eq("period", period).order("created_at", { ascending: true });
    if (isolate && period >= ISOLATION_START_PERIOD) invQuery = invQuery.eq("submitted_by", profile.id);
    // "Salin dari Bulan Lalu" nyari sampe 6 bulan ke belakang (bukan cuma 1 bulan persis
    // sebelumnya) — kalau bulan langsung sebelumnya Tidak Visit/Cabang Baru, nggak
    // representatif buat disalin, jadi dicari terus mundur sampe ketemu bulan yang beneran
    // ada datanya. Isolasi per-auditor tetep dipakai pola .or() standar (sebagian rentang
    // 6 bulan ini bisa aja motong periode sebelum & sesudah Agustus 2026 sekaligus).
    const lookbackStart = addMonthsToPeriod(period, -6);
    let bePrevQuery = supabase.from("berita_acara").select("*").eq("branch_id", b.id).gte("period", lookbackStart).lt("period", period);
    if (isolate) bePrevQuery = bePrevQuery.or(`period.lt.${ISOLATION_START_PERIOD},submitted_by.eq.${profile.id}`);
    let invPrevQuery = supabase.from("audit_generic").select("*").eq("module", "inventaris").eq("branch_id", b.id).gte("period", lookbackStart).lt("period", period);
    if (isolate) invPrevQuery = invPrevQuery.or(`period.lt.${ISOLATION_START_PERIOD},submitted_by.eq.${profile.id}`);
    const [beRes, invRes, bePrevRes, invPrevRes] = await Promise.all([beQuery, invQuery, bePrevQuery, invPrevQuery]);

    // Data display dimuat terpisah dan galatnya SENGAJA tidak dilempar ke
    // atas: kalau schema-display.sql belum dijalankan, Berita Acara harus
    // tetap bisa dipakai. Pesannya ditampilkan di sectionnya sendiri,
    // bukan ditelan diam-diam.
    setDisplayError(null);
    try {
      const d = await muatDisplay({ branchId: b.id, period, isolate, userId: profile.id });
      setDisplayRows(d.rows);
      setPerlakuanOpsi(d.perlakuanOpsi);
      setKondisiOpsi(d.kondisiOpsi);
    } catch (errDisplay) {
      setDisplayRows([]); setPerlakuanOpsi([]); setKondisiOpsi([]);
      setDisplayError("Data display tidak bisa dimuat: " + errDisplay.message);
    }
    const entries = !beRes.error
      ? [...(beRes.data || [])].sort((a, b) => (b.audit_date || "").localeCompare(a.audit_date || ""))
      : [];
    const invEntries = !invRes.error ? (invRes.data || []) : [];
    setEntriesThisPeriod(entries);

    // Siapkan data bulan lalu (buat tombol "Salin dari bulan lalu") — dicari MUNDUR sampe
    // 6 bulan, dilewatin yang Tidak Visit ATAU Cabang Baru (dua-duanya nggak representatif
    // buat disalin), diambil yang PERTAMA ketemu valid (paling deket ke bulan ini).
    const bePrevAll = !bePrevRes.error
      ? [...(bePrevRes.data || [])].sort((a, b2) => (b2.period || "").localeCompare(a.period || "") || (b2.audit_date || "").localeCompare(a.audit_date || ""))
      : [];
    const invPrevAll = !invPrevRes.error ? (invPrevRes.data || []) : [];
    const prevLatest = bePrevAll.find((r) => !r.tidak_visit && !r.cabang_baru) || null;
    if (prevLatest) {
      const pairedInvPrev = invPrevAll.find((iv) => iv.period === prevLatest.period && iv.data?.audit_date === prevLatest.audit_date) || invPrevAll.find((iv) => iv.period === prevLatest.period) || null;
      setPrevMonthData({
        stockKat1: Array.isArray(prevLatest.stock_opname_kat1) ? prevLatest.stock_opname_kat1 : [],
        stockKat2: Array.isArray(prevLatest.stock_opname_kat2) ? prevLatest.stock_opname_kat2 : [],
        inventarisCategories: pairedInvPrev?.data?.categories || null,
        periodLabel: periodeLabel(prevLatest.period),
        storeLeaderName: prevLatest.store_leader_name || "",
        storeManagerName: prevLatest.store_manager_name || "",
      });
    } else {
      setPrevMonthData(null);
    }

    if (entries.length) {
      const latest = entries[0];
      const pairedInv = cariPasanganInventaris(latest, invEntries, entries);
      applyEntryToForm(latest, pairedInv);
      setShowCopyBanner(false);
    } else {
      startNewEntry(period);
      setShowCopyBanner(!!prevLatest);
    }
    setLoadingRecord(false);
  }

  function copyFromPrevMonth() {
    setStockFilter("all");
    if (!prevMonthData) return;
    // Opname Nexa is dated evidence, not a reusable monthly checklist label.
    setStockKat1(prevMonthData.stockKat1.filter((r) => !r.nexa).map((r) => ({ nama: r.nama, status: "Lengkap", keterangan: "" })));
    setStockKat2(prevMonthData.stockKat2.filter((r) => !r.nexa).map((r) => ({ nama: r.nama, status: "Lengkap", keterangan: "" })));
    if (prevMonthData.storeLeaderName) setStoreLeaderName(prevMonthData.storeLeaderName);
    if (prevMonthData.storeManagerName) setStoreManagerName(prevMonthData.storeManagerName);
    if (prevMonthData.inventarisCategories) {
      // Bulan lalu bisa saja berbentuk lama sementara periode ini sudah baru
      // (persis yang terjadi Agustus -> September 2026). Yang dipakai adalah
      // bentuk PERIODE INI, isinya dikosongkan — auditor tinggal ubah yang beda.
      setInventaris(freshInventarisUntuk(period));
    }
    setShowCopyBanner(false);
    setSaved(false);
  }

  function backToList() {
    setSelectedBranch(null);
    setEntriesThisPeriod([]);
    setSelectedEntryId(null);
    setSelectedInventarisEntryId(null);
    loadBranches();
  }

  // ── Stock Opname (Kategori 1 & 2) row helpers ──
  function addRow(setter) { setter((prev) => [...prev, newStockRow()]); setSaved(false); }
  function updateRow(setter, i, field, val) {
    setter(prev => prev.map((r, idx) => {
      if (idx !== i) return r;
      const next = { ...r, [field]: val };
      if ((field === "nama" || field === "status") && daftarMutasi(r).length) {
        next.verifikasiBarang = daftarMutasi(r).map(m => ({...m,verifikasiPada:""}));
      }
      if (field === "nama" && daftarService(r).length) {
        next.barangService = daftarService(r).map(s => ({ ...s, verifikasiPada: "" }));
      }
      return next;
    }));
    setSaved(false);
  }
  function removeRow(setter, i) { setter((prev) => prev.filter((_, idx) => idx !== i)); setSaved(false); }
  // Banyak barang dalam 1 baris Selisih (row.barang)
  function ubahBarang(setter, i, fn) {
    setter((prev) => prev.map((r, idx) => (idx === i ? { ...r, barang: fn(daftarBarangSelisih(r).map((b) => ({ ...b }))) } : r)));
    setSaved(false);
  }
  function updateBarang(setter, i, j, field, val) { ubahBarang(setter, i, (list) => list.map((b, k) => (k === j ? { ...b, [field]: val } : b))); }
  function addBarang(setter, i) { ubahBarang(setter, i, (list) => [...list, barangKosong()]); }
  function removeBarang(setter, i, j) {
    ubahBarang(setter, i, (list) => { const sisa = list.filter((_, k) => k !== j); return sisa.length ? sisa : [barangKosong()]; });
  }

  // ── Inventaris helpers ──
  // Menandai SEMUA item sekaligus. Lewat satu setState, bukan 36 panggilan
  // updateInventaris berturut-turut — selain lebih ringan, ia juga menghindari
  // 36 gambar-ulang yang membuat layar tersendat di tablet.
  function setSemuaInventaris(status) {
    setInventaris((prev) => {
      const next = {};
      Object.keys(prev).forEach((k) => { next[k] = { ...prev[k], status, keterangan: "" }; });
      return next;
    });
    setSaved(false);
  }

  function updateInventaris(cat, field, val) {
    setInventaris((prev) => ({ ...prev, [cat]: { ...prev[cat], [field]: val } }));
    setSaved(false);
  }
  async function handleUploadInventarisMedia(cat, fileList) {
    if (!selectedBranch) return;
    const key = `inv-${cat}`;
    setUploadingKey(key);
    setError(null);
    try {
      const uploaded = await uploadInventarisMedia({ branchId: selectedBranch.id, period: viewPeriod, cat, fileList });
      if (uploaded.length) {
        setInventaris((prev) => ({ ...prev, [cat]: { ...prev[cat], photos: [...(prev[cat].photos || []), ...uploaded] } }));
        setSaved(false);
      }
    } catch (err) {
      setError("Gagal upload: " + err.message);
    } finally {
      setUploadingKey(null);
    }
  }
  function removeInventarisMedia(cat, mediaIdx) {
    setInventaris((prev) => {
      const photos = [...(prev[cat].photos || [])];
      const [removed] = photos.splice(mediaIdx, 1);
      deleteMediaFromStorage(removed?.url); // hapus filenya juga di Storage, nggak cuma dari state
      return { ...prev, [cat]: { ...prev[cat], photos } };
    });
    setSaved(false);
  }

  // ── Handler Monitoring Display ──

  function updateDisplay(i, field, value) {
    setDisplayRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)));
    setSaved(false);
  }

  function addDisplay() {
    setDisplayRows((prev) => [...prev, barisDisplayBaru(batasTanggalDisplay)]);
    setSaved(false);
  }

  // Impor "pintar": dibandingin (diff) sama unit yang lagi "masih dipajang"
  // di cabang ini, dicocokin lewat Serial Number.
  // - Unit di file yang SN-nya belum ada di daftar sekarang -> ditambahin baru.
  // - Unit yang lagi masih dipajang tapi SN-nya HILANG dari file baru ->
  //   otomatis ditandai turun. Perlakuannya TETEP wajib diisi manual
  //   (lihat periksaDisplay) sebelum Simpan — sistem nggak nebak alasannya.
  // - Unit TANPA SN nggak ikut di-diff sama sekali (dibiarkan apa adanya),
  //   soalnya nggak ada kunci yang bisa dipercaya buat mastiin itu unit
  //   yang sama antara database dan file.
  function imporDisplay(barisBaru) {
    const kunci = (sn) => (sn || "").trim().toUpperCase();
    const snDiFile = new Set(barisBaru.map((r) => kunci(r.serial_number)).filter(Boolean));

    // Dihitung dari state SEKARANG (bukan di dalam updater) biar pesan
    // ringkasannya nggak keitung dobel kalau updater-nya sempat jalan 2x.
    const akanTurun = displayRows.filter((r) => {
      const sn = kunci(r.serial_number);
      return !r.baru && !mulaiSetelahBA(r, batasTanggalDisplay) && r.masih_dipajang && !r.turun && sn && !snDiFile.has(sn);
    });

    setDisplayRows((prev) => {
      const idsTurun = new Set(akanTurun.map((r) => r.id));
      const hasilTandai = prev.map((r) => (idsTurun.has(r.id) ? { ...r, turun: true } : r));
      const snSudahAda = new Set(hasilTandai.map((r) => kunci(r.serial_number)).filter(Boolean));
      const barisBenerBaru = barisBaru.filter((r) => {
        const sn = kunci(r.serial_number);
        return !sn || !snSudahAda.has(sn);
      });
      return [
        ...hasilTandai,
        ...barisBenerBaru.map((r) => ({
          ...barisDisplayBaru(),
          brand: r.brand,
          model: r.model,
          serial_number: r.serial_number || "",
          tanggal_pajang: r.tanggal_pajang,
          program_nama: r.program_nama || "",
          program_brand: !!r.program_nama,
        })),
      ];
    });
    setSaved(false);

    if (akanTurun.length > 0) {
      window.alert(
        `${akanTurun.length} unit yang sebelumnya masih dipajang tidak ada lagi di file yang baru diimpor, ` +
        `jadi otomatis ditandai "turun". Isi "Perlakuan pasca display" masing-masing sebelum Simpan ` +
        `(unit tanpa SN tidak ikut dicek otomatis, tetap harus dicek manual).`
      );
    }
  }

  function removeDisplay(i) {
    // Hanya baris baru yang boleh dibuang dari form. Unit yang sudah
    // tersimpan diturunkan lewat tombol "Turunkan" supaya riwayat dan
    // perlakuannya tetap tercatat, bukan dihapus begitu saja.
    setDisplayRows((prev) => (prev[i] && prev[i].baru ? prev.filter((_, idx) => idx !== i) : prev));
    setSaved(false);
  }

  async function handleUploadDisplayMedia(i, fileList) {
    if (!fileList || !fileList.length) return;
    setDisplayUploadIdx(i);
    setError(null);
    try {
      const uploaded = await uploadDisplayMedia({
        branchId: selectedBranch.id, period: viewPeriod, idx: i, fileList,
      });
      setDisplayRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, photos: [...r.photos, ...uploaded] } : r)));
      setSaved(false);
    } catch (err) {
      setError("Gagal unggah foto display: " + err.message);
    } finally {
      setDisplayUploadIdx(null);
    }
  }

  async function removeDisplayMedia(i, mediaIdx) {
    const media = displayRows[i] && displayRows[i].photos[mediaIdx];
    setDisplayRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, photos: r.photos.filter((_, mi) => mi !== mediaIdx) } : r)));
    setSaved(false);
    if (media && media.url) await deleteMediaFromStorage(media.url);
  }

  // Semua baris Inventaris cabang+periode yang sedang dibuka (urut dibuat).
  async function muatInventarisPeriode() {
    let q = supabase.from("audit_generic").select("*").eq("module", "inventaris").eq("branch_id", selectedBranch.id).eq("period", viewPeriod).order("created_at", { ascending: true });
    if (profile?.role === "auditor" && viewPeriod >= ISOLATION_START_PERIOD) q = q.eq("submitted_by", profile.id);
    const { data } = await q;
    return data || [];
  }

  async function saveRecord() {
    if (!canEdit) { setError("Kamu tidak punya izin untuk menyimpan."); return; }
    if (!auditDate) { setError("Tanggal audit wajib diisi."); return; }
    if (blokirVerifikasiBelumValid()) return;
    for (const row of [...stockKat1, ...stockKat2].filter((r) => r.nexa)) {
      if (row.nexa.branchId !== selectedBranch.id || row.nexa.date.slice(0, 7) !== viewPeriod || row.nexa.date > auditDate) {
        setError(`${row.nexa.code}: cabang/periode/tanggal sumber tidak sesuai BA. Periksa tanggal audit atau hapus impor yang tidak sesuai.`); return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      const user = (await supabase.auth.getUser()).data.user;

      // Cek isian Display DULU, sebelum ada yang ditulis ke database. Dulu
      // pengecekan ini ada di bawah, sesudah Berita Acara & Inventaris
      // tersimpan — kalau gagal, ID barisnya belum sempat dicatat dan
      // simpan ulang membuat baris DOBEL.
      const displayDisimpan = displayRows.filter((row) => row.baru || !mulaiSetelahBA(row, batasTanggalDisplay));
      const galatDisplay = periksaDisplay(displayDisimpan, batasTanggalDisplay);
      if (galatDisplay.length) throw new Error(galatDisplay.join(" "));

      const beritaPayload = {
        branch_id: selectedBranch.id,
        period: viewPeriod,
        audit_date: auditDate,
        waktu_audit: waktuAudit,
        kegiatan,
        perlengkapan,
        stock_opname_kat1: stockKat1,
        stock_opname_kat2: stockKat2,
        store_manager_name: storeManagerName,
        store_leader_name: storeLeaderName,
        tidak_visit: tidakVisit,
        cabang_baru: cabangBaru,
        submitted_by: user.id,
        updated_at: new Date().toISOString(),
      };
      let beRow;
      if (selectedEntryId) {
        const res = await supabase.from("berita_acara").update(beritaPayload).eq("id", selectedEntryId).select().single();
        if (res.error) throw res.error;
        beRow = res.data;
      } else {
        const res = await supabase.from("berita_acara").insert(beritaPayload).select().single();
        if (res.error) throw res.error;
        beRow = res.data;
      }
      // Catat ID SEGERA setelah tulis berhasil: kalau langkah berikutnya
      // gagal, simpan ulang tetap meng-UPDATE baris yang sama.
      setSelectedEntryId(beRow.id);
      setEntriesThisPeriod((prev) => {
        const others = prev.filter((e) => e.id !== beRow.id);
        return [beRow, ...others].sort((a, b) => (b.audit_date || "").localeCompare(a.audit_date || ""));
      });

      let invRow = null;
      if (!tidakVisit) {
        const invPayload = {
          module: "inventaris",
          branch_id: selectedBranch.id,
          period: viewPeriod,
          status: "submitted",
          submitted_by: user.id,
          data: { tidak_visit: false, categories: inventaris, auditor_name: profile?.full_name || null, audit_date: auditDate, berita_acara_id: beRow.id },
        };
        if (selectedInventarisEntryId) {
          const res = await supabase.from("audit_generic").update(invPayload).eq("id", selectedInventarisEntryId).select().single();
          if (res.error) throw res.error;
          invRow = res.data;
        } else {
          const res = await supabase.from("audit_generic").insert(invPayload).select().single();
          if (res.error) throw res.error;
          invRow = res.data;
        }
        setSelectedInventarisEntryId(invRow.id);
      }

      // Simpan data display sesudah berita acara tersimpan, supaya
      // tanggal audit yang dipakai sama persis.
      if (displayDisimpan.length) {
        await simpanDisplay({
          rows: displayDisimpan, branchId: selectedBranch.id, period: viewPeriod,
          auditDate, userId: user.id, kondisiOpsi, perlakuanOpsi,
        });
        // Dimuat ulang termasuk DAFTAR PILIHANNYA — istilah baru yang barusan
        // didaftarkan harus langsung muncul di dropdown, bukan menunggu
        // halaman dibuka lagi.
        const d = await muatDisplay({
          branchId: selectedBranch.id, period: viewPeriod,
          isolate: profile?.role === "auditor" && viewPeriod >= ISOLATION_START_PERIOD, userId: profile.id,
        });
        setDisplayRows(d.rows);
        setPerlakuanOpsi(d.perlakuanOpsi);
        setKondisiOpsi(d.kondisiOpsi);
      }

      setSelectedEntryId(beRow.id);
      setSelectedInventarisEntryId(invRow ? invRow.id : null);
      setEntriesThisPeriod((prev) => {
        const others = prev.filter((e) => e.id !== beRow.id);
        return [beRow, ...others].sort((a, b) => (b.audit_date || "").localeCompare(a.audit_date || ""));
      });
      setSaved(true);
    } catch (err) {
      setError("Gagal menyimpan: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  async function deleteRecord() {
    if (!selectedEntryId) return;
    const entry = entriesThisPeriod.find((e) => e.id === selectedEntryId);
    // Mode "lihat sebagai" hanya hak baca. Tanpa baris ini, tombol Hapus
    // muncul untuk catatan orang yang sedang dilihat — perannya memang
    // "auditor" dan profile.id memang id orang itu.
    if (profile?.liatSebagai) return;
    const isOwner = profile?.role === "auditor" && entry?.submitted_by === profile?.id;
    if (profile?.role !== "super_admin" && !isOwner) return;
    if (!window.confirm(`Hapus audit ${selectedBranch.name} tanggal ${shortDate(entry?.audit_date)}? Aksi ini tidak bisa dibatalkan.`)) return;
    setSaving(true);
    setError(null);
    try {
      // Cari pasangan Inventaris SEBELUM menghapus apa pun. Kalau ID-nya di
      // layar kosong (mis. entri dibuka setelah hapus sebelumnya), tetap
      // ketemu — supaya Inventaris pasangannya tidak tertinggal yatim.
      const invSemua = await muatInventarisPeriode();
      let invIdHapus = selectedInventarisEntryId;
      if (!invIdHapus) invIdHapus = cariPasanganInventaris(entry, invSemua, entriesThisPeriod)?.id || null;
      const invHapusRow = invSemua.find((r) => r.id === invIdHapus) || null;
      const { error: err } = await supabase.from("berita_acara").delete().eq("id", selectedEntryId);
      if (err) throw err;
      if (invIdHapus) {
        await supabase.from("audit_generic").delete().eq("id", invIdHapus);
      }
      // Ikut bersihin Monitoring Display buat periode ini: unit yang baru
      // lahir di audit yang dihapus ini hilang total, unit lama cuma
      // catatan kondisi periode ini yang kehapus (+ undo "turun" kalau
      // jatuhnya di periode ini). Lihat DisplayMonitoring.js buat detail.
      await hapusDisplayUntukPeriode({
        branchId: selectedBranch.id, period: viewPeriod,
        isolate: profile?.role === "auditor" && viewPeriod >= ISOLATION_START_PERIOD, userId: profile.id,
      });
      // Muat ulang Monitoring Display biar layar nggak nampilin data lama
      // (bedanya sama pickBranch: di sini galatnya boleh sunyi juga, sama
      // alasannya — jangan sampe gagal hapus cuma gara-gara display error).
      try {
        const d = await muatDisplay({
          branchId: selectedBranch.id, period: viewPeriod,
          isolate: profile?.role === "auditor" && viewPeriod >= ISOLATION_START_PERIOD, userId: profile.id,
        });
        setDisplayRows(d.rows);
        setPerlakuanOpsi(d.perlakuanOpsi);
        setKondisiOpsi(d.kondisiOpsi);
      } catch (errDisplay) {
        setDisplayRows([]); setPerlakuanOpsi([]); setKondisiOpsi([]);
        setDisplayError("Data display tidak bisa dimuat: " + errDisplay.message);
      }
      // Kumpulin semua foto/video Inventaris di record ini (dari semua kategori), hapus dari Storage
      // juga — biar nggak nyisain file orphan pas audit-nya udah kehapus dari database.
      // kunciTerpakai() mengikuti BENTUK datanya (10 kategori atau 36 item).
      // Kalau tetap dipatok 10 kategori, foto milik data per item tidak ikut
      // terhapus dan tertinggal jadi berkas yatim di Storage — tanpa galat.
      // Foto diambil dari baris yang BENAR-BENAR dihapus (bukan dari isi form),
      // supaya tidak salah menghapus foto milik audit lain.
      const allMedia = invHapusRow
        ? Object.values(invHapusRow.data?.categories || {}).flatMap((v) => v?.photos || [])
        : kunciTerpakai(inventaris).flatMap((k) => inventaris[k]?.photos || []);
      deleteMediaListFromStorage(allMedia);
      const remaining = entriesThisPeriod.filter((e) => e.id !== selectedEntryId);
      setEntriesThisPeriod(remaining);
      if (remaining.length) {
        // Kalau masih ada sisa, buka yang paling baru DENGAN Inventaris pasangannya
        // (dulu dibuka dengan Inventaris kosong, dan simpan berikutnya membuat
        // baris Inventaris dobel).
        const invSisa = invSemua.filter((r) => r.id !== invIdHapus);
        applyEntryToForm(remaining[0], cariPasanganInventaris(remaining[0], invSisa, remaining));
      } else {
        startNewEntry(viewPeriod);
      }
      setSaved(false);
    } catch (err) {
      setError("Gagal menghapus: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  // Reset Monitoring Display cabang + BULAN yang lagi dibuka — terpisah dari
  // deleteRecord() di atas (yang ngurusin 1 audit). Buat auditor yang mau isi
  // ulang bulan ini dari nol pakai Impor Excel baru. Bulan lain TIDAK kesentuh.
  // Konfirmasinya (menyebut bulannya) ada di DisplaySection.
  async function resetMonitoringDisplay() {
    if (!selectedBranch) return;
    setSaving(true);
    setError(null);
    try {
      await hapusDisplayUntukPeriode({
        branchId: selectedBranch.id, period: viewPeriod,
        isolate: profile?.role === "auditor" && viewPeriod >= ISOLATION_START_PERIOD, userId: profile.id,
      });
      // Muat ulang dari server (bukan langsung set kosong) — biar kalau
      // ternyata ada yang keblokir RLS, layar nunjukin kondisi ASLI di
      // database, bukan status kosong yang menyesatkan.
      const d = await muatDisplay({
        branchId: selectedBranch.id, period: viewPeriod,
        isolate: profile?.role === "auditor" && viewPeriod >= ISOLATION_START_PERIOD, userId: profile.id,
      });
      setDisplayRows(d.rows);
      setPerlakuanOpsi(d.perlakuanOpsi);
      setKondisiOpsi(d.kondisiOpsi);
      setDisplayError(null);
    } catch (err) {
      setError("Gagal reset Monitoring Display: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  // ── Hitung ringkasan Inventaris, ngikutin format lama (10 kategori) atau
  // baru (per item) sesuai periode — biar Laporan Kunjungan bener buat
  // audit lama maupun baru.
  function hitungInventaris(inv, period) {
    if (!pakaiFormatBaru(period)) {
      const rusak = countRusak(inv);
      return { total: INVENTARIS_CATEGORIES.length, rusak, berfungsi: INVENTARIS_CATEGORIES.length - rusak, tidakAda: 0 };
    }
    const s = skorInventaris(inv);
    return { total: s.total, rusak: s.rusak, berfungsi: s.total - s.rusak - s.tidakAda, tidakAda: s.tidakAda };
  }
  function daftarInventarisRusak(inv, period) {
    if (!pakaiFormatBaru(period)) {
      // Pakai statusKategori (sama kayak countRusak), BUKAN inv[cat]?.status
      // mentah — biar daftar nama ini selalu konsisten sama angka rusaknya.
      return INVENTARIS_CATEGORIES.filter((cat) => statusKategori(inv, cat) === "Rusak");
    }
    const out = [];
    INVENTARIS_ITEMS.forEach((g) => {
      g.items.forEach((nama) => {
        const k = kunciItem(g.kategori, nama);
        if (inv[k]?.status === "Rusak") out.push(`${g.kategori} - ${nama}`);
      });
    });
    return out;
  }

  // Laporan teks ringkas 1 kunjungan (SOP + Stok + Keuangan + Berita Acara),
  // buat di-copy langsung ke WA/chat ke bos. SOP/Stok/Keuangan dicocokin ke
  // entri TERBARU di PERIODE (bulan) yang sama — BUKAN persis tanggal
  // kunjungan Berita Acara ini, soalnya modul-modul itu sering diisi di
  // tanggal lain dalam bulan yang sama, bukan bareng di hari yang sama
  // persis. Kalau di bulan itu emang belum ada sama sekali, section-nya
  // DILEWATIN (bukan ditulis kosong/nol).
  // Rincian skor per kategori SOP — record.cats[catId] = {score, total} (poin
  // yang lolos vs poin maksimal kategori itu). getCatsForRecord milih daftar
  // kategori yang PAS (checklist baru/lama), biar label & urutannya bener.
  function perKategoriSOP(record) {
    if (!record || !record.cats) return [];
    return getCatsForRecord(record)
      .map((c) => {
        const bd = record.cats[c.id];
        if (!bd || !bd.total) return null;
        return { label: c.label, pct: Math.round((bd.score / bd.total) * 100) };
      })
      .filter(Boolean);
  }

  function terbaruDiPeriode(rows) {
    const valid = (rows || []).filter((r) => !r.data?.tidak_visit);
    if (!valid.length) return null;
    return [...valid].sort((a, b) => (b.data?.audit_date || "").localeCompare(a.data?.audit_date || ""))[0];
  }
  async function buatLaporanKunjungan() {
    if (!selectedBranch || !auditDate) return;
    if (blokirVerifikasiBelumValid()) return;
    setBuatLaporanLoading(true);
    setError(null);
    setLaporanKunjunganDisalin(false);
    try {
      const period = periodFromDate(auditDate);
      const isolate = profile?.role === "auditor" && period >= ISOLATION_START_PERIOD;

      let sopQ = supabase.from("audit_generic").select("*").eq("module", "sop").eq("branch_id", selectedBranch.id).eq("period", period);
      let stokSQ = supabase.from("audit_generic").select("*").eq("module", "stok_service").eq("branch_id", selectedBranch.id).eq("period", period);
      let stokKQ = supabase.from("audit_generic").select("*").eq("module", "stok_kesehatan").eq("branch_id", selectedBranch.id).eq("period", period);
      let keuQ = supabase.from("audit_keuangan").select("*").eq("branch_id", selectedBranch.id).eq("period", period);
      if (isolate) {
        sopQ = sopQ.eq("submitted_by", profile.id);
        stokSQ = stokSQ.eq("submitted_by", profile.id);
        stokKQ = stokKQ.eq("submitted_by", profile.id);
        keuQ = keuQ.eq("submitted_by", profile.id);
      }

      const [sopRes, stokSRes, stokKRes, keuRes] = await Promise.all([sopQ, stokSQ, stokKQ, keuQ]);
      if (sopRes.error) throw sopRes.error;
      if (stokSRes.error) throw stokSRes.error;
      if (stokKRes.error) throw stokKRes.error;
      if (keuRes.error) throw keuRes.error;

      const sopRow = terbaruDiPeriode(sopRes.data);
      const stokSRow = terbaruDiPeriode(stokSRes.data);
      const stokKRow = terbaruDiPeriode(stokKRes.data);
      // audit_keuangan struktur beda (bukan {data:{...}}, kolom langsung di
      // root + nggak ada tidak_visit di sini) — ambil audit_date terbaru
      // dari daftar row-nya langsung.
      const keuRows = keuRes.data || [];
      const keuRow = keuRows.length
        ? [...keuRows].sort((a, b) => (b.audit_date || "").localeCompare(a.audit_date || ""))[0]
        : null;

      let statusKeu = null;
      if (keuRow) {
        const { data: st } = await supabase.from("settings_keuangan").select("*").eq("id", 1).single();
        if (st) statusKeu = computeStatusKeuangan(keuRow, st);
      }

      const baris = [];
      baris.push("📋 *LAPORAN KUNJUNGAN AUDIT*");
      baris.push(`Cabang: ${selectedBranch.name}`);
      baris.push(`Tanggal: ${new Date(auditDate + "T00:00:00").toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })}`);
      baris.push(`Auditor: ${profile?.full_name || "-"}`);
      baris.push("━━━━━━━━━━━━━━━━━━━");

      // Kalau tanggal modul lain beda dari tanggal Berita Acara ini, kasih
      // catatan tanggalnya di section itu — biar nggak kesan semua dicek
      // di hari yang sama padahal beda.
      const catatanTgl = (d) => (d && d !== auditDate ? ` (dicek ${shortDate(d)})` : "");

      let ringkasSop = "SOP belum diaudit";
      if (sopRow) {
        const score = sopRow.data.score || 0;
        baris.push(`✅ *SOP Kepatuhan:* ${score}% (${scoreInfo(score).lbl})${catatanTgl(sopRow.data.audit_date)}`);
        const perKat = perKategoriSOP(sopRow.data);
        if (perKat.length) baris.push(`*Per Kategori:* ${perKat.map((k) => `${k.label} ${k.pct}%`).join(", ")}`);
        // Temuan SOP dijabarkan: 1 baris per butir yang TIDAK tercentang, ada nama kategori,
        // butir Critical (Major) ditaruh paling atas dengan tanda. Critical cuma berlaku di checklist
        // baru (Sept 2026 ke atas); audit lama (checklist 81 butir) nggak punya penanda ini.
        const legacySop = isLegacyChecklistRecord(sopRow.data);
        const temuan = listFailedItems(sopRow.data).map((f) => ({
          ...f,
          kritis: !legacySop && isCriticalItem(f.catId, Number(f.key.slice(f.key.lastIndexOf("_") + 1))),
        }));
        const jumlahMajor = temuan.filter((t) => t.kritis).length;
        ringkasSop = `SOP ${score}%` + (temuan.length ? ` \u00b7 ${temuan.length} temuan SOP${jumlahMajor ? ` (${jumlahMajor} Major)` : ""}` : " \u00b7 tanpa temuan");
        if (temuan.length) {
          const urut = [...temuan.filter((t) => t.kritis), ...temuan.filter((t) => !t.kritis)];
          baris.push("");
          baris.push(`*Temuan (${urut.length}):*`);
          urut.forEach((t) => baris.push(`${t.kritis ? "\u26a0\ufe0f" : "\u2022"} [${t.catLabel}] ${t.text}`));
        }
        baris.push("");
      } else {
        baris.push("\u23f3 *SOP:* belum diaudit bulan ini");
        baris.push("");
      }

      if (stokSRow || stokKRow) {
        baris.push("📦 *Audit Stok*");
        if (stokSRow) {
          const d = stokSRow.data;
          baris.push(`- *Service Ratio Laptop:* ${formatRatioPct(d.ratio_laptop)} (${d.indikator_laptop}) — ${d.laptop || 0} toko + ${d.user || 0} customer dari ${d.total_unit_laptop || 0} unit`);
          baris.push(`- *Service Ratio Aksesoris:* ${formatRatioPct(d.ratio_aksesoris)} (${d.indikator_aksesoris}) — ${d.aksesoris || 0} toko + ${d.aksesoris_customer || 0} customer dari ${d.total_unit_aksesoris || 0} unit`);
        }
        if (stokKRow) {
          const d = stokKRow.data;
          baris.push(`- *Kesehatan Stok:* ${formatKesehatanPct(d.kesehatan_pct)} — ${d.temuan_count || 0} barang tertukar, ${d.bonus_count || 0} bonus, untung/rugi ${formatRupiah(d.untung_rugi || 0)}`);
        }
        if (!stokSRow) baris.push("- *Service Ratio:* belum diaudit bulan ini");
        if (!stokKRow) baris.push("- *Kesehatan Stok:* belum diaudit bulan ini");
        baris.push("");
      } else {
        baris.push("\u23f3 *Audit Stok:* belum diaudit bulan ini");
        baris.push("");
      }

      if (keuRow && statusKeu) {
        baris.push("💰 *Audit Kas Kecil*");
        baris.push(`- *Saldo bulan sebelumnya:* ${formatRupiah(keuRow.saldo_sebelumnya)}${catatanTgl(keuRow.audit_date)}`);
        baris.push(`- *Saldo masuk bulan berjalan:* ${formatRupiah(keuRow.saldo_masuk)}`);
        baris.push(`- *Limit kas kecil:* ${formatRupiah(keuRow.limit_kas)}`);
        baris.push(`- *Pengeluaran kas kecil:* ${formatRupiah(keuRow.pengeluaran)}`);
        baris.push(`- *Sisa Saldo:* ${formatRupiah(statusKeu.sisa)}`);
        baris.push(`- *Posisi:* ${(statusKeu.posisi * 100).toFixed(0)}% (${statusKeu.indikator})`);
        if (statusKeu.bawaanMinus < 0) baris.push(`\u26a0\ufe0f *Bawaan minus bulan lalu:* ${formatRupiah(statusKeu.bawaanMinus)} (ikut mengurangi kas bulan ini)`);
        baris.push("");
      } else if (!keuRow) {
        baris.push("\u23f3 *Audit Kas Kecil:* belum diaudit bulan ini");
        baris.push("");
      }

      // Berita Acara — sumber laporan ini sendiri, selalu ditampilin.
      const semuaStock = [...stockKat1, ...stockKat2];
      const stockLengkap = semuaStock.filter((r) => r.status === "Lengkap").length;
      const stockSelisih = semuaStock.filter((r) => r.status === "Selisih");
      const invHitung = hitungInventaris(inventaris, viewPeriod);
      const unitDipajang = displayRowsSaatAudit.filter((r) => !r.turun);
      const unitLewat = unitDipajang.filter((r) => r.status_umur === "Lewat Batas").length;
      const unitMendekati = unitDipajang.filter((r) => r.status_umur === "Mendekati Batas").length;
      const unitTua = unitDipajang
        .map((r) => ({ ...r, umur: r.umur_hari }))
        .filter((r) => r.status_umur === "Lewat Batas" || r.status_umur === "Mendekati Batas")
        .sort((a, b) => b.umur - a.umur);

      baris.push("📝 *Berita Acara*");
      baris.push(`- *Stock Opname:* ${stockLengkap} Lengkap, ${stockSelisih.length} Selisih`);
      if (verifikasiBA.ada && !tidakVisit) {
        baris.push("  • Kelengkapan stok " + skorStokBA + "% · " + ringkasVerifikasi(verifikasiBA) + ".");
      }
      // Teks WhatsApp: daftar singkat apa saja yang selisih (nama barang + jumlah, tanpa harga),
      // maksimal 10 baris. Rincian lengkap (kategori, harga) ada di PDF dan slide Daftar Selisih Barang.
      const MAKS_SELISIH_WA = 10;
      stockSelisih.slice(0, MAKS_SELISIH_WA).forEach((r) => baris.push(`  \u2022 ${ringkasSelisihWA(r)}`));
      if (stockSelisih.length > MAKS_SELISIH_WA) baris.push(`  \u2026 dan ${stockSelisih.length - MAKS_SELISIH_WA} selisih lainnya (lihat PDF Berita Acara)`);
      const nilaiSelisihTotal = stockSelisih.reduce((s2, r) => s2 + nilaiSelisihRow(r), 0);
      if (nilaiSelisihTotal > 0) {
        const jumlahBerharga = stockSelisih.filter((r) => nilaiSelisihRow(r) > 0).length;
        baris.push(`  Total nilai selisih: Rp${nilaiSelisihTotal.toLocaleString("id-ID")} (${jumlahBerharga} dari ${stockSelisih.length} barang berharga)`);
      }
      // Barang yang statusnya Lengkap tapi ada catatannya (mis. tipe/SN yang dicek): ikut ditulis supaya
      // catatannya tidak hilang dari laporan. Hanya yang ADA keterangannya, bukan semua barang Lengkap.
      const lengkapBerCatatan = semuaStock.filter((r) => r.status === "Lengkap" && String(r.keterangan || "").trim());
      if (lengkapBerCatatan.length) {
        baris.push("  *Lengkap dengan catatan:*");
        lengkapBerCatatan.slice(0, MAKS_SELISIH_WA).forEach((r) => baris.push(`  \u2022 ${String(r.nama || "").trim() || "\u2014"}: ${String(r.keterangan).trim()}`));
        if (lengkapBerCatatan.length > MAKS_SELISIH_WA) baris.push(`  \u2026 dan ${lengkapBerCatatan.length - MAKS_SELISIH_WA} catatan lainnya (lihat PDF Berita Acara)`);
      }
      baris.push(`- *Inventaris:* ${invHitung.berfungsi} Berfungsi, ${invHitung.rusak} Rusak`);
      detailInventarisRusak(inventaris, viewPeriod).forEach((r) => baris.push(`  \u2022 ${r.label}${r.ket ? `: ${r.ket}` : ""}`));
      const invBerCatatan = detailInventarisBerfungsiCatatan(inventaris, viewPeriod);
      if (invBerCatatan.length) {
        baris.push("  *Berfungsi dengan catatan:*");
        invBerCatatan.slice(0, MAKS_SELISIH_WA).forEach((r) => baris.push(`  \u2022 ${r.label}: ${r.ket}`));
        if (invBerCatatan.length > MAKS_SELISIH_WA) baris.push(`  \u2026 dan ${invBerCatatan.length - MAKS_SELISIH_WA} catatan lainnya (lihat PDF Berita Acara)`);
      }
      baris.push(`- *Monitoring Display:* ${unitDipajang.length} unit dipajang, ${unitLewat} lewat batas, ${unitMendekati} mendekati batas`);
      unitTua.forEach((r) => {
        const snBagian = r.serial_number ? ` (SN ${r.serial_number})` : "";
        const ket = r.status_umur === "Lewat Batas" ? `, lewat ${r.umur - r.batas_hari} hari`
          : r.status_umur === "Mendekati Batas" ? ", mendekati batas" : "";
        baris.push(`  • ${r.brand} ${r.model}${snBagian} - ${r.umur} hari${ket}`);
      });
      baris.push("━━━━━━━━━━━━━━━━━━━");

      // Ringkasan satu baris di paling atas (setelah header), supaya inti hari itu langsung kebaca.
      const bagianRingkas = [
        ringkasSop,
        `${stockSelisih.length} selisih stok`,
        `${invHitung.rusak} inventaris rusak`,
        `${unitLewat} display lewat batas`,
      ];
      if (keuRow && statusKeu) bagianRingkas.push(`kas ${statusKeu.indikator}`);
      baris.splice(baris.indexOf("━━━━━━━━━━━━━━━━━━━") + 1, 0, `\ud83d\udccc *Ringkasan:* ${bagianRingkas.join(" \u00b7 ")}`, "");

      const teks = baris.join("\n");
      setLaporanKunjunganTeks(teks);
      try {
        await navigator.clipboard.writeText(teks);
        setLaporanKunjunganDisalin(true);
      } catch {
        // Clipboard API bisa ditolak browser (izin/HTTP non-secure) — nggak
        // fatal, teksnya tetep muncul di panel buat di-copy manual.
      }
    } catch (err) {
      setError("Gagal membuat laporan kunjungan: " + err.message);
    } finally {
      setBuatLaporanLoading(false);
    }
  }

  async function exportPDF() {
    if (!selectedBranch) { setError("Cabang belum kepilih \u2014 nggak bisa cetak PDF."); return; }
    if (blokirVerifikasiBelumValid()) return;
    if (!selectedEntryId && [...stockKat1, ...stockKat2].some((r) => r.nexa)) { setError("Simpan BA terlebih dahulu untuk memperoleh nomor referensi acuan adjust stock."); return; }
    const printDate = new Date().toLocaleDateString("id-ID", { day: "2-digit", month: "long", year: "numeric" });

    if (tidakVisit) {
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Berita Acara ${esc(selectedBranch.name)}</title>
      <style>
        * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        @page { size: A4; margin: 20mm; }
        body { font-family: Arial, Helvetica, sans-serif; color: #232323; margin: 0; }
        .page { border: 3px solid #2A1F52; border-radius: 10px; padding: 30mm 20mm; text-align: center; }
        h1 { color: #2A1F52; font-family: 'Arial Black', Arial, sans-serif; font-size: 22px; margin-bottom: 6px; }
        .sub { color: #6b5f96; font-size: 12px; font-weight: 700; margin-bottom: 30px; }
        .badge { display: inline-block; background: #88888822; color: #666; font-weight: 800; font-size: 16px; padding: 10px 26px; border-radius: 30px; margin-bottom: 20px; }
        p { font-size: 12.5px; color: #444; line-height: 1.6; }
      </style></head><body>
        <div class="page">
          <h1>BERITA ACARA AUDIT STORE</h1>
          <div class="sub">DIVISI AUDIT KLA COMPUTER</div>
          <div class="badge">TIDAK VISIT</div>
          <p><b>Cabang:</b> ${esc(selectedBranch.name)} &middot; <b>Periode:</b> ${esc(periodeLabel(viewPeriod))}</p>
          <p>Cabang ini tidak dikunjungi/tidak diaudit pada periode tersebut.</p>
          <p style="margin-top:30px;color:#999;">Dicetak ${printDate}</p>
        </div>
      </body></html>`;
      const win = window.open("", "_blank");
      if (!win) { setError("Popup diblokir browser. Izinkan popup untuk mencetak PDF."); return; }
      win.document.write(html);
      win.document.close();
      return;
    }

    // Seluruh proses generate HTML dibungkus try/catch — kalau ada bagian manapun yang error
    // (misal data Monitoring Display belum lengkap), pesannya MUNCUL di layar (setError),
    // bukan diem doang kayak sebelumnya (bikin kelihatan "tombolnya nggak bisa diklik").
    try {

    function catPct(rows) {
      if (!rows.length) return null;
      const selisih = rows.filter((r) => r.status === "Selisih").length;
      return Math.round(((rows.length - selisih) / rows.length) * 100);
    }

    const stockSelisihCount = jumlahSelisihBA;
    const stockTotalCount = barisStokBA.length;
    const stockPct = skorStokBA;
    const stockInfo = kategoriInfo(stockPct / 100);
    const kat1Pct = catPct(stockKat1);
    const kat2Pct = catPct(stockKat2);
    const kat1Color = kat1Pct === null ? "#999" : kategoriInfo(kat1Pct / 100).color;
    const kat2Color = kat2Pct === null ? "#999" : kategoriInfo(kat2Pct / 100).color;

    const invRusakCount = countRusak(inventaris);
    const invTotalCount = INVENTARIS_CATEGORIES.length;
    const invPct = invTotalCount ? Math.round(((invTotalCount - invRusakCount) / invTotalCount) * 100) : 0;
    const invInfo = kategoriInfo(invPct / 100);
    const invTidakPct = 100 - invPct;

    function stockTable(title, rows) {
      const body = rows.map((r) => {
        const isBad = r.status === "Selisih";
        return `<tr>
          <td style="font-weight:600;">${esc(r.nama) || "\u2014"}</td>
          <td class="${isBad ? "status-bad" : "status-ok"}">${isBad ? "SELISIH" : "LENGKAP"}</td>
          <td>${[isBad && (daftarService(r).length || daftarMutasi(r).length) && adaDetailSelisih(r) ? teksSelisihList(r).map(esc).join("<br>") : "", esc(r.keterangan), catatanVerifikasi(r)].filter(Boolean).join(" ") || "-"}</td>
        </tr>`;
      }).join("") || `<tr><td colspan="3" style="text-align:center;color:#999;padding:10px;">Tidak ada baris diisi</td></tr>`;
      return `<tr class="kat-row"><td colspan="3">${esc(title)}</td></tr>${body}`;
    }

    const invRows = INVENTARIS_CATEGORIES.map((cat) => {
      const row = inventaris[cat] || { status: "Berfungsi", keterangan: "", photos: [] };
      const isBad = row.status === "Rusak";
      const photos = (row.photos || []).filter((p) => p.type !== "video"); // video nggak bisa dicetak, foto aja
      const photosHtml = photos.length
        ? `<div class="inv-photos">${photos.map((p) => `<img src="${esc(p.url)}" class="inv-thumb" />`).join("")}</div>`
        : "";
      return `<tr>
        <td style="font-weight:600;text-transform:uppercase;">${esc(cat)}</td>
        <td class="${isBad ? "status-bad" : "status-ok"}">${isBad ? "RUSAK" : "BERFUNGSI"}</td>
        <td>${esc(row.keterangan) || "-"}${photosHtml}</td>
      </tr>`;
    }).join("");

    // ── Data Monitoring Display untuk cetakan ──
    const formatBaru = pakaiFormatBaru(viewPeriod);
    let skorD = null;
    if (formatBaru) {
      skorD = await muatSkorDisplayBA({ branchId: selectedBranch.id, period: viewPeriod, batasTanggal: batasTanggalDisplay });
    } else {
      const rSkor = await supabase.from("v_display_skor_periode").select("*")
        .eq("branch_id", selectedBranch.id).eq("period", viewPeriod).maybeSingle();
      skorD = rSkor.data || null;
    }

    // Umur dihitung terhadap TANGGAL AUDIT, bukan hari ini. Berita Acara
    // Agustus yang dicetak ulang bulan Desember harus memuat angka yang sama.
    const labelKondisi = (kode) => (kondisiOpsi.find((k) => k.kode === kode) || {}).label || "\u2014";
    const labelPerlakuan = (kode) => (perlakuanOpsi.find((p) => p.kode === kode) || {}).label || "";

    const dUnit = formatBaru ? displayRowsSaatAudit : displayRows;
    const dDipajang = dUnit.filter((r) => !r.turun);
    const dLewat = dDipajang.filter((r) => formatBaru
      ? r.status_umur === "Lewat Batas"
      : r.batas_hari != null && umurTerhadap(r.tanggal_pajang, auditDate) > r.batas_hari);
    const dBatas = dUnit.length && dUnit[0].batas_hari != null ? dUnit[0].batas_hari : 60;

    const displayInfo = skorD == null
      ? { color: "#999", lbl: "Belum dinilai" }
      : Number(skorD.skor_display) >= 90 ? { color: "#1a9e6e", lbl: "Terkendali" }
      : Number(skorD.skor_display) >= 75 ? { color: "#d98324", lbl: "Perhatian" }
      : { color: "#c0392b", lbl: "Tindak Lanjut" };

    // Jalur cetak LAMA: kelas status-*, dan catatan perlakuan TIDAK
    // disertakan — persis seperti sebelumnya. Berita Acara periode sebelum
    // September 2026 tidak boleh berubah bentuknya sedikit pun.
    const displayBarisHtml = barisDisplayHtml(dUnit, {
      esc, labelKondisi, labelPerlakuan,
      tglAudit: auditDate,
      kelasOk: "status-ok", kelasBad: "status-bad",
      sertakanCatatan: false,
    });

    // Lampiran foto — semua foto ikut dicetak. Video dilewati: tidak bisa dicetak.
    const displayFotoHtml = dUnit.map((r) => {
      const fotos = (r.photos || []).filter((p) => p.type !== "video");
      if (!fotos.length) return "";
      return `<div class="foto-unit">
        <div class="foto-unit-judul">${esc(r.brand)} ${esc(r.model)}${r.serial_number ? " \u00b7 SN " + esc(r.serial_number) : ""}</div>
        <div class="foto-unit-grid">${fotos.map((p) => `<img src="${esc(p.url)}" class="foto-unit-img" />`).join("")}</div>
      </div>`;
    }).join("");

    const ICON = {
      store: `<svg viewBox="0 0 24 24" fill="none" stroke="#2A1F52" stroke-width="2.4"><path d="M3 9l1.5-5h15L21 9"/><path d="M4 9v10a1 1 0 001 1h14a1 1 0 001-1V9"/></svg>`,
      calendar: `<svg viewBox="0 0 24 24" fill="none" stroke="#2A1F52" stroke-width="2.4"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>`,
      person: `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg>`,
      people: `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4"><circle cx="9" cy="8" r="3.2"/><path d="M2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5"/></svg>`,
      clipboard: `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4"><rect x="6" y="4" width="12" height="17" rx="1.5"/><path d="M9 11h6M9 15h6"/></svg>`,
      laptop: `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4"><rect x="4" y="4" width="16" height="11" rx="1.5"/><path d="M2 19h20"/></svg>`,
      box: `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/></svg>`,
      checklist: `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>`,
    };

    // ── Persimpangan format ──────────────────────────────────────────
    // Mulai periode September 2026 dokumennya MENGALIR tiga poin dengan
    // tanda tangan di halaman terakhir. Periode sebelumnya tetap memakai
    // template lama di bawah ini, tidak disentuh sama sekali.
    if (formatBaru) {
      const barisStok = (judul, rows) => rows.map((r, i) => {
        const bad = r.status === "Selisih";
        return `<tr><td>${i === 0 ? `<b>${esc(judul.toUpperCase())}</b>` : ""}</td>`
          + `<td>${esc(r.nama).toUpperCase() || "\u2014"}</td>`
          + `<td class="${bad ? "k-bad" : "k-ok"}">${bad ? "SELISIH" : "LENGKAP"}</td>`
          + `<td>${[bad && adaDetailSelisih(r) ? teksSelisihList(r).map(esc).join("<br>") : "", esc(r.keterangan)].filter(Boolean).join(" \u2014 ") + catatanVerifikasi(r) || "-"}</td></tr>`;
      }).join("");
      const stokBarisBase = barisStok("Kategori 1", stockKat1) + barisStok("Kategori 2", stockKat2);
      const stokNilaiTotal = [...stockKat1, ...stockKat2].filter((r) => r.status === "Selisih").reduce((s2, r) => s2 + nilaiSelisihRow(r), 0);
      const stokTotalRow = stokNilaiTotal !== 0
        ? `<tr><td colspan="4" style="text-align:right;font-weight:800;color:#a32020">TOTAL NILAI SELISIH: Rp${stokNilaiTotal.toLocaleString("id-ID")}</td></tr>`
        : "";
      const stokBarisHtml = stokBarisBase
        ? stokBarisBase + stokTotalRow + ringkasanCetakVerifikasi(verifikasiBA, 4, stockSelisihCount)
        : `<tr><td colspan="4" style="text-align:center;color:#999;padding:9px">Tidak ada baris diisi</td></tr>`;

      // Kelas warnanya WAJIB k-ok/k-bad: gaya cetak format baru hanya
      // mendefinisikan itu. Dengan status-* kolom umur tercetak tanpa
      // warna dan unit yang lewat batas berhenti menonjol merah —
      // tanpa galat, tanpa yang kosong.
      const displayBarisBaru = barisDisplayHtml(dUnit, {
        esc, labelKondisi, labelPerlakuan,
        kelasOk: "k-ok", kelasBad: "k-bad",
        sertakanCatatan: true,
      });

      const htmlBaru = cetakBaruHtml({
        cabang: selectedBranch.name,
        periodeTeks: namaPeriode(viewPeriod),
        tanggalCetakTeks: printDate,
        waktuAudit,
        auditor: profile?.full_name || "",
        teamLeader: storeLeaderName,
        storeManager: storeManagerName,
        inventaris,
        stokBarisHtml,
        nexaLampiranHtml: nexaAppendixHtml([...stockKat1, ...stockKat2], selectedEntryId, esc, TEMPORARY_ADJUST_FILTER),
        stokTotal: stockTotalCount,
        stokSelisih: stockSelisihCount,
        stokPct: stockPct,
        kat1Pct,
        kat2Pct,
        displayBarisHtml: displayBarisBaru,
        displayFotoHtml,
        displayDipajang: dDipajang.length,
        displayLewat: dLewat.length,
        displayTanggalAudit: auditDate,
        skorD,
        displayInfo,
        // Dokumennya memanggil dialog cetaknya sendiri, seperti template lama.
        // Tanpa ini tabnya terbuka lalu berhenti di situ — tanpa galat, tanpa
        // dialog, tanpa berkas; dan itu terbaca sebagai "tidak bisa di-download".
        otomatisCetak: true,
      });
      const winBaru = window.open("", "_blank");
      if (!winBaru) { setError("Popup diblokir browser. Izinkan popup untuk mencetak PDF."); return; }
      winBaru.document.write(lampiranVerifikasi(htmlBaru, verifikasiBA, selectedBranch.name, auditDate));
      winBaru.document.close();
      return;
    }

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Berita Acara ${esc(selectedBranch.name)}</title>
    <style>
      * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      @page { size: A4; margin: 4mm; }
      body { font-family: Arial, Helvetica, sans-serif; color: #232323; font-size: 10.5px; margin: 0; }
      .page { border: 3px solid #2A1F52; border-radius: 10px; padding: 8mm 9mm; }

      .hdr { display: flex; justify-content: space-between; align-items: center; padding-bottom: 8px; border-bottom: 3px solid #2A1F52; margin-bottom: 9px; }
      .hdr-logo { display: flex; align-items: center; gap: 9px; }
      .hdr-logo-text .name { font-weight: 900; font-size: 13.5px; color: #2A1F52; letter-spacing: 0.01em; line-height: 1.1; }
      .hdr-logo-text .tag { font-size: 7px; color: #b8860b; font-weight: 700; letter-spacing: 0.03em; }
      .hdr-title { flex: 1; text-align: center; }
      .hdr-title h1 { font-family: 'Arial Black', Arial, sans-serif; font-weight: 900; font-size: 19px; color: #2A1F52; margin: 0; }
      .hdr-spacer { width: 100px; }

      .info-bar { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 10px; }
      .info-card { border: 1px solid #e4dff2; border-radius: 9px; padding: 7px 9px; display: flex; flex-direction: column; gap: 6px; justify-content: center; }
      .info-row { display: flex; gap: 6px; align-items: center; }
      .info-icon { width: 18px; height: 18px; border-radius: 5px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
      .info-icon svg { width: 10px; height: 10px; }
      .info-icon.gold { background: #F4B740; }
      .info-icon.purple { background: #2A1F52; }
      .info-txt .l { font-size: 6.4px; font-weight: 700; color: #999; text-transform: uppercase; letter-spacing: 0.03em; }
      .info-txt .v { font-size: 8.8px; font-weight: 700; color: #2A1F52; margin-top: 1px; }

      .sect-title { background: #2A1F52; color: #fff; font-weight: 800; font-size: 10px; padding: 6px 13px; border-radius: 7px; margin-bottom: 8px; letter-spacing: 0.03em; border-left: 4px solid #F4B740; }

      .summary-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 9px; }
      .summary-card { border: 1px solid #e4dff2; border-radius: 11px; padding: 9px; display: flex; align-items: center; gap: 9px; }
      .summary-card .icon-circle { width: 34px; height: 34px; border-radius: 50%; background: #2A1F52; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
      .summary-card .icon-circle svg { width: 16px; height: 16px; }
      .summary-card .mid { flex-shrink: 0; }
      .summary-card .t { font-size: 8px; font-weight: 800; color: #2A1F52; margin-bottom: 1px; }
      .summary-card .pct { font-size: 18px; font-weight: 900; line-height: 1.1; }
      .summary-card .badge { display: inline-block; font-size: 6.8px; font-weight: 800; padding: 2px 9px; border-radius: 20px; color: #fff; margin-top: 3px; }
      .legend { border-left: 1px solid #eee; padding-left: 9px; display: flex; flex-direction: column; gap: 3px; flex: 1; }
      .legend-row { display: flex; align-items: center; gap: 5px; font-size: 7.4px; }
      .legend-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
      .legend-label { color: #555; flex: 1; }
      .legend-val { font-weight: 800; color: #232323; }

      .tables-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 8px; }
      .table-block-hdr { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
      .table-block-hdr .lbl { font-weight: 800; font-size: 9.3px; color: #2A1F52; }
      .table-block-hdr .pill { font-size: 8px; font-weight: 800; padding: 2px 9px; border-radius: 20px; color: #fff; }
      table.data { width: 100%; border-collapse: collapse; font-size: 8px; border: 1px solid #2A1F52; }
      table.data th { background: #2A1F52; color: #fff; text-align: left; padding: 3.2px 6px; font-size: 7px; text-transform: uppercase; letter-spacing: 0.02em; border: 1px solid #2A1F52; }
      table.data td { padding: 2.4px 6px; border: 1px solid #8f89a8; vertical-align: middle; }
      .inv-photos { display: flex; gap: 3px; margin-top: 3px; flex-wrap: wrap; }
      .inv-thumb { width: 30px; height: 30px; object-fit: cover; border-radius: 3px; border: 1px solid #ddd; }
      table.data tr.kat-row td { background: #ece8f7; color: #2A1F52; font-weight: 800; font-size: 7.4px; padding: 2.2px 6px; }
      .status-ok { color: #1a9e6e; font-weight: 800; }
      .status-bad { color: #c0392b; font-weight: 800; }

      .footer-row { display: grid; grid-template-columns: 1fr 1fr 1.5fr; gap: 10px; margin-top: 9px; page-break-inside: avoid; break-inside: avoid; }
      .sign-box { border: 1px solid #e4dff2; border-radius: 9px; padding: 7px; text-align: center; display: flex; flex-direction: column; min-height: 78px; }
      .sign-box .t { font-size: 8px; font-weight: 800; color: #2A1F52; letter-spacing: 0.05em; }
      .sign-box .line { border-top: 1px solid #ccc; padding-top: 3px; margin-top: auto; }
      .sign-box .name { font-weight: 700; font-size: 8.3px; }
      .catatan-box { border: 1px solid #e4dff2; border-radius: 9px; padding: 7px 10px; }
      .catatan-box .hd { display: flex; align-items: center; gap: 5px; margin-bottom: 3px; }
      .catatan-box .t { font-size: 8px; font-weight: 800; color: #2A1F52; }
      .catatan-box p { font-size: 7.3px; color: #555; line-height: 1.3; margin: 0 0 4px; }
      .catatan-box .tgl { font-size: 7.3px; color: #2A1F52; font-weight: 700; }

      .brand-footer { margin-top: 6px; background: #2A1F52; border-radius: 7px; padding: 5px 10px; display: flex; justify-content: space-between; align-items: center; }
      .brand-footer .left .name { color: #fff; font-weight: 800; font-size: 8.3px; }
      .brand-footer .left .tag { color: #cfc7e6; font-size: 6.6px; margin-top: 1px; }
      .brand-footer .right { display: flex; align-items: center; gap: 9px; }
      .brand-footer .right .item { display: flex; align-items: center; gap: 3px; color: #cfc7e6; font-size: 6.6px; }
      .brand-footer .right svg { width: 9px; height: 9px; }

      /* ── Mode kompak: kepake kalau kontennya kepanjangan, biar tetep muat 1 halaman.
         SENGAJA cuma nyentuh padding/margin/gap/ukuran gambar — TIDAK PERNAH font-size,
         biar teks tetep gampang dibaca berapapun banyaknya data. Ke-4 level ini nempel
         bertahap (compact-1 dulu, lanjut compact-2 dst kalau masih kepanjangan). ── */
      #pdfZoom.compact-1 .page { padding: 6mm 7mm; }
      #pdfZoom.compact-1 .hdr { padding-bottom: 6px; margin-bottom: 7px; }
      #pdfZoom.compact-1 .info-bar { gap: 6px; margin-bottom: 7px; }
      #pdfZoom.compact-1 .info-card { padding: 5px 7px; gap: 4px; }
      #pdfZoom.compact-1 .sect-title { padding: 4px 11px; margin-bottom: 6px; }
      #pdfZoom.compact-1 .summary-row { gap: 7px; margin-bottom: 6px; }
      #pdfZoom.compact-1 .summary-card { padding: 6px; gap: 6px; }
      #pdfZoom.compact-1 .tables-row { gap: 7px; margin-bottom: 6px; }
      #pdfZoom.compact-1 table.data th { padding: 2.4px 5px; }
      #pdfZoom.compact-1 table.data td { padding: 1.6px 5px; }
      #pdfZoom.compact-1 table.data td, #pdfZoom.compact-1 table.data th { line-height: 1.15; }
      #pdfZoom.compact-1 .inv-thumb { width: 24px; height: 24px; }
      #pdfZoom.compact-1 .footer-row { gap: 7px; margin-top: 6px; }
      #pdfZoom.compact-1 .sign-box, #pdfZoom.compact-1 .catatan-box { padding: 5px 7px; }
      #pdfZoom.compact-1 .sign-box { min-height: 62px; }
      #pdfZoom.compact-1 .brand-footer { margin-top: 6px; padding: 5px 10px; }

      #pdfZoom.compact-2 .page { padding: 5mm 6mm; }
      #pdfZoom.compact-2 .hdr { padding-bottom: 5px; margin-bottom: 5px; }
      #pdfZoom.compact-2 .info-bar { gap: 5px; margin-bottom: 5px; }
      #pdfZoom.compact-2 .info-card { padding: 4px 6px; gap: 3px; }
      #pdfZoom.compact-2 .sect-title { padding: 3px 9px; margin-bottom: 5px; }
      #pdfZoom.compact-2 .summary-row { gap: 5px; margin-bottom: 5px; }
      #pdfZoom.compact-2 .summary-card { padding: 5px; gap: 5px; }
      #pdfZoom.compact-2 .tables-row { gap: 5px; margin-bottom: 5px; }
      #pdfZoom.compact-2 table.data th { padding: 2px 4px; }
      #pdfZoom.compact-2 table.data td { padding: 1.2px 4px; }
      #pdfZoom.compact-2 table.data td, #pdfZoom.compact-2 table.data th { line-height: 1.05; }
      #pdfZoom.compact-2 .inv-thumb { width: 20px; height: 20px; }
      #pdfZoom.compact-2 .footer-row { gap: 5px; margin-top: 5px; }
      #pdfZoom.compact-2 .sign-box, #pdfZoom.compact-2 .catatan-box { padding: 4px 6px; }
      #pdfZoom.compact-2 .sign-box { min-height: 50px; }
      #pdfZoom.compact-2 .brand-footer { margin-top: 5px; padding: 4px 8px; }

      #pdfZoom.compact-3 .info-row { gap: 4px; }
      #pdfZoom.compact-3 .legend { padding-left: 6px; }
      #pdfZoom.compact-3 .legend-row { gap: 3px; }
      #pdfZoom.compact-3 table.data th { padding: 1.6px 3px; }
      #pdfZoom.compact-3 table.data td { padding: 1px 3px; }
      #pdfZoom.compact-3 table.data td, #pdfZoom.compact-3 table.data th { line-height: 1; }
      #pdfZoom.compact-3 table.data tr.kat-row td { padding: 1.4px 3px; }
      #pdfZoom.compact-3 .inv-photos { gap: 2px; margin-top: 2px; }
      #pdfZoom.compact-3 .inv-thumb { width: 16px; height: 16px; }
      #pdfZoom.compact-3 .catatan-box p { margin: 0 0 2px; }
      #pdfZoom.compact-3 .sign-box { min-height: 40px; } /* batas minimal, tetep kepake buat ttd */

      #pdfZoom.compact-4 .page { padding: 3mm 4mm; }
      #pdfZoom.compact-4 table.data tr.kat-row td { padding: 0.8px 3px; }
      #pdfZoom.compact-4 table.data td, #pdfZoom.compact-4 table.data th { line-height: 0.95; padding-top: 0.6px; padding-bottom: 0.6px; }
      #pdfZoom.compact-4 .inv-thumb { width: 13px; height: 13px; }
      #pdfZoom.compact-4 .footer-row { gap: 4px; margin-top: 4px; }

      /* ── Pilihan TERAKHIR, cuma kepake kalau compact-1..4 masih belum cukup juga.
         Font tabel diturunin PELAN-PELAN (0.5px per level), bukan langsung jauh —
         biar masih kebaca, bukan dipaksa kekecilan sekali turun. ── */
      #pdfZoom.compact-5 table.data { font-size: 7.5px; }
      #pdfZoom.compact-5 table.data th { font-size: 6.5px; }
      #pdfZoom.compact-6 table.data { font-size: 7px; }
      #pdfZoom.compact-6 table.data th { font-size: 6px; }
      #pdfZoom.compact-7 table.data { font-size: 6.5px; }
      #pdfZoom.compact-7 table.data th { font-size: 5.5px; }
      /* ── Lampiran Monitoring Display (halaman terpisah) ── */
      .lampiran { page-break-before: always; border: 3px solid #2A1F52; border-radius: 10px; padding: 8mm 9mm; margin-top: 6mm; }
      .lampiran .lamp-hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #F4B740; padding-bottom: 7px; margin-bottom: 10px; }
      .lampiran .lamp-judul { font-size: 13px; font-weight: 900; color: #2A1F52; letter-spacing: .02em; }
      .lampiran .lamp-sub { font-size: 8px; color: #8a83a0; }
      .lampiran table.data { width: 100%; }
      .foto-unit { margin-top: 10px; page-break-inside: avoid; }
      .foto-unit-judul { font-size: 8.5px; font-weight: 800; color: #2A1F52; margin-bottom: 4px; }
      .foto-unit-grid { display: flex; flex-wrap: wrap; gap: 5px; }
      .foto-unit-img { width: 92px; height: 92px; object-fit: cover; border-radius: 5px; border: 1px solid #e4dff2; }
    </style></head><body><div id="pdfZoom">
      <div class="page">

        <div class="hdr">
          <div class="hdr-logo">
            <svg width="28" height="28" viewBox="0 0 40 40"><polygon points="20,2 36,11 36,29 20,38 4,29 4,11" fill="#2A1F52"/><text x="20" y="26" text-anchor="middle" font-family="Arial" font-weight="900" font-size="16" fill="#F4B740">K</text></svg>
            <div class="hdr-logo-text"><div class="name">KLA COMPUTER</div><div class="tag">DIVISI AUDIT KLA COMPUTER</div></div>
          </div>
          <div class="hdr-title"><h1>BERITA ACARA AUDIT STORE</h1></div>
          <div class="hdr-spacer"></div>
        </div>

        <div class="info-bar">
          <div class="info-card">
            <div class="info-row"><span class="info-icon gold">${ICON.store}</span><div class="info-txt"><div class="l">Store / Cabang</div><div class="v">${esc(selectedBranch.name)}</div></div></div>
            <div class="info-row"><span class="info-icon gold">${ICON.calendar}</span><div class="info-txt"><div class="l">Tanggal Audit</div><div class="v">${esc(waktuAudit) || "\u2014"}</div></div></div>
          </div>
          <div class="info-card">
            <div class="info-row"><span class="info-icon purple">${ICON.person}</span><div class="info-txt"><div class="l">Auditor</div><div class="v">${esc(profile?.full_name || "\u2014")}</div></div></div>
            <div class="info-row"><span class="info-icon purple">${ICON.people}</span><div class="info-txt"><div class="l">Team Leader</div><div class="v">${esc(storeLeaderName) || "\u2014"}</div></div></div>
          </div>
          <div class="info-card" style="justify-content:center;">
            <div class="info-row"><span class="info-icon purple">${ICON.clipboard}</span><div class="info-txt"><div class="l">Ruang Lingkup</div><div class="v">${esc(kegiatan)}</div></div></div>
          </div>
          <div class="info-card" style="justify-content:center;">
            <div class="info-row"><span class="info-icon purple">${ICON.laptop}</span><div class="info-txt"><div class="l">Perlengkapan</div><div class="v">${esc(perlengkapan)}</div></div></div>
          </div>
        </div>

        <div class="sect-title">RINGKASAN HASIL AUDIT</div>
        <div class="summary-row">
          <div class="summary-card">
            <div class="icon-circle">${ICON.box}</div>
            <div class="mid">
              <div class="t">1. STOCK OPNAME</div>
              <div class="pct" style="color:${stockInfo.color};">${stockPct}%</div>
              <div class="badge" style="background:${stockInfo.color};">${stockInfo.lbl.toUpperCase()}</div>
            </div>
            <div class="legend">
              <div class="legend-row"><span class="legend-dot" style="background:${kat1Color};"></span><span class="legend-label">Kategori 1</span><span class="legend-val">${kat1Pct === null ? "-" : kat1Pct + "%"}</span></div>
              <div class="legend-row"><span class="legend-dot" style="background:${kat2Color};"></span><span class="legend-label">Kategori 2</span><span class="legend-val">${kat2Pct === null ? "-" : kat2Pct + "%"}</span></div>
            </div>
          </div>
          <div class="summary-card">
            <div class="icon-circle">${ICON.checklist}</div>
            <div class="mid">
              <div class="t">2. INVENTARIS</div>
              <div class="pct" style="color:${invInfo.color};">${invPct}%</div>
              <div class="badge" style="background:${invInfo.color};">${invInfo.lbl.toUpperCase()}</div>
            </div>
            <div class="legend">
              <div class="legend-row"><span class="legend-dot" style="background:#1a9e6e;"></span><span class="legend-label">Lengkap</span><span class="legend-val">${invPct}%</span></div>
              <div class="legend-row"><span class="legend-dot" style="background:#c0392b;"></span><span class="legend-label">Tidak Lengkap</span><span class="legend-val">${invTidakPct}%</span></div>
            </div>
          </div>
          ${skorD ? `
          <div class="summary-card" style="grid-column:1 / -1;">
            <div class="icon-circle">${ICON.laptop}</div>
            <div class="mid">
              <div class="t">3. MONITORING DISPLAY</div>
              <div class="pct" style="color:${displayInfo.color};">${skorD.skor_display}%</div>
              <div class="badge" style="background:${displayInfo.color};">${displayInfo.lbl.toUpperCase()}</div>
            </div>
            <div class="legend">
              <div class="legend-row"><span class="legend-dot" style="background:#2A1F52;"></span><span class="legend-label">Dalam batas umur</span><span class="legend-val">${skorD.unit_dalam_batas}/${skorD.unit_dinilai} unit &middot; ${skorD.skor_umur}%</span></div>
              <div class="legend-row"><span class="legend-dot" style="background:#7c3aed;"></span><span class="legend-label">Kondisi fisik</span><span class="legend-val">${skorD.skor_kondisi}%</span></div>
              <div class="legend-row"><span class="legend-dot" style="background:${dLewat.length ? "#c0392b" : "#1a9e6e"};"></span><span class="legend-label">Lewat batas</span><span class="legend-val">${dLewat.length} unit</span></div>
            </div>
          </div>` : ""}
        </div>

        <div class="tables-row">
          <div>
            <div class="table-block-hdr"><span class="lbl">1. AUDIT STOCK OPNAME</span><span class="pill" style="background:${stockInfo.color};">${stockPct}%</span></div>
            <table class="data">
              <thead><tr><th>Kategori / Item</th><th>Kelengkapan</th><th>Keterangan</th></tr></thead>
              <tbody>
                ${stockTable("Kategori 1", stockKat1)}
                ${stockTable("Kategori 2", stockKat2)}
                ${ringkasanCetakVerifikasi(verifikasiBA, 3, stockSelisihCount)}
              </tbody>
            </table>
          </div>
          <div>
            <div class="table-block-hdr"><span class="lbl">2. AUDIT INVENTARIS</span><span class="pill" style="background:${invInfo.color};">${invPct}%</span></div>
            <table class="data">
              <thead><tr><th>Nama Inventaris</th><th>Keadaan</th><th>Keterangan</th></tr></thead>
              <tbody>${invRows}</tbody>
            </table>
          </div>
        </div>

        ${nexaAppendixHtml([...stockKat1, ...stockKat2], selectedEntryId, esc, TEMPORARY_ADJUST_FILTER)}
        <div class="footer-row">
          <div class="sign-box">
            <div class="t">MENGETAHUI</div>
            <div class="line"><div class="name">${esc(storeManagerName || storeLeaderName || "\u2014")}</div></div>
          </div>
          <div class="sign-box">
            <div class="t">PELAKSANA</div>
            <div class="line"><div class="name">${esc(profile?.full_name || "\u2014")}</div></div>
          </div>
          <div class="catatan-box">
            <div class="hd">${ICON.clipboard.replace(/#fff/g, "#2A1F52").replace('viewBox="0 0 24 24"', 'viewBox="0 0 24 24" width="13" height="13"')}<span class="t">CATATAN</span></div>
            <p>Berita acara ini dibuat berdasarkan hasil audit yang dilakukan pada ${esc(waktuAudit) || "periode terkait"} di Store ${esc(selectedBranch.name)}. Demikian berita acara ini dibuat dengan sebenar-benarnya untuk dipergunakan sebagaimana mestinya.</p>
            <div class="tgl">Tanggal: ${printDate}</div>
          </div>
        </div>

        <div class="brand-footer">
          <div class="left">
            <div class="name">KLA COMPUTER</div>
            <div class="tag">Solusi Lengkap Kebutuhan Digital Anda</div>
          </div>
          <div class="right">
            <span class="item">klacomputer.co.id</span>
            <span class="item">audit@klacomputer.id</span>
          </div>
        </div>

      </div>
      </div>
      ${skorD ? `
      <div class="lampiran">
        <div class="lamp-hdr">
          <div>
            <div class="lamp-judul">LAMPIRAN &mdash; MONITORING DISPLAY</div>
            <div class="lamp-sub">${esc(selectedBranch.name)} &middot; ${esc(periodeLabel(viewPeriod))} &middot; batas pajang ${dBatas} hari</div>
          </div>
          <div style="text-align:right;">
            <div class="lamp-judul" style="color:${displayInfo.color};">${skorD.skor_display}%</div>
            <div class="lamp-sub">${dDipajang.length} unit dipajang &middot; ${dLewat.length} lewat batas</div>
          </div>
        </div>
        <table class="data">
          <thead><tr>
            <th style="width:24%;">Brand / Model</th><th style="width:13%;">Serial</th>
            <th style="width:12%;">Mulai Pajang</th><th style="width:14%;">Umur saat audit</th>
            <th style="width:15%;">Kondisi</th><th>Program / Perlakuan</th>
          </tr></thead>
          <tbody>${displayBarisHtml}</tbody>
        </table>
        ${displayFotoHtml ? `<div style="margin-top:12px;"><div class="lamp-judul" style="font-size:10px;">FOTO KONDISI UNIT</div>${displayFotoHtml}</div>` : ""}
      </div>` : ""}
      <script>
        function fitToPage() {
          const zoomEl = document.getElementById("pdfZoom");
          // Lampiran Display SENGAJA ditaruh di luar #pdfZoom. Kalau di dalam,
          // pemampatan ini akan menyusutkan halaman 1 supaya muat berdua —
          // padahal halaman 1 harus tetap seperti sekarang.
          const targetHeight = 960; // ruang aman cetak A4 — diketatin dikit lagi (sempet ada kasus footer brand kepental sendirian ke halaman 2)
          // Bukan zoom lagi (itu ngecilin font juga) — nempelin class compact-1..4 bertahap,
          // yang cuma nyusutin padding/margin/gap/ukuran foto. Font-size nggak disentuh sama sekali.
          const steps = ["compact-1", "compact-2", "compact-3", "compact-4", "compact-5", "compact-6", "compact-7"];
          let i = 0;
          while (zoomEl.scrollHeight > targetHeight && i < steps.length) {
            zoomEl.classList.add(steps[i]);
            i++;
          }
          // Kalau abis compact-4 masih kepanjangan juga, biarin lanjut ke halaman 2 —
          // daripada maksa muat 1 halaman dengan cara ngecilin font.
          setTimeout(() => window.print(), 250);
        }
        function waitForImages() {
          const imgs = Array.from(document.querySelectorAll("img"));
          if (!imgs.length) return Promise.resolve();
          return Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((res) => {
            img.addEventListener("load", res);
            img.addEventListener("error", res); // foto gagal load tetap lanjut, jangan sampai macet
          })));
        }
        window.onload = () => {
          const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
          Promise.all([fontsReady, waitForImages()]).then(fitToPage);
        };
      <\/script>
    </body></html>`;

    const win = window.open("", "_blank");
    if (!win) { setError("Popup diblokir browser. Izinkan popup untuk mencetak PDF."); return; }
    win.document.write(lampiranVerifikasi(html, verifikasiBA, selectedBranch.name, auditDate));
    win.document.close();
    } catch (err) {
      console.error("Gagal generate PDF Berita Acara:", err);
      setError("Gagal mencetak PDF: " + (err?.message || String(err)) + " \u2014 coba screenshot pesan ini kalau butuh bantuan lebih lanjut.");
    }
  }

  // ── Tampilan: pilih cabang ──
  if (!selectedBranch) {
    return (
      <div style={{ flex: 1 }}>
        <div style={{ background: "var(--surface)", padding: "18px 28px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div>
            <div className="display" style={{ fontSize: 20, fontWeight: 600 }}>Berita Acara</div>
            <div style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>Dokumen resmi audit store per cabang, per bulan &mdash; Stock Opname &amp; Inventaris</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 8, padding: "4px 6px" }}>
            <button className="btn-ghost" onClick={() => setViewPeriod(addMonthsToPeriod(viewPeriod, -1))} style={{ padding: "6px 10px" }}>{"<"}</button>
            <div className="mono" style={{ fontWeight: 600, minWidth: 130, textAlign: "center", fontSize: 13.5 }}>{periodeLabel(viewPeriod)}</div>
            <button className="btn-ghost" onClick={() => setViewPeriod(addMonthsToPeriod(viewPeriod, 1))} style={{ padding: "6px 10px" }}>{">"}</button>
          </div>
        </div>
        <div style={{ padding: 24 }}>
          {loadingBranches ? (
            <div style={{ color: "var(--text-secondary)" }}>Memuat cabang\u2026</div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 12 }}>
              {branches.map((b) => {
                const row = latestByBranchPeriod[`${b.id}|${viewPeriod}`];
                const entry = row?.entry;
                const kat1 = entry?.stock_opname_kat1 || [];
                const kat2 = entry?.stock_opname_kat2 || [];
                const totalItem = kat1.length + kat2.length;
                const selisihCount = [...kat1, ...kat2].filter((r) => r.status === "Selisih").length;
                return (
                  <div key={b.id} onClick={() => pickBranch(b)} style={{ position: "relative", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "16px 18px", cursor: "pointer", overflow: "hidden" }}>
                    <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: 3, background: !entry ? "linear-gradient(90deg, #7c3aed, #F4B740)" : entry.tidak_visit ? "#888" : (selisihCount > 0 ? "#a32020" : "#1a9e6e") }} />
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: entry ? 8 : 4 }}>
                      <div style={{ fontWeight: 600, fontSize: 14.5 }}>{b.name}</div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {entry?.cabang_baru && (
                          <span style={{ fontSize: 9.5, fontWeight: 700, color: "#F4B740", background: "#F4B74022", padding: "2px 7px", borderRadius: 20, flexShrink: 0 }}>Cabang Baru</span>
                        )}
                        {row && row.count > 1 && (
                          <span style={{ fontSize: 9.5, fontWeight: 700, color: "#7c3aed", background: "#7c3aed18", padding: "2px 7px", borderRadius: 20, flexShrink: 0 }}>{row.count} audit</span>
                        )}
                      </div>
                    </div>
                    {entry ? (
                      entry.tidak_visit ? (
                        <span style={{ display: "inline-block", padding: "3px 10px", borderRadius: 20, background: "#88888822", color: "#888", fontSize: 11, fontWeight: 600 }}>Tidak Visit</span>
                      ) : (
                        <>
                          <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
                            <span style={{ fontSize: 22, fontWeight: 800, color: selisihCount > 0 ? "#a32020" : "#1a9e6e" }}>{selisihCount}</span>
                            <span style={{ fontSize: 11, color: "var(--text-faint)" }}>selisih dari {totalItem} item</span>
                          </div>
                          <span style={{ display: "inline-block", marginTop: 6, padding: "2px 9px", borderRadius: 20, background: selisihCount > 0 ? "#a3202022" : "#1a9e6e22", color: selisihCount > 0 ? "#a32020" : "#1a9e6e", fontSize: 10.5, fontWeight: 600 }}>
                            {selisihCount > 0 ? "Ada temuan" : [...kat1, ...kat2].some((r) => r.status === "Di luar filter") ? "Tidak ada selisih sesuai filter" : "Semua lengkap"}
                          </span>
                          <div style={{ fontSize: 10.5, color: "var(--text-faint)", marginTop: 6 }}>Terakhir: {shortDate(entry.audit_date)}</div>
                        </>
                      )
                    ) : (
                      <div style={{ fontSize: 11.5, fontWeight: 400, color: "var(--text-faint)" }}>Belum ada &middot; Mulai &rarr;</div>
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

  // ── Tampilan: form ──
  return (
    <div style={{ flex: 1 }}>
      <div style={{ background: "var(--surface)", padding: "16px 28px", borderBottom: "1px solid var(--border)", position: "sticky", top: 0, zIndex: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div>
            <button className="btn-ghost" style={{ marginBottom: 8, fontSize: 12.5 }} onClick={backToList}>&larr; Pilih cabang lain</button>
            <div className="display" style={{ fontSize: 19, fontWeight: 600 }}>Berita Acara &mdash; {selectedBranch.name}</div>
            <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
              Periode: {periodeLabel(viewPeriod)}
              {selectedEntryId ? <span> &middot; mengedit audit tanggal {shortDate(auditDate)}</span> : <span> &middot; audit baru</span>}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
            <div>
              <label style={{ display: "block", fontSize: 11, color: "var(--text-secondary)", marginBottom: 3 }}>Tanggal audit</label>
              <input className="input" type="date" value={auditDate} disabled={!canEdit} onChange={(e) => { setAuditDate(e.target.value); setSaved(false); }} />
            </div>
            <button className="btn-ghost" onClick={exportPDF}>Cetak PDF</button>
            <button className="btn-ghost" disabled={buatLaporanLoading} onClick={buatLaporanKunjungan}>
              {buatLaporanLoading ? "Menyusun\u2026" : "\ud83d\udccb Laporan Kunjungan"}
            </button>
            {canEdit && (
              <button className="btn" disabled={saving} onClick={saveRecord}>
                {saving ? "Menyimpan\u2026" : saved ? "\u2713 Tersimpan" : "Simpan"}
              </button>
            )}
            {!profile?.liatSebagai && (profile?.role === "super_admin" || (profile?.role === "auditor" && entriesThisPeriod.find((e) => e.id === selectedEntryId)?.submitted_by === profile?.id)) && selectedEntryId && (
              <button className="btn-ghost" disabled={saving} onClick={deleteRecord} style={{ color: "var(--danger-text)" }}>Hapus</button>
            )}
          </div>
        </div>
      </div>

      {laporanKunjunganTeks && (
        <div style={{ margin: "14px 28px 0", background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 10, padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>
              Laporan Kunjungan {laporanKunjunganDisalin && <span style={{ color: "#1a9e6e", fontWeight: 500 }}>&middot; sudah disalin ke clipboard</span>}
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn-ghost" style={{ fontSize: 12 }}
                onClick={async () => {
                  try { await navigator.clipboard.writeText(laporanKunjunganTeks); setLaporanKunjunganDisalin(true); }
                  catch { /* clipboard ditolak browser — teksnya tetep ada buat di-copy manual */ }
                }}>
                Salin lagi
              </button>
              <button className="btn-ghost" style={{ fontSize: 12 }} onClick={() => setLaporanKunjunganTeks(null)}>Tutup</button>
            </div>
          </div>
          <textarea readOnly value={laporanKunjunganTeks} rows={16}
            style={{ width: "100%", fontFamily: "monospace", fontSize: 12.5, padding: 10, borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text-primary)", resize: "vertical" }}
            onClick={(e) => e.target.select()} />
        </div>
      )}

      {error && <div style={{ margin: "14px 28px 0", background: "var(--danger-bg)", border: "1px solid rgba(248,113,113,0.35)", color: "var(--danger-text)", padding: "10px 14px", borderRadius: 8, fontSize: 13 }}>{error}</div>}

      <div style={{ padding: 24, maxWidth: 900 }}>
        {loadingRecord ? (
          <div style={{ color: "var(--text-secondary)" }}>Memuat data\u2026</div>
        ) : (
          <>
            {entriesThisPeriod.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 8 }}>
                  Riwayat audit {periodeLabel(viewPeriod)} ({entriesThisPeriod.length})
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {[...entriesThisPeriod].sort((a, b) => (a.audit_date || "").localeCompare(b.audit_date || "")).map((e, i) => {
                    const kat1 = e.stock_opname_kat1 || [];
                    const kat2 = e.stock_opname_kat2 || [];
                    const selisih = [...kat1, ...kat2].filter((r) => r.status === "Selisih").length;
                    const active = e.id === selectedEntryId;
                    return (
                      <div
                        key={e.id}
                        onClick={async () => {
                          const iv = await muatInventarisPeriode();
                          const pairedInv = cariPasanganInventaris(e, iv, entriesThisPeriod);
                          applyEntryToForm(e, pairedInv);
                        }}
                        style={{
                          cursor: "pointer", padding: "8px 14px", borderRadius: 10,
                          border: `1.5px solid ${active ? "#7c3aed" : "var(--border)"}`,
                          background: active ? "#7c3aed14" : "var(--surface)",
                          display: "flex", alignItems: "center", gap: 8,
                        }}
                      >
                        <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text-faint)" }}>Audit {i + 1}</span>
                        <span style={{ fontSize: 12, fontWeight: 600 }}>{shortDate(e.audit_date)}</span>
                        {e.cabang_baru && <span style={{ fontSize: 10, fontWeight: 700, color: "#F4B740" }}>⭐ Baru</span>}
                        {e.tidak_visit ? (
                          <span style={{ fontSize: 11, fontWeight: 700, color: "#888" }}>Tidak Visit</span>
                        ) : (
                          <>
                            <span style={{ width: 6, height: 6, borderRadius: "50%", background: selisih > 0 ? "#a32020" : "#1a9e6e" }} />
                            <span style={{ fontSize: 12, fontWeight: 700, color: selisih > 0 ? "#a32020" : "#1a9e6e" }}>{selisih} selisih</span>
                          </>
                        )}
                      </div>
                    );
                  })}
                  {canEdit && (
                    <div
                      onClick={() => startNewEntry(viewPeriod)}
                      style={{
                        cursor: "pointer", padding: "8px 14px", borderRadius: 10,
                        border: `1.5px dashed ${!selectedEntryId ? "#7c3aed" : "var(--border)"}`,
                        color: "#7c3aed", background: !selectedEntryId ? "#7c3aed14" : "transparent",
                        display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700,
                      }}
                    >
                      + Audit Baru
                    </div>
                  )}
                </div>
              </div>
            )}

            {showCopyBanner && prevMonthData && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, background: "#7c3aed14", border: "1px solid rgba(124,58,237,0.35)", borderRadius: 10, padding: "12px 16px", marginBottom: 16 }}>
                <div style={{ fontSize: 13, color: "#7c3aed" }}>
                  <b>Salin struktur dari {prevMonthData.periodLabel}?</b>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
                    {[...prevMonthData.stockKat1, ...prevMonthData.stockKat2].filter((r) => !r.nexa).length} baris manual Stock Opname akan disalin, semua status di-reset ke "Lengkap" & "Berfungsi". Impor Nexa perlu diambil ulang untuk periode baru.
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                  <button className="btn-ghost" onClick={() => setShowCopyBanner(false)}>Nggak usah</button>
                  <button className="btn" onClick={copyFromPrevMonth}>Ya, Salin</button>
                </div>
              </div>
            )}

            {/* Progress steps */}
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 20, flexWrap: "wrap" }}>
              <StepPill icon="📋" label="Informasi" done />
              <StepLine />
              <StepPill icon="📦" label="Stock Opname" done={stockKat1.length + stockKat2.length > 0} />
              <StepLine />
              <StepPill icon="🗂️" label="Inventaris" done={countRusak(inventaris) >= 0 && Object.keys(inventaris).length > 0} />
              <StepLine />
              <StepPill icon="✍️" label="Tanda Tangan" done={!!storeManagerName} />
            </div>

            {/* Header info */}
            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 20, marginBottom: 16 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12 }}>📋 Informasi Audit</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 12 }}>
                <Field label="Waktu Audit">
                  <input className="input" placeholder="mis. 13 - 14 Juli 2026" value={waktuAudit} disabled={!canEdit} onChange={(e) => { setWaktuAudit(e.target.value); setSaved(false); }} />
                </Field>
                <Field label="Staff Audit">
                  <input className="input" value={profile?.full_name || ""} disabled />
                </Field>
                <Field label="Store Leader">
                  <input className="input" placeholder="Nama Store Leader" value={storeLeaderName} disabled={!canEdit} onChange={(e) => { setStoreLeaderName(e.target.value); setSaved(false); }} />
                </Field>
              </div>
              <Field label="Kegiatan">
                <textarea className="input" rows={2} value={kegiatan} disabled={!canEdit} onChange={(e) => { setKegiatan(e.target.value); setSaved(false); }} style={{ resize: "vertical" }} />
              </Field>
              <div style={{ marginTop: 12 }}>
                <Field label="Perlengkapan">
                  <input className="input" value={perlengkapan} disabled={!canEdit} onChange={(e) => { setPerlengkapan(e.target.value); setSaved(false); }} />
                </Field>
              </div>
            </div>

            <div style={{ display: "flex", gap: 20, flexWrap: "wrap", marginBottom: 16 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: canEdit ? "pointer" : "default", fontSize: 13, color: "var(--text-secondary)" }}>
                <input type="checkbox" checked={tidakVisit} disabled={!canEdit} onChange={(e) => { setTidakVisit(e.target.checked); setSaved(false); }} />
                Cabang ini tidak dikunjungi bulan ini (Tidak Visit)
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: canEdit ? "pointer" : "default", fontSize: 13, color: "var(--text-secondary)" }}>
                <input type="checkbox" checked={cabangBaru} disabled={!canEdit} onChange={(e) => { setCabangBaru(e.target.checked); setSaved(false); }} />
                Cabang Baru <span style={{ color: "var(--text-faint)" }}>(tetap dihitung normal, cuma ditandai di laporan)</span>
              </label>
            </div>

            {!tidakVisit && (
              <>
            {/* Ringkasan live — Stock Opname */}
            {(() => {
              const allRows = barisStokBA;
              const selisihCount = jumlahSelisihBA;
              return (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 10, padding: "10px 16px", marginBottom: 16 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>
                    {allRows.length} baris stok &middot; {selisihCount} baris selisih{allRows.some(r => r.status === "Di luar filter") ? " sesuai filter" : ""}
                    {verifikasiBA.error ? <span id="ba-verifikasi-error" role="alert" style={{ display: "block", marginTop: 6, color: "var(--danger-text)" }}>
                      Selesaikan verifikasi sebelum menyimpan atau mencetak. {verifikasiBA.error}
                    </span> : verifikasiBA.ada && <span style={{ display: "block", marginTop: 6 }}>
                      {ringkasVerifikasi(verifikasiBA)}
                    </span>}
                  </span>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ fontSize: 20, fontWeight: 800, color: selisihCount > 0 ? "#a32020" : "#1a9e6e" }}>{verifikasiBA.error || !allRows.length ? "—" : skorStokBA + "%"}</span>
                    {selisihCount > 0 && !verifikasiBA.error && (
                      <div style={{ display: "flex", gap: 4, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: 3 }}>
                        <button onClick={() => setStockFilter("all")} style={{ border: "none", background: stockFilter === "all" ? "#7c3aed" : "transparent", color: stockFilter === "all" ? "#fff" : "var(--text-secondary)", fontSize: 11, fontWeight: 600, padding: "4px 10px", borderRadius: 6, cursor: "pointer" }}>Semua ({allRows.length})</button>
                        <button onClick={() => setStockFilter("selisih")} style={{ border: "none", background: stockFilter === "selisih" ? "#a32020" : "transparent", color: stockFilter === "selisih" ? "#fff" : "var(--text-secondary)", fontSize: 11, fontWeight: 600, padding: "4px 10px", borderRadius: 6, cursor: "pointer" }}>Selisih ({selisihCount})</button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Section: Stock Opname */}
            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 20, marginBottom: 16 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>📦 Audit Stock Opname</div>
              <div style={{ fontSize: 12, lineHeight: 1.55, color: "var(--text-secondary)", marginBottom: 14 }}>
                Pilih <b>+ Verifikasi Barang</b> untuk mencatat service, penyesuaian stok atau retur.
                Status <b>Lengkap</b> atau <b>Selisih</b> mengikuti kondisi saat pemeriksaan. Transaksi dicatat manual dari Nexa.

              </div>

              {[...stockKat1, ...stockKat2].some((r) => r.nexa) && <p style={{ fontSize: 12, overflowWrap: "anywhere" }}>Referensi acuan adjust stock: <b>{nexaBaReference(selectedEntryId)}</b></p>}
              <StockSubSection title="Kategori 1" rows={stockKat1} canEdit={canEdit} filter={filterAktif} auditDate={auditDate}
                onAdd={() => addRow(setStockKat1)}
                onUpdate={(i, f, v) => updateRow(setStockKat1, i, f, v)}
                onRemove={(i) => removeRow(setStockKat1, i)}
                onUpdateBarang={(i, j, f, v) => updateBarang(setStockKat1, i, j, f, v)}
                onAddBarang={(i) => addBarang(setStockKat1, i)}
                onRemoveBarang={(i, j) => removeBarang(setStockKat1, i, j)} />

              <div style={{ marginTop: 18 }}>
                <StockSubSection title="Kategori 2" rows={stockKat2} canEdit={canEdit} filter={filterAktif} auditDate={auditDate}
                  onAdd={() => addRow(setStockKat2)}
                  onUpdate={(i, f, v) => updateRow(setStockKat2, i, f, v)}
                  onRemove={(i) => removeRow(setStockKat2, i)}
                onUpdateBarang={(i, j, f, v) => updateBarang(setStockKat2, i, j, f, v)}
                onAddBarang={(i) => addBarang(setStockKat2, i)}
                onRemoveBarang={(i, j) => removeBarang(setStockKat2, i, j)} />
              </div>
            </div>

            {/* Section: Monitoring Display — hanya untuk periode >= September 2026.
                Ketetapan pemilik: format ini mulai berlaku periode itu. Untuk
                periode lama section-nya TIDAK dirender sama sekali, bukan
                sekadar dikunci — angka yang tidak berlaku tetapi terbaca di
                layar adalah cara paling halus melahirkan salah paham. */}
            {!pakaiFormatBaru(viewPeriod) ? (
              <div style={{ background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 10, padding: "12px 15px", marginBottom: 16, fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.6 }}>
                🔒 <b>Monitoring Display berlaku mulai {namaPeriode("2026-09")}.</b>{" "}
                Periode {namaPeriode(viewPeriod)} memakai format lama — Berita Acara yang
                sudah ditandatangani tidak berubah bentuk hanya karena aplikasinya diperbarui.
              </div>
            ) : displayError ? (
              <div style={{ background: "var(--danger-bg)", border: "1px solid rgba(239,68,68,0.35)", color: "var(--danger-text)", padding: "10px 14px", borderRadius: 10, fontSize: 12.5, marginBottom: 16 }}>
                {displayError}
              </div>
            ) : (
              <DisplaySection
                rows={displayRowsForm}
                perlakuanOpsi={perlakuanOpsi}
                kondisiOpsi={kondisiOpsi}
                canEdit={canEdit}
                uploadingIdx={displayUploadIdx}
                onUpdate={updateDisplay}
                onAdd={addDisplay}
                onRemove={removeDisplay}
                onUploadFoto={handleUploadDisplayMedia}
                onHapusFoto={removeDisplayMedia}
                onImpor={imporDisplay}
                onReset={resetMonitoringDisplay}
                cabang={selectedBranch.name}
                tanggalAudit={auditDate}
                periodeLabel={namaPeriode(viewPeriod)}
              />
            )}

            {/* Section: Inventaris */}
            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 20, marginBottom: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14, flexWrap: "wrap", gap: 8 }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>🗂️ Audit Inventaris</div>
                {countRusak(inventaris) > 0 && (
                  <div style={{ display: "flex", gap: 4, background: "var(--surface-alt)", border: "1px solid var(--border)", borderRadius: 8, padding: 3 }}>
                    <button onClick={() => setInvFilter("all")} style={{ border: "none", background: invFilter === "all" ? "#7c3aed" : "transparent", color: invFilter === "all" ? "#fff" : "var(--text-secondary)", fontSize: 11, fontWeight: 600, padding: "4px 10px", borderRadius: 6, cursor: "pointer" }}>Semua ({INVENTARIS_CATEGORIES.length})</button>
                    <button onClick={() => setInvFilter("rusak")} style={{ border: "none", background: invFilter === "rusak" ? "#a32020" : "transparent", color: invFilter === "rusak" ? "#fff" : "var(--text-secondary)", fontSize: 11, fontWeight: 600, padding: "4px 10px", borderRadius: 6, cursor: "pointer" }}>Rusak ({countRusak(inventaris)})</button>
                  </div>
                )}
              </div>
              <InventarisChecklist
                period={viewPeriod}
                inventaris={inventaris}
                canEdit={canEdit}
                uploadingKey={uploadingKey}
                filter={invFilter}
                onUpdate={updateInventaris}
                onBulkStatus={setSemuaInventaris}
                onUploadMedia={handleUploadInventarisMedia}
                onRemoveMedia={removeInventarisMedia}
              />
            </div>
            </>
            )}

            {/* Footer */}
            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 20 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12 }}>✍️ Tanda Tangan</div>
              <div style={{ maxWidth: 320 }}>
                <Field label="Nama Store Manager">
                  <input className="input" placeholder="Nama lengkap" value={storeManagerName} disabled={!canEdit} onChange={(e) => { setStoreManagerName(e.target.value); setSaved(false); }} />
                </Field>
              </div>
              <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 6 }}>Nama Staff Audit otomatis dari akun kamu ({profile?.full_name}).</div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function pernyataanAuditor(m){
  if(umum(m))return siapMutasi(m)?"Saya sudah mencocokkan barang, bukti persetujuan CEO dan transaksi Nexa.":"Saya sudah mencatat kondisi saat audit dan bukti yang masih perlu ditindaklanjuti.";
  if(retur(m))return "Saya sudah memeriksa bukti yang tersedia dan mencatat kondisi retur serta status stok di Nexa.";
  if(baruBA(m)&&m.rekonBA==="baris"){
    if(kendalaFisik(m))return "Saya sudah mencatat kondisi fisik dan bukti yang masih perlu ditelusuri.";
    if(eksternalBA(m))return "Saya sudah mencocokkan unit, jumlah dan tujuan dengan bukti kirim atau serah terima serta mencatat status pengajuan.";
    return "Saya sudah memeriksa fisik dan mencatat status stok serta bukti yang tersedia.";
  }
  if(baruBA(m)&&!lokasiGabungan(m)&&pilihanFisik(m)==="luar")
    return "Saya sudah mencocokkan barang dan jumlah dengan bukti pengiriman atau serah terima serta mencatat status pengajuan dan transaksi.";
  if(mutasiTerbuka(m))return "Saya sudah mencatat kondisi dan bukti yang perlu ditindaklanjuti.";
  return m.tujuan==="tukar"?"Saya sudah mencocokkan kedua barang, jumlah, bukti dan transaksi Adjust Out serta Adjust In di Nexa.":"Saya sudah mencocokkan barang, jumlah, bukti dan transaksi Adjust Out di Nexa.";
}

function EditorVerifikasi({row,canEdit,auditDate,onUpdate}){
  const list=daftarMutasi(row);
  const services=daftarService(row);
  if(!canEdit&&!list.length&&!services.length)return null;
  const setList=items=>onUpdate("verifikasiBarang",items);
  const ubah=(i,patch)=>setList(list.map((m,j)=>i===j?ubahProses(m,patch):m));
  const tambah=(event,k)=>{
    const menu=event.currentTarget.closest("details");
    if(menu)menu.open=false;
    const jenis=/laptop|notebook/i.test(row.nama)?"Laptop":"Aksesori";
    if(k==="service")onUpdate("barangService",[...services,serviceBaru(services[services.length-1]?.jenis||jenis)]);
    else setList([...list,mutasiBaru(k,jenis)]);
  };
  const input={width:"100%",minWidth:0,fontSize:12,boxSizing:"border-box"};
  const lbl={display:"grid",gap:5,alignContent:"start",minWidth:0,fontSize:12,color:"var(--text-secondary)"};
  const grid={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,175px),1fr))",gap:10};
  const small={fontSize:12,lineHeight:1.55,color:"var(--text-secondary)"};
  const button={fontSize:12,padding:"7px 10px",textAlign:"left",whiteSpace:"normal"};
  return <div style={{display:"grid",gap:9,gridColumn:"1 / -1",minWidth:0,gridTemplateColumns:"minmax(0,1fr)"}}>
    {!!services.length&&<EditorService row={row} auditDate={auditDate} canEdit={canEdit} onChange={items=>onUpdate("barangService",items)}/>}
    {list.map((m,i)=>{
      const tukar=duaArah(m);
      const baru=baruBA(m);
      const isRetur=retur(m);
      const perUnit=m.jenis==="Laptop"||!!isiService(m.sn)||((tukar||adaPengganti(m))&&!!isiService(m.snIn));
      const masalah=cekMutasi(m,auditDate)||(row.status==="Lengkap"&&m.rekonBA==="baris"?kendalaFisik(m)?.[1]:null);
      const cocok=!(selisihSaatAudit(m)||selisihKeluar(m,auditDate))||row.status==="Selisih";
      const sudah=!masalah&&cocok&&m.verifikasiPada===auditDate;
      const tunda=mutasiTerbuka(m);
      const tahap=baru?statusProses({...m,statusBaris:row.status}):"";
      const status=!sudah?"Perlu konfirmasi":baru?tahap:tunda?"Belum tuntas":m.hasil==="koreksi"?"Koreksi terverifikasi":"Terverifikasi";
      const field=(label,key,opts={})=><label style={lbl}>{label}
        <input className="input" style={input} data-ba-verifikasi={i+"-"+key} maxLength={160} value={m[key]??""} disabled={!canEdit}
          onChange={e=>ubah(i,{[key]:e.target.value})} {...opts}/>
      </label>;
      const pilihan=(label,key,opsi)=><label style={{...lbl,...(key==="tahapBA"?{gridColumn:"1 / -1"}:{})}}>{label}
        <select className="input" data-ba-verifikasi={i+"-"+key} style={input} value={m[key]||""} disabled={!canEdit||(key==="arahStok"&&(m.selisihKeluarAwal||selisihSaatAudit(m)))} onChange={e=>{
          const value=e.target.value;
          const next=ubahProses(m,{[key]:value});
          const cleared=["buktiPendukung","lokasi","posisiBA","tahapBA","nexaBA","buktiSusulan","tanggalSusulan","namaIn","snIn","refOut","tanggalOut","refIn","tanggalIn","tanggalCEO","persetujuan","nomorBA","jenisBukti","tanggalBA","lokasiLain","buktiKirim","buktiTerima"]
            .some(k=>isiService(m[k])&&!isiService(next[k])&&!(k==="buktiKirim"&&lokasiGabungan(m)));
          if(!cleared||window.confirm("Pilihan ini akan mengosongkan rincian yang tidak berlaku lagi. Lanjutkan?"))ubah(i,{[key]:value});
        }}>
          <option value="">{key==="jenisBukti"&&buktiLama(m)?"Jenis belum dicatat (data lama)":"Pilih"}</option>
          {Object.entries(opsi).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select>
      </label>;
      const transaksi=arah=><>
        {field("Nomor Adjust "+arah+" di Nexa","ref"+arah)}
        {field("Tanggal Adjust "+arah,"tanggal"+arah,{type:"date",max:baru?waktuBA():m.hasil==="sesuai"?auditDate:undefined})}
      </>;
      const identity=(masuk=false)=>{
        const k=masuk?"In":"",arah=masuk?"In":"Out";
        return <div style={{display:"grid",gap:8}}>
          <strong style={{fontSize:12.5}}>{isRetur?(masuk?"Barang pengganti":"Barang retur"):masuk||masukSaja(m)?"Barang masuk · Adjust In":"Barang keluar · Adjust Out"}</strong>
          <div style={grid}>
            {field("Nama dan tipe barang","nama"+k,{maxLength:120})}
            {field(m.jenis==="Laptop"?"Nomor seri (SN)":"SN jika ada","sn"+k,{maxLength:90})}
            {!baru&&transaksi(arah)}
          </div>
        </div>;
      };
      return <div key={i} style={{minWidth:0,display:"grid",gap:13,borderRadius:10,padding:14,background:"var(--surface)",border:"1px solid var(--border)"}}>
        <div style={{display:"flex",alignItems:"center",flexWrap:"wrap",gap:9}}>
          <b style={{fontSize:13}}>{TUJUAN_MUTASI[m.tujuan]||"Adjust Stock"} · {i+1}</b>
          <span style={{...small,color:sudah&&!tunda?"var(--success-text,#16a478)":"var(--text-secondary)"}}>{status}</span>
          {canEdit&&<button className="btn-ghost" type="button" style={{...button,marginLeft:"auto"}} onClick={()=>{
            if(window.confirm("Hapus catatan ini dari Berita Acara? Transaksi Nexa tetap tersimpan."))setList(list.filter((_,j)=>j!==i));
          }}>Hapus</button>}
        </div>
        {(m.tujuan==="adjust"||m.arahStok!==undefined)&&<div style={grid}>
          {pilihan("Jenis transaksi","arahStok",ARAH_STOK)}
        </div>}
        {m.tujuan!=="adjust"&&<>
        <div style={grid}>
          <label style={lbl}>Jenis barang
            <select className="input" style={input} value={m.jenis} disabled={!canEdit} onChange={e=>ubah(i,{jenis:e.target.value})}>
              <option>Laptop</option><option>Aksesori</option>
            </select>
          </label>
          {field(tukar?"Jumlah pasang (keluar = masuk)":"Jumlah unit","qty",{type:"number",min:1,step:1,max:perUnit?1:undefined,disabled:!canEdit||(perUnit&&Number(m.qty)===1)})}
          {!baru&&<label style={lbl}>Hasil pemeriksaan (catatan lama)
            <select className="input" data-ba-verifikasi={i+"-hasil"} style={input} disabled={!canEdit} value={m.hasil} onChange={e=>ubah(i,{hasil:e.target.value})}>
              <option value="">Pilih kondisi</option>
              {Object.entries(HASIL_MUTASI).map(([k,v])=><option key={k} value={k}>{v}</option>)}
            </select>
          </label>}
        </div>
        {!baru&&canEdit&&<div style={small}>
          <button type="button" className="btn-ghost" style={button} onClick={()=>{
            if(!window.confirm("Gunakan alur pengajuan untuk catatan ini? Rincian lama tetap disimpan. Periksa posisi, tahap pengajuan dan transaksi, lalu konfirmasi ulang."))return;
            const out=!!(m.refOut||m.tanggalOut),masuk=tukar&&!!(m.refIn||m.tanggalIn);
            const nexaBA=out?(!tukar||masuk?"selesai":"out"):masuk?"masuk":"belum";
            const baruM={...mutasiBaru(m.tujuan,m.jenis),...m,nexaBA,hasilLama:m.hasil,
              rekamanPersetujuan:m.persetujuan||"",persetujuan:"",verifikasiPada:"",
              rekonBA:selisihSaatAudit(m)?(m.hasil==="koreksi"?"koreksi":"selisih"):"baris"};
            setList(list.map((old,j)=>j===i?{...baruM,hasil:hasilBA(baruM)}:old));
          }}>Gunakan alur pengajuan</button>
        </div>}
        {baru&&m.hasilLama&&<div style={small}>Catatan sebelumnya · {HASIL_MUTASI[m.hasilLama]} {m.rekamanPersetujuan&&" · "+m.rekamanPersetujuan}</div>}
        {tukar&&<div style={small}>Catat barang keluar dan masuk dalam satu formulir. Untuk barang dengan SN, tambahkan satu pasangan per catatan.</div>}
        {identity()}
        {umum(m)?<>
          {tukar&&identity(true)}
          {field("Peruntukan barang","peruntukan",{maxLength:350,placeholder:"Untuk apa barang ini digunakan atau disesuaikan?"})}
          <details open={m.posisiBA==="keluar"||!canEdit?true:undefined}>
            <summary style={{...small,cursor:"pointer"}}>Lokasi dan bukti pendukung{m.posisiBA==="keluar"?"":" (opsional)"}{(m.lokasi||m.buktiPendukung)?" · Terisi":""}</summary>
            <div style={{...grid,marginTop:8}}>
              {field("Lokasi penggunaan atau tujuan","lokasi")}
              {field("Referensi bukti pendukung","buktiPendukung")}
            </div>
          </details>
        </>:isRetur?<div style={grid}>
          {field("Distributor atau pemasok","mitraRetur")}
          {field("Alasan retur","alasanRetur")}
        </div>:tukar?identity(true):<div style={grid}>{m.tujuan==="inventaris"?<>
          {field("Peruntukan inventaris","peruntukan")}{field("Lokasi penggunaan","lokasi")}
        </>:<>
          {field("Kerusakan dan alasan tidak bisa diservis","kerusakan")}{field("Referensi hasil pemeriksaan teknis","buktiTeknis")}
        </>}</div>}
        {baru&&<>
          <div style={{borderTop:"1px solid var(--border)",paddingTop:10}}>
            <strong style={{fontSize:13}}>Posisi dan kondisi saat audit</strong>
            <div style={{...grid,marginTop:8}}>
              {pilihan("Posisi barang","posisiBA",posisiMutasi(m))}
              {m.posisiBA==="lain"&&field("Nama lokasi","lokasiLain",{placeholder:"Nama kantor atau gudang"})}
              {eksternalBA(m)&&field(isRetur?(m.posisiBA==="mitra"?"Bukti penerimaan oleh pemasok":"Resi atau surat jalan"):m.posisiBA==="lain"?"Referensi bukti kirim / serah terima":"Bukti kirim ke pusat (resi / surat jalan)","buktiKirim",lokasiGabungan(m)?{value:""}:{})}
              {m.posisiBA==="pusat"&&field("Bukti penerimaan pusat","buktiTerima")}
            </div>
            {(lokasiGabungan(m)||m.catatanLokasiLama)&&<p style={small}>Isian lokasi dan bukti sebelumnya · {lokasiGabungan(m)?m.buktiKirim:m.catatanLokasiLama}</p>}
            {eksternalBA(m)&&<p style={small}>Cocokkan identitas, jumlah, tujuan dan SN jika ada dengan bukti kirim atau tanda terima. Nama lokasi dan pengajuan saja belum cukup.</p>}
            {m.rekonBA==="cek"&&<div style={small}>Catatan lama masih memerlukan klarifikasi.
              {canEdit&&<button type="button" className="btn-ghost" style={button} onClick={()=>ubah(i,{rekonSebelumnya:m.rekonBA,rekonBA:"baris"})}>Lokasi sudah diperiksa</button>}
            </div>}
            {!m.selisihKeluarAwal&&(!isRetur||siapMutasi(m))&&row.status==="Selisih"&&["selisih","baris"].includes(m.rekonBA)&&m.tahapBA==="setuju"&&m.nexaBA==="selesai"&&!tanpaBukti(m)&&!kendalaFisik(m)&&m.posisiBA!=="tidak"&&canEdit&&
              <button type="button" className="btn-ghost" style={button} onClick={()=>{
                if(window.confirm("Tandai transaksi ini sebagai koreksi atas selisih saat audit? Status baris tetap Selisih."))
                  ubah(i,{rekonSebelumnya:m.rekonBA,rekonBA:"koreksi"});
              }}>Catat koreksi selisih awal</button>}
            {m.rekonBA==="koreksi"&&m.rekonSebelumnya&&canEdit&&
              <button type="button" className="btn-ghost" style={button} onClick={()=>{
                if(window.confirm("Batalkan penandaan koreksi? Status Selisih dan rincian awal tetap disimpan."))
                  ubah(i,{rekonBA:m.rekonSebelumnya,rekonSebelumnya:""});
              }}>Batalkan penandaan koreksi</button>}
          </div>
          <div style={{borderTop:"1px solid var(--border)",paddingTop:10}}>
            <strong style={{fontSize:13}}>{isRetur?"Pengajuan retur":"Pengajuan Adjust Stock"}</strong>
            <div style={{...grid,marginTop:8}}>
              {pilihan("Tahap pengajuan","tahapBA",tahapPengajuan(m))}
              {m.tahapBA&&!["belum","cek"].includes(m.tahapBA)&&<>
                {pilihan("Jenis bukti pengajuan","jenisBukti",JENIS_BUKTI)}
                {field(tanpaBukti(m)?"Tanggal pengajuan (jika diketahui)":"Tanggal pengajuan","tanggalBA",{type:"date",max:waktuBA()})}
                {field("Referensi pengajuan (opsional)","nomorBA",{placeholder:"Nomor BA atau rujukan pengajuan"})}
                {tanpaBukti(m)&&<div role="status" style={{...small,gridColumn:"1 / -1",color:"var(--warning-text,#d69b37)"}}>
                  <b>Perlu konfirmasi</b> · Isi catatan tindak lanjut. Pengajuan ini belum dihitung sebagai terverifikasi.
                </div>}
              </>}
              {m.tahapBA==="setuju"&&<>
                {field("Referensi persetujuan CEO","persetujuan")}
                {field("Tanggal persetujuan CEO","tanggalCEO",{type:"date",min:m.tanggalBA||undefined,max:waktuBA()})}
              </>}
            </div>
          </div>
          <div style={{borderTop:"1px solid var(--border)",paddingTop:10}}>
            {isRetur?<div style={{display:"grid",gap:10}}>
              <strong style={{fontSize:13}}>Stok dan penyelesaian retur</strong>
              <div style={small}>Setelah CEO menyetujui retur, Nexa otomatis mengurangi stok. Catat hasil yang terlihat di Nexa. Formulir ini tidak mengubah stok.</div>
              <div style={grid}>
                {pilihan("Stok barang asal di Nexa","nexaBA",NEXA_RETUR)}
                {adaOut(m)&&<>
                  {field("Referensi pengurangan stok","refOut",{placeholder:"Transaksi atau bukti Nexa"})}
                  {field("Tanggal stok berkurang","tanggalOut",{type:"date",max:waktuBA()})}
                </>}
                {pilihan("Penyelesaian retur","hasilRetur",HASIL_RETUR)}
              </div>
              {["toko","kirim"].includes(m.posisiBA)&&<details open={m.tanggalSusulan||m.buktiSusulan?true:undefined}>
                <summary style={{...small,cursor:"pointer"}}>Pemasok menerima barang setelah audit (opsional)</summary>
                <div style={{...grid,marginTop:8}}>
                  {field("Tanggal diterima pemasok","tanggalSusulan",{type:"date",max:waktuBA()})}
                  {field("Bukti penerimaan susulan","buktiSusulan")}
                </div>
              </details>}
              {adaPengganti(m)&&<>
                {identity(true)}
                <div style={grid}>
                  {field("Tanggal pengganti diterima","tanggalIn",{type:"date",max:waktuBA()})}
                  {field("Bukti pengganti tercatat di Nexa","refIn",{placeholder:"Kosongkan jika belum terkonfirmasi"})}
                </div>
                <div style={small}>Catat satu laptop per SN. Untuk aksesori, pisahkan jumlah yang sudah diganti dari yang masih ditunggu.</div>
              </>}
            </div>:<>
            <strong style={{fontSize:13}}>Eksekusi di Nexa</strong>
            <p style={small}>Semua penyesuaian stok memerlukan persetujuan CEO sebelum dijalankan Accounting Manager. Catat transaksi sesuai bukti di Nexa.</p>
            <div style={grid}>
              {pilihan("Status transaksi","nexaBA",tukar?EKSEKUSI_BA:{belum:EKSEKUSI_BA.belum,selesai:EKSEKUSI_BA.selesai})}
              {adaOut(m)&&transaksi("Out")}
              {adaIn(m)&&transaksi("In")}
            </div>
            </>}
          </div>
          <div style={{...small,padding:10,background:"var(--surface-alt)",borderRadius:8}} aria-live="polite">
            <b>{masalah?"Periksa isian":tahap}</b>
            {!isRetur&&m.nexaBA&&m.nexaBA!=="belum"&&m.tahapBA!=="setuju"&&<div>Transaksi tercatat tanpa konfirmasi persetujuan CEO. Catat tindak lanjut. Transaksi belum dapat dinyatakan terverifikasi.</div>}
            <div>Status baris stok · {row.status}. Perubahan tahap pengajuan tidak mengubah status stok.</div>
          </div>
        </>}
        <div style={grid}>
          {!baru&&field("Referensi persetujuan","persetujuan")}
          {field(tanpaBukti(m)?"Catatan tindak lanjut (wajib)":butuhCatatan(m)?"Kondisi awal dan tindak lanjut":"Catatan (opsional)","catatan",{maxLength:350})}
        </div>
        {tunda&&<div style={small}>Isi bukti yang sudah tersedia dan jelaskan yang masih kurang. Catatan ini tidak masuk jumlah terverifikasi.</div>}
        {(selisihSaatAudit(m)||selisihKeluar(m,auditDate))&&<div style={{...small,color:"var(--danger-text)"}}>Pilih Selisih pada baris stok dan isi detail selisih awal. Koreksi tetap dicatat sebagai tindak lanjut.</div>}
        <label style={{display:"flex",gap:8,alignItems:"center",fontSize:12.5}}>
          <input type="checkbox" checked={sudah} disabled={!canEdit||!!masalah||!cocok}
            onChange={e=>ubah(i,{verifikasiPada:e.target.checked?auditDate:""})}/>
          {pernyataanAuditor(m)}
        </label>
        </>}
        {masalah&&<div style={small}>{masalah}</div>}
      </div>;
    })}
    {canEdit&&<details>
      <summary style={{cursor:"pointer",fontSize:12.5,fontWeight:600,padding:"5px 0",listStyle:"none",width:"fit-content"}}>+ Verifikasi Barang</summary>
      <div style={{...grid,marginTop:6}}>
        {[["service","Service","Status Service di Nexa"],["adjust","Adjust Stock","Adjust Out, Adjust In atau keduanya"],["retur","Retur","Distributor atau pemasok"]].map(([k,label,info])=>
          <button type="button" key={k} className="btn-ghost" style={{...button,display:"grid",gap:2,justifyItems:"start"}} onClick={e=>tambah(e,k)}>
            <b>{label}</b><span style={small}>{info}</span>
          </button>)}
      </div>
    </details>}
  </div>;
}

function EditorService({ row, auditDate, canEdit, onChange }) {
  const list = daftarService(row);
  if (!canEdit && !list.length) return null;
  const ubah = (i, patch) => onChange(list.map((s,j) =>
    i === j ? { ...s, verifikasiPada: "", ...patch } : s));
  const inputStyle = { fontSize: 12, width: "100%", maxWidth: "100%", minWidth: 0, boxSizing: "border-box" };
  const labelStyle = { display: "grid", gap: 4, minWidth: 0, fontSize: 12, color: "var(--text-secondary)" };
  const tombol = { fontSize: 12, padding: "5px 9px" };
  return (
    <div style={{ gridColumn: "1 / -1", minWidth: 0, display: "grid", gridTemplateColumns: "minmax(0,1fr)", gap: 8 }}>
      {list.length > 0 && <div style={{ fontSize: 12, lineHeight: 1.55, color: "var(--text-secondary)" }}>
        <b>Barang service</b> · Satu nomor seri per unit. Gabungkan aksesori tanpa SN hanya jika tipe, posisi, dan buktinya sama.
        {row.status === "Selisih" && <div style={{ color: "var(--danger-text)" }}>Baris ini mengurangi skor. Isi detail selisih awal di atas. Pisahkan unit service yang sudah sesuai.</div>}
      </div>}
      {list.map((s,i) => {
        const masalah = masalahService(s, auditDate);
        const sudah = !masalah && s.verifikasiPada === auditDate;
        const perUnit = s.jenis === "Laptop" || !!isiService(s.sn);
        const diToko = s.posisi === "toko";
        const bukti = diToko ? "Tiket / catatan cek fisik" : s.posisi === "kirim" ? "Resi pengiriman" : "Tiket / tanda terima";
        return (
          <div key={i} style={{ minWidth: 0, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 9, padding: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 9, flexWrap: "wrap" }}>
              <b style={{ fontSize: 12.5 }}>Service {i+1} · {sudah ? "Terverifikasi" : "Perlu verifikasi"}</b>
              {canEdit && <button type="button" className="btn-ghost" style={tombol} onClick={() => {
                if (!(s.nama || s.sn || s.bukti || s.tanggal) || window.confirm("Hapus rincian service ini dari baris stok?")) onChange(list.filter((_,j) => j !== i));
              }}>Hapus service</button>}
            </div>
            <div style={{ display: "grid", gap: 9, gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,160px),1fr))" }}>
              <label style={labelStyle}>Jenis
                <select className="input" style={inputStyle} value={s.jenis} disabled={!canEdit} onChange={e => ubah(i, {jenis:e.target.value})}>
                  <option>Laptop</option><option>Aksesori</option>
                </select>
              </label>
              <label style={labelStyle}>Nama dan tipe barang
                <input className="input" style={inputStyle} value={s.nama} maxLength={120} disabled={!canEdit} onChange={e => ubah(i,{nama:e.target.value})} />
              </label>
              <label style={labelStyle}>{s.jenis === "Laptop" ? "Nomor seri (SN)" : "SN jika ada"}
                <input className="input" style={inputStyle} value={s.sn} maxLength={90} disabled={!canEdit} onChange={e => ubah(i,{sn:e.target.value})} />
              </label>
              <label style={labelStyle}>Jumlah unit
                <input type="number" className="input" min="1" max={perUnit ? 1 : undefined} step="1" style={inputStyle} value={s.qty} disabled={!canEdit || (perUnit && Number(s.qty) === 1)} onChange={e => ubah(i,{qty:e.target.value})} />
              </label>
              <label style={labelStyle}>Posisi saat audit
                <select className="input" style={inputStyle} value={s.posisi} disabled={!canEdit} onChange={e => ubah(i,{posisi:e.target.value})}>
                  <option value="">Pilih posisi</option>
                  {Object.entries(POSISI_SERVICE).map(([k,label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </label>
              <label style={labelStyle}>{bukti}
                <input className="input" style={inputStyle} value={s.bukti} maxLength={180} disabled={!canEdit} onChange={e => ubah(i,{bukti:e.target.value})} />
              </label>
              <label style={labelStyle}>Tanggal bukti
                <input type="date" className="input" style={inputStyle} max={auditDate} value={s.tanggal} disabled={!canEdit} onChange={e => ubah(i,{tanggal:e.target.value})} />
              </label>
            </div>
            <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 12, marginTop: 11 }}>
              <input type="checkbox" disabled={!canEdit || !!masalah} checked={sudah} onChange={e => ubah(i,{verifikasiPada: e.target.checked ? auditDate : ""})} />
              {diToko ? "Saya sudah memeriksa fisik di toko dan mencocokkannya dengan status Service di Nexa serta bukti." : "Saya sudah mencocokkan status Service di Nexa, identitas, jumlah, posisi, dan bukti."}
            </label>
            {masalah && <div style={{ fontSize: 12, marginTop: 7, color: "var(--text-secondary)" }}>{masalah}</div>}
          </div>
        );
      })}
    </div>
  );
}

function StockSubSection({ title, rows, auditDate, canEdit, onAdd, onUpdate, onRemove, onUpdateBarang, onAddBarang, onRemoveBarang, filter }) {
  const indexed = rows.map((row, i) => ({ row, i }));
  const shown = filter === "selisih" ? indexed.filter(({ row }) => row.status === "Selisih") : indexed;
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>{title}</div>
        {canEdit && <button className="btn-ghost" onClick={onAdd} style={{ fontSize: 12 }}>+ Tambah Baris</button>}
      </div>
      {rows.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--text-faint)" }}>Belum ada baris.</div>
      ) : shown.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--text-faint)" }}>Tidak ada item berstatus selisih sesuai filter pada kategori ini.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <style>{`
            .ba-stok-manual {display:grid;grid-template-columns:minmax(0,1.6fr) auto minmax(0,1.8fr) auto;min-width:0}
            .ba-stok-manual [data-ba-verifikasi]:focus {outline:2px solid #d59a2a;outline-offset:3px}
            .ba-stok-manual > input {min-width:0;width:100%;box-sizing:border-box}
            @media(max-width:720px) {
              .ba-stok-manual {grid-template-columns:minmax(0,1fr) auto}
              .ba-stok-manual > :first-child {grid-column:1 / -1}
              .ba-stok-manual > :nth-child(3) {grid-row:3;grid-column:1 / -1}
            }
          `}</style>
          {shown.map(({ row, i }) => {
            if (row.nexa) return (
              <div key={i} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {/* Status baris Nexa ditentukan AUDITOR, sama seperti baris manual. */}
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12.5, color: "var(--text-secondary)" }}>
                  <span>Status pemeriksaan (ditentukan auditor):</span>
                  <StatusToggle value={row.status} onChange={(v) => onUpdate(i, "status", v)} disabled={!canEdit} okLabel="Lengkap" badLabel="Selisih" />
                </div>
                <NexaImportedRow row={row} canEdit={canEdit} onRemove={() => onRemove(i)} onNote={(v) => onUpdate(i, "keterangan", v)} onPrice={(j, v) => onUpdateBarang(i, j, "harga", v)} />
              </div>
            );
            const isSelisih = row.status === "Selisih";
            const hambatan=hambatanLengkap(row,auditDate);
            const adaVerifikasi = daftarService(row).length > 0 || daftarMutasi(row).length > 0;
            return (
              <div key={i} className="ba-stok-manual" style={{ gap: 8, alignItems: "center", background: "var(--surface-alt)", padding: "10px 10px 10px 12px", borderRadius: 8, borderLeft: `3px solid ${isSelisih ? "#a32020" : "#1a9e6e55"}` }}>
                <input className="input" placeholder="Nama Barang/Brand" value={row.nama} disabled={!canEdit} onChange={(e) => onUpdate(i, "nama", e.target.value)} style={{ fontSize: 12.5 }} />
                {row.status === "Di luar filter" ? <span className="stock-pill">Di luar filter</span> : <StatusToggle
                  value={row.status}
                  onChange={(v,tombol) => {
                    if(v===row.status)return;
                    if(v==="Lengkap"&&hambatan.length){
                      fokusBukti(tombol,hambatan[0]);
                      return;
                    }
                    if (adaVerifikasi && isSelisih && v === "Lengkap" && adaDetailSelisih(row) &&
                        !window.confirm("Gunakan Lengkap hanya jika Selisih sebelumnya salah input. Jika selisih terjadi saat audit dan sudah dikoreksi, pertahankan Selisih. Ubah ke Lengkap?")) return;
                    onUpdate(i, "status", v);
                  }}
                  disabled={!canEdit}
                  okLabel="Lengkap"
                  badLabel="Selisih"
                />}
                <input className="input" placeholder="Keterangan" value={row.keterangan} disabled={!canEdit} onChange={(e) => onUpdate(i, "keterangan", e.target.value)} style={{ fontSize: 12.5 }} />
                {canEdit && <span onClick={() => {
                  if (!adaVerifikasi || window.confirm("Hapus baris stok beserta semua rincian verifikasi di dalamnya?")) onRemove(i);
                }} style={{ cursor: "pointer", color: "var(--danger-text)", fontSize: 18, textAlign: "center" }}>&times;</span>}
                {hambatan.length>0&&<div role="status" style={{gridColumn:"1 / -1",padding:"10px 12px",background:"var(--surface)",borderRadius:8,fontSize:12.5,lineHeight:1.55}}>
                  <strong>{row.nama||"Baris stok"} · {isSelisih?"Status Lengkap belum bisa dipilih":"Periksa sebelum menyimpan"}</strong>
                  {hambatan.map(b=><div key={b.i} style={{marginTop:6,overflowWrap:"anywhere"}}>
                    <b>{b.label}</b> · {b.pesan} {canEdit&&<button type="button" className="btn-ghost" style={{fontSize:12,padding:"3px 8px"}}
                      onClick={e=>fokusBukti(e.currentTarget,b)}>Periksa isian</button>}
                  </div>)}
                </div>}
                {isSelisih && (() => {
                  const daftar = daftarBarangSelisih(row);
                  const banyak = daftar.length > 1;
                  return (
                    <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 8 }}>
                      {daftar.map((b, j) => (
                        <div key={j} style={{ display: "grid", gridTemplateColumns: canEdit && banyak ? "2fr 1.1fr 0.55fr 1fr 1fr auto" : "2fr 1.1fr 0.55fr 1fr 1fr", gap: 8, alignItems: "center", ...(banyak ? { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: 8 } : {}) }}>
                          <input className="input" placeholder={banyak ? `Nama barang ${j + 1}` : "Nama barang"} value={b.nama || ""} disabled={!canEdit} onChange={(e) => onUpdateBarang(i, j, "nama", e.target.value)} style={{ fontSize: 12 }} />
                          <input className="input" placeholder="Kategori (mis. Storage)" value={b.kategori || ""} disabled={!canEdit} onChange={(e) => onUpdateBarang(i, j, "kategori", e.target.value)} style={{ fontSize: 12 }} />
                          <input className="input" type="number" min="0" placeholder="Jml (1)" value={b.qty ?? ""} disabled={!canEdit} onChange={(e) => onUpdateBarang(i, j, "qty", e.target.value)} style={{ fontSize: 12 }} />
                          <input className="input" type="number" min="0" placeholder="Harga satuan (Rp)" value={b.harga ?? ""} disabled={!canEdit} onChange={(e) => onUpdateBarang(i, j, "harga", e.target.value)} style={{ fontSize: 12 }} />
                          <div style={{ fontSize: 12, fontWeight: 700, color: "#a32020" }}>Nilai: Rp{nilaiBarang(b).toLocaleString("id-ID")}</div>
                          {canEdit && banyak && <span onClick={() => onRemoveBarang(i, j)} style={{ cursor: "pointer", color: "var(--danger-text)", fontSize: 16, textAlign: "center" }} title="Hapus barang ini">&times;</span>}
                        </div>
                      ))}
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        {canEdit ? <button type="button" className="btn-ghost" onClick={() => onAddBarang(i)} style={{ fontSize: 12 }}>+ Tambah barang</button> : <span />}
                        {banyak && <div style={{ fontSize: 12, fontWeight: 700, color: "#a32020" }}>Total: Rp{nilaiSelisihRow(row).toLocaleString("id-ID")}</div>}
                      </div>
                    </div>
                  );
                })()}
                {row.status !== "Di luar filter" && <EditorVerifikasi row={row} auditDate={auditDate} canEdit={canEdit}
                  onUpdate={(key,items) => onUpdate(i,key,items)} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Tombol besar tap-to-toggle, gantiin dropdown — lebih cepat dipakai, terutama di HP/tablet.
function StatusToggle({ value, onChange, disabled, okLabel, badLabel }) {
  const isBad = value === badLabel;
  const btnBase = { border: "none", cursor: disabled ? "default" : "pointer", fontSize: 11.5, fontWeight: 700, padding: "9px 12px", borderRadius: 7, whiteSpace: "nowrap", opacity: disabled ? 0.7 : 1 };
  return (
    <div style={{ display: "flex", gap: 4, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 9, padding: 3 }}>
      <button type="button" disabled={disabled} onClick={e => onChange(okLabel,e?.currentTarget)} style={{ ...btnBase, background: !isBad ? "#1a9e6e" : "transparent", color: !isBad ? "#fff" : "var(--text-faint)" }}>
        &#10003; {okLabel}
      </button>
      <button type="button" disabled={disabled} onClick={() => onChange(badLabel)} style={{ ...btnBase, background: isBad ? "#a32020" : "transparent", color: isBad ? "#fff" : "var(--text-faint)" }}>
        &#10005; {badLabel}
      </button>
    </div>
  );
}

function StepPill({ icon, label, done }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 20, background: done ? "#1a9e6e18" : "var(--surface-alt)", border: `1px solid ${done ? "rgba(26,158,110,0.4)" : "var(--border)"}` }}>
      <span style={{ fontSize: 13 }}>{icon}</span>
      <span style={{ fontSize: 12, fontWeight: 600, color: done ? "#1a9e6e" : "var(--text-secondary)" }}>{label}</span>
      {done && <span style={{ fontSize: 11, color: "#1a9e6e" }}>&#10003;</span>}
    </div>
  );
}

function StepLine() {
  return <div style={{ width: 20, height: 1, background: "var(--border)" }} />;
}

function Field({ label, children }) {
  return (
    <div>
      <label style={{ display: "block", fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)", marginBottom: 5 }}>{label}</label>
      {children}
    </div>
  );
}
