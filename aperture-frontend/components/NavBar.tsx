"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { isModifiedClick, navigateSmooth } from "@/lib/route-transition";
import { useSettingsEnabled } from "@/lib/app-capabilities";
import { ThemeToggle } from "@/components/ThemeToggle";

export function NavBar({
  activeTab = "Overview",
  variant = "default",
  surface = "default",
  showScrollProgress = false,
  rightSlot,
}: {
  activeTab?: string;
  variant?: "default" | "research";
  surface?: "default" | "paper";
  showScrollProgress?: boolean;
  rightSlot?: React.ReactNode;
}) {
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const settingsEnabled = useSettingsEnabled();
  const isResearch = variant === "research";
  const isPaper = surface === "paper";

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <>
    <nav
      className={
        isResearch
          ? isPaper
            ? "top-0 z-40 sticky flex justify-between items-center gap-2 bg-white/92 dark:bg-[#0E0E12]/90 backdrop-blur-md px-3.5 sm:px-6 py-2.5 border-[#DCE2EC] dark:border-[#232329] border-b shadow-[inset_0_1px_0_rgba(255,255,255,0.98),0_2px_0_#E3E8F1,0_10px_24px_-16px_rgba(15,23,42,0.14)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_1px_0_#050507,0_12px_28px_-14px_rgba(0,0,0,0.78)] transition-colors duration-300"
            : "top-0 z-40 sticky flex justify-between items-center gap-2 bg-white/92 dark:bg-[#0E0E12]/90 backdrop-blur-md px-3.5 sm:px-6 py-2.5 border-gray-200/80 dark:border-[#232329] border-b shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_6px_20px_-14px_rgba(15,23,42,0.14)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_8px_24px_-12px_rgba(0,0,0,0.78)] transition-colors duration-300"
          : "top-0 z-40 sticky flex justify-between items-center gap-2 bg-white dark:bg-[#0E0E12] px-4 sm:px-6 py-3 border-gray-200/80 dark:border-[#232329] border-b"
      }
    >
      <div className="flex items-center space-x-5">
        <Link
          href="/"
          onClick={(e) => {
            if (isModifiedClick(e)) return;
            e.preventDefault();
            navigateSmooth(router, "/", "backward");
          }}
          className={`font-bold text-gray-900 dark:text-zinc-100 text-lg sm:text-xl tracking-tight transition-colors duration-200 ${
            isPaper ? "hover:text-[#2F65D9] dark:hover:text-[#7AA4FF]" : "hover:text-[#1a73e8] dark:hover:text-[#7AA4FF]"
          }`}
        >
          Aperture
        </Link>

        {isResearch ? (
          <div
            role="navigation"
            aria-label="Primary sections"
            className={`hidden md:flex items-center rounded-xl p-0.5 text-[13px] border ${
              isPaper
                ? "bg-[#EEF1F6] dark:bg-[#08080B] border-[#DCE2EC] dark:border-[#232329] shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1.5px_3px_rgba(0,0,0,0.45)]"
                : "bg-[#EEF1F6] dark:bg-[#08080B] border-gray-200/80 dark:border-[#232329] shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1.5px_3px_rgba(0,0,0,0.45)]"
            }`}
          >
            {[
              { label: "Overview", href: "/desk" },
              { label: "Trends", href: "/trends" },
              { label: "Narratives", href: "/narratives" },
              { label: "Health", href: "/health" },
              ...(settingsEnabled ? [{ label: "Settings", href: "/settings" }] : []),
            ].map((item) => {
              const isActive = activeTab === item.label;
              const isAriaPage = item.label === "Trends" || item.label === "Narratives";
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isAriaPage && isActive ? "page" : undefined}
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    navigateSmooth(router, item.href);
                  }}
                  className={`px-3 py-1 rounded-[9px] transition-all duration-200 ${
                    isActive
                      ? "bg-white dark:bg-[#1A1A20] text-gray-900 dark:text-zinc-100 font-semibold shadow-[inset_0_1px_0_#fff,0_2px_0_#E2E7F0,0_4px_10px_-4px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_0_#050507,0_4px_10px_-4px_rgba(0,0,0,0.45)]"
                      : "text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-zinc-100 font-medium"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        ) : (
          <div className="hidden md:flex items-center text-sm">
            {[
              { label: "Overview", href: "/desk" },
              { label: "Trends", href: "/trends" },
              { label: "Narratives", href: "/narratives" },
              { label: "Health", href: "/health" },
              ...(settingsEnabled ? [{ label: "Settings", href: "/settings" }] : []),
            ].map((item) => {
              const isActive = activeTab === item.label;
              const isAriaPage = item.label === "Trends" || item.label === "Narratives";
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isAriaPage && isActive ? "page" : undefined}
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    navigateSmooth(router, item.href);
                  }}
                  className={`px-3 py-1.5 ${
                    isActive
                      ? "border-blue-600 dark:border-[#5B8DF9] border-b-2 font-medium text-blue-600 dark:text-[#7AA4FF]"
                      : "rounded-md text-gray-500 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-zinc-100 transition-colors duration-300"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2.5 lg:gap-3 min-w-0 shrink-0">
        {rightSlot || (
          <>
            <span className="hidden sm:inline-flex items-center gap-1.5 bg-[#F4F5F7] dark:bg-[#16161B] border border-gray-200/80 dark:border-[#27272E] px-3 py-1 rounded-xl text-gray-700 dark:text-zinc-300 text-xs font-medium">
              India · National
            </span>
            <Link
              href="/trends"
              className="inline-flex items-center gap-1.5 bg-[#F4F5F7] dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1E1E26] border border-gray-200/80 dark:border-[#27272E] hover:border-[#1a73e8]/45 dark:hover:border-[#5B8DF9]/55 px-3 py-1.5 rounded-xl text-gray-800 dark:text-zinc-200 hover:text-[#1a73e8] dark:hover:text-[#7AA4FF] text-xs font-semibold transition-all duration-200 shadow-2xs"
            >
              <span>Explore Reports</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </Link>
          </>
        )}
        <ThemeToggle variant="compact" />
      </div>

    </nav>
    {mounted &&
      isResearch &&
      createPortal(
        <div className="md:hidden fixed bottom-3 left-1/2 -translate-x-1/2 z-50 flex items-center gap-0.5 sm:gap-1 max-w-[calc(100vw-24px)] overflow-x-auto whitespace-nowrap rounded-full bg-white/95 dark:bg-[#131317]/95 backdrop-blur-md border border-[#DCE2EC] dark:border-[#282830] px-1.5 py-1 shadow-lg text-[11.5px]">
          {[
            { label: "Overview", href: "/desk" },
            { label: "Trends", href: "/trends" },
            { label: "Narratives", href: "/narratives" },
            { label: "Health", href: "/health" },
            ...(settingsEnabled ? [{ label: "Settings", href: "/settings" }] : []),
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={activeTab === item.label ? "page" : undefined}
              onClick={(e) => {
                if (isModifiedClick(e)) return;
                e.preventDefault();
                navigateSmooth(router, item.href);
              }}
              className={`px-2 sm:px-2.5 py-1 rounded-full font-semibold transition-colors shrink-0 ${
                activeTab === item.label
                  ? "bg-[#2F65D9] text-white"
                  : "text-gray-600 dark:text-zinc-300 hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              {item.label}
            </Link>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}
