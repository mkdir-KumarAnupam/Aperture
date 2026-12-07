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

const ROUTE_ORDER = ["/", "/desk", "/trends", "/narratives", "/health", "/settings"] as const;

function normalizePath(href: string): string {
  const qIdx = href.indexOf("?");
  return qIdx >= 0 ? href.slice(0, qIdx) : href;
}

export function getRouteRank(path: string): number {
  const clean = normalizePath(path);
  if (clean === "/") return 0;
  for (let i = 1; i < ROUTE_ORDER.length; i++) {
    const base = ROUTE_ORDER[i];
    if (clean === base || clean.startsWith(`${base}/`)) {
      return i;
    }
  }
  return 1;
}

export function getRouteDirection(fromPath: string, toPath: string): TransitionDirection {
  return getRouteRank(toPath) < getRouteRank(fromPath) ? "backward" : "forward";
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
  direction?: TransitionDirection
) {
  if (typeof window === "undefined") {
    router.push(href);
    return;
  }

  const targetPath = normalizePath(href);
  if (window.location.pathname === targetPath) {
    return;
  }

  const resolvedDirection = direction ?? getRouteDirection(window.location.pathname, targetPath);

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

  exitHandler(resolvedDirection, targetPath);
  router.push(href);
}
