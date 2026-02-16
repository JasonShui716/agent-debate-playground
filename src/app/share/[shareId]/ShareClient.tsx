"use client";

import { useMemo, useState } from "react";

export default function ShareClient(props: { shareUrl: string; captureId: string }) {
  const { shareUrl, captureId } = props;
  const [status, setStatus] = useState<string>("");

  const fullUrl = useMemo(() => {
    try {
      return new URL(shareUrl, window.location.origin).toString();
    } catch {
      return shareUrl;
    }
  }, [shareUrl]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(fullUrl);
      setStatus("已复制链接");
    } catch {
      setStatus("复制失败（浏览器不支持）");
    }
  }

  async function exportPng() {
    const el = document.getElementById(captureId);
    if (!el) {
      setStatus("未找到截图区域");
      return;
    }
    setStatus("生成截图中...");
    try {
      const mod = await import("html-to-image");
      const dataUrl = await mod.toPng(el, {
        cacheBust: true,
        pixelRatio: 2,
        backgroundColor: "#ffffff",
      });
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = "debate.png";
      a.click();
      setStatus("已下载 PNG");
    } catch (e: unknown) {
      setStatus(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="sticky top-0 z-10 bg-white/90 backdrop-blur">
      <div className="mx-auto flex max-w-[920px] flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="text-sm text-neutral-700">
          分享链接: <span className="font-mono text-xs">{fullUrl}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm hover:bg-neutral-50"
            onClick={copyLink}
          >
            复制链接
          </button>
          <button
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm hover:bg-neutral-50"
            onClick={exportPng}
          >
            下载 PNG
          </button>
        </div>
      </div>
      {status ? (
        <div className="mx-auto max-w-[920px] px-4 pb-3 text-xs text-neutral-600">{status}</div>
      ) : null}
    </div>
  );
}

