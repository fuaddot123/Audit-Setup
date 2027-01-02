// Isi API baca /api/v1/audit-cabang: angka per cabang untuk satu periode.
// SENGAJA tanpa nama auditor, catatan, foto, dan isi checklist.
import { sortBranches } from "./branchOrder.js";
import { skorCabang, temuanSop } from "./skorAudit.js";

const bulat1 = (v) => (!Number.isFinite(v) ? null : Math.round(v * 10) / 10);

export function periodeWib(kini) {
  return new Date(kini.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 7);
}

export function ringkasAudit({ branches, generic, keuangan, jadwal, setelan }, period) {
  const modul = (m) => generic.filter((r) => r.module === m);
  const sumber = {
    sopRecords: modul("sop"), kesRecords: modul("stok_kesehatan"), svcRecords: modul("stok_service"),
    keuEntries: keuangan, keuSettings: setelan,
  };
  return sortBranches(branches).map((b) => {
    const s = skorCabang(sumber, b.id, period);
    const punyaSop = s.sopScore != null;
    const gagal = punyaSop ? temuanSop(s.sopRec) : [];
    const mayor = gagal.filter((x) => x.major).length;
    return {
      cabang: b.name,
      teraudit: s.hasAny,
      skor_total: bulat1(s.total),
      skor_sop: bulat1(s.sopScore),
      skor_kesehatan_stok: bulat1(s.kesScore),
      skor_service_ratio: bulat1(s.svcScore),
      skor_kas_kecil: bulat1(s.keuScore),
      kas_kecil_melebihi_limit: s.keuScore == null ? null : s.keuOverLimit,
      temuan_mayor: punyaSop ? mayor : null,
      temuan_minor: punyaSop ? gagal.length - mayor : null,
      jadwal: jadwal
        .filter((j) => j.branch_id === b.id && (j.start_date || "").slice(0, 7) === period)
        .sort((x, y) => x.start_date.localeCompare(y.start_date))
        .map((j) => ({ mulai: j.start_date, selesai: j.end_date, status: j.status || "Terjadwal" })),
    };
  });
}
