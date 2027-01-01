"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import type { BookData } from "@/lib/book";
import { createSpreadCoverPreviewBlob } from "@/lib/cover-renderer";
import { calculateCoverLayout } from "@/lib/production";

type Props = {
  title: string;
  editor: string;
  coverStyle: BookData["coverStyle"];
  coverTitle?: string;
  coverColor: BookData["coverColor"];
  pageCount: number;
};

const PREVIEW_RENDER_DEBOUNCE_MS = 160;

export function CoverSpreadPreview({ title, coverTitle, editor, coverStyle, coverColor, pageCount }: Props) {
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([title, coverTitle, editor, coverStyle, coverColor, pageCount]) + ":" + retry;
  const [preview, setPreview] = useState<{ key: string; url?: string; failed?: string } | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewUrlsRef = useRef(new Set<string>());
  const layout = calculateCoverLayout(pageCount);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void createSpreadCoverPreviewBlob({ title, coverTitle, editor, coverStyle, coverColor }, pageCount).then((blob) => {
        if (!active) return;
        const objectUrl = URL.createObjectURL(blob);
        const previousUrl = previewUrlRef.current;
        previewUrlRef.current = objectUrl;
        previewUrlsRef.current.add(objectUrl);
        setPreview({ key, url: objectUrl });
        if (previousUrl) {
          window.setTimeout(() => {
            URL.revokeObjectURL(previousUrl);
            previewUrlsRef.current.delete(previousUrl);
          }, 0);
        }
      }).catch((error: unknown) => {
        if (active) setPreview({ key, url: previewUrlRef.current ?? undefined, failed: error instanceof Error && /^(背表紙に|表紙の書名)/.test(error.message) ? error.message : "表紙を表示できませんでした。" });
      });
    }, PREVIEW_RENDER_DEBOUNCE_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [title, coverTitle, editor, coverStyle, coverColor, pageCount, key]);

  useEffect(() => () => {
    for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    previewUrlsRef.current.clear();
    previewUrlRef.current = null;
  }, []);

  const current = preview?.key === key ? preview : null;
  return (
    <div
      className="relative mx-auto overflow-hidden rounded-md bg-stone-200 shadow-lg"
      style={{ aspectRatio: layout ? `${layout.pixelWidth} / ${layout.pixelHeight}` : "1.45 / 1" }}
      aria-busy={!current}
    >
      {preview?.url ? (
        <Image src={preview.url} alt="表表紙・背表紙・裏表紙の全体プレビュー" width={layout?.pixelWidth ?? 960} height={layout?.pixelHeight ?? 660} unoptimized className="h-full w-full object-contain" />
      ) : (
        <div className="grid h-full min-h-24 place-items-center p-3 text-center text-sm text-stone-700" role="status">
          {current?.failed ? "" : "表紙プレビューを準備しています…"}
        </div>
      )}
      {preview?.url && !current && <div className="absolute inset-x-0 bottom-0 bg-white/90 px-3 py-2 text-center text-xs text-stone-700" role="status">表紙プレビューを更新しています…</div>}
      {current?.failed && <div className="absolute inset-x-0 bottom-0 bg-amber-50/95 p-3 text-center text-sm text-amber-950" role="alert">
        {preview?.url && "更新前の表紙です。"}{current.failed}
        <button type="button" className="ml-2 min-h-11 underline" onClick={() => setRetry(n => n + 1)}>再試行</button>
      </div>}
    </div>
  );
}
