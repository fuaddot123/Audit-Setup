import { supabase } from "./supabaseClient";
import { sortBranches } from "./branchOrder";
const ISO_START = "2026-08";
async function fetchAll(name,query){const out=[];const page=500;for(let start=0; ;start+=page){const {data,error}=await query().order("id",{ascending:true}).range(start,start+page-1);if(error)throw new Error(`${name}: ${error.message}`);if(!Array.isArray(data))throw new Error(`${name}: respons data tidak valid`);out.push(...data);if(data.length<page)return out;}}
export async function readRiskData(profile,period){
  const isolate=profile.role==="auditor";
  const restrict=(q,personal=false)=>isolate?(personal?q.eq("submitted_by",profile.id):q.or(`period.lt.${ISO_START},submitted_by.eq.${profile.id}`)):q;
  const generic=(mod)=>()=>restrict(supabase.from("audit_generic").select("id,branch_id,period,created_at,status,data").eq("module",mod).lte("period",period));
  // Jangan memuat jawaban wawancara, identitas narasumber atau narasi pribadi.
  const analysis=()=>restrict(supabase.from("audit_generic").select("id,branch_id,period,created_at,status,tanggal:data->>tanggal,confirmed:data->>dikonfirmasi").eq("module","analisis_toko").lte("period",period),true);
  const [branches,sop,stok_kesehatan,stok_service,inventaris,finance,ba,analisis]=await Promise.all([
    fetchAll("Master cabang",()=>supabase.from("branches").select("id,name")),
    ...["sop","stok_kesehatan","stok_service","inventaris"].map(m=>fetchAll(m,generic(m))),
    fetchAll("Audit kas kecil",()=>restrict(supabase.from("audit_keuangan").select("id,branch_id,period,created_at,audit_date,tidak_visit,cabang_baru,saldo_sebelumnya,saldo_masuk,pengeluaran,sisa_saldo").lte("period",period))),
    fetchAll("Berita Acara",()=>restrict(supabase.from("berita_acara").select("id,branch_id,period,created_at,audit_date,tidak_visit,cabang_baru,stock_opname_kat1,stock_opname_kat2").lte("period",period))),
    fetchAll("Analisis Toko",analysis),
  ]);
  return {branches:sortBranches(branches),raw:{sop,stok_kesehatan,stok_service,inventaris,finance,ba,analysis:analisis}};
}
