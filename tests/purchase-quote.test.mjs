import assert from "node:assert/strict";
import test from "node:test";
import { sameQuote, verifiedQuote } from "../lib/purchase-quote.ts";
import { CURRENT_ORDER_PRICE_VERSION } from "../lib/order-pricing.ts";

const edition = {id:"one",digest:"a".repeat(64),pages:52};
const state = {
  digest:edition.digest,status:"draft",review:false,deliveryConfirmed:false,canCheckout:false,
  filesVerified:true,priceConsistent:true,currency:"JPY",pricingVersion:CURRENT_ORDER_PRICE_VERSION,
  pageCount:52,quotedAmountYen:1980,amountYen:null,
};

test("a verified DB quote precedes delivery without authorizing Checkout",()=>{
  const quote=verifiedQuote(edition,state);
  assert.equal(quote.amount,1980);
  assert.equal(sameQuote(quote,verifiedQuote(edition,{...state,status:"preparing",deliveryConfirmed:true})),true);
  for(const change of [{id:"two"},{pages:54},{version:"old"},{amount:10},{digest:"b".repeat(64)}]){
    assert.equal(sameQuote(quote,{...quote,...change}),false);
  }
});

test("unknown, held, stale, unverified and inconsistent quotes stop purchase",()=>{
  for(const change of [{status:"paid"},{review:true},{review:undefined},{deliveryConfirmed:true},
    {filesVerified:false},{digest:"wrong"},{currency:"USD"},{priceConsistent:false},
    {pricingVersion:"old"},{quotedAmountYen:2000},{amountYen:2000},{pageCount:54}]){
    assert.throws(()=>verifiedQuote(edition,{...state,...change}));
  }
});

test("only even submission pages and matching boundary prices pass",()=>{
  for(const [pages,amount] of [[24,1480],[50,1480],[52,1980],[100,1980],[102,2280],[500,4780],[22,null],[101,null],[502,null]]){
    const get=()=>verifiedQuote({...edition,pages},{...state,pageCount:pages,quotedAmountYen:amount});
    if(amount===null) assert.throws(get);
    else assert.equal(get().amount,amount);
  }
});
