"use client";

import React from "react";
import { useTheme, type ThemePreference } from "@/lib/theme";

/**
 * Bespoke precision aperture/solar dial mark (shown in Dark Mode to switch to Light).
 * Clean Braun/editorial geometric proportions with zero cartoon rays.
 */
function DaylightDialIcon({ className = "w-[15px] h-[15px]" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3.6" fill="currentColor" fillOpacity="0.14" />
      <path d="M12 2.75v2.1" />
      <path d="M12 19.15v2.1" />
      <path d="M2.75 12h2.1" />
      <path d="M19.15 12h2.1" />
      <path d="m5.46 5.46 1.48 1.48" />
      <path d="m17.06 17.06 1.48 1.48" />
      <path d="m18.54 5.46-1.48 1.48" />
      <path d="m6.94 17.06-1.48 1.48" />
    </svg>
  );
}

/**
 * Bespoke architectural eclipse crescent + zenith pin-dot (shown in Light Mode to switch to Dark).
 */
function EclipseCrescentIcon({ className = "w-[15px] h-[15px]" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d="M19.5 14.35A7.75 7.75 0 0 1 9.65 4.5a7.85 7.85 0 1 0 9.85 9.85Z"
        fill="currentColor"
        fillOpacity="0.12"
      />
      <circle cx="17.25" cy="6.75" r="1.05" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Minimal architectural frame glyph for System theme mode.
 */
function SystemFrameIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="18" height="12.5" x="3" y="4" rx="2.2" />
      <path d="M8.5 20h7" />
      <path d="M12 16.5V20" />
    </svg>
  );
}

export function ThemeToggle({
  variant = "compact",
  className = "",
}: {
  variant?: "compact" | "pill" | "segmented";
  className?: string;
}) {
  const { mounted, preference, systemTheme, isDark, setPreference, toggleTheme } = useTheme();

  if (variant === "segmented") {
    const options: Array<{ key: ThemePreference; label: string; sub?: string }> = [
      {
        key: "system",
        label: "System",
        sub: mounted ? (systemTheme === "dark" ? "Dark" : "Light") : undefined,
      },
      { key: "light", label: "Light" },
      { key: "dark", label: "Dark" },
    ];

    return (
      <div
        role="radiogroup"
        aria-label="Color theme preference"
        className={`inline-flex items-center rounded-xl bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#24242A] p-1 text-xs font-semibold shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)] ${className}`}
      >
        {options.map((opt) => {
          const active = preference === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setPreference(opt.key)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] cursor-pointer active:scale-[0.97] transition-[background-color,color,border-color,transform,box-shadow] duration-150 ${
                active
                  ? "bg-white dark:bg-[#1E1E24] text-[#0F172A] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1px_2px_rgba(15,23,42,0.08)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_1px_3px_rgba(0,0,0,0.5)]"
                  : "text-[#5B6472] dark:text-zinc-400 hover:text-[#0F172A] dark:hover:text-zinc-200"
              }`}
            >
              {opt.key === "system" ? (
                <SystemFrameIcon className="w-3.5 h-3.5" />
              ) : opt.key === "light" ? (
                <DaylightDialIcon className="w-3.5 h-3.5" />
              ) : (
                <EclipseCrescentIcon className="w-3.5 h-3.5" />
              )}
              <span>{opt.label}</span>
              {opt.sub && (
                <span className="text-[10.5px] font-medium text-[#64748B] dark:text-zinc-400">
                  ({opt.sub})
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  if (variant === "pill") {
    return (
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
        title={
          preference === "system"
            ? `Theme: System (${systemTheme}) — click to switch`
            : `Theme: ${preference} — click to switch`
        }
        className={`group inline-flex items-center justify-center w-8 h-8 rounded-full bg-white/95 dark:bg-[#16161B]/95 hover:bg-white dark:hover:bg-[#1E1E24] border border-[#DCE2EC] dark:border-[#27272E] hover:border-[#2F65D9]/45 dark:hover:border-white/25 text-[#3F3F46] dark:text-zinc-300 hover:text-[#111827] dark:hover:text-white shadow-[0_1px_3px_rgba(15,23,42,0.06)] dark:shadow-[0_2px_6px_rgba(0,0,0,0.45)] active:scale-[0.94] transition-[background-color,border-color,color,transform,box-shadow] duration-150 cursor-pointer shrink-0 ${className}`}
      >
        <span className="theme-icon-light theme-glyph-moon inline-flex items-center">
          <EclipseCrescentIcon className="w-[15px] h-[15px]" />
        </span>
        <span className="theme-icon-dark theme-glyph-sun inline-flex items-center">
          <DaylightDialIcon className="w-[15px] h-[15px]" />
        </span>
        <span className="sr-only">
          {mounted ? (isDark ? "Switch to light theme" : "Switch to dark theme") : "Toggle color theme"}
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
      title={
        preference === "system"
          ? `Theme: System (${systemTheme}) — click to toggle`
          : `Theme: ${preference} — click to toggle`
      }
      className={`group inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#F4F5F7] dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1F1F25] border border-[#DCE2EC] dark:border-[#26262D] hover:border-[#2F65D9]/45 dark:hover:border-white/25 text-[#3F3F46] dark:text-zinc-300 hover:text-[#111827] dark:hover:text-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.4)] active:scale-[0.94] transition-[background-color,border-color,color,transform,box-shadow] duration-150 cursor-pointer shrink-0 ${className}`}
    >
      <span className="theme-icon-light theme-glyph-moon inline-flex items-center">
        <EclipseCrescentIcon className="w-[15px] h-[15px]" />
      </span>
      <span className="theme-icon-dark theme-glyph-sun inline-flex items-center">
        <DaylightDialIcon className="w-[15px] h-[15px]" />
      </span>
      <span className="sr-only">
        {mounted ? (isDark ? "Switch to light theme" : "Switch to dark theme") : "Toggle color theme"}
      </span>
    </button>
  );
}
