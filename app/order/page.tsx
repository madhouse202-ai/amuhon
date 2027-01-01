"use client";

import { ShopFooter, ShopLinks } from "../shop-footer";
import "@fontsource/shippori-mincho/500.css";
import "@fontsource/zen-maru-gothic/400.css";
import { CoverFrontPreview } from "../cover-front-preview";
import styles from "../purchase.module.css";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Upload } from "tus-js-client";

import { checkCurrentEdition, currentEdition, preprintAction, preprintStatus, resumeMessage } from "@/lib/preprint-browser";
import { QUOTE_KEY, RECHECK, sameQuote, verifiedQuote, type PurchaseQuote } from "@/lib/purchase-quote";
import { bookLayoutKey, loadBookData, type BookData } from "@/lib/book";
import { formatAozoraAuthorDisplayName } from "@/lib/aozora-author-display";
import { isSubmissionPageCount } from "@/lib/production";
import { createOrderTusHeaders, inspectOrderTusCredentials } from "@/lib/order-tus";
import { getSupabasePublicCredential } from "@/lib/supabase-public-credential";
import { FINAL_PRELOADED_WORKS_SESSION_KEY, parseFinalPreviewWorkTexts } from "@/lib/final-typography-preview";
import {
  JAPANESE_PREFECTURES,
  validateOrderCustomer,
  type OrderCustomer,
  type OrderFieldErrors,
} from "@/lib/order";

const COVER_PAGE_COUNT_SESSION_KEY = "amuhon-cover-page-count";
const ORDER_IDEMPOTENCY_SESSION_KEY = "amuhon-order-idempotency-key";
const DIRECT_UPLOAD_SESSION_KEY = "amuhon-order-direct-upload";
const DIRECT_UPLOAD_EXPERIMENT = process.env.NEXT_PUBLIC_ORDER_DIRECT_UPLOAD_EXPERIMENT === "true";
const TUS_AUTH_DIAGNOSTICS = process.env.NODE_ENV === "development" && DIRECT_UPLOAD_EXPERIMENT &&
  process.env.NEXT_PUBLIC_ORDER_UPLOAD_DIAGNOSTICS === "true";
const MAX_ORDER_ASSET_BYTES = 40_000_000;
const SERVER_PREPRINT = process.env.NEXT_PUBLIC_AMUHON_PREPRINT === "1" && process.env.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE !== "true";
const AUTO_FILE_GENERATION_ENABLED = process.env.NODE_ENV === "development";

const emptyCustomer: OrderCustomer = {
  name: "",
  postalCode: "",
  prefecture: "",
  city: "",
  address: "",
  phone: "",
  email: "",
};

type SavedDraft = { id: string; status: string; createdAt: string };
type CheckoutSummary = {
  digest?:string; currency?:string; pricingVersion?:string; deliveryConfirmed?:boolean; review?:boolean; priceConsistent?:boolean; amountYen?:number|null;
  resumeState?:string;
  orderNumber?: string; title?: string;
  status?: string;
  pageCount?: number | null;
  filesVerified: boolean;
  quotedAmountYen?: number | null;
  canCheckout: boolean;
};
type DirectUploadIntent = {
  attemptId: string;
  expiresAt: string;
  bucket: string;
  tusEndpoint: string;
  bodyObjectKey: string;
  coverObjectKey: string;
  bodyUploadSignature: string;
  coverUploadSignature: string;
  uploadMaxBytes: number;
  verified: false;
  diagnostics?: { signerAndTusProjectMatch: boolean };
};
type ValidationJobState = "not_registered" | "registering" | "queued" | "validating" | "succeeded" | "registration_failed";
type TusDiagnostic = {
  asset: "本文PDF" | "カバーPNG";
  signatureMatches: boolean;
  signaturePresent: boolean;
  signatureHasThreeParts: boolean;
  apiKeyMatches: boolean;
  signerAndTusProjectMatch: boolean | null;
};
type OrderFiles = { bodyPdf: File; coverPng: File };

const ORDER_FLOW_STEPS = ["お届け先を入力", "お支払い"] as const;

