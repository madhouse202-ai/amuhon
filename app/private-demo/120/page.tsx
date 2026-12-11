"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readBookDraft, type BookData } from "@/lib/book";
import { PRIVATE_DEMO_120_WORKS } from "@/lib/private-demo-works";
import { createSpreadCoverPngBlob } from "@/lib/print-cover-renderer";

type SavedDraftSummary = {
  title: string;
  works: Array<{ id: string; title: string; author: string; cardUrl: string; xhtmlUrl: string }>;
  coverStyle: string;
  coverColor: string;
  hasSavedData: boolean;
  editor: string;
};
type Completion = { outputDirectory: string; pageCount: number; coverPixelSize: string; files: string[] };

const PAGE_COUNT = 120;
const TITLE = "ぼくのはじめてつくった本";

function isSelectedDraft(summary: SavedDraftSummary | null) {
  return Boolean(summary && summary.title === TITLE && summary.coverStyle === "classic" && summary.coverColor === "green" &&
    summary.works.length === PRIVATE_DEMO_120_WORKS.length &&
    summary.works.every((work, index) => {
      const expected = PRIVATE_DEMO_120_WORKS[index];
      return Boolean(expected && work.title === expected.title && work.author === expected.author &&
        work.cardUrl === expected.cardUrl && work.xhtmlUrl === expected.xhtmlUrl);
    }));
}

function safeDraftSummary(draft: ReturnType<typeof readBookDraft>): SavedDraftSummary | null {
  if (draft.status !== "ready") return null;
  return {
    title: draft.data.title,
    works: draft.data.works.map(({ id, title, author, cardUrl, xhtmlUrl }) => ({ id, title, author, cardUrl, xhtmlUrl })),
    coverStyle: draft.data.coverStyle,
    coverColor: draft.data.coverColor,
    hasSavedData: draft.hasSavedData,
    editor: draft.data.editor,
  };
}

