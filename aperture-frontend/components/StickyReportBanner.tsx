"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";

interface StickyReportBannerProps {
  targetRef: React.RefObject<HTMLElement | null>;
  prefixLabel: string;
  title: string;
}

/**
 * Floating center pill shown directly below the sticky NavBar once the report's
 * main slanted masthead title scrolls out of view.
 */
export function StickyReportBanner({
  targetRef,
  prefixLabel,
  title,
}: StickyReportBannerProps) {
  const [mounted, setMounted] = useState(false);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const el = targetRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setStuck(false);
      return;
    }

    const evaluate = (entry: IntersectionObserverEntry) => {
      const scrolledPastTop = !entry.isIntersecting && entry.boundingClientRect.top < 64;
      setStuck(scrolledPastTop);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]) evaluate(entries[0]);
      },
      {
        threshold: 0,
        rootMargin: "-64px 0px 0px 0px",
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [targetRef, title]);

  if (!mounted || !title) return null;

  const scrollToTop = () => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({
      top: 0,
      behavior: reduced ? "auto" : "smooth",
    });
  };

  return createPortal(
    <div
      data-testid="sticky-report-banner"
      aria-hidden={!stuck}
      className={`sticky-report-banner no-print fixed top-[60px] right-3 sm:right-6 z-30 max-w-[min(86vw,420px)] pointer-events-none transition-[opacity,transform] duration-250 ease-out ${
        stuck ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-2.5"
      }`}
    >
      <button
        type="button"
        onClick={scrollToTop}
        tabIndex={stuck ? 0 : -1}
        title="Return to top of report"
        className={`${
          stuck ? "pointer-events-auto" : "pointer-events-none"
        } group inline-flex items-center gap-1.5 rounded-2xl bg-white/95 dark:bg-[#141419]/95 backdrop-blur-md border border-[#DCE2EC] dark:border-[#282830] hover:border-[#BFD3F5] dark:hover:border-[#4969A0] px-2.5 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.96),0_3px_0_#DFE6F2,0_14px_28px_-12px_rgba(15,23,42,0.20)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_16px_32px_-12px_rgba(0,0,0,0.65)] hover:-translate-y-0.5 active:translate-y-0 transition-all duration-200 cursor-pointer max-w-full`}
      >

        {prefixLabel ? (
          <span className="hidden sm:inline text-[11px] font-semibold text-[#5B6472] dark:text-zinc-400 whitespace-nowrap shrink-0">
            {prefixLabel}
          </span>
        ) : null}
        <span className="trends-title-slanted-sm mx-0.5 text-[11.5px] font-bold text-white">
          <span className="block truncate max-w-[min(46vw,260px)]">{title}</span>
        </span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="text-[#5B6472] dark:text-zinc-400 group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF] group-hover:-translate-y-0.5 transition-all duration-150 shrink-0"
        >
          <path d="m18 15-6-6-6 6" />
        </svg>
      </button>
    </div>,
    document.body
  );
}
