"use client";

import React, { useEffect, useRef } from "react";
import { getResolvedThemeSync, subscribeResolvedTheme } from "@/lib/theme";

/**
 * Event-driven cursor-reactive dotted canvas backdrop.
 * Caches the base 28px dot matrix offscreen and only runs requestAnimationFrame
 * while pointer spotlight fade or click ripples are active (zero idle CPU).
 */
export function InteractiveDotGrid() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const spacing = 28;
    const spotlightRadius = 185;
    const rSqLimit = spotlightRadius * spotlightRadius;
    const reducedMotion = Boolean(
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    );

    const baseCanvas = document.createElement("canvas");
    const baseCtx = baseCanvas.getContext("2d");

    let isDark = getResolvedThemeSync() === "dark";
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const buildBaseGrid = () => {
      if (!baseCtx) return;
      baseCanvas.width = Math.max(1, Math.floor(width * dpr));
      baseCanvas.height = Math.max(1, Math.floor(height * dpr));
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      baseCtx.clearRect(0, 0, width, height);
      baseCtx.beginPath();
      for (let gx = spacing * 0.5; gx < width + spacing; gx += spacing) {
        for (let gy = spacing * 0.5; gy < height + spacing; gy += spacing) {
          baseCtx.moveTo(gx + 1.15, gy);
          baseCtx.arc(gx, gy, 1.15, 0, Math.PI * 2);
        }
      }
      baseCtx.fillStyle = isDark
        ? "rgba(161, 161, 170, 0.16)"
        : "rgba(190, 200, 218, 0.56)";
      baseCtx.fill();
    };

    const drawStatic = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(baseCanvas, 0, 0);
    };

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      buildBaseGrid();
      drawStatic();
    };

    resize();

    let targetX = width * 0.5;
    let targetY = height * 0.45;
    let curX = targetX;
    let curY = targetY;
    let pointerActive = 0;
    let pointerHovering = false;
    let running = false;
    let rafId = 0;
    const ripples: Array<{ x: number; y: number; born: number }> = [];

    const drawFrame = (now: number) => {
      if (document.hidden) {
        running = false;
        return;
      }

      curX += (targetX - curX) * 0.18;
      curY += (targetY - curY) * 0.18;
      pointerActive += ((pointerHovering ? 1 : 0) - pointerActive) * 0.12;

      while (ripples.length > 0 && now - ripples[0].born > 920) {
        ripples.shift();
      }

      drawStatic();

      const hasSpotlight = !reducedMotion && pointerActive > 0.01;
      const hasRipples = !reducedMotion && ripples.length > 0;

      if (hasSpotlight || hasRipples) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const startX = spacing * 0.5;
        const startY = spacing * 0.5;

        for (let gx = startX; gx < width + spacing; gx += spacing) {
          for (let gy = startY; gy < height + spacing; gy += spacing) {
            let k = 0;
            if (hasSpotlight) {
              const dx = gx - curX;
              const dy = gy - curY;
              const dSq = dx * dx + dy * dy;
              if (dSq < rSqLimit) {
                const norm = 1 - Math.sqrt(dSq) / spotlightRadius;
                k = norm * norm * pointerActive;
              }
            }
            if (hasRipples) {
              for (let ri = 0; ri < ripples.length; ri++) {
                const rp = ripples[ri];
                const age = (now - rp.born) / 920;
                const ringRadius = age * 280;
                const dist = Math.hypot(gx - rp.x, gy - rp.y);
                const band = Math.abs(dist - ringRadius);
                if (band < 48) {
                  const strength = (1 - band / 48) * (1 - age);
                  k = Math.max(k, strength * 0.95);
                }
              }
            }

            if (k > 0.025) {
              const clamped = Math.min(1, k);
              const radius = 1.15 + clamped * 2.05;
              const [bR, bG, bB, aBase] = isDark ? [161, 161, 170, 0.16] : [190, 200, 218, 0.56];
              const [tR, tG, tB, aBoost] = isDark ? [228, 228, 231, 0.34] : [47, 101, 217, 0.42];
              const red = Math.round(bR + (tR - bR) * clamped);
              const green = Math.round(bG + (tG - bG) * clamped);
              const blue = Math.round(bB + (tB - bB) * clamped);
              const alpha = aBase + clamped * aBoost;
              ctx.beginPath();
              ctx.arc(gx, gy, radius, 0, Math.PI * 2);
              ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, ${alpha.toFixed(3)})`;
              ctx.fill();
            }
          }
        }
      }

      if (!reducedMotion && (pointerHovering || pointerActive > 0.01 || ripples.length > 0)) {
        rafId = window.requestAnimationFrame(drawFrame);
      } else {
        running = false;
        drawStatic();
      }
    };

    const ensureRunning = () => {
      if (!running && !reducedMotion && !document.hidden) {
        running = true;
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      targetX = e.clientX;
      targetY = e.clientY;
      pointerHovering = true;
      ensureRunning();
    };

    const onPointerDown = (e: PointerEvent) => {
      ripples.push({ x: e.clientX, y: e.clientY, born: performance.now() });
      if (ripples.length > 6) ripples.shift();
      ensureRunning();
    };

    const onPointerLeave = () => {
      pointerHovering = false;
    };

    const onVisibility = () => {
      if (document.hidden && running) {
        window.cancelAnimationFrame(rafId);
        running = false;
      }
    };

    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisibility);
    if (!reducedMotion) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("pointerdown", onPointerDown, { passive: true });
      document.addEventListener("pointerleave", onPointerLeave);
    }

    const unsubscribeTheme = subscribeResolvedTheme((resolved) => {
      const nextDark = resolved === "dark";
      if (nextDark !== isDark) {
        isDark = nextDark;
        buildBaseGrid();
        drawStatic();
      }
    });

    return () => {
      unsubscribeTheme();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
      if (!reducedMotion) {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerdown", onPointerDown);
        document.removeEventListener("pointerleave", onPointerLeave);
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none select-none fixed inset-0 z-0"
    />
  );
}
