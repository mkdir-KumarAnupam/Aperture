"use client";

import { memo, useEffect, useRef, useState } from "react";
import { seriesFor, RANGES, C, volOf, fmt } from "@/lib/core-data";

export const TrendChart = memo(function TrendChart({
  topic,
  range,
  region,
  forecast,
}: {
  topic: any;
  range: string;
  region: string;
  forecast: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const curveRefs = useRef<Array<{ slug: string; pathEl: SVGPathElement; forecastEls: SVGElement[]; baseStroke: number }>>([]);
  const pinnedIdxRef = useRef<number | null>(null);
  const activeIdxRef = useRef<number | null>(null);
  const totalBucketsRef = useRef<number>(12);
  const showAtIndexRef = useRef<((i: number, clientPos?: { x: number; y: number }, pinned?: boolean) => void) | null>(null);
  const clearReadoutRef = useRef<(() => void) | null>(null);

  const [tip, setTip] = useState<{ x: number; y: number; html: string } | null>(null);
  const [animKey, setAnimKey] = useState(0);
  const [focusedPlatform, setFocusedPlatform] = useState<string | null>(null);
  const [hoveredPlatform, setHoveredPlatform] = useState<string | null>(null);
  const [pinnedBucket, setPinnedBucket] = useState<{ idx: number; label: string } | null>(null);

  useEffect(() => {
    pinnedIdxRef.current = null;
    activeIdxRef.current = null;
    setPinnedBucket(null);
    setTip(null);
    setAnimKey((k) => k + 1);
  }, [topic?.id, range, region, forecast, focusedPlatform]);

  // Smooth curve spotlight on legend hover/focus without re-triggering SVG stroke animation
  useEffect(() => {
    if (focusedPlatform) return;
    curveRefs.current.forEach(({ slug, pathEl, forecastEls, baseStroke }) => {
      const isHighlighted = hoveredPlatform === slug;
      const isDimmed = hoveredPlatform !== null && !isHighlighted;
      pathEl.style.opacity = isDimmed ? "0.2" : "1";
      pathEl.setAttribute("stroke-width", String(isHighlighted ? baseStroke + 0.7 : baseStroke));
      forecastEls.forEach((fEl, idx) => {
        const targetOpacity = isDimmed ? (idx === 0 ? "0.14" : "0.02") : idx === 0 ? "0.68" : "0.06";
        fEl.style.opacity = targetOpacity;
      });
    });
  }, [hoveredPlatform, focusedPlatform]);

  useEffect(() => {
    const obs = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setAnimKey((k) => k + 1);
        }
      },
      { threshold: 0.1 }
    );
    if (containerRef.current) obs.observe(containerRef.current);

    const parentSection = containerRef.current?.closest("section");
    let mutObs: MutationObserver | null = null;
    if (parentSection) {
      mutObs = new MutationObserver(() => {
        if (parentSection.classList.contains("active-slide")) {
          setAnimKey((k) => k + 1);
        }
      });
      mutObs.observe(parentSection, { attributes: true, attributeFilter: ["class"] });
    }

    return () => {
      obs.disconnect();
      if (mutObs) mutObs.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!svgRef.current) return;
    const svg = svgRef.current;
    svg.innerHTML = "";
    curveRefs.current = [];

    const R = RANGES.find((r) => r.id === range) || RANGES[0];
    const realSeries = topic?.seriesByPlatform;
    const hasRealSeries = realSeries && Array.isArray(realSeries.labels) && realSeries.labels.length >= 2;
    const n = hasRealSeries ? realSeries.labels.length : R.n;
    const fc = 6;
    const total = forecast ? n + fc : n;

    // Generous left & vertical space for "100 pts" axis labels, diamond markers (y=245), and date labels (y=282)
    const L = 52;
    const T = 16;
    const W = 1000 - L - 16;
    const H = 214;
    const ZERO_Y = T + H; // 230

    const out: string[] = [];
    if (hasRealSeries) {
      out.push(...realSeries.labels);
    } else {
      const stepMins = ({ "1H": 5, "3H": 10, "6H": 15, "12H": 30 } as Record<string, number>)[range];
      for (let i = 0; i < R.n; i++) {
        if (stepMins) {
          const totalMins = 10 * 60 + i * stepMins;
          const hh = Math.floor(totalMins / 60) % 24;
          const mm = totalMins % 60;
          out.push(`${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`);
        } else if (range === "1D") {
          out.push(`${String(i).padStart(2, "0")}:00`);
        } else if (range === "7D") {
          out.push(`Sep ${9 + Math.floor(i / 4)}`);
        } else {
          out.push(
            `Aug ${18 + i}`.replace(/Aug (3[2-9]|4[0-7])/, (m, d) => "Sep " + (Number(d) - 31))
          );
        }
      }
    }
    const labels = out;
    const x = (i: number) => L + (i / Math.max(1, total - 1)) * W;
    const y = (v: number) => T + H - (v / 100) * H;

    const el = (t: string, a: any = {}) => {
      const e = document.createElementNS("http://www.w3.org/2000/svg", t);
      for (const k in a) e.setAttribute(k, a[k]);
      return e;
    };

    const defs = el("defs");
    svg.appendChild(defs);

    const platforms: Array<{ id: string; c: string; slug: string }> = [
      { id: "X (Twitter)", c: "var(--chart-x-stroke)", slug: "X" },
      { id: "Reddit", c: "#FF4500", slug: "Reddit" },
      { id: "Telegram", c: "#24A1DE", slug: "Telegram" },
      { id: "YouTube", c: "#FF0000", slug: "YouTube" },
    ];

    const focusedIdx = focusedPlatform ? platforms.findIndex((pl) => pl.slug === focusedPlatform) : -1;
    const activePlatformMeta = focusedIdx >= 0 ? platforms[focusedIdx] : null;

    const areaGrad = el("linearGradient", {
      id: "area-grad-main",
      x1: "0",
      y1: "0",
      x2: "0",
      y2: "1",
    });
    const areaColor = activePlatformMeta ? activePlatformMeta.c : "var(--ap-brand)";
    areaGrad.appendChild(el("stop", { offset: "0%", "stop-color": areaColor, "stop-opacity": "0.18" }));
    areaGrad.appendChild(el("stop", { offset: "100%", "stop-color": areaColor, "stop-opacity": "0.0" }));
    defs.appendChild(areaGrad);

    const rawCountsByPlatform: Array<Array<number | null> | null> = platforms.map((p) => {
      if (hasRealSeries && Array.isArray(realSeries.rawCounts?.[p.slug])) {
        return realSeries.rawCounts[p.slug];
      }
      return null;
    });

    const baseSeriesData: Array<Array<number | null>> = platforms.map((p) => {
      if (hasRealSeries && Array.isArray(realSeries[p.slug])) {
        const hist: Array<number | null> = realSeries[p.slug];
        const lastNonNull = [...hist].reverse().find((v): v is number => v !== null) ?? 0;
        const tail: number[] = Array.isArray(realSeries.forecastTail?.[p.slug])
          ? realSeries.forecastTail[p.slug]
          : new Array(6).fill(lastNonNull);
        return [...hist, ...tail];
      }
      return seriesFor(topic, range, region, p.slug);
    });

    const seriesData: Array<Array<number | null>> = platforms.map((p, pIdx) => {
      const base = baseSeriesData[pIdx];
      if (focusedIdx !== pIdx) return base;

      const rawHist = rawCountsByPlatform[pIdx];
      const baseHist = base.slice(0, n);
      const sourceHist = rawHist || baseHist;
      const ownPeak = Math.max(
        ...sourceHist.filter((v): v is number => v !== null && v !== undefined),
        0
      );
      if (ownPeak <= 0) {
        return base.map((v, idx) => (idx < n && v === null ? null : 0));
      }

      const rescaledHist = sourceHist.slice(0, n).map((v) =>
        v === null || v === undefined ? null : Math.round((v / ownPeak) * 100)
      );
      const basePeak = Math.max(
        ...baseHist.filter((v): v is number => v !== null && v !== undefined),
        0
      );
      const lastRescaled = [...rescaledHist].reverse().find((v): v is number => v !== null) ?? 0;
      const lastBase = [...baseHist].reverse().find((v): v is number => v !== null) ?? 0;
      const tail = base.slice(n, n + fc).map((v) => {
        const val = v ?? lastBase;
        if (basePeak > 0) {
          return Math.min(100, Math.max(0, Math.round((val / basePeak) * 100)));
        }
        return lastRescaled;
      });
      return [...rescaledHist, ...tail];
    });

    const totalHist: Array<number | null> = hasRealSeries && Array.isArray(realSeries.total)
      ? realSeries.total
      : seriesData[0].slice(0, n);

    // Highlight missing / un-collected ranges (consecutive null buckets) clearly instead of plotting 0
    let missingRunStart: number | null = null;
    for (let i = 0; i <= n; i++) {
      const isMissing = i < n && totalHist[i] === null;
      if (isMissing && missingRunStart === null) {
        missingRunStart = i;
      } else if (!isMissing && missingRunStart !== null) {
        const runEnd = Math.min(n - 1, i);
        const rx = x(missingRunStart);
        const rw = Math.max(8, x(runEnd) - rx);
        svg.appendChild(
          el("rect", {
            x: String(rx),
            y: String(T),
            width: String(rw),
            height: String(H),
            fill: "var(--chart-muted-band)",
            opacity: "0.9",
          })
        );
        svg.appendChild(
          el("line", {
            x1: String(rx),
            x2: String(rx + rw),
            y1: String(ZERO_Y),
            y2: String(ZERO_Y),
            stroke: "var(--chart-axis)",
            "stroke-width": "1.5",
            "stroke-dasharray": "4 4",
          })
        );
        if (rw >= 72) {
          const missTxt = el("text", {
            x: String(rx + rw / 2),
            y: String(T + H / 2),
            "text-anchor": "middle",
            "font-size": "10.5",
            fill: "var(--chart-axis-text)",
            "font-weight": "600",
          });
          missTxt.textContent = "No sample collected";
          svg.appendChild(missTxt);
        }
        missingRunStart = null;
      }
    }

    // Horizontal gridlines
    [0, 50, 100].forEach((g) => {
      svg.appendChild(
        el("line", {
          x1: L,
          x2: L + W,
          y1: y(g),
          y2: y(g),
          stroke: g === 0 ? "var(--chart-axis)" : "var(--chart-grid)",
          "stroke-width": g === 0 ? 1.5 : 1.25,
        })
      );
      const tx = el("text", {
        x: L - 12,
        y: y(g) + 4,
        "text-anchor": "end",
        "font-size": 11,
        fill: "var(--chart-axis-text)",
        "font-weight": "500",
      });
      tx.textContent = g === 0 ? "0" : `${g} pts`;
      svg.appendChild(tx);
    });

    // Vertical grids + axis labels placed cleanly clear below ZERO_Y and markers
    const step = Math.max(1, Math.ceil(n / 7));
    for (let i = 0; i < n; i += step) {
      svg.appendChild(
        el("line", {
          x1: x(i),
          x2: x(i),
          y1: T,
          y2: ZERO_Y,
          stroke: "var(--chart-grid)",
          "stroke-width": 1.25,
        })
      );
      const tx = el("text", {
        x: x(i),
        y: 282,
        "text-anchor": "middle",
        "font-size": 11,
        fill: "var(--chart-axis-text)",
        "font-weight": "500",
      });
      tx.textContent = labels[i];
      svg.appendChild(tx);
    }

    if (forecast) {
      svg.appendChild(
        el("rect", {
          x: x(n - 1),
          y: T,
          width: L + W - x(n - 1),
          height: H,
          fill: "var(--chart-muted-band)",
          rx: 4,
        })
      );
      const ft = el("text", {
        x: x(n - 1) + 10,
        y: T + 15,
        "font-size": 10,
        fill: "var(--chart-axis-text)",
        "font-weight": "700",
        "letter-spacing": "0.08em",
      });
      ft.textContent = "FORECAST MODEL";
      svg.appendChild(ft);
    }

    // Primary area gradient fill across contiguous non-null points
    const pPrimary = focusedPlatform
      ? seriesData[platforms.findIndex((pl) => pl.slug === focusedPlatform)] || totalHist
      : seriesData[0];

    const areaEls: SVGPathElement[] = [];
    let areaRun: Array<{ i: number; v: number }> = [];
    const flushArea = () => {
      if (areaRun.length >= 2) {
        const dStr =
          `M ${x(areaRun[0].i)} ${ZERO_Y} ` +
          areaRun.map((pt) => `L ${x(pt.i)} ${y(pt.v)}`).join(" ") +
          ` L ${x(areaRun[areaRun.length - 1].i)} ${ZERO_Y} Z`;
        const aEl = el("path", {
          d: dStr,
          fill: "url(#area-grad-main)",
          opacity: "0",
          style: "transition: opacity 1s ease 0.25s; pointer-events: none;",
        }) as SVGPathElement;
        svg.appendChild(aEl);
        areaEls.push(aEl);
      }
      areaRun = [];
    };
    for (let i = 0; i < n; i++) {
      const val = pPrimary[i];
      if (val !== null && val !== undefined) {
        areaRun.push({ i, v: val });
      } else {
        flushArea();
      }
    }
    flushArea();

    // Render platform curves with clean breaks over null gaps
    // When a platform is focused, plot only that platform rescaled 0-100 to its own peak
    platforms.forEach((p, pIdx) => {
      if (focusedIdx >= 0 && pIdx !== focusedIdx) return;

      const pData = seriesData[pIdx];
      const strokeW = focusedIdx === pIdx ? 3.25 : 2.75;

      let dParts: string[] = [];
      let inSegment = false;
      for (let i = 0; i < n; i++) {
        const val = pData[i];
        if (val !== null && val !== undefined) {
          dParts.push(`${inSegment ? "L" : "M"} ${x(i)} ${y(val)}`);
          inSegment = true;
        } else {
          inSegment = false;
        }
      }
      let pathEl: SVGPathElement | null = null;
      const forecastEls: SVGElement[] = [];

      if (dParts.length > 0) {
        pathEl = el("path", {
          d: dParts.join(" "),
          fill: "none",
          stroke: p.c,
          "stroke-width": strokeW,
          "stroke-linejoin": "round",
          "stroke-linecap": "round",
          opacity: "1",
          style: "transition: opacity 150ms cubic-bezier(0.23, 1, 0.32, 1), stroke-width 150ms ease;",
        }) as SVGPathElement;
        svg.appendChild(pathEl);

        const pathLength = pathEl.getTotalLength ? Math.ceil(pathEl.getTotalLength()) + 50 : 1400;
        pathEl.style.strokeDasharray = `${pathLength}`;
        pathEl.style.strokeDashoffset = `${pathLength}`;
        requestAnimationFrame(() => {
          if (!pathEl) return;
          pathEl.style.transition = `stroke-dashoffset 1.15s cubic-bezier(0.16, 1, 0.3, 1) ${pIdx * 0.12}s, opacity 150ms cubic-bezier(0.23, 1, 0.32, 1), stroke-width 150ms ease`;
          pathEl.style.strokeDashoffset = "0";
        });
      }

      if (forecast) {
        const lastHistVal = pData[n - 1] ?? 0;
        const tailSlice = [lastHistVal, ...pData.slice(n, n + fc).map((v) => v ?? lastHistVal)];
        const fD = tailSlice.map((v, i) => `${i === 0 ? "M" : "L"} ${x(n - 1 + i)} ${y(v)}`).join(" ");
        const forecastPath = el("path", {
          d: fD,
          fill: "none",
          stroke: p.c,
          "stroke-width": 2.25,
          "stroke-dasharray": "5 5",
          opacity: "0",
          "stroke-linecap": "round",
          style: `transition: opacity 0.6s ease ${0.85 + pIdx * 0.1}s;`,
        });
        svg.appendChild(forecastPath);
        forecastEls.push(forecastPath);

        const up = tailSlice
          .map((v, i) => `${i === 0 ? "M" : "L"} ${x(n - 1 + i)} ${y(Math.min(100, v + i * 1.8))}`)
          .join(" ");
        const dn = tailSlice
          .map((v, i) => `L ${x(n - 1 + i)} ${y(Math.max(0, v - i * 1.8))}`)
          .reverse()
          .join(" ");
        const forecastPolygon = el("path", {
          d: `${up} ${dn} Z`,
          fill: p.c,
          opacity: "0",
          style: `transition: opacity 0.6s ease ${0.85 + pIdx * 0.1}s;`,
        });
        svg.appendChild(forecastPolygon);
        forecastEls.push(forecastPolygon);

        requestAnimationFrame(() => {
          forecastPath.style.opacity = "0.68";
          forecastPolygon.style.opacity = "0.06";
        });
      }

      if (pathEl) {
        curveRefs.current.push({ slug: p.slug, pathEl, forecastEls, baseStroke: strokeW });
      }
    });

    requestAnimationFrame(() => {
      areaEls.forEach((a) => {
        a.style.opacity = "1";
      });
    });

    // Pulse beacon on the latest valid primary point
    let lastValidIdx = n - 1;
    while (lastValidIdx >= 0 && (pPrimary[lastValidIdx] === null || pPrimary[lastValidIdx] === undefined)) {
      lastValidIdx--;
    }
    if (lastValidIdx >= 0) {
      const lastX = x(lastValidIdx);
      const lastY = y(pPrimary[lastValidIdx] as number);
      const beaconRing = el("circle", {
        cx: String(lastX),
        cy: String(lastY),
        r: "8.5",
        fill: "none",
        stroke: areaColor,
        "stroke-width": "1.5",
        opacity: "0",
        class: "pulse-beacon",
        style: "transition: opacity 0.5s ease 1s; pointer-events: none;",
      });
      const beaconDot = el("circle", {
        cx: String(lastX),
        cy: String(lastY),
        r: "4.2",
        fill: areaColor,
        stroke: "var(--chart-dot-ring)",
        "stroke-width": "1.5",
        opacity: "0",
        style: "transition: opacity 0.5s ease 1s; pointer-events: none;",
      });
      svg.appendChild(beaconRing);
      svg.appendChild(beaconDot);
      requestAnimationFrame(() => {
        beaconRing.style.opacity = "0.6";
        beaconDot.style.opacity = "1";
      });
    }

    // Crosshair + pointer/keyboard/click-to-pin readout
    totalBucketsRef.current = total;

    const hv = el("line", {
      x1: "0",
      x2: "0",
      y1: String(T),
      y2: String(ZERO_Y),
      stroke: "var(--chart-axis)",
      "stroke-width": "1.5",
      "stroke-dasharray": "4 4",
      opacity: "0",
      style: "transition: opacity 120ms ease; pointer-events: none;",
    });
    svg.appendChild(hv);

    const dots = platforms.map((p) => {
      const dot = el("circle", {
        r: "4.2",
        fill: p.c,
        stroke: "var(--chart-dot-ring)",
        "stroke-width": "1.75",
        opacity: "0",
        style: "transition: opacity 120ms ease; pointer-events: none;",
      });
      svg.appendChild(dot);
      return dot;
    });

    const showAtIndex = (i: number, clientPos?: { x: number; y: number }, isPinned = false) => {
      const clamped = Math.max(0, Math.min(total - 1, i));
      activeIdxRef.current = clamped;
      hv.setAttribute("x1", String(x(clamped)));
      hv.setAttribute("x2", String(x(clamped)));
      hv.setAttribute("stroke", isPinned ? "var(--ap-brand)" : "var(--chart-axis)");
      hv.setAttribute("stroke-dasharray", isPinned ? "none" : "4 4");
      hv.setAttribute("opacity", "1");

      let tooltipRows = "";
      const isBucketMissing = clamped < n && totalHist[clamped] === null;

      if (isBucketMissing) {
        dots.forEach((d) => d.setAttribute("opacity", "0"));
        tooltipRows = `<p class="text-[11px] text-gray-500 dark:text-zinc-400 mt-1">No data collected in this window</p>`;
      } else {
        platforms.forEach((p, pIdx) => {
          const val = seriesData[pIdx][clamped];
          const rawCount = clamped < n ? rawCountsByPlatform[pIdx]?.[clamped] : null;
          const showDot = focusedIdx < 0 || focusedIdx === pIdx;
          if (showDot && val !== null && val !== undefined) {
            dots[pIdx].setAttribute("cx", String(x(clamped)));
            dots[pIdx].setAttribute("cy", String(y(val)));
            dots[pIdx].setAttribute("opacity", "1");
          } else {
            dots[pIdx].setAttribute("opacity", "0");
          }
          const idxStr = val !== null && val !== undefined ? String(Math.round(val)) : "—";
          const hasRaw = rawCount !== null && rawCount !== undefined;
          const rawText = hasRaw ? `${rawCount} post${rawCount === 1 ? "" : "s"}` : "";
          const valueHtml =
            focusedIdx >= 0 && focusedIdx !== pIdx && hasRaw
              ? `<span class="text-gray-500 dark:text-zinc-400 font-medium">${rawText}</span>`
              : hasRaw
                ? `<span class="text-gray-500 dark:text-zinc-400 font-medium">${rawText} · </span>${idxStr} pts`
                : `${idxStr} pts`;
          const rowHighlight = focusedIdx === pIdx ? "font-semibold text-gray-900 dark:text-zinc-100" : "text-gray-600 dark:text-zinc-300";
          tooltipRows += `<div class="flex justify-between items-center gap-4 mt-1.5 text-[11px]"><span class="flex items-center gap-1.5 ${rowHighlight}"><span class="w-2 h-1.5 rounded-xs" style="background:${p.c}"></span> ${p.id}</span><span class="font-bold text-gray-900 dark:text-zinc-100 tnum">${valueHtml}</span></div>`;
        });
      }

      const lbl = clamped < n ? labels[clamped] : `+${clamped - n + 1} ${R.step} ahead`;
      const svgRect = svg.getBoundingClientRect();
      const host = svg.parentElement!.getBoundingClientRect();
      const computedX = clientPos
        ? clientPos.x - host.left
        : svgRect.left - host.left + (x(clamped) / 1000) * svgRect.width;
      const computedY = clientPos ? clientPos.y - host.top : svgRect.top - host.top + 48;

      setTip({
        x: computedX,
        y: computedY,
        html: `<div class="flex items-center justify-between gap-3 mb-1.5 border-b border-gray-100 dark:border-zinc-700 pb-1.5"><p class="font-bold text-gray-700 dark:text-zinc-200">${lbl}${
          clamped >= n ? ' <span class="text-[#2F65D9] dark:text-[#7AA4FF] font-medium ml-1">· Predicted</span>' : ""
        }</p>${isPinned ? '<span class="text-[9.5px] font-bold uppercase tracking-wider text-[#2F65D9] dark:text-blue-300 bg-blue-50 dark:bg-blue-950/70 px-1.5 py-0.5 rounded">Pinned</span>' : ""}</div>${tooltipRows}`,
      });
    };

    const clearReadout = () => {
      hv.setAttribute("opacity", "0");
      dots.forEach((d) => d.setAttribute("opacity", "0"));
      activeIdxRef.current = null;
      setTip(null);
    };

    showAtIndexRef.current = showAtIndex;
    clearReadoutRef.current = clearReadout;

    // Timeline Spike Markers cleanly tucked between baseline (230) and axis labels (282)
    (topic.events || []).forEach((e: any, eIdx: number) => {
      const i = Math.max(0, Math.min(n - 1, Math.round(e.at * (n - 1))));
      const mX = x(i);
      const mY = ZERO_Y + 17; // 247 (well above y=282 labels)
      const m = el("polygon", {
        points: `${mX},${ZERO_Y + 10} ${mX + 6},${mY} ${mX},${ZERO_Y + 24} ${mX - 6},${mY}`,
        fill: C.blue,
        opacity: "0",
        class: "node cursor-pointer",
        style: `transform-origin: ${mX}px ${mY}px; transform: scale(0.65); transition: transform 350ms cubic-bezier(0.23, 1, 0.32, 1) ${
          0.55 + eIdx * 0.1
        }s, opacity 240ms ease ${0.55 + eIdx * 0.1}s;`,
      });
      m.addEventListener("mouseenter", (ev: any) => {
        m.style.transition = "transform 160ms cubic-bezier(0.23, 1, 0.32, 1), opacity 160ms ease";
        m.style.transform = "scale(1.24)";
        if (pinnedIdxRef.current !== null) return;
        const host = svg.parentElement!.getBoundingClientRect();
        setTip({
          x: ev.clientX - host.left,
          y: ev.clientY - host.top,
          html: `<p class="font-bold text-gray-900 dark:text-zinc-100 mb-1">${e.t}</p><p class="text-gray-600 dark:text-zinc-300">${labels[i]} · <span class="text-[#2F65D9] dark:text-[#7AA4FF] font-semibold">${e.v}</span></p><p class="text-[10px] text-gray-400 dark:text-zinc-500 mt-1">Click marker to pin breakdown</p>`,
        });
      });
      m.addEventListener("mouseleave", () => {
        m.style.transform = "scale(1)";
        if (pinnedIdxRef.current !== null) {
          showAtIndex(pinnedIdxRef.current, undefined, true);
        } else {
          setTip(null);
        }
      });
      m.addEventListener("click", (ev: any) => {
        ev.stopPropagation();
        if (pinnedIdxRef.current === i) {
          pinnedIdxRef.current = null;
          setPinnedBucket(null);
          clearReadout();
        } else {
          pinnedIdxRef.current = i;
          setPinnedBucket({ idx: i, label: labels[i] || `Step ${i + 1}` });
          showAtIndex(i, { x: ev.clientX, y: ev.clientY }, true);
        }
      });
      svg.appendChild(m);
      requestAnimationFrame(() => {
        m.style.opacity = "0.95";
        m.style.transform = "scale(1)";
      });
    });

    const over = el("rect", {
      x: String(L),
      y: String(T),
      width: String(W),
      height: String(H),
      fill: "transparent",
      style: "cursor: crosshair; touch-action: pan-y;",
    });
    svg.appendChild(over);

    const idxFromClientX = (clientX: number) => {
      const r = svg.getBoundingClientRect();
      const vx = ((clientX - r.left) / Math.max(1, r.width)) * 1000;
      return Math.max(0, Math.min(total - 1, Math.round(((vx - L) / W) * (total - 1))));
    };

    over.addEventListener("pointermove", (ev: any) => {
      if (pinnedIdxRef.current !== null) return;
      const i = idxFromClientX(ev.clientX);
      showAtIndex(i, { x: ev.clientX, y: ev.clientY }, false);
    });

    over.addEventListener("pointerdown", (ev: any) => {
      const i = idxFromClientX(ev.clientX);
      if (pinnedIdxRef.current === i) {
        pinnedIdxRef.current = null;
        setPinnedBucket(null);
        showAtIndex(i, { x: ev.clientX, y: ev.clientY }, false);
      } else {
        pinnedIdxRef.current = i;
        const lbl = i < n ? labels[i] : `+${i - n + 1} ${R.step}`;
        setPinnedBucket({ idx: i, label: lbl });
        showAtIndex(i, { x: ev.clientX, y: ev.clientY }, true);
      }
    });

    over.addEventListener("mouseleave", () => {
      if (pinnedIdxRef.current === null) {
        clearReadout();
      }
    });
  }, [topic, range, region, forecast, animKey, focusedPlatform]);

  const realSeries = topic?.seriesByPlatform;
  const hasRealSeries = realSeries && Array.isArray(realSeries.total) && realSeries.total.length >= 2;
  const R = RANGES.find((r) => r.id === range) || RANGES[0];
  const realN = hasRealSeries ? realSeries.total.length : R.n;
  const rawHist = hasRealSeries ? realSeries.total : seriesFor(topic, range, region);
  const cleanHist = rawHist.filter((v: number | null): v is number => v !== null);
  const d = hasRealSeries
    ? [
        ...cleanHist,
        ...(realSeries.forecastTail?.total ||
          new Array(6).fill(cleanHist[cleanHist.length - 1] ?? 0)),
      ]
    : seriesFor(topic, range, region);

  const peakSlice = d.slice(Math.max(0, cleanHist.length - 6), cleanHist.length + 6);
  const peakSpark = peakSlice
    .map((v: number, i: number, arr: number[]) => {
      const min = Math.min(...arr),
        max = Math.max(...arr),
        h = 11;
      return `${((i / Math.max(1, arr.length - 1)) * 18).toFixed(1)},${(h - ((v - min) / (max - min || 1)) * h).toFixed(1)}`;
    })
    .join(" ");

  const volSlice = cleanHist.length >= 2 ? cleanHist : [0, 0];
  const volSpark = volSlice
    .map((v: number, i: number, arr: number[]) => {
      const min = Math.min(...arr),
        max = Math.max(...arr),
        h = 11;
      return `${((i / Math.max(1, arr.length - 1)) * 18).toFixed(1)},${(h - ((v - min) / (max - min || 1)) * h).toFixed(1)}`;
    })
    .join(" ");

  const forecastPeakIndex =
    topic?.forecastData?.projectedPeakIndex ??
    Math.round(Math.max(...d.slice(Math.max(0, realN - 1), realN + 6), 0));

  const rangeDays = ({ "1H": 1, "3H": 1, "6H": 1, "12H": 1, "1D": 1, "7D": 7, "30D": 30 } as Record<string, number>)[range] || 30;
  const fallbackDaily = Math.max(
    1,
    Math.round((volOf(topic, null, region) / rangeDays) * 1.08)
  );
  const projectedDailyMentions = topic?.forecastData?.projectedDailyMentions ?? fallbackDaily;

  const legendItems = [
    { slug: "X", label: "X (Twitter)", color: "var(--chart-x-stroke)" },
    { slug: "Reddit", label: "Reddit", color: "#FF4500" },
    { slug: "Telegram", label: "Telegram", color: "#24A1DE" },
    { slug: "YouTube", label: "YouTube", color: "#FF0000" },
  ];

  const focusedRawArr: Array<number | null> | null =
    focusedPlatform && hasRealSeries && Array.isArray(realSeries?.rawCounts?.[focusedPlatform])
      ? realSeries.rawCounts[focusedPlatform]
      : null;
  const focusedRawPeak = focusedRawArr
    ? Math.max(...focusedRawArr.filter((v): v is number => v !== null && v !== undefined), 0)
    : null;
  const focusedMeta = legendItems.find((li) => li.slug === focusedPlatform) || null;

  return (
    <>
      {forecast && (
        <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 mb-4">
          <div className="bg-[#F4F6FA] dark:bg-[#141418] border border-[#DCE2EC] dark:border-[#25252C] px-3 py-1.5 rounded-xl flex items-center gap-2.5 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)]">
            <span className="flex items-center h-full">
              <svg width="18" height="11" className="overflow-visible">
                <polyline points={peakSpark} fill="none" stroke="var(--ap-brand)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="text-[#2F65D9] dark:text-[#7AA4FF] font-bold text-[10.5px] uppercase tracking-[0.06em]">
              Projected Peak:
            </span>
            <span className="text-gray-900 dark:text-zinc-100 font-bold text-[12px] tnum">
              {forecastPeakIndex} PTS
            </span>
          </div>
          <div className="bg-[#F4F6FA] dark:bg-[#141418] border border-[#DCE2EC] dark:border-[#25252C] px-3 py-1.5 rounded-xl flex items-center gap-2.5 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)]">
            <span className="flex items-center h-full">
              <svg width="18" height="11" className="overflow-visible">
                <polyline points={volSpark} fill="none" stroke="var(--ap-brand)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="text-[#2F65D9] dark:text-[#7AA4FF] font-bold text-[10.5px] uppercase tracking-[0.06em]">
              Projected:
            </span>
            <span className="text-gray-900 dark:text-zinc-100 font-bold text-[12px] tnum">
              {fmt(projectedDailyMentions)} MENTIONS/DAY
            </span>
          </div>
        </div>
      )}

      <div
        ref={containerRef}
        className="relative trends-plate-3d rounded-2xl px-2 sm:px-4 pt-3.5 pb-3 interactive-card"
      >
        {/* Interactive Platform Legend & Pin / Coverage Status */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-2 mb-1 border-b border-[#E6EAF2] dark:border-[#212127]">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Highlight or isolate platform curve">
            {legendItems.map((item) => {
              const active = focusedPlatform === item.slug;
              const isPreview = hoveredPlatform === item.slug && !focusedPlatform;
              return (
                <button
                  key={item.slug}
                  type="button"
                  onMouseEnter={() => setHoveredPlatform(item.slug)}
                  onMouseLeave={() => setHoveredPlatform((prev) => (prev === item.slug ? null : prev))}
                  onFocus={() => setHoveredPlatform(item.slug)}
                  onBlur={() => setHoveredPlatform((prev) => (prev === item.slug ? null : prev))}
                  onClick={() => {
                    setHoveredPlatform(null);
                    setFocusedPlatform(active ? null : item.slug);
                  }}
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer border active:scale-[0.97] transition-[transform,background-color,border-color,color,box-shadow] duration-150 ${
                    active
                      ? "bg-[#F4F6FA] dark:bg-[#1C1C24] border-[#CFD8E6] dark:border-[#33333D] text-gray-950 dark:text-zinc-100 shadow-2xs"
                      : isPreview
                        ? "bg-[#F4F6FA]/80 dark:bg-[#19191F] border-[#DCE2EC] dark:border-[#2B2B33] text-gray-950 dark:text-zinc-100"
                        : focusedPlatform
                          ? "border-transparent text-gray-400 dark:text-zinc-500 hover:text-gray-700 dark:hover:text-zinc-300"
                          : "border-transparent text-gray-600 dark:text-zinc-300 hover:bg-[#F4F6FA] dark:hover:bg-[#19191F]"
                  }`}
                >
                  <span
                    className={`rounded-full shrink-0 transition-[width,height] duration-150 ${
                      isPreview || active ? "w-3 h-[3px]" : "w-2.5 h-0.5"
                    }`}
                    style={{ backgroundColor: item.color }}
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {pinnedBucket && (
              <button
                type="button"
                onClick={() => {
                  pinnedIdxRef.current = null;
                  setPinnedBucket(null);
                  clearReadoutRef.current?.();
                }}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-gray-700 dark:text-zinc-200 bg-[#F4F6FA] dark:bg-[#19191F] hover:bg-[#E4E9F2] dark:hover:bg-[#22304A] border border-[#DCE2EC] dark:border-[#2B2B33] px-2 py-0.5 rounded-md cursor-pointer active:scale-[0.97] transition-[background-color,transform] duration-150 tnum"
                title="Clear pinned interval (Esc)"
              >
                <span>Pinned: {pinnedBucket.label}</span>
                <span className="font-bold text-gray-500 dark:text-zinc-400">×</span>
              </button>
            )}
            {focusedMeta && (
              <button
                type="button"
                onClick={() => setFocusedPlatform(null)}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#2F65D9] dark:text-[#7AA4FF] bg-[#EDF2FC] dark:bg-[#182135] hover:bg-[#DCE7FB] dark:hover:bg-[#1F3256] border border-[#C8D8F5] dark:border-[#2D4575] px-2 py-0.5 rounded-md cursor-pointer active:scale-[0.97] transition-[background-color,transform] duration-150 tnum"
              >
                <span>
                  {focusedRawPeak === 0
                    ? `No ${focusedMeta.label} posts in window`
                    : focusedRawPeak !== null
                      ? `Scaled to ${focusedMeta.label} peak (${focusedRawPeak} post${focusedRawPeak === 1 ? "" : "s"} max)`
                      : `Scaled to ${focusedMeta.label} 0–100 pts`}
                </span>
                <span className="font-bold">×</span>
              </button>
            )}
            {realSeries?.coverageStartLabel && !focusedMeta && !pinnedBucket && (
              <span className="text-[11px] font-medium text-gray-500 dark:text-zinc-400">
                {realSeries.coverageStartLabel}
              </span>
            )}
          </div>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-roledescription="interactive chart"
          aria-label="Interest over time chart. Use left and right arrow keys to step across time buckets, Enter to pin, and Escape to clear."
          onKeyDown={(e) => {
            const maxIdx = Math.max(0, totalBucketsRef.current - 1);
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              const cur = activeIdxRef.current ?? (e.key === "ArrowRight" ? -1 : maxIdx + 1);
              const next = e.key === "ArrowRight" ? Math.min(maxIdx, cur + 1) : Math.max(0, cur - 1);
              const keepPin = pinnedIdxRef.current !== null;
              if (keepPin) pinnedIdxRef.current = next;
              showAtIndexRef.current?.(next, undefined, keepPin);
            } else if (e.key === "Home") {
              e.preventDefault();
              const keepPin = pinnedIdxRef.current !== null;
              if (keepPin) pinnedIdxRef.current = 0;
              showAtIndexRef.current?.(0, undefined, keepPin);
            } else if (e.key === "End") {
              e.preventDefault();
              const keepPin = pinnedIdxRef.current !== null;
              if (keepPin) pinnedIdxRef.current = maxIdx;
              showAtIndexRef.current?.(maxIdx, undefined, keepPin);
            } else if (e.key === "Enter" || e.key === " ") {
              if (activeIdxRef.current === null) return;
              e.preventDefault();
              const idx = activeIdxRef.current;
              if (pinnedIdxRef.current === idx) {
                pinnedIdxRef.current = null;
                setPinnedBucket(null);
                showAtIndexRef.current?.(idx, undefined, false);
              } else {
                pinnedIdxRef.current = idx;
                const lbl = idx < realN ? (realSeries?.labels?.[idx] ?? `Step ${idx + 1}`) : `+${idx - realN + 1} ${R.step}`;
                setPinnedBucket({ idx, label: lbl });
                showAtIndexRef.current?.(idx, undefined, true);
              }
            } else if (e.key === "Escape") {
              pinnedIdxRef.current = null;
              setPinnedBucket(null);
              clearReadoutRef.current?.();
            }
          }}
          className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-[#2F65D9]/50"
        >
          <svg
            ref={svgRef}
            viewBox="0 0 1000 300"
            style={{ width: "100%", height: "auto", aspectRatio: "1000/300", overflow: "visible" }}
          />
        </div>

        <div className="flex items-center justify-between flex-wrap gap-2 mt-2 pt-2.5 border-t border-gray-100 dark:border-[#212127] px-2">
          <p className="text-[11.5px] text-gray-500 dark:text-zinc-400 font-medium flex items-center gap-2">
            <span className="w-2 h-2 rotate-45 bg-[#2F65D9] dark:bg-[#5B8DF9] inline-block shrink-0" aria-hidden="true" />
            Click chart or peak diamonds to pin · Hover legend to spotlight · ←/→ keys to scrub.
          </p>
          {realSeries?.total?.some((v: number | null) => v === null) && (
            <span className="text-[11px] text-gray-500 dark:text-zinc-400 font-medium flex items-center gap-1.5">
              <span className="w-4 border-t border-dashed border-slate-400 dark:border-zinc-500 inline-block" aria-hidden="true" />
              Shaded gaps indicate uncollected periods
            </span>
          )}
        </div>

        {tip && (
          <div
            className="absolute z-20 pointer-events-none bg-white/95 dark:bg-[#131317]/95 backdrop-blur-xs border border-gray-200 dark:border-[#282830] shadow-lg dark:shadow-2xl rounded-lg px-3 py-2 text-xs min-w-[155px] transition-[left,top,opacity,transform] duration-100 ease-out"
            style={{
              left: Math.max(12, Math.min(tip.x + 16, (containerRef.current?.clientWidth || 720) - 215)),
              top: Math.max(8, tip.y - 24),
            }}
            dangerouslySetInnerHTML={{ __html: tip.html }}
          />
        )}
      </div>
    </>
  );
});
