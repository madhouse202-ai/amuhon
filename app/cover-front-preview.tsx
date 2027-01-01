"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import type { BookData } from "@/lib/book";
import { createFrontCoverPreviewBlob } from "@/lib/cover-renderer";

type Props = {
  title: string;
  editor: string;
  coverStyle: BookData["coverStyle"];
  coverTitle?: string;
  coverColor: BookData["coverColor"];
  pageCount: number;
  className?: string;
};

const PREVIEW_RENDER_DEBOUNCE_MS = 160;

export function CoverFrontPreview({ title, coverTitle, editor, coverStyle, coverColor, pageCount, className = "" }: Props) {
  const previewKey = JSON.stringify([title, coverTitle, editor, coverStyle, coverColor, pageCount]);
  const [preview, setPreview] = useState<{ key: string; url?: string; failed?: boolean } | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewUrlsRef = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void createFrontCoverPreviewBlob({ title, coverTitle, editor, coverStyle, coverColor }, pageCount).then((blob) => {
        if (!active) return;
        const objectUrl = URL.createObjectURL(blob);
        const previousUrl = previewUrlRef.current;
        previewUrlRef.current = objectUrl;
        previewUrlsRef.current.add(objectUrl);
        setPreview({ key: previewKey, url: objectUrl });
        if (previousUrl) {
          window.setTimeout(() => {
            URL.revokeObjectURL(previousUrl);
            previewUrlsRef.current.delete(previousUrl);
          }, 0);
        }
      }).catch(() => {
        if (active) setPreview({ key: previewKey, url: previewUrlRef.current ?? undefined, failed: true });
      });
    }, PREVIEW_RENDER_DEBOUNCE_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [title, coverTitle, editor, coverStyle, coverColor, pageCount, previewKey]);

  useEffect(() => () => {
    for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    previewUrlsRef.current.clear();
    previewUrlRef.current = null;
  }, []);

  const currentPreview = preview?.key === previewKey ? preview : null;

  return (
    <div
      className={`relative aspect-[105/148] overflow-hidden rounded-sm bg-stone-200 shadow-md ${className}`}
      aria-busy={!currentPreview}
      data-cover-preview-ready={currentPreview?.url ? "true" : "false"}
      data-cover-design={coverStyle}
      data-cover-color={coverColor}
    >
      {preview?.url ? (
        <Image src={preview.url} alt="実際の入稿用画像から切り出した表表紙" fill unoptimized sizes="(max-width: 640px) 64px, 88px" className="object-cover" />
      ) : (
        <div className="grid h-full place-items-center p-3 text-center text-xs text-stone-600" role={currentPreview?.failed ? "alert" : "status"}>
          {currentPreview?.failed ? "表紙を表示できませんでした" : "表紙を準備しています…"}
        </div>
      )}
      {preview?.url && !currentPreview && <div className="absolute inset-x-0 bottom-0 bg-white/90 px-2 py-1 text-center text-[10px] text-stone-700" role="status">更新中</div>}
      {currentPreview?.failed && preview?.url && <div className="absolute inset-x-0 bottom-0 bg-amber-50/95 px-2 py-1 text-center text-[10px] text-amber-900" role="alert">直前のプレビューを表示中</div>}
    </div>
  );
}
