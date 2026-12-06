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

  return (
    <span
      title={title}
      data-signal-variant={variant}
      className={`trends-signal-slanted ${sizeClass} font-bold text-white leading-none whitespace-nowrap select-none ${className}`}
    >
      {label}
    </span>
  );
}
