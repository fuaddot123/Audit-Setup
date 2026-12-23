# API baca per cabang (`/api/v1/audit-cabang`)

Dipakai KLA AI, server ke server. **Hanya membaca.** Tanpa nama auditor, catatan, foto, atau isi checklist.

`GET /api/v1/audit-cabang?period=YYYY-MM` dengan header `Authorization: Bearer <token>`.
Tanpa `period`: bulan berjalan (WIB).

Per cabang: `skor_total`, `skor_sop`, `skor_kesehatan_stok`, `skor_service_ratio`, `skor_kas_kecil`,
`kas_kecil_melebihi_limit`, `temuan_mayor`, `temuan_minor`, dan `jadwal`. Yang belum diaudit bernilai `null`, bukan 0.
Rumusnya satu dengan layar Dashboard Audit (`lib/skorAudit.js`), dilihat sebagai Super Admin (semua auditor).

## Menyalakan

1. Buat token dan sidiknya di komputer sendiri:

   ```bash
   node -e "const c=require('crypto'),t=c.randomBytes(32).toString('hex');console.log('token :',t);console.log('sidik :',c.createHash('sha256').update(t).digest('hex'))"
   ```

2. Simpan **sidik**-nya di Vercel sebagai `AUDIT_BACA_SIDIK` (Production), lalu redeploy.
3. Serahkan **token**-nya ke pengelola KLA AI. Jangan ditaruh di repo atau chat.

Selama `AUDIT_BACA_SIDIK` kosong, API ini menjawab 503. Untuk mencabut, hapus isiannya lalu redeploy.
