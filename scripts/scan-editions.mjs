// node --env-file=.env.local scripts/scan-editions.mjs [directory with <workId>.html]
// Reports only IDs and issue codes. No DB writes and no bulk upstream fetches.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAozoraRightsCatalog, resolveAozoraWorkEditionsWithCatalog } from "../lib/aozora-edition.ts";
import { filterAozoraWorksByApprovedScope } from "../lib/aozora-rights-scope.ts";
import { editionBlockReason } from "../lib/edition-readiness.ts";
import { editionEncoding, extractEditionText } from "../lib/aozora-body.ts";
import { splitAozoraTextIntoPages, hasUnresolvedAozoraText } from "../lib/book-layout.ts";

// Read the pinned Noto OpenType full Unicode cmap (format 12).
const font = readFileSync(".local-assets/fonts/NotoSerifCJKjp-Regular.otf");
const u32 = offset => font.readUInt32BE(offset);
const u16 = offset => font.readUInt16BE(offset);
const table = Array.from({length:u16(4)},(_,i)=>12+i*16).find(i=>font.toString("ascii",i,i+4)==="cmap");
if (!table) throw Error("missing cmap");
const base = u32(table+8);
const map = Array.from({length:u16(base+2)},(_,i)=>base+u32(base+8+i*8)).find(i=>u16(i)===12);
if (!map) throw Error("missing format 12");
const covered = new Set();
for(let i=0;i<u32(map+12);i++){
  const at=map+16+12*i;
  for(let cp=u32(at)+(u32(at+8)===0?1:0);cp<=u32(at+4);cp++) covered.add(cp);
}
const url="https://ahxnmkuvdpzctcwcyadl.supabase.co";
if(process.env.SUPABASE_URL!==url) throw Error("staging only");
const response=await fetch(url+"/rest/v1/rpc/get_amuhon_public_aozora_rights_work_ids_v1",{
  method:"POST",redirect:"error",headers:{apikey:process.env.SUPABASE_SECRET_KEY,"content-type":"application/json"},body:"{}",
});
if(!response.ok) throw Error("ledger unavailable");
const catalog=await resolveAozoraRightsCatalog();
const works=filterAozoraWorksByApprovedScope(catalog.works,await response.json());
const counts={works:works.length,metadataBlocked:0,scanned:0,unavailable:0,flagged:0};
const dir=process.argv[2];
for(const work of works){
  if(editionBlockReason(work)){counts.metadataBlocked++;continue}
  let text;
  if(dir){
    const path=join(dir,work.id+".html");
    if(!existsSync(path)) continue;
    const bytes=readFileSync(path);
    text=extractEditionText(bytes,editionEncoding(bytes,""),true);
  }else{
    if(!["000060","000061","060556","061619","060640","000456"].includes(work.id))continue;
    await resolveAozoraWorkEditionsWithCatalog([work.id],fetch,false,(bytes,type)=>{
      text=extractEditionText(bytes,editionEncoding(bytes,type),true);
    });
  }
  if(!text){counts.unavailable++;continue}
  counts.scanned++;
  const pages=splitAozoraTextIntoPages(text,1);
  const issues=[];
  if(hasUnresolvedAozoraText(pages)) issues.push("gaiji-or-overflow");
  if(/〔画像|�/u.test(text))issues.push("illustration-or-encoding");
  if(/(?<!※)［＃/u.test(text))issues.push("review-annotations");
  if(pages.some(p=>p.columns.some(c=>c.some(u=>!u.gaijiImage&&
    Array.from(u.text+(u.ruby??"")).some(ch=>!covered.has(ch.codePointAt(0))&&!/\s/u.test(ch))))))issues.push("check-font");
  if(issues.length) counts.flagged++;
  console.log(work.id,issues.join(",")||"checked");
}
console.log(counts);
