"use client";

import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";

export type TransitionDirection = "forward" | "backward";

type StartExitHandler = (direction: TransitionDirection, targetPath: string) => void;

let exitHandler: StartExitHandler | null = null;
let navTimerId: number | null = null;
let skipDropOnce = false;
let homeIntroPlayed = false;

export function registerTransitionExitHandler(handler: StartExitHandler | null) {
  exitHandler = handler;
}

export function shouldSkipHomeDrop(): boolean {
  return skipDropOnce || homeIntroPlayed;
}

export function markHomeIntroPlayed(): void {
  homeIntroPlayed = true;
  skipDropOnce = false;
}

export function consumeSkipDropOnce(): boolean {
  const skip = skipDropOnce || homeIntroPlayed;
  skipDropOnce = false;
  return skip;
}

function normalizePath(href: string): string {
  const qIdx = href.indexOf("?");
  return qIdx >= 0 ? href.slice(0, qIdx) : href;
}

export function isModifiedClick(e: React.MouseEvent): boolean {
  return Boolean(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0);
}

/**
 * Performs a two-phase directional route transition (exit glide -> Next.js navigation -> enter glide)
 * with zero dependency on ViewTransition DOM-update timeouts.
 */
export function navigateSmooth(
  router: AppRouterInstance,
  href: string,
  direction: TransitionDirection = "forward"
) {
  if (typeof window === "undefined") {
    router.push(href);
    return;
  }

  const targetPath = normalizePath(href);
  if (window.location.pathname === targetPath) {
    return;
  }

  const reducedMotion = Boolean(
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
  );

  if (targetPath === "/" && !reducedMotion) {
    skipDropOnce = true;
  }

  if (reducedMotion || !exitHandler) {
    router.push(href);
    return;
  }

  if (navTimerId !== null) {
    window.clearTimeout(navTimerId);
    navTimerId = null;
  }

  exitHandler(direction, targetPath);

  navTimerId = window.setTimeout(() => {
    navTimerId = null;
    router.push(href);
  }, 55);
}