function OrderFlowSteps({ currentStep, privateTest = false }: { currentStep: 1 | 2 | 3 | 4; privateTest?: boolean }) {
  const labels = privateTest ? ["本の確認", "本人限定テスト", "価格確定", "Stripe test"] as const : ORDER_FLOW_STEPS;
  return (
    <nav aria-label="注文の工程" className="mb-5">
      <ol className={privateTest ? "grid grid-cols-4 gap-1 text-xs" : "grid grid-cols-2 gap-2 text-sm"}>
        {labels.map((label, index) => {
          const step = privateTest ? index + 1 : index + 4;
          const stage = privateTest ? currentStep : currentStep >= 3 ? 5 : 4;
          const current = step === stage;
          const complete = step < stage;
          const className = `flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-lg px-1 py-2 sm:gap-2 sm:px-3 ${
            current ? "bg-stone-900 font-bold text-white" : complete ? "bg-stone-200 text-stone-800" : "bg-stone-100 text-stone-500"
          }`;
          return (
            <li key={label} className="min-w-0">
              <span className={className} aria-current={current ? "step" : undefined}>
                <span aria-hidden="true" className="shrink-0">{complete ? "✓" : step}</span>
                <span className="truncate">{label}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export default function OrderPage() {
  const router = useRouter();
  const [book, setBook] = useState<BookData | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [deliveryEntered, setDeliveryEntered] = useState(false);
  const [draftReadError, setDraftReadError] = useState(false);
  const [privateStagingTestMode, setPrivateStagingTestMode] = useState(false);
  const [customer, setCustomer] = useState<OrderCustomer>(emptyCustomer);
  const [fieldErrors, setFieldErrors] = useState<OrderFieldErrors>({});
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const [draft, setDraft] = useState<SavedDraft | null>(null);
  const [bodyPdfFile, setBodyPdfFile] = useState<File | null>(null);
  const [coverPngFile, setCoverPngFile] = useState<File | null>(null);
  const [autoGeneratedFiles, setAutoGeneratedFiles] = useState<OrderFiles | null>(null);
  const [uploadMode, setUploadMode] = useState<"automatic" | "manual">(
    SERVER_PREPRINT || (process.env.NODE_ENV === "development" && !DIRECT_UPLOAD_EXPERIMENT) ? "automatic" : "manual",
  );
  const [filesSaved, setFilesSaved] = useState(false);
  const [checkoutSummary, setCheckoutSummary] = useState<CheckoutSummary | null>(null);
  const [checkingCheckoutStatus, setCheckingCheckoutStatus] = useState(false);
  const [validationJobState, setValidationJobState] = useState<ValidationJobState>("not_registered");
  const [uploadProgress, setUploadProgress] = useState<{ bodyPdf: number; coverPng: number } | null>(null);
  const [tusDiagnostics, setTusDiagnostics] = useState<TusDiagnostic[]>([]);
  const [declaredPageCount, setDeclaredPageCount] = useState<number | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const actionInProgressRef = useRef(false);
  const directAttemptIdRef = useRef<string | null>(null);
  const usesDirectUpload = !privateStagingTestMode && DIRECT_UPLOAD_EXPERIMENT && uploadMode === "manual";

  const [edition, setEdition] = useState<PurchaseQuote | null>(null);
  const [preparation, setPreparation] = useState("仕上がりと価格を確認しています…");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!book || !SERVER_PREPRINT || draft) return;
    let active = true;
    async function restore() {
      const {digest,selection} = await currentEdition(book ?? undefined);
      const id = localStorage.getItem("amuhon-preprint-id");
      if (!id) throw Error(RECHECK);
      const state = await preprintStatus(id);
      if (!active) return;
      if (state.digest !== digest || localStorage.getItem("amuhon-preprint-id") !== id) throw Error(RECHECK);
      if (state.status === "paid") {
        router.replace("/order/success?order_id="+id);
        return;
      }
      if (state.review || ["unknown","pending","review"].includes(state.resumeState)) {
        setPreparation(resumeMessage(state.review ? "review" : state.resumeState));
        return;
      }
      const next = verifiedQuote({id,digest,pages:selection.declaredBodyPdfPageCount},state);
      const prior = JSON.parse(sessionStorage.getItem(QUOTE_KEY) ?? "null");
      if ((!prior && !state.deliveryConfirmed) || (prior && !sameQuote(prior,next))) throw Error(RECHECK);
      setEdition(next);
      setDeclaredPageCount(next.pages);
      setCheckoutSummary(state);
      if (state.deliveryConfirmed) {
        setFilesSaved(true);
        setDraft({id,status:state.status,createdAt:""});
      }
    }
    void restore().catch(() => { if (active) setPreparation(RECHECK); });
    return () => { active=false; };
  }, [book, draft, retry, router]);

  async function confirmDelivery() {
    if (!edition || !checkoutSummary?.filesVerified || actionInProgressRef.current) return;
    actionInProgressRef.current=true;
    setSaving(true);
    setError("");
    try {
      const state = await preprintStatus(edition.id);
      if ((await currentEdition()).digest !== edition.digest || localStorage.getItem("amuhon-preprint-id") !== edition.id ||
          !sameQuote(edition,verifiedQuote(edition,state))) throw Error(RECHECK);
      const result = await preprintAction(edition.id,"confirm",{digest:edition.digest,customer});
      if (!result.confirmed) throw Error();
      setDeliveryEntered(true);
      setCheckoutSummary(null);
      setFilesSaved(true);
      setDraft({id:edition.id,status:"preparing",createdAt:""});
    } catch (cause) {
      setError(cause instanceof Error && cause.message===RECHECK ? RECHECK :
        "本の版・注文状況または配送先を確認できません。内容を再確認してください。");
    }
    finally { actionInProgressRef.current=false; setSaving(false); }
  }

  useEffect(() => {
    if (!draft || !filesSaved) return;
    let active = true;
    const statusPath = privateStagingTestMode
      ? `/api/private-staging-order-flow/${encodeURIComponent(draft.id)}/status`
      : `/api/orders/${encodeURIComponent(draft.id)}/status`;
    void fetch(statusPath, { method:SERVER_PREPRINT?"POST":"GET", cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error("status_unavailable");
        return await response.json() as CheckoutSummary;
      })
      .then((summary) => {
        if (!active) return;
        setCheckoutSummary(summary);
        if (SERVER_PREPRINT && summary.status==="paid") router.replace("/order/success?order_id="+draft.id);
      })
      .catch(() => { if (active) setCheckoutSummary(null); });
    return () => { active = false; };
  }, [draft, filesSaved, privateStagingTestMode, router]);

  async function beginStripeCheckout() {
    if (!privateStagingTestMode && (!accepted || !checkoutSummary?.filesVerified || !Number.isSafeInteger(checkoutSummary.quotedAmountYen))) return;
    if (!draft || !checkoutSummary?.canCheckout || (DIRECT_UPLOAD_EXPERIMENT && !privateStagingTestMode) || actionInProgressRef.current) return;
    actionInProgressRef.current = true;
    setSaving(true);
    setError("");
    try {
      if (SERVER_PREPRINT) {
        const state = await checkCurrentEdition(draft.id);
        if (!edition || !sameQuote(edition,verifiedQuote(edition,state))) throw Error(RECHECK);
      }
      const checkoutPath = privateStagingTestMode
        ? `/api/private-staging-order-flow/${encodeURIComponent(draft.id)}/checkout`
        : `/api/orders/${encodeURIComponent(draft.id)}/checkout`;
      const response = await fetch(checkoutPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        credentials: "same-origin",
      });
      const result = await response.json() as { checkoutUrl?: unknown; checkoutHost?: unknown; alreadyPaid?: boolean; error?: string };
      if (response.ok && result.alreadyPaid === true) {
        router.replace(privateStagingTestMode
          ? `/order/private-test-result?order_id=${encodeURIComponent(draft.id)}`
          : `/order/success?order_id=${encodeURIComponent(draft.id)}`);
        return;
      }
      if (!response.ok || typeof result.checkoutUrl !== "string") throw new Error(result.error ?? "決済を開始できませんでした。");
      const checkoutUrl = new URL(result.checkoutUrl);
      if (checkoutUrl.protocol !== "https:" || checkoutUrl.username !== "" || checkoutUrl.password !== "" ||
          checkoutUrl.port !== "" || typeof result.checkoutHost !== "string" ||
          checkoutUrl.hostname.toLowerCase() !== result.checkoutHost) {
        throw new Error("決済画面の接続先を確認できませんでした。");
      }
      window.location.assign(checkoutUrl.toString());
    } catch (checkoutError) {
      if (SERVER_PREPRINT) { setAccepted(false); setCheckoutSummary(null); }
      setError(checkoutError instanceof Error ? checkoutError.message : "決済を開始できませんでした。");
      actionInProgressRef.current = false;
      setSaving(false);
    }
  }

  async function retryCheckoutStatus() {
    if (!draft || checkingCheckoutStatus) return;
    setCheckingCheckoutStatus(true);
    setAccepted(false);
    try {
      const statusPath = privateStagingTestMode
        ? `/api/private-staging-order-flow/${encodeURIComponent(draft.id)}/status`
        : `/api/orders/${encodeURIComponent(draft.id)}/status`;
      const response = await fetch(statusPath, {
        method:SERVER_PREPRINT?"POST":"GET",
        cache: "no-store", credentials: "same-origin",
      });
      if (!response.ok) throw new Error("status_unavailable");
      const summary=await response.json() as CheckoutSummary;
      setCheckoutSummary(summary);
      if (SERVER_PREPRINT && summary.status==="paid") router.replace("/order/success?order_id="+draft.id);
      setError("");
    } catch {
      setError("検証済みファイルと価格を確認できませんでした。時間をおいて再確認してください。");
    } finally {
      setCheckingCheckoutStatus(false);
    }
  }

  useEffect(() => {
    let currentBook: BookData;
    try {
      currentBook = loadBookData();
    } catch {
      // Never place a damaged optional-text snapshot into an order request.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDraftReadError(true);
      return;
    }
    // Browser storage is read after mount; delivery information is never persisted there.
    setBook(currentBook);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
    setPrivateStagingTestMode(process.env.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE === "true" && loopback);
    try {
      const savedIdempotencyKey = sessionStorage.getItem(ORDER_IDEMPOTENCY_SESSION_KEY);
      if (savedIdempotencyKey && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(savedIdempotencyKey)) {
        idempotencyKeyRef.current = savedIdempotencyKey;
      }
      const saved = sessionStorage.getItem(COVER_PAGE_COUNT_SESSION_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { bodyPdfPageCount?: unknown; pageCount?: unknown; worksKey?: unknown };
        const pageCount = parsed.bodyPdfPageCount ?? parsed.pageCount;
        if (parsed.worksKey === bookLayoutKey(currentBook) && Number.isInteger(pageCount) && Number(pageCount) > 0) {
          setDeclaredPageCount(Number(pageCount));
        }
      }
      if (!SERVER_PREPRINT && DIRECT_UPLOAD_EXPERIMENT) {
        const directState = sessionStorage.getItem(DIRECT_UPLOAD_SESSION_KEY);
        if (directState) {
          const parsed = JSON.parse(directState) as {
            id?: unknown; status?: unknown; createdAt?: unknown; attemptId?: unknown; uploaded?: unknown;
            validationJobState?: unknown;
          };
          if (typeof parsed.id === "string" && /^[0-9a-f-]{36}$/i.test(parsed.id) &&
              (parsed.status === "draft" || parsed.status === "preparing") && typeof parsed.createdAt === "string" &&
              typeof parsed.attemptId === "string" && /^[0-9a-f-]{36}$/i.test(parsed.attemptId)) {
            directAttemptIdRef.current = parsed.attemptId;
            setDraft({ id: parsed.id, status: parsed.status, createdAt: parsed.createdAt });
            if (parsed.uploaded === true) setFilesSaved(true);
            if (parsed.validationJobState === "queued" || parsed.validationJobState === "validating" ||
                parsed.validationJobState === "succeeded" || parsed.validationJobState === "registration_failed") {
              setValidationJobState(parsed.validationJobState);
            } else if (parsed.uploaded === true) {
              setValidationJobState("not_registered");
            }
          }
        }
      }
    } catch {
      setDeclaredPageCount(null);
    }
  }, []);

  if (!AUTO_FILE_GENERATION_ENABLED && !SERVER_PREPRINT) {
    return (
      <main className="min-h-screen bg-stone-50 px-4 py-12 text-stone-800 sm:px-6">
        <section className="mx-auto max-w-xl rounded-2xl bg-white p-6 shadow-sm sm:p-8" role="status">
          <OrderFlowSteps currentStep={1} />
          <h1 className="text-2xl font-bold">オンライン注文を準備しています</h1>
          <p className="mt-4 leading-7 text-stone-700">印刷用データを購入者の端末へ渡さず、サーバーでページ数・価格を確認してから製造する仕組みを整備しています。準備が完了するまで注文情報の保存や決済は開始しません。</p>
          <Link href="/final" className="mt-6 inline-flex min-h-12 items-center rounded-xl bg-stone-800 px-5 py-3 font-semibold text-white">仕上がりの確認に戻る</Link>
        </section>
      </main>
    );
  }

  function updateCustomer(field: keyof OrderCustomer, value: string) {
    setCustomer((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
  }

  function continueToConfirmation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (privateStagingTestMode) {
      setStep("confirm");
      return;
    }
    const result = validateOrderCustomer(customer);
    setFieldErrors(result.errors);
    if (!result.customer) return;
    setCustomer(result.customer);
    setStep("confirm");
  }

  async function generateOrderFiles(): Promise<OrderFiles> {
    if (!book || !isSubmissionPageCount(declaredPageCount ?? -1)) {
      throw new Error("/final の組版ページ数が未確定または対象範囲外です。/final で本を組版してから再試行してください。");
    }

    let storedWorks: string | null = null;
    try {
      storedWorks = sessionStorage.getItem(FINAL_PRELOADED_WORKS_SESSION_KEY);
    } catch {
      // The browser-only optimization is optional; the local renderer retains its existing Aozora fetch path.
    }
    let preloadedWorks: ReturnType<typeof parseFinalPreviewWorkTexts> = null;
    if (storedWorks !== null) {
      try {
        preloadedWorks = parseFinalPreviewWorkTexts(JSON.parse(storedWorks) as unknown, book);
      } catch {
        preloadedWorks = null;
      }
      if (!preloadedWorks) {
        throw new Error("本文の引き継ぎ情報が現在の作品選択と一致しません。完成した本を開き直してから再試行してください。");
      }
    }

    const response = await fetch("/api/dev/order-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ book, bodyPdfPageCount: declaredPageCount, ...(preloadedWorks ? { preloadedWorks } : {}) }),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => null) as { error?: unknown; diagnosticCode?: unknown } | null;
      const message = typeof result?.error === "string"
        ? result.error
        : "ローカル本文PDFを生成できませんでした。ファイルは注文へ送信されていません。";
      const diagnosticCode = process.env.NODE_ENV === "development" &&
        typeof result?.diagnosticCode === "string" && /^[A-Z][A-Z0-9_]{2,63}$/u.test(result.diagnosticCode)
        ? `（診断コード: ${result.diagnosticCode}）`
        : "";
      throw new Error(`${message}${diagnosticCode}`);
    }
    if (!response.headers.get("content-type")?.toLowerCase().startsWith("application/pdf")) {
      throw new Error("本文PDF生成サービスの応答形式が正しくありません。");
    }
    const pageCount = Number(response.headers.get("x-body-pdf-page-count"));
    if (!isSubmissionPageCount(pageCount) || pageCount !== declaredPageCount) {
      throw new Error("生成したPDFのページ数が /final の組版結果と一致しません。");
    }
    const bodyBlob = await response.blob();
    if (bodyBlob.size > MAX_ORDER_ASSET_BYTES) throw new Error("生成した本文PDFが40,000,000バイトを超えています。");

    const { createSpreadCoverPngBlob } = await import("@/lib/print-cover-renderer");
    const coverBlob = await createSpreadCoverPngBlob(book, pageCount);
    if (coverBlob.size > MAX_ORDER_ASSET_BYTES) throw new Error("生成したカバーPNGが40,000,000バイトを超えています。");
    try {
      sessionStorage.removeItem(FINAL_PRELOADED_WORKS_SESSION_KEY);
    } catch {
      // This temporary public-text snapshot is optional browser state.
    }

    return {
      bodyPdf: new File([bodyBlob], "amuhon-body.pdf", { type: "application/pdf" }),
      coverPng: new File([coverBlob], "amuhon-cover.png", { type: "image/png" }),
    };
  }

  async function uploadOrderFiles(target: SavedDraft, files: OrderFiles) {
    if (!files.bodyPdf || !files.coverPng) {
      setError("本文PDFとカバーPNGの両方を選択してください。");
      return;
    }
    if (usesDirectUpload) {
      await uploadOrderFilesDirect(target);
      return;
    }
    const form = new FormData();
    form.append("bodyPdf", files.bodyPdf);
    form.append("coverPng", files.coverPng);
    const filesPath = privateStagingTestMode
      ? `/api/private-staging-order-flow/${encodeURIComponent(target.id)}/files`
      : `/api/orders/${encodeURIComponent(target.id)}/files`;
    const response = await fetch(filesPath, {
      method: "POST",
      body: form,
    });
    const result = await response.json() as { error?: string; order?: { status: string; bodyPdfPageCount: number } };
    if (!response.ok || !result.order || result.order.status !== "preparing") {
      throw new Error(result.error ?? "入稿ファイルを保存できませんでした。同じファイルで再試行してください。");
    }
    setFilesSaved(true);
    setError("");
    if (!privateStagingTestMode) {
      try {
        sessionStorage.removeItem(ORDER_IDEMPOTENCY_SESSION_KEY);
      } catch {
        // Session storage is optional; no address or contact data is stored there.
      }
    }
  }

  function persistDirectUploadState(
    target: SavedDraft,
    attemptId: string,
    uploaded: boolean,
    jobState: ValidationJobState = "not_registered",
  ) {
    try {
      sessionStorage.setItem(DIRECT_UPLOAD_SESSION_KEY, JSON.stringify({
        id: target.id,
        status: target.status,
        createdAt: target.createdAt,
        attemptId,
        uploaded,
        validationJobState: jobState,
      }));
    } catch {
      // The cookie and in-memory state remain authoritative for this open page.
    }
  }

  async function uploadTusFile(
    file: File,
    intent: DirectUploadIntent,
    objectKey: string,
    signature: string,
    contentType: "application/pdf" | "image/png",
    asset: TusDiagnostic["asset"],
    onProgress: (percent: number) => void,
  ) {
    const publicCredential = getSupabasePublicCredential(
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    );
    if (!publicCredential) throw new Error("現在、本のデータを送信できません。時間をおいて再度お試しください。");
    if (file.size > MAX_ORDER_ASSET_BYTES) throw new Error("PDF・PNGはそれぞれ40,000,000バイト（40MB）以下にしてください。");

    const upload = new Upload(file, {
      endpoint: intent.tusEndpoint,
      headers: createOrderTusHeaders(publicCredential.apiKey, signature),
      metadata: {
        bucketName: intent.bucket,
        objectName: objectKey,
        contentType,
        cacheControl: "3600",
      },
      chunkSize: 6 * 1024 * 1024,
      retryDelays: [0, 3_000, 5_000, 10_000, 20_000],
      storeFingerprintForResuming: true,
      // Keep the resumable location after a successful first file so a retry
      // after the second file failed can safely resume the same unique key.
      removeFingerprintOnSuccess: false,
      fingerprint: async (candidate) => [
        "amuhon", intent.attemptId, objectKey, candidate.name, candidate.size, candidate.lastModified,
      ].join(":"),
      ...(TUS_AUTH_DIAGNOSTICS ? {
        onBeforeRequest: (request) => {
          if (request.getMethod() !== "POST" || !request.getURL().startsWith(intent.tusEndpoint)) return;
          const result = inspectOrderTusCredentials(
            signature,
            request.getHeader("x-signature"),
            publicCredential.apiKey,
            request.getHeader("apikey"),
          );
          setTusDiagnostics((current) => [
            ...current.filter((item) => item.asset !== asset),
            {
              asset,
              ...result,
              signerAndTusProjectMatch: intent.diagnostics?.signerAndTusProjectMatch ?? null,
            },
          ]);
        },
      } : {}),
      onProgress: (sent, total) => onProgress(total ? Math.min(100, Math.floor((sent / total) * 100)) : 0),
    });
    const previousUploads = await upload.findPreviousUploads();
    if (previousUploads.length > 0) upload.resumeFromPreviousUpload(previousUploads[0]);
    await new Promise<void>((resolve, reject) => {
      upload.options.onError = () => reject(new Error("本のデータを送信できませんでした。通信状態を確認して、もう一度お試しください。"));
      upload.options.onSuccess = () => resolve();
      upload.start();
    });
  }

  async function registerValidationJob(target: SavedDraft, attemptId: string): Promise<Exclude<ValidationJobState, "not_registered" | "registering" | "registration_failed">> {
    const response = await fetch(`/api/orders/${encodeURIComponent(target.id)}/validation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId }),
      credentials: "same-origin",
    });
    const result = await response.json() as { error?: string; state?: unknown };
    if (!response.ok || (result.state !== "queued" && result.state !== "validating" && result.state !== "succeeded")) {
      throw new Error(result.error ?? "検証ジョブを登録できませんでした。");
    }
    return result.state;
  }

  async function uploadOrderFilesDirect(target: SavedDraft) {
    if (!bodyPdfFile || !coverPngFile) {
      setError("本文PDFとカバーPNGの両方を選択してください。");
      return;
    }
    const attemptId = directAttemptIdRef.current ?? crypto.randomUUID();
    directAttemptIdRef.current = attemptId;
    if (TUS_AUTH_DIAGNOSTICS) setTusDiagnostics([]);
    persistDirectUploadState(target, attemptId, false);
    setUploadProgress({ bodyPdf: 0, coverPng: 0 });

    const response = await fetch(`/api/orders/${encodeURIComponent(target.id)}/uploads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId }),
      credentials: "same-origin",
    });
    const result = await response.json() as { error?: string } & Partial<DirectUploadIntent>;
    if (!response.ok || typeof result.attemptId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result.attemptId) || !result.tusEndpoint || !result.bucket ||
        !result.bodyObjectKey || !result.coverObjectKey || !result.bodyUploadSignature || !result.coverUploadSignature ||
        result.uploadMaxBytes !== MAX_ORDER_ASSET_BYTES || result.verified !== false) {
      throw new Error(result.error ?? "一時アップロード権限を取得できませんでした。");
    }
    const intent = result as DirectUploadIntent;
    directAttemptIdRef.current = intent.attemptId;
    persistDirectUploadState(target, intent.attemptId, false);
    await uploadTusFile(bodyPdfFile, intent, intent.bodyObjectKey, intent.bodyUploadSignature, "application/pdf", "本文PDF", (percent) => {
      setUploadProgress((current) => ({ bodyPdf: percent, coverPng: current?.coverPng ?? 0 }));
    });
    await uploadTusFile(coverPngFile, intent, intent.coverObjectKey, intent.coverUploadSignature, "image/png", "カバーPNG", (percent) => {
      setUploadProgress((current) => ({ bodyPdf: current?.bodyPdf ?? 100, coverPng: percent }));
    });
    setFilesSaved(true);
    setValidationJobState("registering");
    persistDirectUploadState(target, intent.attemptId, true, "registering");
    try {
      const state = await registerValidationJob(target, intent.attemptId);
      setValidationJobState(state);
      setError("");
      persistDirectUploadState(target, intent.attemptId, true, state);
      try {
        sessionStorage.removeItem(ORDER_IDEMPOTENCY_SESSION_KEY);
      } catch {
        // Session storage is optional; no customer information is stored there.
      }
    } catch {
      setValidationJobState("registration_failed");
      setError("2ファイルの一時アップロードは完了しましたが、検証ジョブを登録できませんでした。下のボタンから登録を再試行してください。");
      persistDirectUploadState(target, intent.attemptId, true, "registration_failed");
    }
  }

  async function retryValidationJobRegistration() {
    if (!draft || !directAttemptIdRef.current || actionInProgressRef.current) return;
    actionInProgressRef.current = true;
    setSaving(true);
    setError("");
    setValidationJobState("registering");
    try {
      const state = await registerValidationJob(draft, directAttemptIdRef.current);
      setValidationJobState(state);
      persistDirectUploadState(draft, directAttemptIdRef.current, true, state);
      try {
        sessionStorage.removeItem(ORDER_IDEMPOTENCY_SESSION_KEY);
      } catch {
        // Session storage is optional; no customer information is stored there.
      }
    } catch {
      setValidationJobState("registration_failed");
      setError("検証ジョブを登録できませんでした。時間をおいて再試行してください。");
      persistDirectUploadState(draft, directAttemptIdRef.current, true, "registration_failed");
    } finally {
      actionInProgressRef.current = false;
      setSaving(false);
    }
  }

  async function submitDraft() {
    if (!book || actionInProgressRef.current) return;
    if (uploadMode === "manual" && (!bodyPdfFile || !coverPngFile)) {
      setError("本文PDFとカバーPNGを選択してから送信してください。");
      return;
    }
    actionInProgressRef.current = true;
    setSaving(true);
    setError("");
    setRecoveryNotice("");

    try {
      let files: OrderFiles | null = uploadMode === "automatic"
        ? autoGeneratedFiles
        : bodyPdfFile && coverPngFile ? { bodyPdf: bodyPdfFile, coverPng: coverPngFile } : null;
      if (!SERVER_PREPRINT && !files && uploadMode === "automatic") {
        files = await generateOrderFiles();
        setAutoGeneratedFiles(files);
      }
      if (!SERVER_PREPRINT && !files) throw new Error("本文PDFとカバーPNGを準備できませんでした。");

      let targetDraft = draft;
      if (!targetDraft) {
        idempotencyKeyRef.current ??= crypto.randomUUID();
        try {
          sessionStorage.setItem(ORDER_IDEMPOTENCY_SESSION_KEY, idempotencyKeyRef.current);
        } catch {
          // The in-memory key still protects retries until this page is closed.
        }
        const requestUrl = privateStagingTestMode ? "/api/private-staging-order-flow" : "/api/orders";
        const requestBody = (key: string) => privateStagingTestMode ? {
          idempotencyKey: key,
          book: {
            title: book.title,
            editor: book.editor,
            coverStyle: book.coverStyle,
            coverColor: book.coverColor,
            ...(book.coverTitle ? {coverTitle:book.coverTitle} : {}),
            ...(book.editorNotes ? { editorNotes: book.editorNotes } : {}),
            productionLayoutVersion: book.productionLayoutVersion,
            works: book.works.map(({ id, title, author, cardUrl, textUrl, xhtmlUrl }) => ({ id, title, author, cardUrl, textUrl, xhtmlUrl })),
          },
          declaredBodyPdfPageCount: declaredPageCount,
        } : {
          idempotencyKey: key,
          customer,
          book: {
            title: book.title,
            editor: book.editor,
            coverStyle: book.coverStyle,
            coverColor: book.coverColor,
            ...(book.coverTitle ? {coverTitle:book.coverTitle} : {}),
            ...(book.editorNotes ? { editorNotes: book.editorNotes } : {}),
            works: book.works.map(({ id, xhtmlUrl }) => ({ id, expectedXhtml: xhtmlUrl })),
          },
          declaredBodyPdfPageCount: declaredPageCount,
        };
        const postDraft = (key: string) => fetch(requestUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody(key)),
        });
        let response = await postDraft(idempotencyKeyRef.current);
        let result = await response.json() as {
          error?: string;
          duplicate?: boolean;
          order?: SavedDraft & { status?: string };
          fields?: OrderFieldErrors;
          canStartWithNewKey?: boolean;
          conflictState?: "unpaid_without_checkout" | "expired_unpaid_checkout" | "open_checkout" | "paid" | "unknown";
          comparison?: {
            sameTitle?: boolean;
            sameEditor?: boolean;
            samePageCount?: boolean;
            sameCover?: boolean;
            sameOrderedWorks?: boolean;
            sameServerSnapshot?: boolean;
          };
        };
        if (privateStagingTestMode && !response.ok && result.canStartWithNewKey === true) {
          const comparisonLabels: string[] = [];
          if (result.comparison?.sameTitle === false) comparisonLabels.push("書名");
          if (result.comparison?.sameEditor === false) comparisonLabels.push("編者名");
          if (result.comparison?.samePageCount === false) comparisonLabels.push("ページ数");
          if (result.comparison?.sameCover === false) comparisonLabels.push("表紙設定");
          if (result.comparison?.sameOrderedWorks === false) comparisonLabels.push("作品または順序");
          if (result.comparison?.sameServerSnapshot === false) comparisonLabels.push("サーバー保存スナップショット");

          const nextKey = crypto.randomUUID();
          idempotencyKeyRef.current = nextKey;
          try { sessionStorage.setItem(ORDER_IDEMPOTENCY_SESSION_KEY, nextKey); } catch {
            // Keep the new key in memory so this page can safely retry if browser storage is unavailable.
          }
          setRecoveryNotice(
            `前の注文は未決済のまま保全されています。${result.conflictState === "expired_unpaid_checkout" ? "期限切れのStripeテスト画面を確認しました。" : "Stripe Checkoutはまだ作成されていません。"}` +
            `${comparisonLabels.length ? ` 照合で異なった項目：${comparisonLabels.join("・")}。` : " 注文スナップショットに差があります。"} 現在の内容で新しい本人限定注文を開始しました。`,
          );
          response = await postDraft(nextKey);
          result = await response.json() as typeof result;
        }
        if (!response.ok || !result.order) {
          if (result.fields) setFieldErrors(result.fields);
          throw new Error(result.error ?? "注文下書きを作成できませんでした。");
        }
        targetDraft = result.order;
        if (SERVER_PREPRINT) {
          try { localStorage.setItem("amuhon-preprint-id", targetDraft.id); }
          catch { setError("再開用の注文番号を端末に保存できませんでした。"); }
        }
        setDraft(targetDraft);
        if (privateStagingTestMode && result.duplicate && result.order.status && result.order.status !== "draft") {
          if (result.order.status === "paid" || result.order.status === "assets_ready") {
            router.replace(`/order/private-test-result?order_id=${encodeURIComponent(targetDraft.id)}`);
            return;
          }
          setFilesSaved(true);
          return;
        }
        if (usesDirectUpload) {
          directAttemptIdRef.current ??= crypto.randomUUID();
          persistDirectUploadState(targetDraft, directAttemptIdRef.current, false);
        }
      }
      if (SERVER_PREPRINT) return;
      if (!files) throw new Error("ファイル未準備");
      await uploadOrderFiles(targetDraft, files);
    } catch (submitError) {
      setError(submitError instanceof Error
        ? submitError.message
        : "注文または入稿ファイルを保存できませんでした。表示された内容を確認し、同じ画面から再試行してください。");
    } finally {
      actionInProgressRef.current = false;
      setSaving(false);
    }
  }

  if (!book) {
    if (draftReadError) {
      return <main className="mx-auto max-w-3xl px-6 py-12"><h1 className="text-2xl font-bold">下書きを確認できません</h1><p className="mt-4 leading-7">保存された文章の形式を読み取れません。元の下書きは変更していません。内容を復旧するまで注文は開始できません。</p></main>;
    }
    return <main className="mx-auto max-w-3xl px-6 py-12"><p>本の情報を読み込んでいます……</p></main>;
  }

  if (book.works.length === 0) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-12">
        <h1 className="text-3xl font-bold">注文手続き</h1>
        <p className="mt-6">注文する本の作品情報がありません。</p>
        <Link className="mt-4 inline-block underline" href="/create">作品を選ぶ</Link>
      </main>
    );
  }

  let changedPrice = false;
  if (SERVER_PREPRINT && edition && checkoutSummary && checkoutSummary.status !== "paid") {
    try { changedPrice = !sameQuote(edition,verifiedQuote(edition,checkoutSummary)); }
    catch { changedPrice = true; }
  }
  const confirmedPrice = !changedPrice && checkoutSummary?.filesVerified && Number.isSafeInteger(checkoutSummary.quotedAmountYen)
    ? new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY" }).format(checkoutSummary.quotedAmountYen as number)
    : null;
  const priceUnavailable = checkoutSummary?.filesVerified === true &&
    !Number.isSafeInteger(checkoutSummary.quotedAmountYen);
  const priceLabel = priceUnavailable
    ? "取得できませんでした（再確認してください）"
    : confirmedPrice
    ? privateStagingTestMode ? `${confirmedPrice}（Stripe test・配送なし）` : `${confirmedPrice}（税込・送料込み）`
    : filesSaved
      ? "確認中（本の内容を確認しています）"
      : "確認中（本の内容を確認後に確定）";
  const activeOrderStep: 1 | 2 | 3 | 4 = draft
    ? checkoutSummary?.canCheckout || checkoutSummary?.status === "paid" ? 4 : 3
    : step === "form" ? 2 : 3;

  const header = <header className={styles.header}><Link href="/">編む本</Link></header>;
  const bookSummary = (
      <section className="mt-6 rounded-xl border border-stone-200 bg-white p-5" aria-label="注文する本">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="min-w-0 break-words text-xl font-bold">{book.title}</h2>
          <span className="rounded-full bg-stone-100 px-3 py-1 text-xs text-stone-600">本の内容</span>
        </div>
        <p className="mt-1 break-words">編者：{book.editor}</p>
        <p>表紙：{{ classic: "基本", free: "自由", botanical: "植物版画" }[book.coverStyle]}（{{ red: "赤", blue: "青", green: "緑" }[book.coverColor]}）</p>
        <p className="mt-2 font-medium">収録作品：{book.works.length}作品</p>
        <ol className="mt-2 space-y-1 text-sm text-stone-700">
          {book.works.map((work, index) => <li className="break-words" key={`${work.id}-${index}`}><span className="mr-1 text-stone-500">{index + 1}.</span>{work.title} — {formatAozoraAuthorDisplayName(work.author) || "作者情報なし"}</li>)}
        </ol>
        {book.editorNotes ? (
          <section className="mt-4 rounded-lg border border-stone-200 bg-white p-4" aria-labelledby="order-editor-notes-heading">
            <h3 id="order-editor-notes-heading" className="font-semibold">編者のことば（印刷内容を確認）</h3>
            {book.editorNotes.introduction ? <div className="mt-3"><p className="text-sm font-medium">はじめに</p><p className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words text-sm leading-6">{book.editorNotes.introduction}</p></div> : null}
            {book.editorNotes.closing ? <div className="mt-3"><p className="text-sm font-medium">{book.editorNotes.closing.kind === "ending" ? "おわりに" : "あとがき"}</p><p className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words text-sm leading-6">{book.editorNotes.closing.text}</p></div> : null}
          </section>
        ) : null}
        <p className="mt-4 font-semibold" aria-live="polite">価格：{priceLabel}</p>
        <p className="mt-2 break-words text-sm text-stone-600">
          {declaredPageCount || checkoutSummary?.pageCount
            ? confirmedPrice ? `仕上がり：${checkoutSummary?.pageCount ?? declaredPageCount}ページ` : `仕上がりページ数（目安）：${declaredPageCount}ページ。内容確認後に確定します。`
            : "仕上がりページ数を確認しています。"}
        </p>
      </section>
  );
  const deliverySummary = (
          <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-xl bg-stone-50 p-4 text-sm sm:text-base">
            <dt>氏名</dt><dd className="break-words">{customer.name}</dd>
            <dt>郵便番号</dt><dd className="break-words">{customer.postalCode}</dd>
            <dt>都道府県</dt><dd className="break-words">{customer.prefecture}</dd>
            <dt>市区町村</dt><dd className="break-words">{customer.city}</dd>
            <dt>番地・建物名</dt><dd className="break-words">{customer.address}</dd>
            <dt>電話番号</dt><dd className="break-words">{customer.phone}</dd>
            <dt>メールアドレス</dt><dd className="break-words">{customer.email}</dd>
          </dl>
  );

  if (draft) {
    return (
      <div className={styles.delivery}>{header}
      <main className="mx-auto w-full max-w-3xl px-4 py-8 text-stone-800 sm:px-6 sm:py-12">
        <OrderFlowSteps currentStep={activeOrderStep} privateTest={privateStagingTestMode} />
        {privateStagingTestMode && <p className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">本人限定テスト・staging／Stripe test modeです。正式な法務承認は記録せず、住所・連絡先・通知・発送・一般注文には接続しません。</p>}
        {checkoutSummary?.orderNumber && <p>{checkoutSummary.orderNumber} 『{checkoutSummary.title}』</p>}
        <h1 className="text-3xl font-bold">{filesSaved ? "ご注文内容の確認" : "仕上がりを確認する"}</h1>
        <p className="mt-3 rounded-lg bg-amber-50 p-4" aria-live="polite">
          本の内容：{!filesSaved ? "未確認" : usesDirectUpload
            ? validationJobState === "succeeded" ? "確認済み" : "確認しています"
            : checkoutSummary?.filesVerified ? "確認済み" : "確認しています"}
          <span className="mx-2" aria-hidden="true">·</span>
          お支払い：{checkoutSummary?.status === "paid" ? "確認済み" : "未完了"}
        </p>
        {bookSummary}
        {changedPrice && <p role="alert">{RECHECK} <Link href="/final" className="underline">仕上がりを確認</Link></p>}
        {filesSaved && !privateStagingTestMode && (
          <section className="mt-6 space-y-3">
            <h2 className="text-xl font-bold">配送先</h2>
            {(SERVER_PREPRINT ? deliveryEntered : customer.name) ? deliverySummary : <p>確定済みの配送先へお届けします。</p>}
            <h2 className="pt-2 text-lg font-bold">発送とキャンセル・返品について</h2>
            <p>発送目安：{process.env.NEXT_PUBLIC_ORDER_LEAD_TIME || "未設定"}</p>
            <p className="text-sm leading-6">入稿後のお客様都合のキャンセルは原則お受けできません。不良品・誤配送の場合は無償での再製本・再配送を基本とし、状況に応じて返金します。法令と利用規約を優先します。</p>
          </section>
        )}
        {SERVER_PREPRINT && !filesSaved && <p role="status">{error || "あなたの本を仕上げています。この段階ではお支払いは発生しません。"}</p>}
        {!SERVER_PREPRINT && !filesSaved && (
          <section className="mt-6 rounded-xl border border-stone-200 p-5">
            <h2 className="text-lg font-bold">本のデータを準備する</h2>
            <p className="mt-2 text-sm text-stone-600">{usesDirectUpload
              ? "この操作では一時的な送信を確認します。内容確認と価格確定が完了するまで、お支払いには進めません。"
              : uploadMode === "automatic"
                ? "選んだ作品と表紙から、本のデータをこの画面で作成します。端末への保存は不要です。"
              : "本文と表紙を送信すると、本の内容を確認して価格を確定します。"}</p>
            {uploadMode === "automatic" ? (
              <p className="mt-4 rounded-lg bg-stone-50 p-3 text-sm">作成したデータの確認が完了すると、価格が表示され、お支払いへ進めます。</p>
            ) : (
              <>
                <label className="mt-4 block font-medium">本文PDF（表紙なし）
                  <input className="mt-1 block w-full" type="file" accept="application/pdf,.pdf" onChange={(event) => setBodyPdfFile(event.target.files?.[0] ?? null)} disabled={saving} />
                </label>
                <label className="mt-4 block font-medium">見開きカバーPNG
                  <input className="mt-1 block w-full" type="file" accept="image/png,.png" onChange={(event) => setCoverPngFile(event.target.files?.[0] ?? null)} disabled={saving} />
                </label>
              </>
            )}
            {usesDirectUpload && uploadProgress && (
              <div className="mt-4 space-y-2 text-sm" aria-live="polite">
                <p>本文データ：{uploadProgress.bodyPdf}%</p>
                <progress className="w-full" max={100} value={uploadProgress.bodyPdf} />
                <p>表紙データ：{uploadProgress.coverPng}%</p>
                <progress className="w-full" max={100} value={uploadProgress.coverPng} />
                <p>送信が完了すると、本の内容を確認します。</p>
              </div>
            )}
            {TUS_AUTH_DIAGNOSTICS && (
              <details className="mt-4 rounded-lg border border-sky-300 bg-sky-50 p-4 text-sm">
                <summary className="cursor-pointer font-bold">開発者向け診断情報</summary>
                <p className="mt-1">認証情報の値は表示せず、アップロード接続の確認結果だけを表示します。</p>
                {(["本文PDF", "カバーPNG"] as const).map((asset) => {
                  const diagnostic = tusDiagnostics.find((item) => item.asset === asset);
                  const state = (value: boolean | null | undefined) => value === null || value === undefined ? "未確認" : value ? "一致／はい" : "不一致／いいえ";
                  return (
                    <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1" key={asset}>
                      <dt className="col-span-2 mt-1 font-semibold">{asset}</dt>
                      <dt>署名の一致</dt><dd>{state(diagnostic?.signatureMatches)}</dd>
                      <dt>署名の形式</dt><dd>{state(diagnostic?.signatureHasThreeParts)}</dd>
                      <dt>公開キーの一致</dt><dd>{state(diagnostic?.apiKeyMatches)}</dd>
                      <dt>同一プロジェクトへの接続</dt><dd>{state(diagnostic?.signerAndTusProjectMatch)}</dd>
                    </dl>
                  );
                })}
              </details>
            )}
            {error && <p role="alert" className="mt-4 text-red-700">{error}</p>}
            <button className="mt-4 rounded-lg bg-stone-900 px-5 py-3 font-bold text-white disabled:opacity-50" type="button" onClick={() => void submitDraft()} disabled={saving || (uploadMode === "manual" && (!bodyPdfFile || !coverPngFile))}>
              {saving ? usesDirectUpload ? "本のデータを送信中……" : "本の内容を確認・保存中……"
                : usesDirectUpload ? "本のデータを送信して確認" : uploadMode === "automatic" ? "仕上がりと価格を確認する" : "2つのファイルを確認して保存"}
            </button>
          </section>
        )}
        {filesSaved && SERVER_PREPRINT && <p role="status">{resumeMessage(checkoutSummary?.resumeState)}</p>}
        {filesSaved && (!DIRECT_UPLOAD_EXPERIMENT || privateStagingTestMode) && checkoutSummary?.canCheckout && confirmedPrice && (
          <>
          <ShopLinks />
          {!privateStagingTestMode && <label className="mt-4 flex min-h-12 items-center gap-3 rounded-lg bg-stone-100 p-4">
            <input type="checkbox" className="size-5 shrink-0" required checked={accepted} onChange={event => setAccepted(event.target.checked)} />
            注文内容を確認し、発送・キャンセル・返品の条件に同意します
          </label>}
          <button className={`${styles.primary} mt-4`} type="button" onClick={() => void beginStripeCheckout()} disabled={saving || (!privateStagingTestMode && !accepted)}>
            {saving ? "お支払い画面を準備中……" : privateStagingTestMode ? "Stripeテスト決済へ進む" : checkoutSummary.resumeState==="open" ? "同じお支払い画面に戻る" : "お支払いへ進む"}
          </button>
          </>
        )}
        {filesSaved && (!DIRECT_UPLOAD_EXPERIMENT || privateStagingTestMode) && (!checkoutSummary || (SERVER_PREPRINT && !checkoutSummary.canCheckout)) && (
          <button className="mt-4 rounded-lg border border-stone-400 px-5 py-3 disabled:opacity-50" type="button" onClick={() => void retryCheckoutStatus()} disabled={checkingCheckoutStatus}>
            {checkingCheckoutStatus ? "価格を確認中……" : "価格とお支払いの準備状況を再確認"}
          </button>
        )}
        {filesSaved && !SERVER_PREPRINT && (!DIRECT_UPLOAD_EXPERIMENT || privateStagingTestMode) && checkoutSummary && !checkoutSummary.canCheckout && (
          <p className="mt-4 text-sm text-amber-800">{priceUnavailable
            ? "価格を確認できませんでした。再確認しても解決しない場合はお問い合わせください。"
            : "お支払いの準備がまだできていません。本の内容を確認し、価格が表示されてからお進みください。"}</p>
        )}
        {filesSaved && privateStagingTestMode && recoveryNotice && <p role="status" className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{recoveryNotice}</p>}
        {filesSaved && (!DIRECT_UPLOAD_EXPERIMENT || privateStagingTestMode) && error && <p role="alert" className="mt-4 text-red-700">{error}</p>}
        {filesSaved && usesDirectUpload && error && <p role="alert" className="mt-3 text-red-700">{error}</p>}
        {filesSaved && usesDirectUpload &&
          (validationJobState === "not_registered" || validationJobState === "registration_failed") && (
            <button
              className="mt-4 rounded-lg bg-stone-900 px-5 py-3 font-bold text-white disabled:opacity-50"
              type="button"
              onClick={() => void retryValidationJobRegistration()}
              disabled={saving}
            >
              {saving ? "本の内容を確認中……" : "本の内容の確認を再試行"}
            </button>
          )}
      </main><ShopFooter /></div>
    );
  }

  const field = (
    key: keyof OrderCustomer,
    label: string,
    type = "text",
    props: Record<string, string> = {},
  ) => (
    <label className="block">
      <span className="mb-1 block font-medium">{label}<span className="ml-1 text-red-700">*</span></span>
      <input
        className="min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 py-2"
        type={type}
        required
        maxLength={key === "address" ? 200 : key === "email" ? 254 : 100}
        autoComplete={props.autoComplete}
        inputMode={props.inputMode as "text" | "numeric" | "tel" | "email" | undefined}
        value={customer[key]}
        onChange={(event) => updateCustomer(key, event.target.value)}
        aria-invalid={Boolean(fieldErrors[key])}
        aria-describedby={fieldErrors[key] ? `${key}-error` : undefined}
      />
      {fieldErrors[key] && <span className="mt-1 block text-sm text-red-700" id={`${key}-error`}>{fieldErrors[key]}</span>}
    </label>
  );

  return (
    <div className={styles.delivery}>{header}
    <main className="mx-auto w-full max-w-3xl px-4 py-8 text-stone-800 sm:px-6 sm:py-12">
      <Link href="/final" className="inline-flex min-h-11 items-center py-2 text-sm font-medium underline underline-offset-4">完成した本の確認に戻る</Link>
      <div className="mt-4">
        <OrderFlowSteps currentStep={activeOrderStep} privateTest={privateStagingTestMode} />
        <h1 className="text-3xl font-bold">{privateStagingTestMode ? "本人限定テスト注文" : "お届け先"}</h1>
        <p className="mt-2 text-sm text-stone-600">{privateStagingTestMode
          ? "選書・本文・表紙・価格を確認するstaging専用テストです。住所・連絡先を保存せず、Stripe test modeで決済状態を確認します。"
          : "国内のお届け先と、ご連絡の取れるメールアドレスをご入力ください。"}</p>
      </div>
      {privateStagingTestMode && <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">共通の作品利用方針はdraft / unconfirmedのままです。前回の弁護士相談は本人申告としてのみ記録し、法務承認・一般公開・本番決済は行いません。</p>}

      {!privateStagingTestMode && step === "form" ? (
        <section className={styles.mini} aria-label="注文する本">
          {declaredPageCount && <CoverFrontPreview title={book.title} editor={book.editor} coverStyle={book.coverStyle} coverTitle={book.coverTitle} coverColor={book.coverColor} pageCount={declaredPageCount} className="w-16 shrink-0 sm:w-20" />}
          <div className="min-w-0">
            <h2>{book.title}</h2>
            <p className="text-sm">{edition ? edition.pages+"ページ・" : !SERVER_PREPRINT && declaredPageCount ? declaredPageCount+"ページ（プレビュー）・" : null}{book.works.length}作品</p>
            {edition && <p className="mt-1"><b>{edition.amount.toLocaleString("ja-JP")}円</b>（税込・送料込み）</p>}
          </div>
        </section>
      ) : bookSummary}

      {SERVER_PREPRINT && !edition && <div className="my-6">
        <p role="status">{preparation}</p>
        <button className="mt-2 min-h-11 underline" type="button" onClick={() => setRetry(n=>n+1)}>もう一度確認する</button>
      </div>}
      {(!SERVER_PREPRINT || edition) && <>
      {step === "form" ? (
        <form className="mt-8 space-y-4" onSubmit={continueToConfirmation} noValidate>
          {privateStagingTestMode ? (
            <section className="rounded-xl border border-amber-300 bg-amber-50 p-5">
              <h2 className="text-xl font-bold">配送なしの本人限定テスト</h2>
              <p className="mt-2 text-sm">配送先や連絡先は入力・送信しません。テスト決済後の通知と発送は停止し、印刷ファイルは本人限定の運営画面から取得します。</p>
              <button className="mt-4 min-h-12 rounded-lg bg-stone-900 px-6 py-3 font-bold text-white" type="submit">本の内容を確認する</button>
            </section>
          ) : <>
          <div>
            <h2 className="mt-1 text-xl font-bold">配送先・連絡先</h2>
          </div>
          {field("name", "氏名", "text", { autoComplete: "name" })}
          {field("postalCode", "郵便番号", "text", { autoComplete: "postal-code", inputMode: "numeric" })}
          <label className="block">
            <span className="mb-1 block font-medium">都道府県<span className="ml-1 text-red-700">*</span></span>
            <select className="min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 py-2" required value={customer.prefecture} onChange={(event) => updateCustomer("prefecture", event.target.value)} aria-invalid={Boolean(fieldErrors.prefecture)}>
              <option value="">選択してください</option>
              {JAPANESE_PREFECTURES.map((prefecture) => <option key={prefecture} value={prefecture}>{prefecture}</option>)}
            </select>
            {fieldErrors.prefecture && <span className="mt-1 block text-sm text-red-700">{fieldErrors.prefecture}</span>}
          </label>
          {field("city", "市区町村", "text", { autoComplete: "address-level2" })}
          {field("address", "番地・建物名", "text", { autoComplete: "street-address" })}
          {field("phone", "電話番号", "tel", { autoComplete: "tel", inputMode: "tel" })}
          {field("email", "メールアドレス", "email", { autoComplete: "email", inputMode: "email" })}
          <p className="text-sm text-stone-600">入力内容は確認後に送信されます。入力中の配送先情報はブラウザーへ保存しません。</p>
          <button className="min-h-12 w-full rounded-lg bg-stone-900 px-6 py-3 font-bold text-white sm:w-auto" type="submit">{SERVER_PREPRINT ? "お支払いの確認へ" : "配送先を確認する"}</button>
          </>}
        </form>
      ) : (
        <section className="mt-8" aria-labelledby="confirm-heading">
          <p className="text-sm font-semibold text-stone-500">お届け先に間違いがないかご確認ください。</p>
          <h2 id="confirm-heading" className="mt-1 text-xl font-bold">{privateStagingTestMode ? "作品・ページ・表紙を確認" : "配送先を確認"}</h2>
          {privateStagingTestMode ? <p className="mt-4 rounded-xl bg-stone-50 p-5">このテストでは住所・連絡先を収集せず、注文・決済は本人限定の別記録に保存します。通知、発送、業務注文台帳への登録はありません。</p> :
          deliverySummary}
          {!SERVER_PREPRINT && <p className="mt-4 rounded-lg bg-amber-50 p-4">{privateStagingTestMode
            ? "本文と表紙の検証後に、配送なしのテスト価格を表示します。内容と金額の確認が終わるまで決済へ進めません。"
            : "本文と表紙の確認後に、税込・送料込みの価格が表示されます。確認が終わるまでお支払いには進めません。"}</p>}
          {!SERVER_PREPRINT && AUTO_FILE_GENERATION_ENABLED && uploadMode === "automatic" && (
            <details className="mt-4 text-sm text-stone-600">
              <summary className="min-h-11 cursor-pointer py-3">その他の方法</summary>
              <button type="button" onClick={() => setUploadMode("manual")} disabled={saving} className="min-h-11 underline">ファイルを指定する（旧方式）</button>
            </details>
          )}
          {SERVER_PREPRINT ? null : uploadMode === "automatic" ? (
            <section aria-live="polite">
              {saving && <div className="mt-4 rounded-xl bg-stone-50 p-4">
                <h3 className="font-bold">あなたの本を仕上げています</h3>
                <p className="mt-2 text-sm">本の仕上がりと価格を確認できるよう準備しています。</p>
              </div>}
              {!isSubmissionPageCount(declaredPageCount ?? -1) && <p className="mt-3 text-sm text-amber-800">完成した本の画面で本文を確認してから、もう一度お進みください。</p>}
            </section>
          ) : (
            <details className="mt-4 rounded-xl border border-stone-200 bg-white p-5" open={!AUTO_FILE_GENERATION_ENABLED}>
              <summary className="cursor-pointer font-bold">作成済みの本のデータを使う</summary>
              <section className="pt-3" aria-label="本のデータ選択">
                {DIRECT_UPLOAD_EXPERIMENT ? (
                  <p className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                    この操作は確認用の送信です。今回はお支払いに進めません。
                  </p>
                ) : (
                  <p className="mt-2 text-sm text-stone-600">完成した本の本文と表紙データを選択してください。</p>
                )}
                <label className="mt-4 block font-medium">本文のデータ（PDF）
                  <input className="mt-1 block w-full" type="file" accept="application/pdf,.pdf" onChange={(event) => setBodyPdfFile(event.target.files?.[0] ?? null)} disabled={saving} />
                </label>
                <label className="mt-4 block font-medium">表紙のデータ（PNG）
                  <input className="mt-1 block w-full" type="file" accept="image/png,.png" onChange={(event) => setCoverPngFile(event.target.files?.[0] ?? null)} disabled={saving} />
                </label>
                {bodyPdfFile && <p className="mt-2 text-sm">本文データを選択済み（{Math.ceil(bodyPdfFile.size / 1024 / 1024)}MiB）</p>}
                {coverPngFile && <p className="mt-1 text-sm">表紙データを選択済み（{Math.ceil(coverPngFile.size / 1024 / 1024)}MiB）</p>}
              </section>
            </details>
          )}
          {error && <p role="alert" className="mt-4 text-red-700">{error}</p>}
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end sm:[&>button:first-child]:shrink-0">
            <button className="rounded-lg border border-stone-400 px-5 py-3" type="button" onClick={() => { setError(""); setStep("form"); }} disabled={saving}>戻って修正する</button>
            <button className={styles.primary} type="button" onClick={() => void (SERVER_PREPRINT ? confirmDelivery() : submitDraft())} disabled={saving || (SERVER_PREPRINT && !checkoutSummary?.filesVerified) || (uploadMode === "manual" && (!bodyPdfFile || !coverPngFile)) || (uploadMode === "automatic" && !isSubmissionPageCount(declaredPageCount ?? -1))}>
              {SERVER_PREPRINT ? (saving ? "保存中…" : confirmedPrice ? "配送先を確定して最終確認へ" : "本の確認中…") : saving
                ? usesDirectUpload ? "本のデータを送信中……" : "仕上がりを確認中…"
                : usesDirectUpload ? "本のデータを送信して確認する" : uploadMode === "automatic" ? "仕上がりと価格を確認する" : "本のデータを送信する"}
            </button>
          </div>
        </section>
      )}
      </>}
    </main><ShopFooter /></div>
  );
}
