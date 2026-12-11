"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readBookDraft, type BookData } from "@/lib/book";
import { matchesPrivateDemoDraftWorks, PRIVATE_DEMO_SELECTED_WORKS } from "@/lib/private-demo-works";
import { createSpreadCoverPngBlob } from "@/lib/print-cover-renderer";

type DraftState = { book: BookData | null; error: string | null };
type Completion = { outputDirectory: string; pageCount: number; coverPixelSize: string; files: string[] };

const EXPECTED_PAGE_COUNT = 28;

export default function PrivateDemoPage() {
  const [draftState, setDraftState] = useState<DraftState>({ book: null, error: null });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [completion, setCompletion] = useState<Completion | null>(null);
  const startedSession = useRef<string | null>(null);

  const finishTestOrder = useCallback(async (orderId: string, sessionId: string) => {
    setBusy(true);
    setMessage("Stripeテスト決済と公式出典を確認し、28ページの本文PDFを作成しています…");
    try {
      const finalizedResponse = await fetch("/api/private-demo/finalize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, sessionId }),
        cache: "no-store",
      });
      const finalized = await finalizedResponse.json() as Record<string, unknown>;
      if (!finalizedResponse.ok || finalized.ok !== true || !finalized.book || typeof finalized.book !== "object") {
        throw new Error(typeof finalized.error === "string" ? finalized.error : "本文PDFの作成に失敗しました。");
      }
      const book = finalized.book as Pick<BookData, "title" | "editor" | "coverStyle" | "coverColor">;
      const coverBlob = await createSpreadCoverPngBlob(book, EXPECTED_PAGE_COUNT);
      setMessage("表紙PNGの出力と印刷用寸法を確認しています…");
      const form = new FormData();
      form.set("orderId", orderId);
      form.set("sessionId", sessionId);
      form.set("coverPng", new File([coverBlob], "cover.png", { type: "image/png" }));
      const coverResponse = await fetch("/api/private-demo/save-cover", { method: "POST", body: form, cache: "no-store" });
      const saved = await coverResponse.json() as Record<string, unknown>;
      if (!coverResponse.ok || saved.ok !== true || typeof saved.outputDirectory !== "string" ||
          typeof saved.coverPixelSize !== "string" || !Array.isArray(saved.files)) {
        throw new Error(typeof saved.error === "string" ? saved.error : "表紙PNGの保存に失敗しました。");
      }
      setCompletion({
        outputDirectory: saved.outputDirectory,
        pageCount: Number(saved.pageCount),
        coverPixelSize: saved.coverPixelSize,
        files: saved.files.filter((item): item is string => typeof item === "string"),
      });
      setMessage("テスト注文と印刷データの検証が完了しました。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "非公開テスト注文を完了できませんでした。");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const draft = readBookDraft();
      if (draft.status !== "ready") {
        setDraftState({ book: null, error: "保存済みの本の内容を安全に読み取れません。既存の下書きは変更していません。" });
        return;
      }
      setDraftState({ book: draft.data, error: null });
      const params = new URLSearchParams(window.location.search);
      const orderId = params.get("orderId");
      const sessionId = params.get("session_id");
      if (orderId && sessionId && startedSession.current !== sessionId) {
        startedSession.current = sessionId;
        void finishTestOrder(orderId, sessionId);
      } else if (params.has("cancelled")) {
        setMessage("決済はキャンセルされました。テスト注文の作業記録は保全されています。新しい注文は開始していません。");
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [finishTestOrder]);

  async function beginTestCheckout() {
    const book = draftState.book;
    if (!book || busy) return;
    const expectedIds = PRIVATE_DEMO_SELECTED_WORKS.map((work) => work.id);
    if (!matchesPrivateDemoDraftWorks(book.works)) {
      setMessage("保存済み作品の図書カード・本文版または順序が見本と一致しません。下書きは変更していません。");
      return;
    }
    setBusy(true);
    setMessage("出典・公式区分を確認し、非公開StripeテストCheckoutを準備しています…");
    try {
      const response = await fetch("/api/private-demo/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bodyPdfPageCount: EXPECTED_PAGE_COUNT,
          book: {
            title: book.title,
            editor: book.editor,
            works: expectedIds,
            coverStyle: "classic",
            coverColor: "red",
          },
        }),
        cache: "no-store",
      });
      const result = await response.json() as Record<string, unknown>;
      if (!response.ok || typeof result.checkoutUrl !== "string" || !/^https:\/\/checkout\.stripe\.com\//u.test(result.checkoutUrl)) {
        throw new Error(typeof result.error === "string" ? result.error : "テスト決済を開始できませんでした。");
      }
      window.location.assign(result.checkoutUrl);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "テスト決済を開始できませんでした。");
      setBusy(false);
    }
  }

  const book = draftState.book;
  const selectionMatches = Boolean(book && matchesPrivateDemoDraftWorks(book.works));

  return (
    <main className="mx-auto max-w-3xl px-5 py-12 text-stone-900">
      <h1 className="text-3xl font-bold">本人限定・印刷見本のテスト注文</h1>
      <p className="mt-3 leading-7 text-stone-700">このPCからstagingの隔離テスト注文台帳に記録し、Stripe test modeで決済します。共通の権利承認状態や通常注文台帳は変更せず、通知・発送・製本直送.comへの注文は行いません。</p>
      <section className="mt-8 rounded-2xl border border-stone-300 bg-white p-6" aria-labelledby="demo-order-summary">
        <h2 id="demo-order-summary" className="text-xl font-semibold">今回の見本</h2>
        {draftState.error ? <p role="alert" className="mt-4 text-red-800">{draftState.error}</p> : (
          <>
            <dl className="mt-4 grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
              <dt className="font-semibold">収録順</dt><dd>秋 → 愛読書の印象</dd>
              <dt className="font-semibold">ページ数</dt><dd>{EXPECTED_PAGE_COUNT}ページ</dd>
              <dt className="font-semibold">表紙</dt><dd>基本デザイン・赤</dd>
              <dt className="font-semibold">本の題名</dt><dd>{book?.title ?? "保存済み下書きを確認中"}</dd>
              <dt className="font-semibold">出典順</dt><dd>青空文庫の各XHTML版。出典欄を本文末尾に収録します。</dd>
            </dl>
            {!selectionMatches && book && <p role="alert" className="mt-4 rounded-lg bg-amber-50 p-3 text-amber-950">保存済み作品の図書カード・本文版または順序が見本と一致しないため停止しています。下書きの作品は変更しません。</p>}
          </>
        )}
        <p className="mt-5 text-sm text-stone-600">テスト決済額は28ページの画面用価格帯（¥1,980）です。Stripe test mode上だけの記録で、実際の請求はありません。決済後、本文PDFと350dpi表紙PNGを新しいローカルフォルダへ保存し、運営者画面の「本人限定テスト注文」に表示します。</p>
        <button type="button" onClick={beginTestCheckout} disabled={!book || !selectionMatches || busy || Boolean(completion)} className="mt-6 rounded-lg bg-stone-900 px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
          {busy ? "確認中…" : "テスト注文の内容を確認してStripeへ進む"}
        </button>
      </section>
      {message && <p role="status" aria-live="polite" className="mt-6 rounded-xl bg-stone-100 p-4">{message}</p>}
      {completion && <section className="mt-6 rounded-xl border border-green-700 bg-green-50 p-5" aria-labelledby="complete-heading">
        <h2 id="complete-heading" className="text-xl font-bold">検証用ファイルを保存しました</h2>
        <p className="mt-2">本文：{completion.pageCount}ページ／表紙：{completion.coverPixelSize}px</p>
        <p className="mt-2 break-all font-mono text-sm">{completion.outputDirectory}</p>
        <ul className="mt-3 list-inside list-disc text-sm">{completion.files.map((file) => <li key={file}>{file}</li>)}</ul>
        <p className="mt-3 text-sm">製本直送.comへのアップロードは未実施です。出典カードと青空文庫の取り扱い規準を含むsource-manifest.jsonを一緒に保管しています。</p>
      </section>}
      <p className="mt-8 text-xs leading-5 text-stone-500">この画面はネットワーク公開を目的とせず、127.0.0.1に束縛した開発サーバー用です。法務確認者・承認日を作成せず、報告された相談内容だけを記録します。</p>
    </main>
  );
}