export default function PrivateDemo120Page() {
  const [draft, setDraft] = useState<SavedDraftSummary | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [completion, setCompletion] = useState<Completion | null>(null);
  const [checkoutReturn, setCheckoutReturn] = useState(false);
  const startedSession = useRef<string | null>(null);
  const checkoutStarted = useRef(false);

  const finishTestOrder = useCallback(async (orderId: string, sessionId: string) => {
    setBusy(true);
    setMessage("Stripeテスト決済と公式出典を確認し、120ページの本文PDFを作成しています…");
    try {
      const finalizedResponse = await fetch("/api/private-demo/120/finalize", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, sessionId }), cache: "no-store",
      });
      const finalized = await finalizedResponse.json() as Record<string, unknown>;
      if (!finalizedResponse.ok || finalized.ok !== true || !finalized.book || typeof finalized.book !== "object") {
        const message = typeof finalized.error === "string" ? finalized.error : "本文PDFの作成に失敗しました。";
        const diagnostic = typeof finalized.diagnosticCode === "string" && /^[A-Z0-9_-]{1,100}$/u.test(finalized.diagnosticCode)
          ? ` [${finalized.diagnosticCode}]`
          : "";
        throw new Error(`${message}${diagnostic}`);
      }
      const book = finalized.book as Pick<BookData, "title" | "editor" | "coverStyle" | "coverColor">;
      const coverBlob = await createSpreadCoverPngBlob(book, PAGE_COUNT);
      setMessage("緑の表紙PNGと印刷用寸法を確認しています…");
      const form = new FormData();
      form.set("orderId", orderId);
      form.set("sessionId", sessionId);
      form.set("coverPng", new File([coverBlob], "cover.png", { type: "image/png" }));
      const coverResponse = await fetch("/api/private-demo/120/save-cover", { method: "POST", body: form, cache: "no-store" });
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
      setMessage("非公開テスト注文と印刷データの検証が完了しました。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "非公開テスト注文を完了できませんでした。");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const current = safeDraftSummary(readBookDraft());
      if (!current) setDraftError("保存済み下書きを安全に読み取れません。既存の下書きは変更していません。");
      else setDraft(current);
      const params = new URLSearchParams(window.location.search);
      const orderId = params.get("orderId");
      const sessionId = params.get("session_id");
      if (orderId && sessionId) {
        setCheckoutReturn(true);
        if (startedSession.current !== sessionId) {
          startedSession.current = sessionId;
          void finishTestOrder(orderId, sessionId);
        }
      } else if (params.has("cancelled")) {
        setMessage("Checkoutはキャンセルされました。旧28ページのCheckoutと保存済み下書きは変更していません。");
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [finishTestOrder]);

  async function beginTestCheckout() {
    const params = new URLSearchParams(window.location.search);
    if (!draft || busy || checkoutReturn || (params.has("orderId") && params.has("session_id")) || checkoutStarted.current) return;
    checkoutStarted.current = true;
    setBusy(true);
    setMessage("指定された3作品の公式出典を確認し、非公開StripeテストCheckoutを準備しています…");
    try {
      const response = await fetch("/api/private-demo/120/orders", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bodyPdfPageCount: PAGE_COUNT,
          book: {
            title: TITLE,
            editor: draft.editor.trim() || "編者",
            works: PRIVATE_DEMO_120_WORKS.map((work) => work.id),
            coverStyle: "classic",
            coverColor: "green",
          },
        }), cache: "no-store",
      });
      const result = await response.json() as Record<string, unknown>;
      if (!response.ok || typeof result.checkoutUrl !== "string" || !/^https:\/\/checkout\.stripe\.com\//u.test(result.checkoutUrl)) {
        throw new Error(typeof result.error === "string" ? result.error : "テスト決済を開始できませんでした。");
      }
      window.location.assign(result.checkoutUrl);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "テスト決済を開始できませんでした。");
      checkoutStarted.current = false;
      setBusy(false);
    }
  }

  const savedMatches = isSelectedDraft(draft);

  return <main className="mx-auto max-w-3xl px-5 py-12 text-stone-900">
    <h1 className="text-3xl font-bold">本人限定・120ページ印刷見本</h1>
    <p className="mt-3 leading-7 text-stone-700">localhost専用の新しいテスト経路です。既存の28ページCheckout・通常注文・共通権利設定・通知・発送には触れません。Stripe test modeのみを使用し、製本直送.comへの注文は行いません。</p>
    {checkoutReturn && <section role="status" aria-live="polite" className="mt-6 rounded-xl border border-emerald-400 bg-emerald-50 p-5">
      <h2 className="text-xl font-bold">{completion ? "テスト決済・注文・印刷データの確認が完了しました" : busy ? "既存のテスト注文を確認しています" : "既存のテスト注文を確認できませんでした"}</h2>
      <p className="mt-2">{completion
        ? "同じ注文の決済記録、本文PDF、表紙PNGを確認しました。再読み込みしても新しい注文や決済は作成されません。"
        : message || "この画面はCheckoutから戻った注文を確認しています。新しいCheckoutを開始せず、処理結果をお待ちください。"}</p>
      {completion && <p className="mt-2 text-sm">次の手順：運営者は非公開テスト注文一覧から本文PDFと表紙PNGを取得できます。印刷所への入稿は別の操作です。</p>}
    </section>}
    <section className="mt-8 rounded-2xl border border-stone-300 bg-white p-6" aria-labelledby="draft-check">
      <h2 id="draft-check" className="text-xl font-semibold">保存済み下書きの確認</h2>
      {draftError ? <p role="alert" className="mt-4 text-red-800">{draftError}</p> : !draft ?
        <p className="mt-4 text-stone-600">下書きを読み取り中…</p> : <>
          <p className="mt-3 text-sm">既存下書き：{draft.hasSavedData ? "保存あり" : "保存なし"}／書名「{draft.title}」／{draft.works.length}作品／{draft.coverStyle === "classic" ? "基本デザイン" : "別デザイン"}・{draft.coverColor === "green" ? "緑" : draft.coverColor === "red" ? "赤" : "青"}</p>
          {draft.works.length > 0 && <ol className="mt-2 list-inside list-decimal text-sm">{draft.works.map((work, index) => <li key={`${work.id}-${index}`}>「{work.title}」{work.author}</li>)}</ol>}
          <p className="mt-3 rounded-lg bg-stone-50 p-3 text-sm">{savedMatches ? "下書きは今回の指定と一致しています。" : "今回の指定と違う下書き部分があります。下書きは変更せず、今回の注文には下の指定内容を使います。"}</p>
        </>}
    </section>
    <section className="mt-6 rounded-2xl border border-emerald-300 bg-emerald-50 p-6" aria-labelledby="order-spec">
      <h2 id="order-spec" className="text-xl font-semibold">今回の注文内容</h2>
      <dl className="mt-4 grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
        <dt className="font-semibold">書名</dt><dd>{TITLE}</dd>
        <dt className="font-semibold">作品順</dt><dd><ol className="list-inside list-decimal">{PRIVATE_DEMO_120_WORKS.map((work) => <li key={work.id}>「{work.title}」{work.author}</li>)}</ol></dd>
        <dt className="font-semibold">ページ数</dt><dd>120ページ</dd>
        <dt className="font-semibold">表紙</dt><dd>基本デザイン・緑</dd>
        <dt className="font-semibold">出典</dt><dd>青空文庫の公式図書カードと指定XHTML版を注文時に再確認</dd>
      </dl>
      <p className="mt-4 text-sm font-semibold">Stripe test modeでの確認額：2,280円（120ページ帯）</p>
      <p className="mt-4 text-sm text-stone-700">既存の編者欄だけ下書きから引き継ぎます。表示・住所・配送情報はこの専用経路に持ち込みません。Stripe Checkoutに進む前に、この内容とtest mode表示を確認できます。</p>
      <button type="button" onClick={beginTestCheckout} disabled={!draft || Boolean(draftError) || busy || checkoutReturn || Boolean(completion)} className="mt-6 rounded-lg bg-stone-900 px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
        {completion ? "この注文は確認済みです" : checkoutReturn ? "既存注文を確認中です" : busy ? "公式出典を確認中…" : "この内容で新しいテストCheckoutを準備する"}
      </button>
    </section>
    {message && !checkoutReturn && <p role="status" aria-live="polite" className="mt-6 rounded-xl bg-stone-100 p-4">{message}</p>}
    {completion && <section className="mt-6 rounded-xl border border-green-700 bg-green-50 p-5" aria-labelledby="complete-heading">
      <h2 id="complete-heading" className="text-xl font-bold">検証用ファイルを保存しました</h2>
      <p className="mt-2">本文：{completion.pageCount}ページ／表紙：{completion.coverPixelSize}px</p>
      <p className="mt-2 break-all font-mono text-sm">{completion.outputDirectory}</p>
      <ul className="mt-3 list-inside list-disc text-sm">{completion.files.map((file) => <li key={file}>{file}</li>)}</ul>
      <p className="mt-3 text-sm">出力を運営者画面から取得できます。製本直送.comへのアップロードは未実施です。</p>
    </section>}
  </main>;
}
