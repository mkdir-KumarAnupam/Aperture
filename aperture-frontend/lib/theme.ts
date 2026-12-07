"use client";

import { useCallback, useEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "aperture-color-scheme";
const THEME_CHANGE_EVENT = "aperture:theme-change";

function getSystemDark(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
}

export function readStoredPreference(): ThemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const val = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (val === "light" || val === "dark") return val;
  } catch {
    // Ignore storage access errors in private contexts
  }
  return "system";
}

export function resolveTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === "light") return "light";
  if (pref === "dark") return "dark";
  return getSystemDark() ? "dark" : "light";
}

export function getResolvedThemeSync(): ResolvedTheme {
  if (typeof document !== "undefined") {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    const content = meta?.getAttribute("content");
    if (content === "dark") return "dark";
    if (content === "light") return "light";
  }
  return resolveTheme(readStoredPreference());
}

function writeSingleThemeMeta(metaContent: string): void {
  if (typeof document === "undefined") return;
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="color-scheme"]');
  if (metas.length === 0) {
    const meta = document.createElement("meta");
    meta.name = "color-scheme";
    meta.content = metaContent;
    document.head.appendChild(meta);
    return;
  }
  for (let i = 0; i < metas.length; i++) {
    metas[i].content = metaContent;
  }
}

let activeTransitionSeq = 0;

function runThemeTransition(commit: () => void): void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    commit();
    return;
  }
  const reduced = Boolean(
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
  );
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => {
      ready: Promise<void>;
      finished: Promise<void>;
    };
  };
  if (reduced || typeof doc.startViewTransition !== "function") {
    commit();
    return;
  }

  const seq = ++activeTransitionSeq;
  const root = document.documentElement;
  root.dataset.themeTransition = "unfold";
  root.dataset.themeSnapshotting = "1";

  let vt: { ready: Promise<void>; finished: Promise<void> } | undefined;
  try {
    vt = doc.startViewTransition(() => {
      commit();
    });
  } catch {
    if (activeTransitionSeq === seq) {
      delete root.dataset.themeSnapshotting;
      delete root.dataset.themeTransition;
    }
    commit();
    return;
  }

  vt.ready.finally(() => {
    if (activeTransitionSeq === seq) {
      delete root.dataset.themeSnapshotting;
    }
  });
  vt.finished.finally(() => {
    if (activeTransitionSeq === seq) {
      delete root.dataset.themeSnapshotting;
      delete root.dataset.themeTransition;
    }
  });
}

export function applyThemePreference(pref: ThemePreference): void {
  if (typeof document === "undefined") return;
  const metaContent = pref === "system" ? "light dark" : pref;
  writeSingleThemeMeta(metaContent);

  try {
    if (pref === "system") {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, pref);
    }
  } catch {
    // Ignore storage write errors
  }

  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { pref } }));
}

export function useTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>("system");
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>("light");
  const [mounted, setMounted] = useState(false);

  const syncFromEnvironment = useCallback(() => {
    const stored = readStoredPreference();
    writeSingleThemeMeta(stored === "system" ? "light dark" : stored);
    setPreferenceState(stored);
    setSystemTheme(getSystemDark() ? "dark" : "light");
  }, []);

  useEffect(() => {
    setMounted(true);
    syncFromEnvironment();

    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      // Never erase stored override on OS transition (preserves pinned user choice)
      setSystemTheme(mq?.matches ? "dark" : "light");
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY || e.key === null) {
        const nextPref = readStoredPreference();
        const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
        if (meta) {
          meta.content = nextPref === "system" ? "light dark" : nextPref;
        }
        setPreferenceState(nextPref);
      }
    };
    const onCustom = () => {
      syncFromEnvironment();
    };

    mq?.addEventListener?.("change", onSystemChange);
    window.addEventListener("storage", onStorage);
    window.addEventListener(THEME_CHANGE_EVENT, onCustom);
    return () => {
      mq?.removeEventListener?.("change", onSystemChange);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(THEME_CHANGE_EVENT, onCustom);
    };
  }, [syncFromEnvironment]);

  const resolved: ResolvedTheme =
    preference === "system" ? systemTheme : preference;

  const setPreference = useCallback((next: ThemePreference) => {
    const current = readStoredPreference();
    if (next === current) return;
    const currentResolved = resolveTheme(current);
    const nextResolved = resolveTheme(next);
    if (currentResolved === nextResolved) {
      applyThemePreference(next);
      setPreferenceState(next);
      return;
    }
    runThemeTransition(() => {
      applyThemePreference(next);
      setPreferenceState(next);
    });
  }, []);

  /**
   * Two-state toggle rule:
   * Target = opposite of currently rendered scheme.
   * If target matches system preference -> remove stored override (return to system).
   * If target differs from system preference -> store literal override.
   */
  const toggleTheme = useCallback(() => {
    const sysDark = getSystemDark();
    const currentResolved = resolveTheme(readStoredPreference());
    const target: ResolvedTheme = currentResolved === "dark" ? "light" : "dark";
    const systemResolved: ResolvedTheme = sysDark ? "dark" : "light";
    const nextPref: ThemePreference = target === systemResolved ? "system" : target;
    runThemeTransition(() => {
      applyThemePreference(nextPref);
      setPreferenceState(nextPref);
    });
  }, []);

  return {
    mounted,
    preference,
    systemTheme,
    resolved,
    isDark: resolved === "dark",
    setPreference,
    toggleTheme,
  };
}

export function subscribeResolvedTheme(cb: (resolved: ResolvedTheme) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const notify = () => cb(getResolvedThemeSync());
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_STORAGE_KEY || e.key === null) notify();
  };
  mq?.addEventListener?.("change", notify);
  window.addEventListener("storage", onStorage);
  window.addEventListener(THEME_CHANGE_EVENT, notify);
  return () => {
    mq?.removeEventListener?.("change", notify);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(THEME_CHANGE_EVENT, notify);
  };
}
