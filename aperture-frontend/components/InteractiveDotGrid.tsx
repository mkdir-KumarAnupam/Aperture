"use client";

import React, { useEffect, useRef } from "react";

/**
 * Interactive cursor-reactive dotted canvas backdrop.
 * Draws a crisp drifting 28px dot matrix where dots brighten and enlarge smoothly near the cursor,
 * and emits concentric highlight ripples on pointer clicks.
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
    const reducedMotion = Boolean(
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    );

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };

    resize();

    let targetX = width * 0.5;
    let targetY = height * 0.45;
    let curX = targetX;
    let curY = targetY;
    let pointerActive = 0;
    let pointerHovering = false;
    let rafId = 0;
    const startTime = performance.now();
    const ripples: Array<{ x: number; y: number; born: number }> = [];

    const onPointerMove = (e: PointerEvent) => {
      targetX = e.clientX;
      targetY = e.clientY;
      pointerHovering = true;
    };

    const onPointerDown = (e: PointerEvent) => {
      ripples.push({ x: e.clientX, y: e.clientY, born: performance.now() });
      if (ripples.length > 6) ripples.shift();
    };

    const onPointerLeave = () => {
      pointerHovering = false;
    };

    const drawFrame = (now: number) => {
      const elapsedSec = reducedMotion ? 0 : (now - startTime) / 1000;
      const drift = reducedMotion ? 0 : (elapsedSec * 9) % spacing;

      curX += (targetX - curX) * 0.16;
      curY += (targetY - curY) * 0.16;
      pointerActive += ((pointerHovering ? 1 : 0) - pointerActive) * 0.08;

      while (ripples.length > 0 && now - ripples[0].born > 920) {
        ripples.shift();
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      ctx.beginPath();
      const highlightDots: Array<{ x: number; y: number; k: number }> = [];

      const rSqLimit = spotlightRadius * spotlightRadius;
      const useSpotlight = !reducedMotion && (pointerActive > 0.015 || ripples.length > 0);

      for (let gx = -spacing + drift; gx < width + spacing; gx += spacing) {
        for (let gy = -spacing + drift; gy < height + spacing; gy += spacing) {
          let k = 0;
          if (useSpotlight) {
            if (pointerActive > 0.015) {
              const dx = gx - curX;
              const dy = gy - curY;
              const dSq = dx * dx + dy * dy;
              if (dSq < rSqLimit) {
                const norm = 1 - Math.sqrt(dSq) / spotlightRadius;
                k = Math.max(k, norm * norm * pointerActive);
              }
            }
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

          if (k > 0.02) {
            highlightDots.push({ x: gx, y: gy, k: Math.min(1, k) });
            continue;
          }
          ctx.moveTo(gx + 1.15, gy);
          ctx.arc(gx, gy, 1.15, 0, Math.PI * 2);
        }
      }

      ctx.fillStyle = "rgba(190, 200, 218, 0.56)";
      ctx.fill();

      for (let i = 0; i < highlightDots.length; i++) {
        const { x, y, k } = highlightDots[i];
        const radius = 1.15 + k * 2.05;
        const red = Math.round(190 + (47 - 190) * k);
        const green = Math.round(200 + (101 - 200) * k);
        const blue = Math.round(218 + (217 - 218) * k);
        const alpha = 0.56 + k * 0.42;

        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, ${alpha.toFixed(3)})`;
        ctx.fill();
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    window.addEventListener("resize", resize);
    if (!reducedMotion) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("pointerdown", onPointerDown, { passive: true });
      document.addEventListener("pointerleave", onPointerLeave);
      rafId = window.requestAnimationFrame(drawFrame);
    } else {
      drawFrame(startTime);
    }

    return () => {
      window.removeEventListener("resize", resize);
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
