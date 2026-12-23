// GET /api/v1/audit-cabang?period=YYYY-MM   header: Authorization: Bearer <token>
// API BACA SAJA untuk KLA AI (server ke server): skor audit, temuan, dan jadwal per cabang.
//
// PERLU environment variables:
//   AUDIT_BACA_SIDIK            SHA-256 (hex) dari token. Yang disimpan sidiknya, bukan tokennya.
//                               Kalau kosong, API ini mati (503). Cara membuat: docs/api-baca-cabang.md
//   SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_URL   (sudah dipakai API lain)
import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { periodeWib, ringkasAudit } from "../../../lib/auditCabang.js";

const SETELAN_BAWAAN = { terkendali: 40, efisien: 70, monitoring: 90 }; // sama dengan DashboardAudit.js

function tokenSah(header, sidik) {
  const token = /^Bearer ([\x21-\x7e]{32,200})$/.exec(header || "")?.[1];
  if (!token) return false;
  return timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(sidik, "hex"));
}

export function buatHandler(klien) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
    const sidik = (process.env.AUDIT_BACA_SIDIK || "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sidik)) return res.status(503).json({ error: "API baca belum dinyalakan." });
    if (!tokenSah(req.headers.authorization, sidik)) return res.status(401).json({ error: "Tidak berwenang." });
    const period = req.query.period === undefined ? periodeWib(new Date()) : req.query.period;
    if (typeof period !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      return res.status(400).json({ error: "Periode harus YYYY-MM." });
    }
    try {
      const db = klien();
      const [y, m] = period.split("-").map(Number);
      const awal = `${period}-01`;
      const lanjut = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
      const [branches, generic, keuangan, jadwal, setelan] = await Promise.all([
        db.from("branches").select("id, name").order("name"),
        db.from("audit_generic").select("module, branch_id, period, data")
          .in("module", ["sop", "stok_kesehatan", "stok_service"]).eq("period", period),
        db.from("audit_keuangan").select("branch_id, period, saldo_sebelumnya, saldo_masuk, limit_kas, pengeluaran, sisa_saldo, tidak_visit, created_at")
          .eq("period", period),
        db.from("audit_schedule").select("branch_id, start_date, end_date, status").gte("start_date", awal).lt("start_date", lanjut),
        db.from("settings_keuangan").select("terkendali, efisien, monitoring").eq("id", 1).maybeSingle(),
      ]);
      const galat = [branches, generic, keuangan, jadwal, setelan].find((r) => r.error);
      if (galat) throw new Error(galat.error.message);
      const data = ringkasAudit({
        branches: branches.data, generic: generic.data, keuangan: keuangan.data, jadwal: jadwal.data,
        setelan: setelan.data || SETELAN_BAWAAN,
      }, period);
      return res.status(200).json({ period, data, jumlah_baris: data.length, diperbarui: new Date().toISOString() });
    } catch (e) {
      console.error("audit-cabang:", e.message);
      return res.status(502).json({ error: "Data belum bisa dibaca." });
    }
  };
}

export default buatHandler(() =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }));
