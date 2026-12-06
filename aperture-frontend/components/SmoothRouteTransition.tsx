"use client";

import React, { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  registerTransitionExitHandler,
  type TransitionDirection,
} from "@/lib/route-transition";

type RoutePhase =
  | "idle"
  | "exiting-forward"
  | "exiting-backward"
  | "entering-forward"
  | "entering-backward";

export function SmoothRouteTransition({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();

  const [phase, setPhase] = useState<RoutePhase>("idle");
  const prevPathRef = useRef<string>(pathname);
  const pendingDirRef = useRef<{ dir: TransitionDirection; target: string } | null>(null);
  const phaseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    router.prefetch("/");
    router.prefetch("/desk");
    router.prefetch("/narratives");
    router.prefetch("/health");
  }, [router]);

  useEffect(() => {
    registerTransitionExitHandler((dir, target) => {
      pendingDirRef.current = { dir, target };
      if (phaseTimerRef.current !== null) {
        window.clearTimeout(phaseTimerRef.current);
      }
      setPhase(dir === "forward" ? "exiting-forward" : "exiting-backward");

      // Failsafe: never stay stuck in exiting state if navigation fails or cancels
      phaseTimerRef.current = window.setTimeout(() => {
        pendingDirRef.current = null;
        setPhase("idle");
      }, 900);
    });

    return () => {
      registerTransitionExitHandler(null);
      if (phaseTimerRef.current !== null) {
        window.clearTimeout(phaseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const prev = prevPathRef.current;
    if (prev === pathname) return;
    prevPathRef.current = pathname;

    if (phaseTimerRef.current !== null) {
      window.clearTimeout(phaseTimerRef.current);
      phaseTimerRef.current = null;
    }

    const reducedMotion = Boolean(
      typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    );
    if (reducedMotion) {
      pendingDirRef.current = null;
      setPhase("idle");
      return;
    }

    let dir: TransitionDirection = "forward";
    if (pendingDirRef.current && pendingDirRef.current.target === pathname) {
      dir = pendingDirRef.current.dir;
    } else if (prev === "/desk" && pathname === "/") {
      dir = "backward";
    } else if (prev === "/" && pathname === "/desk") {
      dir = "forward";
    }
    pendingDirRef.current = null;

    setPhase(dir === "forward" ? "entering-forward" : "entering-backward");
    phaseTimerRef.current = window.setTimeout(() => {
      phaseTimerRef.current = null;
      setPhase("idle");
    }, 520);
  }, [pathname]);

  return (
    <div className="route-shell flex-1 flex flex-col min-h-dvh" data-route-phase={phase}>
      {children}
    </div>
  );
}
