import { bookLayoutKey, editionBibliography, loadBookData, type BookData } from "./book.ts";
import { isSubmissionPageCount } from "./production.ts";

const LAST = "amuhon-preprint-id";
const PREVIEW = "amuhon-preprint-version";
const PENDING = "amuhon-preprint-pending";
const ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const changed = "本の内容が変わりました。完成画面からもう一度お進みください。";

export function resumeMessage(state?:string) {
  switch (state) {
    case "review": return "運営者が入金記録を確認します。お支払いをやり直さずにお待ちください。";
    case "unknown": return "入金状況を確認できません。再決済せず、時間をおいて状況をご確認ください。";
    case "pending": return "お支払いの確認中です。再決済せず、しばらくして状況をご確認ください。";
    case "open": return "前回のお支払い画面から続けられます。";
    case "retry": return "前回のお支払い期限が切れ、未入金を確認しました。同じ注文でお支払いに進めます。";
    case "ready": case "legacy": return "本の内容と金額をご確認ください。";
    default: return "注文状況を確認しています。";
  }
}

export function preprintSelection(book: BookData, preview: {
  worksKey?: string; coverKey?: string; sourceHashes?: string[]; bodyPdfPageCount?: number;
}) {
  if (preview.worksKey !== bookLayoutKey(book) || preview.coverKey !== JSON.stringify([book.coverStyle,book.coverColor]) ||
      typeof preview.bodyPdfPageCount!=="number" || !isSubmissionPageCount(preview.bodyPdfPageCount) || !Array.isArray(preview.sourceHashes) ||
      preview.sourceHashes.length !== book.works.length ||
      preview.sourceHashes.some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw Error(changed);
  return {
    book: {title:book.title,editor:book.editor,coverStyle:book.coverStyle,coverColor:book.coverColor,
      ...(book.coverTitle ? {coverTitle:book.coverTitle} : {}),
      ...(book.editorNotes ? {editorNotes:book.editorNotes} : {}),
      works:book.works.map(w => ({id:w.id,expectedXhtml:w.xhtmlUrl,expectedBibliography:editionBibliography(w)}))},
    declaredBodyPdfPageCount:preview.bodyPdfPageCount, sourceHashes:preview.sourceHashes,
  };
}

export async function currentEdition(book = loadBookData()) {
  const saved = sessionStorage.getItem("amuhon-cover-page-count");
  const fallback = saved===null ? JSON.parse(localStorage.getItem(PREVIEW) ?? "null") : null;
  const preview = fallback ? {...fallback,worksKey:bookLayoutKey(book),coverKey:JSON.stringify([book.coverStyle,book.coverColor])}
    : JSON.parse(saved ?? "{}");
  const selection = preprintSelection(book,preview);
  const bytes = new TextEncoder().encode(JSON.stringify(selection));
  const hash = await crypto.subtle.digest("SHA-256",bytes);
  const digest = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,"0")).join("");
  if (fallback && (fallback.id!==localStorage.getItem(LAST) || fallback.digest!==digest)) throw Error(changed);
  return {selection,digest,restored:Boolean(fallback)};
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
  const response = await fetch("/api/orders/"+id+"/status",{method:"POST",credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(30000)});
  if (!response.ok) throw Error("注文状況を取得できません。前回と同じブラウザーで再確認してください。");
  return response.json();
}

export async function checkCurrentEdition(id:string) {
  const {digest} = await currentEdition();
  const status = await preprintStatus(id);
  if (localStorage.getItem(LAST) !== id || status.digest !== digest ||
      !status.canCheckout || !status.filesVerified || !status.deliveryConfirmed) throw Error(changed);
  return status;
}

export class ReplacementRequired extends Error {
  readonly orderId: string;
  constructor(orderId: string) {
    super("前の未決済の本があります。今回の内容で進むと、前の注文を取り消して再確認します。");
    this.orderId = orderId;
  }
}

export async function startOrResume(book: BookData, replaceOrderId?: string | null) {
  const {selection,digest,restored} = await currentEdition(book);
  function remember(id:string) {
    localStorage.setItem(PREVIEW,JSON.stringify({id,digest,sourceHashes:selection.sourceHashes,
      bodyPdfPageCount:selection.declaredBodyPdfPageCount}));
    return {id,digest,pages:selection.declaredBodyPdfPageCount};
  }
  async function start() {
    if ((await currentEdition()).digest !== digest) throw Error(changed);
    const last = localStorage.getItem(LAST);
    let replacementKey: string | undefined;
    if (last) {
      const status = await preprintStatus(last);
      if (status.preparation==="retired") {
        if(status.replacementDigest!==digest || !ID.test(status.replacementKey)) throw Error(changed);
        replacementKey=status.replacementKey;
      } else if (status.digest === digest && status.preparation !== "expired") return remember(last);
      else if (restored || status.review || ["unknown","pending","review"].includes(status.resumeState) ||
        ((status.status==="paid" || status.resumeState==="paid") && status.previouslyPaid!==true))
        throw Error("前の注文を確認中です。再決済せず注文状況をご確認ください。");
      else if (status.status !== "paid") {
        if (replaceOrderId !== undefined && replaceOrderId !== last) throw new ReplacementRequired(last);
        // Persist the preview before either response can be lost. Only the DB proves retirement.
        remember(last);
        const closed = await preprintAction(last,"retire",{digest});
        if (closed.retired!==true || !ID.test(closed.replacementKey)) throw Error("前の注文の入金状況をご確認ください。");
        replacementKey=closed.replacementKey;
      }
    }
    if (restored && !replacementKey) throw Error(changed);
    let pending = replacementKey ? {digest,idempotencyKey:replacementKey} : JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
    if (pending?.digest !== digest) {
      pending = {digest,idempotencyKey:crypto.randomUUID(),resumeSecret:
        Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("")};
      sessionStorage.setItem(PENDING,JSON.stringify(pending));
    }
    if(localStorage.getItem(LAST)!==last || (await currentEdition()).digest!==digest) throw Error(changed);
    const endpoint = replacementKey ? "/api/orders/"+last+"/replacement" : "/api/orders";
    const response = await fetch(endpoint,{method:"POST",credentials:"same-origin",
      headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(125000),
      body:JSON.stringify({...selection,idempotencyKey:pending.idempotencyKey,
        ...(replacementKey ? {previousOrderId:last} : {resumeSecret:pending.resumeSecret})})});
    const result = await response.json();
    if (!response.ok || !ID.test(result.order?.id)) throw Error(result.error ?? "注文情報を保存できませんでした。");
    if(localStorage.getItem(LAST)!==last && localStorage.getItem(LAST)!==result.order.id) throw Error(changed);
    localStorage.setItem(LAST,result.order.id);
    sessionStorage.removeItem(PENDING);
    return remember(result.order.id);
  }
  return navigator.locks ? navigator.locks.request("amuhon-preprint",start) : start();
}
