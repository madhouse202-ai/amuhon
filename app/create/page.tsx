"use client";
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
type PageEstimate = { status: "idle" | "loading" | "ready" | "error"; pages?: number };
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
    <nav aria-label={label} className="mb-4 rounded-xl border border-stone-200 bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-stone-700">読みの頭文字から探す</p>
        <button type="button" aria-pressed={value === null} onClick={() => onChange(null)} className={`min-h-11 rounded-lg px-3 text-sm ${value === null ? "bg-stone-800 text-white" : "border border-stone-300 bg-white"}`}>すべて</button>
      </div>
      <div className="space-y-1">
        {GOJUON_ROWS.map((row) => (
          <div key={row[0]} role="group" aria-label={`${row[0]}行`} className="grid grid-cols-5 gap-1">
            {row.map((letter) => (
              <button
                key={letter}
                type="button"
                disabled={!available.has(letter)}
                aria-label={`${letter}から始まる${label.replace("の五十音索引", "")}`}
                aria-pressed={value === letter}
                onClick={() => onChange(letter)}
                className={`min-h-11 min-w-8 rounded-md text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-700 ${value === letter ? "bg-amber-900 text-white" : "bg-stone-100 text-stone-800 enabled:hover:bg-amber-100"} disabled:cursor-not-allowed disabled:bg-stone-50 disabled:text-stone-300`}
              >{letter}</button>
            ))}
            {Array.from({ length: 5 - row.length }, (_, index) => <span key={`empty-${index}`} aria-hidden="true" />)}
          </div>
        ))}
      </div>
    </nav>
  );
}

const pageEstimateCache = new Map<string, number>();
const pageEstimateRequests = new Map<string, Promise<number>>();
let pageEstimateQueue = Promise.resolve();

