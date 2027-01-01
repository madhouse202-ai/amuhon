import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { splitAozoraTextIntoPages, hasUnresolvedAozoraText } from "../lib/book-layout.ts";

test("bisected rectangle is one image unit and unknown notes still block",()=>{
  const pages=splitAozoraTextIntoPages("前※［＃垂直二等分線のある白い長方形、4-3］後",1);
  assert.equal(hasUnresolvedAozoraText(pages),false);
  const unit=pages[0].columns.flat().find(x=>x.gaijiImage);
  assert.equal(unit.advanceEm,1);
  const svg=readFileSync(new URL("../public"+unit.gaijiImage.src,import.meta.url),"utf8");
  assert.match(svg, /<svg [^>]*width="16" height="16"/u);
  assert.equal(unit.gaijiImage.src,"/aozora-gaiji/bisected-rectangle.svg");
  assert.equal(hasUnresolvedAozoraText(splitAozoraTextIntoPages("※［＃別の長方形、4-3］",1)),true);
});
