// KLA Radar | Metodologi awal, tidak mengubah skor/KPI historis.
import { getCatsForRecord, listFailedItems, calcWeightedFromRecord } from "./sopConfig";
import { kesehatanStatusInfo, laptopStatusInfo, serviceStatusInfo } from "./stokConfig";
export const VERSION = "4.0.1-pilot";
export const AREAS = [
  { id:"inventory", label:"Persediaan", focus:"Uji verifikasi SN/SKU, penerimaan, pengeluaran dan rekonsiliasi fisik–sistem." },
  { id:"finance", label:"Keuangan", focus:"Uji rekonsiliasi kas dan bukti transaksi; klarifikasi saldo minus." },
  { id:"operations", label:"Operasional", focus:"Uji penerapan SOP dan konsistensi kontrol operasional." },
  { id:"assets", label:"Aset & keamanan", focus:"Uji kondisi, ketersediaan dan fungsi fasilitas, terutama perangkat keamanan." },
  { id:"display", label:"Display", focus:"Uji umur pajang, rotasi dan kondisi barang display." },
  { id:"service", label:"Service", focus:"Uji pencatatan unit service, identitas dan tindak lanjut." },
  { id:"team", label:"Tim & koordinasi", focus:"Validasi koordinasi, pembagian tugas dan praktik kerja melalui bukti yang relevan." },
];
export const LIKELIHOOD = ["", "Rendah — kejadian jarang dengan dasar bukti", "Sedang — mungkin terjadi", "Tinggi — sering/berulang atau paparan kuat"];
export const IMPACT = ["", "Kecil — dampak terbatas", "Sedang — gangguan/kerugian material terbatas", "Besar — dampak signifikan terhadap aset, keuangan, keselamatan atau operasi"];
export const CONTROLS = ["Belum diuji", "Memadai (berdasarkan pengujian)", "Sebagian efektif", "Tidak efektif"];
export const numeric = v => v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v)) ? Number(v) : null;
export const pct = v => v == null ? "—" : `${(v*100).toLocaleString("id-ID",{maximumFractionDigits:1})}%`;
export const money = v => v == null ? "—" : `Rp${v.toLocaleString("id-ID")}`;
export function dateOf(r) { return r?.data?.audit_date || r?.audit_date || r?.tanggal || r?.data?.tanggal || ""; }
export function dateValid(v) { return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v; }
export function localDate() { return new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()); }
export function cutoffFor(period, today=localDate()) { const [y,m]=period.split("-").map(Number); const last=`${period}-${String(new Date(Date.UTC(y,m,0)).getUTCDate()).padStart(2,"0")}`; return last<today?last:today; }
export function daysSince(date, cutoff) { return dateValid(date)&&dateValid(cutoff)&&date<=cutoff ? Math.floor((Date.parse(cutoff)-Date.parse(date))/86400000):null; }
export function isObserved(r,cutoff) { if(!r || !/^\d{4}-\d{2}$/.test(r.period||"") || r.period>cutoff.slice(0,7) || r.tidak_visit || r.data?.tidak_visit) return false; if(r.status && r.status!=="submitted") return false; const d=dateOf(r); return !d || (dateValid(d)&&d<=cutoff); }
const order=(a,b)=>String(b.period||"").localeCompare(String(a.period||""))||dateOf(b).localeCompare(dateOf(a))||String(b.created_at||"").localeCompare(String(a.created_at||""))||String(b.id).localeCompare(String(a.id));
export function byPeriod(records,cutoff) { const map=new Map(); [...records].filter(r=>isObserved(r,cutoff)).sort(order).forEach(r=>{if(!map.has(r.period))map.set(r.period,r);}); return [...map.values()]; }
export function sopEvidence(r) {
  const d=r?.data; if(!d?.checks || !d.cats) return {score:null,failed:[],complete:false,mismatch:null};
  const cats=getCatsForRecord(d); const keys=cats.flatMap(c=>c.items.map((_,i)=>`${c.id}_${i}`));
  const complete=keys.every(k=>typeof d.checks[k]==="boolean");
  const failed=listFailedItems(d).filter(f=>d.checks[f.key]===false);
  const m=cats.flatMap(c=>c.items.map((text,i)=>({text,key:`${c.id}_${i}`}))).find(f=>/mismatch barang vs sistem/i.test(f.text));
  const val=m?d.checks[m.key]:null;
  const calculated=complete && cats.every(c=>numeric(d.cats[c.id]?.score)!=null)?calcWeightedFromRecord(d):null;
  const score=Number.isFinite(calculated)&&calculated>=0&&calculated<=100?calculated:null;
  return {score,failed,complete,mismatch:typeof val==="boolean"?!val:null};
}
export function mismatchStreak(sopHistory) { let n=0; for(const r of sopHistory){if(sopEvidence(r).mismatch!==true)break;n++;} return n; }
export function balanceOf(r) { if(!r)return null; if(r.sisa_saldo!==null && r.sisa_saldo!==undefined && r.sisa_saldo!=="")return numeric(r.sisa_saldo); const fields=[r.saldo_sebelumnya,r.saldo_masuk,r.pengeluaran].map(numeric); return fields.every(v=>v!=null)?fields[0]+fields[1]-fields[2]:null; }
export function serviceEvidence(r) {
  const d=r?.data||{}; const parts=[]; const add=(label,ratio,total,fn)=>{const n=numeric(ratio),t=numeric(total);if(n!=null&&n>=0&&t!=null&&t>0)parts.push(`${label} ${pct(n)} (${fn(n).lbl})`);};
  if(d.ratio_laptop!=null||d.ratio_aksesoris!=null){add("Laptop",d.ratio_laptop,d.total_unit_laptop,laptopStatusInfo);add("Aksesoris",d.ratio_aksesoris,d.total_unit_aksesoris,serviceStatusInfo);return {text:parts.join(" · ")||"Rasio belum dapat dihitung",complete:parts.length===2,valid:parts.length>0};}
  add("Gabungan (format lama)",d.ratio,d.total_unit_cabang,serviceStatusInfo);return {text:parts.join(" · ")||"Rasio belum dapat dihitung",complete:parts.length===1,valid:parts.length>0};
}
export function scoreRisk(l,i){const a=Number(l),b=Number(i); return [1,2,3].includes(a)&&[1,2,3].includes(b)?a*b:null;}
export function riskLevel(score){return score==null?"Belum dinilai":score>=6?"Tinggi":score>=3?"Sedang":"Rendah";}
export function blankAssessment(){return {likelihood:"",impact:"",control:"Belum diuji",risk:"",basis:"",focus:"",confirmed:false};}
export function canConfirm(a,area){return scoreRisk(a?.likelihood,a?.impact)!=null && !!a?.risk?.trim() && !!a?.basis?.trim() ;}
export function assessmentScore(a,area){return a?.confirmed && canConfirm(a,area)?scoreRisk(a.likelihood,a.impact):null;}
export function branchSummary(row,drafts={}){const scores=row.areas.map(area=>assessmentScore(drafts[area.id],area)).filter(v=>v!=null); return {count:scores.length,score:scores.length?Math.max(...scores):null,level:riskLevel(scores.length?Math.max(...scores):null),complete:scores.length===row.areas.length};}
export function sortPriority(rows,drafts){return [...rows].sort((a,b)=>{const x=branchSummary(a,drafts[a.id]),y=branchSummary(b,drafts[b.id]); const rank=(s,r)=>s.score>=6?0:s.score>=3?1:!s.complete&&r.hasSignals?2:!s.complete?3:4;const signals=r=>r.areas.filter(a=>a.evidence.some(e=>e.signal)).length;return rank(x,a)-rank(y,b)||(y.score??0)-(x.score??0)||b.streak-a.streak||signals(b)-signals(a)||(b.days??Infinity)-(a.days??Infinity)||a.name.localeCompare(b.name,"id");});}
const note=(source,r,text,usable=true,signal=false)=>({source,id:r?.id??null,period:r?.period??null,date:dateOf(r)||null,text:r?text:source==="Monitoring Display"?text:"Belum tersedia catatan yang relevan",usable:!!r&&usable,signal:!!r&&signal,newBranch:!!(r?.cabang_baru||r?.data?.cabang_baru)});
export function buildBranchRows(branches,raw,cutoff){return branches.map(b=>{
  const own=key=>(raw[key]||[]).filter(r=>String(r.branch_id)===String(b.id));
  const hist=key=>byPeriod(own(key),cutoff);const latest=key=>hist(key)[0];
  const sopHist=hist("sop"),s=sopHist[0],k=latest("stok_kesehatan"),v=latest("stok_service"),f=latest("finance"),inv=latest("inventaris"),ba=latest("ba"),an=latest("analysis");
  const se=sopEvidence(s),streak=mismatchStreak(sopHist);const kd=k?.data||{},kp=numeric(kd.kesehatan_pct),kt=numeric(kd.temuan_count),kr=numeric(kd.untung_rugi); const bal=balanceOf(f);
  const stock=[...(Array.isArray(ba?.stock_opname_kat1)?ba.stock_opname_kat1:[]),...(Array.isArray(ba?.stock_opname_kat2)?ba.stock_opname_kat2:[])];const counted=stock.filter(r=>["Lengkap","Selisih"].includes(r?.status)),diff=counted.filter(r=>r.status==="Selisih").length;
  const entries=Object.entries(inv?.data?.categories||{}).filter(([,r])=>["Berfungsi","Rusak","Tidak ada"].includes(r?.status));const broken=entries.filter(([,r])=>r.status==="Rusak").map(([key])=>key.replace("|"," — "));const absent=entries.filter(([,r])=>r.status==="Tidak ada").map(([key])=>key.replace("|"," — "));
  const sv=serviceEvidence(v); const sopGroup=ids=>se.failed.filter(t=>ids.includes(t.catId)).map(t=>t.text);
  const ops=se.failed.filter(t=>!['display_laptop','display_aksesoris','display','aksesori','service','gudang','kasir'].includes(t.catId)).map(t=>t.text);
  const invSop=sopGroup(['gudang']);const finSop=sopGroup(['kasir']); const dspSop=sopGroup(['display_laptop','display_aksesoris','display','aksesori']);const svcSop=sopGroup(['service']);
  const findingsText=arr=>arr.length?arr.join("; "):"Tidak ada temuan tercatat pada kelompok ini";
  const area=(id,evidence)=>({...AREAS.find(a=>a.id===id),evidence:evidence.filter(Boolean)});
  const areas=[
    area("inventory",[
      note("Audit SOP",s,se.mismatch==null?"Status mismatch belum diketahui":se.mismatch?`Mismatch tercatat; berulang ${streak} periode audit berturut-turut (satu audit terbaru per periode).`:"Mismatch tidak tercatat pada audit terbaru",se.mismatch!=null,se.mismatch===true),
      s&&invSop.length?note("SOP Gudang",s,findingsText(invSop),true,true):null,
      note("Kesehatan Stok",k,[kp!=null?`Kesehatan ${pct(kp)} (${kesehatanStatusInfo(kp).lbl})`:"Skor belum tersedia",kt!=null?`${kt} temuan barang`:null,kr!=null?`Untung/rugi tercatat ${money(kr)}`:null].filter(Boolean).join(" · "),kp!=null||kt!=null||kr!=null,(kt??0)>0||(kr??0)<0),
      note("Berita Acara / Stock Opname",ba,counted.length?`${diff} dari ${counted.length} baris pemeriksaan berstatus selisih (bukan jumlah unit hilang).`:"Belum ada baris pemeriksaan yang valid",counted.length>0,diff>0)]),
    area("finance",[note("Audit Kas Kecil",f,bal==null?"Saldo belum dapat dihitung":`Sisa saldo ${money(bal)}${bal<0?" · minus, perlu rekonsiliasi; bukan bukti kerugian":""}`,bal!=null,bal<0),s&&finSop.length?note("SOP Kasir",s,findingsText(finSop),true,true):null]),
    area("operations",[note("Audit SOP",s,`${se.score==null?"Skor tidak lengkap":`Skor checklist ${se.score}%`} · ${se.failed.length} item gagal tercatat${se.complete?"":" · checklist tidak lengkap"}${ops.length?` · ${ops.join("; ")}`:""}`,se.complete||se.failed.length>0,se.failed.length>0)]),
    area("assets",[note("Inventaris",inv,entries.length?`${broken.length} ${entries.some(([key])=>key.includes("|"))?"item":"kategori"} rusak${broken.length?`: ${broken.join("; ")}`:""}; ${absent.length} tercatat tidak ada${absent.length?`: ${absent.join("; ")}`:""}. Kebutuhan aset yang tidak tersedia perlu diklarifikasi.`:"Belum ada status aset yang valid",entries.length>0,broken.length>0||absent.some(x=>/APAR|CCTV|Rolling door|Peralatan Keamanan/i.test(x)))]),
    area("display",[note("SOP Display",s,dspSop.length?findingsText(dspSop):se.complete?"Tidak ada temuan checklist display":"Checklist display belum lengkap",se.complete||dspSop.length>0,dspSop.length>0),note("Monitoring Display",null,"Data umur pajang dan skor Monitoring Display belum tersedia di Risk Assessment",false)]),
    area("service",[note("Service Ratio",v,sv.text,sv.valid,sv.valid&&/Perlu Perhatian|Monitoring/.test(sv.text)),s&&svcSop.length?note("SOP Service",s,findingsText(svcSop),true,true):null]),
    area("team",[note("Analisis Toko",an,an?.confirmed===true||an?.confirmed==="true"?"Catatan analisis telah dikonfirmasi; tinjau substansi pada Analisis Toko sebelum menilai risiko.":"Analisis belum dikonfirmasi / belum tersedia",false),note("SOP Pelayanan",s,findingsText(sopGroup(['pelayanan'])),se.complete||sopGroup(['pelayanan']).length>0,sopGroup(['pelayanan']).length>0)])
  ];
  // SOP/BA bertanggal adalah PROKSI kunjungan, bukan jadwal atau tanggal sinkronisasi stok.
  const dates=[...hist("sop"),...hist("ba")].map(dateOf).filter(dateValid).sort().reverse();const lastVisit=dates[0]||null;
  return {id:String(b.id),name:b.name,lastVisit,days:daysSince(lastVisit,cutoff),areas,streak,hasSignals:areas.some(a=>a.evidence.some(e=>e.signal)),observedThisPeriod:lastVisit?.slice(0,7)===cutoff.slice(0,7)};
});}
export function csvCell(v){let s=String(v??"");if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
export function assessmentCsv(rows,drafts,period,cutoff){const header=["Periode","Batas data","Cabang","Kunjungan terindikasi terakhir","Area","Risiko","Kemungkinan","Dampak","Skor dikonfirmasi","Kategori","Kontrol","Status","Dasar penilaian","Fokus visit","Sumber data (tanggal/periode)"];const lines=[header];rows.forEach(r=>r.areas.forEach(area=>{const a=drafts[r.id]?.[area.id]||blankAssessment();const sc=assessmentScore(a,area);lines.push([period,cutoff,r.name,r.lastVisit,area.label,a.risk,a.likelihood,a.impact,sc,riskLevel(sc),a.control,sc!=null?"Dikonfirmasi": "Belum dinilai",a.basis,a.focus||area.focus,area.evidence.map(e=>`${e.source} [${e.date||e.period||"tanpa data"}; ID ${e.id??"—"}] ${e.text}`).join(" | ")]);}));return "\uFEFF"+lines.map(l=>l.map(csvCell).join(",")).join("\r\n");}
