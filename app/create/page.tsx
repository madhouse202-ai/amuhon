"use client";
import { ShopFooter } from "../shop-footer";
import { requestCatalog } from "../../lib/catalog-request";
import "@fontsource/shippori-mincho/500.css";
import "@fontsource/zen-maru-gothic/400.css";
import "@fontsource/zen-old-mincho/500.css";
import styles from "./bookshelf.module.css";
import { canSelectEdition, editionBlockReason } from "../../lib/edition-readiness";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { BookWork } from "@/lib/book";
import { GOJUON_ROWS } from "@/lib/kana-index";
import { CreationProgress } from "@/app/creation-progress";
import { DraftSaveStatus } from "@/app/draft-save-status";
import { useBookDraftAutosave } from "@/lib/use-book-draft-autosave";
import { calculateFinishedBookLayout } from "@/lib/book-layout";
import { formatAozoraAuthorDisplayName } from "@/lib/aozora-author-display";
import { editorNotesCodepointCount, parseEditorNotes, type EditorNotesV1 } from "@/lib/editor-notes";
import type { DraftSaveState } from "@/lib/use-book-draft-autosave";

type WorkContributor = { name: string; role: string; reading?: string };
type Work = Omit<BookWork, "contributors"> & { contributors?: WorkContributor[] };
type PageEstimate = { status: "idle" | "loading" | "ready" | "preparing" | "error"; review?: boolean; pages?: number };
type AuthorShelf = { personId: string; author: string; workCount: number; sampleTitles: string[] };
type ListPage = { nextOffset: number; hasMore: boolean };

