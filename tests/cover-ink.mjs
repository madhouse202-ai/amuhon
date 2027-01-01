import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {chromium} from "playwright-core";
const moduleUrl=(name,dep="")=>{
  const js=ts.transpile(readFileSync("lib/"+name+".ts","utf8"),{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022});
  return "data:text/javascript;base64,"+Buffer.from(js.replace("./production.ts",dep)).toString("base64");
};
const browser=await chromium.launch({channel:"chrome",args:["--disable-background-networking"]});
try {
  const page=await browser.newPage();
  await page.route("**/*",route=>route.request().url().endsWith("/covers/botanical-letterpress.png")
    ?route.fulfill({path:"public/covers/botanical-letterpress.png",contentType:"image/png"})
    :route.fulfill({body:"<html></html>",contentType:"text/html"}));
  await page.goto("http://localhost/");
  const rows=await page.evaluate(async url=>{
    const {renderSpreadCoverPng}=await import(url);
    const fill=CanvasRenderingContext2D.prototype.fillText;
    let ink,lines;
    CanvasRenderingContext2D.prototype.fillText=function(text,x,y){
      if(!ink){
        const c=document.createElement("canvas");
        c.width=this.canvas.width+800;c.height=this.canvas.height+800;ink=c.getContext("2d");
      }
      ink.font=this.font;ink.textAlign=this.textAlign;ink.textBaseline=this.textBaseline;
      fill.call(ink,text,x+400,y+400);
      lines.push(text);
      fill.call(this,text,x,y);
    };
    for(const style of ["classic","free","botanical"]) {
      for(const color of style==="botanical"?["red","blue","green"]:["red"]){
        let expected;
        for(const dpi of [96,350]){
          ink=null; lines=[];
          const book={title:"旅の小さな記録",coverTitle:"旅の小さな\n記録",editor:"編者",coverStyle:style,coverColor:color};
          await renderSpreadCoverPng(book,500,true,dpi);
          if(lines[0]!=="旅の小さな" || lines[1]!=="記録" || lines.join("").includes("\n")) throw Error("cover break");
          if(expected && expected!==JSON.stringify(lines)) throw Error("print differs");
          expected=JSON.stringify(lines);
        }
      }
    }
    const results=[];
    for(const style of ["classic","free","botanical"])for(const pages of [24,500])for(const n of [1,25,100]){
      ink=null;lines=[];
      const title="書名".repeat(n),editor="編者".repeat(n);
      let blob;
      try{blob=await renderSpreadCoverPng({title,editor,coverStyle:style,coverColor:"red"},pages,true,350);}
      catch(e){results.push({style,pages,n,error:e.message});continue;}
      const bitmap=await createImageBitmap(blob);
      const w=bitmap.width,h=bitmap.height;
      const pixels=ink.getImageData(0,0,w+800,h+800).data;
      let outside=0,spine=0,front=0;
      for(let i=3;i<pixels.length;i+=4)if(pixels[i]){
        const x=((i>>2)%(w+800)-400)*25.4/350,y=(Math.floor((i>>2)/(w+800))-400)*25.4/350;
        if(y<6||y>148)outside++;
        else if(x>=6&&x<=105)front++;
        else if(x>=109&&x<=107+pages*.06+.5)spine++;
        else outside++;
      }
      results.push({style,pages,n,outside,spine,front,whole:lines.join("").startsWith(title+editor)});
      bitmap.close();
    }
    return results;
  },moduleUrl("cover-renderer",moduleUrl("production")));
  console.log(rows.map(r=>[r.style,r.pages,r.n,r.error?.slice(0,3)??r.outside]));
  for(const r of rows){
    if(r.pages===500 && r.n>1) assert.match(r.error??"",r.n===25?/背/:/背|安全領域/);
    else if(r.n===100) assert.ok(r.error || (r.whole&&r.outside===0));
    else assert.ok(r.whole&&r.front>0&&r.outside===0&&(r.pages===24?r.spine===0:r.spine>0));
  }
} finally { await browser.close(); }
