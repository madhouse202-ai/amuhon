import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { checkedTextTotal, MAX_XHTML_BYTES } from "./print-limits.ts";
import { editionEncoding, extractEditionText } from "./aozora-body.ts";
import type { BookData } from "./book.ts";
import { parseAozoraCommercialRightsSnapshot } from "./aozora-commercial-rights-schema.ts";
import { isAozoraSaleCandidate } from "./aozora-commercial-rights.ts";
import { getCurrentAozoraRightsPolicyBinding } from "./aozora-rights-policy.ts";

export function freezeEdition(bytes: Uint8Array, contentType: string) {
  return {
    encoding: editionEncoding(bytes, contentType),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    gzip: gzipSync(bytes).toString("base64"),
  };
}

export function measureEditionText(bytes: Uint8Array, encoding: string, previous: number) {
  const text=extractEditionText(bytes,encoding,true);
  if (!text?.trim()) throw Error("invalid_snapshot");
  return {text,total:checkedTextTotal(previous,Buffer.byteLength(text))};
}

export function frozenWorkTexts(book: BookData, sources: unknown) {
  try {
    if (!Array.isArray(sources) || sources.length !== book.works.length) throw Error();
    const policy = getCurrentAozoraRightsPolicyBinding();
    let total = 0;
    return book.works.map((work, index) => {
      const item = sources[index];
      const rights = parseAozoraCommercialRightsSnapshot(work.catalogRights);
      if (!rights || !isAozoraSaleCandidate(rights.classification, rights) ||
          rights.policy?.policyId !== policy.policyId || rights.policy.policyVersion !== policy.policyVersion ||
          rights.policy.policySha256 !== policy.policySha256 || !/^[a-f0-9]{64}$/.test(rights.workFactsSha256 ?? "") ||
          !item || !["utf-8", "shift_jis"].includes(item.encoding) || item.sha256 !== work.sourceSha256) throw Error();
      const bytes = gunzipSync(Buffer.from(item.gzip, "base64"), { maxOutputLength: MAX_XHTML_BYTES });
      if (createHash("sha256").update(bytes).digest("hex") !== work.sourceSha256) throw Error();
      const measured=measureEditionText(bytes,item.encoding,total);
      total=measured.total;
      return { id: work.id, title: work.title, author: work.author, text:measured.text };
    });
  } catch {
    throw new Error("invalid_snapshot");
  }
}