function getPageEstimate(work: Work): Promise<number> {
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
    pageEstimateCache.set(work.xhtmlUrl, result.pageCount);
    return result.pageCount as number;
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
  if (estimate.status === "loading") return <p className="mt-2 text-sm text-stone-500" role="status">ページ数を計算中…</p>;
  if (estimate.status === "ready") return <p className="mt-2 text-sm text-stone-600">本文確認済み：約{estimate.pages}ページ</p>;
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
  const palettes = ["#7f3f37", "#3d6255", "#4a5878", "#805a34", "#58465f", "#506d79"];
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
  onMove: (index: number, direction: "up" | "down") => void;
  onRemove: (id: string) => void;
  onRetry: (work: Work) => void;
  onCreateBook: () => void;
  headingId: string;
}) {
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
    <section className="rounded-2xl bg-white p-4 shadow-sm sm:p-5" aria-labelledby={headingId}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-xl font-bold">あなたの本</h2>
        <span className="text-sm text-stone-500">{works.length}作品</span>
      </div>
      {works.length === 0 ? (
        <p className="mt-4 text-sm text-stone-500">本棚から作品を選ぶと、ここに並びます。</p>
      ) : (
        <ol className="mt-3 divide-y divide-stone-200">
          {works.map((work, index) => {
            const estimate = estimates[work.id] ?? { status: "idle" as const };
            const estimatedBodyPages = bodyPageCounts[index];
            return (
              <li key={work.id} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <p className="break-words text-sm font-medium"><span className="mr-1 text-stone-500">{index + 1}.</span>{work.title}</p>
                  <p className="mt-1 break-words text-xs text-stone-600">{formatAozoraAuthorDisplayName(work.author) || "作者情報なし"}</p>
                  <p className="mt-1 text-xs text-stone-600">
                    {estimatedBodyPages !== null ? `本文：約${estimatedBodyPages}ページ` : estimate.status === "error" || estimate.status === "ready" ? "本文ページ数を確認できません" : "本文ページ数を計算中…"}
                    {estimatedBodyPages === null && (estimate.status === "error" || estimate.status === "ready") && <button type="button" onClick={() => onRetry(work)} className="ml-2 min-h-8 underline underline-offset-2">再計算</button>}
                  </p>
                </div>
                <div className="grid shrink-0 grid-cols-2 gap-1">
                  <button type="button" onClick={() => onMove(index, "up")} disabled={!canEdit || index === 0} aria-label={`${work.title}を上へ移動`} className="min-h-11 min-w-11 rounded-lg bg-stone-100 text-sm disabled:opacity-35">↑</button>
                  <button type="button" onClick={() => onMove(index, "down")} disabled={!canEdit || index === works.length - 1} aria-label={`${work.title}を下へ移動`} className="min-h-11 min-w-11 rounded-lg bg-stone-100 text-sm disabled:opacity-35">↓</button>
                  <button type="button" onClick={() => onRemove(work.id)} disabled={!canEdit} aria-label={`${work.title}を本から削除`} className="col-span-2 min-h-11 rounded-lg text-sm text-stone-600 disabled:opacity-50">削除</button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {children}
      <div className="sticky bottom-0 z-10 mt-3 border-t border-stone-200 bg-white pt-3 pb-[max(8px,env(safe-area-inset-bottom))]">
      <p className="text-sm text-stone-700" role="status">
        {finishedLayout
          ? `本文合計：約${finishedLayout.bodyPageCount}ページ　仕上がり予想ページ数：約${finishedLayout.totalPageCount}ページ`
          : works.length ? `本文・仕上がりページ数を確認中（残り${unresolved}作品）` : "作品を選ぶと本文合計と仕上がり予想ページ数を表示します。"}
      </p>
      <button type="button" onClick={onCreateBook} disabled={works.length === 0 || !canEdit} className="mt-4 min-h-12 w-full rounded-xl bg-stone-800 px-4 py-3 font-semibold text-white transition hover:bg-stone-700 disabled:cursor-not-allowed disabled:opacity-40">表紙を作る</button>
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
    <article className="flex min-w-0 flex-col justify-between gap-4 rounded-2xl bg-white p-5 shadow-sm sm:flex-row sm:items-center">
      <div className="min-w-0">
        <h3 className="break-words text-xl font-bold">{work.title}</h3>
        <p className="mt-1 text-stone-600">{formatAozoraAuthorDisplayName(work.author) || "作者情報なし"}</p>
        <p className="mt-1 text-xs text-stone-500">青空文庫の文字遣い種別：{work.textStyle ?? "不明"}</p>
        <button type="button" onClick={(event) => onDetails(work, event.currentTarget)} className="mt-2 min-h-11 text-left text-sm font-medium underline underline-offset-4">作品の詳細を見る</button>
        {cardUrl && (
          <a className="mt-2 inline-flex min-h-11 items-center text-sm underline underline-offset-4" href={cardUrl} target="_blank" rel="noopener noreferrer">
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
        className={`min-h-11 shrink-0 rounded-xl px-5 py-3 font-medium transition ${selected
          ? "bg-stone-200 text-stone-500"
          : "bg-stone-800 text-white hover:bg-stone-700 disabled:opacity-50"}`}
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
  const [capacity,setCapacity] = useState(12);
  const [caption,setCaption] = useState("");
  const shelfRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const shelf = shelfRef.current;
    if (!shelf) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      const minWidth = width < 440 ? 56 : 53;
      setCapacity(Math.max(1, Math.floor((width + 4) / minWidth)));
    });
    observer.observe(shelf);
    return () => observer.disconnect();
  }, [discoveryMode, shelfMode, shelfWorks, isLoadingShelf, shelfError]);
  const shelfWorkIdsRef = useRef<string[]>([]);

  const requestDiscovery = useCallback(async () => {
    setShelfError("");
    setIsLoadingShelf(true);
    try {
      const response = await fetch("/api/works?browse=discover", { cache: "no-store" });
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
      const response = await fetch(`/api/works?${params.toString()}`, { cache: "no-store" });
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
      const response = await fetch(`/api/works?${params.toString()}`, { cache: "no-store" });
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
      const response = await fetch(`/api/works?${params.toString()}`, { cache: "no-store" });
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
      const response = await fetch(`/api/works?${params.toString()}`, { cache: "no-store" });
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
      (pages) => setPageEstimates((current) => ({ ...current, [work.id]: { status: "ready", pages } })),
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
      const response = await fetch(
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

  const moveWork = (
    index: number,
    direction: "up" | "down"
  ) => {
    const newWorks = [...selectedWorks];

    if (direction === "up" && index > 0) {
      [newWorks[index - 1], newWorks[index]] = [
        newWorks[index],
        newWorks[index - 1],
      ];
    }

    if (
      direction === "down" &&
      index < newWorks.length - 1
    ) {
      [newWorks[index], newWorks[index + 1]] = [
        newWorks[index + 1],
        newWorks[index],
      ];
    }

    setSelectedWorks(newWorks);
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

    if (!editorNotesValid) return;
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
    <main className="min-h-screen bg-stone-50 px-3 py-4 text-stone-800 sm:px-6">
      <div className="mx-auto max-w-[1536px] pb-28 lg:pb-0">

        <CreationProgress currentStep={1} />
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-serif text-2xl font-bold tracking-widest">編む本</h1>
          <DraftSaveStatus loadState={loadState} saveState={saveState} onRetry={() => flushDraft()} />
        </div>



        {process.env.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE === "true" && <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">本人限定の非公開テストです。対象作品から選書できます。公開・販売の権利承認は行わず、Stripe test mode以外の決済はできません。</p>}



        {/* 本棚からの選書を基本にし、検索も同じ画面から使えるようにする */}
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_clamp(18rem,25vw,23rem)]">
        <div className={mobileBookOpen ? "hidden lg:block" : "min-w-0"}>
        <section className="mt-0" aria-labelledby="work-discovery-heading">
          <h2 id="work-discovery-heading" className="sr-only">本棚から探す</h2>
          <div className="flex flex-wrap gap-1 text-sm font-semibold sm:gap-2" aria-label="作品の見つけ方">
                <button
                  type="button"
                  aria-pressed={discoveryMode === "shelf" && shelfMode === "bookshelf"}
                  onClick={() => { setDiscoveryMode("shelf"); setShelfMode("bookshelf"); }}
                  className={`min-h-11 rounded-lg px-2 py-2 sm:px-4 ${discoveryMode === "shelf" && shelfMode === "bookshelf" ? "bg-stone-800 text-white" : "bg-white text-stone-700"}`}
                >本棚</button>
                <button
                  type="button"
                  aria-pressed={discoveryMode === "shelf" && (shelfMode === "authors" || shelfMode === "author-works")}
                  onClick={() => {
                    setDiscoveryMode("shelf"); setShelfMode("authors");
                    if (authorShelves.length === 0 && !isLoadingAuthorList) void requestAuthorList();
                  }}
                  className={`min-h-11 rounded-lg px-2 py-2 sm:px-4 ${discoveryMode === "shelf" && (shelfMode === "authors" || shelfMode === "author-works") ? "bg-stone-800 text-white" : "bg-white text-stone-700"}`}
                >作家一覧</button>
                <button
                  type="button"
                  aria-pressed={discoveryMode === "shelf" && shelfMode === "works"}
                  onClick={() => {
                    setDiscoveryMode("shelf"); setShelfMode("works");
                    if (listedWorks.length === 0 && !isLoadingWorkList) void requestWorkList();
                  }}
                  className={`min-h-11 rounded-lg px-2 py-2 sm:px-4 ${discoveryMode === "shelf" && shelfMode === "works" ? "bg-stone-800 text-white" : "bg-white text-stone-700"}`}
                >作品一覧</button>
            <button type="button" aria-pressed={discoveryMode === "search"} onClick={() => setDiscoveryMode("search")}
              className="min-h-11 rounded-lg bg-white px-2 py-2 aria-pressed:bg-stone-800 aria-pressed:text-white sm:px-4">検索する</button>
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
                <div className="rounded-2xl border border-amber-950/10 bg-[#eee5d4] p-3 shadow-inner">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
                    <div>
                      <h3 className="text-sm font-bold text-stone-800 sm:text-lg">青空文庫の本棚</h3>
                    </div>
                    <button type="button" onClick={() => void requestAnotherBookshelf()} disabled={isRefreshingShelf} className="min-h-11 rounded-xl bg-amber-950 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-amber-900 disabled:opacity-60">
                      {isRefreshingShelf ? "本棚を整えています…" : "ほかの本棚を見る"}
                    </button>
                  </div>
                  {refreshShelfError && <p className="mb-3 text-sm text-red-800" role="alert">{refreshShelfError}</p>}
                  {shelfWorks.length > 0 ? (
                    <div ref={shelfRef} className="space-y-2" aria-label="作品の本棚">
                      {groupShelfRows(shelfWorks, capacity).map((row, rowIndex) => (
                        <div key={`shelf-${rowIndex}`} className="min-w-0" aria-label={`${rowIndex + 1}段目の本棚`}>
                          <div className="flex items-end gap-1">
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
                                  className="relative flex min-w-0 max-w-24 flex-1 items-stretch justify-center gap-1 overflow-hidden rounded-t border border-black/20 px-0.5 py-2 [container-type:size] text-[#fff8e9] shadow-md transition hover:-translate-y-1 focus-visible:z-10 focus-visible:outline-3 focus-visible:outline-amber-800"
                                  style={{ backgroundColor: style.backgroundColor, height: `calc(clamp(136px, min(50dvh - 172px, 46vw), 232px) - ${style.height}px)` }}
                                >
                                  <span aria-hidden="true" className="absolute inset-y-0 left-1 w-px bg-white/20" />
                                  {selected && <span aria-hidden="true" className="absolute left-0 top-0 z-10 grid size-4 place-items-center rounded-full bg-white text-xs font-bold text-emerald-900 shadow">✓</span>}
                                  <span aria-hidden="true" title={displayAuthor} className="spine-line shrink-0 text-right text-xs text-[#fff5dc]">{displayAuthor}</span>
                                  <SpineTitle title={work.title} />
                                </button>
                              );
                            })}
                          </div>
                          <div aria-hidden="true" className="h-3 rounded-sm border-t-2 border-[#bd9a69] bg-gradient-to-b from-[#9a7145] to-[#76512d] shadow-[0_5px_6px_rgba(50,31,13,.25)]" />
                        </div>
                      ))}
                      <p className="min-h-5 text-sm text-stone-800 [overflow-wrap:anywhere]">{caption || "背表紙を選ぶと、作品の詳細を読めます。"}</p>
                    </div>
                  ) : <p className="rounded-xl bg-white/70 p-5 text-stone-600">本棚に表示できる作品がありません。</p>}
                  {shelfError && <p className="mt-3 text-sm text-red-800" role="alert">{shelfError}</p>}
                </div>
              )}

              {!isLoadingShelf && !shelfError && shelfMode === "authors" && (
                <div className="mt-5">
                  {authorShelves.length > 0 ? (
                    <>
                    <p className="mb-3 text-sm text-stone-600">青空文庫CSVの姓読み・名読みを使って表示します。読み情報がない作家は「すべて」に含まれます。</p>
                    <KanaIndex label="作家一覧の五十音索引" value={authorListLetter} availableLetters={authorAvailableLetters} onChange={selectAuthorLetter} />
                    <div className="grid gap-2 sm:grid-cols-2">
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
                          className="flex min-h-14 min-w-0 items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white px-4 py-3 text-left hover:bg-stone-50"
                        ><span className="min-w-0"><strong className="block break-words">{formatAozoraAuthorDisplayName(shelf.author)}</strong><span className="mt-1 block text-sm text-stone-600">{shelf.workCount}作品 · {shelf.sampleTitles.slice(0, 2).join("・")}</span></span><span aria-hidden="true" className="text-xl">›</span></button>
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
                <div className="mt-5">
                  <p className="mb-3 text-sm text-stone-600">青空文庫CSVの作品名読み・ソート用読みを使って表示します。読み情報がない作品は「すべて」に含まれます。</p>
                  <KanaIndex label="作品一覧の五十音索引" value={workListLetter} availableLetters={workAvailableLetters} onChange={selectWorkLetter} />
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
                <div className="mt-5">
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
            <div className="mt-6">
              <p className="text-stone-600">作品名や作者名から探せます。</p>
              <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                <input
                  type="search"
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); setSearchError(""); }}
                  onKeyDown={(e) => { if (e.key === "Enter") void searchWorks(); }}
                  placeholder="作品名や作者名を入力"
                  aria-label="作品名や作者名を検索"
                  className="min-h-12 min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-5 py-3 outline-none focus:border-stone-500"
                />
                <button type="button" onClick={() => void searchWorks()} disabled={isSearching || !query.trim()} className="min-h-12 rounded-xl bg-stone-800 px-6 py-3 font-medium text-white transition hover:bg-stone-700 disabled:opacity-50">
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
          <div className="w-full min-w-0 rounded-2xl bg-white">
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

        <div hidden={mobileBookOpen} className="fixed inset-x-0 bottom-0 z-40 border-t border-stone-200 bg-[#fffdf8] p-3 shadow-[0_-6px_22px_rgba(0,0,0,.12)] lg:hidden">
          <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold">あなたの本 · {selectedWorks.length}作品</p>
              <p className="truncate text-xs text-stone-600">{selectedWorks.length === 0 ? "本棚から作品を選んでください" : selectedWorks.map((work) => work.title).join("・")}</p>
            </div>
            <button type="button" onClick={() => { shelfOffset.current = window.scrollY; setMobileBookOpen(true); }} aria-expanded={mobileBookOpen} className="min-h-11 shrink-0 rounded-lg bg-stone-800 px-4 py-2 text-sm font-semibold text-white">内容を見る</button>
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
    </main>
  );
}
