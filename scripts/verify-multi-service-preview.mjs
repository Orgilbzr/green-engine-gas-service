// Preview-only test gate. This never uses DATABASE_URL or production data.
import {spawnSync} from "node:child_process";
if(["feature/multi-service-booking","feature/service-simplification-discounts"].includes(process.env.VERCEL_GIT_COMMIT_REF)||process.env.RUN_MULTI_SERVICE_CHECKS==="true"){
  const groups=[
    ["1. Pricing and domain rules",["tests/multi-service-domain.test.mjs"]],
    ["2. Migration, access, lifecycle, accounting and UI contracts",["tests/multi-service-integration.test.mjs"]],
    ["3. Legacy booking and payment regression",["tests/input-validation.test.mjs","tests/booking-payment.test.mjs"]],
    ["4. Legacy dashboard and service regression",["tests/dashboard-summary-route.test.mjs","tests/service-regression.test.mjs"]],
    ["5. Existing migration safety and process regression",["tests/service-migration-safety.test.mjs","tests/service-process.test.mjs"]]
  ];
  const isolatedEnv={...process.env};
  for(const key of Object.keys(isolatedEnv))if(/DATABASE_URL|SUPABASE|ADMIN_PASSWORD|AUTH_SECRET|VERCEL_TOKEN/i.test(key))delete isolatedEnv[key];
  const failed=[];
  for(const [label,files] of groups){
    console.log("\n=== "+label+" ===");
    const result=spawnSync(process.execPath,["--test","--test-concurrency=1",...files],{stdio:"inherit",env:isolatedEnv});
    if(result.error||result.status!==0){console.error("FAILED: "+label);failed.push(label);}
    else console.log("PASS: "+label);
  }
  if(failed.length){console.error("Verification gate failed: "+failed.join("; "));process.exit(1);}
  console.log("All five verification groups passed. Starting Next.js build.");
}
