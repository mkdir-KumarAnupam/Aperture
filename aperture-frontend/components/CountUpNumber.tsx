"use client";

import React, { memo, useEffect, useRef, useState } from "react";
import { fmt } from "@/lib/core-data";

/**
 * Isolated count-up display so animated KPI ticks never re-render parent article trees.
 */
export const CountUpNumber = memo(function CountUpNumber({
  value,
  durationMs = 420,
  format = fmt,
}: {
  value: number;
  durationMs?: number;
  format?: (n: number) => string;
}) {
  const [val, setVal] = useState(value);
  const currentRef = useRef(value);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !Number.isFinite(value)) {
      currentRef.current = value;
      setVal(value);
      return;
    }
    const startVal = Number.isFinite(currentRef.current) ? currentRef.current : 0;
    if (startVal === value) {
      setVal(value);
      return;
    }
    const startTime = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = Math.round(startVal + (value - startVal) * eased);
      currentRef.current = next;
      setVal(next);
      if (t < 1) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [value, durationMs]);

  return <>{format(val)}</>;
});
