import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getHealthyDb, safeErrorResponse } from "../../../../db";
import { auditLogs, bookings, products } from "../../../../db/schema";
import { bookingServices, serviceCatalog, serviceBranchCapacity } from "../../../../db/multi-service-schema";
import { BOOKING_CAPACITY_ERROR, findAvailableCapacitySlot, getPostgresError, withBookingCapacity } from "../../../../db/booking-capacity";
import { requireRole } from "../../../authz";
import { checkRequestOrigin } from "../../../request-origin";
import { writeAuditLog } from "../../../audit";
import { checkBookingDuplicates, duplicateResponse } from "../../../booking-duplicates";
import { InputError, inputErrorResponse, readJsonObject, text, money, validId, enumValue, phone, plate, validDate, validTime, BRANCHES } from "../../../input-validation";
import { parseManufactureYear } from "../../../manufacture-year";
import { paymentFinalPaid, PaymentConflictError } from "../../../booking-payment";
import { quoteBookingServices, validateServiceDetails, type ServiceKind } from "../../../multi-service-domain.mjs";

export const dynamic="force-dynamic";
const enabled=()=>process.env.MULTI_SERVICE_CATALOG_ENABLED==="true"&&process.env.MULTI_SERVICE_ORDERS_ENABLED==="true";
const response=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const marker=sql`coalesce((to_jsonb(${bookings})->>'is_multi_service')::boolean,false)`;
const active=sql`${bookings.status} not in ('Цуцлагдсан','cancelled')`;
const allKinds=["lpg","oil","egr"] as const;
const steps:Record<ServiceKind,readonly string[]>={lpg:["programming","installation","handover"],oil:["oil_change","inspection"],egr:["disassembly","cleaning","reassembly","inspection"]};
const domainErrors=new Set(["SERVICE_SELECTION","INVALID_CATALOG","INVALID_SERVICE","DUPLICATE_SERVICE","INACTIVE_SERVICE","PRICE_OVERFLOW","INVALID_ADVANCE","INVALID_DETAILS","UNKNOWN_DETAIL","INVALID_ODOMETER","INVALID_LITERS","INVALID_OPTIONS","INVALID_DATE","INVALID_TEXT","INVALID_NEXT_SERVICE"]);
class Conflict extends Error {}
type Db=Awaited<ReturnType<typeof getHealthyDb>>;
type Tx=Parameters<Parameters<Db["transaction"]>[0]>[0];
type Header=typeof bookings.$inferSelect;
type Line=typeof bookingServices.$inferSelect;
const cancelled=(status:string)=>status==="cancelled"||status==="Цуцлагдсан";
const nextBalance=(b:Header)=>Math.max(0,b.totalPrice-b.advance-b.finalPaid);
function detailsFor(raw:unknown,kind:ServiceKind) {
  return validateServiceDetails(kind,raw??{});
}
function orderForRole(header:Header,lines:Line[],mechanic:boolean){
  const core={id:header.id,bookingNo:header.bookingNo,customer:header.customer,phone:header.phone,plate:header.plate,vehicle:header.vehicle,manufactureYear:header.manufactureYear,branch:header.branch,date:header.bookingDate,time:header.bookingTime,status:header.status};
  if(mechanic)return {...core,advancePaid:header.advance>0,balancePaid:nextBalance(header)===0,lines:lines.map(({priceSnapshot:_price,...line})=>line)};
  return {...core,totalPrice:header.totalPrice,advance:header.advance,finalPaid:header.finalPaid,balance:nextBalance(header),lines};
}
async function permitHeaderWrite(tx:Tx){await tx.execute(sql`select set_config('app.multi_service_write','1',true)`);}
async function checkCapacity(tx:Tx,branch:string,date:string,kinds:readonly ServiceKind[],excludeId?:number){
  // Serialize all maintenance capacity claims for the same branch/day/type.
  for(const kind of [...kinds].sort()){
    if(kind==="lpg")continue;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"multi-service:"+branch+":"+date+":"+kind},0))`);
    const [config]=await tx.select().from(serviceBranchCapacity).where(and(eq(serviceBranchCapacity.branch,branch),eq(serviceBranchCapacity.serviceKind,kind))).for("share");
    if(!config||config.dailyLimit===0)throw new Conflict("Тухайн салбарын үйлчилгээний хүчин чадал тохируулаагүй эсвэл хаалттай байна.");
    const [count]=await tx.select({n:sql<number>`count(*)::integer`}).from(bookingServices).innerJoin(bookings,eq(bookings.id,bookingServices.bookingId)).where(and(eq(bookingServices.serviceKind,kind),eq(bookings.branch,branch),eq(bookings.bookingDate,date),active,excludeId===undefined?undefined:sql`${bookings.id} <> ${excludeId}`));
    if(Number(count.n)>=config.dailyLimit)throw new Conflict("Тухайн үйлчилгээний өдрийн орон тоо дүүрсэн байна.");
  }
}
async function lockOrder(tx:Tx,id:number){
  const [header]=await tx.select().from(bookings).where(and(eq(bookings.id,id),marker)).for("update");
  if(!header)return null;
  const lines=await tx.select().from(bookingServices).where(eq(bookingServices.bookingId,id)).orderBy(asc(bookingServices.id)).for("update");
  if(!lines.length)throw new Error("MULTI_SERVICE_LINES_MISSING");
  return {header,lines};
}
function failure(error:unknown){
  const invalid=inputErrorResponse(error);if(invalid)return invalid;
  if(error instanceof Error&&domainErrors.has(error.message))return response({error:"Үйлчилгээ, үнэ болон дэлгэрэнгүй мэдээллээ шалгана уу.",code:error.message},400);
  if(error instanceof Error&&error.message===BOOKING_CAPACITY_ERROR)return response({error:error.message},409);
  const duplicate=(error??{}) as {duplicateStatus?:number;duplicateBody?:unknown};
  if(duplicate.duplicateStatus)return response(duplicate.duplicateBody,duplicate.duplicateStatus);
  if(error instanceof Conflict||error instanceof PaymentConflictError)return response({error:error.message},409);
  const pg=getPostgresError(error);
  if(pg?.code==="23505")return response({error:"Давхардсан захиалга эсвэл орон тоо байна. Дахин шалгана уу."},409);
  return safeErrorResponse(error,"Үйлчилгээний захиалга боловсруулахад алдаа гарлаа.");
}
export async function GET(request:Request){
  if(!enabled())return response({error:"Шинэ үйлчилгээний захиалга идэвхжээгүй байна."},404);
  const auth=await requireRole(["admin","operator","mechanic"]);if("response" in auth)return auth.response;
  try{
    const q=new URL(request.url).searchParams;
    const filters:SQL[]=[marker];
    if(q.get("branch"))filters.push(eq(bookings.branch,enumValue(q.get("branch"),BRANCHES,"Салбар")));
    if(q.get("from"))filters.push(sql`${bookings.bookingDate} >= ${validDate(q.get("from"))}`);
    if(q.get("to"))filters.push(sql`${bookings.bookingDate} <= ${validDate(q.get("to"))}`);
    if(q.get("plate"))filters.push(eq(bookings.plate,plate(q.get("plate"))));
    if(q.get("from")&&q.get("to")&&q.get("from")!>q.get("to")!)throw new InputError("Эхлэх огноо дуусах огнооноос хойш байна.");
    const page=Number(q.get("page")??"1");
    if(!Number.isSafeInteger(page)||page<1||page>10000)throw new InputError("Хуудасны дугаар буруу байна.");
    const kind=q.get("kind");
    if(kind){
      const selectedKind=enumValue(kind,allKinds,"Үйлчилгээ");
      filters.push(sql`exists (select 1 from booking_services s where s.booking_id=${bookings.id} and s.service_kind=${selectedKind})`);
    }
    const mechanic=auth.user.role==="mechanic";
    const exporting=q.get("format")==="csv";
    if(exporting&&mechanic)return response({error:"Хандах эрхгүй."},403);
    const db=await getHealthyDb();
    // All aggregates and details share a stable database snapshot.
    return await db.transaction(async tx=>{
      const where=and(...filters);
      const eligible=and(where,active);
      const [totalRows]=await tx.select({count:sql<number>`count(*)::integer`}).from(bookings).where(where);
      const count=Number(totalRows.count);
      if(exporting){
        if(count>50000)return response({error:"50,000-аас олон захиалга байна. Огноогоо нарийсгана уу."},413);
        const rows=await tx.select({bookingNo:bookings.bookingNo,date:bookings.bookingDate,branch:bookings.branch,kind:bookingServices.serviceKind,name:bookingServices.nameSnapshot,price:bookingServices.priceSnapshot,sale:sql<number>`case when ${active} then ${bookingServices.priceSnapshot} else 0 end`,status:bookings.status}).from(bookingServices).innerJoin(bookings,eq(bookingServices.bookingId,bookings.id)).where(where).orderBy(desc(bookings.bookingDate),desc(bookings.id),asc(bookingServices.id));
        const names={lpg:"LPG",oil:"Тос, масло солих",egr:"EGR цэвэрлэгээ"};
        const escape=(value:unknown)=>{let str=String(value??"");if(/^[\s]*[=+@-]/.test(str))str="'"+str;return '"'+str.replaceAll('"','""')+'"';};
        const records=[["Захиалга","Өдөр","Салбар","Үйлчилгээ","Нэр","Үйлчилгээний үнэ","Борлуулалт","Төлөв"],...rows.map(r=>[r.bookingNo,r.date,r.branch,names[r.kind],r.name,r.price,r.sale,r.status])];
        return new Response("\ufeff"+records.map(r=>r.map(escape).join(",")).join("\r\n"),{headers:{"Cache-Control":"no-store","Content-Type":"text/csv;charset=utf-8","Content-Disposition":'attachment; filename="service-sales.csv"'}});
      }
      const rows=await tx.select().from(bookings).where(where).orderBy(desc(bookings.bookingDate),desc(bookings.bookingTime),desc(bookings.id)).limit(200).offset((page-1)*200);
      const lines=rows.length?await tx.select().from(bookingServices).where(inArray(bookingServices.bookingId,rows.map(b=>b.id))).orderBy(asc(bookingServices.id)):[];
      const capacity=await tx.select().from(serviceBranchCapacity).orderBy(asc(serviceBranchCapacity.branch),asc(serviceBranchCapacity.serviceKind));
      const history=q.get("plate")?await tx.select({bookingNo:bookings.bookingNo,vehicle:bookings.vehicle,date:bookings.bookingDate,branch:bookings.branch,productName:bookings.productName,status:bookings.status}).from(bookings).where(and(eq(bookings.plate,plate(q.get("plate"))),sql`not ${marker}`)).orderBy(desc(bookings.bookingDate),desc(bookings.id)).limit(100):undefined;
      const [headerSummary]=await tx.select({count:sql<number>`count(*)::integer`,sales:sql<string>`coalesce(sum(${bookings.totalPrice}::bigint),0)`,collected:sql<string>`coalesce(sum(${bookings.advance}::bigint+${bookings.finalPaid}::bigint),0)`,balance:sql<string>`coalesce(sum(greatest(0::bigint,${bookings.totalPrice}::bigint-${bookings.advance}::bigint-${bookings.finalPaid}::bigint)),0)`}).from(bookings).where(eligible);
      const groups=await tx.select({kind:bookingServices.serviceKind,count:sql<number>`count(*)::integer`,pending:sql<number>`count(*) filter (where ${bookingServices.workStatus}<>'completed')::integer`,sales:sql<string>`coalesce(sum(${bookingServices.priceSnapshot}::bigint),0)`}).from(bookingServices).innerJoin(bookings,eq(bookingServices.bookingId,bookings.id)).where(eligible).groupBy(bookingServices.serviceKind);
      const byKind=allKinds.map(kind=>{
        const group=groups.find(g=>g.kind===kind);
        return {kind,count:Number(group?.count??0),pending:Number(group?.pending??0),...(!mechanic?{sales:Number(group?.sales??0)}:{})};
      });
      const sales=Number(headerSummary.sales),collected=Number(headerSummary.collected),balance=Number(headerSummary.balance);
      if(![sales,collected,balance,...groups.map(g=>Number(g.sales))].every(Number.isSafeInteger)||groups.reduce((n,g)=>n+Number(g.sales),0)!==sales)throw Error("SERVICE_REPORT_RECONCILIATION");
      return response({history,orders:rows.map(b=>orderForRole(b,lines.filter(l=>l.bookingId===b.id),mechanic)),capacity,summary:{count:Number(headerSummary.count),byKind,...(!mechanic?{sales,collected,balance}:{})},page,pageCount:Math.max(1,Math.ceil(count/200)),totalRows:count,limited:count>200,role:auth.user.role});
    },{isolationLevel:"repeatable read",accessMode:"read only"});
  }catch(error){return failure(error);}
}
export async function POST(request:Request){
  if(!enabled())return response({error:"Шинэ үйлчилгээний захиалга идэвхжээгүй байна."},404);
  const rejected=checkRequestOrigin(request);if(rejected)return rejected;
  const auth=await requireRole(["admin","operator"]);if("response" in auth)return auth.response;
  try{
    const body=await readJsonObject(request);
    const action=enumValue(body.action,["create","capacity","step","details","payment","reschedule","cancel"],"Үйлдэл");
    const db=await getHealthyDb();
    const actor={id:auth.user.id,name:auth.user.name||auth.user.email,role:auth.user.role};
    if(action==="capacity"){
      if(auth.user.role!=="admin")return response({error:"Зөвхөн админ хүчин чадал тохируулна."},403);
      const branch=enumValue(body.branch,BRANCHES,"Салбар");
      const serviceKind=enumValue(body.kind,["oil","egr"],"Үйлчилгээ") as "oil"|"egr";
      const dailyLimit=money(body.dailyLimit);
      if(dailyLimit>100)throw new InputError("Өдрийн орон тоо 0–100 байна.");
      return await db.transaction(async tx=>{
        const [row]=await tx.insert(serviceBranchCapacity).values({branch,serviceKind,dailyLimit}).onConflictDoUpdate({target:[serviceBranchCapacity.branch,serviceBranchCapacity.serviceKind],set:{dailyLimit}}).returning();
        await writeAuditLog({db:tx,actor:auth.user,action:"service_capacity.updated",entityType:"service_capacity",entityId:row.id,details:{branch,serviceKind,dailyLimit}});
        return response({capacity:row});
      });
    }
    if(action==="create"){
      const customer=text(body.customer,120,"Овог, нэр",true);
      const phoneNo=phone(body.phone), plateNo=plate(body.plate),vehicle=text(body.vehicle,120,"Марк, загвар",true);
      const year=parseManufactureYear(body.manufactureYear);
      if(year.error)throw new InputError(year.error);
      const branch=enumValue(body.branch,BRANCHES,"Салбар"),date=validDate(body.date),time=validTime(body.time);
      const advance=money(body.advance??0),receipt=text(body.receipt??"",200,"Нэмэлт мэдээлэл");
      if(!Array.isArray(body.selection)||body.selection.length<1||body.selection.length>3)throw new InputError("Үйлчилгээ сонгоно уу.");
      const rawDetails=body.details??{};
      if(!rawDetails||typeof rawDetails!=="object"||Array.isArray(rawDetails))throw new InputError("Үйлчилгээний мэдээлэл буруу байна.");
      return await withBookingCapacity(db,async (tx:Tx)=>{
        // Lock catalog snapshots before quoting and inserting; a concurrent price edit waits.
        const lpg=await tx.select().from(products).orderBy(asc(products.id)).for("share");
        const catalog=await tx.select().from(serviceCatalog).orderBy(asc(serviceCatalog.id)).for("share");
        const quote=quoteBookingServices(body.selection,[...lpg.map(p=>({id:p.id,kind:"lpg" as const,name:p.name,price:p.price,active:p.active})),...catalog.map(p=>({id:p.id,kind:p.serviceKind,name:p.name,price:p.price,active:p.active}))],advance);
        const kinds=quote.lines.map(l=>l.serviceKind);
        if(kinds.length===1&&kinds[0]==="lpg")throw new InputError("Зөвхөн LPG захиалгыг үндсэн бүртгэлээр үүсгэнэ.");
        for(const key of Object.keys(rawDetails))if(!kinds.includes(key as ServiceKind))throw new InputError("Сонгоогүй үйлчилгээний мэдээлэл байна.");
        const details=quote.lines.map(l=>detailsFor((rawDetails as Record<string,unknown>)[l.serviceKind],l.serviceKind));
        const duplicate=duplicateResponse(await checkBookingDuplicates(tx,{phone:phoneNo,plate:plateNo,bookingDate:date,bookingTime:time}),body.duplicateOverride===true);
        if(duplicate)throw Object.assign(new Conflict("Давхардсан захиалга"),{duplicateStatus:duplicate.status,duplicateBody:duplicate.body});
        await checkCapacity(tx,branch,date,kinds);
        let capacitySlot:number|null=null;
        if(kinds.includes("lpg")){
          capacitySlot=await findAvailableCapacitySlot(tx,branch,date);
          if(capacitySlot===null)throw new Conflict(BOOKING_CAPACITY_ERROR);
        }
        const [header]=await tx.insert(bookings).values({customer,phone:phoneNo,plate:plateNo,vehicle,manufactureYear:year.year!,branch,bookingDate:date,bookingTime:time,productId:quote.lines.find(l=>l.serviceKind==="lpg")?.legacyProductId??null,productName:quote.lines.map(l=>l.nameSnapshot).join(" + "),totalPrice:quote.totalPrice,advance,finalPaid:0,receipt,status:advance>0?"Баталгаажсан":"Хүлээгдэж буй",capacitySlot} as typeof bookings.$inferInsert).returning();
        await permitHeaderWrite(tx);
        await tx.execute(sql`update public.bookings set is_multi_service=true where id=${header.id}`);
        const lines=await tx.insert(bookingServices).values(quote.lines.map((l,i)=>({...l,bookingId:header.id,details:details[i]}))).returning();
        await writeAuditLog({db:tx,actor:auth.user,action:"multi_service.created",entityType:"booking",entityId:header.id,entityRef:header.bookingNo,details:{plate:header.plate,branch,date,time,kinds,totalPrice:quote.totalPrice}});
        return response({order:orderForRole(header,lines,false)},201);
      });
    }
    const id=validId(body.id);
    return await withBookingCapacity(db,async (tx:Tx)=>{
      const order=await lockOrder(tx,id);
      if(!order)return response({error:"Захиалга олдсонгүй."},404);
      const {header,lines}=order;
      if(cancelled(header.status))throw new Conflict("Цуцлагдсан захиалгыг өөрчлөх боломжгүй.");
      const started=lines.some(l=>Object.keys(l.workSteps).length>0);
      await permitHeaderWrite(tx);
      let auditDetails:unknown={action};
      if(action==="step"||action==="details"){
        const kind=enumValue(body.kind,allKinds,"Үйлчилгээ") as ServiceKind;
        const line=lines.find(l=>l.serviceKind===kind);
        if(!line)throw new InputError("Үйлчилгээ олдсонгүй.");
        if(action==="details"){
          const details=detailsFor(body.details,kind);
          await tx.update(bookingServices).set({details}).where(eq(bookingServices.id,line.id));
          auditDetails={kind,before:line.details,after:details};
        }else{
          const step=enumValue(body.step,steps[kind],"Ажлын шат");
          if(typeof body.completed!=="boolean")throw new InputError("Төлөв буруу байна.");
          const workSteps={...line.workSteps},at=new Date();
          if(body.completed){
            const required=kind==="lpg"?(step==="handover"?["programming","installation"]:[]):steps[kind].slice(0,steps[kind].indexOf(step));
            if(required.some(s=>!workSteps[s]))throw new Conflict("Өмнөх ажлын шатыг дуусгана уу.");
            if(!workSteps[step])workSteps[step]={at:at.toISOString(),by:actor};
          }else{
            const later=kind==="lpg"?(step==="handover"?[]:["handover"]):steps[kind].slice(steps[kind].indexOf(step)+1);
            if(later.some(s=>workSteps[s]))throw new Conflict("Дараагийн ажлын шатыг эхлээд буцаана уу.");
            delete workSteps[step];
          }
          const complete=steps[kind].every(s=>!!workSteps[s]);
          const workStatus=complete?"completed":Object.keys(workSteps).length?"in_progress":"pending";
          const lastStep=complete?Object.values(workSteps).sort((a,b)=>b.at.localeCompare(a.at))[0]:null;
          await tx.update(bookingServices).set({workSteps,workStatus,completedAt:lastStep?new Date(lastStep.at):null,completedBy:lastStep?.by??null}).where(eq(bookingServices.id,line.id));
          const allComplete=lines.every(l=>l.id===line.id?complete:l.workStatus==="completed");
          const anyStarted=Object.keys(workSteps).length>0||lines.some(l=>l.id!==line.id&&Object.keys(l.workSteps).length>0);
          const values:Partial<Header>={status:allComplete?"Дууссан":anyStarted?"Суурилуулж байна":header.advance+header.finalPaid>0?"Баталгаажсан":"Хүлээгдэж буй"};
          if(kind==="lpg"){
            for(const key of ["programming","installation","handover"] as const){
              const v=workSteps[key];Object.assign(values,{[`${key}Completed`]:!!v,[`${key}CompletedAt`]:v?new Date(v.at):null,[`${key}CompletedBy`]:v?.by??null});
            }
          }
          await tx.update(bookings).set(values).where(eq(bookings.id,id));
          auditDetails={kind,step,completed:body.completed};
        }
      }else if(action==="payment"){
        const amount=money(body.amount);
        const key=request.headers.get("Idempotency-Key")?.toLowerCase();
        if(!key||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key))throw new InputError("Төлбөрийн хүсэлтийн дугаар буруу байна.");
        const [prior]=await tx.select({details:auditLogs.details}).from(auditLogs).where(and(eq(auditLogs.entityType,"booking"),eq(auditLogs.entityId,id),eq(auditLogs.action,"multi_service.payment"),sql`${auditLogs.details}->>'paymentRequestId'=${key}`)).limit(1);
        if(prior){
          if((prior.details as {amount?:number}).amount!==amount)throw new Conflict("Төлбөрийн хүсэлтийн дугаар өөр дүнд ашиглагдсан байна.");
          return response({order:orderForRole(header,lines,false)});
        }
        const finalPaid=paymentFinalPaid(header,undefined,amount);
        await tx.update(bookings).set({finalPaid,status:header.status==="Хүлээгдэж буй"?"Баталгаажсан":header.status}).where(eq(bookings.id,id));
        auditDetails={paymentRequestId:key,amount,previousPaid:header.finalPaid,finalPaid};
      }else if(action==="cancel"){
        if(started||header.advance+header.finalPaid>0)throw new Conflict("Ажил эхэлсэн эсвэл төлбөртэй захиалгыг шууд цуцлах боломжгүй.");
        await tx.update(bookings).set({status:"Цуцлагдсан",capacitySlot:null}).where(eq(bookings.id,id));
        await tx.update(bookingServices).set({workStatus:"cancelled"}).where(eq(bookingServices.bookingId,id));
      }else if(action==="reschedule"){
        if(started)throw new Conflict("Ажил эхэлсэн захиалгын хуваарийг солих боломжгүй.");
        const branch=enumValue(body.branch,BRANCHES,"Салбар"),date=validDate(body.date),time=validTime(body.time);
        const dup=duplicateResponse(await checkBookingDuplicates(tx,{plate:header.plate,bookingDate:date,bookingTime:time,excludeId:id}),body.duplicateOverride===true);
        if(dup)throw Object.assign(new Conflict("Давхардсан захиалга"),{duplicateStatus:dup.status,duplicateBody:dup.body});
        await checkCapacity(tx,branch,date,lines.map(l=>l.serviceKind),id);
        let capacitySlot=header.capacitySlot;
        if(lines.some(l=>l.serviceKind==="lpg")&&(branch!==header.branch||date!==header.bookingDate||capacitySlot===null)){
          capacitySlot=await findAvailableCapacitySlot(tx,branch,date);
          if(capacitySlot===null)throw new Conflict(BOOKING_CAPACITY_ERROR);
        }
        await tx.update(bookings).set({branch,bookingDate:date,bookingTime:time,capacitySlot}).where(eq(bookings.id,id));
        auditDetails={before:{branch:header.branch,date:header.bookingDate,time:header.bookingTime},after:{branch,date,time}};
      }
      await writeAuditLog({db:tx,actor:auth.user,action:"multi_service."+action,entityType:"booking",entityId:id,entityRef:header.bookingNo,details:auditDetails});
      const [updated]=await tx.select().from(bookings).where(eq(bookings.id,id));
      const updatedLines=await tx.select().from(bookingServices).where(eq(bookingServices.bookingId,id)).orderBy(asc(bookingServices.id));
      return response({order:orderForRole(updated,updatedLines,false)});
    });
  }catch(error){return failure(error);}
}
