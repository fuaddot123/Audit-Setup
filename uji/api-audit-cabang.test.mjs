import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { periodeWib, ringkasAudit } from "../lib/auditCabang.js";
import { CATS } from "../lib/sopConfig.js";

process.env.NEXT_PUBLIC_SUPABASE_URL ||= "http://localhost";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "uji";
const { buatHandler } = await import("../pages/api/v1/audit-cabang.js");

const TOKEN = "k".repeat(64);
const checks = Object.fromEntries(CATS.flatMap((c) => c.items.map((_, i) => [`${c.id}_${i}`, true])));
const cats = (kurang = 0) => Object.fromEntries(CATS.map((c, n) => {
  const penuh = c.points.reduce((a, b) => a + b, 0);
  return [c.id, { score: penuh - (n === 0 ? kurang : 0), total: penuh }];
}));
const g = (module, branch_id, data, period = "2026-11") => ({ module, branch_id, period, data });
const isi = () => ({
  branches: [{ id: 1, name: "Solo" }, { id: 2, name: "Tegal" }, { id: 3, name: "Kediri" }],
  generic: [
    g("sop", 1, { cats: cats(10), checks: { ...checks, gudang_8: false, toilet_0: false }, audit_date: "2026-11-20", auditor: "Nama Orang" }),
    g("sop", 1, { cats: cats(50), checks: {}, audit_date: "2026-11-02" }),
    g("stok_kesehatan", 1, { kesehatan_pct: 0.95 }),
    g("stok_service", 1, { ratio_laptop: 0, ratio_aksesoris: 0 }),
    g("sop", 2, { tidak_visit: true, cats: cats(), checks: {} }),
  ],
  keuangan: [{ branch_id: 1, period: "2026-11", saldo_sebelumnya: 0, saldo_masuk: 1000, limit_kas: 500, pengeluaran: 300, sisa_saldo: 700, tidak_visit: false, created_at: "2026-11-21" }],
  jadwal: [
    { branch_id: 1, start_date: "2026-11-19", end_date: "2026-11-20", status: "Sudah Visit" },
    { branch_id: 1, start_date: "2026-12-01", end_date: "2026-12-02", status: "Terjadwal" },
  ],
  setelan: { terkendali: 40, efisien: 70, monitoring: 90 },
});
const cari = (rows, nama) => rows.find((r) => r.cabang === nama);

test("skor, temuan, dan jadwal cabang yang diaudit", () => {
  assert.deepEqual(cari(ringkasAudit(isi(), "2026-11"), "Solo"), {
    cabang: "Solo", teraudit: true, skor_total: 95.5, skor_sop: 90, skor_kesehatan_stok: 95, skor_service_ratio: 100,
    skor_kas_kecil: 100, kas_kecil_melebihi_limit: true, temuan_mayor: 1, temuan_minor: 1,
    jadwal: [{ mulai: "2026-11-19", selesai: "2026-11-20", status: "Sudah Visit" }],
  });
});

test("tidak dikunjungi atau belum diaudit = null, bukan 0", () => {
  const rows = ringkasAudit(isi(), "2026-11");
  for (const nama of ["Tegal", "Kediri"]) {
    const r = cari(rows, nama);
    assert.equal(r.teraudit, false);
    for (const k of ["skor_total", "skor_sop", "skor_kesehatan_stok", "skor_service_ratio", "skor_kas_kecil", "kas_kecil_melebihi_limit", "temuan_mayor", "temuan_minor"]) assert.equal(r[k], null, k);
  }
});

test("periode bawaan mengikuti WIB", () => {
  assert.equal(periodeWib(new Date("2026-11-30T17:30:00Z")), "2026-12");
  assert.equal(periodeWib(new Date("2026-11-30T16:30:00Z")), "2026-11");
});

function tiruan(d, galat) {
  const tabel = { branches: d.branches, audit_generic: d.generic, audit_keuangan: d.keuangan, audit_schedule: d.jadwal, settings_keuangan: d.setelan };
  const catat = [];
  return { catat, from(nama) {
    let rows = tabel[nama];
    const q = {
      select() { return q; }, order() { return q; },
      eq(k, v) { catat.push([nama, k, v]); if (Array.isArray(rows)) rows = rows.filter((r) => r[k] === v); return q; },
      in(k, v) { rows = rows.filter((r) => v.includes(r[k])); return q; },
      gte(k, v) { rows = rows.filter((r) => r[k] >= v); return q; },
      lt(k, v) { rows = rows.filter((r) => r[k] < v); return q; },
      maybeSingle() { return q; },
      then(ok, no) { return Promise.resolve(galat === nama ? { data: null, error: { message: "rahasia dalam" } } : { data: rows, error: null }).then(ok, no); },
    };
    return q;
  } };
}
async function panggil({ method = "GET", auth = `Bearer ${TOKEN}`, query = { period: "2026-11" }, galat, sidik = createHash("sha256").update(TOKEN).digest("hex") } = {}) {
  process.env.AUDIT_BACA_SIDIK = sidik;
  let dibuka = 0;
  const db = tiruan(isi(), galat);
  const res = { kode: 0, isi: null, kepala: {}, setHeader(k, v) { this.kepala[k] = v; }, status(k) { this.kode = k; return this; }, json(b) { this.isi = b; return this; } };
  const asli = console.error; console.error = () => {};
  try { await buatHandler(() => { dibuka++; return db; })({ method, headers: { authorization: auth }, query }, res); } finally { console.error = asli; }
  return { ...res, dibuka, catat: db.catat };
}

test("tanpa token yang benar, database tidak disentuh", async () => {
  for (const auth of [undefined, "", "Bearer pendek", `Bearer ${"x".repeat(64)}`, TOKEN]) {
    const r = await panggil({ auth: auth ?? "" });
    assert.deepEqual([r.kode, r.dibuka], [401, 0]);
  }
  const pendek = await panggil({ auth: "Bearer pendek", sidik: createHash("sha256").update("pendek").digest("hex") });
  assert.deepEqual([pendek.kode, pendek.dibuka], [401, 0]);
  for (const sidik of ["", "salah-bentuk"]) assert.deepEqual((({ kode, dibuka }) => [kode, dibuka])(await panggil({ sidik })), [503, 0]);
  assert.deepEqual((({ kode, dibuka }) => [kode, dibuka])(await panggil({ method: "POST" })), [405, 0]);
});

test("periode yang salah ditolak", async () => {
  for (const period of ["2026-13", "2026", "", ["2026-11", "2026-12"], ["2026-11"]]) assert.equal((await panggil({ query: { period } })).kode, 400, String(period));
});

test("jawaban benar, tanpa nama orang, dan tidak disimpan perantara", async () => {
  const r = await panggil();
  assert.equal(r.kode, 200);
  assert.equal(r.kepala["Cache-Control"], "no-store");
  assert.equal(r.isi.jumlah_baris, 3);
  assert.equal(cari(r.isi.data, "Solo").skor_total, 95.5);
  assert.ok(!JSON.stringify(r.isi).includes("Nama Orang"));
  for (const t of ["audit_generic", "audit_keuangan"]) assert.ok(r.catat.some(([n, k, v]) => n === t && k === "period" && v === "2026-11"), t);
});

test("galat database jadi 502 tanpa rinciannya", async () => {
  for (const galat of ["branches", "audit_generic", "audit_keuangan", "audit_schedule", "settings_keuangan"]) {
    const r = await panggil({ galat });
    assert.equal(r.kode, 502, galat);
    assert.ok(!JSON.stringify(r.isi).includes("rahasia"));
  }
});
