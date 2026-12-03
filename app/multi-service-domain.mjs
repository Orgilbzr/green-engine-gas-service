// Pure server-side domain helpers; not wired to live routes yet.
// Catalog rows must be loaded from trusted database state, never the request.
export function quoteBookingServices(selection, catalog, advance=0) {
  const kinds=["lpg","oil","egr"];
  const maxMoney=2147483647;
  if(!Array.isArray(selection)||selection.length===0||selection.length>3) throw new Error("SERVICE_SELECTION");
  if(!Array.isArray(catalog)) throw new Error("INVALID_CATALOG");
  const seen=new Set();
  let totalPrice=0;
  const lines=selection.map(item=>{
    if(!item||typeof item!=="object"||!kinds.includes(item.kind)||!Number.isSafeInteger(item.id)||item.id<=0) throw new Error("INVALID_SERVICE");
    if(seen.has(item.kind)) throw new Error("DUPLICATE_SERVICE");
    seen.add(item.kind);
    const matches=catalog.filter(p=>p.kind===item.kind&&p.id===item.id);
    if(matches.length!==1||matches[0].active!==true) throw new Error("INACTIVE_SERVICE");
    const p=matches[0];
    if(typeof p.name!=="string"||p.name.trim().length===0||p.name.trim().length>200||!Number.isSafeInteger(p.price)||p.price<=0||p.price>maxMoney) throw new Error("INVALID_CATALOG");
    const discountPercent=item.discountPercent===undefined?0:item.discountPercent;
    if(!Number.isSafeInteger(discountPercent)||discountPercent<0||discountPercent>99) throw new Error("INVALID_DISCOUNT");
    const discountAmount=Math.round(p.price*discountPercent/100);
    const priceSnapshot=p.price-discountAmount;
    if(priceSnapshot<=0)throw new Error("INVALID_DISCOUNT");
    totalPrice+=priceSnapshot;
    if(totalPrice>maxMoney) throw new Error("PRICE_OVERFLOW");
    return {serviceKind:p.kind,catalogId:p.kind==="lpg"?null:p.id,legacyProductId:p.kind==="lpg"?p.id:null,nameSnapshot:p.name.trim(),listPriceSnapshot:p.price,discountPercent,priceSnapshot};
  });
  if(!Number.isSafeInteger(advance)||advance<0||advance>totalPrice) throw new Error("INVALID_ADVANCE");
  return {lines,totalPrice,advance,balance:totalPrice-advance,grossPrice:lines.reduce((n,l)=>n+l.listPriceSnapshot,0),discountAmount:lines.reduce((n,l)=>n+l.listPriceSnapshot-l.priceSnapshot,0)};
}

export function validateServiceDetails(kind, input) {
  if(!input||typeof input!=="object"||Array.isArray(input)||!["lpg","oil","egr"].includes(kind)) throw new Error("INVALID_DETAILS");
  const result={};
  const allowed=kind==="oil"?["odometerKm","oilName","oilGrade","liters","filters","nextServiceKm","nextServiceDate","note"]:kind==="egr"?["odometerKm","components","diagnosis","outcome","note"]:["note"];
  for(const key of Object.keys(input)) {
    if(!allowed.includes(key)) throw new Error("UNKNOWN_DETAIL");
    const v=input[key];
    if(v===null||v===undefined) continue;
    if(["odometerKm","nextServiceKm"].includes(key)) {
      if(!Number.isSafeInteger(v)||v<0||v>10000000) throw new Error("INVALID_ODOMETER");
    } else if(key==="liters") {
      if(typeof v!=="number"||!Number.isFinite(v)||v<=0||v>100) throw new Error("INVALID_LITERS");
    } else if(key==="filters"||key==="components") {
      const choices=key==="filters"?["oil","air","cabin","fuel"]:["valve","cooler","intake_manifold"];
      if(!Array.isArray(v)||v.length>choices.length||v.some(x=>!choices.includes(x))||new Set(v).size!==v.length) throw new Error("INVALID_OPTIONS");
      result[key]=[...v];continue;
    } else if(key==="nextServiceDate") {
      if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v)||Number.isNaN(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v) throw new Error("INVALID_DATE");
    } else {
      if(typeof v!=="string"||v.trim().length>(["oilName","oilGrade"].includes(key)?200:2000)) throw new Error("INVALID_TEXT");
      result[key]=v.trim();continue;
    }
    result[key]=v;
  }
  if(result.odometerKm!==undefined&&result.nextServiceKm!==undefined&&result.nextServiceKm<=result.odometerKm) throw new Error("INVALID_NEXT_SERVICE");
  return result;
}
