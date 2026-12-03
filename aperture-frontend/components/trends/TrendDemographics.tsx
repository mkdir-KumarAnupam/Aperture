"use client";

import { useEffect, useState, useRef } from "react";

const INFERENCE_SOURCE_LABELS: Record<string, string> = {
  llm_and_bio_inferred: "LLM + Bio Signals",
  llm_content_inferred: "LLM Content Analysis",
  bio_and_heuristic: "Bio Pronoun & Keyword Heuristic",
  platform_baseline_inferred: "Platform Audience Baseline",
};

const COHORT_ACCENTS = ["#1a73e8", "#3b82f6", "#475569", "#64748b", "#94a3b8"];

export function TrendDemographics({ topic }: { topic: any }) {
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
        { key: "Male", label: "Male", c: "#1a73e8" },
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
    const lCols = ["#3b82f6", "#10b981", "#f59e0b", "#ef4444"];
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
      className="bg-white p-6 sm:p-7 rounded-2xl border border-gray-200/90 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.05)] w-full overflow-hidden trend-demographics-card transition-shadow duration-300 hover:shadow-[0_8px_28px_-12px_rgba(15,23,42,0.09)]"
    >
      {/* Top Band: Age Brackets + Primary Language */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-7 md:gap-8 pb-6 border-b border-gray-100 items-stretch">
        {/* 1. Age Brackets */}
        <div className="flex flex-col justify-between h-full">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h3 className="text-[11px] font-bold text-gray-600 uppercase tracking-[0.12em] flex items-center gap-1.5 whitespace-nowrap">
              <svg className="w-3.5 h-3.5 text-[#1a73e8] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M16 8v8m-4-5v5m-4-2v2m-2 4h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span>Age Bracket Estimates</span>
            </h3>
            {hoveredAge ? (
              <span className="text-[11px] font-semibold text-[#1a73e8] whitespace-nowrap tnum">
                {hoveredAge}: {agesData.find((a) => a.label === hoveredAge)?.pct ?? 0}%
              </span>
            ) : maxAge ? (
              <span className="text-[11px] font-medium text-gray-500 whitespace-nowrap tnum">
                Peak: <span className="font-semibold text-gray-800">{maxAge.label}</span>
              </span>
            ) : null}
          </div>

          {agesData.length === 0 ? (
            <div className="my-auto py-8 text-center text-xs text-gray-500">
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
                      isHover ? "bg-[#F4F5F7]" : ""
                    }`}
                    style={{ opacity: isDimmed ? 0.52 : 1 }}
                  >
                    <div className="flex items-center justify-between mb-1.5 text-[11.5px]">
                      <div className="flex items-center gap-2">
                        <span className={`font-semibold ${isPeak || isHover ? "text-[#1a73e8]" : "text-gray-700"}`}>
                          {d.label}
                        </span>
                        {isPeak && (
                          <span className="text-[9px] font-bold uppercase tracking-wider text-[#1a73e8] bg-[#F4F5F7] px-1.5 py-0.5 rounded border border-gray-200 leading-none">
                            Peak
                          </span>
                        )}
                      </div>
                      <span className={`tnum ${isPeak || isHover ? "text-[#1a73e8] font-bold" : "text-gray-900 font-semibold"}`}>
                        {d.pct}%
                      </span>
                    </div>
                    <div className="bg-[#eef0f3] rounded-full w-full h-1.5 overflow-hidden">
                      <div
                        className={`rounded-full h-1.5 transition-all ${
                          isHover || isPeak ? "bg-[#1a73e8]" : "bg-[#1a73e8]/60"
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
        <div className="flex flex-col justify-between h-full md:border-l md:border-gray-100 md:pl-8 pt-6 md:pt-0 border-t md:border-t-0 border-gray-100">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h3 className="text-[11px] font-bold text-gray-600 uppercase tracking-[0.12em] flex items-center gap-1.5 whitespace-nowrap">
              <svg className="w-3.5 h-3.5 text-[#1a73e8] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129" />
              </svg>
              <span>Primary Language</span>
            </h3>
            {maxLang && (
              <span className="text-[11px] font-medium text-gray-500 whitespace-nowrap tnum">
                Dominant: <span className="font-semibold text-gray-800">{maxLang.label}</span>
              </span>
            )}
          </div>

          <div className="my-auto flex flex-col sm:flex-row items-center gap-6 py-1">
            <div className="relative w-36 h-36 shrink-0 lang-donut-container">
              <svg viewBox="0 0 100 100" className="w-full h-full transform -rotate-90">
                <circle cx="50" cy="50" r="40" fill="transparent" stroke="#eef0f3" strokeWidth="10.5" />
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
                <span className="text-[28px] font-extrabold text-gray-900 tnum leading-none mb-1 transition-all duration-200">
                  {hoveredLang ? langsData.find((l) => l.label === hoveredLang)?.pct : maxLang?.pct}%
                </span>
                <span className="text-[10px] font-bold text-gray-600 uppercase tracking-wider truncate max-w-[88px]">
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
                        ? "bg-white border-[#1a73e8]/45 shadow-2xs text-gray-950 font-semibold translate-x-0.5"
                        : "bg-[#F4F5F7] border-gray-200/75 text-gray-700 hover:bg-white"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: d.c }} />
                      <span className="truncate font-medium">{d.label}</span>
                    </span>
                    <span className="font-bold tnum text-gray-900 shrink-0">{d.pct}%</span>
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
              <h3 className="text-[11px] font-bold text-gray-600 uppercase tracking-[0.12em] flex items-center gap-1.5 whitespace-nowrap">
                <svg className="w-3.5 h-3.5 text-[#1a73e8] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197" />
                </svg>
                <span>Audience Split</span>
              </h3>
              {profilesAnalyzed > 0 && (
                <span className="text-[11px] font-medium text-gray-500 tnum">
                  Sample: {profilesAnalyzed} {profilesAnalyzed === 1 ? "profile" : "profiles"}
                </span>
              )}
            </div>

            {genderData.length > 0 ? (
              <div className="space-y-3.5">
                <div className="flex h-2.5 rounded-full overflow-hidden bg-[#eef0f3] gap-0.5 p-0.5">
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
                            ? "bg-white border-[#1a73e8]/45 shadow-2xs -translate-y-0.5"
                            : "border-gray-200/75 bg-[#F4F5F7] hover:bg-white"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-[11px] text-gray-600 font-medium">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: g.c }} />
                          <span className="truncate">{g.label}</span>
                        </div>
                        <p className="text-[15px] font-bold text-gray-900 tnum mt-0.5">{g.pct}%</p>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <p className="text-xs text-gray-500 py-4">Awaiting gender distribution signals.</p>
            )}
          </div>

          <p className="text-[11px] text-gray-500 mt-5 leading-relaxed">
            Age, gender &amp; cohorts estimated via <span className="text-gray-700 font-medium">{sourceLabel}</span>. Languages detected from live posts.
          </p>
        </div>

        {/* Bottom-Right: Interactive Page-Edge Bookmark Cohorts */}
        <div className="flex flex-col justify-between h-full md:border-l md:border-gray-100 md:pl-8 pt-6 md:pt-0 border-t md:border-t-0 border-gray-100">
          <div className="flex items-center justify-between gap-2 mb-3.5">
            <h3 className="text-[11px] font-bold text-gray-600 uppercase tracking-[0.12em] flex items-center gap-1.5 whitespace-nowrap">
              <svg className="w-3.5 h-3.5 text-[#1a73e8] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
              <span>Key Cohorts</span>
            </h3>
            <span className="text-[11px] font-medium text-gray-500">
              {activeCohort ? `Selected 0${(selectedCohortIdx ?? 0) + 1}` : "Click bookmark"}
            </span>
          </div>

          {cohorts.length === 0 ? (
            <div className="my-auto py-6 text-center text-xs text-gray-500">
              No cohorts inferred yet.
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
                    title={`${c.c} — click to inspect affinity rank`}
                    style={{
                      width: widthPct,
                      borderRightColor: isSelected ? "#1a73e8" : accent,
                      animationDelay: `${120 + i * 65}ms`,
                    }}
                    className={`ui-bookmark-in group relative flex items-center justify-between gap-3 pl-3.5 pr-5 py-2 rounded-l-xl border border-r-[4px] transition-all duration-200 cursor-pointer select-none text-left ${
                      isSelected
                        ? "bg-white border-[#1a73e8]/45 -translate-x-2 shadow-sm"
                        : "border-gray-200/80 bg-[#F4F5F7] hover:bg-white hover:-translate-x-1 hover:shadow-xs shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0 transition-transform duration-200 group-hover:scale-125"
                        style={{ backgroundColor: isSelected ? "#1a73e8" : accent }}
                        aria-hidden="true"
                      />
                      <span
                        className={`text-[12px] font-semibold truncate ${
                          isSelected ? "text-[#1a73e8]" : "text-gray-800 group-hover:text-gray-950"
                        }`}
                      >
                        {c.c}
                      </span>
                    </span>
                    <span
                      className={`text-[10.5px] font-semibold tnum shrink-0 ${
                        isSelected ? "text-[#1a73e8]" : "text-gray-500 group-hover:text-gray-700"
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
            <p className="mt-3 text-[11px] text-gray-600 bg-[#F4F5F7] border border-gray-200/80 rounded-lg px-3 py-1.5 leading-snug">
              Rank #0{(selectedCohortIdx ?? 0) + 1} cluster (<span className="font-semibold text-gray-900">{activeCohort.c}</span>) inferred via {sourceLabel}.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
