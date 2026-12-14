import { useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabaseClient";
import { sortBranches } from "../lib/branchOrder";
import { periodeLabel } from "../lib/sopConfig";
import { AREAS, VERSION, LIKELIHOOD, IMPACT, CONTROLS, localDate, cutoffFor, buildBranchRows, blankAssessment, scoreRisk, riskLevel, canConfirm, assessmentScore, branchSummary, sortPriority, assessmentCsv } from "../lib/riskConfig";

const ISO_START = "2026-08";
const TABS = [["overview","Overview"],["mapping","Risk Mapping"],["detail","Detail Assessment"],["priority","Audit Priority"]];
const box={background:"var(--surface)",border:"1px solid var(--border)",borderRadius:14,padding:18,minWidth:0};
const muted={fontSize:12,color:"var(--text-secondary)",lineHeight:1.6};
const tableCell={padding:"12px 10px",borderBottom:"1px solid var(--border)",verticalAlign:"top",textAlign:"left",fontSize:12};
const th={...tableCell,background:"var(--surface-alt)",fontWeight:600,whiteSpace:"nowrap"};
const flex={display:"flex",flexWrap:"wrap",gap:10,alignItems:"center"};
const label={fontSize:12,fontWeight:600,display:"block",marginBottom:6};
const inputStyle={fontFamily:"inherit",fontSize:13};
const cls={"Tinggi":["var(--danger-bg)","var(--danger-text)"],"Sedang":["var(--warning-bg)","var(--warning-text)"],"Rendah":["var(--success-bg)","var(--success-text)"],"Belum dinilai":["var(--neutral-bg)","var(--neutral-text)"]};
function Badge({level,children}){const [bg,color]=cls[level]||cls["Belum dinilai"];return <span style={{display:"inline-block",padding:"5px 9px",background:bg,color,borderRadius:8,fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{children||level}</span>;}
function Card({title,value,hint,color}){return <div style={box}><div style={muted}>{title}</div><div className="display" style={{fontSize:29,fontWeight:600,color:color||"var(--text-primary)",margin:"5px 0"}}>{value}</div><div style={muted}>{hint}</div></div>;}
function Section({title,children,sub}){return <section style={box}><h3 style={{fontSize:15,margin:"0 0 6px"}}>{title}</h3>{sub&&<div style={{...muted,marginBottom:12}}>{sub}</div>}{children}</section>;}
function Table({headers,children}){return <div style={{overflowX:"auto",minWidth:0}}><table style={{width:"100%",borderCollapse:"collapse"}}><thead><tr>{headers.map(h=><th key={h} style={th}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;}
async function fetchAll(name,query){const out=[];const page=500;for(let start=0; ;start+=page){const {data,error}=await query().order("id",{ascending:true}).range(start,start+page-1);if(error)throw new Error(`${name}: ${error.message}`);if(!Array.isArray(data))throw new Error(`${name}: respons data tidak valid`);out.push(...data);if(data.length<page)return out;}}
async function readRiskData(profile,period){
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
function downloadCsv(text,period){const blob=new Blob([text],{type:"text/csv;charset=utf-8;"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download=`KLA Risk Mapping ${period}.csv`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function Evidence({area}){return <div style={{display:"grid",gap:8}}>{area.evidence.map((e,i)=><div key={i} style={{padding:10,background:"var(--surface-alt)",borderRadius:8,border:"1px solid var(--border)"}}><div style={{...flex,justifyContent:"space-between"}}><strong style={{fontSize:12}}>{e.source}</strong><span style={muted}>{e.date||e.period||"Tidak tersedia"}{e.newBranch?" · cabang baru":""}</span></div><div style={{fontSize:13,lineHeight:1.6,marginTop:4,overflowWrap:"anywhere"}}>{e.id==null?"":e.signal?"Perhatian: ":""}{e.text}</div>{!e.usable&&<div style={{...muted,marginTop:4}}>Belum cukup sebagai dasar penilaian otomatis.</div>}</div>)}</div>;}
function AssessmentEditor({row,area,a,change,canEdit}){
  const proposed=scoreRisk(a.likelihood,a.impact),confirmed=assessmentScore(a,area);
  const field=(title,key,placeholder)=><label style={{display:"block",minWidth:0}}><span style={label}>{title}</span><textarea className="input" style={{...inputStyle,minHeight:80,resize:"vertical"}} value={a[key]} disabled={!canEdit} placeholder={placeholder} onChange={e=>change({[key]:e.target.value})}/></label>;
  return <div style={{display:"grid",gap:14}}>
    <Section title={`Bukti tersedia — ${area.label}`} sub="Sumber dapat berasal dari periode yang berbeda. Indikator ini bukan hasil penilaian risiko."><Evidence area={area}/></Section>
    <Section title="Penilaian profesional auditor" sub="Nilai kemungkinan dan dampak dengan mempertimbangkan kontrol yang ada; dokumentasikan keterbatasan bukti. Status kontrol tidak otomatis mengurangi skor.">
      <div style={{display:"grid",gap:12}}>
        {field("Risiko yang dinilai","risk","Apa yang berpotensi terjadi dan berdampak pada perusahaan?")}
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12}}>
          {[["Kemungkinan","likelihood",LIKELIHOOD],["Dampak","impact",IMPACT]].map(([title,key,options])=><label key={key}><span style={label}>{title}</span><select className="input" style={inputStyle} value={a[key]} disabled={!canEdit} onChange={e=>change({[key]:e.target.value})}>{options.map((t,i)=><option key={i} value={i||""}>{i?`${i} · ${t}`:"Belum dinilai"}</option>)}</select></label>)}
          <label><span style={label}>Efektivitas pengendalian</span><select className="input" style={inputStyle} value={a.control} disabled={!canEdit} onChange={e=>change({control:e.target.value})}>{CONTROLS.map(c=><option key={c}>{c}</option>)}</select></label>
        </div>
        {field("Dasar penilaian & batas bukti (wajib)","basis","Cantumkan bukti relevan, periode, alasan kemungkinan/dampak, dan hasil pengujian bila ada. Jangan masukkan identitas narasumber.")}
        {field("Fokus pemeriksaan berikutnya (opsional)","focus",area.focus)}
        <div style={{...flex,justifyContent:"space-between",padding:12,border:"1px solid var(--border)",borderRadius:10}}><div><div style={muted}>Skor usulan · kemungkinan × dampak</div><div style={{...flex,marginTop:5}}><strong className="mono" style={{fontSize:21}}>{proposed??"—"}/9</strong><Badge level={riskLevel(proposed)}/></div><div style={muted}>{confirmed!=null?"Dikonfirmasi auditor dalam sesi ini":"Belum dikonfirmasi"}</div></div><button className="btn" disabled={!canEdit||!canConfirm(a,area)||a.confirmed} onClick={()=>change({confirmed:true},true)}>{a.confirmed?"Dikonfirmasi":"Konfirmasi penilaian"}</button></div>
        {canEdit&&a.confirmed&&<button className="btn-ghost" onClick={()=>change({confirmed:false},true)}>Batalkan konfirmasi</button>}
      </div>
    </Section>
  </div>;
}
export default function RiskAssessment({profile,onSelect}){
  const [period,setPeriod]=useState(()=>localDate().slice(0,7));
  const [tab,setTab]=useState("overview"),[data,setData]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(true),[reload,setReload]=useState(0);
  const [selected,setSelected]=useState(""),[areaId,setAreaId]=useState(AREAS[0].id),[drafts,setDrafts]=useState({}),[search,setSearch]=useState("");
  const actualRole=profile?.roleAsli||profile?.role;
  const allowed=["auditor","super_admin"].includes(actualRole)&&["auditor","super_admin"].includes(profile?.role);
  const canEdit=allowed&&!profile?.liatSebagai;
  const cutoff=cutoffFor(period);
  useEffect(()=>{let cancelled=false;setData(null);setDrafts({});setSelected("");setError(null);setLoading(true);
    if(!allowed||!profile?.id){setLoading(false);return ()=>{cancelled=true;};}
    readRiskData(profile,period).then(d=>{if(!cancelled){setData(d);setSelected(d.branches[0]?String(d.branches[0].id):"");}}).catch(e=>{if(!cancelled)setError(e.message);}).finally(()=>{if(!cancelled)setLoading(false);});
    return ()=>{cancelled=true;};
  },[profile?.id,profile?.role,actualRole,!!profile?.liatSebagai,period,reload,allowed]);
  const rows=useMemo(()=>data?buildBranchRows(data.branches,data.raw,cutoff):[],[data,cutoff]);
  const picked=rows.find(r=>r.id===selected),area=picked?.areas.find(a=>a.id===areaId);
  const hasDrafts=Object.keys(drafts).length>0;
  useEffect(()=>{if(!hasDrafts)return;const guard=e=>{e.preventDefault();e.returnValue="";};window.addEventListener("beforeunload",guard);return ()=>window.removeEventListener("beforeunload",guard);},[hasDrafts]);
  const a=drafts[selected]?.[areaId]||blankAssessment();
  function change(patch,keep=false){if(!canEdit||!picked||!area)return;setDrafts(old=>{const prev=old[selected]?.[areaId]||blankAssessment();const next={...prev,...patch,...(keep?{}:{confirmed:false})};if(next.confirmed&&!canConfirm(next,area))next.confirmed=false;return {...old,[selected]:{...old[selected],[areaId]:next}};});}
  function discardOK(){return !hasDrafts||window.confirm("Penilaian sesi ini akan hilang. Export CSV dahulu jika diperlukan. Lanjut?");}
  function changePeriod(p){if(/^\d{4}-\d{2}$/.test(p)&&p<=localDate().slice(0,7)&&p!==period&&discardOK())setPeriod(p);}
  function openDetail(r,id=AREAS[0].id){setSelected(r.id);setAreaId(id);setTab("detail");}
  const stats=rows.map(r=>branchSummary(r,drafts[r.id]));const signals=rows.filter(r=>r.hasSignals).length;const confirmed=stats.filter(s=>s.count>0).length;
  const shown=rows.filter(r=>r.name.toLowerCase().includes(search.trim().toLowerCase()));
  const priority=sortPriority(rows,drafts).filter(r=>r.name.toLowerCase().includes(search.trim().toLowerCase()));
  const dateText=r=>r.lastVisit?`${r.lastVisit} · ${r.days} hari` : "Belum diketahui";
  const scope=profile?.role==="auditor"?"Data sendiri sejak Agustus 2026; riwayat sebelumnya mengikuti akses existing.":"Data lintas auditor sesuai izin database.";
  return <main style={{flex:1,minWidth:0,background:"var(--bg-page)",color:"var(--text-primary)",minHeight:"100vh"}}>
    <header style={{background:"var(--surface)",padding:"21px 28px",borderBottom:"1px solid var(--border)"}}><div style={{...flex,justifyContent:"space-between"}}><div><div style={{fontSize:10,letterSpacing:1.5,color:"var(--gold)",fontWeight:700}}>INTERNAL AUDIT · V4-01</div><h1 className="display" style={{margin:"5px 0",fontSize:26}}>Risk Assessment</h1><div style={muted}>Pemetaan awal risiko & prioritas pemeriksaan · {VERSION}</div></div>{allowed&&<div style={flex}><input type="month" className="input" aria-label="Periode penilaian" style={{width:160}} value={period} max={localDate().slice(0,7)} onChange={e=>changePeriod(e.target.value)}/><button className="btn-ghost" disabled={loading} onClick={()=>discardOK()&&setReload(n=>n+1)}>Muat ulang data</button><button className="btn" disabled={loading||!data} onClick={()=>downloadCsv(assessmentCsv(rows,drafts,period,cutoff),period)}>Export CSV</button></div>}</div></header>
    {!allowed?<div style={{padding:24}}>Akses modul dibatasi untuk Auditor dan Super Admin.</div>:<div style={{padding:24,display:"grid",gap:16}}>
      <div style={{...box,padding:12,borderLeft:"3px solid var(--gold)",...muted}}><strong style={{color:"var(--text-primary)"}}>Pilot · tanpa perubahan database.</strong> Bukti audit aktual dibaca sampai {cutoff} ({periodeLabel(period)}). {scope} Penilaian hanya tersimpan dalam sesi halaman ini; export CSV sebelum keluar, mengganti periode atau akun. {canEdit?"":"Mode lihat saja: penilaian dikunci."} Indikator Risk Level lama pada Dashboard Audit adalah turunan skor, bukan Risk Assessment ini.</div>
      <nav style={flex}>{TABS.map(([id,title])=><button className={tab===id?"btn":"btn-ghost"} key={id} onClick={()=>setTab(id)}>{title}</button>)}</nav>
      {loading?<Section title="Memuat data audit…" sub="Membaca master cabang dan riwayat yang dapat diakses."/>:error?<div role="alert" style={{...box,color:"var(--danger-text)"}}>Gagal memuat data: {error}. Tidak ada pemetaan yang dihitung dari data gagal. <button className="btn-ghost" onClick={()=>setReload(n=>n+1)}>Coba lagi</button></div>:!rows.length?<Section title="Belum ada cabang" sub="Periksa akses master cabang."/>:<>
        {tab==="overview"&&<>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:12}}><Card title="Master cabang" value={rows.length} hint="Dinamis dari tabel branches"/><Card title="Visit terindikasi periode ini" value={`${rows.filter(r=>r.observedThisPeriod).length}/${rows.length}`} hint="Tanggal SOP / Berita Acara; bukan bukti visit independen"/><Card title="Ada sinyal perhatian" value={signals} hint="Berdasarkan data audit, bukan level risiko" color="var(--warning-text)"/><Card title="Sudah dinilai ≥1 area" value={confirmed} hint={`${stats.filter(s=>s.complete).length} cabang dinilai lengkap`}/></div>
          <Section title="Pemetaan risiko sementara" sub="Level tertinggi area yang sudah dikonfirmasi. Cabang parsial belum memiliki kesimpulan risiko keseluruhan."><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(135px,1fr))",gap:12}}>{["Tinggi","Sedang","Rendah","Belum dinilai"].map(l=><div key={l} style={{padding:12,background:"var(--surface-alt)",borderRadius:10}}><Badge level={l}/><div className="display" style={{fontSize:26,marginTop:7}}>{stats.filter(s=>s.level===l).length}</div></div>)}</div></Section>
          <Section title="Sinyal lintas cabang" sub="Jumlah cabang dengan minimal satu sinyal pada sumber terakhir masing-masing area. Bukan frekuensi kejadian atau penilaian final."><Table headers={["Area","Cabang ada sinyal","Cabang ada data relevan"]}>{AREAS.map(a0=><tr key={a0.id}><td style={tableCell}>{a0.label}</td><td style={tableCell}>{rows.filter(r=>r.areas.find(x=>x.id===a0.id)?.evidence.some(e=>e.signal)).length}</td><td style={tableCell}>{rows.filter(r=>r.areas.find(x=>x.id===a0.id)?.evidence.some(e=>e.usable)).length}/{rows.length}</td></tr>)}</Table></Section>
          <Section title="Metode penilaian awal" sub="Matriks 3 × 3 (usulan pilot). Tidak ada konversi langsung skor SOP menjadi tingkat risiko."><Table headers={["Kemungkinan / dampak","Kecil (1)","Sedang (2)","Besar (3)"]}>{[1,2,3].map(l=><tr key={l}><td style={tableCell}>{["","Rendah","Sedang","Tinggi"][l]} ({l})</td>{[1,2,3].map(i=><td key={i} style={tableCell}><Badge level={riskLevel(l*i)}>{l*i} · {riskLevel(l*i)}</Badge></td>)}</tr>)}</Table></Section>
        </>}
        {(tab==="mapping"||tab==="priority")&&<div style={flex}><input className="input" aria-label="Cari cabang" style={{maxWidth:300,fontFamily:"inherit"}} placeholder="Cari cabang…" value={search} onChange={e=>setSearch(e.target.value)}/><span style={muted}>{shown.length} dari {rows.length} cabang</span></div>}
        {tab==="mapping"&&<Section title="Risk Mapping" sub="Klik sel untuk menilai area. Tanda • menunjukkan sinyal perhatian dari sumber, bukan risiko terkonfirmasi."><Table headers={["Cabang","Audit terakhir (indikasi)",...AREAS.map(a0=>a0.label),"Ringkasan sementara"]}>{shown.map(r=>{const sum=branchSummary(r,drafts[r.id]);return <tr key={r.id}><td style={tableCell}><button className="btn-ghost" onClick={()=>openDetail(r)}>{r.name}</button></td><td style={tableCell}>{dateText(r)}</td>{r.areas.map(ar=>{const sc=assessmentScore(drafts[r.id]?.[ar.id],ar);return <td key={ar.id} style={tableCell}><button onClick={()=>openDetail(r,ar.id)} style={{background:"none",border:0,padding:0,cursor:"pointer"}} aria-label={`Nilai ${r.name}, ${ar.label}`}><Badge level={riskLevel(sc)}>{sc==null?"—":`${sc} · ${riskLevel(sc)}`}</Badge>{ar.evidence.some(e=>e.signal)&&<span style={{color:"var(--warning-text)",marginLeft:4}}>•</span>}</button></td>;})}<td style={tableCell}><Badge level={sum.level}/><div style={muted}>{sum.count}/{AREAS.length} area · {sum.complete?"lengkap":"parsial"}</div></td></tr>;})}</Table></Section>}
        {tab==="detail"&&picked&&area&&<>
          <div style={{...box,...flex,justifyContent:"space-between"}}><div><div style={muted}>Cabang</div><select className="input" style={{...inputStyle,minWidth:210}} value={selected} onChange={e=>setSelected(e.target.value)}>{rows.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></div><div style={muted}>Audit terakhir (indikasi): {dateText(picked)}</div><div><Badge level={branchSummary(picked,drafts[picked.id]).level}/><div style={muted}>{branchSummary(picked,drafts[picked.id]).count}/{AREAS.length} area dinilai</div></div></div>
          <div style={flex}>{AREAS.map(ar=><button key={ar.id} className={ar.id===areaId?"btn":"btn-ghost"} onClick={()=>setAreaId(ar.id)}>{ar.label}{assessmentScore(drafts[picked.id]?.[ar.id],ar)!=null?" ✓":""}</button>)}</div>
          <AssessmentEditor row={picked} area={area} a={a} change={change} canEdit={canEdit}/>
          <div style={muted}>Untuk substansi Analisis Toko dan bukti wawancara, buka modul asal. Tidak ada jawaban mentah wawancara yang dimuat di Risk Assessment.</div>
        </>}
        {tab==="priority"&&<Section title="Audit Priority — rekomendasi awal" sub="Urutan: risiko tinggi dan sedang terkonfirmasi, kebutuhan assessment dengan sinyal, kebutuhan assessment lain, lalu risiko rendah lengkap. Dalam kelompok: skor, pengulangan mismatch, jumlah area bersinyal, dan umur audit. Data yang belum dinilai tidak dianggap aman. Target visit minimal 8 cabang/bulan; keputusan akhir tetap auditor."><Table headers={["Urutan","Cabang","Dasar prioritas","Audit terakhir (indikasi)","Fokus pemeriksaan"]}>{priority.map((r,i)=>{const sum=branchSummary(r,drafts[r.id]);const ranked=r.areas.map(ar=>({ar,sc:assessmentScore(drafts[r.id]?.[ar.id],ar)})).filter(x=>x.sc!=null).sort((x,y)=>y.sc-x.sc);const top=ranked[0]?.ar;const indicated=r.areas.filter(ar=>ar.evidence.some(e=>e.signal));return <tr key={r.id}><td style={tableCell}>{i+1}</td><td style={tableCell}><button className="btn-ghost" onClick={()=>openDetail(r,top?.id||indicated[0]?.id||AREAS[0].id)}>{r.name}</button></td><td style={tableCell}><Badge level={sum.level}/><div style={muted}>{sum.count}/{AREAS.length} area dinilai{!sum.complete?" · perlu assessment":""}</div>{indicated.length>0&&<div style={muted}>Sinyal: {indicated.map(ar=>ar.label).join(", ")}</div>}</td><td style={tableCell}>{dateText(r)}</td><td style={tableCell}>{top?(drafts[r.id]?.[top.id]?.focus||top.focus):indicated.length?`Validasi indikasi ${indicated.map(ar=>ar.label).join(", ")}.`:"Pemetaan kondisi / verifikasi data historis."}</td></tr>;})}</Table><div style={{...muted,marginTop:14}}>Belum membuat jadwal secara otomatis. Salin prioritas setelah penilaian, lalu susun jadwal di Timeline. Untuk menjaga cakupan, pertimbangkan juga cabang yang paling lama belum divisit.</div></Section>}
      </>}
    </div>}
  </main>;
}
