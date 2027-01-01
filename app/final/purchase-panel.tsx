"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { BookData } from "@/lib/book";
import { checkCoverLettering } from "@/lib/cover-renderer";
import { CoverFrontPreview } from '../cover-front-preview';
import { ReplacementRequired, currentEdition, preprintAction, preprintStatus, resumeMessage, startOrResume } from "@/lib/preprint-browser";
import { QUOTE_KEY, RECHECK, sameQuote, verifiedQuote, type PurchaseQuote } from "@/lib/purchase-quote";
import styles from "../purchase.module.css";

const working = "仕上がりと価格を確認しています…";

export function PurchasePanel({book, pages, preview}: {book:BookData;pages:number;preview:string}) {
  const router = useRouter();
  const [hasDelivery,setHasDelivery] = useState(false);
  const [quote,setQuote] = useState<PurchaseQuote | null>(null);
  const [message,setMessage] = useState(working);
  const [attempt,setAttempt] = useState(0);
  const [retry,setRetry] = useState(false);
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const failed = useRef<{id:string;digest:string} | null>(null);
  const [replacement,setReplacement] = useState<string | null>(null);
  const approved = useRef<string | null>(null);

  useEffect(() => {
    if (document.documentElement.dataset.amuhonPdfRenderer === "true") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let wakeAt = 0;
    async function prepare() {
      try {
        checkCoverLettering(book,pages);
        sessionStorage.setItem("amuhon-cover-page-count",preview);
        const previous = failed.current;
        if (previous) {
          if (previous.id !== localStorage.getItem("amuhon-preprint-id") ||
              previous.digest !== (await currentEdition()).digest) throw Error(RECHECK);
          const status = await preprintStatus(previous.id);
          if (!active) return;
          if (status.preparation === "failed" && status.digest === previous.digest && !status.review) {
            const closed = await preprintAction(previous.id,"retire",{digest:previous.digest});
            if (!closed.retired) throw Error(RECHECK);
          }
          failed.current = null;
        }
        if (!active) return;
        const consent = approved.current;
        approved.current = null;
        const current = await startOrResume(book,consent);
        async function poll() {
          if (!active) return;
          const state = await preprintStatus(current.id);
          if (!active) return;
          if (state.digest !== current.digest || current.pages !== pages) throw Error(RECHECK);
          if (state.status === "paid") {
            router.replace("/order/success?order_id="+current.id);
            return;
          }
          if (state.review || ["unknown","pending","review"].includes(state.resumeState)) {
            setMessage(resumeMessage(state.review ? "review" : state.resumeState));
            setRetry(true);
            return;
          }
          if (state.preparation === "failed") {
            failed.current = current;
            throw Error("仕上がりを確認できませんでした。本の内容をご確認のうえ、再試行してください。");
          }
          if (["queued","rendering"].includes(state.preparation)) {
            if (Date.now() >= wakeAt) {
              wakeAt = Date.now()+90000;
              void preprintAction(current.id,"wake").catch(()=>{ /* Stored queue survives wake failure. */ });
            }
            timer = setTimeout(()=>void poll().catch(fail),5000);
            return;
          }
          const next = verifiedQuote(current,state);
          const prior = JSON.parse(sessionStorage.getItem(QUOTE_KEY) ?? "null");
          setMessage(prior && prior.digest===next.digest && (prior.amount!==next.amount || prior.version!==next.version)
            ? "価格が変更されました。新しい金額をご確認ください。" : "");
          setHasDelivery(state.deliveryConfirmed === true);
          setQuote(next);
        }
        await poll();
      } catch (error) { fail(error); }
    }
    function fail(error:unknown) {
      if (!active) return;
      const text = error instanceof Error && error.name==="Error" ? error.message : "接続を確認して再試行してください。";
      setReplacement(error instanceof ReplacementRequired ? error.orderId : null);
      setMessage(text);
      setRetry(true);
    }
    timer = setTimeout(()=>void prepare(),0);
    return ()=>{ active=false; clearTimeout(timer); };
  },[attempt,book,pages,preview,router]);

  async function proceed() {
    if (!quote || lock.current) return;
    lock.current=true;
    setBusy(true);
    try {
      const state = await preprintStatus(quote.id);
      if (localStorage.getItem("amuhon-preprint-id") !== quote.id ||
          (await currentEdition()).digest !== quote.digest || !sameQuote(quote,verifiedQuote(quote,state))) throw Error();
      sessionStorage.setItem(QUOTE_KEY,JSON.stringify(quote));
      router.push("/order");
    } catch {
      setQuote(null);
      setMessage(RECHECK);
      setRetry(true);
      setBusy(false);
      lock.current=false;
    }
  }

  return <>
    <div className="mb-4 hidden items-center gap-4 lg:flex">
      <CoverFrontPreview title={book.title} editor={book.editor} coverStyle={book.coverStyle} coverTitle={book.coverTitle} coverColor={book.coverColor} pageCount={pages} className="w-16 shrink-0" />
      <div className="min-w-0"><strong>{book.title}</strong>
      <p className="mt-2">{quote && quote.pages+"ページ・"}{book.works.length}作品</p></div>
    </div>
    <div role="status">
      {quote && <div className="flex flex-wrap items-baseline justify-between gap-x-2 lg:block lg:border-t lg:border-[#d8c9b3] lg:pt-4">
        <p className="hidden lg:block">製本価格</p>
        <span className="text-sm lg:hidden">{quote.pages}ページ</span>
        <span className={styles.price}>{quote.amount.toLocaleString("ja-JP")}円</span>
        <p>税込・送料込み</p>
      </div>}
      {message && <p className="my-2">{message}</p>}
    </div>
    {retry ? <button onClick={()=>{approved.current=replacement; setReplacement(null); setRetry(false); setMessage(working); setAttempt(n=>n+1);}}>
      {replacement ? "前の注文を取り消して確認する" : "もう一度確認する"}
    </button> : quote && <button className="mt-2 lg:mt-5" disabled={busy} onClick={()=>void proceed()}>
      {busy ? "確認しています…" : hasDelivery ? "お支払いの確認へ　›" : "お届け先の入力へ　›"}
    </button>}
    <p className="mt-2 text-center">この時点では注文は確定しません。</p>
  </>;
}
