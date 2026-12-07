"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { hash } from "@/lib/core-data";
import {
  buildCompleteJsonExport,
  buildCompleteMarkdownReport,
  buildShortMarkdownBrief,
  buildTrendDossierData,
  downloadTextFile,
  sanitizeFilenameSlug,
} from "@/lib/trend-export";

export type ReportPrinterStage = "processing" | "printing" | "complete";

const receiptToothCount = 40;
const receiptToothDepth = 4;
const receiptToothPoints = Array.from(
  { length: receiptToothCount * 2 },
  (_, index) => {
    const x = 100 - ((index + 1) * 100) / (receiptToothCount * 2);
    const y = index % 2 === 0 ? "100%" : `calc(100% - ${receiptToothDepth}px)`;
    return `${x}% ${y}`;
  }
).join(", ");
const receiptClipPath = `polygon(0 0, 100% 0, 100% calc(100% - ${receiptToothDepth}px), ${receiptToothPoints})`;

const STATUS_LABELS: Record<ReportPrinterStage, string> = {
  processing: "Preparing report...",
  printing: "Printing your report...",
  complete: "Report complete",
};

/**
 * Deterministic thermal-style barcode generated from the dossier reference seed.
 */
function DossierBarcode({ seed }: { seed: string }) {
  const bars = useMemo(() => {
    const base = hash(seed || "APT-0000");
    const items: { x: number; w: number }[] = [];
    let cursor = 2;
    let state = (base ^ 0x9e3779b9) >>> 0;
    for (let i = 0; i < 42 && cursor < 194; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const w = (state & 3) === 0 ? 3 : (state & 1) === 0 ? 2 : 1;
      const gap = ((state >>> 4) & 3) === 0 ? 3 : 2;
      if (i % 2 === 0 || (state & 7) > 1) {
        items.push({ x: cursor, w });
      }
      cursor += w + gap;
    }
    return items;
  }, [seed]);

  return (
    <svg
      viewBox="0 0 198 36"
      className="w-44 h-9 mx-auto text-zinc-900"
      aria-hidden="true"
    >
      {bars.map((b, idx) => (
        <rect key={idx} x={b.x} y={0} width={b.w} height={36} fill="currentColor" />
      ))}
    </svg>
  );
}

