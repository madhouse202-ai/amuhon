"use client";

import { ShopFooter } from "../shop-footer";
import "@fontsource/shippori-mincho/500.css";
import "@fontsource/zen-maru-gothic/400.css";
import bookshop from "../create/bookshelf.module.css";
import styles from "./cover.module.css";
import { useEffect, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { CreationProgress } from "@/app/creation-progress";
import { DraftSaveStatus } from "@/app/draft-save-status";
import {
  CoverStyle,
  CoverColor,
  type BookData,
  bookLayoutKey,
} from "@/lib/book";
import { useBookDraftAutosave } from "@/lib/use-book-draft-autosave";
import { calculateCoverLayout, isSubmissionPageCount } from "@/lib/production";
import { CoverSpreadPreview } from "@/app/cover-spread-preview";

const COVER_PAGE_COUNT_SESSION_KEY = "amuhon-cover-page-count";

type CoverPageCount = { bodyPdfPageCount: number; worksKey: string };
const PREVIEW_ONLY_BODY_PAGE_COUNT = 80;

function storedPageCountMatchesWorks(worksKey: string, book: BookData | null): boolean {
  return !!book && worksKey === bookLayoutKey(book);
}

export default function CoverPage() {
  const router = useRouter();
  const { draft, updateDraft, loadState, saveState, flushDraft } = useBookDraftAutosave();

  const bookData: BookData | null = loadState === "ready" ? draft : null;
  const title = draft.title;
  const coverTitle = draft.coverTitle;
  const badBreak = coverTitle !== undefined && coverTitle.split("\n").some(line => !line.trim());
  const editor = draft.editor;
  const coverStyle: CoverStyle = draft.coverStyle;
  const coverColor: CoverColor = draft.coverColor;
  const [coverPageCount, setCoverPageCount] = useState<CoverPageCount | null>(null);
  const [coverExporting, setCoverExporting] = useState(false);

  useEffect(() => {
    try {
      const value = sessionStorage.getItem(COVER_PAGE_COUNT_SESSION_KEY);
      const parsedValue = value ? JSON.parse(value) as Partial<CoverPageCount> & { pageCount?: number } : null;
      // Support the previous session shape while migrating to the explicit PDF page-count name.
      const pageCount = parsedValue ? {
        bodyPdfPageCount: parsedValue.bodyPdfPageCount ?? parsedValue.pageCount ?? NaN,
        worksKey: parsedValue.worksKey ?? "",
      } : null;
      // Hydrate the browser-only page-count handoff after mount.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCoverPageCount(pageCount);
    } catch {
      setCoverPageCount(null);
    }
  }, []);

  const currentBook = bookData;
  const pageCountMatchesBook = Boolean(
    coverPageCount && Number.isInteger(coverPageCount.bodyPdfPageCount) && currentBook &&
    storedPageCountMatchesWorks(coverPageCount.worksKey, currentBook),
  );
  const pageCountIsEligible = Boolean(
    pageCountMatchesBook && coverPageCount &&
    isSubmissionPageCount(coverPageCount.bodyPdfPageCount),
  );
  const confirmedBodyPageCount = pageCountIsEligible && coverPageCount
    ? coverPageCount.bodyPdfPageCount
    : null;
  const previewBodyPageCount = confirmedBodyPageCount ?? PREVIEW_ONLY_BODY_PAGE_COUNT;
  const layout = bookData
    ? calculateCoverLayout(previewBodyPageCount)
    : null;
  const spreadReady = loadState === "ready" && layout !== null;
  const rendererInternalMode = process.env.AMUHON_PDF_RENDERER_INTERNAL_MODE === "true";

  async function downloadRendererCover() {
    if (!rendererInternalMode || !spreadReady || confirmedBodyPageCount === null || coverExporting) return;
    setCoverExporting(true);
    try {
      const { createSpreadCoverPngBlob } = await import("@/lib/print-cover-renderer");
      const blob = await createSpreadCoverPngBlob({ title, coverTitle, editor, coverStyle, coverColor }, confirmedBodyPageCount);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "cover.png";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      alert("表紙の生成に失敗しました。レンダラーの状態を確認してください。");
    } finally {
      setCoverExporting(false);
    }
  }

  function saveCoverSettings() {
    if (loadState !== "ready") return false;
    if (badBreak) return flushDraft(draft);
    const normalizedDraft = {
      ...draft,
      title: title.trim() || "わたしの本",
      coverTitle: coverTitle?.trim(),
      editor: editor.trim() || "編者",
      coverStyle,
      coverColor,
    };
    if (!flushDraft(normalizedDraft)) return false;
    return true;
  }

  function handleSave() {
    if (!saveCoverSettings()) return;
    router.push("/final");
  }

  function returnToWorkSelection() {
    if (!saveCoverSettings()) return;
    router.push("/create");
  }

  return (
    <main className={bookshop.page}>
      <header className={bookshop.header}>
        <div>
          <h1><span aria-hidden="true">📚</span>編む本<small aria-hidden="true">amuhon</small></h1>
          <DraftSaveStatus loadState={loadState} saveState={saveState} onRetry={() => flushDraft()} />
        </div>
      </header>
      <div className={`${bookshop.workspace} ${styles.workspace}`}>
        <CreationProgress
          currentStep={2}
          allowCompletedNavigation={saveState === "idle" || saveState === "saved"}
        />
        <div className={styles.desk}>
          <section className={styles.settings} aria-labelledby="cover-heading">
            <div className={styles.heading}>
              <h2 id="cover-heading">表紙を作る</h2>
              <button type="button" onClick={returnToWorkSelection} disabled={!bookData}>
                作品を選び直す
              </button>
            </div>
            <p>本のタイトル、編者、表紙のスタイルを設定します。</p>
            <div className={styles.panel}>
              <label>
                本のタイトル
                <textarea
                  rows={2}
                  value={coverTitle ?? title}
                  aria-invalid={badBreak}
                  onChange={(e) => {
                    const value = e.target.value;
                    updateDraft(current => ({ ...current, title: value.replaceAll("\n",""),
                      coverTitle: value.includes("\n") ? value : undefined }));
                  }}
                  disabled={!bookData}
                  placeholder="わたしの本"
                />
                <small>改行は表表紙だけに反映します。</small>
                {badBreak && <p role="alert">空の行を取り除いてください。</p>}
              </label>
              <label>
                編者
                <input
                  type="text"
                  value={editor}
                  onChange={(e) => updateDraft((current) => ({ ...current, editor: e.target.value }))}
                  disabled={!bookData}
                  placeholder="編者"
                />
              </label>
              <fieldset disabled={!bookData} className={styles.design}>
                <legend>表紙スタイル</legend>
                <div>
                  <button type="button" aria-pressed={coverStyle === "classic"}
                    onClick={() => updateDraft((current) => ({ ...current, coverStyle: "classic" }))}>
                    基本デザイン
                  </button>
                  <button type="button" aria-pressed={coverStyle === "botanical"}
                    onClick={() => updateDraft((current) => ({ ...current, coverStyle: "botanical" }))}>
                    植物版画
                  </button>
                </div>
                {coverStyle === "free" && (
                  <p className="mt-2" role="status">
                    保存済みの「自由デザイン」を復元しました。このまま使えます。別のスタイルに変更すると、自由デザインは再選択できません。
                  </p>
                )}
              </fieldset>
              <fieldset disabled={!bookData} className={styles.colors}>
                <legend>表紙カラー</legend>
                <div>
                  {([["red", "赤"], ["blue", "青"], ["green", "緑"]] as const).map(([color, name]) => (
                    <button key={color} type="button" data-color={color} aria-pressed={coverColor === color}
                      onClick={() => updateDraft((current) => ({ ...current, coverColor: color }))}>
                      {name}
                    </button>
                  ))}
                </div>
              </fieldset>
              <details>
                <summary>植物版画の仕上がりについて</summary>
                <Image src="/covers/botanical-letterpress.png" alt="植物版画の原画" width={148} height={104} unoptimized />
                <p>植物と鳥の枠に書名・編者名を重ねます。赤・青・緑は版画のインク色です。飾り枠は断裁線から3mm内側に配置します。原画は各面約191dpiで、印刷用PNGは350dpiの寸法で出力します（拡大によって原画の細部が増えることはありません）。</p>
              </details>
            </div>
          </section>

          <section className={styles.preview} aria-labelledby="cover-preview-heading">
            <div className={styles.heading}>
              <h2 id="cover-preview-heading">表紙プレビュー</h2>
              <p>表表紙・背表紙・裏表紙の仕上がりを確認できます。</p>
            </div>
            <div className={styles.spread}>
              {spreadReady ? (
                <CoverSpreadPreview
                  title={title}
                  coverTitle={coverTitle}
                  editor={editor}
                  coverStyle={coverStyle}
                  coverColor={coverColor}
                  pageCount={previewBodyPageCount}
                />
              ) : (
                <p role="status">表紙プレビューを準備しています…</p>
              )}
            </div>
            {spreadReady && <p>
              {confirmedBodyPageCount === null
                ? `背幅はプレビュー用の仮設定（${PREVIEW_ONLY_BODY_PAGE_COUNT}ページ）です。完成時に確定します。`
                : "背幅は完成した本のページ数に基づいています。"}
            </p>}
            <button type="button" className={styles.confirm} onClick={handleSave} disabled={!bookData || badBreak}>
              この表紙で決定
            </button>
            {rendererInternalMode && <button type="button" onClick={downloadRendererCover} disabled={!spreadReady || coverExporting} className="mt-4 rounded bg-stone-800 px-4 py-2 text-white disabled:opacity-50">{coverExporting ? "レンダリング中…" : "見開きカバーPNGをダウンロード"}</button>}
          </section>
        </div>
      </div>
      <ShopFooter />
    </main>
  );
}
