import test from "node:test";
import assert from "node:assert/strict";
import { canSelectEdition, editionBlockReason } from "../lib/edition-readiness.ts";

test("incomplete editions stop before selection, without blocking another edition", () => {
  for (const id of ["000362","000409","000457","000860","000790","000547","000548","000706"]) {
    const missingXhtml = ["000547","000548","000706"].includes(id);
    const work = { id, textUrl: missingXhtml ? "text" : "",
      xhtmlUrl: missingXhtml ? "" : id === "000790" ? "https://www.aozora.gr.jp/cards/000148/files/790.html" : "http://example.invalid" };
    assert.ok(editionBlockReason(work));
    assert.equal(canSelectEdition(work,"ready"),false);
    const updated = { ...work, textUrl: "text", xhtmlUrl: "html" };
    for (const state of ["idle","loading","error"]) assert.equal(canSelectEdition(updated,state),false);
    assert.equal(canSelectEdition(updated,"ready"),true);
  }
});