export function ReportPrinter({
  topic,
  range,
  region,
  selectedState,
}: {
  topic: any;
  range: string;
  region: string;
  selectedState: string | null;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const titleId = `${uid}-report-printer-title`;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pointerDownOutsideRef = useRef(false);
  const timersRef = useRef<number[]>([]);

  const [isOpen, setIsOpen] = useState(false);
  const [stage, setStage] = useState<ReportPrinterStage>("complete");
  const [feedKey, setFeedKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [downloadedType, setDownloadedType] = useState<"md" | "json" | null>(null);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const runPrintSequence = useCallback(() => {
    clearTimers();
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setStage("complete");
      setFeedKey((k) => k + 1);
      return;
    }
    setStage("processing");
    setFeedKey((k) => k + 1);
    const t1 = window.setTimeout(() => {
      setStage("printing");
    }, 480);
    const t2 = window.setTimeout(() => {
      setStage("complete");
    }, 2560);
    timersRef.current.push(t1, t2);
  }, [clearTimers]);

  const openModal = useCallback(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    dlg.returnValue = "";
    if (!dlg.open) dlg.showModal();
    setIsOpen(true);
    setCopied(false);
    setDownloadedType(null);
    runPrintSequence();
  }, [runPrintSequence]);

  const closeModal = useCallback(() => {
    clearTimers();
    setIsOpen(false);
    const dlg = dialogRef.current;
    if (dlg && dlg.open) dlg.close();
  }, [clearTimers]);

  useEffect(() => {
    const handler = () => openModal();
    window.addEventListener("aperture:open-report-printer", handler);
    return () => window.removeEventListener("aperture:open-report-printer", handler);
  }, [openModal]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    const dlg = dialogRef.current;
    if (!dlg) return;
    const rect = dlg.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    pointerDownOutsideRef.current = !inside;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDialogElement>) => {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    if (!pointerDownOutsideRef.current) return;
    pointerDownOutsideRef.current = false;
    const dlg = dialogRef.current;
    if (!dlg) return;
    const rect = dlg.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inside) closeModal();
  };

  const dossier = useMemo(
    () => buildTrendDossierData(topic, { range, region, selectedState }),
    [topic, range, region, selectedState]
  );

  const vol = dossier.mentionsFormatted;
  const reach = dossier.reachFormatted;
  const growth = dossier.growthFormatted;
  const topSegs = dossier.network.segments;
  const spreadPath =
    topSegs.length >= 2
      ? `${topSegs[0].label} → ${topSegs[topSegs.length - 1].label}`
      : dossier.network.seedLabel || "Cross-channel";
  const topNarrative = dossier.narratives[0] || null;
  const originState = dossier.geography.originState || "National";
  const dossierRef = dossier.dossierRef;
  const issuedStamp = dossier.issuedAtDisplay;

  const handleCopyBrief = async () => {
    const md = buildShortMarkdownBrief(dossier);
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      const tid = window.setTimeout(() => setCopied(false), 1800);
      timersRef.current.push(tid);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  };

  const handleDownloadMarkdown = () => {
    const slug = sanitizeFilenameSlug(dossier.name || dossierRef);
    const md = buildCompleteMarkdownReport(dossier);
    downloadTextFile(`${slug}-${dossierRef.toLowerCase()}.md`, md, "text/markdown;charset=utf-8");
    setDownloadedType("md");
    const tid = window.setTimeout(() => setDownloadedType(null), 1800);
    timersRef.current.push(tid);
  };

  const handleDownloadJson = () => {
    const slug = sanitizeFilenameSlug(dossier.name || dossierRef);
    const json = buildCompleteJsonExport(topic, dossier);
    downloadTextFile(`${slug}-${dossierRef.toLowerCase()}.json`, json, "application/json;charset=utf-8");
    setDownloadedType("json");
    const tid = window.setTimeout(() => setDownloadedType(null), 1800);
    timersRef.current.push(tid);
  };

  const handlePrintPdf = () => {
    closeModal();
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.print();
      });
    });
  };

  const isReceiptVisible = stage !== "processing";

  return (
    <>
      <button
        type="button"
        onClick={openModal}
        className="flex items-center gap-1.5 whitespace-nowrap shrink-0 text-[12.5px] font-semibold text-gray-800 dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] bg-[#F4F6FA] dark:bg-[#16161B] hover:bg-[#FFFFFF] dark:hover:bg-[#1E1E26] px-3 py-1.5 rounded-xl transition-all duration-200 border border-[#DCE2EC] dark:border-[#27272E] hover:border-[#2F65D9]/45 dark:hover:border-[#4F86F7]/60 shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_1.5px_0_#D8DFEC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] active:translate-y-px cursor-pointer no-print"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 6 2 18 2 18 9" />
          <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
          <rect x="6" y="14" width="12" height="8" />
        </svg>
        <span className="hidden sm:inline">Print Report</span>
        <span className="sm:hidden">Print</span>
      </button>

      <dialog
        ref={dialogRef}
        closedby="any"
        aria-labelledby={titleId}
        onClose={() => {
          clearTimers();
          setIsOpen(false);
        }}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        className="report-printer-dialog text-left"
      >
        <div className="px-2 py-3 sm:px-3 sm:py-4 flex flex-col items-center">
          <section
            aria-label="Thermal report printer"
            data-stage={stage}
            className="relative isolate flex w-full max-w-[396px] flex-col items-center"
          >
            {/* Tactile Matte Charcoal Printer Chassis */}
            <div className="relative isolate w-full overflow-hidden rounded-[24px] border border-[#1a1a1a] bg-[#262626] p-3 pb-7 shadow-[0_24px_48px_-18px_rgba(0,0,0,0.45),0_8px_18px_-8px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.12),inset_0_-1px_0_rgba(0,0,0,0.6)]">
              {/* Header Bar inside Printer Chassis */}
              <div className="relative z-10 flex h-10 items-center justify-between px-1 mb-2">
                <span className="text-[11px] font-mono font-bold tracking-[0.18em] text-zinc-300 uppercase px-1">
                  Aperture
                </span>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={runPrintSequence}
                    className="inline-flex items-center gap-1 rounded-full bg-[#363636] hover:bg-[#424242] active:translate-y-px border border-white/10 px-3 py-1 text-[11px] font-medium text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_6px_rgba(0,0,0,0.35)] transition-colors cursor-pointer"
                    title="Re-run printing animation"
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 12a9 9 0 1 1-9-9c2.5 0 4.9 1 6.7 2.7L21 8" />
                      <path d="M21 3v5h-5" />
                    </svg>
                    Reprint
                  </button>
                  <button
                    type="button"
                    onClick={closeModal}
                    autoFocus
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#3a3a3a] hover:bg-[#474747] active:translate-y-px border border-white/12 px-3.5 py-1 text-[11.5px] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_6px_rgba(0,0,0,0.4)] transition-colors cursor-pointer"
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                    Close
                  </button>
                </div>
              </div>

              {/* Recessed Dark OLED Screen */}
              <div className="relative z-10 overflow-hidden rounded-[16px] border border-black/80 bg-[#191919] px-4 py-3.5 text-zinc-100 shadow-[inset_0_2px_14px_rgba(0,0,0,0.75)]">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2
                      id={titleId}
                      className="text-[15px] font-semibold tracking-tight text-white truncate"
                    >
                      {topic?.name || "Trend Report"}
                    </h2>
                    <p className="text-[12px] text-zinc-400 truncate mt-0.5">
                      {range} · {selectedState || region} dossier
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-[11px] text-zinc-400">Total Reach</p>
                    <p className="text-[19px] font-bold tracking-tight text-white tnum leading-tight mt-0.5">
                      {reach}
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-2">
                  {stage === "complete" ? (
                    <span className="inline-flex items-center justify-center w-[17px] h-[17px] rounded-full bg-emerald-500 text-[#191919] shrink-0">
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    </span>
                  ) : (
                    <svg className="w-[17px] h-[17px] text-zinc-300 animate-spin shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <circle className="opacity-25" cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="2.5" />
                      <path className="opacity-95" fill="currentColor" d="M12 2.5a9.5 9.5 0 0 1 9.5 9.5h-2.5A7 7 0 0 0 12 5V2.5Z" />
                    </svg>
                  )}
                  <span className="text-[12.5px] font-medium text-zinc-200 truncate" role="status" aria-live="polite">
                    {STATUS_LABELS[stage]}
                  </span>
                </div>
              </div>

              {/* Paper Feed Slot */}
              <div
                aria-hidden="true"
                className="absolute inset-x-6 bottom-2.5 z-40 h-2 rounded-[4px] border border-black bg-[#0c0c0c] shadow-inner"
              />
            </div>

            {/* Stepped-Feed Paper Slip Emerging from Printer Slot */}
            <div className="relative z-30 -mt-3.5 w-[86%] overflow-hidden px-2 pb-4">
              {isReceiptVisible && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-2 -top-1 z-20 h-3 bg-gradient-to-b from-black/45 via-black/15 to-transparent"
                />
              )}

              {isOpen && (
                <div
                  key={feedKey}
                  className={`transition-opacity duration-200 ${
                    !isReceiptVisible
                      ? "opacity-0 -translate-y-full"
                      : stage === "printing"
                        ? "opacity-100 report-feed-stepped"
                        : "opacity-100 translate-y-0"
                  }`}
                >
                  <article
                    className="relative bg-white px-6 pt-6 pb-7 font-mono text-zinc-900 shadow-[0_18px_38px_-14px_rgba(24,24,27,0.22)] border-x border-zinc-200/75"
                    style={{ clipPath: receiptClipPath }}
                  >
                    {/* Centered Header */}
                    <p className="text-center text-[11px] font-bold tracking-[0.22em] text-zinc-900 uppercase mb-4">
                      Aperture
                    </p>

                    <div className="border-t border-dashed border-zinc-200 my-3.5" />

                    {/* Primary Subject Row */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-bold uppercase tracking-tight text-zinc-900 truncate">
                          {topic?.name || "TREND BRIEF"}
                        </p>
                        <p className="font-sans text-[11px] text-zinc-400 mt-0.5 truncate">
                          {topic?.cat || "Live Intelligence"} · {range}
                        </p>
                      </div>
                      <span className="text-[12.5px] font-semibold text-zinc-800 tnum shrink-0">
                        {vol}
                      </span>
                    </div>

                    <div className="border-t border-dashed border-zinc-200 my-3.5" />

                    {/* Telemetry Breakdown */}
                    <div className="space-y-1.5 text-[11px] text-zinc-500 tnum">
                      <div className="flex justify-between gap-2">
                        <span>Mentions</span>
                        <span className="text-zinc-800">{vol}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Velocity</span>
                        <span className="text-zinc-800">{growth}</span>
                      </div>
                      {dossier.network.topHubLabel && (
                        <div className="flex justify-between gap-2">
                          <span>Top KOL</span>
                          <span className="text-zinc-800 truncate max-w-[175px]">{dossier.network.topHubLabel}</span>
                        </div>
                      )}
                      <div className="flex justify-between gap-2">
                        <span>Origin Hub</span>
                        <span className="text-zinc-800 truncate max-w-[175px]">{originState}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Dossier Coverage</span>
                        <span className="text-zinc-800">
                          {dossier.narratives.length} Narratives · {dossier.posts.length} Posts
                        </span>
                      </div>
                    </div>

                    {/* Key Summary Line */}
                    <div className="mt-3.5 flex items-baseline justify-between gap-2">
                      <span className="text-[12px] font-bold tracking-wide text-zinc-900 uppercase">
                        Total Reach
                      </span>
                      <span className="text-[17px] font-extrabold text-zinc-900 tnum">
                        {reach}
                      </span>
                    </div>

                    <div className="border-t border-dashed border-zinc-200 my-3.5" />

                    {/* Reference & Spread Metadata */}
                    <div className="space-y-1.5 text-[10.5px] text-zinc-400">
                      <div className="flex justify-between gap-2">
                        <span>Report</span>
                        <span className="text-zinc-700 font-medium">{dossierRef}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Scope</span>
                        <span className="text-zinc-700 truncate max-w-[190px]">
                          {selectedState || region} · {range}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Flow</span>
                        <span className="text-zinc-700 truncate max-w-[190px]">{spreadPath}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Issued</span>
                        <span className="text-zinc-700">{issuedStamp}</span>
                      </div>
                    </div>

                    {topNarrative && (
                      <p className="mt-3 pt-2.5 border-t border-dashed border-zinc-200 font-sans text-[10.5px] leading-snug text-zinc-500 line-clamp-2">
                        <span className="font-semibold text-zinc-700">Lead: </span>
                        {topNarrative.title}
                      </p>
                    )}

                    {/* Deterministic Thermal Barcode */}
                    <div className="mt-5 text-center">
                      <DossierBarcode seed={`${dossierRef}-${topic?.id || "trend"}-${range}`} />
                      <p className="mt-1.5 text-[9.5px] tracking-[0.26em] text-zinc-400 uppercase">
                        {dossierRef.replace("-", " ")}
                      </p>
                    </div>
                  </article>
                </div>
              )}
            </div>

            {/* Subtle Floating Paper Actions */}
            <div
              className={`flex flex-wrap items-center justify-center gap-2 transition-opacity duration-300 max-w-[440px] ${
                stage === "complete" ? "opacity-100" : "opacity-60 pointer-events-none"
              }`}
            >
              <button
                type="button"
                onClick={handleCopyBrief}
                className="text-[11.5px] font-semibold text-zinc-700 dark:text-zinc-200 bg-white/95 dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1E1E26] border border-zinc-200/90 dark:border-[#2B2B33] px-3 py-1.5 rounded-full shadow-sm cursor-pointer transition-colors"
              >
                {copied ? "Copied Brief ✓" : "Copy Brief"}
              </button>
              <button
                type="button"
                onClick={handleDownloadMarkdown}
                className="text-[11.5px] font-semibold text-zinc-800 dark:text-zinc-200 bg-white/95 dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1E1E26] border border-zinc-200/90 dark:border-[#2B2B33] px-3 py-1.5 rounded-full shadow-sm cursor-pointer transition-colors"
              >
                {downloadedType === "md" ? "Saved .md ✓" : "Download (.md)"}
              </button>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="text-[11.5px] font-semibold text-zinc-800 dark:text-zinc-200 bg-white/95 dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1E1E26] border border-zinc-200/90 dark:border-[#2B2B33] px-3 py-1.5 rounded-full shadow-sm cursor-pointer transition-colors"
              >
                {downloadedType === "json" ? "Saved .json ✓" : "Export (.json)"}
              </button>
              <button
                type="button"
                onClick={handlePrintPdf}
                className="text-[11.5px] font-semibold text-white bg-[#2F65D9] hover:bg-blue-700 px-3.5 py-1.5 rounded-full shadow-sm cursor-pointer transition-colors"
              >
                Save / Print PDF
              </button>
            </div>
          </section>
        </div>
      </dialog>
    </>
  );
}
