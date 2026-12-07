"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { InteractiveDotGrid } from "@/components/InteractiveDotGrid";
import { NavBar } from "@/components/NavBar";
import { ThemeToggle } from "@/components/ThemeToggle";
import { seamlessWavePath } from "@/lib/core-data";
import {
  BUDGET_PRESETS,
  FIELD_MAP,
  SETTINGS_FIELDS,
  SETTINGS_SECTIONS,
  type BudgetPreset,
  type ServiceUnit,
  type SettingFieldDef,
  type SettingsSectionId,
} from "@/lib/settings-schema";
import type { SettingsPayload } from "@/lib/settings-service";

// Morphing signal wave contours synchronized with pipeline profile & tabs
const WAVE_CONTOURS: Record<string, { primary: number[]; harmonic: number[] }> = {
  "current-default": {
    primary: [54, 34, 58, 28, 48, 36, 56, 30, 54],
    harmonic: [44, 58, 48, 30, 38, 52, 60, 42, 44],
  },
  "balanced-pro": {
    primary: [58, 24, 66, 20, 52, 26, 62, 22, 58],
    harmonic: [40, 64, 46, 24, 34, 58, 66, 38, 40],
  },
  "high-throughput": {
    primary: [64, 16, 72, 14, 58, 18, 70, 16, 64],
    harmonic: [34, 68, 42, 18, 28, 64, 72, 32, 34],
  },
  custom: {
    primary: [56, 26, 64, 22, 50, 28, 60, 24, 56],
    harmonic: [42, 62, 48, 26, 32, 56, 64, 40, 42],
  },
};

const BOTTOM_WAVE_PRIMARY = [48, 30, 20, 36, 54, 42, 24, 34, 48];
const BOTTOM_WAVE_ALT = [38, 50, 28, 46, 24, 44, 30, 48, 38];

const SLAB_3D =
  "bg-white/95 dark:bg-[#121216]/95 backdrop-blur-xs rounded-2xl border border-[#DCE3EE] dark:border-[#232329] shadow-[inset_0_1.5px_0_#FFFFFF,0_3px_0_#E3E8F1,0_16px_30px_-18px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_16px_30px_-18px_rgba(0,0,0,0.6)]";

const TILE_3D =
  "rounded-xl border border-[#E3E8F0] dark:border-[#232329] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] shadow-[inset_0_1px_0_#FFFFFF,0_2px_0_#E6EBF3,0_6px_14px_-12px_rgba(15,23,42,0.09)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_2px_0_#050507,0_8px_16px_-12px_rgba(0,0,0,0.55)]";

const CONTROL_WELL =
  "rounded-lg border border-[#D8E0EC] dark:border-[#27272E] bg-[#F7F9FC] dark:bg-[#0D0D10] text-[#0F172A] dark:text-zinc-100 placeholder:text-[#94A3B8] dark:placeholder:text-zinc-500 shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)] transition-[border-color,background-color,box-shadow] duration-150 focus:bg-white dark:focus:bg-[#141418] focus:border-[#2F65D9] dark:focus:border-[#4F86F7] focus:shadow-[0_0_0_3px_rgba(47,101,217,0.11)]";

function summarizeXReason(reason?: string | null): string {
  if (!reason) return "Account slot is currently cooling or unavailable.";
  const lower = reason.toLowerCase();
  if (lower.includes("locked")) return "Account locked by X. Unlock it or rotate X_AUTH_TOKEN & X_CT0.";
  if (lower.includes("suspend")) return "Account suspended by X. Replace credentials below.";
  if (lower.includes("401") || lower.includes("unauthorized") || lower.includes("could not authenticate")) {
    return "X session expired or rejected (401). Paste fresh X_AUTH_TOKEN & X_CT0 below.";
  }
  if (lower.includes("429") || lower.includes("rate-limit")) {
    return "X rate-limit active; waiting for cooldown or backup rotation.";
  }
  return reason.replace(/\s+/g, " ").slice(0, 96);
}

function clampPct(val: number): number {
  return Math.max(4, Math.min(100, Math.round(val)));
}

function formatNumDisplay(val: number, step?: number): string {
  if (!Number.isFinite(val)) return "0";
  if (step && step < 1) return Number(val.toFixed(2)).toString();
  return String(Math.round(val * 100) / 100);
}

type SettingsTabId = "keys" | "scraper" | "workers" | "sensitivity" | "all";

const VIEW_TABS: { id: SettingsTabId; label: string; shortTag: string; sections: SettingsSectionId[] }[] = [
  { id: "keys", label: "Credentials & Keys", shortTag: "Auth", sections: ["x-pool", "platforms", "ai-keys"] },
  { id: "scraper", label: "Scrape & Limits", shortTag: "Scrape", sections: ["scraper-budget"] },
  { id: "workers", label: "Workers & Cache", shortTag: "Workers", sections: ["workers-batching"] },
  { id: "sensitivity", label: "AI Sensitivity", shortTag: "Precision", sections: ["sensitivity"] },
  {
    id: "all",
    label: "All Controls",
    shortTag: "All",
    sections: ["x-pool", "platforms", "ai-keys", "scraper-budget", "workers-batching", "sensitivity"],
  },
];

function useSliderIndicator(containerRef: React.RefObject<HTMLElement | null>, activeKey: string, watchKey?: string) {
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number; ready: boolean }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    ready: false,
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      const target = container.querySelector<HTMLElement>(`[data-segment-key="${CSS.escape(activeKey)}"]`);
      if (!target) {
        setRect((prev) => (prev.ready ? { ...prev, ready: false } : prev));
        return;
      }
      const nextLeft = target.offsetLeft;
      const nextTop = target.offsetTop;
      const nextWidth = target.offsetWidth;
      const nextHeight = target.offsetHeight;
      setRect({
        left: nextLeft,
        top: nextTop,
        width: nextWidth,
        height: nextHeight,
        ready: nextWidth > 0 && nextHeight > 0,
      });
    };

    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(container);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [containerRef, activeKey, watchKey]);

  return rect;
}

const InfoPopoverContext = createContext<{
  openId: string | null;
  setOpenId: React.Dispatch<React.SetStateAction<string | null>>;
}>({
  openId: null,
  setOpenId: () => {},
});

function SettingInfo({
  id,
  field,
  align = "left",
}: {
  id: string;
  field: SettingFieldDef;
  align?: "left" | "right";
}) {
  const { openId, setOpenId } = useContext(InfoPopoverContext);
  const isOpen = openId === id;

  return (
    <span
      data-info-popover-root
      className={`relative inline-flex items-center align-middle ${isOpen ? "z-50" : ""}`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setOpenId(null);
        }
        e.stopPropagation();
      }}
    >
      <button
        type="button"
        aria-label={`About ${field.label}`}
        aria-expanded={isOpen}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpenId((prev) => (prev === id ? null : id));
        }}
        className={`settings-pressable w-[16px] h-[16px] rounded-full border inline-flex items-center justify-center font-serif italic font-bold text-[10px] leading-none select-none cursor-pointer shadow-[inset_0_1px_1.5px_rgba(15,23,42,0.11),0_1px_0_#FFFFFF] dark:shadow-[inset_0_1px_1.5px_rgba(0,0,0,0.45),0_1px_0_rgba(255,255,255,0.06)] ${
          isOpen
            ? "bg-[#E6EEFC] dark:bg-[#1F2B47] border-[#8CABEA] dark:border-[#4F86F7] text-[#2F65D9] dark:text-[#7AA4FF] scale-105"
            : "bg-[#EEF2F7] dark:bg-[#19191F] border-[#D3DCE8] dark:border-[#2C2C34] text-[#64748B] dark:text-zinc-400 hover:text-[#1E3A8A] dark:hover:text-[#7AA4FF] hover:border-[#B6C5DF] dark:hover:border-[#4B6184] hover:bg-[#E7EEF9] dark:hover:bg-[#1E2B42]"
        }`}
      >
        i
      </button>

      <div
        role="dialog"
        aria-label={field.label}
        aria-hidden={!isOpen}
        data-open={isOpen}
        style={{ transformOrigin: align === "right" ? "top right" : "top left" }}
        className={`settings-popover-shell absolute top-full mt-2 w-64 sm:w-72 rounded-xl border border-[#CFD8E6] dark:border-[#282830] bg-white dark:bg-[#141419] p-3.5 text-left z-50 shadow-[inset_0_1px_0_#FFFFFF,0_4px_0_#DCE3F0,0_18px_36px_-12px_rgba(15,23,42,0.22)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_4px_0_#050507,0_18px_36px_-12px_rgba(0,0,0,0.75)] normal-case tracking-normal font-normal ${
          align === "right" ? "right-0" : "left-0"
        }`}
      >
        <div className="flex items-start justify-between gap-2 mb-1.5">
          <p className="text-[13px] font-bold text-[#111827] dark:text-zinc-100 leading-snug">{field.label}</p>
          <code className="text-[10.5px] font-mono bg-[#F4F6FA] dark:bg-[#0D0D10] border border-[#E2E7F0] dark:border-[#25252C] rounded px-1.5 py-0.5 text-[#334155] dark:text-zinc-300 shrink-0">
            {field.key}
          </code>
        </div>
        <p className="text-[12px] text-[#334155] dark:text-zinc-300 leading-relaxed">{field.description}</p>
        <p className="mt-2 pt-2 border-t border-[#F0F3F8] dark:border-[#212127] text-[12px] text-[#64748B] dark:text-zinc-400 leading-relaxed">
          <strong className="font-semibold text-[#111827] dark:text-zinc-100">Impact:</strong> {field.impactNote}
        </p>
        <div className="mt-2.5 rounded-lg border border-[#EAEFF6] dark:border-[#232329] bg-[#FAFBFD] dark:bg-[#0E0E12] px-2.5 py-1.5 space-y-1 text-[11px] tnum">
          {field.type !== "secret" && field.key !== "X_ACCOUNTS" && (
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#64748B] dark:text-zinc-400">Default</span>
              <span className="font-semibold text-[#111827] dark:text-zinc-100">
                {String(field.defaultValue)}
                {field.unit ? ` ${field.unit}` : ""}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#64748B] dark:text-zinc-400">Restart</span>
            <span className="text-[#111827] dark:text-zinc-200 font-medium text-right">{field.restartServices.join(", ")}</span>
          </div>
        </div>
      </div>
    </span>
  );
}