function EditorNotesEditor({
  notes,
  saveState,
  disabled,
  onChange,
  onValidityChange,
}: {
  notes?: EditorNotesV1;
  saveState: DraftSaveState;
  disabled: boolean;
  onChange: (notes?: EditorNotesV1) => void;
  onValidityChange: (valid: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [introduction, setIntroduction] = useState(notes?.introduction ?? "");
  const [closingKind, setClosingKind] = useState<"afterword" | "ending">(notes?.closing?.kind ?? "afterword");
  const [closingText, setClosingText] = useState(notes?.closing?.text ?? "");
  const [validationMessage, setValidationMessage] = useState("");
  const invalidRef = useRef(false);
  const compositionRef = useRef({ introduction: false, closing: false });
  const externalNotesRef = useRef(notes);

  useEffect(() => {
    if (externalNotesRef.current === notes) return;
    externalNotesRef.current = notes;
    invalidRef.current = false;
    setValidationMessage("");
    onValidityChange(true);
    setIntroduction(notes?.introduction ?? "");
    setClosingKind(notes?.closing?.kind ?? "afterword");
    setClosingText(notes?.closing?.text ?? "");
  }, [notes, onValidityChange]);

  useEffect(() => {
    if (!invalidRef.current) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [validationMessage]);

  const validateAndSave = (nextIntroduction: string, nextClosingKind: "afterword" | "ending", nextClosingText: string) => {
    const candidate = {
      version: 1,
      ...(nextIntroduction.length > 0 ? { introduction: nextIntroduction } : {}),
      ...(nextClosingText.length > 0 ? { closing: { kind: nextClosingKind, text: nextClosingText } } : {}),
    };
    const result = parseEditorNotes(candidate);
    if (!result.ok) {
      const message = result.reason === "section_too_long"
        ? "各欄は3,000文字までです。短くしてから保存してください。"
        : result.reason === "total_too_long"
          ? "2欄の合計は6,000文字までです。短くしてから保存してください。"
          : "使用できない文字が含まれています。入力内容を確認してください。";
      invalidRef.current = true;
      setValidationMessage(message);
      onValidityChange(false);
      return;
    }
    invalidRef.current = false;
    setValidationMessage("");
    onValidityChange(true);
    onChange(result.value);
  };

  const updateIntroduction = (value: string, composing = false) => {
    setIntroduction(value);
    if (!composing) validateAndSave(value, closingKind, closingText);
  };
  const updateClosingText = (value: string, composing = false) => {
    setClosingText(value);
    if (!composing) validateAndSave(introduction, closingKind, value);
  };
  const updateClosingKind = (value: "afterword" | "ending") => {
    setClosingKind(value);
    validateAndSave(introduction, value, closingText);
  };

  const savedMessage = saveState === "saving" ? "保存中…" : saveState === "saved" ? "ブラウザーに保存済み" :
    saveState === "error" ? "保存できていません。入力を残したまま、保存状態を確認してください。" : "入力内容はこのブラウザーに自動保存されます。";
  const totalCount = editorNotesCodepointCount(introduction) + editorNotesCodepointCount(closingText);

  return (
    <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)} className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5">
      <summary className="min-h-11 cursor-pointer py-2 text-base font-semibold">編者のことば（任意）</summary>
      <p className="mt-2 text-sm leading-6 text-stone-600">この本を編んだ理由や、贈る人への言葉を添えられます。入力した文章は本に印刷されます。第三者の個人情報や、利用する権利のない文章を入力しないようご注意ください。</p>
      <p className="mt-1 text-xs text-stone-500">下書きはこのブラウザー内に保存されます。同じ端末を使う人が閲覧できる場合があります。不要になった下書きは、別の本を新しく作る前に内容を消してください。</p>
      <div className="mt-4 space-y-5">
        <section aria-labelledby="editor-introduction-label">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label id="editor-introduction-label" htmlFor="editor-introduction" className="font-medium">はじめに</label>
            <span className="text-xs text-stone-500">{editorNotesCodepointCount(introduction).toLocaleString("ja-JP")} / 3,000文字</span>
          </div>
          <textarea id="editor-introduction" value={introduction} disabled={disabled}
            onCompositionStart={() => { compositionRef.current.introduction = true; }}
            onCompositionEnd={(event) => { compositionRef.current.introduction = false; updateIntroduction(event.currentTarget.value); }}
            onChange={(event) => updateIntroduction(event.target.value, compositionRef.current.introduction)} rows={5}
            aria-describedby="editor-notes-guidance editor-notes-status" aria-invalid={Boolean(validationMessage)}
            className="mt-2 min-h-32 w-full resize-y rounded-lg border border-stone-300 p-3 leading-7 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
            placeholder="この本を編んだ理由などを書けます。" />
          <button type="button" disabled={disabled} className="mt-2 min-h-10 rounded-lg border border-stone-300 px-3 text-sm disabled:opacity-50" onClick={() => updateIntroduction("")}>はじめにを消す</button>
        </section>
        <section aria-labelledby="editor-closing-label">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label id="editor-closing-label" htmlFor="editor-closing" className="font-medium">後ろに添えることば</label>
            <span className="text-xs text-stone-500">{editorNotesCodepointCount(closingText).toLocaleString("ja-JP")} / 3,000文字</span>
          </div>
          <select value={closingKind} disabled={disabled} onChange={(event) => updateClosingKind(event.target.value as "afterword" | "ending")}
            className="mt-2 min-h-11 rounded-lg border border-stone-300 bg-white px-3" aria-label="後文の見出し">
            <option value="afterword">あとがき</option>
            <option value="ending">おわりに</option>
          </select>
          <textarea id="editor-closing" value={closingText} disabled={disabled}
            onCompositionStart={() => { compositionRef.current.closing = true; }}
            onCompositionEnd={(event) => { compositionRef.current.closing = false; updateClosingText(event.currentTarget.value); }}
            onChange={(event) => updateClosingText(event.target.value, compositionRef.current.closing)} rows={5}
            aria-describedby="editor-notes-guidance editor-notes-status" aria-invalid={Boolean(validationMessage)}
            className="mt-2 min-h-32 w-full resize-y rounded-lg border border-stone-300 p-3 leading-7 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
            placeholder="本を読み終えた人へのことばなどを書けます。" />
          <button type="button" disabled={disabled} className="mt-2 min-h-10 rounded-lg border border-stone-300 px-3 text-sm disabled:opacity-50" onClick={() => updateClosingText("")}>後ろのことばを消す</button>
        </section>
      </div>
      <p id="editor-notes-guidance" className="mt-4 text-xs text-stone-500">合計 {totalCount.toLocaleString("ja-JP")} / 6,000文字。改行も文字数に含みます。文章は横書きで入力し、本のプレビューと印刷では縦書きになります。</p>
      <p id="editor-notes-status" aria-live="polite" className={`mt-2 text-sm ${validationMessage || saveState === "error" ? "text-red-700" : "text-stone-600"}`}>
        {validationMessage || savedMessage}
      </p>
    </details>
  );
}

function KanaIndex({
  label,
  value,
  availableLetters,
  onChange,
}: {
  label: string;
  value: string | null;
  availableLetters: string[];
  onChange: (letter: string | null) => void;
}) {
  const available = new Set(availableLetters);
  return (
    <nav aria-label={label} className={styles.index}>
      <div className={styles.indexHeading}>
        <h3>{label.startsWith("作家") ? "作家" : "作品"}を探す</h3>
        <button type="button" aria-pressed={value === null} onClick={() => onChange(null)}>すべて</button>
      </div>
      <p>読みの頭文字から探す</p>
      <div className={styles.letters}>
        {GOJUON_ROWS.map((row) => (
          <div key={row[0]} role="group" aria-label={`${row[0]}行`} className={styles.kanaRow}>
            {row.map((letter) => (
              <button
                key={letter}
                type="button"
                disabled={!available.has(letter)}
                aria-label={`${letter}から始まる${label.replace("の五十音索引", "")}`}
                aria-pressed={value === letter}
                onClick={() => onChange(letter)}
              >{letter}</button>
            ))}
          </div>
        ))}
      </div>
    </nav>
  );
}

const pageEstimateCache = new Map<string, PageEstimate>();
const pageEstimateRequests = new Map<string, Promise<PageEstimate>>();
let pageEstimateQueue = Promise.resolve();

function getPageEstimate(work: Work): Promise<PageEstimate> {
  const cached = pageEstimateCache.get(work.xhtmlUrl);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = pageEstimateRequests.get(work.xhtmlUrl);
  if (pending) return pending;

  const request = pageEstimateQueue.then(async () => {
    const response = await fetch(
      `/api/aozora?url=${encodeURIComponent(work.xhtmlUrl)}&ruby=1&estimate=1`,
      { cache: "no-store" },
    );
    const result = await response.json();
    if (!response.ok || !Number.isInteger(result.pageCount) || result.pageCount < 1) {
      throw new Error(result.error ?? "ページ数を計算できませんでした。");
    }
    const estimate: PageEstimate = result.readiness === "preparing"
      ? { status: "preparing" }
      : { status: "ready", pages: result.pageCount, review: result.readiness === "review" };
    pageEstimateCache.set(work.xhtmlUrl, estimate);
    return estimate;
  });
  pageEstimateRequests.set(work.xhtmlUrl, request);
  pageEstimateQueue = request.then(() => undefined, () => undefined);
  void request.then(
    () => pageEstimateRequests.delete(work.xhtmlUrl),
    () => pageEstimateRequests.delete(work.xhtmlUrl),
  );
  return request;
}

function PageEstimateLabel({ estimate, onRetry }: { estimate: PageEstimate; onRetry: () => void }) {
  if (estimate.status === "preparing") return <p className="text-sm text-amber-900" role="status">製本準備中です。別の版または作品をお選びください。</p>;
  if (estimate.status === "loading") return <p className="mt-2 text-sm text-stone-500" role="status">ページ数を計算中…</p>;
  if (estimate.status === "ready") return <p className="mt-2 text-sm text-stone-600">{estimate.review ? "仕上がりの確認が必要です。" : ""}本文：約{estimate.pages}ページ</p>;
  if (estimate.status === "error") {
    return <p className="mt-2 text-sm text-amber-800" role="status">一時取得失敗：本文とページ数を確認できませんでした。<button type="button" className="ml-2 underline" onClick={onRetry}>再試行</button></p>;
  }
  return <p className="mt-2 text-sm text-stone-400" role="status">ページ数：未計算</p>;
}

function groupShelfRows(works: Work[], capacity: number): Work[][] {
  if (works.length === 0) return [];
  const rowCount = Math.ceil(works.length / capacity);
  const rowSize = Math.ceil(works.length / rowCount);
  return Array.from({ length: rowCount }, (_, index) => works.slice(index * rowSize, (index + 1) * rowSize)).filter((row) => row.length > 0);
}

// Keep the author's column independent even when a title needs two lines.
function SpineTitle({ title }: { title: string }) {
  const chars = Array.from(title);
  const lineRef = useRef<HTMLSpanElement>(null);
  const [limit, setLimit] = useState(9);
  useEffect(() => {
    const line = lineRef.current;
    if (!line || chars.length <= 9) return;
    const observer = new ResizeObserver(() => {
      const size = parseFloat(getComputedStyle(line).fontSize);
      setLimit(Math.max(1, Math.floor(line.clientHeight / size)));
    });
    observer.observe(line);
    return () => observer.disconnect();
  }, [chars.length]);
  let split = Math.min(limit, Math.ceil(chars.length / 2));
  if (/[（「『【〈《]/u.test(chars[split-1])) split--;
  else if (/[、。）」』】〉》]/u.test(chars[split])) split += split < limit ? 1 : -1;
  const long = chars.length > 9;
  const columns = long ? [chars.slice(0, split).join(""), chars.slice(split).join("")] : [title];
  return (
    <span aria-hidden="true" className="spine-title font-serif font-semibold" title={title}>
      {columns.map((line, i) => (
        <span ref={i === 0 ? lineRef : undefined} key={i} className="spine-line" style={{ fontSize: long ? "clamp(.8125rem, 28cqw, 1rem)" : chars.length > 6 ? ".9375rem" : "1.0625rem" }}>{line}</span>
      ))}
    </span>
  );
}

function spineStyle(work: Work, index: number): { backgroundColor: string; height: number } {
  const palettes = ["#793c30", "#384e3b", "#34445b", "#775435", "#584051", "#3d5559"];
  const hash = Array.from(work.id).reduce((sum, character) => sum + character.charCodeAt(0), index * 13);
  return {
    backgroundColor: palettes[hash % palettes.length],
    height: (hash % 5) * 4,
  };
}

function safeAozoraUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" && url.port === "" &&
      ["aozora.gr.jp", "www.aozora.gr.jp"].includes(url.hostname) && url.pathname.startsWith("/cards/")
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function EstimateWhenVisible({
  work,
  estimate,
  onRequest,
  onRetry,
}: {
  work: Work;
  estimate: PageEstimate;
  onRequest: (work: Work) => void;
  onRetry: (work: Work) => void;
}) {
  const targetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (estimate.status !== "idle") return;
    const target = targetRef.current;
    if (!target) return;
    if (typeof IntersectionObserver === "undefined") {
      onRequest(work);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        onRequest(work);
      }
    }, { rootMargin: "160px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [estimate.status, onRequest, work]);

  return (
    <div ref={targetRef}>
      {editionBlockReason(work) ? <p className="text-sm text-amber-800">要対応：{editionBlockReason(work)}</p> : <PageEstimateLabel estimate={estimate} onRetry={() => onRetry(work)} />}
    </div>
  );
}

function SelectedBookPanel({
  works,
  editorNotes,
  estimates,
  canEdit,
  onMove,
  onRemove,
  onRetry,
  onCreateBook,
  headingId,
  children,
}: {
  children: React.ReactNode;
  works: Work[];
  editorNotes?: EditorNotesV1;
  estimates: Record<string, PageEstimate>;
  canEdit: boolean;
  onMove: (index: number, to: number) => void;
  onRemove: (id: string) => void;
  onRetry: (work: Work) => void;
  onCreateBook: () => void;
  headingId: string;
}) {
  const [drag, setDrag] = useState<{id: string; slot: number} | null>(null);
  const [announcement, announce] = useState("");
  const move = (from: number, to: number) => {
    if (!canEdit || !works[to] || from === to) return;
    onMove(from, to);
    announce(`${works[from].title}を${to+1}番目に移動しました`);
  };
  const values = works.map((work) => estimates[work.id]);
  const bodyPageCounts = values.map((estimate) =>
    estimate?.status === "ready" && typeof estimate.pages === "number" && Number.isInteger(estimate.pages) && estimate.pages > 0
      ? estimate.pages
      : null,
  );
  const unresolved = bodyPageCounts.filter((pageCount) => pageCount === null).length;
  const readyPageCounts = bodyPageCounts.filter((pageCount): pageCount is number => pageCount !== null);
  const complete = works.length > 0 && readyPageCounts.length === works.length;
  const finishedLayout = complete
    ? calculateFinishedBookLayout(works, readyPageCounts, undefined, editorNotes)
    : null;

  return (
    <section className={styles.selection} aria-labelledby={headingId}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-xl font-bold">あなたの本</h2>
        <span className="text-sm text-stone-500">{works.length}作品</span>
      </div>
      <span role="status" className="sr-only">{announcement}</span>
      {works.length === 0 ? (
        <p className="mt-4 text-sm text-stone-500">本棚から作品を選ぶと、ここに並びます。</p>
      ) : (
        <ol className="mt-3 divide-y divide-stone-200">
          {works.map((work, index) => {
            const estimate = estimates[work.id] ?? { status: "idle" as const };
            const estimatedBodyPages = bodyPageCounts[index];
            return (
              <li key={work.id} className="flex items-center gap-1"
                data-dragging={drag?.id === work.id}
                data-drop={drag?.slot === index ? "before" : drag?.slot === works.length && index === works.length-1 ? "after" : undefined}>
                <button type="button" className={styles.handle} disabled={!canEdit || works.length < 2}
                  aria-label={`${work.title}の収録順を変更（ドラッグまたは上下キー）`}
                  title="ドラッグまたは上下キーで移動"
                  onKeyDown={e=>{
                    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                    e.preventDefault();
                    move(index,index+(e.key === "ArrowUp" ? -1 : 1));
                  }}
                  onPointerDown={e=>{
                    if (!e.isPrimary || e.button !== 0) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDrag({id:work.id,slot:index});
                  }}
                  onPointerMove={e=>{
                    if (!e.currentTarget.hasPointerCapture(e.pointerId) || drag?.id !== work.id) return;
                    const list = e.currentTarget.closest("ol")!;
                    const slot = Array.from(list.children).findIndex(item=>{
                      const rect = item.getBoundingClientRect();
                      return e.clientY < rect.top + rect.height / 2;
                    });
                    setDrag({id:work.id,slot:slot < 0 ? works.length : slot});
                  }}
                  onLostPointerCapture={()=>setDrag(null)}
                  onPointerUp={e=>{
                    if (drag?.id === work.id && e.currentTarget.hasPointerCapture(e.pointerId))
                      move(index,drag.slot > index ? drag.slot-1 : drag.slot);
                    setDrag(null);
                  }}>⠿</button>
                <div className="min-w-0 flex-1 pl-6 [overflow-wrap:anywhere]">
                  <p className={styles.entry}><span>{index + 1}.</span>{work.title}</p>
                  <p className="text-xs text-stone-600">{formatAozoraAuthorDisplayName(work.author) || "作者情報なし"}　
                    {estimate.status === "preparing" ? "製本準備中・別の作品をお選びください" : estimatedBodyPages !== null ? `本文：約${estimatedBodyPages}ページ` : estimate.status === "error" || estimate.status === "ready" ? "本文ページ数を確認できません" : "本文ページ数を計算中…"}
                    {estimatedBodyPages === null && (estimate.status === "error" || estimate.status === "ready") && <button type="button" onClick={() => onRetry(work)} className="ml-2 min-h-8 underline underline-offset-2">再計算</button>}
                  </p>
                </div>
                <button type="button" onClick={() => { if (window.confirm(`「${work.title}」を目次から外しますか？`)) onRemove(work.id); }}
                  disabled={!canEdit} aria-label={`${work.title}を本から削除`} className="min-h-11 min-w-11 text-sm text-stone-600">削除</button>
              </li>
            );
          })}
        </ol>
      )}
      {children}
      <div className={styles.summary}>
      <p className="text-sm text-stone-700" role="status">
        {finishedLayout
          ? <>本文合計：約{finishedLayout.bodyPageCount}ページ<br />仕上がり予想ページ数：約{finishedLayout.totalPageCount}ページ</>
          : works.length ? `本文・仕上がりページ数を確認中（残り${unresolved}作品）` : "作品を選ぶと本文合計と仕上がり予想ページ数を表示します。"}
      </p>
      <button type="button" onClick={onCreateBook} disabled={works.length === 0 || !canEdit || works.some(work => estimates[work.id]?.status === "preparing")} className={styles.primary}>表紙を作る</button>
      </div>
    </section>
  );
}

function WorkChoiceCard({
  work,
  estimate,
  selected,
  disabled,
  onAdd,
  onEstimate,
  onRetryEstimate,
  onDetails,
}: {
  work: Work;
  estimate: PageEstimate;
  selected: boolean;
  disabled: boolean;
  onAdd: (work: Work) => void;
  onEstimate: (work: Work) => void;
  onRetryEstimate: (work: Work) => void;
  onDetails: (work: Work, trigger: HTMLButtonElement) => void;
}) {
  const cardUrl = safeAozoraUrl(work.cardUrl);

  return (
    <article className={styles.work}>
      <div className="min-w-0">
        <h3 className="break-words text-xl font-bold">{work.title}</h3>
        <p className="mt-1 text-stone-600">{formatAozoraAuthorDisplayName(work.author) || "作者情報なし"}</p>
        <p className="mt-1 text-xs text-stone-500">青空文庫の文字遣い種別：{work.textStyle ?? "不明"}</p>
        <button type="button" onClick={(event) => onDetails(work, event.currentTarget)} className="mt-2 min-h-11 text-left text-sm font-medium underline underline-offset-4">作品の詳細を見る</button>
        {cardUrl && (
          <a className="ml-3 mt-2 inline-flex min-h-11 items-center text-sm underline underline-offset-4" href={cardUrl} target="_blank" rel="noopener noreferrer">
            青空文庫の作品情報を見る
          </a>
        )}
        <EstimateWhenVisible
          work={work}
          estimate={estimate}
          onRequest={onEstimate}
          onRetry={onRetryEstimate}
        />
      </div>
      <button
        type="button"
        onClick={() => onAdd(work)}
        disabled={selected || disabled || !canSelectEdition(work, estimate.status)}
        aria-pressed={selected}
        className={styles.primary}
      >
        {selected ? "追加済み" : "＋ 本に加える"}
      </button>
    </article>
  );
}

export default function CreatePage() {
  const router = useRouter();
  const { draft, updateDraft, loadState, saveState, flushDraft } = useBookDraftAutosave();

  const [query, setQuery] = useState("");
  const [works, setWorks] = useState<Work[]>([]);
  const [discoveryMode, setDiscoveryMode] = useState<"shelf" | "search">("shelf");
  const [shelfMode, setShelfMode] = useState<"bookshelf" | "authors" | "works" | "author-works">("bookshelf");
  const [authorShelves, setAuthorShelves] = useState<AuthorShelf[]>([]);
  const [shelfWorks, setShelfWorks] = useState<Work[]>([]);
  const [listedWorks, setListedWorks] = useState<Work[]>([]);
  const [workListPage, setWorkListPage] = useState<ListPage>({ nextOffset: 0, hasMore: false });
  const [authorListPage, setAuthorListPage] = useState<ListPage>({ nextOffset: 0, hasMore: false });
  const [authorListLetter, setAuthorListLetter] = useState<string | null>(null);
  const [workListLetter, setWorkListLetter] = useState<string | null>(null);
  const [authorAvailableLetters, setAuthorAvailableLetters] = useState<string[]>([]);
  const [workAvailableLetters, setWorkAvailableLetters] = useState<string[]>([]);
  const authorListRequestIdRef = useRef(0);
  const workListRequestIdRef = useRef(0);
  const [activeAuthorId, setActiveAuthorId] = useState("");
  const [activeAuthor, setActiveAuthor] = useState("");
  const [authorWorks, setAuthorWorks] = useState<Work[]>([]);
  const [authorOffset, setAuthorOffset] = useState(0);
  const [authorHasMore, setAuthorHasMore] = useState(false);
  const authorRequestIdRef = useRef(0);
  const authorWorksHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingAuthorFocusRef = useRef(false);
  const [isLoadingShelf, setIsLoadingShelf] = useState(true);
  const [isLoadingAuthorWorks, setIsLoadingAuthorWorks] = useState(false);
  const [shelfError, setShelfError] = useState("");
  const [refreshShelfError, setRefreshShelfError] = useState("");
  const [authorError, setAuthorError] = useState("");
  const [authorListError, setAuthorListError] = useState("");
  const [workListError, setWorkListError] = useState("");
  const [isLoadingAuthorList, setIsLoadingAuthorList] = useState(false);
  const [isLoadingWorkList, setIsLoadingWorkList] = useState(false);
  const [isRefreshingShelf, setIsRefreshingShelf] = useState(false);
  const [detailWork, setDetailWork] = useState<Work | null>(null);
  const [mobileBookOpen, setMobileBookOpen] = useState(false);
  const shelfOffset = useRef(0);
  const panelClose = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!mobileBookOpen) return;
    const opener = document.activeElement;
    const offset = shelfOffset.current;
    const wide = window.matchMedia("(min-width: 64rem)");
    const close = () => { if (wide.matches) setMobileBookOpen(false); };
    wide.addEventListener("change", close);
    panelClose.current?.focus();
    window.scrollTo(0, 0);
    return () => {
      wide.removeEventListener("change", close);
      if (opener instanceof HTMLElement) opener.focus({preventScroll:true});
      window.scrollTo(0, offset);
    };
  }, [mobileBookOpen]);
  const detailTriggerRef = useRef<HTMLButtonElement | null>(null);
  const detailDialogRef = useRef<HTMLElement | null>(null);
  const selectedWorks = draft.works;
  const [isSearching, setIsSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [pageEstimates, setPageEstimates] = useState<Record<string, PageEstimate>>({});
  const [editorNotesValid, setEditorNotesValid] = useState(true);
  const estimatedSelectedIdsRef = useRef(new Set<string>());
  const [capacity,setCapacity] = useState(8);
  const [caption,setCaption] = useState("");
  const shelfRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const shelf = shelfRef.current;
    if (!shelf) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      const minWidth = width < 440 ? 56 : 53;
      setCapacity(Math.min(8, Math.max(1, Math.floor((width + 4) / minWidth))));
    });
    observer.observe(shelf);
    return () => observer.disconnect();
  }, [discoveryMode, shelfMode, shelfWorks, isLoadingShelf, shelfError]);
  const shelfWorkIdsRef = useRef<string[]>([]);

  const requestDiscovery = useCallback(async () => {
    setShelfError("");
    setIsLoadingShelf(true);
    try {
      const response = await requestCatalog("/api/works?browse=discover");
      if (!response.ok) throw new Error("shelf_unavailable");
      const result = await response.json() as { works?: unknown };
      if (!Array.isArray(result.works)) throw new Error("shelf_invalid");
      setShelfWorks(result.works as Work[]);
      shelfWorkIdsRef.current = (result.works as Work[]).map((work) => work.id);
    } catch {
      setShelfError("本棚を読み込めませんでした。通信状態を確認して、もう一度お試しください。");
    } finally {
      setIsLoadingShelf(false);
    }
  }, []);

  const requestAnotherBookshelf = useCallback(async () => {
    setRefreshShelfError("");
    setIsRefreshingShelf(true);
    try {
      const params = new URLSearchParams({ browse: "discover" });
      if (shelfWorkIdsRef.current.length > 0) params.set("exclude", shelfWorkIdsRef.current.join(","));
      const response = await requestCatalog(`/api/works?${params.toString()}`);
      if (!response.ok) throw new Error("shelf_unavailable");
      const result = await response.json() as { works?: unknown };
      if (!Array.isArray(result.works) || result.works.some((work) => !work || typeof work.id !== "string")) throw new Error("shelf_invalid");
      const nextWorks = result.works as Work[];
      if (new Set(nextWorks.map((work) => work.id)).size !== nextWorks.length) throw new Error("shelf_duplicate");
      shelfWorkIdsRef.current = nextWorks.map((work) => work.id);
      setShelfWorks(nextWorks);
    } catch {
      setRefreshShelfError("本棚を入れ替えられませんでした。通信状態を確認して、もう一度お試しください。");
    } finally {
      setIsRefreshingShelf(false);
    }
  }, []);

  const requestAuthorList = useCallback(async (offset = 0, append = false, letter = authorListLetter) => {
    const requestId = append ? authorListRequestIdRef.current : ++authorListRequestIdRef.current;
    setAuthorListError("");
    setIsLoadingAuthorList(true);
    try {
      const params = new URLSearchParams({ browse: "authors", offset: String(offset) });
      if (letter) params.set("letter", letter);
      const response = await requestCatalog(`/api/works?${params.toString()}`);
      if (!response.ok) throw new Error("authors_unavailable");
      const result = await response.json() as { authors?: unknown; nextOffset?: unknown; hasMore?: unknown; availableLetters?: unknown };
      if (!Array.isArray(result.authors) || !Number.isSafeInteger(result.nextOffset) || typeof result.hasMore !== "boolean" || !Array.isArray(result.availableLetters) || !result.availableLetters.every((item) => typeof item === "string")) throw new Error("authors_invalid");
      if (requestId !== authorListRequestIdRef.current) return;
      setAuthorShelves((current) => append ? [...current, ...(result.authors as AuthorShelf[])] : result.authors as AuthorShelf[]);
      setAuthorAvailableLetters(result.availableLetters as string[]);
      setAuthorListPage({ nextOffset: result.nextOffset as number, hasMore: result.hasMore });
    } catch {
      if (requestId === authorListRequestIdRef.current) setAuthorListError("作家一覧を読み込めませんでした。通信状態を確認して、再試行してください。");
    } finally {
      if (requestId === authorListRequestIdRef.current) setIsLoadingAuthorList(false);
    }
  }, [authorListLetter]);

  const requestWorkList = useCallback(async (offset = 0, append = false, letter = workListLetter) => {
    const requestId = append ? workListRequestIdRef.current : ++workListRequestIdRef.current;
    setWorkListError("");
    setIsLoadingWorkList(true);
    try {
      const params = new URLSearchParams({ browse: "works", offset: String(offset) });
      if (letter) params.set("letter", letter);
      const response = await requestCatalog(`/api/works?${params.toString()}`);
      if (!response.ok) throw new Error("works_unavailable");
      const result = await response.json() as { works?: unknown; nextOffset?: unknown; hasMore?: unknown; availableLetters?: unknown };
      if (!Array.isArray(result.works) || !Number.isSafeInteger(result.nextOffset) || typeof result.hasMore !== "boolean" || !Array.isArray(result.availableLetters) || !result.availableLetters.every((item) => typeof item === "string")) throw new Error("works_invalid");
      if (requestId !== workListRequestIdRef.current) return;
      setListedWorks((current) => append ? [...current, ...(result.works as Work[])] : result.works as Work[]);
      setWorkAvailableLetters(result.availableLetters as string[]);
      setWorkListPage({ nextOffset: result.nextOffset as number, hasMore: result.hasMore });
    } catch {
      if (requestId === workListRequestIdRef.current) setWorkListError("作品一覧を読み込めませんでした。通信状態を確認して、再試行してください。");
    } finally {
      if (requestId === workListRequestIdRef.current) setIsLoadingWorkList(false);
    }
  }, [workListLetter]);

  const selectAuthorLetter = useCallback((letter: string | null) => {
    setAuthorListLetter(letter);
    setAuthorShelves([]);
    setAuthorListPage({ nextOffset: 0, hasMore: false });
    void requestAuthorList(0, false, letter);
  }, [requestAuthorList]);

  const selectWorkLetter = useCallback((letter: string | null) => {
    setWorkListLetter(letter);
    setListedWorks([]);
    setWorkListPage({ nextOffset: 0, hasMore: false });
    void requestWorkList(0, false, letter);
  }, [requestWorkList]);

  const requestAuthorWorks = useCallback(async (personId: string, offset = 0, append = false) => {
    const requestId = ++authorRequestIdRef.current;
    if (!append) pendingAuthorFocusRef.current = true;
    setAuthorError("");
    setIsLoadingAuthorWorks(true);
    try {
      const params = new URLSearchParams({ browse: "author", personId, offset: String(offset) });
      const response = await requestCatalog(`/api/works?${params.toString()}`);
      if (!response.ok) throw new Error("author_unavailable");
      const result = await response.json() as { works?: unknown; nextOffset?: unknown; hasMore?: unknown };
      if (!Array.isArray(result.works) || !Number.isSafeInteger(result.nextOffset) || typeof result.hasMore !== "boolean") {
        throw new Error("author_invalid");
      }
      if (requestId !== authorRequestIdRef.current) return;
      setAuthorWorks((current) => append ? [...current, ...(result.works as Work[])] : result.works as Work[]);
      setAuthorOffset(result.nextOffset as number);
      setAuthorHasMore(result.hasMore);
    } catch {
      if (requestId !== authorRequestIdRef.current) return;
      setAuthorError("作品を読み込めませんでした。通信状態を確認して、再試行してください。");
    } finally {
      if (requestId === authorRequestIdRef.current) setIsLoadingAuthorWorks(false);
    }
  }, []);

  useEffect(() => {
    if (shelfMode !== "author-works") {
      pendingAuthorFocusRef.current = false;
      return;
    }
    if (!pendingAuthorFocusRef.current || isLoadingAuthorWorks) return;
    const heading = authorWorksHeadingRef.current;
    if (!heading?.isConnected) return;
    pendingAuthorFocusRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      if (!heading.isConnected) return;
      heading.focus({ preventScroll: true });
      const bounds = heading.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
        heading.scrollIntoView({
          block: "nearest",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [shelfMode, isLoadingAuthorWorks, authorWorks, authorError]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void requestDiscovery(); }, 0);
    return () => window.clearTimeout(timer);
  }, [requestDiscovery]);

  const setSelectedWorks = (next: Work[] | ((current: Work[]) => Work[])) => {
    updateDraft((current) => ({
      ...current,
      works: typeof next === "function" ? next(current.works) : next,
    }));
  };

  const requestEstimate = useCallback((work: Work) => {
    if (editionBlockReason(work)) return;
    setPageEstimates((current) => {
      const previous = current[work.id];
      if (previous?.status === "loading" || previous?.status === "ready") return current;
      return { ...current, [work.id]: { status: "loading" } };
    });
    void getPageEstimate(work).then(
      (estimate) => setPageEstimates((current) => ({ ...current, [work.id]: estimate })),
      () => setPageEstimates((current) => ({ ...current, [work.id]: { status: "error" } })),
    );
  }, []);

  const retryEstimate = useCallback((work: Work) => {
    setPageEstimates((current) => ({ ...current, [work.id]: { status: "idle" } }));
    requestEstimate(work);
  }, [requestEstimate]);

  useEffect(() => {
    if (loadState !== "ready") return;
    draft.works.forEach((work) => {
      if (estimatedSelectedIdsRef.current.has(work.id)) return;
      estimatedSelectedIdsRef.current.add(work.id);
      requestEstimate(work);
    });
  }, [draft.works, loadState, requestEstimate]);

  const searchWorks = async () => {
    const trimmedQuery = query.trim();
    setSearchError("");

    if (!trimmedQuery) {
      setWorks([]);
      setSearched(false);
      return;
    }

    setIsSearching(true);
    setWorks([]);
    setSearched(false);

    try {
      const response = await requestCatalog(
        `/api/works?q=${encodeURIComponent(trimmedQuery)}`
      );

      if (!response.ok) {
        throw new Error("作品検索に失敗しました");
      }

      const data = await response.json();

      setWorks(data.works ?? []);
      setSearched(true);
    } catch {
      setWorks([]);
      setSearchError("作品を検索できませんでした。通信状態を確認して、もう一度お試しください。");
    } finally {
      setIsSearching(false);
    }
  };

  const addWork = (work: Work) => {
    if (!canSelectEdition(work, pageEstimates[work.id]?.status)) return;
    const alreadySelected = selectedWorks.some(
      (selected) => selected.id === work.id
    );

    if (!alreadySelected) {
      setSelectedWorks([
        ...selectedWorks,
        {
          id: work.id,
          title: work.title,
          author: work.author,
          cardUrl: work.cardUrl,
          textUrl: work.textUrl,
          xhtmlUrl: work.xhtmlUrl,
          contributors: work.contributors?.map(({ name, role }) => ({ name, role })) ?? [],
          sourceMetadata: work.sourceMetadata,
          textStyle: work.textStyle,
        },
      ]);
    }
  };

  const removeWork = (id: string) => {
    setSelectedWorks(
      selectedWorks.filter(
        (work) => work.id !== id
      )
    );
  };

  const moveWork = (index: number, to: number) => {
    if (index === to || to < 0 || to >= selectedWorks.length) return;
    const next = [...selectedWorks];
    next.splice(to, 0, ...next.splice(index, 1));
    setSelectedWorks(next);
  };

  const isSelected = (id: string) => {
    return selectedWorks.some(
      (work) => work.id === id
    );
  };

  const createBook = () => {
    if (selectedWorks.length === 0 || loadState !== "ready") {
      return;
    }

    if (!editorNotesValid || selectedWorks.some(work => pageEstimates[work.id]?.status === "preparing")) return;
    if (!flushDraft({ ...draft, works: selectedWorks })) return;
    router.push("/cover");
  };

  useEffect(() => {
    if (!detailWork) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDetailWork(null);
        window.requestAnimationFrame(() => detailTriggerRef.current?.focus());
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = detailDialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])");
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [detailWork]);

  function showWorkDetails(work: Work, trigger: HTMLButtonElement) {
    detailTriggerRef.current = trigger;
    requestEstimate(work);
    setDetailWork(work);
  }

  function closeWorkDetails() {
    setDetailWork(null);
    window.requestAnimationFrame(() => detailTriggerRef.current?.focus());
  }

  const renderWorkCard = (work: Work) => (
    <WorkChoiceCard
      key={work.id}
      work={work}
      estimate={pageEstimates[work.id] ?? { status: "idle" }}
      selected={isSelected(work.id)}
      disabled={loadState !== "ready"}
      onAdd={addWork}
      onEstimate={requestEstimate}
      onRetryEstimate={retryEstimate}
      onDetails={showWorkDetails}
    />
  );

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1><span aria-hidden="true">📚</span>編む本<small aria-hidden="true">amuhon</small></h1>
          <DraftSaveStatus loadState={loadState} saveState={saveState} onRetry={() => flushDraft()} />
        </div>
      </header>
      <div className={styles.workspace}>
        <CreationProgress currentStep={1} />
        {process.env.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE === "true" && <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">本人限定の非公開テストです。対象作品から選書できます。公開・販売の権利承認は行わず、Stripe test mode以外の決済はできません。</p>}



        {/* 本棚からの選書を基本にし、検索も同じ画面から使えるようにする */}
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className={mobileBookOpen ? "hidden lg:block" : "min-w-0"}>
        <section className="mt-0" aria-labelledby="work-discovery-heading">
          <h2 id="work-discovery-heading" className="sr-only">本棚から探す</h2>
          <div className={styles.tabs} aria-label="作品の見つけ方">
                <button
                  type="button"
                  aria-pressed={discoveryMode === "shelf" && shelfMode === "bookshelf"}
                  onClick={() => { setDiscoveryMode("shelf"); setShelfMode("bookshelf"); }}
                >本棚</button>
                <button
                  type="button"
                  aria-pressed={discoveryMode === "shelf" && (shelfMode === "authors" || shelfMode === "author-works")}
                  onClick={() => {
                    setDiscoveryMode("shelf"); setShelfMode("authors");
                    if (authorShelves.length === 0 && !isLoadingAuthorList) void requestAuthorList();
                  }}
                >作家一覧</button>
                <button
                  type="button"
                  aria-pressed={discoveryMode === "shelf" && shelfMode === "works"}
                  onClick={() => {
                    setDiscoveryMode("shelf"); setShelfMode("works");
                    if (listedWorks.length === 0 && !isLoadingWorkList) void requestWorkList();
                  }}
                >作品一覧</button>
                <button type="button" aria-pressed={discoveryMode === "search"} onClick={() => setDiscoveryMode("search")}>検索する</button>
          </div>
          {discoveryMode === "shelf" ? (
            <div className="mt-3">
              {shelfError && (
                <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-5 text-red-900" role="alert">
                  <p>{shelfError}</p>
                  <button type="button" onClick={() => void requestDiscovery()} className="mt-3 min-h-11 rounded-lg border border-red-300 px-4 py-2 font-medium">本棚をもう一度読み込む</button>
                </div>
              )}
              {isLoadingShelf && <p className="mt-5 rounded-xl bg-white p-5 text-stone-600" role="status">本棚を準備しています…</p>}

              {!isLoadingShelf && !shelfError && shelfMode === "bookshelf" && (
                <div className={styles.cabinet}>
                  <div className={styles.toolbar}>
                    <button type="button" onClick={() => void requestAnotherBookshelf()} disabled={isRefreshingShelf} className={styles.primary}>
                      {isRefreshingShelf ? "本棚を整えています…" : "ほかの本棚を見る"}
                    </button>
                  </div>
                  {refreshShelfError && <p className="mb-3 text-sm text-red-800" role="alert">{refreshShelfError}</p>}
                  {shelfWorks.length > 0 ? (
                    <div ref={shelfRef} className={styles.shelves} aria-label="作品の本棚">
                      {groupShelfRows(shelfWorks, capacity).map((row, rowIndex) => (
                        <div key={`shelf-${rowIndex}`} className="min-w-0" aria-label={`${rowIndex + 1}段目の本棚`}>
                          <div className={styles.row}>
                            {row.map((work, index) => {
                              const style = spineStyle(work, index + rowIndex * row.length);
                              const selected = isSelected(work.id);
                              const displayAuthor = formatAozoraAuthorDisplayName(work.author);

                              const fullTitle = work.title + "　／　" + displayAuthor;
                              return (
                                <button
                                  key={work.id}
                                  type="button"
                                  onClick={(event) => showWorkDetails(work, event.currentTarget)}
                                  aria-label={`${work.title}、${displayAuthor || "作者情報なし"}${selected ? "、本に追加済み" : ""}。作品の詳細を開く`}
                                  aria-pressed={selected}
                                  title={fullTitle}
                                  onMouseEnter={()=>setCaption(fullTitle)} onMouseLeave={()=>setCaption("")}
                                  onFocus={()=>setCaption(fullTitle)} onBlur={()=>setCaption("")}
                                  className={styles.spine} data-wide={Array.from(work.title).length > 9}
                                  style={{ backgroundColor: style.backgroundColor, height: `calc(clamp(136px, min(33dvh - 116px, 46vw), 220px) - ${style.height}px)` }}
                                >
                                  {selected && <span aria-hidden="true" className="absolute left-0 top-0 z-10 grid size-4 place-items-center rounded-full bg-white text-xs font-bold text-emerald-900 shadow">✓</span>}
                                  <span aria-hidden="true" title={displayAuthor} className="spine-line shrink-0 text-right text-xs text-[#fff5dc]">{displayAuthor}</span>
                                  <SpineTitle title={work.title} />
                                </button>
                              );
                            })}
                          </div>
                          <div aria-hidden="true" className={styles.board} />
                        </div>
                      ))}
                      <p className={styles.caption}>{caption || "背表紙を選ぶと、作品の詳細を読めます。"}</p>
                    </div>
                  ) : <p className="rounded-xl bg-white/70 p-5 text-stone-600">本棚に表示できる作品がありません。</p>}
                  {shelfError && <p className="mt-3 text-sm text-red-800" role="alert">{shelfError}</p>}
                </div>
              )}

              {!isLoadingShelf && !shelfError && shelfMode === "authors" && (
                <div className={styles.catalogue}>
                  {authorShelves.length > 0 ? (
                    <>
                    <KanaIndex label="作家一覧の五十音索引" value={authorListLetter} availableLetters={authorAvailableLetters} onChange={selectAuthorLetter} />
                    <p className="mb-3 text-sm text-stone-600">読み情報がない作家は「すべて」に含まれます。</p>
                    <div className={styles.authors}>
                    {authorShelves.map((shelf) => (
                      <button
                          type="button"
                          key={shelf.personId}
                          onClick={() => {
                            setActiveAuthorId(shelf.personId);
                            setActiveAuthor(shelf.author);
                            setAuthorWorks([]);
                            setAuthorOffset(0);
                            setShelfMode("author-works");
                            void requestAuthorWorks(shelf.personId);
                          }}
                          className={styles.author}
                        >
                          <strong>{formatAozoraAuthorDisplayName(shelf.author)}</strong>
                          <span className={styles.count}>{shelf.workCount}作品<span>作品を見る ›</span></span>
                        </button>
                    ))}
                    </div>
                    </>
                  ) : !isLoadingAuthorList && !authorListError ? <p className="rounded-xl bg-white p-5 text-stone-600">作家を表示できる作品がありません。</p> : null}
                    {isLoadingAuthorList && <p className="mt-4 text-sm text-stone-600" role="status">作家一覧を読み込んでいます…</p>}
                    {authorListError && <div className="mt-4 rounded-xl bg-red-50 p-4 text-red-900" role="alert"><p>{authorListError}</p><button type="button" onClick={() => void requestAuthorList()} className="mt-2 min-h-11 underline">再試行</button></div>}
                    {authorListPage.hasMore && <button type="button" onClick={() => void requestAuthorList(authorListPage.nextOffset, true, authorListLetter)} disabled={isLoadingAuthorList} className="mt-4 min-h-11 rounded-lg border border-stone-300 bg-white px-4 py-2">{isLoadingAuthorList ? "読み込み中…" : "作家をもっと見る"}</button>}
                  </div>
              )}

              {!isLoadingShelf && !shelfError && shelfMode === "works" && (
                <div className={styles.catalogue}>
                  <KanaIndex label="作品一覧の五十音索引" value={workListLetter} availableLetters={workAvailableLetters} onChange={selectWorkLetter} />
                  <p className="mb-3 text-sm text-stone-600">読み情報がない作品は「すべて」に含まれます。</p>
                  {listedWorks.length > 0 ? (
                    <div className="grid gap-3">
                      {listedWorks.map(renderWorkCard)}
                    </div>
                  ) : !isLoadingWorkList && !workListError ? <p className="rounded-xl bg-white p-5 text-stone-600">作品一覧を表示できる作品がありません。</p> : null}
                  {isLoadingWorkList && <p className="mt-4 text-sm text-stone-600" role="status">作品一覧を読み込んでいます…</p>}
                  {workListError && <div className="mt-4 rounded-xl bg-red-50 p-4 text-red-900" role="alert"><p>{workListError}</p><button type="button" onClick={() => void requestWorkList()} className="mt-2 min-h-11 underline">再試行</button></div>}
                  {workListPage.hasMore && <button type="button" onClick={() => void requestWorkList(workListPage.nextOffset, true, workListLetter)} disabled={isLoadingWorkList} className="mt-4 min-h-11 rounded-lg border border-stone-300 bg-white px-4 py-2">{isLoadingWorkList ? "読み込み中…" : "作品をもっと見る"}</button>}
                </div>
              )}

              {shelfMode === "author-works" && (
                <div className={styles.catalogue}>
                  <button type="button" onClick={() => { authorRequestIdRef.current += 1; setIsLoadingAuthorWorks(false); setShelfMode("authors"); }} className="min-h-11 underline underline-offset-4">作家の棚へ戻る</button>
                  <h3 ref={authorWorksHeadingRef} tabIndex={-1} className="mt-3 scroll-mt-20 break-words text-xl font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-700">{formatAozoraAuthorDisplayName(activeAuthor)}</h3>
                  {isLoadingAuthorWorks && <p className="mt-4 text-stone-600" role="status">作品を読み込んでいます…</p>}
                  {authorError && (
                    <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-5 text-red-900" role="alert">
                      <p>{authorError}</p>
                      <button type="button" onClick={() => void requestAuthorWorks(activeAuthorId)} className="mt-3 min-h-11 rounded-lg border border-red-300 px-4 py-2">もう一度読み込む</button>
                    </div>
                  )}
                  {!isLoadingAuthorWorks && !authorError && authorWorks.length === 0 && <p className="mt-4 text-stone-600">この作家の作品は見つかりませんでした。</p>}
                  <div className="mt-4 grid gap-3">{authorWorks.map(renderWorkCard)}</div>
                  {authorHasMore && (
                    <button type="button" onClick={() => void requestAuthorWorks(activeAuthorId, authorOffset, true)} disabled={isLoadingAuthorWorks} className="mt-4 min-h-11 rounded-lg border border-stone-300 bg-white px-4 py-2 disabled:opacity-50">
                      {isLoadingAuthorWorks ? "読み込み中…" : "この作家の作品をもっと見る"}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className={styles.search}>
              <h3>作品を検索する</h3>
              <p>作品名や作者名から探せます。</p>
              <div className={styles.query}>
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
                </svg>
                <input
                  type="search"
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); setSearchError(""); }}
                  onKeyDown={(e) => { if (e.key === "Enter") void searchWorks(); }}
                  placeholder="作品名や作者名を入力"
                  aria-label="作品名や作者名を検索"
                  className={styles.field}
                />
                <button type="button" onClick={() => void searchWorks()} disabled={isSearching || !query.trim()} className={styles.primary}>
                  {isSearching ? "検索中…" : "検索"}
                </button>
              </div>
              {searchError && (
                <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-5 text-red-900" role="alert">
                  <p>{searchError}</p>
                  <button type="button" onClick={() => void searchWorks()} disabled={isSearching || !query.trim()} className="mt-3 min-h-11 rounded-lg border border-red-300 px-4 py-2 font-medium disabled:opacity-50">もう一度検索する</button>
                </div>
              )}
              {searched && works.length === 0 && !isSearching && !searchError && (
                <p className="mt-5 rounded-xl bg-white p-6 text-center text-stone-500">作品が見つかりませんでした。</p>
              )}
              {works.length > 0 && (
                <div className="mt-5 grid gap-3">
                  {works.map(renderWorkCard)}
                </div>
              )}
            </div>
          )}
        </section>
        </div>
        <aside className={mobileBookOpen ? "min-w-0" : "hidden min-w-0 lg:block"} aria-label="選択中の本"
          onKeyDown={e=>{if(e.key==="Escape")setMobileBookOpen(false)}}>
          <div className={styles.panel}>
            <button ref={panelClose} type="button" className="ml-4 mt-3 min-h-11 rounded-lg border border-stone-300 px-4 lg:hidden" onClick={()=>setMobileBookOpen(false)}>閉じる</button>
          <SelectedBookPanel
            headingId="selected-book-desktop-heading"
            works={selectedWorks}
            editorNotes={draft.editorNotes}
            estimates={pageEstimates}
            canEdit={loadState === "ready"}
            onMove={moveWork}
            onRemove={removeWork}
            onRetry={retryEstimate}
            onCreateBook={createBook}
          >
            <div className="mt-4">
              <EditorNotesEditor
                notes={draft.editorNotes}
                saveState={saveState}
                disabled={loadState !== "ready"}
                onChange={(editorNotes) => updateDraft((current) => ({ ...current, editorNotes }))}
                onValidityChange={setEditorNotesValid}
              />
            </div>
          </SelectedBookPanel>
          </div>
        </aside>
        </div>
        </div>

        <div hidden={mobileBookOpen} className={`${styles.mobileBar} lg:hidden`}>
          <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold">あなたの本 · {selectedWorks.length}作品</p>
              <p className="truncate text-xs text-stone-600">{selectedWorks.length === 0 ? "本棚から作品を選んでください" : selectedWorks.map((work) => work.title).join("・")}</p>
            </div>
            <button type="button" onClick={() => { shelfOffset.current = window.scrollY; setMobileBookOpen(true); }} aria-expanded={mobileBookOpen} className={styles.primary}>内容を見る</button>
          </div>
        </div>
        {detailWork && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-stone-950/55 p-0 sm:items-center sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget) closeWorkDetails(); }}>
          <section
            ref={detailDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="work-detail-title"
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-[#fffdf8] p-5 shadow-2xl sm:rounded-2xl sm:p-7"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm text-stone-500">青空文庫の作品</p>
                <h2 id="work-detail-title" className="mt-1 break-words text-2xl font-bold">{detailWork.title}</h2>
                <p className="mt-2 break-words text-stone-700">著者：{formatAozoraAuthorDisplayName(detailWork.author) || "カタログに著者情報がありません"}</p>
                <p className="mt-2 text-sm text-stone-600">青空文庫の文字遣い種別：{detailWork.textStyle ?? "不明"}</p>
              </div>
              <button type="button" autoFocus onClick={closeWorkDetails} aria-label="作品詳細を閉じる" className="grid size-11 shrink-0 place-items-center rounded-full border border-stone-300 text-2xl leading-none hover:bg-stone-100">×</button>
            </div>
            {detailWork.contributors && detailWork.contributors.some((person) => person.role && !["著者", "作者", "原著者"].includes(person.role)) && (
              <section className="mt-5 rounded-xl bg-stone-100 p-4" aria-label="関係者">
                <h3 className="font-semibold">関係者</h3>
                <ul className="mt-2 space-y-1 text-sm text-stone-700">
                  {detailWork.contributors.filter((person) => person.role && !["著者", "作者", "原著者"].includes(person.role)).map((person) => (
                    <li key={`${person.role}-${person.name}`}>{person.role}：{person.name}</li>
                  ))}
                </ul>
              </section>
            )}
            <div className="mt-5 rounded-xl border border-stone-200 p-4">
              <h3 className="font-semibold">作品情報</h3>
              {editionBlockReason(detailWork) ? <p>要対応：{editionBlockReason(detailWork)}</p> : <PageEstimateLabel estimate={pageEstimates[detailWork.id] ?? { status: "idle" }} onRetry={() => retryEstimate(detailWork)} />}
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
                {safeAozoraUrl(detailWork.cardUrl) && <a className="min-h-11 inline-flex items-center underline underline-offset-4" href={safeAozoraUrl(detailWork.cardUrl) ?? undefined} target="_blank" rel="noopener noreferrer">図書カードを見る</a>}
                {safeAozoraUrl(detailWork.xhtmlUrl) && <a className="min-h-11 inline-flex items-center underline underline-offset-4" href={safeAozoraUrl(detailWork.xhtmlUrl) ?? undefined} target="_blank" rel="noopener noreferrer">青空文庫で本文を読む</a>}
              </div>
            </div>
            <button type="button" onClick={() => addWork(detailWork)} disabled={isSelected(detailWork.id) || loadState !== "ready" || !canSelectEdition(detailWork, pageEstimates[detailWork.id]?.status)} aria-pressed={isSelected(detailWork.id)} className="mt-5 min-h-12 w-full rounded-xl bg-emerald-900 px-5 py-3 font-semibold text-white disabled:bg-stone-300 disabled:text-stone-600">
              {isSelected(detailWork.id) ? "この作品は本に入っています" : "この作品を本に追加"}
            </button>
            <button type="button" onClick={closeWorkDetails} className="mt-3 min-h-11 w-full rounded-xl border border-stone-300 px-4 py-2 font-medium">本棚に戻る</button>
          </section>
        </div>
      )}
      <div className="pb-32 lg:pb-0"><ShopFooter /></div>
    </main>
  );
}
