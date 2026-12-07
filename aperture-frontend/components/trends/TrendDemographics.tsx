"use client";

import { memo, useEffect, useState, useRef } from "react";

const INFERENCE_SOURCE_LABELS: Record<string, string> = {
  llm_and_bio_inferred: "LLM + Bio Signals",
  llm_content_inferred: "LLM Content Analysis",
  bio_and_heuristic: "Bio Pronoun & Keyword Heuristic",
  platform_baseline_inferred: "Platform Audience Baseline",
};

const COHORT_ACCENTS = ["#2F65D9", "#2F65D9", "#475569", "#64748b", "#94a3b8"];

export const TrendDemographics = memo(function TrendDemographics({ topic }: { topic: any }) {
  const [agesData, setAgesData] = useState<{ label: string; pct: number }[]>([]);
  const [genderData, setGenderData] = useState<{ label: string; pct: number; c: string }[]>([]);
  const [langsData, setLangsData] = useState<
    { label: string; pct: number; c: string; stroke: string; dashoffset: number }[]
  >([]);
  const [cohorts, setCohorts] = useState<{ c: string }[]>([]);
  const [hoveredLang, setHoveredLang] = useState<string | null>(null);
  const [hoveredAge, setHoveredAge] = useState<string | null>(null);
  const [hoveredGender, setHoveredGender] = useState<string | null>(null);
  const [selectedCohortIdx, setSelectedCohortIdx] = useState<number | null>(null);
  const [isFilled, setIsFilled] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelectedCohortIdx(null);
    setHoveredAge(null);
    setHoveredGender(null);
    setHoveredLang(null);
  }, [topic?.id]);

  useEffect(() => {
    let fillTimer: NodeJS.Timeout | null = null;
    const parentSection = containerRef.current?.closest("section");

    const triggerFill = () => {
      if (fillTimer) clearTimeout(fillTimer);
      setIsFilled(false);
      fillTimer = setTimeout(() => {
        setIsFilled(true);
      }, 220);
    };

    const resetFill = () => {
      if (fillTimer) clearTimeout(fillTimer);
      setIsFilled(false);
    };

    const obs = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting && !document.body.classList.contains("presentation-mode")) {
          triggerFill();
        }
      },
      { threshold: 0.1 }
    );
    if (containerRef.current) obs.observe(containerRef.current);

    let mutObs: MutationObserver | null = null;
    if (parentSection) {
      if (parentSection.classList.contains("active-slide")) {
        triggerFill();
      }

      mutObs = new MutationObserver(() => {
        if (parentSection.classList.contains("active-slide")) {
          triggerFill();
        } else if (document.body.classList.contains("presentation-mode")) {
          resetFill();
        }
      });
      mutObs.observe(parentSection, { attributes: true, attributeFilter: ["class"] });
    }

    return () => {
      if (fillTimer) clearTimeout(fillTimer);
      obs.disconnect();
      if (mutObs) mutObs.disconnect();
    };
  }, []);

  useEffect(() => {
    const ages = ["13–17", "18–24", "25–34", "35–44", "45+"];
    if (topic?.ageDistribution && typeof topic.ageDistribution === "object") {
      setAgesData(ages.map((lbl) => ({ label: lbl, pct: Number(topic.ageDistribution[lbl] ?? 0) })));
    } else {
      setAgesData([]);
    }

    if (topic?.genderDistribution && typeof topic.genderDistribution === "object") {
      const genderMeta = [
        { key: "Male", label: "Male", c: "#2F65D9" },
        { key: "Female", label: "Female", c: "#64748b" },
        { key: "Unspecified", label: "Other", c: "#d4d0c5" },
      ];
      setGenderData(
        genderMeta
          .map((g) => ({ label: g.label, pct: Number(topic.genderDistribution[g.key] ?? 0), c: g.c }))
          .filter((g) => g.pct > 0)
      );
    } else {
      setGenderData([]);
    }

    const langs = ["Hindi", "English", "Hinglish", "Regional"];
    const lCols = ["#2F65D9", "#10b981", "#f59e0b", "#ef4444"];
    let lPct: number[] = [0, 0, 0, 0];
    if (Array.isArray(topic?.languages) && topic.languages.length > 0) {
      const byLabel = new Map<string, number>(
        topic.languages.map((l: { label: string; pct: number }) => [l.label, Number(l.pct || 0)])
      );
      lPct = langs.map((lbl) => byLabel.get(lbl) ?? 0);
      const total = lPct.reduce((a, b) => a + b, 0);
      if (total !== 100 && total > 0) {
        lPct[0] += 100 - total;
      }
    }

    const C = 2 * Math.PI * 40;
    let offset = 0;
    const lData = lPct.map((pct, i) => {
      const L = (pct / 100) * C;
      const gap = pct > 0 ? 3 : 0;
      const strokeL = Math.max(0, L - gap);
      const stroke = `${strokeL} ${C - strokeL}`;
      const c = lCols[i];
      const dashoffset = -offset;
      offset += L;
      return { label: langs[i], pct, c, stroke, dashoffset };
    });
    setLangsData(lData);

    const cPool = Array.isArray(topic?.cohorts) && topic.cohorts.length > 0 ? topic.cohorts.slice(0, 5) : [];
    setCohorts(cPool.map((c: string) => ({ c })));
  }, [topic.id, topic.ageDistribution, topic.genderDistribution, topic.cohorts, topic.languages]);

  const maxLang = langsData.reduce(
    (prev, current) => (prev && prev.pct > current.pct ? prev : current),
    langsData[0]
  );
  const maxAge =
    agesData.length > 0
      ? agesData.reduce((prev, current) => (prev && prev.pct > current.pct ? prev : current), agesData[0])
      : null;
  const sourceKey = String(topic?.demoMeta?.inferenceSource || "");
  const sourceLabel = INFERENCE_SOURCE_LABELS[sourceKey] || "Heuristic & Content Inference";
  const profilesAnalyzed = Number(topic?.demoMeta?.profilesAnalyzed || 0);
  const activeCohort = selectedCohortIdx !== null ? cohorts[selectedCohortIdx] : null;

  return (
    <div
      ref={containerRef}
      className="trends-plate-3d p-6 sm:p-7 rounded-2xl w-full overflow-hidden trend-demographics-card transition-shadow duration-300"
    >
      {/* Top Band: Age Brackets + Primary Language */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-7 md:gap-8 pb-6 border-b border-[#E6EAF2] dark:border-[#212127] items-stretch">
        {/* 1. Age Brackets */}
        <div className="flex flex-col justify-between h-full">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h3 className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.10em] whitespace-nowrap">
              Age Bracket Estimates
            </h3>
            {hoveredAge ? (
              <span className="text-[11px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] whitespace-nowrap tnum">
                {hoveredAge}: {agesData.find((a) => a.label === hoveredAge)?.pct ?? 0}%
              </span>
            ) : maxAge ? (
              <span className="text-[11px] font-medium text-gray-500 dark:text-zinc-400 whitespace-nowrap tnum">
                Peak: <span className="font-semibold text-gray-800 dark:text-zinc-100">{maxAge.label}</span>
              </span>
            ) : null}
          </div>

          {agesData.length === 0 ? (
            <div className="my-auto py-8 text-center text-xs text-gray-500 dark:text-zinc-400">
              Awaiting demographic sample.
            </div>
          ) : (
            <div className="space-y-2.5 w-full my-auto demo-age-container">
              {agesData.map((d, i) => {
                const isPeak = maxAge && d.label === maxAge.label;
                const isHover = hoveredAge === d.label;
                const isDimmed = hoveredAge && hoveredAge !== d.label;
                return (
                  <div
                    key={i}
                    onMouseEnter={() => setHoveredAge(d.label)}
                    onMouseLeave={() => setHoveredAge(null)}
                    className={`rounded-lg px-2 py-1 -mx-2 cursor-pointer transition-all duration-200 ${
                      isHover ? "bg-[#F4F6FA] dark:bg-[#1A1A20]" : ""
                    }`}
                    style={{ opacity: isDimmed ? 0.52 : 1 }}
                  >
                    <div className="flex items-center justify-between mb-1.5 text-[11.5px]">
                      <div className="flex items-center gap-2">
                        <span className={`font-semibold ${isPeak || isHover ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-gray-700 dark:text-zinc-300"}`}>
                          {d.label}
                        </span>
                        {isPeak && (
                          <span className="text-[9px] font-bold uppercase tracking-wider text-[#2F65D9] dark:text-[#7AA4FF] bg-[#F4F6FA] dark:bg-[#192133] px-1.5 py-0.5 rounded border border-[#DCE2EC] dark:border-[#2B406E] leading-none">
                            Peak
                          </span>
                        )}
                      </div>
                      <span className={`tnum ${isPeak || isHover ? "text-[#2F65D9] dark:text-[#7AA4FF] font-bold" : "text-gray-900 dark:text-zinc-100 font-semibold"}`}>
                        {d.pct}%
                      </span>
                    </div>
                    <div className="bg-[#EEF1F6] dark:bg-[#1C1C23] rounded-full w-full h-1.5 overflow-hidden">
                      <div
                        className={`rounded-full h-1.5 transition-all ${
                          isHover || isPeak ? "bg-[#2F65D9] dark:bg-[#5B8DF9]" : "bg-[#2F65D9]/60 dark:bg-[#5B8DF9]/60"
                        }`}
                        style={{
                          width: isFilled ? `${d.pct}%` : "0%",
                          transition: isFilled
                            ? `width 1.05s cubic-bezier(0.16, 1, 0.3, 1) ${i * 65}ms, background-color 0.2s ease`
                            : "none",
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 2. Primary Language: Side-by-Side Donut + Vertical Ledger */}
        <div className="flex flex-col justify-between h-full md:border-l md:border-[#E6EAF2] dark:md:border-[#212127] md:pl-8 pt-6 md:pt-0 border-t md:border-t-0 border-[#E6EAF2] dark:border-[#212127]">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h3 className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.10em] whitespace-nowrap">
              Primary Language
            </h3>
            {maxLang && (
              <span className="text-[11px] font-medium text-gray-500 dark:text-zinc-400 whitespace-nowrap tnum">
                Dominant: <span className="font-semibold text-gray-800 dark:text-zinc-100">{maxLang.label}</span>
              </span>
            )}
          </div>

          <div className="my-auto flex flex-col sm:flex-row items-center gap-6 py-1">
            <div className="relative w-36 h-36 shrink-0 lang-donut-container">
              <svg viewBox="0 0 100 100" className="w-full h-full transform -rotate-90">
                <circle cx="50" cy="50" r="40" fill="transparent" stroke="var(--donut-track)" strokeWidth="10.5" />
                {langsData.map((d, i) => (
                  <circle
                    key={i}
                    cx="50"
                    cy="50"
                    r="40"
                    fill="transparent"
                    stroke={d.c}
                    strokeWidth={hoveredLang === d.label ? 13 : 10.5}
                    strokeDasharray={d.stroke}
                    strokeDashoffset={isFilled ? d.dashoffset : 251.327}
                    strokeLinecap="round"
                    opacity={hoveredLang && hoveredLang !== d.label ? 0.28 : 1}
                    className="donut-segment transition-all duration-700 ease-out cursor-pointer"
                    onMouseEnter={() => setHoveredLang(d.label)}
                    onMouseLeave={() => setHoveredLang(null)}
                  />
                ))}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-[28px] font-extrabold text-gray-900 dark:text-zinc-100 tnum leading-none mb-1 transition-all duration-200">
                  {hoveredLang ? langsData.find((l) => l.label === hoveredLang)?.pct : maxLang?.pct}%
                </span>
                <span className="text-[10px] font-bold text-gray-600 dark:text-zinc-400 uppercase tracking-wider truncate max-w-[88px]">
                  {hoveredLang || maxLang?.label}
                </span>
              </div>
            </div>

            <div className="flex-1 w-full space-y-1.5">
              {langsData.map((d, i) => {
                const isActive = hoveredLang === d.label;
                return (
                  <div
                    key={i}
                    onMouseEnter={() => setHoveredLang(d.label)}
                    onMouseLeave={() => setHoveredLang(null)}
                    className={`flex items-center justify-between gap-3 px-3 py-1.5 rounded-xl border text-[12px] cursor-pointer transition-all duration-150 ${
                      isActive
                        ? "bg-[#FFFFFF] dark:bg-[#1B1B22] border-[#2F65D9]/45 dark:border-[#5B8DF9]/55 shadow-2xs text-gray-950 dark:text-zinc-100 font-semibold translate-x-0.5"
                        : "bg-[#F4F6FA]/85 dark:bg-[#121216]/90 border-[#DCE2EC]/85 dark:border-[#25252C] text-gray-700 dark:text-zinc-300 hover:bg-[#FFFFFF] dark:hover:bg-[#18181D]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: d.c }} />
                      <span className="truncate font-medium">{d.label}</span>
                    </span>
                    <span className="font-bold tnum text-gray-900 dark:text-zinc-100 shrink-0">{d.pct}%</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Band: Audience Split & Attribution (left) + Interactive Page-Edge Bookmarks (right) */}
      <div className="pt-6 grid grid-cols-1 md:grid-cols-2 gap-7 md:gap-8 items-stretch">
        {/* Bottom-Left: Interactive Gender Split & Signal Attribution */}
        <div className="flex flex-col justify-between h-full">
          <div>
            <div className="flex items-center justify-between gap-2 mb-4">
              <h3 className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.10em] whitespace-nowrap">
                Audience Split
              </h3>
              {profilesAnalyzed > 0 && (
                <span className="text-[11px] font-medium text-gray-500 dark:text-zinc-400 tnum">
                  Based on {profilesAnalyzed} {profilesAnalyzed === 1 ? "profile" : "profiles"}
                </span>
              )}
            </div>

            {genderData.length > 0 ? (
              <div className="space-y-3.5">
                <div className="flex h-2.5 rounded-full overflow-hidden bg-[#EEF1F6] dark:bg-[#1B1B22] gap-0.5 p-0.5">
                  {genderData.map((g) => {
                    const isHover = hoveredGender === g.label;
                    const isDim = hoveredGender && hoveredGender !== g.label;
                    return (
                      <div
                        key={g.label}
                        onMouseEnter={() => setHoveredGender(g.label)}
                        onMouseLeave={() => setHoveredGender(null)}
                        className="h-full rounded-full transition-all duration-200 cursor-pointer"
                        style={{
                          width: `${g.pct}%`,
                          backgroundColor: g.c,
                          opacity: isDim ? 0.35 : 1,
                          transform: isHover ? "scaleY(1.25)" : "scaleY(1)",
                        }}
                        title={`${g.label}: ${g.pct}% (inferred)`}
                      />
                    );
                  })}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {genderData.map((g) => {
                    const isHover = hoveredGender === g.label;
                    return (
                      <div
                        key={g.label}
                        onMouseEnter={() => setHoveredGender(g.label)}
                        onMouseLeave={() => setHoveredGender(null)}
                        className={`rounded-xl border px-3 py-2 cursor-pointer transition-all duration-150 ${
                          isHover
                            ? "bg-[#FFFFFF] dark:bg-[#1B1B22] border-[#2F65D9]/45 dark:border-[#5B8DF9]/55 shadow-2xs -translate-y-0.5"
                            : "border-[#DCE2EC]/85 dark:border-[#25252C] bg-[#F4F6FA]/85 dark:bg-[#121216]/90 hover:bg-[#FFFFFF] dark:hover:bg-[#18181D]"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-[11px] text-gray-600 dark:text-zinc-400 font-medium">
                          <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: g.c }} />
                          <span className="truncate">{g.label}</span>
                        </div>
                        <p className="text-[15px] font-bold text-gray-900 dark:text-zinc-100 tnum mt-0.5">{g.pct}%</p>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <p className="text-xs text-gray-500 dark:text-zinc-400 py-4">Not enough profile clues yet.</p>
            )}
          </div>

          <p className="text-[11px] text-gray-500 dark:text-zinc-400 mt-5 leading-relaxed">
            Age, gender, and interests estimated from public bios. Languages come directly from live posts.
          </p>
        </div>

        {/* Bottom-Right: Interactive Page-Edge Bookmark Cohorts */}
        <div className="flex flex-col justify-between h-full md:border-l md:border-[#E6EAF2] dark:md:border-[#212127] md:pl-8 pt-6 md:pt-0 border-t md:border-t-0 border-[#E6EAF2] dark:border-[#212127]">
          <div className="flex items-center justify-between gap-2 mb-3.5">
            <h3 className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.10em] whitespace-nowrap">
              Main Interests
            </h3>
            <span className="text-[11px] font-medium text-gray-500 dark:text-zinc-400">
              {activeCohort ? `Group 0${(selectedCohortIdx ?? 0) + 1}` : "Click tab"}
            </span>
          </div>

          {cohorts.length === 0 ? (
            <div className="my-auto py-6 text-center text-xs text-gray-500 dark:text-zinc-400">
              No interest groups found yet.
            </div>
          ) : (
            <div className="flex flex-col items-end justify-center gap-2 my-auto -mr-6 sm:-mr-7">
              {cohorts.map((c, i) => {
                const accent = COHORT_ACCENTS[i % COHORT_ACCENTS.length];
                const widths = ["92%", "82%", "88%", "78%", "85%"];
                const widthPct = widths[i % widths.length];
                const isSelected = selectedCohortIdx === i;
                return (
                  <button
                    type="button"
                    key={i}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedCohortIdx(isSelected ? null : i)}
                    title={`${c.c} — click for details`}
                    style={{
                      width: widthPct,
                      borderRightColor: isSelected ? "var(--ap-brand)" : accent,
                      animationDelay: `${120 + i * 65}ms`,
                    }}
                    className={`ui-bookmark-in group relative flex items-center justify-between gap-3 pl-3.5 pr-5 py-2 rounded-l-xl border border-r-[4px] transition-all duration-200 cursor-pointer select-none text-left ${
                      isSelected
                        ? "bg-white dark:bg-[#1B1B22] border-[#2F65D9]/45 dark:border-[#5B8DF9]/55 -translate-x-2 shadow-sm"
                        : "border-gray-200/80 dark:border-[#25252C] bg-[#F4F5F7] dark:bg-[#131317] hover:bg-white dark:hover:bg-[#19191F] hover:-translate-x-1 hover:shadow-xs shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={`text-[12px] font-semibold truncate ${
                          isSelected ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-gray-800 dark:text-zinc-200 group-hover:text-gray-950 dark:group-hover:text-white"
                        }`}
                      >
                        {c.c}
                      </span>
                    </span>
                    <span
                      className={`text-[10.5px] font-semibold tnum shrink-0 ${
                        isSelected ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-gray-500 dark:text-zinc-400 group-hover:text-gray-700 dark:group-hover:text-zinc-200"
                      }`}
                    >
                      0{i + 1}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeCohort && (
            <p className="mt-3 text-[11px] text-gray-600 dark:text-zinc-300 bg-[#F4F5F7] dark:bg-[#141419] border border-gray-200/80 dark:border-[#25252C] rounded-lg px-3 py-1.5 leading-snug">
              Top group #0{(selectedCohortIdx ?? 0) + 1}: <span className="font-semibold text-gray-900 dark:text-zinc-100">{activeCohort.c}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
});
