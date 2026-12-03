"use client";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
type Fields={plate:string;customer:string;phone:string;vehicle:string;manufactureYear:string};
type Match={plate:string;customer:string;phone:string;vehicle:string;manufactureYear:number|null;bookingDate:string};
const keys=["customer","phone","vehicle","manufactureYear"] as const;
const normalize=(value:string)=>value.toUpperCase().replace(/\s+/g,"");
const values=(match:Match)=>({customer:match.customer??"",phone:match.phone??"",vehicle:match.vehicle??"",manufactureYear:match.manufactureYear==null?"":String(match.manufactureYear)});
export function useVehicleAutofill<T extends Fields>(form:T,setForm:Dispatch<SetStateAction<T>>,enabled:boolean){
  const key=normalize(form.plate);
  const [result,setResult]=useState<{key:string;match:Match|null;error?:boolean}|null>(null);
  const prior=useRef<{key:string;match:Match}|null>(null);
  const current=result?.key===key?result:null;
  useEffect(()=>{
    if(!enabled||key.length<5||key.length>20||!/^[A-ZА-ЯӨҮЁ0-9-]+$/u.test(key))return;
    const controller=new AbortController();
    const timer=setTimeout(async()=>{
      try{
        const params=new URLSearchParams({plate:key,lookup:"vehicle"});
        const response=await fetch("/api/bookings/duplicate-check?"+params,{signal:controller.signal,cache:"no-store"});
        if(!response.ok)throw Error("lookup failed");
        const data:{vehicle:Match|null}=await response.json();
        if(controller.signal.aborted)return;
        const match=data.vehicle;
        if(match&&normalize(match.plate)===key){
          prior.current={key,match};
          const found=values(match);
          setForm(old=>{
            if(normalize(old.plate)!==key)return old;
            const next={...old};
            for(const field of keys)if(!old[field].trim())next[field]=found[field] as T[typeof field];
            return next;
          });
          setResult({key,match});
        }else setResult({key,match:null});
      }catch{if(!controller.signal.aborted)setResult({key,match:null,error:true});}
    },450);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[key,enabled,setForm]);
  function changePlate(value:string){
    const nextKey=normalize(value);
    const previous=prior.current;
    if(previous&&previous.key!==nextKey)prior.current=null;
    setForm(old=>{
      const next={...old,plate:value.toUpperCase()};
      if(previous&&previous.key===normalize(old.plate)&&previous.key!==nextKey){
        const oldValues=values(previous.match);
        for(const field of keys)if(old[field]===oldValues[field])next[field]="" as T[typeof field];
      }
      return next;
    });
    if(nextKey!==key)setResult(null);
  }
  return {changePlate,message:!enabled||!current?"":current.error?"Өмнөх бүртгэлийг шалгаж чадсангүй. Гараар бөглөж болно.":current.match?"Өмнөх бүртгэл олдлоо. Мэдээллийг нягталж, шаардлагатай бол засна уу.":"Өмнөх бүртгэл олдсонгүй. Шинээр бүртгэнэ үү.",found:!!current?.match};
}
