"use client";

import { recoverValidWorks } from "@/lib/book";
import type { DraftLoadState, DraftSaveState } from "@/lib/use-book-draft-autosave";

export function DraftSaveStatus({
  loadState,
  saveState,
  onRetry,
}: {
  loadState: DraftLoadState;
  saveState: DraftSaveState;
  onRetry: () => void;
}) {
  if (loadState === "loading") {
    return <p className="text-xs text-stone-500" role="status">編集中の内容を読み込み中…</p>;
  }

  if (loadState === "error") {
    return (
      <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
        保存データを読み込めませんでした。既存データを保護するため編集と自動保存を停止しています。ブラウザーの保存領域を確認して再読み込みしてください。
        <button type="button" className="block underline" onClick={() => {
          try {
            const { rejected, data } = recoverValidWorks();
            window.alert("読み込めない作品：" + rejected.join("、") + "。正常な作品と編集内容の控えを端末に保存します。");
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: "application/json"}));
            link.download = "amuhon-recovery.json";
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          } catch { window.alert("書誌以外にも問題があります。元の保存データを保持しています。"); }
        }}>原因を確認して正常な作品を取り出す</button>
      </p>
    );
  }

  if (saveState === "error") {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-amber-800" role="alert">
        <span>保存できませんでした。編集中の内容はこの画面に保持されています。</span>
        <button type="button" className="underline" onClick={onRetry}>保存を再試行</button>
      </p>
    );
  }

  const message = saveState === "saving"
    ? "保存中…"
    : saveState === "saved"
      ? "このブラウザーに保存済み"
      : "変更はこのブラウザーに自動保存されます";
  return <p className="text-xs text-stone-500" role="status" aria-live="polite">{message}</p>;
}
