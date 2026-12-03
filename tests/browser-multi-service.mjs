import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import postgres from "postgres";
const base="http://localhost:3000";
const password=process.env.BROWSER_FIXTURE_PASSWORD;
if(!password||process.env.DATABASE_URL!=="postgres://browser_test:browser_test@localhost:5432/browser_test")throw Error("Refusing non-isolated environment");
const db=postgres(process.env.DATABASE_URL,{ssl:{ca:process.env.DATABASE_SSL_CA,rejectUnauthorized:true},max:1});
const browser=await chromium.launch({headless:true});
const out="browser-evidence";
await mkdir(out,{recursive:true});
const results=[],errors=[];
const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Ulaanbaatar"}).format(new Date());
const context=await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true});
const page=await context.newPage();
page.setDefaultTimeout(25000);
page.on("pageerror",e=>errors.push(String(e)));
const money=v=>new Intl.NumberFormat("mn-MN").format(v)+"₮";
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const selectNamed=(p,name)=>p.locator("label").filter({hasText:new RegExp("^"+name)}).locator("select");
const panel=(p,name)=>p.locator(".multi-service-panel").filter({has:p.getByRole("heading",{name,exact:true})});
const dashboard=p=>panel(p,"Тос, EGR болон хосолсон захиалга");
const form=p=>p.getByRole("region",{name:"Олон үйлчилгээний захиалга"});
const visible=async l=>{await l.waitFor({state:"visible"});};
async function login(p,role){
  await p.goto(base+"/login");
  await p.getByLabel("Имэйл хаяг").fill(role+"@browser-test.invalid");
  await p.getByLabel("Password",{exact:true}).fill(password);
  const [resp]=await Promise.all([p.waitForResponse(r=>r.url().endsWith("/api/auth/login")&&r.request().method()==="POST"),button(p,"Нэвтрэх").click()]);
  assert.equal(resp.status(),200,"Login HTTP status");
  await p.waitForURL(base+"/");
  await visible(dashboard(p));
}
async function nav(p,name){
  await button(p.locator("#desktop-navigation"),name).click();
}
async function post(p,endpoint,action,click,status=200){
  const [resp]=await Promise.all([p.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==="POST"&&r.request().postDataJSON().action===action),click()]);
  const data=await resp.json();
  assert.equal(resp.status(),status,JSON.stringify(data));
  return data;
}
async function check(name,fn){
  try{await fn();results.push({name,status:"PASS"});console.log("PASS:",name);}
  catch(e){results.push({name,status:"FAIL",error:String(e)});console.error("FAIL:",name,String(e));await page.screenshot({path:out+"/failure.png",fullPage:true}).catch(()=>{});await writeFile(out+"/failure-dom.html",await page.content()).catch(()=>{});throw e;}
}
let oilId,egrId,oilOrder,egrOrder,mixedOrder;
async function newOrder(p,plate,selection,advance=0,time="09:00",status=201){
  await nav(p,"Хяналтын самбар");
  await nav(p,"Шинэ захиалга");
  await button(p,"Тос, EGR болон хосолсон үйлчилгээ").click();
  const f=form(p);await visible(f);
  await f.getByLabel("Овог, нэр *",{exact:true}).fill("Browser fixture");
  await f.getByLabel("Утас *",{exact:true}).fill("99110000");
  await f.getByLabel("Улсын дугаар *",{exact:true}).fill(plate);
  await f.getByLabel("Марк, загвар *",{exact:true}).fill("Toyota Prius");
  await f.getByLabel("Үйлдвэрлэсэн он *",{exact:true}).fill("2020");
  await f.getByLabel("Өдөр",{exact:true}).fill(date);
  await f.getByLabel("Цаг",{exact:true}).fill(time);
  if(selection.includes("lpg"))await selectNamed(f,"LPG суурилуулалт").selectOption({label:"LPG fixture — "+money(5000000)});
  if(selection.includes("oil")){
    await selectNamed(f,"Тос, масло солих").selectOption(String(oilId));
    await f.getByLabel("Гүйлт (км)",{exact:true}).fill("120000");
    await f.getByLabel("Тосны нэр",{exact:true}).fill("Fixture oil");
    await f.getByLabel("Зуурамтгай чанар",{exact:true}).fill("0W-20");
    await f.getByLabel("Хэмжээ (литр)",{exact:true}).fill("4.2");
    await f.getByLabel("Тосны шүүр",{exact:true}).check();
    await f.getByLabel("Дараагийн солих гүйлт",{exact:true}).fill("125000");
  }
  if(selection.includes("egr")){
    await selectNamed(f,"EGR цэвэрлэгээ").selectOption(String(egrId));
    await f.getByLabel("EGR клапан",{exact:true}).check();
  }
  await f.getByLabel("Урьдчилгаа",{exact:true}).fill(String(advance));
  let total=(selection.includes("oil")?150000:0)+(selection.includes("egr")?200000:0)+(selection.includes("lpg")?5000000:0);
  if(selection.length===1&&selection[0]==="egr"){await f.getByLabel("Хямдрал тооцох — EGR цэвэрлэгээ",{exact:true}).check();await f.getByLabel("Хямдралын хувь (%) — EGR цэвэрлэгээ",{exact:true}).fill("10");total-=20000;assert.equal(await f.getByLabel("Хямдралын дүн",{exact:true}).inputValue(),money(20000));}
  assert.equal(await f.getByLabel("Нийт үнэ",{exact:true}).inputValue(),money(total));
  assert.equal(await f.getByLabel("Үлдэгдэл",{exact:true}).inputValue(),money(total-advance));
  if(selection.length===3)await p.screenshot({path:out+"/mixed-form.png",fullPage:true});
  const data=await post(p,"/api/multi-service/orders","create",()=>button(f,"Захиалга баталгаажуулах").click(),status);
  if(status===201){await visible(dashboard(p));await visible(dashboard(p).getByText(plate+" · Toyota Prius",{exact:true}));assert.equal(data.order.totalPrice,total);return data.order;}
  await visible(f.getByRole("alert"));return data;
}
async function openCard(p,plate){
  const card=dashboard(p).locator("article").filter({hasText:plate});await visible(card);
  const head=card.locator(".multi-service-order-head");
  if(await head.getAttribute("aria-expanded")!=="true")await head.click();
  return card;
}
try{
  await check("1. Admin login, create catalog without capacity settings through browser",async()=>{
    await login(page,"admin");
    await nav(page,"Эрхийн тохиргоо");
    const cat=panel(page,"Үйлчилгээний каталог");
    await visible(cat);assert.equal(await panel(page,"Үйлчилгээний хүчин чадал").count(),0);
    for(const [kind,name,price,duration] of [["oil","Oil fixture",150000,30],["egr","EGR fixture",200000,60]]){
      await selectNamed(cat,"Үйлчилгээний төрөл").selectOption(kind);
      await cat.getByLabel("Үйлчилгээний нэр",{exact:true}).fill(name);
      await cat.getByLabel("Үнэ (₮)",{exact:true}).fill(String(price));
      await cat.getByLabel("Хугацаа (минут)",{exact:true}).fill(String(duration));
      await cat.getByLabel("Идэвхтэй",{exact:true}).check();
      const data=await post(page,"/api/multi-service","save_catalog",()=>button(cat,"Нэмэх").click(),201);
      if(kind==="oil")oilId=data.service.id;else egrId=data.service.id;
      await visible(cat.getByText(name,{exact:true}));
    }
    await page.screenshot({path:out+"/admin-catalog.png",fullPage:true});
  });
  await check("2. Operator creates oil, EGR, mixed orders; discount and duplicate rejection",async()=>{
    await context.clearCookies();await login(page,"operator");
    await nav(page,"Шинэ захиалга");
    await button(page,"Тос, EGR болон хосолсон үйлчилгээ").click();
    const lookupForm=form(page);
    assert.equal(await lookupForm.locator("input:not([type=hidden])").first().getAttribute("maxlength"),"20");
    assert.equal(await lookupForm.locator("input:not([type=hidden])").first().evaluate(el=>el.closest("label")?.textContent?.trim()),"Улсын дугаар *");
    await lookupForm.getByLabel("Улсын дугаар *",{exact:true}).fill("9199 уба");
    await visible(lookupForm.getByText(/Өмнөх бүртгэл олдлоо/));
    assert.equal(await lookupForm.getByLabel("Овог, нэр *",{exact:true}).inputValue(),"Legacy fixture");
    assert.equal(await lookupForm.getByLabel("Утас *",{exact:true}).inputValue(),"99119999");
    assert.equal(await lookupForm.getByLabel("Марк, загвар *",{exact:true}).inputValue(),"Legacy fixture");
    assert.equal(await lookupForm.getByLabel("Үйлдвэрлэсэн он *",{exact:true}).inputValue(),"2020");
    await lookupForm.getByLabel("Овог, нэр *",{exact:true}).fill("Manual edit");
    await lookupForm.getByLabel("Улсын дугаар *",{exact:true}).fill("9198УБА");
    await visible(lookupForm.getByText(/Өмнөх бүртгэл олдсонгүй/));
    assert.equal(await lookupForm.getByLabel("Овог, нэр *",{exact:true}).inputValue(),"Manual edit");
    assert.equal(await lookupForm.getByLabel("Утас *",{exact:true}).inputValue(),"");
    await nav(page,"Хяналтын самбар");
    oilOrder=await newOrder(page,"9101УБА",["oil"],0,"09:00");
    egrOrder=await newOrder(page,"9102УБА",["egr"],0,"10:00");
    mixedOrder=await newOrder(page,"9103УБА",["lpg","oil","egr"],500000,"11:00");
    const duplicate=await newOrder(page,"9103УБА",["oil"],0,"11:00",409);assert.ok(duplicate.error);
    await nav(page,"Хяналтын самбар");await visible(dashboard(page));
    const stored=await db`select plate,capacity_slot,total_price,advance from bookings where is_multi_service order by plate`;
    assert.equal(stored.length,3);assert.equal(stored[0].capacity_slot,null);assert.equal(stored[2].capacity_slot,1);assert.equal(stored[2].total_price,5350000);
    await page.screenshot({path:out+"/dashboard.png",fullPage:true});
  });
  await check("3. Actual workflow, payment, reschedule and cancellation",async()=>{
    let card=await openCard(page,"9101УБА");
    await post(page,"/api/multi-service/orders","step",()=>card.getByLabel("Тос, шүүр сольсон").click());
    await card.getByLabel("Тос, шүүр сольсон").filter({visible:true}).waitFor();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll(".multi-service-order")).some(c=>c.textContent.includes("9101УБА")&&Array.from(c.querySelectorAll("input[type=checkbox]")).some(i=>i.checked&&!i.disabled)));
    card=await openCard(page,"9101УБА");
    await post(page,"/api/multi-service/orders","step",()=>card.getByLabel("Шалгаж хүлээлгэн өгсөн").click());
    card=await openCard(page,"9101УБА");
    await visible(card.getByText("Тос, масло солих · Дууссан",{exact:true}));
    card=await openCard(page,"9103УБА");
    await card.getByLabel("Төлбөр авах",{exact:true}).fill("100000");
    await post(page,"/api/multi-service/orders","payment",()=>button(card,"Төлбөр бүртгэх").click());
    card=await openCard(page,"9103УБА");
    await visible(card.getByText("Үлдэгдэл "+money(4750000),{exact:true}));
    card=await openCard(page,"9102УБА");
    await button(card,"Хуваарь өөрчлөх").click();
    await card.getByLabel("Цаг",{exact:true}).fill("13:00");
    await post(page,"/api/multi-service/orders","reschedule",()=>button(card,"Хадгалах").click());
    card=await openCard(page,"9102УБА");await visible(card.getByText(/13:00/));
    page.once("dialog",d=>d.accept());
    await post(page,"/api/multi-service/orders","cancel",()=>button(card,"Захиалга цуцлах").click());
    card=await openCard(page,"9102УБА");await visible(card.getByText(/Цуцлагдсан/).first());
    await page.screenshot({path:out+"/workflow.png",fullPage:true});
  });
  await check("4. Reports CSV, schedule and vehicle history",async()=>{
    await nav(page,"Тайлан");
    const report=panel(page,"Шинэ төрлийн захиалгын үйлчилгээ тус бүрийн борлуулалт");
    await visible(report);
    await visible(report.getByText("Борлуулалт "+money(5500000),{exact:false}).last());
    const [download]=await Promise.all([page.waitForEvent("download"),button(report,"Үйлчилгээний дэлгэрэнгүй CSV татах").click()]);
    await download.saveAs(out+"/service-sales.csv");
    await page.screenshot({path:out+"/reports.png",fullPage:true});
    await nav(page,"Цагийн хуваарь");await visible(panel(page,"Тос, EGR болон хосолсон ажлын хуваарь"));
    await nav(page,"Хяналтын самбар");const d=dashboard(page);
    await d.getByLabel("Автомашины үйлчилгээний түүх",{exact:true}).fill("9199УБА");
    await button(d,"Хайх").click();
    await visible(d.getByText("Өмнөх LPG үйлчилгээний түүх",{exact:true}));
    await visible(d.getByText(/Legacy fixture/));
    const [row]=await db`select sum(total_price)::int as sales,sum(advance+final_paid)::int as paid from bookings where is_multi_service and status not in ('Цуцлагдсан','cancelled')`;
    assert.equal(row.sales,5500000);assert.equal(row.paid,600000);
  });
  await check("5. Mechanic read-only, no money, phone/tablet/desktop widths",async()=>{
    await context.clearCookies();await login(page,"mechanic");
    let card=await openCard(page,"9103УБА");
    assert.equal(await card.getByText(/Үлдэгдэл/).count(),0);
    assert.equal(await card.getByRole("button",{name:"Төлбөр бүртгэх"}).count(),0);
    assert.ok(await card.getByRole("checkbox").first().isDisabled());
    const api=await page.evaluate(async()=>{const r=await fetch("/api/multi-service/orders");return r.json();});
    assert.ok(api.orders.every(o=>o.totalPrice===undefined&&o.lines.every(l=>l.priceSnapshot===undefined)));
    for(const width of [390,768,1024,1440]){
      await page.setViewportSize({width,height:900});
      const dimensions=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
      assert.ok(dimensions.scroll<=dimensions.width+2,JSON.stringify(dimensions));
      await page.screenshot({path:out+"/mechanic-"+width+".png",fullPage:true});
    }
    assert.deepEqual(errors,[]);
  });
}finally{
  await writeFile(out+"/results.json",JSON.stringify({results,errors},null,2));
  await browser.close();await db.end();
}
