begin;

-- Simpan tanggal tiap periode agar impor baru tidak menulis ulang BA lama.
alter table public.display_unit_periode
  add column if not exists tanggal_pajang date,
  add column if not exists tanggal_awal_sn date,
  add column if not exists tanggal_sumber_nexa date;

update public.display_unit_periode p
set tanggal_pajang = u.tanggal_pajang
from public.display_unit u
where u.id = p.display_unit_id and p.tanggal_pajang is null;

-- Tanggal unit aktif mengikuti periode terbarunya. Riwayat tetap membaca
-- tanggal dari catatan periodenya masing-masing.
create or replace function public.sync_tanggal_display_periode()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if new.tanggal_pajang is not null and not exists (
    select 1 from public.display_unit_periode p
    where p.display_unit_id = new.display_unit_id and p.period > new.period
  ) then
    update public.display_unit u set tanggal_pajang = new.tanggal_pajang
    where u.id = new.display_unit_id and u.tanggal_turun is null
      and u.tanggal_pajang is distinct from new.tanggal_pajang;
  end if;
  return new;
end;
$$;

drop trigger if exists sync_tanggal_display_periode_trg on public.display_unit_periode;
create trigger sync_tanggal_display_periode_trg
after insert or update of tanggal_pajang on public.display_unit_periode
for each row execute function public.sync_tanggal_display_periode();

create or replace view public.v_display_skor_periode as
with kondisi_terakhir as (
  select distinct on (dk.display_unit_id, dk.period)
         dk.display_unit_id, dk.period, dk.audit_date, dk.kondisi_kode,
         dk.skor_saat_audit, dk.batas_hari_saat_audit
  from public.display_kondisi dk
  order by dk.display_unit_id, dk.period, dk.audit_date desc, dk.created_at desc
)
select
  u.branch_id,
  b.name  as nama_cabang,
  k.period,
  count(*)::int as unit_dinilai,
  count(*) filter (
    where (k.audit_date - coalesce(p.tanggal_pajang, u.tanggal_pajang)) <= coalesce(k.batas_hari_saat_audit, sb.maks_hari_pajang, s.maks_hari_pajang)
  )::int as unit_dalam_batas,
  round(100.0 * count(*) filter (
    where (k.audit_date - coalesce(p.tanggal_pajang, u.tanggal_pajang)) <= coalesce(k.batas_hari_saat_audit, sb.maks_hari_pajang, s.maks_hari_pajang)
  ) / count(*), 1) as skor_umur,
  round(avg(coalesce(k.skor_saat_audit, ko.skor))::numeric, 1) as skor_kondisi,
  round((
      s.bobot_umur * (100.0 * count(*) filter (
        where (k.audit_date - coalesce(p.tanggal_pajang, u.tanggal_pajang)) <= coalesce(k.batas_hari_saat_audit, sb.maks_hari_pajang, s.maks_hari_pajang)
      ) / count(*))
    + s.bobot_kondisi * avg(coalesce(k.skor_saat_audit, ko.skor))
  ) / (s.bobot_umur + s.bobot_kondisi), 1) as skor_display
from kondisi_terakhir k
join public.display_unit u  on u.id = k.display_unit_id
left join public.display_unit_periode p on p.display_unit_id = k.display_unit_id and p.period = k.period
join public.branches b      on b.id = u.branch_id
cross join public.display_standar s
left join public.display_standar_brand sb on sb.brand = u.brand
left join public.display_kondisi_opsi ko  on ko.kode  = k.kondisi_kode
where s.id = 1
group by u.branch_id, b.name, k.period, s.bobot_umur, s.bobot_kondisi;

commit;

