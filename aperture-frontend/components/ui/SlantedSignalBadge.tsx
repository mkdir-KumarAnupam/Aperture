"use client";

import React from "react";

export type SlantedSignalVariant =
  | "coordinated"
  | "mixed"
  | "organic"
  | "positive"
  | "negative"
  | "neutral"
  | "info";

export function sentimentToSlantedVariant(sentiment?: string | null): SlantedSignalVariant {
  const s = String(sentiment || "").toLowerCase();
  if (s === "positive" || s === "optimistic" || s === "support") return "positive";
  if (s === "negative" || s === "critical" || s === "oppose" || s === "anger") return "negative";
  if (s === "mixed") return "mixed";
  if (s === "info" || s === "brand") return "info";
  return "neutral";
}

const VARIANT_INK_CLASS: Record<SlantedSignalVariant, string> = {
  coordinated: "text-[#9A2E2E] dark:text-rose-300",
  negative: "text-[#9A2E2E] dark:text-rose-300",
  mixed: "text-[#8A5616] dark:text-amber-300",
  organic: "text-[#1E5B3F] dark:text-emerald-300",
  positive: "text-[#1E5B3F] dark:text-emerald-300",
  neutral: "text-[#475569] dark:text-zinc-300",
  info: "text-[#2453B8] dark:text-blue-300",
};

export function SlantedSignalBadge({
  label,
  variant = "info",
  size = "xs",
  className = "",
  title,
}: {
  label: string;
  variant?: SlantedSignalVariant;
  size?: "xs" | "sm";
  className?: string;
  title?: string;
}) {
  const sizeClass =
    size === "sm"
      ? "trends-signal-slanted--sm text-[11.5px] tracking-[-0.01em]"
      : "trends-signal-slanted--xs text-[10.5px] tracking-[0.01em]";
  const inkClass = VARIANT_INK_CLASS[variant] ?? VARIANT_INK_CLASS.info;

  return (
    <span
      title={title}
      data-signal-variant={variant}
      className={`trends-signal-slanted ${sizeClass} ${inkClass} font-semibold leading-none whitespace-nowrap select-none ${className}`}
    >
      {label}
    </span>
  );
}
