"use client";

import React, { memo, useEffect, useMemo, useState } from "react";
import { seamlessWavePath } from "@/lib/core-data";

const NARRATIVE_WAVE_PRIMARY = [54, 34, 24, 38, 60, 48, 26, 40, 54];
const NARRATIVE_WAVE_HARMONIC = [42, 60, 48, 28, 34, 56, 62, 40, 42];

export const NarrativesWaveBackdrop = memo(function NarrativesWaveBackdrop() {
  const topWaveD = useMemo(() => seamlessWavePath(NARRATIVE_WAVE_PRIMARY), []);
  const topHarmonicD = useMemo(() => seamlessWavePath(NARRATIVE_WAVE_HARMONIC), []);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const sync = () => {
      const belowHorizon = window.scrollY > 360;
      setPaused(document.hidden || belowHorizon);
    };
    sync();
    window.addEventListener("scroll", sync, { passive: true });
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("scroll", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className={`trends-animated-wave pointer-events-none select-none fixed inset-0 z-0 overflow-hidden no-print ${
        paused ? "wave-paused" : ""
      }`}
    >
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(70% 55% at 22% 10%, rgba(47,101,217,0.06), transparent 72%), radial-gradient(55% 48% at 84% 12%, rgba(99,145,244,0.07), transparent 74%)",
        }}
      />
      <div
        className="absolute inset-x-0 top-[56px] sm:top-[64px] h-[270px] sm:h-[310px] overflow-hidden"
        style={{
          maskImage: "linear-gradient(to bottom, transparent 0%, black 18%, black 72%, transparent 100%)",
          WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 18%, black 72%, transparent 100%)",
        }}
      >
        <div className="wave-flow-secondary w-[200%] h-full">
          <svg viewBox="0 0 2000 400" preserveAspectRatio="none" className="w-full h-full wave-harmonic">
            <defs>
              <linearGradient id="narrativesWaveHarmonicFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2F65D9" stopOpacity="0.045" />
                <stop offset="100%" stopColor="#2F65D9" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={`${topHarmonicD} L2000,400 L0,400 Z`} fill="url(#narrativesWaveHarmonicFill)" />
            <path
              d={topHarmonicD}
              fill="none"
              stroke="#2F65D9"
              strokeWidth="1.35"
              strokeOpacity="0.16"
            />
          </svg>
        </div>
        <div className="wave-flow-primary absolute inset-0 w-[200%] h-full">
          <svg viewBox="0 0 2000 400" preserveAspectRatio="none" className="w-full h-full">
            <defs>
              <linearGradient id="narrativesWaveFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2F65D9" stopOpacity="0.085" />
                <stop offset="65%" stopColor="#2F65D9" stopOpacity="0.025" />
                <stop offset="100%" stopColor="#2F65D9" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={`${topWaveD} L2000,400 L0,400 Z`} fill="url(#narrativesWaveFill)" />
            <path d={topWaveD} fill="none" stroke="#2F65D9" strokeWidth="1.75" strokeOpacity="0.24" />
            <path
              d={topWaveD}
              fill="none"
              stroke="#2F65D9"
              strokeWidth="2.2"
              strokeOpacity="0.44"
              strokeLinecap="round"
              className="wave-tracer"
            />
          </svg>
        </div>
      </div>
    </div>
  );
});
