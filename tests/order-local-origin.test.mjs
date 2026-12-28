import test from "node:test";
import assert from "node:assert/strict";
import {validOrderPostOrigin,expectedOrderOrigin} from "../lib/order-checkout-server.ts";
test("local test orders bind browser origin to actual loopback host and port",t=>{
 const saved={...process.env};
 t.after(()=>{process.env=saved});
 Object.assign(process.env,{NODE_ENV:"development",STRIPE_MODE:"test",ORDER_APP_ORIGIN:"http://127.0.0.1:3001"});
 const req=(host="localhost:3000",extra={},port=3000)=>new Request("http://localhost:"+port+"/api/orders",{headers:{host,origin:"http://"+host,"sec-fetch-site":"same-origin",...extra}});
 for(const host of ["localhost:3000","127.0.0.1:3000","127.0.0.1:3001"]){
 const r=req(host,{"x-forwarded-host":host,"x-forwarded-port":host.split(":")[1],"x-forwarded-proto":"http"},host.split(":")[1]);
 assert.ok(validOrderPostOrigin(r));assert.equal(expectedOrderOrigin(r),"http://"+host);
 }
 for(const headers of [{origin:"http://127.0.0.1:3001"},{origin:"http://127.0.0.1:3000"},{origin:"null"},{host:"example.org:3000"},{"sec-fetch-site":"cross-site"},{"x-forwarded-host":"external.invalid"},{"x-forwarded-port":"3001"},{"x-forwarded-proto":"https"},{forwarded:"host=external.invalid"}])assert.equal(validOrderPostOrigin(req(undefined,headers)),false);
 process.env.NODE_ENV="production";
 assert.equal(validOrderPostOrigin(req()),false);
});
