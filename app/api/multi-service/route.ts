import { asc, eq } from "drizzle-orm";
import { getHealthyDb, safeErrorResponse } from "../../../db";
import { products } from "../../../db/schema";
import { serviceCatalog } from "../../../db/multi-service-schema";
import { requireRole } from "../../authz";
import { writeAuditLog } from "../../audit";
import { checkRequestOrigin } from "../../request-origin";
import { InputError, inputErrorResponse, readJsonObject, text, money, validId, enumValue } from "../../input-validation";
import { quoteBookingServices, validateServiceDetails, type ServiceKind } from "../../multi-service-domain.mjs";

export const dynamic = "force-dynamic";
const headers = {"Cache-Control":"no-store"};
const reply = (body:unknown,status=200)=>Response.json(body,{status,headers});
const enabled = ()=>process.env.MULTI_SERVICE_CATALOG_ENABLED === "true";
const unavailable = ()=>reply({error:"Үйлчилгээний шинэ бүртгэл идэвхжээгүй байна."},404);
const domainErrors = new Set(["SERVICE_SELECTION","INVALID_CATALOG","INVALID_SERVICE","DUPLICATE_SERVICE","INACTIVE_SERVICE","PRICE_OVERFLOW","INVALID_ADVANCE","INVALID_DISCOUNT","INVALID_DETAILS","UNKNOWN_DETAIL","INVALID_ODOMETER","INVALID_LITERS","INVALID_OPTIONS","INVALID_DATE","INVALID_TEXT","INVALID_NEXT_SERVICE"]);

export async function GET() {
  if(!enabled()) return unavailable();
  const auth=await requireRole(["admin","operator"]); if("response" in auth) return auth.response;
  try {
    const db=await getHealthyDb();
    const rows=await db.select().from(serviceCatalog).orderBy(asc(serviceCatalog.serviceKind),asc(serviceCatalog.name));
    const lpg=await db.select().from(products).orderBy(asc(products.name));
    return reply({ordersEnabled:process.env.MULTI_SERVICE_ORDERS_ENABLED==="true",catalog:[
      ...lpg.filter(p=>p.active).map(p=>({id:p.id,kind:"lpg",name:p.name,price:p.price,active:p.active,durationMinutes:null})),
      ...rows.filter(p=>auth.user.role==="admin"||p.active).map(p=>({id:p.id,kind:p.serviceKind,name:p.name,price:p.price,active:p.active,durationMinutes:p.durationMinutes}))
    ]});
  } catch(error){return safeErrorResponse(error,"Үйлчилгээний мэдээлэл ачаалж чадсангүй.");}
}

export async function POST(request:Request) {
  if(!enabled()) return unavailable();
  const rejected=checkRequestOrigin(request); if(rejected) return rejected;
  const auth=await requireRole(["admin","operator"]); if("response" in auth) return auth.response;
  try {
    const body=await readJsonObject(request);
    if(body.action==="quote") {
      if(!Array.isArray(body.selection)||body.selection.length<1||body.selection.length>3)throw new InputError("Үйлчилгээ сонгоно уу.");
      const advance=money(body.advance??0);
      const db=await getHealthyDb();
      // Derive all price snapshots from database rows, never from the browser.
      const lpg=await db.select().from(products);
      const services=await db.select().from(serviceCatalog);
      const quote=quoteBookingServices(body.selection,[
        ...lpg.map(p=>({id:p.id,kind:"lpg" as const,name:p.name,price:p.price,active:p.active})),
        ...services.map(p=>({id:p.id,kind:p.serviceKind,name:p.name,price:p.price,active:p.active}))
      ],advance);
      const details=body.details??{};
      if(!details||typeof details!=="object"||Array.isArray(details))throw new InputError("Үйлчилгээний мэдээлэл буруу байна.");
      for(const key of Object.keys(details))if(!quote.lines.some(l=>l.serviceKind===key))throw new InputError("Сонгоогүй үйлчилгээний мэдээлэл байна.");
      return reply({...quote,lines:quote.lines.map(l=>({...l,details:validateServiceDetails(l.serviceKind,(details as Record<string,unknown>)[l.serviceKind]??{})}))});
    }
    if(body.action!=="save_catalog")throw new InputError("Үйлдэл буруу байна.");
    if(auth.user.role!=="admin")return reply({error:"Зөвхөн админ үнэ тохируулна."},403);
    const serviceKind=enumValue(body.kind,["oil","egr"],"Үйлчилгээ") as Exclude<ServiceKind,"lpg">;
    const name=text(body.name,200,"Үйлчилгээний нэр",true);
    const price=money(body.price); if(price===0)throw new InputError("Үнэ 0-ээс их байна.");
    const durationMinutes=body.durationMinutes==null||body.durationMinutes===""?null:validId(body.durationMinutes);
    if(durationMinutes!==null&&durationMinutes>1440)throw new InputError("Хугацаа буруу байна.");
    if(typeof body.active!=="boolean")throw new InputError("Идэвхтэй төлөв буруу байна.");
    const id=body.id==null?null:validId(body.id);
    const db=await getHealthyDb();
    return await db.transaction(async tx=>{
      const values={serviceKind,name,price,durationMinutes,active:body.active as boolean};
      let row:typeof serviceCatalog.$inferSelect|undefined;
      if(id===null) [row]=await tx.insert(serviceCatalog).values(values).returning();
      else {
        const [before]=await tx.select().from(serviceCatalog).where(eq(serviceCatalog.id,id)).limit(1).for("update");
        if(!before)return reply({error:"Үйлчилгээ олдсонгүй."},404);
        if(before.serviceKind!==serviceKind)return reply({error:"Бүртгэсэн үйлчилгээний төрлийг солих боломжгүй."},409);
        [row]=await tx.update(serviceCatalog).set(values).where(eq(serviceCatalog.id,id)).returning();
      }
      if(!row)throw new Error("CATALOG_WRITE_FAILED");
      await writeAuditLog({db:tx,actor:auth.user,action:id===null?"service_catalog.created":"service_catalog.updated",entityType:"service_catalog",entityId:row.id,entityRef:row.name,details:values});
      return reply({service:row},id===null?201:200);
    });
  }catch(error){
    const invalid=inputErrorResponse(error);if(invalid)return invalid;
    if(error instanceof Error&&domainErrors.has(error.message))return reply({error:"Үйлчилгээ, үнэ эсвэл дэлгэрэнгүй мэдээллээ шалгана уу.",code:error.message},400);
    return safeErrorResponse(error,"Үйлчилгээний мэдээлэл боловсруулахад алдаа гарлаа.");
  }
}
