import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import test,{after} from "node:test";
import ts from "typescript";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {eq} from "drizzle-orm";
import * as domain from "../app/multi-service-domain.mjs";

// Real application routes + isolated PostgreSQL WASM, no .env/network/production DB.
const root=new URL("../",import.meta.url),req=createRequire(import.meta.url),pg=new PGlite();
after(()=>pg.close());
const read=path=>readFileSync(new URL(path,root),"utf8");
const env={NODE_ENV:"production",MULTI_SERVICE_CATALOG_ENABLED:"true",MULTI_SERVICE_ORDERS_ENABLED:"true",OPERATIONS_0015_ENABLED:"false"};
let role="admin",database,auditFailure=false,queries=0;
const cache=new Map();
function load(relative){
  const url=new URL(relative,root);if(cache.has(url.href))return cache.get(url.href);
  const exports={};
  const code=ts.transpileModule(readFileSync(url,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const loader=name=>{
    if(name.endsWith("/authz"))return {requireRole:async allowed=>allowed.includes(role)?{user:{id:null,email:"test@example.invalid",name:"Synthetic",role}}:{response:Response.json({error:"Forbidden"},{status:403})}};
    if(name.endsWith("/multi-service-domain.mjs"))return domain;
    if(name.endsWith("/audit")){const real=load("app/audit.ts");return {...real,writeAuditLog:async(...args)=>{if(auditFailure)throw Error("synthetic audit failure");return real.writeAuditLog(...args);}};}
    if(!name.startsWith("."))return req(name);
    const target=new URL(name,url);
    if(target.href===new URL("db",root).href)return {getHealthyDb:async()=>{queries++;return database;},createRequestDiagnostics:()=>({stage(){}}),logSlowOperation(){},logDatabaseError(){},NO_STORE_HEADERS:{"Cache-Control":"no-store"},isDatabaseConnectionError:()=>false,safeErrorResponse:error=>Response.json({error:"synthetic-safe",diagnostic:error.message},{status:500})};
    return load(target.href+".ts");
  };
  new Function("exports","require","process",code)(exports,loader,{env});
  cache.set(url.href,exports);return exports;
}
const schema=load("db/schema.ts");
database=drizzle(pg,{schema});
for(const name of ["0006_postgres_supabase","0007_preorder_schema","0008_three_booking_capacity","0009_capacity_slots","0010_booking_number_audit","0011_vehicle_year_duplicate_support","0012_require_manufacture_year_for_new_records","0013_service_process","0014_booking_notes","0015_note_soft_delete_and_booking_return"])await pg.exec(read("drizzle/"+name+".sql"));
await pg.exec("do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $$;");
const legacy=load("app/api/bookings/route.ts"),catalog=load("app/api/multi-service/route.ts"),orders=load("app/api/multi-service/orders/route.ts");
const fixture={customer:"Synthetic",phone:"99112233",plate:"1234УБА",vehicle:"Toyota",manufactureYear:2020,branch:"16-ын салбар",date:"2026-12-10",time:"09:00",advance:0};
const request=(path,body,options={})=>new Request("https://gas.ecoauto.app/api/"+path,{method:body===undefined?"GET":"POST",headers:{origin:options.origin??"https://gas.ecoauto.app","content-type":"application/json",...(options.key?{"Idempotency-Key":options.key}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function call(route,path,body,options){const res=await route[body===undefined?"GET":"POST"](request(path,body,options));return {status:res.status,body:await res.json()};}
async function expect(route,path,body,status,options){const result=await call(route,path,body,options);assert.equal(result.status,status,JSON.stringify(result.body));return result.body;}
const post=async(body,status=200,options)=>expect(orders,"multi-service/orders",body,status,options);
let oldRow,oilId,egrId,oilOrder,egrOrder,mixedOrder;

test("CHECK 1 — migration retains legacy data, RLS and protected headers",async()=>{
  await database.insert(schema.products).values({name:"LPG fixture",price:5000000,active:true});
  oldRow=(await expect(legacy,"bookings",{...fixture,productId:1,advance:1000000},201)).booking;
  const before=(await pg.query("select * from bookings where id=$1",[oldRow.id])).rows[0];
  await pg.exec(read("db/drafts/multi-service-booking.sql"));
  await pg.exec(read("db/drafts/service-discounts.sql"));
  const row=(await pg.query("select * from bookings where id=$1",[oldRow.id])).rows[0];
  assert.equal(row.is_multi_service,false);delete row.is_multi_service;assert.deepEqual(row,before);
  const perms=(await pg.query("select relname,relrowsecurity,has_table_privilege('anon',oid,'SELECT') as anon,has_table_privilege('authenticated',oid,'SELECT') as authenticated,has_table_privilege('service_role',oid,'SELECT') as service_role from pg_class where relname in ('booking_services','service_catalog','service_branch_capacity')")).rows;
  assert.equal(perms.length,3);for(const p of perms)assert.deepEqual([p.relrowsecurity,p.anon,p.authenticated,p.service_role],[true,false,false,false]);
  await assert.rejects(()=>pg.exec("insert into service_catalog(service_kind,name,price) values ('oil','Bad',-1)"),e=>e.code==="23514");
  assert.equal((await pg.query("select count(*)::int as n from booking_services")).rows[0].n,0);
});

test("CHECK 2 — catalog, server price and access control",async()=>{
  env.MULTI_SERVICE_CATALOG_ENABLED="false";const q=queries;
  await expect(catalog,"multi-service",undefined,404);await expect(orders,"multi-service/orders",undefined,404);assert.equal(queries,q);
  env.MULTI_SERVICE_CATALOG_ENABLED="true";
  role="operator";await expect(catalog,"multi-service",{action:"save_catalog",kind:"oil",name:"Bad",price:1,active:true},403);
  role="mechanic";await expect(catalog,"multi-service",undefined,403);await post({action:"capacity",kind:"oil",branch:fixture.branch,dailyLimit:1},403);
  role="admin";
  oilId=(await expect(catalog,"multi-service",{action:"save_catalog",kind:"oil",name:"Oil fixture",price:150000,durationMinutes:30,active:true},201)).service.id;
  egrId=(await expect(catalog,"multi-service",{action:"save_catalog",kind:"egr",name:"EGR fixture",price:200000,durationMinutes:60,active:true},201)).service.id;
  role="operator";
  const quote=await expect(catalog,"multi-service",{action:"quote",selection:[{kind:"oil",id:oilId,price:1},{kind:"egr",id:egrId}],advance:100000},200);
  assert.equal(quote.totalPrice,350000);assert.equal(quote.balance,250000);
  await expect(catalog,"multi-service",{action:"quote",selection:[{kind:"oil",id:oilId}]},403,{origin:"https://bad.example"});
  await expect(catalog,"multi-service",{action:"quote",selection:[{kind:"oil",id:oilId}],advance:150001},400);
});

test("CHECK 3 — oil/EGR/mixed creation, duplicate, capacity, audit rollback",async()=>{
  role="operator";
  oilOrder=(await post({action:"create",...fixture,plate:"5678УБА",selection:[{kind:"oil",id:oilId}],details:{oil:{odometerKm:120000,liters:4.2,nextServiceKm:125000}}},201)).order;
  assert.equal(oilOrder.totalPrice,150000);assert.equal(oilOrder.lines.length,1);
  await post({action:"create",...fixture,plate:"5678УБА",selection:[{kind:"egr",id:egrId}]},409);
  egrOrder=(await post({action:"create",...fixture,plate:"7777УБА",selection:[{kind:"egr",id:egrId}]},201)).order;
  mixedOrder=(await post({action:"create",...fixture,date:"2026-12-11",plate:"8888УБА",advance:500000,selection:[{kind:"lpg",id:1},{kind:"oil",id:oilId},{kind:"egr",id:egrId}]},201)).order;
  assert.equal(mixedOrder.totalPrice,5350000);assert.equal(mixedOrder.balance,4850000);assert.equal(mixedOrder.lines.length,3);
  const slots=(await pg.query("select plate,capacity_slot,is_multi_service from bookings order by id")).rows;
  assert.equal(slots.find(x=>x.plate==="5678УБА").capacity_slot,null);assert.equal(slots.find(x=>x.plate==="8888УБА").capacity_slot,1);
  const count=slots.length;auditFailure=true;
  try{await post({action:"create",...fixture,date:"2026-12-12",plate:"6666УБА",selection:[{kind:"oil",id:oilId}]},500);}finally{auditFailure=false;}
  assert.equal((await pg.query("select count(*)::int as n from bookings")).rows[0].n,count);
  await assert.rejects(()=>pg.query("update bookings set final_paid=1 where id=$1",[mixedOrder.id]),e=>e.code==="55000");
});

test("CHECK 4 — workflow, idempotent payment, role restrictions and cancel",async()=>{
  role="operator";
  await post({action:"step",id:oilOrder.id,kind:"oil",step:"inspection",completed:true},409);
  await post({action:"step",id:oilOrder.id,kind:"oil",step:"oil_change",completed:true});
  const finished=(await post({action:"step",id:oilOrder.id,kind:"oil",step:"inspection",completed:true})).order;
  assert.equal(finished.status,"Дууссан");assert.equal(finished.lines[0].workStatus,"completed");assert.equal(finished.balance,150000);
  const key=crypto.randomUUID();
  let paid=(await post({action:"payment",id:mixedOrder.id,amount:100000},200,{key})).order;
  assert.equal(paid.finalPaid,100000);assert.notEqual(paid.status,"Дууссан");
  paid=(await post({action:"payment",id:mixedOrder.id,amount:100000},200,{key})).order;assert.equal(paid.finalPaid,100000);
  await post({action:"payment",id:mixedOrder.id,amount:200000},409,{key});
  await post({action:"payment",id:mixedOrder.id,amount:9999999},409,{key:crypto.randomUUID()});
  await post({action:"reschedule",id:egrOrder.id,branch:fixture.branch,date:"2026-12-13",time:"10:00"});
  const cancelled=(await post({action:"cancel",id:egrOrder.id})).order;
  assert.equal(cancelled.status,"Цуцлагдсан");assert.equal(cancelled.lines[0].workStatus,"cancelled");
  await post({action:"cancel",id:mixedOrder.id},409);
  role="mechanic";
  const view=await expect(orders,"multi-service/orders",undefined,200);
  assert.ok(view.orders.every(o=>o.totalPrice===undefined&&o.balance===undefined&&o.lines.every(l=>l.priceSnapshot===undefined&&l.listPriceSnapshot===undefined&&l.discountPercent===undefined)));
  await post({action:"step",id:mixedOrder.id,kind:"lpg",step:"installation",completed:true},403);
});

test("CHECK 5 — reconciliation, history, old LPG isolation and UI contracts",async()=>{
  role="admin";
  const view=await expect(orders,"multi-service/orders",undefined,200);
  assert.equal(view.summary.count,2);assert.equal(view.summary.sales,5500000);
  assert.equal(view.summary.collected,600000);assert.equal(view.summary.balance,4900000);
  assert.equal(view.summary.byKind.reduce((n,k)=>n+k.sales,0),view.summary.sales);
  const history=await expect(orders,"multi-service/orders?plate=1234УБА",undefined,200);
  assert.equal(history.history[0].bookingNo,oldRow.bookingNo);
  const legacyRows=(await pg.query("select booking_no from public.bookings where not coalesce((to_jsonb(bookings)->>'is_multi_service')::boolean,false)")).rows;
  assert.deepEqual(legacyRows.map(x=>x.booking_no),[oldRow.bookingNo]);
  assert.match(read("app/page.tsx"),/mixedLpgCount\(form.branch,form.date\)/);
  assert.match(read("app/page.tsx"),/MultiServiceOrdersPanel mode="dashboard"/);
  assert.match(read("app/MultiServicePanel.tsx"),/disabled\|\|available!==true/);
  assert.match(read("app/globals.css"),/\.booking-form input\[type="date"\]/);
});

test("RELEASE — all 205 rows reconcile beyond the 200-row page and export without truncation",async()=>{
  role="admin";
  await pg.query(`with seeded as (
    insert into bookings(customer,phone,plate,vehicle,manufacture_year,branch,booking_date,booking_time,product_name,total_price,advance,final_paid,status,is_multi_service)
    select 'Synthetic report','99112233',lpad((3000+n)::text,4,'0')||'УБА','Toyota',2020,'16-ын салбар','2026-12-20','09:00','Oil fixture',150000,10000,20000,'Баталгаажсан',true
    from generate_series(1,205) n returning id
  ) insert into booking_services(booking_id,service_kind,catalog_id,name_snapshot,price_snapshot)
    select id,'oil',$1,'Oil fixture',150000 from seeded`,[oilId]);
  const query="multi-service/orders?from=2026-12-20&to=2026-12-20";
  const first=await expect(orders,query,undefined,200);
  const second=await expect(orders,query+"&page=2",undefined,200);
  assert.equal(first.orders.length,200);assert.equal(second.orders.length,5);
  assert.equal(first.pageCount,2);assert.equal(first.totalRows,205);
  assert.equal(first.summary.sales,30750000);
  assert.equal(first.summary.collected,6150000);
  assert.equal(first.summary.balance,24600000);
  assert.deepEqual(first.summary,second.summary);
  assert.equal(new Set([...first.orders,...second.orders].map(r=>r.id)).size,205);
  const csv=await orders.GET(request(query+"&format=csv"));
  assert.equal(csv.status,200);assert.match(csv.headers.get("content-type"),/text\/csv/);
  const content=await csv.text();assert.equal(content.split("\r\n").length,206);
  role="mechanic";await expect(orders,query+"&format=csv",undefined,403);
  role="admin";
  const {buildReportQuery}=load("app/reports/query.ts");
  const filters={from:"2026-12-10",to:"2026-12-13",branch:"",status:"",productId:"",paymentStatus:"",source:"",search:""};
  const result=await database.execute(buildReportQuery(filters,1));
  const report=(result.rows??result)[0].report;
  assert.equal(report.totals.sales,10500000);
  assert.equal(report.productSummary.find(p=>p.label==="Шинэ үйлчилгээний захиалга").sales,5500000);
  assert.equal(report.productSummary.find(p=>p.productId===1).sales,5000000);
  const filtered=await database.execute(buildReportQuery({...filters,productId:"1"},1));
  assert.equal((filtered.rows??filtered)[0].report.totals.sales,5000000);
});

test("discounted walk-in with no branch capacity, payment, audit and report reconciliation",async()=>{
  role="operator";
  const order=(await post({action:"create",...fixture,date:"2026-12-22",plate:"9999УБА",advance:50000,selection:[{kind:"oil",id:oilId,discountPercent:10},{kind:"egr",id:egrId,discountPercent:20}]},201)).order;
  assert.equal(order.totalPrice,295000);assert.equal(order.balance,245000);
  assert.equal(order.lines[0].listPriceSnapshot,150000);assert.equal(order.lines[0].discountPercent,10);
  assert.equal(order.lines[1].priceSnapshot,160000);
  const second=(await post({action:"create",...fixture,date:"2026-12-22",time:"10:00",plate:"9998УБА",selection:[{kind:"oil",id:oilId}]},201)).order;
  assert.equal(second.totalPrice,150000);
  const report=await expect(orders,"multi-service/orders?from=2026-12-22&to=2026-12-22",undefined,200);
  assert.equal(report.summary.sales,445000);assert.equal(report.summary.collected,50000);assert.equal(report.summary.balance,395000);
  const csv=await orders.GET(request("multi-service/orders?from=2026-12-22&to=2026-12-22&format=csv"));const c=await csv.text();assert.match(c,/Хямдралын дүн/);assert.match(c,/"150000","10","15000","135000"/);
  await assert.rejects(()=>pg.query("update booking_services set discount_percent=100 where booking_id=$1",[order.id]),e=>e.code==="23514");
});
