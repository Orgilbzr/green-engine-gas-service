"use client";
import {useEffect,useState,useRef,type FormEvent} from "react";
import type {ServiceKind} from "./multi-service-domain.mjs";
type Actor={id:number|null;name:string;role:string};
type Line={id:number;serviceKind:ServiceKind;nameSnapshot:string;priceSnapshot?:number;listPriceSnapshot?:number|null;discountPercent?:number;workStatus:string;details:Record<string,unknown>;workSteps:Record<string,{at:string;by:Actor}>;completedAt:string|null};
type Order={id:number;bookingNo:string;customer:string;phone:string;plate:string;vehicle:string;branch:string;date:string;time:string;status:string;totalPrice?:number;advance?:number;finalPaid?:number;balance?:number;lines:Line[]};
type Capacity={id:number;branch:string;serviceKind:"oil"|"egr";dailyLimit:number};
type Summary={count:number;sales?:number;collected?:number;balance?:number;byKind:{kind:ServiceKind;count:number;pending:number;sales?:number}[]};
type History={bookingNo:string;vehicle:string;date:string;branch:string;productName:string;status:string};
type Data={orders:Order[];capacity:Capacity[];summary:Summary;limited:boolean;page:number;pageCount:number;totalRows:number;role:"admin"|"operator"|"mechanic";history?:History[]};
const branches=["16-ын салбар","Нарны замын салбар","3-р салбар"];
const labels:Record<ServiceKind,string>={lpg:"LPG",oil:"Тос, масло солих",egr:"EGR цэвэрлэгээ"};
const stages:Record<ServiceKind,[string,string][]>={
  lpg:[["programming","Программ уншуулсан"],["installation","Төхөөрөмж суурилуулсан"],["handover","Хүлээлгэн өгсөн"]],
  oil:[["oil_change","Тос, шүүр сольсон"],["inspection","Шалгаж хүлээлгэн өгсөн"]],
  egr:[["disassembly","Задалсан"],["cleaning","Цэвэрлэсэн"],["reassembly","Угсарсан"],["inspection","Оношилж шалгасан"]]
};
const fmt=(v:number)=>new Intl.NumberFormat("mn-MN").format(v)+"₮";
const today=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Ulaanbaatar"}).format(new Date());
const done=(o:Order)=>o.status==="Цуцлагдсан"||o.status==="cancelled";
function DetailsEditor({line,busy,onSave}:{line:Line;busy:boolean;onSave:(details:Record<string,unknown>)=>void}){
  const [details,setDetails]=useState<Record<string,unknown>>(line.details||{});
  const textField=(key:string,label:string)=><label key={key}>{label}<input maxLength={key==="oilName"||key==="oilGrade"?200:2000} value={String(details[key]??"")} onChange={e=>setDetails(x=>({...x,[key]:e.target.value}))}/></label>;
  const numField=(key:string,label:string,step="1")=><label key={key}>{label}<input type="number" min={key==="liters"?"0.01":"0"} max={key==="liters"?"100":"10000000"} step={step} value={String(details[key]??"")} onChange={e=>setDetails(x=>({...x,[key]:e.target.value===""?undefined:Number(e.target.value)}))}/></label>;
  const opts=(key:string,options:string[][])=><div className="fields">{options.map(([id,label])=><label className="multi-service-check" key={id}><input type="checkbox" checked={Array.isArray(details[key])&&(details[key] as unknown[]).includes(id)} onChange={e=>{const existing=Array.isArray(details[key])?details[key] as string[]:[];setDetails(x=>({...x,[key]:e.target.checked?[...existing,id]:existing.filter(v=>v!==id)}));}}/>{label}</label>)}</div>;
  return <form className="fields two" onSubmit={e=>{e.preventDefault();onSave(details);}}>
    {line.serviceKind!=="lpg"&&numField("odometerKm","Гүйлт (км)")}
    {line.serviceKind==="oil"&&<>{textField("oilName","Тосны нэр")}{textField("oilGrade","Зуурамтгай чанар")}{numField("liters","Литр","0.01")}{numField("nextServiceKm","Дараагийн солих гүйлт")}<label>Дараагийн огноо<input type="date" value={String(details.nextServiceDate??"")} onChange={e=>setDetails(x=>({...x,nextServiceDate:e.target.value||undefined}))}/></label>{opts("filters",[["oil","Тосны шүүр"],["air","Агаарын шүүр"],["cabin","Салоны шүүр"],["fuel","Түлшний шүүр"]])}</>}
    {line.serviceKind==="egr"&&<>{opts("components",[["valve","EGR клапан"],["cooler","EGR хөргүүр"],["intake_manifold","Оруулах коллектор"]])}{textField("diagnosis","Анхны онош")}{textField("outcome","Цэвэрлэгээний үр дүн")}</>}
    {textField("note","Тэмдэглэл")}
    <button className="soft" disabled={busy}>Мэдээлэл хадгалах</button>
  </form>;
}
function OrderCard({order,canEdit,busy,run}:{order:Order;canEdit:boolean;busy:boolean;run:(payload:Record<string,unknown>)=>Promise<boolean>}){
  const [expanded,setExpanded]=useState(false);
  const [detailKind,setDetailKind]=useState<ServiceKind|null>(null);
  const [pay,setPay]=useState("");
  const [branch,setBranch]=useState(order.branch);
  const [date,setDate]=useState(order.date);
  const [time,setTime]=useState(order.time);
  const [schedule,setSchedule]=useState(false);
  const inactive=done(order);
  const started=order.lines.some(l=>Object.keys(l.workSteps).length>0);
  return <article className="multi-service-order">
    <button type="button" className="multi-service-order-head" onClick={()=>setExpanded(x=>!x)} aria-expanded={expanded}><span><b>{order.plate} · {order.vehicle}</b><small>{order.bookingNo} · {order.customer} · {order.date} {order.time} · {order.branch}</small></span><span>{order.status} {expanded?"−":"+"}</span></button>
    <div className="multi-service-order-meta">{order.lines.map(l=><span key={l.id} className="status-badge">{labels[l.serviceKind]} · {l.workStatus==="completed"?"Дууссан":l.workStatus==="cancelled"?"Цуцалсан":l.workStatus==="in_progress"?"Хийгдэж байна":"Хүлээгдэж буй"}</span>)}{order.balance!==undefined&&<strong>Үлдэгдэл {fmt(order.balance)}</strong>}</div>
    {expanded&&<div className="fields">
      <p>{order.phone}</p>
      {order.lines.map(line=><div className="multi-service-line" key={line.id}>
        <b>{line.nameSnapshot}{line.priceSnapshot!==undefined?" · "+fmt(line.priceSnapshot):""}</b>{line.priceSnapshot!==undefined&&line.listPriceSnapshot!=null&&(line.discountPercent??0)>0&&<small>Үндсэн үнэ: {fmt(line.listPriceSnapshot)} · Хямдрал {line.discountPercent}% ({fmt(line.listPriceSnapshot-line.priceSnapshot)})</small>}
        {stages[line.serviceKind].map(([step,name])=><label className="multi-service-check" key={step}><input type="checkbox" disabled={!canEdit||busy||inactive} checked={!!line.workSteps[step]} onChange={e=>void run({action:"step",id:order.id,kind:line.serviceKind,step,completed:e.target.checked})}/>{name}{line.workSteps[step]&&<small>{line.workSteps[step].by.name} · {new Date(line.workSteps[step].at).toLocaleString("mn-MN",{timeZone:"Asia/Ulaanbaatar"})}</small>}</label>)}
        {line.details.odometerKm!==undefined&&<small>Гүйлт: {String(line.details.odometerKm)} км</small>}
        {line.details.nextServiceKm!==undefined&&<small>Дараагийн тос солих: {String(line.details.nextServiceKm)} км</small>}
        {typeof line.details.nextServiceDate==="string"&&line.details.nextServiceDate&&<small>Дараагийн огноо: {String(line.details.nextServiceDate)}</small>}
        {canEdit&&!inactive&&<button className="soft" type="button" disabled={busy} onClick={()=>setDetailKind(x=>x===line.serviceKind?null:line.serviceKind)}>Дэлгэрэнгүй мэдээлэл</button>}
        {detailKind===line.serviceKind&&!inactive&&canEdit&&<DetailsEditor key={line.id} line={line} busy={busy} onSave={details=>void run({action:"details",id:order.id,kind:line.serviceKind,details})}/>}
      </div>)}
      {order.totalPrice!==undefined&&<p>Нийт {fmt(order.totalPrice)} · Урьдчилгаа {fmt(order.advance??0)} · Нэмж төлсөн {fmt(order.finalPaid??0)}</p>}
      {canEdit&&!inactive&&<>
        {(order.balance??0)>0&&<form className="fields two" onSubmit={async e=>{e.preventDefault();if(await run({action:"payment",id:order.id,amount:Number(pay)}))setPay("");}}><label>Төлбөр авах<input required type="number" min="1" max={order.balance} step="1" value={pay} onChange={e=>setPay(e.target.value)}/></label><button className="primary" disabled={busy}>Төлбөр бүртгэх</button></form>}
        {!started&&<button className="soft" disabled={busy} onClick={()=>setSchedule(x=>!x)}>Хуваарь өөрчлөх</button>}
        {schedule&&!started&&<form className="fields two" onSubmit={async e=>{e.preventDefault();if(await run({action:"reschedule",id:order.id,branch,date,time}))setSchedule(false);}}><label>Салбар<select value={branch} onChange={e=>setBranch(e.target.value)}>{branches.map(b=><option key={b}>{b}</option>)}</select></label><label>Өдөр<input type="date" required min={today()} value={date} onChange={e=>setDate(e.target.value)}/></label><label>Цаг<input required type="time" value={time} onChange={e=>setTime(e.target.value)}/></label><button className="primary" disabled={busy}>Хадгалах</button></form>}
        {!started&&(order.advance??0)+(order.finalPaid??0)===0&&<button className="cancel" disabled={busy} onClick={()=>{if(window.confirm("Энэ захиалгыг цуцлах уу?"))void run({action:"cancel",id:order.id});}}>Захиалга цуцлах</button>}
      </>}
    </div>}
  </article>;
}
export default function MultiServiceOrdersPanel({mode,branch="",from="",to="",onChange}:{mode:"dashboard"|"schedule"|"admin"|"reports";branch?:string;from?:string;to?:string;onChange?:()=>void}){
  const [data,setData]=useState<Data|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const locked=useRef(false);
  const pendingPayment=useRef<{signature:string;key:string}|null>(null);
  const [plate,setPlate]=useState("");
  const [search,setSearch]=useState("");
  const [filterKind,setFilterKind]=useState<""|ServiceKind>("");
  const [page,setPage]=useState(1);
  const [reportFrom,setReportFrom]=useState(today().slice(0,7)+"-01");
  const [reportTo,setReportTo]=useState(today());
  const [reportBranch,setReportBranch]=useState("");
  const [capBranch,setCapBranch]=useState(branches[0]);
  const [capKind,setCapKind]=useState<"oil"|"egr">("oil");
  const [limit,setLimit]=useState("");
  const query=new URLSearchParams();
  if(mode==="reports"){query.set("from",reportFrom);query.set("to",reportTo);if(reportBranch)query.set("branch",reportBranch);}
  else {if(branch)query.set("branch",branch);if(from)query.set("from",from);if(to)query.set("to",to);}
  if(search&&mode==="dashboard")query.set("plate",search);
  if(mode!=="reports"&&mode!=="admin"&&filterKind)query.set("kind",filterKind);
  query.set("page",String(page));
  const url="/api/multi-service/orders?"+query.toString();
  async function reload(signal?:AbortSignal){
    const r=await fetch(url,{cache:"no-store",signal});
    if(r.status===404){setData(null);return;}
    if(!r.ok)throw Error("Үйлчилгээний захиалга ачаалж чадсангүй.");
    const next:Data=await r.json();if(!signal?.aborted)setData(next);
  }
  useEffect(()=>{const controller=new AbortController();reload(controller.signal).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[url]);
  async function run(payload:Record<string,unknown>){
    if(locked.current)return false;locked.current=true;setBusy(true);setError("");
    try{
      const headers:Record<string,string>={"Content-Type":"application/json"};
      if(payload.action==="payment"){
        const signature=JSON.stringify([payload.id,payload.amount]);
        if(pendingPayment.current?.signature!==signature)pendingPayment.current={signature,key:crypto.randomUUID()};
        headers["Idempotency-Key"]=pendingPayment.current.key;
      }
      async function request(body:Record<string,unknown>){
        const r=await fetch("/api/multi-service/orders",{method:"POST",headers,body:JSON.stringify(body)});
        const result=await r.json();return {r,result};
      }
      let {r,result}=await request(payload);
      if(r.status===409&&result.requiresConfirmation&&window.confirm("Өөр идэвхтэй захиалга байна. Үргэлжлүүлэх үү?"))({r,result}=await request({...payload,duplicateOverride:true}));
      if(!r.ok){if(payload.action==="payment"&&r.status>=400&&r.status<500)pendingPayment.current=null;throw Error(result.error||"Үйлдэл амжилтгүй.");}
      if(payload.action==="payment")pendingPayment.current=null;
      // A committed operation remains successful even if the subsequent refresh fails.
      try{await reload();onChange?.();}catch{setError("Хадгалсан боловч жагсаалт шинэчлэгдсэнгүй. Дахин ачаална уу.");}
      return true;
    }catch(e){setError(e instanceof Error?e.message:"Алдаа гарлаа.");return false;}finally{locked.current=false;setBusy(false);}
  }
  if(!data)return null;
  const canEdit=data.role!=="mechanic";
  const visible=data.orders.filter(o=>!filterKind||o.lines.some(l=>l.serviceKind===filterKind));
  const cap=data.capacity.find(x=>x.branch===capBranch&&x.serviceKind===capKind);
  return <section className="panel multi-service-panel"><div className="panel-head"><div><h2>{mode==="admin"?"Үйлчилгээний хүчин чадал":mode==="reports"?"Шинэ төрлийн захиалгын үйлчилгээ тус бүрийн борлуулалт":mode==="schedule"?"Тос, EGR болон хосолсон ажлын хуваарь":"Тос, EGR болон хосолсон захиалга"}</h2><p>{mode==="reports"?"Үйлчилгээний орлого мөрөөр; төлбөр, авлага захиалгаар нэг удаа":"Шинэ үйлчилгээний тусдаа гүйцэтгэлийн хяналт"}</p></div><button className="soft" disabled={busy} onClick={()=>void reload().catch(e=>setError(e.message))}>Шинэчлэх</button></div>
  <div className="multi-service-body">
    {error&&<p className="notice" role="alert">{error}</p>}
    {mode==="admin"?<>{data.role==="admin"&&<form className="fields two" onSubmit={async e=>{e.preventDefault();if(await run({action:"capacity",branch:capBranch,kind:capKind,dailyLimit:Number(limit)}))setLimit("");}}>
      <label>Салбар<select value={capBranch} onChange={e=>{setCapBranch(e.target.value);setLimit("");}}>{branches.map(b=><option key={b}>{b}</option>)}</select></label>
      <label>Үйлчилгээ<select value={capKind} onChange={e=>{setCapKind(e.target.value as "oil"|"egr");setLimit("");}}><option value="oil">{labels.oil}</option><option value="egr">{labels.egr}</option></select></label>
      <label>Өдрийн орон тоо (одоогийн: {cap?.dailyLimit??"тохируулаагүй"})<input required type="number" min="0" max="100" step="1" value={limit} onChange={e=>setLimit(e.target.value)}/></label><button className="primary" disabled={busy}>Хадгалах</button></form>}
      {branches.map(b=><div className="multi-service-row" key={b}><b>{b}</b>{(["oil","egr"] as const).map(k=><span key={k}>{labels[k]}: {data.capacity.find(x=>x.branch===b&&x.serviceKind===k)?.dailyLimit??"Хаалттай"}</span>)}</div>)}
    </>:<>
      {mode==="dashboard"&&<form className="fields two" onSubmit={e=>{e.preventDefault();setPage(1);setSearch(plate.trim().toUpperCase().replace(/\s+/g,""));}}><label>Автомашины үйлчилгээний түүх<input placeholder="Улсын дугаар" maxLength={20} value={plate} onChange={e=>setPlate(e.target.value)}/></label><div className="form-actions"><button className="soft" type="button" onClick={()=>{setPage(1);setPlate("");setSearch("");}}>Цэвэрлэх</button><button className="primary">Хайх</button></div></form>}
      {mode==="reports"&&<div className="fields three"><label>Эхлэх өдөр<input type="date" value={reportFrom} onChange={e=>setReportFrom(e.target.value)}/></label><label>Дуусах өдөр<input type="date" value={reportTo} onChange={e=>setReportTo(e.target.value)}/></label><label>Салбар<select value={reportBranch} onChange={e=>setReportBranch(e.target.value)}><option value="">Бүгд</option>{branches.map(b=><option key={b}>{b}</option>)}</select></label></div>}
      <div className="multi-service-kpis">{data.summary.byKind.map(k=><div className="stat" key={k.kind}><p>{labels[k.kind]}</p><strong>{k.count}</strong><small>Ажил дутуу: {k.pending}</small>{k.sales!==undefined&&<small>Борлуулалт: {fmt(k.sales)}</small>}</div>)}</div>
      {data.summary.sales!==undefined&&<p>Нийт {data.summary.count} захиалга · Борлуулалт {fmt(data.summary.sales)} · Төлсөн {fmt(data.summary.collected??0)} · Авлага {fmt(data.summary.balance??0)}</p>}
      {mode==="reports"&&<p className="form-hint">Шинэ үйлчилгээний дүн нь дээрх захиалгын нэгдсэн тайланд багтсан. Дахин нэмж тооцохгүй.</p>}
      {mode!=="reports"&&data.limited&&<div className="form-actions"><button type="button" className="soft" disabled={page<=1||busy} onClick={()=>setPage(p=>p-1)}>Өмнөх</button><span>{data.page} / {data.pageCount} · {data.totalRows} захиалга</span><button type="button" className="soft" disabled={page>=data.pageCount||busy} onClick={()=>setPage(p=>p+1)}>Дараах</button></div>}
      {mode!=="reports"&&<><label>Үйлчилгээ<select value={filterKind} onChange={e=>{setPage(1);setFilterKind(e.target.value as ""|ServiceKind);}}><option value="">Бүгд</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      {visible.length?visible.map(o=><OrderCard key={o.id} order={o} canEdit={canEdit} busy={busy} run={run}/>):<p className="empty">Захиалга байхгүй.</p>}
      {search&&data.history&&<div className="fields"><b>Өмнөх LPG үйлчилгээний түүх</b>{data.history.length?data.history.map(h=><div key={h.bookingNo} className="multi-service-row"><span>{h.date} · {h.vehicle} · {h.productName}</span><span>{h.branch} · {h.status}</span></div>):<p>Өмнөх бүртгэл байхгүй.</p>}</div>}</>}
      {mode==="reports"&&canEdit&&<button className="soft" disabled={busy} onClick={async()=>{
        if(locked.current)return;locked.current=true;setBusy(true);setError("");
        try{const r=await fetch(url+"&format=csv",{cache:"no-store"});if(!r.ok){const e=await r.json();throw Error(e.error||"CSV татаж чадсангүй.");}
          const blobUrl=URL.createObjectURL(await r.blob());const a=document.createElement("a");a.href=blobUrl;a.download="service-sales.csv";a.click();URL.revokeObjectURL(blobUrl);
        }catch(e){setError(e instanceof Error?e.message:"CSV татаж чадсангүй.");}finally{locked.current=false;setBusy(false);}
      }}>Үйлчилгээний дэлгэрэнгүй CSV татах</button>}
    </>}
  </div></section>;
}