export default function SettingsPage() {
  const [payload, setPayload] = useState<SettingsPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cloudProtected, setCloudProtected] = useState<boolean>(false);

  const [draftValues, setDraftValues] = useState<Record<string, string | number | boolean>>({});
  const [dirtySecretDrafts, setDirtySecretDrafts] = useState<Record<string, string>>({});

  const [activeTab, setActiveTab] = useState<SettingsTabId>("keys");
  const [renderedTab, setRenderedTab] = useState<SettingsTabId>("keys");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [filterMode, setFilterMode] = useState<"all" | "missing" | "modified">("all");
  const [renderedFilterMode, setRenderedFilterMode] = useState<"all" | "missing" | "modified">("all");
  const [viewPhase, setViewPhase] = useState<"idle" | "exiting">("idle");
  const viewSwitchTimerRef = useRef<number | null>(null);

  const [openInfoId, setOpenInfoId] = useState<string | null>(null);
  const [notifOpen, setNotifOpen] = useState<boolean>(false);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [activeDragKey, setActiveDragKey] = useState<string | null>(null);
  const [hoveredPresetId, setHoveredPresetId] = useState<string | null>(null);

  const [tweakUnlocked, setTweakUnlocked] = useState<boolean>(false);
  const [warnOpen, setWarnOpen] = useState<boolean>(false);
  const [warnTriggerLabel, setWarnTriggerLabel] = useState<string>("");
  const warnDialogRef = useRef<HTMLDialogElement | null>(null);
  const pendingActionRef = useRef<(() => void) | null>(null);
  const supportsDisplayTransitionRef = useRef<boolean | undefined>(undefined);

  const tabsContainerRef = useRef<HTMLDivElement | null>(null);
  const presetContainerRef = useRef<HTMLDivElement | null>(null);

  const [saving, setSaving] = useState<boolean>(false);
  const [restarting, setRestarting] = useState<boolean>(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [statusBanner, setStatusBanner] = useState<{
    kind: "success" | "warning" | "error";
    title: string;
    detail?: string;
  } | null>(null);
  const lastBannerRef = useRef<{
    kind: "success" | "warning" | "error";
    title: string;
    detail?: string;
  } | null>(null);
  if (statusBanner) lastBannerRef.current = statusBanner;

  const lastDockRef = useRef<{ count: number; keys: string[]; services: ServiceUnit[] }>({
    count: 0,
    keys: [],
    services: [],
  });
  const lastNavSaveCountRef = useRef<number>(0);

  const switchView = useCallback(
    (nextTab: SettingsTabId, nextFilter: "all" | "missing" | "modified") => {
      setActiveTab(nextTab);
      setFilterMode(nextFilter);

      if (viewSwitchTimerRef.current !== null) {
        window.clearTimeout(viewSwitchTimerRef.current);
        viewSwitchTimerRef.current = null;
      }

      const reducedMotion = Boolean(
        typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
      );
      if (reducedMotion || (nextTab === renderedTab && nextFilter === renderedFilterMode)) {
        setRenderedTab(nextTab);
        setRenderedFilterMode(nextFilter);
        setViewPhase("idle");
        return;
      }

      setViewPhase("exiting");
      viewSwitchTimerRef.current = window.setTimeout(() => {
        viewSwitchTimerRef.current = null;
        setRenderedTab(nextTab);
        setRenderedFilterMode(nextFilter);
        setViewPhase("idle");
      }, 145);
    },
    [renderedTab, renderedFilterMode]
  );

  useEffect(() => {
    return () => {
      if (viewSwitchTimerRef.current !== null) {
        window.clearTimeout(viewSwitchTimerRef.current);
      }
    };
  }, []);

  // Dismiss any open SettingInfo or Notifications popover on outside click or Escape
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest?.("[data-info-popover-root]")) {
        setOpenInfoId(null);
      }
      if (!target?.closest?.("[data-notif-popover-root]")) {
        setNotifOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenInfoId(null);
        setNotifOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setCloudProtected(false);
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      const data = await res.json();
      if (res.status === 403 || data?.cloudProtected) {
        setCloudProtected(true);
        setPayload(null);
        return;
      }
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setPayload(data);
      setDraftValues(data.values || {});
      setDirtySecretDrafts({});
      setFieldErrors({});
    } catch (err: any) {
      setLoadError(err?.message || "Failed to load runtime settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  // Reliable top-layer exit detection & graceful close for Firefox/Safari alongside Chrome native allow-discrete
  const closeDialogAnimated = useCallback(async (dlg: HTMLDialogElement | null) => {
    if (!dlg || !dlg.open) return;

    const canTransitionDisplay = (): boolean => {
      if (supportsDisplayTransitionRef.current !== undefined) {
        return supportsDisplayTransitionRef.current;
      }
      if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
        supportsDisplayTransitionRef.current = false;
        return false;
      }
      const probe = document.createElement("div");
      probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
      document.body.appendChild(probe);
      getComputedStyle(probe).display;
      probe.style.display = "none";
      const result = getComputedStyle(probe).display === "block";
      probe.remove();
      supportsDisplayTransitionRef.current = result;
      return result;
    };

    const supportsNativeTopLayerExit = Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
    if (!supportsNativeTopLayerExit) {
      dlg.setAttribute("data-closing", "");
      const animations = dlg.getAnimations?.({ subtree: true }) ?? [];
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 320)),
        ]);
      }
      if (!dlg.hasAttribute("data-closing")) return;
      dlg.removeAttribute("data-closing");
    }

    if (dlg.open) dlg.close();
  }, []);

  // Native <dialog> modal sync
  useEffect(() => {
    const dlg = warnDialogRef.current;
    if (!dlg) return;
    if (warnOpen && !dlg.open) {
      dlg.removeAttribute("data-closing");
      dlg.showModal();
    } else if (!warnOpen && dlg.open) {
      void closeDialogAnimated(dlg);
    }
  }, [warnOpen, closeDialogAnimated]);

  const handleDialogClose = useCallback(() => {
    const dlg = warnDialogRef.current;
    if (dlg) dlg.returnValue = "";
    setWarnOpen(false);
    pendingActionRef.current = null;
  }, []);

  const confirmUnlockAndProceed = useCallback(() => {
    setTweakUnlocked(true);
    const fn = pendingActionRef.current;
    pendingActionRef.current = null;
    setWarnOpen(false);
    const dlg = warnDialogRef.current;
    if (dlg) dlg.returnValue = "unlock";
    if (fn) queueMicrotask(fn);
  }, []);

  const guardFirstTweak = useCallback(
    (label: string, action: () => void) => {
      if (tweakUnlocked) {
        action();
        return;
      }
      pendingActionRef.current = action;
      setWarnTriggerLabel(label);
      setWarnOpen(true);
    },
    [tweakUnlocked]
  );

  const changedValueKeys = useMemo(() => {
    if (!payload) return [] as string[];
    const changed: string[] = [];
    for (const f of SETTINGS_FIELDS) {
      if (f.type === "secret" || f.key === "X_ACCOUNTS") {
        if (Object.prototype.hasOwnProperty.call(dirtySecretDrafts, f.key)) {
          changed.push(f.key);
        }
      } else if (draftValues[f.key] !== payload.values[f.key]) {
        changed.push(f.key);
      }
    }
    return changed;
  }, [payload, draftValues, dirtySecretDrafts]);

  const pendingRestartServices = useMemo(() => {
    const set = new Set<ServiceUnit>();
    for (const k of changedValueKeys) {
      const def = FIELD_MAP.get(k);
      if (def) for (const s of def.restartServices) set.add(s);
    }
    return Array.from(set);
  }, [changedValueKeys]);

  const activePresetId = useMemo(() => {
    for (const preset of BUDGET_PRESETS) {
      if (Object.entries(preset.overrides).every(([k, v]) => draftValues[k] === v)) {
        return preset.id;
      }
    }
    return "custom";
  }, [draftValues]);

  // Dynamic Signal Wave morphing based on hovered/active spend profile
  const activeWaveProfile = hoveredPresetId || activePresetId;
  const wavePaths = useMemo(() => {
    const contour = WAVE_CONTOURS[activeWaveProfile] || WAVE_CONTOURS.custom;
    return {
      primaryD: seamlessWavePath(contour.primary),
      harmonicD: seamlessWavePath(contour.harmonic),
      bottomPrimaryD: seamlessWavePath(BOTTOM_WAVE_PRIMARY),
      bottomAltD: seamlessWavePath(BOTTOM_WAVE_ALT),
    };
  }, [activeWaveProfile]);

  // Live Pipeline Intensity Meter computed from draftValues (smoothly animates on slider/preset changes)
  const pipelineMeters = useMemo(() => {
    const interval = Number(draftValues.TREND_REFRESH_INTERVAL ?? 540);
    const trendsLimit = Number(draftValues.TOP_TREND_LIMIT ?? 15);
    const postsPerTrend = Number(draftValues.POSTS_PER_TREND ?? 20);
    const xTopCap = Number(draftValues.X_TOP_TRENDS_LIMIT ?? 5);
    const xCacheTtl = Number(draftValues.X_TREND_CACHE_TTL_S ?? 1800);
    const sentConc = Number(draftValues.SENTIMENT_CONCURRENCY ?? 6);
    const narrativeFallback = Boolean(draftValues.NARRATIVE_FALLBACK_ENABLED ?? true);
    const cibDensity = Number(draftValues.CIB_DENSITY_THRESHOLD ?? 0.75);
    const narMatch = Number(draftValues.NARRATIVE_MATCH_THRESHOLD ?? 0.72);
    const minPosts = Number(draftValues.MIN_POSTS_FOR_TREND ?? 2);

    const xActiveShare =
      (xTopCap === 0 ? 1 : Math.min(1, xTopCap / Math.max(1, trendsLimit))) * (xCacheTtl === 0 ? 1 : 0.45);
    const cadencePct = clampPct(((900 - Math.min(900, Math.max(90, interval))) / 810) * 88 + 12);
    const spendRaw =
      (trendsLimit / 35) * 24 +
      (postsPerTrend / 80) * 24 * (0.4 + 0.6 * xActiveShare) +
      (sentConc / 22) * 26 +
      xActiveShare * 14 +
      (narrativeFallback ? 12 : 0);
    const sensitivityRaw =
      ((1 - Math.min(0.99, Math.max(0.1, cibDensity))) / 0.89) * 45 +
      ((1 - Math.min(0.95, Math.max(0.45, narMatch))) / 0.5) * 35 +
      ((25 - Math.min(25, Math.max(1, minPosts))) / 24) * 20;

    return [
      { id: "cadence", label: "Cadence Speed", pct: cadencePct, barColor: "bg-[#2F65D9]" },
      { id: "spend", label: "API / Quota Load", pct: clampPct(spendRaw), barColor: "bg-[#0EA5E9]" },
      { id: "sensitivity", label: "Detection Sensitivity", pct: clampPct(sensitivityRaw), barColor: "bg-[#10B981]" },
    ];
  }, [draftValues]);

  const secretSetCount = useMemo(() => {
    if (!payload?.secrets) return { set: 0, total: 0 };
    const entries = Object.values(payload.secrets);
    return { set: entries.filter((s) => s.isSet).length, total: entries.length };
  }, [payload]);

  const tabIndicator = useSliderIndicator(tabsContainerRef, activeTab, String(changedValueKeys.length));
  const presetIndicator = useSliderIndicator(presetContainerRef, activePresetId);

  const updateValue = useCallback(
    (field: SettingFieldDef, nextVal: string | number | boolean) => {
      guardFirstTweak(field.label, () => {
        setDraftValues((prev) => ({ ...prev, [field.key]: nextVal }));
        setFieldErrors((prev) => {
          if (!prev[field.key]) return prev;
          const next = { ...prev };
          delete next[field.key];
          return next;
        });
      });
    },
    [guardFirstTweak]
  );

  const updateSecretDraft = useCallback(
    (field: SettingFieldDef, nextVal: string) => {
      guardFirstTweak(field.label, () => {
        setDirtySecretDrafts((prev) => ({ ...prev, [field.key]: nextVal }));
      });
    },
    [guardFirstTweak]
  );

  const discardSecretDraft = useCallback((key: string) => {
    setDirtySecretDrafts((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, key)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const applyBudgetPreset = useCallback(
    (preset: BudgetPreset) => {
      guardFirstTweak(`${preset.name} profile`, () => {
        setDraftValues((prev) => ({ ...prev, ...preset.overrides }));
        setFieldErrors({});
        setStatusBanner({
          kind: "warning",
          title: `Staged "${preset.name}" profile (${preset.costHint})`,
          detail: "Click Save Changes to write these updates to .env.",
        });
      });
    },
    [guardFirstTweak]
  );

  const isXThrottled = useMemo(() => {
    const mode = String(draftValues.TREND_DISCOVERY_MODE ?? "cookie_free");
    const topCap = Number(draftValues.X_TOP_TRENDS_LIMIT ?? 5);
    const cacheTtl = Number(draftValues.X_TREND_CACHE_TTL_S ?? 1800);
    const authorLimit = Number(draftValues.AUTHOR_LOOKUP_LIMIT ?? 0);
    return mode === "cookie_free" || topCap > 0 || cacheTtl > 0 || authorLimit === 0;
  }, [draftValues]);

  const toggleXThrottleMode = useCallback(
    (restorePeakX: boolean) => {
      guardFirstTweak(restorePeakX ? "Restore Peak X mode" : "Enable X-Safe throttles", () => {
        setDraftValues((prev) => ({
          ...prev,
          ...(restorePeakX
            ? {
                TREND_DISCOVERY_MODE: "auto",
                X_TOP_TRENDS_LIMIT: 0,
                X_TREND_CACHE_TTL_S: 0,
                AUTHOR_LOOKUP_LIMIT: 5,
              }
            : {
                TREND_DISCOVERY_MODE: "cookie_free",
                X_TOP_TRENDS_LIMIT: 5,
                X_TREND_CACHE_TTL_S: 1800,
                AUTHOR_LOOKUP_LIMIT: 0,
              }),
        }));
        setFieldErrors({});
        setStatusBanner({
          kind: "warning",
          title: restorePeakX
            ? "Staged Peak X mode (discovery=auto, top-N cap=0, cache=0s, author lookups=5)"
            : "Staged X-Safe throttles (cookie-free discovery, top-5 cap, 30-min cache, 0 author lookups)",
          detail: "Click Save Changes to apply and reload Scraper services.",
        });
      });
    },
    [guardFirstTweak]
  );

  const resetFieldToDefault = useCallback(
    (field: SettingFieldDef) => {
      guardFirstTweak(`Reset ${field.label}`, () => {
        setDraftValues((prev) => ({ ...prev, [field.key]: field.defaultValue }));
      });
    },
    [guardFirstTweak]
  );

  const validateSingleField = useCallback((field: SettingFieldDef, rawVal: unknown): string | null => {
    if (field.type !== "number") return null;
    const num = Number(rawVal);
    if (!Number.isFinite(num)) return "Enter a valid number.";
    if (field.min !== undefined && num < field.min) return `Min ${field.min}`;
    if (field.max !== undefined && num > field.max) return `Max ${field.max}`;
    return null;
  }, []);

  const discardAllChanges = useCallback(() => {
    if (!payload) return;
    setDraftValues(payload.values || {});
    setDirtySecretDrafts({});
    setExpandedKeys({});
    setFieldErrors({});
    setStatusBanner(null);
  }, [payload]);

  const handleSaveSubmit = useCallback(
    async (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (!payload || changedValueKeys.length === 0) return;

      const errors: Record<string, string> = {};
      for (const key of changedValueKeys) {
        const def = FIELD_MAP.get(key);
        if (!def) continue;
        const msg = validateSingleField(def, draftValues[key]);
        if (msg) errors[key] = msg;
      }

      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
        const firstBadKey = Object.keys(errors)[0];
        document.getElementById(`setting-${firstBadKey}`)?.focus();
        setStatusBanner({
          kind: "error",
          title: "Fix invalid inputs before saving",
          detail: errors[firstBadKey],
        });
        return;
      }

      setSaving(true);
      setStatusBanner(null);
      try {
        const valuesPatch: Record<string, unknown> = {};
        const secretPatch: Record<string, string | null> = {};

        for (const key of changedValueKeys) {
          const def = FIELD_MAP.get(key);
          if (!def) continue;
          if (def.type === "secret" || def.key === "X_ACCOUNTS") {
            secretPatch[key] = dirtySecretDrafts[key] ?? "";
          } else {
            valuesPatch[key] = draftValues[key];
          }
        }

        const res = await fetch("/api/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ values: valuesPatch, secretUpdates: secretPatch }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);

        if (data.snapshot) {
          setPayload(data.snapshot);
          setDraftValues(data.snapshot.values || {});
        }
        setDirtySecretDrafts({});
        setExpandedKeys({});

        const restartList: ServiceUnit[] = Array.isArray(data.restartRequired)
          ? data.restartRequired
          : [];
        setStatusBanner({
          kind: "success",
          title: `Saved ${data.updatedKeys?.length || 0} setting(s) to .env`,
          detail: restartList.length > 0 ? `Restart required: ${restartList.join(", ")}` : undefined,
        });
      } catch (err: any) {
        setStatusBanner({
          kind: "error",
          title: "Failed to save settings",
          detail: err?.message || "Unexpected error writing .env files",
        });
      } finally {
        setSaving(false);
      }
    },
    [payload, changedValueKeys, draftValues, dirtySecretDrafts, validateSingleField]
  );

  const handleRestartPipeline = useCallback(async () => {
    setRestarting(true);
    try {
      const res = await fetch("/api/settings/restart", { method: "POST" });
      const data = await res.json();
      setStatusBanner({
        kind: data?.ok ? "success" : "warning",
        title: data?.ok ? "Backend pipeline reloading" : "Manual restart needed",
        detail: data?.note || "Check launcher output.",
      });
      if (data?.ok) window.setTimeout(() => void loadSettings(), 3200);
    } catch (err: any) {
      setStatusBanner({
        kind: "error",
        title: "Reload failed",
        detail: err?.message || "Unknown error",
      });
    } finally {
      setRestarting(false);
    }
  }, [loadSettings]);

  const hasTwitterApiKey = useMemo(() => {
    if (!payload) return false;
    return Boolean(dirtySecretDrafts.TWITTERAPI_IO_KEY?.trim() || payload.secrets?.TWITTERAPI_IO_KEY?.isSet);
  }, [payload, dirtySecretDrafts.TWITTERAPI_IO_KEY]);

  const xProviderDraft = String(draftValues.X_PROVIDER ?? "auto");

  const isFieldMissing = useCallback(
    (field: SettingFieldDef): boolean => {
      if (!payload) return false;
      if (field.key === "X_AUTH_TOKEN" || field.key === "X_CT0" || field.key === "X_ACCOUNTS") {
        // Cookies are optional when TwitterAPI.io is selected or configured in auto mode
        if (xProviderDraft === "twitterapi_io" || (xProviderDraft === "auto" && hasTwitterApiKey)) {
          return false;
        }
      }
      if (field.key === "TWITTERAPI_IO_KEY" && xProviderDraft === "twikit") {
        return false;
      }
      if (field.type === "secret" || field.key === "X_ACCOUNTS") {
        const hasDraft = Boolean(dirtySecretDrafts[field.key]?.trim());
        return !payload.secrets?.[field.key]?.isSet && !hasDraft;
      }
      return String(draftValues[field.key] ?? "").trim() === "";
    },
    [payload, dirtySecretDrafts, draftValues, hasTwitterApiKey, xProviderDraft]
  );

  const missingActionFields = useMemo(
    () =>
      SETTINGS_FIELDS.filter(
        (f) => (f.setupImportance === "required" || f.setupImportance === "recommended") && isFieldMissing(f)
      ),
    [isFieldMissing]
  );

  const coreSetupStats = useMemo(() => {
    const reqFields = SETTINGS_FIELDS.filter((f) => f.setupImportance === "required");
    const recFields = SETTINGS_FIELDS.filter((f) => f.setupImportance === "recommended");
    const reqDone = reqFields.filter((f) => !isFieldMissing(f)).length;
    const recDone = recFields.filter((f) => !isFieldMissing(f)).length;
    return {
      reqDone,
      reqTotal: reqFields.length,
      recDone,
      recTotal: recFields.length,
      pct: Math.round(((reqDone + recDone) / Math.max(1, reqFields.length + recFields.length)) * 100),
    };
  }, [isFieldMissing]);

  const xPool = payload?.xPool;
  const isTwitterApiActive = xPool?.activeProvider === "twitterapi_io";
  const xLockedOrDown = Boolean(
    xPool &&
      (!xPool.reachable ||
        (isTwitterApiActive
          ? (xPool.twitterApiHealthy || 0) === 0
          : xPool.healthy === 0 || xPool.suspended > 0))
  );

  interface SetupNotificationItem {
    id: string;
    severity: "critical" | "warning" | "info";
    badge: string;
    title: string;
    detail: string;
    targetKey?: string;
  }

  const setupNotifications = useMemo<SetupNotificationItem[]>(() => {
    const items: SetupNotificationItem[] = [];
    if (cloudProtected) return items;

    if (xPool && !xPool.reachable) {
      items.push({
        id: "live-scraper-offline",
        severity: "critical",
        badge: "Service",
        title: "Scraper API is offline",
        detail: "Start your backend stack or click Restart Workers once credentials are configured.",
        targetKey: isTwitterApiActive ? "TWITTERAPI_IO_KEY" : "X_AUTH_TOKEN",
      });
    } else if (xPool && isTwitterApiActive && (xPool.twitterApiHealthy || 0) === 0) {
      items.push({
        id: "live-x-auth",
        severity: "critical",
        badge: "Action Needed",
        title: (xPool.twitterApiTotal || 0) === 0 ? "Set TwitterAPI.io Key" : "TwitterAPI.io keys exhausted",
        detail:
          xPool.apiSlots?.find((s) => s.reason)?.reason ||
          "Paste one or more active TwitterAPI.io keys to fetch X tweets without X cookies.",
        targetKey: "TWITTERAPI_IO_KEY",
      });
    } else if (xPool && !isTwitterApiActive && (xPool.suspended > 0 || xPool.healthy === 0)) {
      items.push({
        id: "live-x-auth",
        severity: "critical",
        badge: "Action Needed",
        title: "X Auth Pool needs fresh cookies or TwitterAPI.io key",
        detail: summarizeXReason(xPool.slots.find((s) => s.reason)?.reason),
        targetKey: "TWITTERAPI_IO_KEY",
      });
    }

    if (changedValueKeys.length > 0) {
      items.push({
        id: "pending-save",
        severity: "info",
        badge: "Unsaved",
        title: `${changedValueKeys.length} pending edit${changedValueKeys.length === 1 ? "" : "s"}`,
        detail: `Save Changes and restart: ${pendingRestartServices.join(", ")}`,
      });
    }

    for (const f of SETTINGS_FIELDS) {
      if (!isFieldMissing(f)) continue;
      if (f.setupImportance === "required") {
        items.push({
          id: `missing-${f.key}`,
          severity: "critical",
          badge: "Required",
          title: `Set ${f.label}`,
          detail: f.impactNote,
          targetKey: f.key,
        });
      } else if (f.setupImportance === "recommended") {
        items.push({
          id: `missing-${f.key}`,
          severity: "warning",
          badge: "Recommended",
          title: `Add ${f.label}`,
          detail: f.impactNote,
          targetKey: f.key,
        });
      }
    }

    return items;
  }, [cloudProtected, xPool, isTwitterApiActive, changedValueKeys.length, pendingRestartServices, isFieldMissing]);

  const criticalNotifCount = useMemo(
    () => setupNotifications.filter((n) => n.severity === "critical").length,
    [setupNotifications]
  );

  const focusSettingKey = useCallback(
    (key: string) => {
      const def = FIELD_MAP.get(key);
      if (!def) return;
      const ownerTab = VIEW_TABS.find((t) => t.id !== "all" && t.sections.includes(def.section));
      const targetTab = ownerTab ? ownerTab.id : activeTab;
      switchView(targetTab, "all");
      setCollapsedSections((prev) => (prev[def.section] ? { ...prev, [def.section]: false } : prev));
      setExpandedKeys((prev) => ({ ...prev, [key]: true }));
      setSearchQuery("");
      setNotifOpen(false);
      setHighlightedKey(key);

      window.setTimeout(() => {
        const el = document.getElementById(`setting-${key}`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          if (el instanceof HTMLElement) el.focus({ preventScroll: true });
        }
      }, 220);
      window.setTimeout(() => {
        setHighlightedKey((cur) => (cur === key ? null : cur));
      }, 2400);
    },
    [activeTab, switchView]
  );

  const toggleSectionCollapse = useCallback((secId: string) => {
    setCollapsedSections((prev) => ({ ...prev, [secId]: !prev[secId] }));
  }, []);

  const openFieldEditor = useCallback((fieldKey: string, focusInput = false) => {
    setExpandedKeys((prev) => ({ ...prev, [fieldKey]: true }));
    if (focusInput) {
      window.setTimeout(() => {
        const el = document.getElementById(`setting-${fieldKey}`);
        if (el instanceof HTMLElement) el.focus({ preventScroll: true });
      }, 110);
    }
  }, []);

  const closeFieldEditor = useCallback((fieldKey: string) => {
    setExpandedKeys((prev) => {
      if (!prev[fieldKey]) return prev;
      const next = { ...prev };
      delete next[fieldKey];
      return next;
    });
  }, []);

  const toggleSectionAllInputs = useCallback((fieldKeys: string[], expandAll: boolean) => {
    setExpandedKeys((prev) => {
      const next = { ...prev };
      for (const k of fieldKeys) {
        if (expandAll) next[k] = true;
        else delete next[k];
      }
      return next;
    });
  }, []);

  const stepNumberValue = useCallback(
    (field: SettingFieldDef, deltaDir: -1 | 1) => {
      const current = Number(draftValues[field.key] ?? field.defaultValue);
      const step = field.step ?? 1;
      const rawNext = current + deltaDir * step;
      const decimals = step < 1 ? 2 : 0;
      const rounded = Number(rawNext.toFixed(decimals));
      const bounded = Math.max(
        field.min ?? -Infinity,
        Math.min(field.max ?? Infinity, rounded)
      );
      updateValue(field, bounded);
    },
    [draftValues, updateValue]
  );

  const tabMeta = VIEW_TABS.find((t) => t.id === renderedTab) || VIEW_TABS[0];

  const visibleSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const changedSet = new Set(changedValueKeys);
    const missingSet = new Set(missingActionFields.map((f) => f.key));
    const allowed = q || renderedFilterMode !== "all" ? VIEW_TABS[4].sections : tabMeta.sections;

    return SETTINGS_SECTIONS.filter((sec) => allowed.includes(sec.id))
      .map((sec) => {
        const fields = SETTINGS_FIELDS.filter((f) => {
          if (f.section !== sec.id) return false;
          if (renderedFilterMode === "modified" && !changedSet.has(f.key)) return false;
          if (renderedFilterMode === "missing" && !missingSet.has(f.key)) return false;
          if (!q) return true;
          return (
            f.key.toLowerCase().includes(q) ||
            f.label.toLowerCase().includes(q) ||
            f.description.toLowerCase().includes(q)
          );
        });
        return { ...sec, fields };
      })
      .filter((sec) => sec.fields.length > 0);
  }, [tabMeta, searchQuery, renderedFilterMode, changedValueKeys, missingActionFields]);

  if (changedValueKeys.length > 0) {
    lastNavSaveCountRef.current = changedValueKeys.length;
    lastDockRef.current = {
      count: changedValueKeys.length,
      keys: changedValueKeys,
      services: pendingRestartServices,
    };
  }

  const readinessRadius = 15;
  const readinessCircumference = 2 * Math.PI * readinessRadius;
  const readinessOffset =
    readinessCircumference * (1 - Math.max(0, Math.min(100, coreSetupStats.pct)) / 100);

  return (
    <InfoPopoverContext.Provider value={{ openId: openInfoId, setOpenId: setOpenInfoId }}>
      <div className="research-desk-bg trends-table-surface min-h-screen flex flex-col overflow-x-clip">
        <NavBar
          variant="research"
          surface="paper"
          activeTab="Settings"
          rightSlot={
            <div className="flex items-center gap-2">
              <div className="settings-chip-presence" data-present={changedValueKeys.length > 0}>
                <button
                  type="submit"
                  form="settings-config-form"
                  tabIndex={changedValueKeys.length > 0 ? 0 : -1}
                  disabled={saving || !payload?.isLocalWorkspace}
                  className="settings-pressable inline-flex items-center gap-1.5 rounded-xl bg-[#2F65D9] hover:bg-[#2453BA] disabled:opacity-50 px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-sm whitespace-nowrap cursor-pointer"
                >
                  {saving ? "Saving..." : `Save (${changedValueKeys.length > 0 ? changedValueKeys.length : lastNavSaveCountRef.current})`}
                </button>
              </div>

              {/* Setup Notifications Bell & Animated Checklist Dropdown */}
              {!cloudProtected && (
                <div data-notif-popover-root className="relative">
                  <button
                    type="button"
                    aria-label="Setup checklist & action notifications"
                    aria-expanded={notifOpen}
                    aria-controls="setup-notifications-menu"
                    onClick={() => setNotifOpen((o) => !o)}
                    className={`settings-pressable relative inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[12px] font-semibold cursor-pointer ${
                      notifOpen
                        ? "bg-[#EEF3FD] dark:bg-[#1B253B] border-[#9BB5E8] dark:border-[#4167B0] text-[#1D4ED8] dark:text-[#7AA4FF]"
                        : criticalNotifCount > 0
                        ? "bg-[#FFF8F8] dark:bg-rose-950/45 border-[#F3C6C6] dark:border-rose-500/40 text-[#991B1B] dark:text-rose-200 hover:border-[#E5A4A4] dark:hover:border-rose-400/60"
                        : "bg-white dark:bg-[#16161B] border-[#DCE2EC] dark:border-[#27272E] text-[#1E293B] dark:text-zinc-200 hover:border-[#BFD0E6] dark:hover:border-[#363641]"
                    }`}
                  >
                    <span className="relative inline-flex items-center justify-center">
                      {criticalNotifCount > 0 && (
                        <span
                          aria-hidden="true"
                          className="settings-bell-beacon absolute inset-0 rounded-full bg-[#C0362C]/35"
                        />
                      )}
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.1"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className="relative"
                      >
                        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                      </svg>
                    </span>
                    <span className="hidden sm:inline">Setup</span>
                    <span
                      className={`tnum inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-bold ${
                        criticalNotifCount > 0
                          ? "bg-[#C0362C] text-white"
                          : setupNotifications.length > 0
                          ? "bg-[#D97706] text-white"
                          : "bg-[#18794E] text-white"
                      }`}
                    >
                      {setupNotifications.length > 0 ? setupNotifications.length : "✓"}
                    </span>
                  </button>

                  <div
                    id="setup-notifications-menu"
                    role="region"
                    aria-label="Configuration checklist"
                    aria-hidden={!notifOpen}
                    data-open={notifOpen}
                    style={{ transformOrigin: "top right" }}
                    className="settings-popover-shell absolute right-0 mt-2.5 w-[320px] sm:w-[392px] rounded-2xl border border-[#CFD8E6] dark:border-[#282830] bg-white/98 dark:bg-[#121216]/98 backdrop-blur-md shadow-[inset_0_1px_0_#FFFFFF,0_4px_0_#DCE3F0,0_24px_48px_-14px_rgba(15,23,42,0.24)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_4px_0_#050507,0_24px_48px_-14px_rgba(0,0,0,0.75)] z-50 overflow-hidden"
                  >
                    <div className="px-4 py-3.5 border-b border-[#EEF2F7] dark:border-[#212127] bg-[#FAFBFD] dark:bg-[#0E0E12]">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[13px] font-bold text-[#0F172A] dark:text-zinc-100">Setup &amp; Action Checklist</p>
                        <span className="tnum text-[11px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF]">
                          {coreSetupStats.reqDone}/{coreSetupStats.reqTotal} core · {coreSetupStats.recDone}/
                          {coreSetupStats.recTotal} rec
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 w-full rounded-full bg-[#E6ECF5] dark:bg-[#1D1D25] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#2F65D9] dark:bg-[#4F86F7] transition-transform duration-300 origin-left"
                          style={{ transform: `scaleX(${coreSetupStats.pct / 100})` }}
                        />
                      </div>
                    </div>

                    <div className="max-h-[340px] overflow-y-auto divide-y divide-[#F1F5F9] dark:divide-[#202027]">
                      {setupNotifications.length === 0 ? (
                        <div className="px-4 py-6 text-center">
                          <p className="text-[13px] font-bold text-[#18794E] dark:text-emerald-400">
                            All required &amp; recommended settings configured
                          </p>
                          <p className="text-[12px] text-[#64748B] dark:text-zinc-400 mt-1">
                            X pool is healthy and your core database, Redis, and LLM keys are set.
                          </p>
                        </div>
                      ) : (
                        setupNotifications.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            tabIndex={notifOpen ? 0 : -1}
                            onClick={() => {
                              if (item.targetKey) {
                                focusSettingKey(item.targetKey);
                              } else {
                                setNotifOpen(false);
                              }
                            }}
                            className="group w-full text-left px-4 py-3 hover:bg-[#F5F8FE] dark:hover:bg-[#182236] transition-colors flex items-start gap-3 cursor-pointer"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-[13px] font-semibold text-[#0F172A] dark:text-zinc-100 truncate">{item.title}</p>
                                <span
                                  className={`text-[10.5px] font-bold uppercase tracking-[0.06em] px-1.5 py-0.5 rounded shrink-0 ${
                                    item.severity === "critical"
                                      ? "bg-[#FEF2F2] dark:bg-rose-950/60 text-[#B91C1C] dark:text-rose-300"
                                      : item.severity === "warning"
                                      ? "bg-[#FFFBEB] dark:bg-amber-950/60 text-[#B45309] dark:text-amber-300"
                                      : "bg-[#EFF6FF] dark:bg-blue-950/60 text-[#1D4ED8] dark:text-blue-300"
                                  }`}
                                >
                                  {item.badge}
                                </span>
                              </div>
                              <p className="text-[12px] text-[#64748B] dark:text-zinc-400 mt-0.5 leading-snug">{item.detail}</p>
                            </div>
                            {item.targetKey && (
                              <span
                                aria-hidden="true"
                                className="text-[12px] font-bold text-[#2F65D9] dark:text-[#7AA4FF] opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-150 self-center"
                              >
                                →
                              </span>
                            )}
                          </button>
                        ))
                      )}
                    </div>

                    <div className="px-4 py-2.5 border-t border-[#EEF2F7] dark:border-[#212127] bg-[#FAFBFD] dark:bg-[#0E0E12] flex items-center justify-between gap-2 text-[12px]">
                      <button
                        type="button"
                        tabIndex={notifOpen ? 0 : -1}
                        onClick={() => {
                          switchView(activeTab, "missing");
                          setSearchQuery("");
                          setNotifOpen(false);
                        }}
                        className="font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:underline cursor-pointer"
                      >
                        Show Missing Only ({missingActionFields.length})
                      </button>
                      <button
                        type="button"
                        tabIndex={notifOpen ? 0 : -1}
                        onClick={() => focusSettingKey("X_AUTH_TOKEN")}
                        className="font-semibold text-[#475569] dark:text-zinc-300 hover:text-[#0F172A] dark:hover:text-white cursor-pointer"
                      >
                        Rotate X Cookies →
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <span
                className={`hidden sm:inline-flex items-center gap-1.5 rounded-xl border px-3 py-1 text-[12px] font-semibold transition-colors duration-200 ${
                  tweakUnlocked
                    ? "bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-500/40 text-amber-800 dark:text-amber-300"
                    : "bg-[#F4F5F7] dark:bg-[#16161B] border-[#DCE2EC] dark:border-[#27272E] text-[#475569] dark:text-zinc-300"
                }`}
              >
                {tweakUnlocked ? "Unlocked" : "Guarded"}
              </span>
              <button
                type="button"
                onClick={() => void loadSettings()}
                disabled={loading}
                className="settings-pressable inline-flex items-center gap-1.5 rounded-xl border border-[#DCE2EC] dark:border-[#27272E] bg-white dark:bg-[#16161B] hover:bg-[#F8FAFC] dark:hover:bg-[#1C273D] px-3 py-1.5 text-[12px] font-semibold text-[#1E293B] dark:text-zinc-200 shadow-2xs cursor-pointer"
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className={loading ? "animate-spin text-[#2F65D9]" : "text-[#64748B]"}
                >
                  <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                  <path d="M21 3v5h-5" />
                </svg>
                <span>{loading ? "Syncing..." : "Refresh"}</span>
              </button>
            </div>
          }
        />

        {/* Cursor-Reactive Dotted Studio Backdrop */}
        <div className="no-print">
          <InteractiveDotGrid />
        </div>

        {/* Seamless Multi-Layer Animated Signal Waves (matching Trends & Desk) */}
        <div
          aria-hidden="true"
          className="trends-animated-wave pointer-events-none select-none fixed inset-0 z-0 overflow-hidden no-print"
        >
          {/* Ambient studio sky radial glows */}
          <div
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(72% 54% at 20% 8%, rgba(47,101,217,0.06), transparent 72%), radial-gradient(58% 48% at 86% 12%, rgba(99,145,244,0.07), transparent 74%)",
            }}
          />

          {/* Upper sweeping signal wave (profile-reactive contour + tracer light pulse) */}
          <div
            className="absolute inset-x-0 top-[56px] sm:top-[64px] h-[250px] sm:h-[290px] overflow-hidden"
            style={{
              maskImage: "linear-gradient(to bottom, transparent 0%, black 18%, black 72%, transparent 100%)",
              WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 18%, black 72%, transparent 100%)",
            }}
          >
            <div className="wave-flow-secondary w-[200%] h-full">
              <svg viewBox="0 0 2000 400" preserveAspectRatio="none" className="w-full h-full wave-harmonic">
                <defs>
                  <linearGradient id="settingsWaveHarmonicFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#2F65D9" stopOpacity="0.045" />
                    <stop offset="100%" stopColor="#2F65D9" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d={`${wavePaths.harmonicD} L2000,400 L0,400 Z`} fill="url(#settingsWaveHarmonicFill)" />
                <path
                  d={wavePaths.harmonicD}
                  fill="none"
                  stroke="#2F65D9"
                  strokeWidth="1.3"
                  strokeOpacity="0.16"
                  strokeDasharray="6 6"
                />
              </svg>
            </div>

            <div className="wave-flow-primary absolute inset-0 w-[200%] h-full">
              <svg id="wave" viewBox="0 0 2000 400" preserveAspectRatio="none" className="w-full h-full">
                <defs>
                  <linearGradient id="settingsWaveFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#2F65D9" stopOpacity="0.085" />
                    <stop offset="65%" stopColor="#2F65D9" stopOpacity="0.025" />
                    <stop offset="100%" stopColor="#2F65D9" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d={`${wavePaths.primaryD} L2000,400 L0,400 Z`} fill="url(#settingsWaveFill)" />
                <path d={wavePaths.primaryD} fill="none" stroke="#2F65D9" strokeWidth="1.8" strokeOpacity="0.25" />
                <path
                  d={wavePaths.primaryD}
                  fill="none"
                  stroke="#2F65D9"
                  strokeWidth="2.3"
                  strokeOpacity="0.45"
                  strokeLinecap="round"
                  className="wave-tracer"
                />
              </svg>
            </div>
          </div>

          {/* Subtle Lower Horizon Wave */}
          <div className="absolute inset-x-0 bottom-0 h-[19vh] min-h-[120px] overflow-hidden opacity-85">

            <div className="wave-flow-secondary w-[200%] h-full opacity-75">
              <svg viewBox="0 0 2000 400" preserveAspectRatio="none" className="w-full h-full">
                <path d={wavePaths.bottomAltD} fill="none" stroke="#2F65D9" strokeWidth="1.15" strokeOpacity="0.11" strokeDasharray="5 6" />
              </svg>
            </div>
            <div className="home-wave-slow absolute inset-0 w-[200%] h-full">
              <svg viewBox="0 0 2000 400" preserveAspectRatio="none" className="w-full h-full">
                <path d={`${wavePaths.bottomPrimaryD} L2000,400 L0,400 Z`} fill="#2F65D9" fillOpacity="0.03" />
                <path d={wavePaths.bottomPrimaryD} fill="none" stroke="#2F65D9" strokeWidth="1.5" strokeOpacity="0.18" />
                <path
                  d={wavePaths.bottomPrimaryD}
                  fill="none"
                  stroke="#2F65D9"
                  strokeWidth="2"
                  strokeOpacity="0.34"
                  strokeLinecap="round"
                  className="wave-tracer"
                />
              </svg>
            </div>
          </div>
        </div>

        <main className="relative flex-grow w-full">
          <div className="relative z-10 mx-auto w-full max-w-[1320px] px-5 sm:px-8 pt-7 pb-24 space-y-5">
            {/* Hero Row: Title + Compact Single-Row Telemetry Cluster, followed by Full-Width Sliding Tabs */}
            <section className="settings-stagger space-y-3.5 pb-1">
              <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
                <h1 className="font-bold text-[28px] sm:text-[32px] text-[#111827] dark:text-zinc-100 leading-[1.2] tracking-[-0.025em]">
                  Pipeline{" "}
                  <button
                    type="button"
                    onClick={() => void loadSettings()}
                    title="Reload runtime .env status"
                    className="settings-pressable inline-block bg-gradient-to-b from-white to-[#F4F7FC] dark:from-[#1A2133] dark:to-[#121A2B] border border-[#CFD8E6] dark:border-[#2F436E] hover:border-[#2F65D9] dark:hover:border-[#4F86F7] text-[#2F65D9] dark:text-[#7AA4FF] px-2.5 py-0.5 rounded-lg shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#DCE3F0] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2.5px_0_#050507] hover:-translate-y-0.5 cursor-pointer"
                  >
                    Settings
                  </button>{" "}
                  &amp; Spend Tuning
                </h1>

                {/* Compact Single-Row Right Telemetry Cards */}
                <div className="relative z-30 flex flex-wrap sm:flex-nowrap items-center gap-2.5 tnum shrink-0">
                  {!cloudProtected && (
                    <button
                      type="button"
                      onClick={() => setNotifOpen((o) => !o)}
                      className={`${TILE_3D} settings-tile-interactive settings-pressable px-3 py-2 flex items-center gap-2 text-left whitespace-nowrap cursor-pointer`}
                    >
                      <svg width="32" height="32" viewBox="0 0 38 38" className="-rotate-90 shrink-0" aria-hidden="true">
                        <circle cx="19" cy="19" r={readinessRadius} fill="none" stroke="var(--donut-track)" strokeWidth="3.5" />
                        <circle
                          cx="19"
                          cy="19"
                          r={readinessRadius}
                          fill="none"
                          stroke={coreSetupStats.reqDone < coreSetupStats.reqTotal ? "#D97706" : "#18794E"}
                          strokeWidth="3.5"
                          strokeLinecap="round"
                          strokeDasharray={readinessCircumference}
                          strokeDashoffset={readinessOffset}
                          style={{ transition: "stroke-dashoffset 520ms var(--ease-out), stroke 220ms ease" }}
                        />
                      </svg>
                      <div>
                        <p className="text-[10.5px] uppercase tracking-[0.06em] text-[#64748B] dark:text-zinc-400 font-bold">Readiness</p>
                        <p className="text-[13px] font-bold text-[#111827] dark:text-zinc-100 tnum">
                          {coreSetupStats.pct}%{" "}
                          <span className="text-[11px] font-medium text-[#64748B] dark:text-zinc-400">
                            ({coreSetupStats.reqDone}/{coreSetupStats.reqTotal})
                          </span>
                        </p>
                      </div>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => focusSettingKey(isTwitterApiActive ? "TWITTERAPI_IO_KEY" : "X_AUTH_TOKEN")}
                    className={`${TILE_3D} settings-tile-interactive settings-pressable px-3.5 py-2 flex items-center gap-2.5 text-left whitespace-nowrap cursor-pointer ${
                      xLockedOrDown ? "border-[#FECACA] dark:border-rose-500/45 bg-gradient-to-b from-[#FFFDFD] to-[#FFF6F6] dark:from-[#261419] dark:to-[#1C1015]" : ""
                    }`}
                  >
                    <span className="relative inline-flex items-center justify-center w-3 h-3 shrink-0" aria-hidden="true">
                      <span
                        className={`settings-bell-beacon absolute inset-0 rounded-full ${
                          xLockedOrDown ? "bg-[#C0362C]/40" : "bg-[#18794E]/30"
                        }`}
                      />
                      <span
                        className={`relative w-2.5 h-2.5 rounded-full ${
                          xLockedOrDown ? "bg-[#C0362C]" : "bg-[#18794E]"
                        }`}
                      />
                    </span>
                    <div>
                      <p className="text-[10.5px] uppercase tracking-[0.06em] text-[#64748B] dark:text-zinc-400 font-bold">
                        {isTwitterApiActive ? "X Provider · API" : "X Auth Pool"}
                      </p>
                      <p className={`text-[13px] font-bold tnum ${xLockedOrDown ? "text-[#B91C1C] dark:text-rose-300" : "text-[#111827] dark:text-zinc-100"}`}>
                        {!xPool?.reachable
                          ? "Offline"
                          : isTwitterApiActive
                          ? (xPool.twitterApiTotal || 0) === 0
                            ? "No API Key"
                            : (xPool.twitterApiHealthy || 0) === 0
                            ? `Exhausted (${xPool.twitterApiHealthy || 0}/${xPool.twitterApiTotal || 0})`
                            : `TwitterAPI.io (${xPool.twitterApiHealthy}/${xPool.twitterApiTotal})`
                          : xPool.suspended > 0
                          ? `Locked (${xPool.healthy}/${xPool.total})`
                          : xPool.healthy === 0
                          ? `Cooling (${xPool.healthy}/${xPool.total})`
                          : `Ready (${xPool.healthy}/${xPool.total})`}
                      </p>
                    </div>
                  </button>

                  <div className={`${TILE_3D} settings-tile-interactive px-3.5 py-2 flex items-center gap-3 text-[12px] whitespace-nowrap`}>
                    <div>
                      <p className="text-[10.5px] uppercase tracking-[0.06em] text-[#64748B] dark:text-zinc-400 font-bold">Secrets</p>
                      <p className="text-[13px] font-bold text-[#111827] dark:text-zinc-100 tnum">
                        {payload ? `${secretSetCount.set}/${secretSetCount.total} set` : "—"}
                      </p>
                    </div>
                    <div className="h-6 w-px bg-[#E5E9F2] dark:bg-[#212127]" />
                    <div>
                      <p className="text-[10.5px] uppercase tracking-[0.06em] text-[#64748B] dark:text-zinc-400 font-bold">Edited</p>
                      <p className={`text-[13px] font-bold tnum ${changedValueKeys.length > 0 ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-[#111827] dark:text-zinc-100"}`}>
                        {changedValueKeys.length}
                      </p>
                    </div>
                    {payload?.supervisorRunning && (
                      <>
                        <div className="h-6 w-px bg-[#E5E9F2] dark:bg-[#212127]" />
                        <button
                          type="button"
                          onClick={() => void handleRestartPipeline()}
                          disabled={restarting}
                          className="settings-pressable inline-flex items-center gap-1.5 rounded-lg bg-[#F2F6FC] dark:bg-[#1B253B] hover:bg-[#E5EEFB] dark:hover:bg-[#21355E] border border-[#BFD3F5] dark:border-[#3A5A9E] px-2.5 py-1.5 text-[12px] font-semibold text-[#1D4ED8] dark:text-[#7AA4FF] cursor-pointer"
                        >
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.3"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className={restarting ? "animate-spin" : ""}
                          >
                            <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                            <path d="M21 3v5h-5" />
                          </svg>
                          <span>{restarting ? "Reloading..." : "Restart Workers"}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Dedicated Full-Width Sliding Pill Category Tabs + Appearance Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                ref={tabsContainerRef}
                role="tablist"
                aria-label="Settings categories"
                className="relative inline-flex flex-wrap items-center bg-[#E9EEF6]/90 dark:bg-[#0D0D10]/90 backdrop-blur-xs border border-[#DCE2EC] dark:border-[#232329] rounded-xl p-1 text-[12px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)]"
              >
                {tabIndicator.ready && (
                  <span
                    aria-hidden="true"
                    style={{
                      width: `${tabIndicator.width}px`,
                      height: `${tabIndicator.height}px`,
                      transform: `translate3d(${tabIndicator.left}px, ${tabIndicator.top}px, 0)`,
                    }}
                    className="settings-slider-pill pointer-events-none absolute left-0 top-0 rounded-lg bg-white dark:bg-[#1A1A20] shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC,0_4px_10px_-4px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507,0_4px_10px_-4px_rgba(0,0,0,0.5)] after:content-[''] after:absolute after:inset-x-3 after:bottom-0 after:border-b-2 after:border-[#2F65D9] dark:after:border-[#4F86F7]"
                  />
                )}
                {VIEW_TABS.map((tab) => {
                  const selected = activeTab === tab.id;
                  const tabEdits = SETTINGS_FIELDS.filter(
                    (f) => tab.sections.includes(f.section) && changedValueKeys.includes(f.key)
                  ).length;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      data-segment-key={tab.id}
                      aria-selected={selected}
                      onClick={() => switchView(tab.id, filterMode)}
                      className={`settings-pressable relative z-10 inline-flex items-center gap-1.5 whitespace-nowrap px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer ${
                        selected ? "text-[#111827] dark:text-zinc-100" : "text-[#5B6472] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className="settings-chip-presence"
                        data-present={tabEdits > 0 ? "true" : "false"}
                      >
                        <span className="tnum rounded-full bg-[#2F65D9] text-white text-[11px] font-bold px-1.5 leading-[1.35]">
                          {tabEdits}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2.5">
                <span className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#64748B] dark:text-zinc-400 whitespace-nowrap">
                  Appearance
                </span>
                <ThemeToggle variant="segmented" />
              </div>
              </div>
            </section>

            {/* Concise X-Locked Banner (smooth enter & exit) */}
            <div
              className="settings-banner-shell"
              data-open={Boolean(xPool && xPool.reachable && xLockedOrDown) ? "true" : "false"}
              aria-hidden={!Boolean(xPool && xPool.reachable && xLockedOrDown)}
            >
              <div>
                <div
                  className={`${SLAB_3D} border-[#F5C6C6] dark:border-rose-500/40 bg-gradient-to-r from-[#FFFDFD] to-[#FFF8F8] dark:from-[#261419] dark:to-[#1C1015] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <p
                      title={
                        isTwitterApiActive
                          ? xPool?.apiSlots?.find((s) => s.reason)?.reason || undefined
                          : xPool?.slots.find((s) => s.reason)?.reason || undefined
                      }
                      className="text-[13px] font-medium text-[#334155] dark:text-zinc-200 truncate"
                    >
                      <strong className="text-[#991B1B] dark:text-rose-300 font-semibold">X scraping paused:</strong>{" "}
                      {isTwitterApiActive
                        ? xPool?.apiSlots?.find((s) => s.reason)?.reason ||
                          "Add a TwitterAPI.io key or rotate in fresh trial credits."
                        : summarizeXReason(xPool?.slots.find((s) => s.reason)?.reason)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => focusSettingKey("TWITTERAPI_IO_KEY")}
                      className="settings-pressable rounded-lg border border-[#BFD3F5] dark:border-[#3A5A9E] bg-[#F2F6FC] dark:bg-[#1B253B] hover:bg-[#E5EEFB] dark:hover:bg-[#21355E] px-2.5 py-1 text-[12px] font-semibold text-[#1D4ED8] dark:text-[#7AA4FF] cursor-pointer"
                    >
                      {isTwitterApiActive ? "Update TwitterAPI.io Key" : "Use TwitterAPI.io Key"}
                    </button>
                    {!isTwitterApiActive && (
                      <button
                        type="button"
                        onClick={() => focusSettingKey("X_AUTH_TOKEN")}
                        className="settings-pressable rounded-lg border border-[#F2D0D0] dark:border-rose-500/40 bg-white dark:bg-[#231419] hover:bg-[#FEF2F2] dark:hover:bg-[#2F1820] px-2.5 py-1 text-[12px] font-semibold text-[#991B1B] dark:text-rose-300 cursor-pointer"
                      >
                        Update X Cookies
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {cloudProtected && (
              <div className={`${SLAB_3D} settings-stagger border-[#CFD8E6] dark:border-[#282830] px-6 py-6 space-y-2.5`}>
                <div className="inline-flex items-center gap-2 rounded-full bg-[#F2F6FC] dark:bg-[#1B253B] border border-[#BFD3F5] dark:border-[#3A5A9E] px-3 py-1 text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#1D4ED8] dark:text-[#7AA4FF]">
                  Deployed Host · Secrets Isolated
                </div>
                <h2 className="text-[15px] font-bold tracking-[-0.015em] text-[#0F172A] dark:text-zinc-100">
                  Runtime settings editing is locked on deployed hosts
                </h2>
                <p className="text-[13px] text-[#475569] dark:text-zinc-300 leading-relaxed max-w-3xl">
                  To protect your database, Redis, AI API pools, and X cookies on public deployments (such as Vercel),
                  the <code className="text-[12px] bg-slate-100 dark:bg-[#1C1C23] dark:text-zinc-200 px-1 py-0.5 rounded">/api/settings</code> endpoints return{" "}
                  <code>403</code> here. Rotate volatile X cookies or change pipeline tunables on your local host or
                  backend worker server instead (where Scraper API &amp; BullMQ Workers actually execute).
                </p>
              </div>
            )}

            {payload && !payload.isLocalWorkspace && (
              <div className={`${SLAB_3D} settings-stagger border-[#FDE68A] dark:border-amber-500/40 bg-[#FFFDF5] dark:bg-amber-950/35 px-4 py-3 text-[12px] text-[#92400E] dark:text-amber-200`}>
                <strong>Read-only host:</strong> Mount local <code>scraper/</code> and <code>dataIngestion/</code> to
                save <code>.env</code> edits.
              </div>
            )}

            {loadError && (
              <div className={`${SLAB_3D} settings-stagger border-[#FECACA] dark:border-rose-500/40 px-4 py-3 text-[12px] font-semibold text-[#B91C1C] dark:text-rose-300`}>
                {loadError}
              </div>
            )}

            {/* Status Banner (smooth enter & dismissible animated exit) */}
            <div
              className="settings-banner-shell"
              data-open={statusBanner ? "true" : "false"}
              aria-hidden={!statusBanner}
            >
              <div>
                {lastBannerRef.current && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={`${SLAB_3D} px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[12px] ${
                      lastBannerRef.current.kind === "success"
                        ? "border-[#A7F3D0] dark:border-emerald-500/40 bg-[#F7FEF9] dark:bg-emerald-950/35 text-[#047857] dark:text-emerald-300"
                        : lastBannerRef.current.kind === "warning"
                        ? "border-[#FDE68A] dark:border-amber-500/40 bg-[#FFFDF5] dark:bg-amber-950/35 text-[#92400E] dark:text-amber-200"
                        : "border-[#FECACA] dark:border-rose-500/40 bg-[#FFFBFB] dark:bg-rose-950/35 text-[#B91C1C] dark:text-rose-300"
                    }`}
                  >
                    <div>
                      <span className="font-bold">{lastBannerRef.current.title}</span>
                      {lastBannerRef.current.detail && (
                        <span className="text-[#475569] dark:text-zinc-300 ml-2">{lastBannerRef.current.detail}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {lastBannerRef.current.kind === "success" && payload?.supervisorRunning && (
                        <button
                          type="button"
                          onClick={() => void handleRestartPipeline()}
                          disabled={restarting}
                          className="settings-pressable rounded-lg bg-[#2F65D9] hover:bg-[#2453BA] text-white font-semibold px-3 py-1 cursor-pointer"
                        >
                          {restarting ? "Restarting..." : "Reload Services"}
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Dismiss notification"
                        onClick={() => setStatusBanner(null)}
                        className="settings-pressable rounded-lg px-2 py-1 text-[12px] font-semibold opacity-70 hover:opacity-100 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Spend Profile Slider Bar + Live Pipeline Intensity Meter + Filter Controls */}
            <section
              className={`${SLAB_3D} settings-stagger px-4 py-3 space-y-3`}
              style={{ animationDelay: "50ms" }}
            >
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
                <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 min-w-0">
                  <span className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#64748B] whitespace-nowrap">
                    Spend Profile
                  </span>
                  <div
                    ref={presetContainerRef}
                    className="relative inline-flex flex-wrap items-center bg-[#EDF1F7] border border-[#DCE3EF] rounded-xl p-0.5 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)]"
                  >
                    {presetIndicator.ready && (
                      <span
                        aria-hidden="true"
                        style={{
                          width: `${presetIndicator.width}px`,
                          height: `${presetIndicator.height}px`,
                          transform: `translate3d(${presetIndicator.left}px, ${presetIndicator.top}px, 0)`,
                        }}
                        className="settings-slider-pill pointer-events-none absolute left-0 top-0 rounded-[9px] bg-white shadow-[inset_0_1px_0_#FFFFFF,0_1.5px_0_#DCE3EE,0_3px_8px_-3px_rgba(15,23,42,0.12)]"
                      />
                    )}
                    {BUDGET_PRESETS.map((preset) => {
                      const isSelected = activePresetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          data-segment-key={preset.id}
                          title={`${preset.summary} (${preset.costHint})`}
                          onMouseEnter={() => setHoveredPresetId(preset.id)}
                          onMouseLeave={() => setHoveredPresetId(null)}
                          onClick={() => applyBudgetPreset(preset)}
                          className={`settings-pressable relative z-10 inline-flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer ${
                            isSelected ? "text-[#0F172A]" : "text-[#5B6472] hover:text-[#0F172A]"
                          }`}
                        >
                          <span>{preset.name}</span>
                          <span className={`text-[11px] font-medium ${isSelected ? "text-[#2F65D9]" : "text-[#64748B]"}`}>
                            {preset.tag}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <span
                    className="settings-chip-presence"
                    data-present={activePresetId === "custom" ? "true" : "false"}
                  >
                    <span className="text-[11px] font-semibold text-[#2F65D9] bg-[#F2F6FC] border border-[#BFD3F5] rounded-full px-2.5 py-0.5 whitespace-nowrap">
                      Custom Mix
                    </span>
                  </span>
                </div>

                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                  <search className="w-full sm:w-44 xl:w-44">
                    <label htmlFor="settings-filter-search" className="sr-only">
                      Filter settings by key or name
                    </label>
                    <input
                      id="settings-filter-search"
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      className={`w-full h-9 px-3 text-[13px] font-medium ${CONTROL_WELL} rounded-xl`}
                    />
                  </search>
                  <button
                    type="button"
                    onClick={() => switchView(activeTab, filterMode === "missing" ? "all" : "missing")}
                    className={`settings-pressable h-9 shrink-0 whitespace-nowrap rounded-xl border px-3 text-[12px] font-semibold cursor-pointer ${
                      filterMode === "missing"
                        ? "bg-[#B45309] text-white border-[#B45309]"
                        : missingActionFields.length > 0
                        ? "bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] hover:border-[#F59E0B]"
                        : "bg-[#FAFBFD] text-[#475569] border-[#DCE3EF] hover:border-[#CBD5E1]"
                    }`}
                  >
                    Missing ({missingActionFields.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => switchView(activeTab, filterMode === "modified" ? "all" : "modified")}
                    className={`settings-pressable h-9 shrink-0 whitespace-nowrap rounded-xl border px-3 text-[12px] font-semibold cursor-pointer ${
                      filterMode === "modified"
                        ? "bg-[#0F172A] text-white border-[#0F172A]"
                        : "bg-[#FAFBFD] text-[#475569] border-[#DCE3EF] hover:border-[#CBD5E1]"
                    }`}
                  >
                    Edited ({changedValueKeys.length})
                  </button>
                </div>
              </div>

              {/* Live Animated Profile Meters */}
              {!cloudProtected && payload && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2.5 border-t border-[#F0F3F8]">
                  {pipelineMeters.map((m) => (
                    <div key={m.id} className="flex items-center gap-3">
                      <span className="text-[11px] font-semibold text-[#64748B] shrink-0 w-32 truncate">{m.label}</span>
                      <div className="h-1.5 flex-1 rounded-full bg-[#EBF0F7] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${m.barColor} origin-left`}
                          style={{
                            transform: `scaleX(${m.pct / 100})`,
                            transition: "transform 340ms var(--ease-out)",
                          }}
                        />
                      </div>
                      <span className="tnum text-[11px] font-bold text-[#1E293B] w-8 text-right">{m.pct}%</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Control Sections (Exit Stage Wrapper -> Staggered Incoming Sections) */}
            {cloudProtected ? null : loading && !payload ? (
              <div className="space-y-4">
                {[0, 1].map((idx) => (
                  <div key={idx} className={`${SLAB_3D} p-5 space-y-4`}>
                    <div className="h-5 w-48 rounded-md skeleton-shimmer" />
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                      {[0, 1, 2, 3, 4, 5].map((c) => (
                        <div key={c} className="h-20 rounded-xl skeleton-shimmer" />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <form
                id="settings-config-form"
                onSubmit={handleSaveSubmit}
                aria-label="Pipeline settings configuration"
                data-phase={viewPhase}
                className="settings-view-stage space-y-5"
              >
                <div
                  key={`${renderedTab}-${renderedFilterMode}-${searchQuery.trim() ? "search" : "browse"}`}
                  className="settings-panel-enter space-y-5"
                >
                  {visibleSections.length === 0 ? (
                    <div className={`${SLAB_3D} settings-stagger p-8 text-center`}>
                      <p className="text-[13px] font-semibold text-[#0F172A]">No matching settings found.</p>
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery("");
                          switchView(activeTab, "all");
                        }}
                        className="mt-2 text-[12px] font-semibold text-[#2F65D9] hover:underline cursor-pointer"
                      >
                        Clear filter
                      </button>
                    </div>
                  ) : (
                    visibleSections.map((sec, secIdx) => {
                      const isCollapsed = Boolean(collapsedSections[sec.id]);
                      const secHasOpenInfo = sec.fields.some((f) => openInfoId === `info-${f.key}`);
                      const secEditedCount = sec.fields.filter((f) => changedValueKeys.includes(f.key)).length;
                      const secMissingCount = sec.fields.filter(
                        (f) => (f.setupImportance === "required" || f.setupImportance === "recommended") && isFieldMissing(f)
                      ).length;

                      return (
                        <fieldset
                          key={sec.id}
                          id={`sec-${sec.id}`}
                          style={{ animationDelay: `${Math.min(secIdx * 45, 180)}ms` }}
                          className={`${SLAB_3D} settings-stagger relative ${secHasOpenInfo ? "z-40" : ""}`}
                        >
                          <legend className="sr-only">{sec.title}</legend>

                          {/* Interactive Section Header / Collapse Bar */}
                          <div
                            className={`px-5 py-3.5 flex items-center justify-between gap-3 bg-gradient-to-b from-white to-[#FAFBFD] rounded-t-2xl ${
                              isCollapsed ? "rounded-b-2xl" : "border-b border-[#EEF2F7]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => toggleSectionCollapse(sec.id)}
                              aria-expanded={!isCollapsed}
                              className="flex items-center gap-2.5 text-left min-w-0 cursor-pointer group"
                            >
                              <svg
                                width="15"
                                height="15"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.3"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                                className="text-[#64748B] group-hover:text-[#0F172A] shrink-0 transition-transform duration-200"
                                style={{ transform: isCollapsed ? "rotate(-90deg)" : "rotate(0deg)" }}
                              >
                                <polyline points="6 9 12 15 18 9" />
                              </svg>
                              <span className="tnum text-[11px] font-bold text-[#2F65D9] bg-[#F2F6FC] border border-[#BFD3F5] rounded px-1.5 py-0.5 shrink-0">
                                {sec.code}
                              </span>
                              <div className="min-w-0">
                                <h2 className="text-[15px] font-bold text-[#0F172A] tracking-[-0.015em] truncate">
                                  {sec.shortTitle}
                                </h2>
                              </div>
                            </button>

                            <div className="flex items-center gap-2 shrink-0 text-[11px] tnum">
                              <span
                                className="settings-chip-presence"
                                data-present={secEditedCount > 0 ? "true" : "false"}
                              >
                                <span className="rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-bold px-2 py-0.5 whitespace-nowrap">
                                  {secEditedCount} edited
                                </span>
                              </span>
                              <span
                                className="settings-chip-presence"
                                data-present={secMissingCount > 0 ? "true" : "false"}
                              >
                                <span className="rounded-full bg-[#FFFBEB] border border-[#FDE68A] text-[#B45309] font-semibold px-2 py-0.5 whitespace-nowrap">
                                  {secMissingCount} pending
                                </span>
                              </span>
                              <span
                                className="settings-chip-presence"
                                data-present={!isCollapsed ? "true" : "false"}
                              >
                                {(() => {
                                  const secFieldKeys = sec.fields.map((f) => f.key);
                                  const allOpen =
                                    secFieldKeys.length > 0 && secFieldKeys.every((k) => Boolean(expandedKeys[k]));
                                  return (
                                    <button
                                      type="button"
                                      tabIndex={!isCollapsed ? 0 : -1}
                                      onClick={() => toggleSectionAllInputs(secFieldKeys, !allOpen)}
                                      className="settings-pressable rounded-lg border border-[#DCE3EE] bg-white hover:border-[#2F65D9] hover:text-[#2F65D9] text-[#475569] font-semibold px-2 py-0.5 whitespace-nowrap cursor-pointer"
                                    >
                                      {allOpen ? "Hide inputs" : "Edit all"}
                                    </button>
                                  );
                                })()}
                              </span>
                              <span className="hidden sm:inline font-semibold text-[#64748B]">
                                {sec.fields.length} controls
                              </span>
                            </div>
                          </div>

                          {/* Smooth Grid Accordion Body */}
                          <div className="settings-accordion-shell" data-open={!isCollapsed ? "true" : "false"}>
                            <div>
                              <div className="p-5 space-y-4">
                                {/* Live X Pool Slot Inspector Strip in Section 01 */}
                                {sec.id === "x-pool" && xPool && (
                                  <div className="rounded-xl border border-[#E2E8F2] bg-[#F8FAFD] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-[12px]">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                                        {isTwitterApiActive ? "TwitterAPI.io Pool" : "Live X Pool"}
                                      </span>
                                      {isTwitterApiActive ? (
                                        (xPool.apiSlots?.length ?? 0) === 0 ? (
                                          <span className="text-[12px] text-[#64748B]">
                                            {xPool.reachable ? "No TWITTERAPI_IO_KEY loaded yet" : "Scraper API offline"}
                                          </span>
                                        ) : (
                                          xPool.apiSlots?.map((slot) => {
                                            const isHealthy = slot.state === "healthy";
                                            const isExhausted = slot.state === "exhausted";
                                            return (
                                              <span
                                                key={slot.label}
                                                title={slot.reason || `${slot.label}: ${slot.state}`}
                                                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold tnum ${
                                                  isHealthy
                                                    ? "bg-emerald-50/80 border-emerald-200 text-emerald-800"
                                                    : isExhausted
                                                    ? "bg-rose-50/90 border-rose-200 text-rose-800"
                                                    : "bg-amber-50/90 border-amber-200 text-amber-800"
                                                }`}
                                              >
                                                <span>{slot.label}</span>
                                                <span className="opacity-80">
                                                  {slot.ok}ok/{slot.err}err
                                                  {slot.cooldownSec > 0 ? ` · ${slot.cooldownSec}s` : ""}
                                                </span>
                                              </span>
                                            );
                                          })
                                        )
                                      ) : xPool.slots.length === 0 ? (
                                        <span className="text-[12px] text-[#64748B]">
                                          {xPool.reachable ? "No active cookie slots loaded" : "Scraper API offline"}
                                        </span>
                                      ) : (
                                        xPool.slots.map((slot) => {
                                          const isHealthy =
                                            slot.state === "healthy" || slot.state === "ready" || slot.state === "ok";
                                          const isSuspended = slot.state === "suspended" || slot.state === "locked";
                                          return (
                                            <span
                                              key={slot.label}
                                              title={slot.reason || `${slot.label}: ${slot.state}`}
                                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold tnum ${
                                                isHealthy
                                                  ? "bg-emerald-50/80 border-emerald-200 text-emerald-800"
                                                  : isSuspended
                                                  ? "bg-rose-50/90 border-rose-200 text-rose-800"
                                                  : "bg-amber-50/90 border-amber-200 text-amber-800"
                                              }`}
                                            >
                                              <span>{slot.label}</span>
                                              <span className="opacity-80">
                                                {slot.ok}ok/{slot.err}err
                                                {slot.cooldownSec > 0 ? ` · ${slot.cooldownSec}s` : ""}
                                              </span>
                                            </span>
                                          );
                                        })
                                      )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => toggleXThrottleMode(isXThrottled)}
                                        className={`settings-pressable rounded-lg border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                                          isXThrottled
                                            ? "border-[#BFD3F5] bg-[#F2F6FC] text-[#1D4ED8] hover:bg-[#E5EEFB]"
                                            : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100/70"
                                        }`}
                                      >
                                        {isXThrottled ? "Restore Peak X (Disable Throttles)" : "Peak X Active · Re-enable Throttles"}
                                      </button>
                                      {payload?.supervisorRunning && (
                                        <button
                                          type="button"
                                          onClick={() => void handleRestartPipeline()}
                                          disabled={restarting}
                                          className="settings-pressable text-[11px] font-semibold text-[#2F65D9] hover:text-[#1D4ED8] hover:underline cursor-pointer"
                                        >
                                          {restarting ? "Reloading..." : "Reload Pool Now"}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )}

                                {/* X Budget Strip in Section 04 (Scrape Cadence & Tiers) */}
                                {sec.id === "scraper-budget" && (
                                  <div className="rounded-xl border border-[#E2E8F2] bg-[#F8FAFD] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-[12px]">
                                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                                      <span
                                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                                          isXThrottled
                                            ? "bg-amber-50 border-amber-200 text-amber-800"
                                            : "bg-emerald-50 border-emerald-200 text-emerald-800"
                                        }`}
                                      >
                                        {isXThrottled ? "X-Safe Throttles Active" : "Peak X Unthrottled"}
                                      </span>
                                      <span className="text-[12px] text-[#475569] tnum">
                                        Discovery: <strong>{String(draftValues.TREND_DISCOVERY_MODE ?? "cookie_free")}</strong> · Top-N:{" "}
                                        <strong>
                                          {Number(draftValues.X_TOP_TRENDS_LIMIT ?? 5) === 0
                                            ? "All"
                                            : draftValues.X_TOP_TRENDS_LIMIT ?? 5}
                                        </strong>{" "}
                                        · Cache: <strong>{Number(draftValues.X_TREND_CACHE_TTL_S ?? 1800)}s</strong> · Authors:{" "}
                                        <strong>{Number(draftValues.AUTHOR_LOOKUP_LIMIT ?? 0)}</strong>
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => toggleXThrottleMode(isXThrottled)}
                                      className={`settings-pressable shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                                        isXThrottled
                                          ? "border-[#BFD3F5] bg-[#2F65D9] text-white hover:bg-[#2453BA]"
                                          : "border-[#DCE3EE] bg-white text-[#334155] hover:border-[#2F65D9] hover:text-[#2F65D9]"
                                      }`}
                                    >
                                      {isXThrottled ? "Restore Peak X" : "Enable X-Safe Throttles"}
                                    </button>
                                  </div>
                                )}

                                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                                  {sec.fields.map((field, idx) => {
                                    const inputId = `setting-${field.key}`;
                                    const errId = `setting-err-${field.key}`;
                                    const isSensitive = field.type === "secret" || field.key === "X_ACCOUNTS";
                                    const isWide = field.type === "textarea";
                                    const isModified = changedValueKeys.includes(field.key);
                                    const isDefaultVal = !isSensitive && draftValues[field.key] === field.defaultValue;
                                    const secretMeta = payload?.secrets?.[field.key];
                                    const fieldErr = fieldErrors[field.key];
                                    const popAlign = idx % 3 === 2 ? "right" : "left";
                                    const secretDraftLen = dirtySecretDrafts[field.key]?.length ?? 0;
                                    const isTilePopoverOpen = openInfoId === `info-${field.key}`;
                                    const isEditorOpen =
                                      Boolean(expandedKeys[field.key]) ||
                                      Boolean(fieldErr) ||
                                      highlightedKey === field.key ||
                                      secretDraftLen > 0;
                                    const rawVal = draftValues[field.key];
                                    const selectLabel =
                                      field.type === "select"
                                        ? field.options?.find((o) => o.value === String(rawVal ?? field.defaultValue))
                                            ?.label || String(rawVal ?? field.defaultValue)
                                        : null;

                                    return (
                                      <div
                                        key={field.key}
                                        style={{ animationDelay: `${Math.min(idx * 25, 160)}ms` }}
                                        onClick={(e) => {
                                          if (isEditorOpen) return;
                                          const el = e.target as Element | null;
                                          if (el?.closest?.("button, a, input, select, textarea, [data-info-popover-root]")) {
                                            return;
                                          }
                                          openFieldEditor(field.key, true);
                                        }}
                                        className={`${TILE_3D} settings-tile-interactive settings-stagger group/tile relative p-3.5 flex flex-col justify-between gap-2 ${
                                          !isEditorOpen ? "cursor-pointer" : ""
                                        } ${isTilePopoverOpen ? "z-50" : ""} ${
                                          isWide && isEditorOpen ? "md:col-span-2 xl:col-span-3" : ""
                                        } ${
                                          fieldErr
                                            ? "border-[#FCA5A5] bg-gradient-to-b from-[#FFFDFD] to-[#FFF6F6]"
                                            : highlightedKey === field.key
                                            ? "settings-spotlight border-[#2F65D9] bg-gradient-to-b from-[#F8FAFF] to-[#EFF5FF]"
                                            : isModified
                                            ? "border-[#9DBDF3] bg-gradient-to-b from-[#FAFBFD] to-[#F3F7FF]"
                                            : ""
                                        }`}
                                      >
                                        {/* Crisp Top Accent Hairline when Edited or Error */}
                                        {(isModified || fieldErr) && (
                                          <span
                                            aria-hidden="true"
                                            className={`absolute inset-x-3 top-0 h-[2px] rounded-full ${
                                              fieldErr ? "bg-[#DC2626]" : "bg-[#2F65D9]"
                                            }`}
                                          />
                                        )}

                                        {/* Compact Top Row: Unified 13px Label + (i) + 11px Badges + Configure/Done */}
                                        <div className="flex items-start justify-between gap-2">
                                          <div className="flex items-center gap-1.5 min-w-0">
                                            <label
                                              htmlFor={inputId}
                                              onClick={(e) => {
                                                if (!isEditorOpen) {
                                                  e.preventDefault();
                                                  openFieldEditor(field.key, true);
                                                }
                                              }}
                                              className="text-[13px] font-semibold tracking-[-0.005em] text-[#111827] leading-[1.35] cursor-pointer"
                                            >
                                              {field.label}
                                            </label>
                                            <SettingInfo id={`info-${field.key}`} field={field} align={popAlign} />
                                          </div>

                                          <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                                            {isSensitive && (
                                              <span
                                                className={`tnum inline-flex items-center gap-1 font-semibold px-2 py-0.5 rounded-full transition-colors duration-200 ${
                                                  secretDraftLen > 0
                                                    ? "bg-[#EFF6FF] text-[#1D4ED8]"
                                                    : secretMeta?.isSet
                                                    ? "bg-emerald-50/90 text-emerald-700"
                                                    : field.setupImportance === "required"
                                                    ? "bg-rose-50 text-rose-700"
                                                    : "bg-slate-100 text-slate-500"
                                                }`}
                                              >
                                                {secretDraftLen > 0
                                                  ? `${secretDraftLen} chars staged`
                                                  : secretMeta?.isSet
                                                  ? secretMeta.preview || "Configured"
                                                  : field.setupImportance === "required"
                                                  ? "Required"
                                                  : "Not set"}
                                              </span>
                                            )}
                                            <span
                                              className="settings-chip-presence"
                                              data-present={
                                                isSensitive && Object.prototype.hasOwnProperty.call(dirtySecretDrafts, field.key)
                                                  ? "true"
                                                  : "false"
                                              }
                                            >
                                              <button
                                                type="button"
                                                tabIndex={
                                                  isSensitive && Object.prototype.hasOwnProperty.call(dirtySecretDrafts, field.key)
                                                    ? 0
                                                    : -1
                                                }
                                                onClick={() => discardSecretDraft(field.key)}
                                                className="font-semibold text-[#2F65D9] hover:underline whitespace-nowrap cursor-pointer"
                                              >
                                                Undo
                                              </button>
                                            </span>
                                            <span
                                              className="settings-chip-presence"
                                              data-present={!isSensitive && !isDefaultVal ? "true" : "false"}
                                            >
                                              <button
                                                type="button"
                                                tabIndex={!isSensitive && !isDefaultVal ? 0 : -1}
                                                onClick={() => resetFieldToDefault(field)}
                                                className="font-semibold text-[#2F65D9] hover:underline whitespace-nowrap cursor-pointer"
                                              >
                                                Reset
                                              </button>
                                            </span>
                                            <span
                                              className="settings-chip-presence"
                                              data-present={isModified && !isSensitive ? "true" : "false"}
                                            >
                                              <span className="w-2 h-2 rounded-full bg-[#2F65D9] inline-block" title="Modified" />
                                            </span>
                                            {!fieldErr && secretDraftLen === 0 && (
                                              <button
                                                type="button"
                                                aria-expanded={isEditorOpen}
                                                onClick={() =>
                                                  isEditorOpen
                                                    ? closeFieldEditor(field.key)
                                                    : openFieldEditor(field.key, true)
                                                }
                                                className={`settings-pressable rounded-lg border px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                                                  isEditorOpen
                                                    ? "border-[#BFD3F5] bg-[#EFF5FF] text-[#1D4ED8] hover:bg-[#E4EEFF]"
                                                    : "border-[#DCE3EF] bg-white text-[#475569] opacity-85 group-hover/tile:opacity-100 group-hover/tile:border-[#B8C7E0] group-hover/tile:text-[#1D4ED8]"
                                                }`}
                                              >
                                                {isEditorOpen ? "Done" : "Configure"}
                                              </button>
                                            )}
                                          </div>
                                        </div>

                                        {/* Bidirectional Animated Summary Readout <-> Input Editor */}
                                        <div>
                                          <div
                                            className="settings-accordion-shell"
                                            data-open={!isEditorOpen ? "true" : "false"}
                                            aria-hidden={isEditorOpen}
                                          >
                                            <div>
                                              <div className="flex items-center justify-between gap-2.5 pt-0.5 text-[12.5px] tnum min-w-0">
                                                {isSensitive ? (
                                                  <span className="text-[12.5px] font-medium text-[#64748B] truncate">
                                                    {secretMeta?.isSet
                                                      ? "Hidden · click Configure to replace"
                                                      : "Empty · click Configure to set"}
                                                  </span>
                                                ) : field.type === "boolean" ? (
                                                  <span
                                                    className={`inline-flex items-center gap-1.5 text-[12.5px] font-semibold ${
                                                      rawVal ? "text-[#1D4ED8]" : "text-[#64748B]"
                                                    }`}
                                                  >
                                                    <span
                                                      className={`w-2 h-2 rounded-full ${
                                                        rawVal ? "bg-[#2F65D9]" : "bg-[#CBD5E1]"
                                                      }`}
                                                      aria-hidden="true"
                                                    />
                                                    {rawVal ? "Enabled" : "Disabled"}
                                                  </span>
                                                ) : field.type === "number" ? (
                                                  <div className="flex items-center gap-2.5 w-full">
                                                    <span className="text-[14px] font-bold tracking-[-0.01em] text-[#0F172A] shrink-0">
                                                      {formatNumDisplay(Number(rawVal ?? field.defaultValue), field.step)}
                                                      {field.unit ? (
                                                        <span className="text-[11px] font-semibold text-[#64748B] ml-1">
                                                          {field.unit}
                                                        </span>
                                                      ) : null}
                                                    </span>
                                                    {field.min !== undefined && field.max !== undefined && (() => {
                                                      const num = Number(rawVal ?? field.defaultValue);
                                                      const span = Math.max(1e-9, field.max - field.min);
                                                      const pct = Math.max(
                                                        0,
                                                        Math.min(100, ((num - field.min) / span) * 100)
                                                      );
                                                      const defPct = Math.max(
                                                        0,
                                                        Math.min(100, ((Number(field.defaultValue) - field.min) / span) * 100)
                                                      );
                                                      return (
                                                        <div
                                                          aria-hidden="true"
                                                          className="relative h-1.5 flex-1 rounded-full bg-[#EAEFF7] overflow-hidden"
                                                        >
                                                          <div
                                                            className="h-full rounded-full bg-[#2F65D9]/75 origin-left transition-transform duration-300"
                                                            style={{ transform: `scaleX(${pct / 100})` }}
                                                          />
                                                          <span
                                                            style={{ left: `${defPct.toFixed(1)}%` }}
                                                            className="absolute top-0 bottom-0 w-0.5 bg-[#64748B]/45"
                                                          />
                                                        </div>
                                                      );
                                                    })()}
                                                  </div>
                                                ) : field.type === "select" ? (
                                                  <span
                                                    title={selectLabel || undefined}
                                                    className="inline-block max-w-full rounded-md border border-[#E2E8F0] bg-[#F7F9FC] px-2 py-0.5 text-[12.5px] font-semibold text-[#1E293B] truncate"
                                                  >
                                                    {selectLabel}
                                                  </span>
                                                ) : (
                                                  <span className="text-[12.5px] text-[#334155] font-medium truncate">
                                                    {String(rawVal ?? "").trim() ? (
                                                      String(rawVal)
                                                    ) : (
                                                      <span className="text-[#94A3B8]">Not set</span>
                                                    )}
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                          </div>

                                          {/* Expandable Interactive Input Container */}
                                          <div
                                            className="settings-accordion-shell"
                                            data-open={isEditorOpen ? "true" : "false"}
                                            aria-hidden={!isEditorOpen}
                                          >
                                            <div>
                                              <div className="pt-1 space-y-2">
                                            {isSensitive ? (
                                        field.type === "textarea" ? (
                                          <textarea
                                            id={inputId}
                                            name={field.key}
                                            rows={2}
                                            value={dirtySecretDrafts[field.key] ?? ""}
                                            onMouseDown={(e) => {
                                              if (!tweakUnlocked) {
                                                e.preventDefault();
                                                guardFirstTweak(field.label, () => {
                                                  document.getElementById(inputId)?.focus();
                                                });
                                              }
                                            }}
                                            onChange={(e) => updateSecretDraft(field, e.target.value)}
                                            placeholder={
                                              secretMeta?.isSet
                                                ? "Write-only · paste new account pool to replace"
                                                : field.placeholder || "Paste..."
                                            }
                                            autoComplete="off"
                                            autoCorrect="off"
                                            autoCapitalize="none"
                                            spellCheck={false}
                                            className={`w-full min-h-[54px] px-2.5 py-1.5 text-[13px] font-mono ${CONTROL_WELL}`}
                                          />
                                        ) : (
                                          <input
                                            id={inputId}
                                            name={field.key}
                                            type="password"
                                            value={dirtySecretDrafts[field.key] ?? ""}
                                            onMouseDown={(e) => {
                                              if (!tweakUnlocked) {
                                                e.preventDefault();
                                                guardFirstTweak(field.label, () => {
                                                  document.getElementById(inputId)?.focus();
                                                });
                                              }
                                            }}
                                            onChange={(e) => updateSecretDraft(field, e.target.value)}
                                            placeholder={
                                              secretMeta?.isSet
                                                ? "Write-only · paste to replace"
                                                : field.placeholder || "Paste secret..."
                                            }
                                            autoComplete="new-password"
                                            autoCorrect="off"
                                            autoCapitalize="none"
                                            spellCheck={false}
                                            className={`w-full h-9 px-2.5 text-[13px] font-mono ${CONTROL_WELL}`}
                                          />
                                        )
                                      ) : field.type === "boolean" ? (
                                        <button
                                          id={inputId}
                                          type="button"
                                          role="switch"
                                          aria-checked={Boolean(draftValues[field.key])}
                                          onClick={() => updateValue(field, !Boolean(draftValues[field.key]))}
                                          className={`group settings-pressable flex items-center justify-between h-9 w-full rounded-lg border px-3 transition-colors duration-150 cursor-pointer ${
                                            draftValues[field.key]
                                              ? "border-[#BFD3F5] bg-[#F3F7FF] hover:bg-[#ECF3FF]"
                                              : "border-[#E2E8F0] bg-[#F7F9FC] hover:bg-white"
                                          }`}
                                        >
                                          <span
                                            className={`text-[12px] font-semibold transition-colors duration-150 ${
                                              draftValues[field.key] ? "text-[#1D4ED8]" : "text-[#64748B]"
                                            }`}
                                          >
                                            {draftValues[field.key] ? "Enabled" : "Disabled"}
                                          </span>
                                          <span
                                            aria-hidden="true"
                                            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ${
                                              draftValues[field.key] ? "bg-[#2F65D9]" : "bg-[#CBD5E1]"
                                            }`}
                                          >
                                            <span
                                              style={{ transitionTimingFunction: "var(--ease-out)" }}
                                              className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                                                draftValues[field.key] ? "translate-x-4" : "translate-x-0"
                                              }`}
                                            />
                                          </span>
                                        </button>
                                      ) : field.type === "select" ? (
                                        <select
                                          id={inputId}
                                          name={field.key}
                                          value={String(draftValues[field.key] ?? field.defaultValue)}
                                          onMouseDown={(e) => {
                                            if (!tweakUnlocked) {
                                              e.preventDefault();
                                              guardFirstTweak(field.label, () => {
                                                document.getElementById(inputId)?.focus();
                                              });
                                            }
                                          }}
                                          onChange={(e) => updateValue(field, e.target.value)}
                                          className={`aperture-select w-full h-9 px-2.5 text-[13px] font-medium cursor-pointer ${CONTROL_WELL}`}
                                        >
                                          {(field.options || []).map((opt) => (
                                            <option key={opt.value} value={opt.value}>
                                              {opt.label}
                                            </option>
                                          ))}
                                        </select>
                                      ) : field.type === "number" ? (
                                        <div className="flex items-center gap-2">
                                          {/* Tactile Stepper + Numeric Input */}
                                          <div className="inline-flex items-center rounded-lg border border-[#D8E0EC] bg-[#F7F9FC] overflow-hidden shrink-0">
                                            <button
                                              type="button"
                                              aria-label={`Decrease ${field.label}`}
                                              onClick={() => stepNumberValue(field, -1)}
                                              className="settings-pressable w-7 h-8 flex items-center justify-center text-sm font-bold text-[#64748B] hover:text-[#0F172A] hover:bg-[#EBF0F7] cursor-pointer"
                                            >
                                              −
                                            </button>
                                            <input
                                              id={inputId}
                                              name={field.key}
                                              type="number"
                                              min={field.min}
                                              max={field.max}
                                              step={field.step ?? 1}
                                              value={
                                                draftValues[field.key] === undefined
                                                  ? String(field.defaultValue)
                                                  : String(draftValues[field.key])
                                              }
                                              onMouseDown={(e) => {
                                                if (!tweakUnlocked) {
                                                  e.preventDefault();
                                                  guardFirstTweak(field.label, () => {
                                                    document.getElementById(inputId)?.focus();
                                                  });
                                                }
                                              }}
                                              onChange={(e) => {
                                                const v = e.target.value;
                                                updateValue(field, v === "" ? "" : Number(v));
                                              }}
                                              onBlur={() => {
                                                const msg = validateSingleField(field, draftValues[field.key]);
                                                setFieldErrors((prev) => {
                                                  if (!msg) {
                                                    const n = { ...prev };
                                                    delete n[field.key];
                                                    return n;
                                                  }
                                                  return { ...prev, [field.key]: msg };
                                                });
                                              }}
                                              aria-invalid={fieldErr ? "true" : undefined}
                                              aria-describedby={fieldErr ? errId : undefined}
                                              className={`w-16 h-8 px-1.5 text-center text-[13px] font-bold tnum bg-transparent focus:bg-white focus:outline-none transition-colors ${
                                                activeDragKey === field.key ? "text-[#2F65D9] bg-[#EFF5FF]" : "text-[#0F172A]"
                                              }`}
                                            />
                                            <button
                                              type="button"
                                              aria-label={`Increase ${field.label}`}
                                              onClick={() => stepNumberValue(field, 1)}
                                              className="settings-pressable w-7 h-8 flex items-center justify-center text-sm font-bold text-[#64748B] hover:text-[#0F172A] hover:bg-[#EBF0F7] cursor-pointer"
                                            >
                                              +
                                            </button>
                                          </div>

                                          {/* Interactive Slider + Baseline Default Tick */}
                                          {field.min !== undefined && field.max !== undefined && (() => {
                                            const num = Number(draftValues[field.key] ?? field.defaultValue);
                                            const span = Math.max(1e-9, field.max - field.min);
                                            const pct = Math.max(0, Math.min(100, ((num - field.min) / span) * 100));
                                            const defPct = Math.max(
                                              0,
                                              Math.min(100, ((Number(field.defaultValue) - field.min) / span) * 100)
                                            );
                                            return (
                                              <div className="relative flex-1 min-w-0 flex items-center py-2">
                                                <span
                                                  title={`Default: ${formatNumDisplay(Number(field.defaultValue), field.step)}`}
                                                  style={{ left: `${defPct.toFixed(1)}%` }}
                                                  className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-1 h-3 rounded-full bg-[#94A3B8]/55 z-0"
                                                  aria-hidden="true"
                                                />
                                                <input
                                                  type="range"
                                                  aria-label={`${field.label} slider`}
                                                  min={field.min}
                                                  max={field.max}
                                                  step={field.step ?? 1}
                                                  value={num}
                                                  style={{ "--range-pct": `${pct.toFixed(1)}%` } as React.CSSProperties}
                                                  onPointerDown={() => setActiveDragKey(field.key)}
                                                  onPointerUp={() => setActiveDragKey((cur) => (cur === field.key ? null : cur))}
                                                  onMouseDown={(e) => {
                                                    if (!tweakUnlocked) {
                                                      e.preventDefault();
                                                      guardFirstTweak(field.label, () => {});
                                                    }
                                                  }}
                                                  onChange={(e) => updateValue(field, Number(e.target.value))}
                                                  className="aperture-range relative z-10 w-full"
                                                />
                                              </div>
                                            );
                                          })()}

                                          {field.unit && (
                                            <span
                                              className={`text-[11px] font-semibold shrink-0 tnum transition-colors duration-150 ${
                                                activeDragKey === field.key ? "text-[#2F65D9]" : "text-[#64748B]"
                                              }`}
                                            >
                                              {field.unit}
                                            </span>
                                          )}
                                        </div>
                                      ) : (
                                        <input
                                          id={inputId}
                                          name={field.key}
                                          type="text"
                                          value={String(draftValues[field.key] ?? "")}
                                          onMouseDown={(e) => {
                                            if (!tweakUnlocked) {
                                              e.preventDefault();
                                              guardFirstTweak(field.label, () => {
                                                document.getElementById(inputId)?.focus();
                                              });
                                            }
                                          }}
                                          onChange={(e) => updateValue(field, e.target.value)}
                                          placeholder={field.placeholder || ""}
                                          autoComplete="off"
                                          autoCorrect="off"
                                          autoCapitalize="none"
                                          spellCheck={false}
                                          className={`w-full h-9 px-2.5 text-[13px] font-medium ${CONTROL_WELL}`}
                                        />
                                      )}

                                      {fieldErr && (
                                        <p id={errId} className="text-[11px] font-semibold text-[#B91C1C]">
                                          {fieldErr}
                                        </p>
                                      )}
                                            </div>
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        </div>
                      </fieldset>
                    );
                  })
                )}
                </div>

                {/* Animated Sticky Floating Save Dock (bidirectional glide in & glide out) */}
                <div
                  className="settings-dock-shell sticky bottom-4 z-30 pt-2"
                  data-open={changedValueKeys.length > 0 ? "true" : "false"}
                  aria-hidden={changedValueKeys.length === 0}
                >
                  <div
                    className={`${SLAB_3D} max-w-4xl mx-auto px-5 py-3 border-[#9DBDF3] bg-white/96 backdrop-blur-md flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[inset_0_1.5px_0_#FFFFFF,0_4px_0_#D8E2F4,0_20px_40px_-14px_rgba(15,23,42,0.22)]`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-[13px] font-bold text-[#0F172A] tnum">
                          {lastDockRef.current.count} pending change{lastDockRef.current.count === 1 ? "" : "s"}
                        </p>
                        <div className="hidden md:flex items-center gap-1">
                          {lastDockRef.current.keys.slice(0, 3).map((k) => (
                            <code
                              key={k}
                              className="text-[10.5px] font-semibold font-mono bg-[#EFF5FF] border border-[#C7DAFA] text-[#1D4ED8] rounded px-1.5 py-0.5"
                            >
                              {k}
                            </code>
                          ))}
                          {lastDockRef.current.keys.length > 3 && (
                            <span className="text-[11px] font-semibold text-[#64748B]">
                              +{lastDockRef.current.keys.length - 3} more
                            </span>
                          )}
                        </div>
                      </div>
                      <p className="text-[12px] font-medium text-[#475569] truncate">
                        Restart after save: {lastDockRef.current.services.join(", ")}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        tabIndex={changedValueKeys.length > 0 ? 0 : -1}
                        onClick={discardAllChanges}
                        disabled={saving || changedValueKeys.length === 0}
                        className="settings-pressable h-9 px-3.5 rounded-xl border border-[#DCE3EF] bg-white hover:bg-[#F8FAFC] text-[12px] font-semibold text-[#475569] cursor-pointer"
                      >
                        Discard
                      </button>
                      <button
                        type="submit"
                        tabIndex={changedValueKeys.length > 0 ? 0 : -1}
                        disabled={saving || !payload?.isLocalWorkspace || changedValueKeys.length === 0}
                        className="settings-pressable h-9 px-4 rounded-xl bg-[#2F65D9] hover:bg-[#2453BA] disabled:opacity-50 text-[12px] font-semibold text-white shadow-sm cursor-pointer"
                      >
                        {saving ? "Saving..." : "Save Changes"}
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            )}
          </div>
        </main>

        {/* Native Top-Layer First-Tweak Warning Modal Dialog */}
        <dialog
          ref={warnDialogRef}
          aria-labelledby="tweak-warn-title"
          closedby="closerequest"
          onCancel={(e) => {
            e.preventDefault();
            handleDialogClose();
          }}
          onClose={handleDialogClose}
          className="settings-warn-dialog"
        >
          <div className="p-6 sm:p-7">
            <div className="inline-flex items-center gap-2 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-[10.5px] font-bold uppercase tracking-[0.06em] text-amber-800 mb-3">
              Before You Customize Settings
            </div>
            <h1 id="tweak-warn-title" className="text-[18px] font-bold text-[#0F172A] tracking-[-0.02em]">
              Changing runtime credentials, limits, or sensitivity
            </h1>
            <p className="text-[13px] text-[#475569] mt-2 leading-relaxed">
              Modifying <strong className="text-[#0F172A]">{warnTriggerLabel || "settings"}</strong> moves away from
              safe free-tier defaults:
            </p>

            <ul className="mt-4 space-y-2 rounded-xl border border-[#E5EAF2] bg-[#FAFBFD] p-4 text-[13px] text-[#334155] leading-relaxed">
              <li>
                <strong>• X Account Locks:</strong> Shorter spacing or higher concurrency on single cookies raises lock
                risk.
              </li>
              <li>
                <strong>• AI Quota &amp; Spend:</strong> Larger batches or lower cache TTLs increase Gemini, Groq, and
                JEV usage.
              </li>
              <li>
                <strong>• DB &amp; Restart:</strong> Higher PG concurrency raises DB connections; saved edits apply on
                restart.
              </li>
            </ul>

            <div className="mt-6 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={handleDialogClose}
                className="settings-pressable min-h-[42px] px-4 rounded-xl border border-[#DCE3EF] bg-white hover:bg-[#F8FAFC] text-[13px] font-semibold text-[#1E293B] cursor-pointer"
              >
                Keep Current Settings
              </button>
              <button
                type="button"
                onClick={confirmUnlockAndProceed}
                className="settings-pressable min-h-[42px] px-5 rounded-xl bg-[#2F65D9] hover:bg-[#2453BA] text-[13px] font-semibold text-white shadow-sm cursor-pointer"
              >
                I Understand — Unlock Editing
              </button>
            </div>
          </div>
        </dialog>
      </div>
    </InfoPopoverContext.Provider>
  );
}
