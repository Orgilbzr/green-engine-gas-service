"use client";
import { useEffect, useState, type FormEvent } from "react";
import type { CatalogItem, ServiceKind, ServiceLine } from "./multi-service-domain.mjs";

type Catalog = CatalogItem & {durationMinutes:number|null};
type Quote = {totalPrice:number;advance:number;balance:number;lines:(ServiceLine&{details:Record<string,unknown>})[]};
const labels:Record<ServiceKind,string>={lpg:"LPG суурилуулалт",oil:"Тос, масло солих",egr:"EGR цэвэрлэгээ"};
const kinds:ServiceKind[]=["lpg","oil","egr"];
const fmt=(v:number)=>new Intl.NumberFormat("mn-MN").format(v)+"₮";
const emptyCatalog=()=>({id:undefined as number|undefined,kind:"oil" as "oil"|"egr",name:"",price:"",durationMinutes:"",active:false});
async function send(body:unknown){
  const r=await fetch("/api/multi-service",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await r.json();
  if(!r.ok)throw new Error(data.error||"Хадгалах боломжгүй.");
  return data;
}

export default function MultiServicePanel({mode}:{mode:"admin"|"quote"}){
  const [catalog,setCatalog]=useState<Catalog[]>([]);
  const [available,setAvailable]=useState<boolean|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [edit,setEdit]=useState(emptyCatalog);
  const [selected,setSelected]=useState<Record<ServiceKind,string>>({lpg:"",oil:"",egr:""});
  const [advance,setAdvance]=useState("");
  const [odometer,setOdometer]=useState("");
  const [oilName,setOilName]=useState("");
  const [oilGrade,setOilGrade]=useState("");
  const [liters,setLiters]=useState("");
  const [filters,setFilters]=useState<string[]>([]);
  const [components,setComponents]=useState<string[]>([]);
  const [nextKm,setNextKm]=useState("");
  const [nextDate,setNextDate]=useState("");
  const [quoteResult,setQuoteResult]=useState<{key:string;value:Quote}|null>(null);
  const quoteKey=JSON.stringify({selected,advance,odometer,oilName,oilGrade,liters,filters,components,nextKm,nextDate});
  const quote=quoteResult?.key===quoteKey?quoteResult.value:null;
  async function reload(signal?:AbortSignal){
    const r=await fetch("/api/multi-service",{cache:"no-store",signal});
    if(r.status===404){setAvailable(false);return;}
    if(!r.ok)throw new Error("Үйлчилгээний жагсаалт ачаалж чадсангүй.");
    const data=await r.json();
    setCatalog(data.catalog??[]);setAvailable(true);
  }
  useEffect(()=>{
    const ctrl=new AbortController();
    reload(ctrl.signal).catch(e=>{if(!ctrl.signal.aborted){setError(e.message);}});
    return ()=>ctrl.abort();
  },[]);
  if(available!==true)return null;
  const chosen=kinds.flatMap(kind=>selected[kind]?[{kind,id:Number(selected[kind])}]:[]);
  const estimates=chosen.map(s=>catalog.find(p=>p.kind===s.kind&&p.id===s.id&&p.active));
  const total=estimates.reduce((n,p)=>n+(p?.price??0),0);
  const advanceValue=Number(advance||0);
  async function save(e:FormEvent){
    e.preventDefault();if(busy)return;setBusy(true);setError("");
    try{await send({action:"save_catalog",...edit,price:Number(edit.price),durationMinutes:edit.durationMinutes?Number(edit.durationMinutes):null});setEdit(emptyCatalog());await reload();}
    catch(e){setError(e instanceof Error?e.message:"Алдаа гарлаа.");}finally{setBusy(false);}
  }
  async function calculate(e:FormEvent){
    e.preventDefault();if(busy)return;setBusy(true);setError("");setQuoteResult(null);
    try{
      const details:Partial<Record<ServiceKind,Record<string,unknown>>>={};
      const km=odometer===""?undefined:Number(odometer);
      if(selected.oil)details.oil={odometerKm:km,oilName,oilGrade,liters:liters===""?undefined:Number(liters),filters,nextServiceKm:nextKm===""?undefined:Number(nextKm),nextServiceDate:nextDate||undefined};
      if(selected.egr)details.egr={odometerKm:km,components};
      const value:Quote=await send({action:"quote",selection:chosen,advance:advanceValue,details});
      setQuoteResult({key:quoteKey,value});
    }catch(e){setError(e instanceof Error?e.message:"Алдаа гарлаа.");}finally{setBusy(false);}
  }
  return <section className="panel multi-service-panel" aria-label={mode==="admin"?"Үйлчилгээний каталог":"Олон үйлчилгээний үнийн санал"}>
    <div className="panel-head"><div><h2>{mode==="admin"?"Үйлчилгээний каталог":"Олон үйлчилгээний үнийн санал"}</h2><p>{mode==="admin"?"Тос солих, EGR цэвэрлэгээний үнэ ба хугацаа":"Туршилтын горим — захиалга хадгалахгүй"}</p></div></div>
    <div className="multi-service-body">
    {error&&<p className="notice" role="alert">{error}</p>}
    {mode==="admin"?<>
      <form className="fields two" onSubmit={save}>
        <label>Үйлчилгээний төрөл<select disabled={edit.id!==undefined||busy} value={edit.kind} onChange={e=>setEdit({...edit,kind:e.target.value as "oil"|"egr"})}><option value="oil">{labels.oil}</option><option value="egr">{labels.egr}</option></select></label>
        <label>Үйлчилгээний нэр<input required maxLength={200} value={edit.name} onChange={e=>setEdit({...edit,name:e.target.value})}/></label>
        <label>Үнэ (₮)<input required type="number" min="1" max="2147483647" step="1" value={edit.price} onChange={e=>setEdit({...edit,price:e.target.value})}/></label>
        <label>Хугацаа (минут)<input type="number" min="1" max="1440" step="1" value={edit.durationMinutes} onChange={e=>setEdit({...edit,durationMinutes:e.target.value})}/></label>
        <label className="multi-service-check"><input type="checkbox" checked={edit.active} onChange={e=>setEdit({...edit,active:e.target.checked})}/>Идэвхтэй</label>
        <div className="form-actions"><button className="soft" type="button" disabled={busy} onClick={()=>setEdit(emptyCatalog())}>Шинээр</button><button className="primary" disabled={busy}>{edit.id?"Өөрчлөх":"Нэмэх"}</button></div>
      </form>
      {catalog.filter(p=>p.kind!=="lpg").map(p=><div className="multi-service-row" key={p.id}><div><b>{p.name}</b><small>{labels[p.kind]} · {p.active?"Идэвхтэй":"Идэвхгүй"} · {p.durationMinutes??"—"} мин</small></div><strong>{fmt(p.price)}</strong><button className="soft" disabled={busy} onClick={()=>setEdit({id:p.id,kind:p.kind as "oil"|"egr",name:p.name,price:String(p.price),durationMinutes:p.durationMinutes===null?"":String(p.durationMinutes),active:p.active})}>Засах</button></div>)}
    </>:<form className="fields" onSubmit={calculate}>
      {kinds.map(kind=><label key={kind}>{labels[kind]}<select disabled={busy} value={selected[kind]} onChange={e=>setSelected({...selected,[kind]:e.target.value})}><option value="">Сонгохгүй</option>{catalog.filter(p=>p.kind===kind&&p.active).map(p=><option key={p.id} value={p.id}>{p.name} — {fmt(p.price)}</option>)}</select></label>)}
      {(selected.oil||selected.egr)&&<label>Гүйлт (км)<input type="number" min="0" max="10000000" step="1" value={odometer} onChange={e=>setOdometer(e.target.value)}/></label>}
      {selected.oil&&<div className="fields two">
        <label>Тосны нэр<input maxLength={200} value={oilName} onChange={e=>setOilName(e.target.value)}/></label>
        <label>Зуурамтгай чанар<input maxLength={200} placeholder="0W-20" value={oilGrade} onChange={e=>setOilGrade(e.target.value)}/></label>
        <label>Хэмжээ (литр)<input type="number" min="0.01" max="100" step="0.01" value={liters} onChange={e=>setLiters(e.target.value)}/></label>
        <label>Дараагийн солих гүйлт<input type="number" min="0" max="10000000" step="1" value={nextKm} onChange={e=>setNextKm(e.target.value)}/></label>
        <label>Дараагийн солих огноо<input type="date" value={nextDate} onChange={e=>setNextDate(e.target.value)}/></label>
        <div className="fields">{[["oil","Тосны шүүр"],["air","Агаарын шүүр"],["cabin","Салоны шүүр"],["fuel","Түлшний шүүр"]].map(([id,name])=><label className="multi-service-check" key={id}><input type="checkbox" checked={filters.includes(id)} onChange={e=>setFilters(x=>e.target.checked?[...x,id]:x.filter(v=>v!==id))}/>{name}</label>)}</div>
      </div>}
      {selected.egr&&<div className="fields">{[["valve","EGR клапан"],["cooler","EGR хөргүүр"],["intake_manifold","Оруулах коллектор"]].map(([id,name])=><label className="multi-service-check" key={id}><input type="checkbox" checked={components.includes(id)} onChange={e=>setComponents(x=>e.target.checked?[...x,id]:x.filter(v=>v!==id))}/>{name}</label>)}</div>}
      <div className="fields two">
        <label>Нийт үнэ<input readOnly value={fmt(total)}/></label>
        <label>Урьдчилгаа<input type="number" min="0" max={total} step="1" value={advance} onChange={e=>setAdvance(e.target.value)}/></label>
        <label>Үлдэгдэл<input readOnly value={fmt(Math.max(0,total-advanceValue))}/></label>
      </div>
      <button className="primary" disabled={busy||!chosen.length||estimates.some(p=>!p)||advanceValue<0||advanceValue>total}>Серверийн үнээр шалгах</button>
      {quote&&<div className="form-hint" role="status">Баталгаажсан үнэ: {fmt(quote.totalPrice)} · Үлдэгдэл: {fmt(quote.balance)}. Захиалга үүсгээгүй.</div>}
    </form>}
    </div>
  </section>;
}
