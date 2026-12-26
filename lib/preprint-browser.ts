import { bookLayoutKey, loadBookData, type BookData } from "./book.ts";
import { isSubmissionPageCount } from "./production.ts";

const LAST = "amuhon-preprint-id";
const PENDING = "amuhon-preprint-pending";
const ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const changed = "本の内容が変わりました。完成画面からもう一度お進みください。";

export function preprintSelection(book: BookData, preview: {
  worksKey?: string; coverKey?: string; sourceHashes?: string[]; bodyPdfPageCount?: number;
}) {
  if (preview.worksKey !== bookLayoutKey(book) || preview.coverKey !== JSON.stringify([book.coverStyle,book.coverColor]) ||
      !isSubmissionPageCount(preview.bodyPdfPageCount ?? -1) || !Array.isArray(preview.sourceHashes) ||
      preview.sourceHashes.length !== book.works.length ||
      preview.sourceHashes.some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw Error(changed);
  return {
    book: {title:book.title,editor:book.editor,coverStyle:book.coverStyle,coverColor:book.coverColor,
      ...(book.editorNotes ? {editorNotes:book.editorNotes} : {}),
      works:book.works.map(({id,xhtmlUrl}) => ({id,expectedXhtml:xhtmlUrl}))},
    declaredBodyPdfPageCount:preview.bodyPdfPageCount, sourceHashes:preview.sourceHashes,
  };
}

export async function currentEdition(book = loadBookData()) {
  const preview = JSON.parse(sessionStorage.getItem("amuhon-cover-page-count") ?? "{}");
  const selection = preprintSelection(book,preview);
  const bytes = new TextEncoder().encode(JSON.stringify(selection));
  const hash = await crypto.subtle.digest("SHA-256",bytes);
  const digest = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,"0")).join("");
  return {selection,digest};
}

export async function preprintAction(id:string, action:string, data:Record<string,unknown>={}) {
  if (!ID.test(id)) throw Error(changed);
  const response = await fetch("/api/orders/"+id+"/preprint",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...data}),
    credentials:"same-origin",signal:AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error("前の注文または決済状態を確認できません。再注文せず、注文状況をご確認ください。");
  return response.json();
}

export async function preprintStatus(id:string) {
  if (!ID.test(id)) throw Error(changed);
  const response = await fetch("/api/orders/"+id+"/status",{cache:"no-store",signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error("注文状況を取得できません。前回と同じブラウザーで再確認してください。");
  return response.json();
}

export async function checkCurrentEdition(id:string) {
  const {digest} = await currentEdition();
  const status = await preprintStatus(id);
  if (localStorage.getItem(LAST) !== id || status.digest !== digest ||
      !status.canCheckout || !status.filesVerified || !status.deliveryConfirmed) throw Error(changed);
}

export async function startOrResume(book: BookData) {
  const {selection,digest} = await currentEdition(book);
  async function start() {
    if ((await currentEdition()).digest !== digest) throw Error(changed);
    const last = localStorage.getItem(LAST);
    if (last) {
      const status = await preprintStatus(last);
      if (status.digest === digest && status.preparation !== "expired") return {id:last,digest};
      if (status.status !== "paid") {
        const closed = await preprintAction(last,"retire");
        if (!closed.retired) throw Error("前の注文の入金状況をご確認ください。");
      }
    }
    let pending = JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
    if (pending?.digest !== digest) {
      pending = {digest,idempotencyKey:crypto.randomUUID(),resumeSecret:
        Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("")};
      sessionStorage.setItem(PENDING,JSON.stringify(pending));
    }
    const response = await fetch("/api/orders",{method:"POST",credentials:"same-origin",
      headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(125000),
      body:JSON.stringify({...selection,idempotencyKey:pending.idempotencyKey,resumeSecret:pending.resumeSecret})});
    const result = await response.json();
    if (!response.ok || !ID.test(result.order?.id)) throw Error(result.error ?? "注文情報を保存できませんでした。");
    localStorage.setItem(LAST,result.order.id);
    sessionStorage.removeItem(PENDING);
    return {id:result.order.id as string,digest};
  }
  return navigator.locks ? navigator.locks.request("amuhon-preprint",start) : start();
}
