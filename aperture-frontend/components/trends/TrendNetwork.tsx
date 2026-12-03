"use client";

import { useEffect, useState, useRef, useMemo, useCallback, useId } from "react";
import { rng, hash } from "@/lib/data";
import { PlatformIcon } from "./PlatformIcon";

type CascadeTier = "origin" | "catalyst" | "hub";
type KolRole = "kol" | "bridge" | "seed" | "participant";
type NodeSentiment = "positive" | "negative" | "mixed" | "neutral";
type GraphLens = "segments" | "sentiment";
type PlaybackSpeed = 0.5 | 1 | 2;

interface NetworkNode {
  id: string;
  keyId: number;
  label: string;
  displayName?: string;
  avatarUrl?: string | null;
  verified?: boolean;
  bio?: string | null;
  x: number;
  y: number;
  r: number;
  c: string;
  step: number;
  platform: string;
  tier: CascadeTier;
  kolRole: KolRole;
  segmentId: string;
  segmentLabel: string;
  sentiment: NodeSentiment;
  influenceScore: number;
  pagerank: number;
  betweenness: number;
  followers: number;
  engagement: number;
  degree: number;
  inDegree: number;
  outDegree: number;
  firstSeenAt: string | null;
  samplePost?: string | null;
}

interface NetworkEdge {
  s: NetworkNode;
  tg: NetworkNode;
  sIdx: number;
  tIdx: number;
  step: number;
  type: string;
  weight?: number;
  isExplicit?: boolean;
  crossSegment?: boolean;
}

interface SegmentMeta {
  id: string;
  label: string;
  xCenter: number;
  colWidth: number;
  firstSeenAt: string | null;
  relativeTime: string;
  step: number;
  nodeCount: number;
  kolCount: number;
  totalFollowers: number;
  sentimentMix: { positive: number; mixed: number; negative: number; neutral: number };
  dominantSentiment: NodeSentiment;
  topKol: string | null;
}

interface SegmentFlow {
  fromId: string;
  fromLabel: string;
  toId: string;
  toLabel: string;
  explicitLinks: number;
  step: number;
}

interface EdgeGeometry {
  d: string;
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  ex: number;
  ey: number;
  approxLen: number;
}

const SENTIMENT_COLORS: Record<
  NodeSentiment,
  { fill: string; stroke: string; text: string; bar: string; badge: string; label: string }
> = {
  positive: {
    fill: "#16a34a",
    stroke: "#15803d",
    text: "#ffffff",
    bar: "#16a34a",
    badge: "bg-emerald-50 text-emerald-700 border-emerald-200",
    label: "Positive",
  },
  mixed: {
    fill: "#f59e0b",
    stroke: "#d97706",
    text: "#ffffff",
    bar: "#f59e0b",
    badge: "bg-amber-50 text-amber-800 border-amber-200",
    label: "Mixed",
  },
  neutral: {
    fill: "#ffffff",
    stroke: "#94a3b8",
    text: "#334155",
    bar: "#cbd5e1",
    badge: "bg-gray-50 text-gray-600 border-gray-200",
    label: "Neutral",
  },
  negative: {
    fill: "#dc2626",
    stroke: "#b91c1c",
    text: "#ffffff",
    bar: "#dc2626",
    badge: "bg-red-50 text-red-700 border-red-200",
    label: "Critical",
  },
};

function fmtCount(n: number): string {
  if (!n || n <= 0) return "0";
  if (n >= 1e6) {
    const v = (n / 1e6).toFixed(1);
    return (v.endsWith(".0") ? v.slice(0, -2) : v) + "M";
  }
  if (n >= 1e3) {
    const v = (n / 1e3).toFixed(1);
    return (v.endsWith(".0") ? v.slice(0, -2) : v) + "K";
  }
  return Math.round(n).toString();
}

function roleBadgeMeta(role: KolRole, tier: CascadeTier) {
  if (role === "kol" || tier === "hub") {
    return {
      label: "Key Opinion Leader",
      shortLabel: "KOL",
      badgeClass: "bg-blue-50/90 text-[#1a73e8] border-blue-200/80",
      fill: "#1a73e8",
      stroke: "#1557b0",
      ring: "#bfdbfe",
      text: "#ffffff",
      selectedFill: "#0f4cbd",
      selectedStroke: "#0f4cbd",
      selectedText: "#ffffff",
      halo: "#1a73e8",
    };
  }
  if (role === "bridge") {
    return {
      label: "Segment Bridge",
      shortLabel: "Bridge",
      badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
      fill: "#ffffff",
      stroke: "#16a34a",
      ring: "#bbf7d0",
      text: "#0f172a",
      selectedFill: "#16a34a",
      selectedStroke: "#15803d",
      selectedText: "#ffffff",
      halo: "#16a34a",
    };
  }
  if (role === "seed" || tier === "origin") {
    return {
      label: "Origin Seed",
      shortLabel: "Seed",
      badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
      fill: "#fef3c7",
      stroke: "#d97706",
      ring: "#fde68a",
      text: "#92400e",
      selectedFill: "#d97706",
      selectedStroke: "#b45309",
      selectedText: "#ffffff",
      halo: "#f59e0b",
    };
  }
  return {
    label: "Network Participant",
    shortLabel: "Participant",
    badgeClass: "bg-gray-50 text-gray-600 border-gray-200/80",
    fill: "#ffffff",
    stroke: "#cbd5e1",
    ring: "#e2e8f0",
    text: "#334155",
    selectedFill: "#1e293b",
    selectedStroke: "#0f172a",
    selectedText: "#ffffff",
    halo: "#1a73e8",
  };
}

function edgeColorForType(type: string, isHighlighted: boolean, crossSegment?: boolean): string {
  if (isHighlighted) return "#1a73e8";
  const t = (type || "").toLowerCase();
  if (t === "reply") return "#1a73e8";
  if (t === "quote" || t === "repost") return "#16a34a";
  if (t === "follow") return "#7c3aed";
  if (crossSegment) return "#64748b";
  return "#94a3b8";
}

function getMonogram(label: string, displayName?: string): string {
  const tryExtract = (input?: string) => {
    if (!input) return "";
    const stripped = input.replace(/^[@#]+/, "").trim();
    const parts = stripped
      .split(/[\s._-]+/)
      .map((p) => p.replace(/[^a-zA-Z0-9]/g, ""))
      .filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    const clean = stripped.replace(/[^a-zA-Z0-9]/g, "");
    if (clean.length >= 2) return clean.slice(0, 2).toUpperCase();
    return clean.toUpperCase();
  };
  const fromDisplay = tryExtract(displayName);
  if (fromDisplay.length >= 2) return fromDisplay;
  const fromLabel = tryExtract(label);
  if (fromLabel.length >= 2) return fromLabel;
  return fromDisplay || fromLabel || "?";
}

function getVisualRadius(node: NetworkNode, scale: number): number {
  const base =
    node.kolRole === "kol" || node.tier === "hub"
      ? Math.max(16, Math.min(19.5, node.r + 2.5))
      : node.kolRole === "bridge"
        ? 14.5
        : Math.max(12.5, Math.min(15, node.r + 2.5));
  return Math.round(base * scale * 10) / 10;
}

function buildEdgeGeometry(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  targetRadius: number,
  curveOffset: number
): EdgeGeometry {
  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy) || 1;
  const pad = targetRadius + 6;
  const ex = tx - (dx / dist) * pad;
  const ey = ty - (dy / dist) * pad;
  const mx = (sx + ex) / 2;
  const my = (sy + ey) / 2;
  const nx = -dy / dist;
  const ny = dx / dist;
  const cx = mx + nx * curveOffset;
  const cy = my + ny * curveOffset;
  const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
  const chord = Math.hypot(ex - sx, ey - sy);
  const hull = Math.hypot(cx - sx, cy - sy) + Math.hypot(ex - cx, ey - cy);
  const approxLen = Math.max(10, (chord + hull) / 2);
  return { d, sx, sy, cx, cy, ex, ey, approxLen };
}

function evalQuadBezier(g: EdgeGeometry, t: number): { x: number; y: number } {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  const x = inv * inv * g.sx + 2 * inv * clamped * g.cx + clamped * clamped * g.ex;
  const y = inv * inv * g.sy + 2 * inv * clamped * g.cy + clamped * clamped * g.ey;
  return { x, y };
}

function easeOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - x, 3);
}

function AccountAvatar({
  node,
  lens,
  size = 34,
  failedAvatars,
  onAvatarError,
}: {
  node: NetworkNode;
  lens: GraphLens;
  size?: number;
  failedAvatars: Set<string>;
  onAvatarError: (url: string) => void;
}) {
  const roleStyle = roleBadgeMeta(node.kolRole, node.tier);
  const sentStyle = SENTIMENT_COLORS[node.sentiment] || SENTIMENT_COLORS.neutral;
  const fill = lens === "sentiment" ? sentStyle.fill : roleStyle.fill;
  const stroke = lens === "sentiment" ? sentStyle.stroke : roleStyle.stroke;
  const textCol = lens === "sentiment" ? sentStyle.text : roleStyle.text;
  const initials = getMonogram(node.label, node.displayName);
  const showPhoto = Boolean(node.avatarUrl && !failedAvatars.has(node.avatarUrl));

  return (
    <div
      className="relative shrink-0 rounded-full flex items-center justify-center"
      style={{
        width: size,
        height: size,
        backgroundColor: fill,
        border: `1.5px solid ${stroke}`,
        color: textCol,
      }}
    >
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={node.avatarUrl!}
          alt={node.displayName || node.label}
          className="w-full h-full rounded-full object-cover"
          onError={() => onAvatarError(node.avatarUrl!)}
        />
      ) : (
        <span
          className="font-bold tracking-tight select-none"
          style={{ fontSize: Math.max(10, Math.round(size * 0.34)) }}
        >
          {initials}
        </span>
      )}
      <span className="absolute -bottom-0.5 -right-0.5 ring-2 ring-white rounded-full">
        <PlatformIcon platform={node.platform} size="xs" shape="circle" className="!w-3.5 !h-3.5" />
      </span>
    </div>
  );
}

export function TrendNetwork({
  topic,
  range,
  sectionPrefix,
}: {
  topic: any;
  range: string;
  sectionPrefix?: React.ReactNode;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const modalTitleId = `${uid}-visualize-title`;

  const [nodes, setNodes] = useState<NetworkNode[]>([]);
  const [edges, setEdges] = useState<NetworkEdge[]>([]);
  const [segments, setSegments] = useState<SegmentMeta[]>([]);
  const [segmentFlows, setSegmentFlows] = useState<SegmentFlow[]>([]);

  const [lens, setLens] = useState<GraphLens>("segments");

  const [netStep, setNetStep] = useState<number>(100);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [hoveredEdgeIdx, setHoveredEdgeIdx] = useState<number | null>(null);
  const [hoveredSegId, setHoveredSegId] = useState<string | null>(null);
  const [selectedSegId, setSelectedSegId] = useState<string | null>(null);
  const playRafRef = useRef<number | null>(null);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pointerDownOutsideRef = useRef<boolean>(false);
  const vizRafRef = useRef<number | null>(null);
  const [isVisualizeOpen, setIsVisualizeOpen] = useState<boolean>(false);
  const [vizProgress, setVizProgress] = useState<number>(100);
  const [isVizPlaying, setIsVizPlaying] = useState<boolean>(false);
  const [vizSpeed, setVizSpeed] = useState<PlaybackSpeed>(1);
  const [vizHoveredIdx, setVizHoveredIdx] = useState<number | null>(null);
  const [vizSelectedIdx, setVizSelectedIdx] = useState<number | null>(null);
  const [vizHoveredEdgeIdx, setVizHoveredEdgeIdx] = useState<number | null>(null);

  const [failedAvatars, setFailedAvatars] = useState<Set<string>>(() => new Set());
  const markAvatarFailed = useCallback((url: string) => {
    setFailedAvatars((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  useEffect(() => {
    setHoveredIdx(null);
    setSelectedIdx(null);
    setHoveredEdgeIdx(null);
    setHoveredSegId(null);
    setSelectedSegId(null);
    setVizHoveredIdx(null);
    setVizSelectedIdx(null);
    setVizHoveredEdgeIdx(null);

    const realNet = topic?.networkGraph;
    if (realNet && Array.isArray(realNet.nodes) && realNet.nodes.length > 0) {
      const mappedNodes: NetworkNode[] = realNet.nodes.map((n: any, idx: number) => ({
        ...n,
        keyId: idx,
        avatarUrl: n.avatarUrl || null,
        verified: Boolean(n.verified),
        bio: n.bio || null,
        tier: n.tier || (idx === 0 ? "origin" : n.r >= 11 ? "hub" : "catalyst"),
        kolRole: n.kolRole || (n.tier === "hub" ? "kol" : n.tier === "origin" ? "seed" : "participant"),
        segmentId: n.segmentId || (n.tier === "hub" ? "media" : n.tier === "origin" ? "community" : "creators"),
        segmentLabel:
          n.segmentLabel ||
          (n.tier === "hub" ? "Media & News" : n.tier === "origin" ? "Grassroots Community" : "Creators & Voices"),
        sentiment: n.sentiment || "neutral",
        influenceScore: Number(n.influenceScore || Math.round(n.r * 5)),
        pagerank: Number(n.pagerank || 0),
        betweenness: Number(n.betweenness || 0),
        followers: Number(n.followers || 0),
        engagement: Number(n.engagement || 0),
        degree: Number(n.degree || 0),
        inDegree: Number(n.inDegree || 0),
        outDegree: Number(n.outDegree || 0),
        firstSeenAt: n.firstSeenAt || null,
      }));
      const mappedEdges: NetworkEdge[] = (realNet.edges || [])
        .map((e: any) => {
          const s = mappedNodes[e.sIdx];
          const tg = mappedNodes[e.tIdx];
          if (!s || !tg) return null;
          return {
            s,
            tg,
            sIdx: e.sIdx,
            tIdx: e.tIdx,
            step: e.step ?? 0,
            type: e.type || "mention",
            weight: e.weight || 1,
            isExplicit: Boolean(e.isExplicit ?? true),
            crossSegment: Boolean(e.crossSegment ?? s.segmentId !== tg.segmentId),
          };
        })
        .filter(Boolean) as NetworkEdge[];

      const defaultSegments: SegmentMeta[] =
        Array.isArray(realNet.segments) && realNet.segments.length > 0
          ? realNet.segments
          : [
              {
                id: "community",
                label: "Grassroots Community",
                xCenter: 140,
                colWidth: 230,
                firstSeenAt: null,
                relativeTime: "T+0m",
                step: 0,
                nodeCount: mappedNodes.filter((n) => n.tier === "origin").length,
                kolCount: 0,
                totalFollowers: 0,
                sentimentMix: { positive: 1, mixed: 1, negative: 0, neutral: 1 },
                dominantSentiment: "neutral",
                topKol: null,
              },
              {
                id: "creators",
                label: "Creators & Amplifiers",
                xCenter: 380,
                colWidth: 240,
                firstSeenAt: null,
                relativeTime: "T+2h",
                step: 35,
                nodeCount: mappedNodes.filter((n) => n.tier === "catalyst").length,
                kolCount: 1,
                totalFollowers: 0,
                sentimentMix: { positive: 2, mixed: 1, negative: 0, neutral: 1 },
                dominantSentiment: "positive",
                topKol: null,
              },
              {
                id: "media",
                label: "Media & High-Reach KOLs",
                xCenter: 620,
                colWidth: 230,
                firstSeenAt: null,
                relativeTime: "T+5h",
                step: 70,
                nodeCount: mappedNodes.filter((n) => n.tier === "hub").length,
                kolCount: mappedNodes.filter((n) => n.tier === "hub").length,
                totalFollowers: 0,
                sentimentMix: { positive: 2, mixed: 1, negative: 0, neutral: 1 },
                dominantSentiment: "positive",
                topKol: null,
              },
            ];

      setNodes(mappedNodes);
      setEdges(mappedEdges);
      setSegments(defaultSegments);
      setSegmentFlows(Array.isArray(realNet.segmentFlows) ? realNet.segmentFlows : []);
      setNetStep(100);
      return;
    }

    // Deterministic preview fallback when API graph is absent
    const r = rng(hash(String(topic?.id || "trend") + range));
    const fallbackSegs: { id: string; label: string; x: number; rel: string; sMin: number; sMax: number; sent: NodeSentiment }[] = [
      { id: "community", label: "Grassroots Community", x: 140, rel: "T+0m", sMin: 0, sMax: 24, sent: "mixed" },
      { id: "creators", label: "Creators & Analysts", x: 380, rel: "T+3h", sMin: 32, sMax: 66, sent: "positive" },
      { id: "media", label: "Media & News", x: 620, rel: "T+8h", sMin: 70, sMax: 95, sent: "positive" },
    ];
    const platNames = ["x", "reddit", "telegram"];
    const mockNodes: NetworkNode[] = [];
    fallbackSegs.forEach((cfg, sIdx) => {
      const cnt = sIdx === 1 ? 6 : 5;
      for (let i = 0; i < cnt; i++) {
        const y = Math.round(70 + (i / Math.max(1, cnt - 1)) * 235);
        const x = Math.round(cfg.x + (i % 2 === 0 ? -20 : 20));
        const fol = sIdx === 2 ? Math.round(300_000 + r() * 4_000_000) : sIdx === 1 ? Math.round(12_000 + r() * 90_000) : Math.round(250 + r() * 2500);
        const tier: CascadeTier = sIdx === 2 ? "hub" : sIdx === 0 ? "origin" : "catalyst";
        const kolRole: KolRole = sIdx === 2 ? "kol" : sIdx === 1 && i < 2 ? "bridge" : sIdx === 0 && i === 0 ? "seed" : "participant";
        const idx = mockNodes.length;
        mockNodes.push({
          id: `mock_${idx}`,
          keyId: idx,
          label: `${cfg.id}_${Math.floor(100 + r() * 899)}`,
          avatarUrl: null,
          verified: sIdx === 2 && fol > 1_000_000,
          x,
          y,
          r: sIdx === 2 ? 15 : 11,
          c: sIdx === 2 ? "#1a73e8" : sIdx === 0 ? "#fbbc04" : "#5f6368",
          step: Math.round(cfg.sMin + (i / Math.max(1, cnt - 1)) * (cfg.sMax - cfg.sMin)),
          platform: platNames[Math.floor(r() * platNames.length)],
          tier,
          kolRole,
          segmentId: cfg.id,
          segmentLabel: cfg.label,
          sentiment: cfg.sent,
          influenceScore: sIdx === 2 ? 78 : sIdx === 1 ? 52 : 28,
          pagerank: Number((4 + r() * 8).toFixed(2)),
          betweenness: sIdx === 1 ? 0.14 : 0,
          followers: fol,
          engagement: Math.round(40 + r() * 300),
          degree: 2,
          inDegree: sIdx === 0 ? 0 : 1,
          outDegree: sIdx === 2 ? 0 : 1,
          firstSeenAt: null,
        });
      }
    });
    const mockEdges: NetworkEdge[] = [];
    for (let i = 0; i < 5; i++) {
      mockEdges.push({
        s: mockNodes[i],
        tg: mockNodes[5 + i],
        sIdx: i,
        tIdx: 5 + i,
        step: mockNodes[5 + i].step,
        type: i % 2 === 0 ? "reply" : "mention",
        isExplicit: true,
        crossSegment: true,
      });
      mockEdges.push({
        s: mockNodes[5 + i],
        tg: mockNodes[11 + i],
        sIdx: 5 + i,
        tIdx: 11 + i,
        step: mockNodes[11 + i].step,
        type: "mention",
        isExplicit: true,
        crossSegment: true,
      });
    }
    setNodes(mockNodes);
    setEdges(mockEdges);
    setSegments(
      fallbackSegs.map((s) => ({
        id: s.id,
        label: s.label,
        xCenter: s.x,
        colWidth: 235,
        firstSeenAt: null,
        relativeTime: s.rel,
        step: s.sMin,
        nodeCount: 5,
        kolCount: s.id === "media" ? 5 : 1,
        totalFollowers: 0,
        sentimentMix: { positive: 2, mixed: 2, negative: 0, neutral: 1 },
        dominantSentiment: s.sent,
        topKol: null,
      }))
    );
    setSegmentFlows([
      { fromId: "community", fromLabel: "Grassroots Community", toId: "creators", toLabel: "Creators & Analysts", explicitLinks: 5, step: 32 },
      { fromId: "creators", fromLabel: "Creators & Analysts", toId: "media", toLabel: "Media & News", explicitLinks: 5, step: 70 },
    ]);
    setNetStep(100);
  }, [topic?.id, topic?.networkGraph, range]);

  useEffect(() => {
    if (!isPlaying) {
      if (playRafRef.current) cancelAnimationFrame(playRafRef.current);
      return;
    }
    let lastTs = performance.now();
    const durationMs = 5500;
    const tick = (now: number) => {
      const dt = Math.min(80, now - lastTs);
      lastTs = now;
      let done = false;
      setNetStep((prev) => {
        const next = prev + (dt / durationMs) * 100;
        if (next >= 100) {
          done = true;
          return 100;
        }
        return next;
      });
      if (done) {
        setIsPlaying(false);
        return;
      }
      playRafRef.current = requestAnimationFrame(tick);
    };
    playRafRef.current = requestAnimationFrame(tick);
    return () => {
      if (playRafRef.current) cancelAnimationFrame(playRafRef.current);
    };
  }, [isPlaying]);

  useEffect(() => {
    if (!isVisualizeOpen || !isVizPlaying) {
      if (vizRafRef.current) cancelAnimationFrame(vizRafRef.current);
      return;
    }
    let lastTs = performance.now();
    const baseDurationMs = 10_500;
    const tick = (now: number) => {
      const dt = Math.min(64, now - lastTs);
      lastTs = now;
      let finished = false;
      setVizProgress((prev) => {
        const next = prev + (dt / baseDurationMs) * 100 * vizSpeed;
        if (next >= 100) {
          finished = true;
          return 100;
        }
        return next;
      });
      if (finished) {
        setIsVizPlaying(false);
        return;
      }
      vizRafRef.current = requestAnimationFrame(tick);
    };
    vizRafRef.current = requestAnimationFrame(tick);
    return () => {
      if (vizRafRef.current) cancelAnimationFrame(vizRafRef.current);
    };
  }, [isVisualizeOpen, isVizPlaying, vizSpeed]);

  const handlePlay = () => {
    setNetStep(0);
    setIsPlaying(true);
  };

  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    setIsPlaying(false);
    setNetStep(parseFloat(e.target.value));
  };

  const openVisualizeMode = () => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (playRafRef.current) cancelAnimationFrame(playRafRef.current);
    setIsPlaying(false);
    dlg.returnValue = "";
    if (!dlg.open) {
      dlg.showModal();
    }
    setIsVisualizeOpen(true);
    setVizHoveredIdx(null);
    setVizSelectedIdx(null);
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      setVizProgress(100);
      setIsVizPlaying(false);
    } else {
      setVizProgress(0);
      setIsVizPlaying(true);
    }
  };

  const closeVisualizeMode = () => {
    const dlg = dialogRef.current;
    setIsVizPlaying(false);
    setIsVisualizeOpen(false);
    if (dlg && dlg.open) {
      dlg.close();
    }
  };

  const handleDialogClose = () => {
    setIsVizPlaying(false);
    setIsVisualizeOpen(false);
  };

  const handleDialogPointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    const dlg = dialogRef.current;
    if (!dlg) return;
    const rect = dlg.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    pointerDownOutsideRef.current = !inside;
  };

  const handleDialogPointerUp = (e: React.PointerEvent<HTMLDialogElement>) => {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    if (!pointerDownOutsideRef.current) return;
    pointerDownOutsideRef.current = false;
    const dlg = dialogRef.current;
    if (!dlg) return;
    const rect = dlg.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inside) {
      closeVisualizeMode();
    }
  };

  const handleVizScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    setIsVizPlaying(false);
    setVizProgress(parseFloat(e.target.value));
  };

  const handleVizRestart = () => {
    setVizSelectedIdx(null);
    setVizHoveredIdx(null);
    setVizProgress(0);
    setIsVizPlaying(true);
  };

  const computeNeighborhoodForGraph = useCallback(
    (
      fKeyId: number | null,
      fEdgeIdx: number | null,
      fSegId: string | null,
      graphNodes: NetworkNode[],
      graphEdges: NetworkEdge[]
    ) => {
      const cNodes = new Set<number>();
      const cEdges = new Set<number>();
      if (fEdgeIdx !== null && graphEdges[fEdgeIdx]) {
        cEdges.add(fEdgeIdx);
        cNodes.add(graphEdges[fEdgeIdx].s.keyId);
        cNodes.add(graphEdges[fEdgeIdx].tg.keyId);
        return { cNodes, cEdges, hasFocus: true };
      }
      if (fKeyId !== null) {
        cNodes.add(fKeyId);
        graphEdges.forEach((e, i) => {
          if (e.s.keyId === fKeyId || e.tg.keyId === fKeyId) {
            cEdges.add(i);
            cNodes.add(e.s.keyId);
            cNodes.add(e.tg.keyId);
          }
        });
        return { cNodes, cEdges, hasFocus: true };
      }
      if (fSegId !== null) {
        graphNodes.forEach((n) => {
          if (n.segmentId === fSegId) cNodes.add(n.keyId);
        });
        graphEdges.forEach((e, i) => {
          if (e.s.segmentId === fSegId || e.tg.segmentId === fSegId) {
            cEdges.add(i);
            cNodes.add(e.s.keyId);
            cNodes.add(e.tg.keyId);
          }
        });
        return { cNodes, cEdges, hasFocus: true };
      }
      return { cNodes, cEdges, hasFocus: false };
    },
    []
  );

  // Connected-first minimalist inline backbone: up to 3 segments, ~9 connected accounts, organic network coordinates
  const inlineBackbone = useMemo(() => {
    if (nodes.length === 0) {
      return { nodes: [] as NetworkNode[], edges: [] as NetworkEdge[], segments: [] as SegmentMeta[] };
    }
    const segPool =
      segments.length <= 3
        ? segments
        : [segments[0], segments[Math.floor(segments.length / 2)], segments[segments.length - 1]];
    const pickedSegIds = new Set(segPool.map((s) => s.id));
    const chosenKeyIds = new Set<number>();
    const segCounts = new Map<string, number>();

    const tryAdd = (n: NetworkNode | undefined, maxPerSeg = 3) => {
      if (!n) return false;
      if (!pickedSegIds.has(n.segmentId)) return false;
      if (chosenKeyIds.has(n.keyId)) return true;
      const cur = segCounts.get(n.segmentId) || 0;
      if (cur >= maxPerSeg || chosenKeyIds.size >= 9) return false;
      chosenKeyIds.add(n.keyId);
      segCounts.set(n.segmentId, cur + 1);
      return true;
    };

    // 1. Pull real cross-segment & high-influence connected edge pairs FIRST so columns visibly connect!
    const intraPoolEdges = edges
      .filter((e) => pickedSegIds.has(e.s.segmentId) && pickedSegIds.has(e.tg.segmentId))
      .sort((a, b) => {
        const crossA = a.s.segmentId !== a.tg.segmentId ? 1 : 0;
        const crossB = b.s.segmentId !== b.tg.segmentId ? 1 : 0;
        return crossB * 20 + b.tg.influenceScore - (crossA * 20 + a.tg.influenceScore);
      });

    for (const e of intraPoolEdges) {
      if (chosenKeyIds.size >= 7) break;
      const sCnt = segCounts.get(e.s.segmentId) || 0;
      const tCnt = segCounts.get(e.tg.segmentId) || 0;
      if (sCnt < 3 && tCnt < 3) {
        tryAdd(e.tg, 3);
        tryAdd(e.s, 3);
      }
    }

    // 2. Ensure each segment's top KOL and earliest seed anchor are represented
    segPool.forEach((seg) => {
      const members = nodes.filter((n) => n.segmentId === seg.id).sort((a, b) => b.influenceScore - a.influenceScore);
      if (members[0]) tryAdd(members[0], 3);
      const earliest = members.filter((n) => n.kolRole === "seed")[0] || members[members.length - 1];
      if (earliest) tryAdd(earliest, 3);
    });

    // 3. Top up cleanly to 3 per segment
    segPool.forEach((seg) => {
      const members = nodes.filter((n) => n.segmentId === seg.id).sort((a, b) => b.influenceScore - a.influenceScore);
      for (const m of members) {
        if ((segCounts.get(seg.id) || 0) >= 3) break;
        tryAdd(m, 3);
      }
    });

    // Organic, breathable node coordinates inside inline 760x260 canvas (headers sit cleanly in HTML above!)
    const colW = Math.round(720 / Math.max(1, segPool.length));
    const positionedSegs: SegmentMeta[] = segPool.map((seg, idx) => ({
      ...seg,
      xCenter: Math.round(20 + colW * (idx + 0.5)),
      colWidth: colW,
    }));

    const positionedNodes: NetworkNode[] = [];
    const nodeByKeyId = new Map<number, NetworkNode>();
    positionedSegs.forEach((seg, segIdx) => {
      const members = nodes
        .filter((n) => chosenKeyIds.has(n.keyId) && n.segmentId === seg.id)
        .sort((a, b) => b.influenceScore - a.influenceScore);
      const count = Math.max(1, members.length);
      const organicYPresets: Record<number, number[][]> = {
        1: [[126], [122], [130]],
        2: [[68, 184], [62, 178], [74, 190]],
        3: [
          [58, 134, 210],
          [70, 148, 216],
          [60, 138, 212],
        ],
      };
      const organicXOffsets: Record<number, number[][]> = {
        1: [[0], [0], [0]],
        2: [[-24, 24], [-22, 22], [-24, 24]],
        3: [
          [-26, 28, -16],
          [-22, 26, -18],
          [22, -26, 16],
        ],
      };
      const yArr = organicYPresets[Math.min(3, count)]?.[segIdx % 3] || [122];
      const xArr = organicXOffsets[Math.min(3, count)]?.[segIdx % 3] || [0];

      members.forEach((m, i) => {
        const y = yArr[i] ?? Math.round(56 + (i / Math.max(1, count - 1)) * 156);
        const x = seg.xCenter + (xArr[i] ?? 0);
        const cloned: NetworkNode = { ...m, x: Math.round(x), y };
        positionedNodes.push(cloned);
        nodeByKeyId.set(cloned.keyId, cloned);
      });
    });

    const positionedEdges: NetworkEdge[] = edges
      .map((e) => {
        const s = nodeByKeyId.get(e.s.keyId);
        const tg = nodeByKeyId.get(e.tg.keyId);
        if (!s || !tg) return null;
        return { ...e, s, tg };
      })
      .filter(Boolean) as NetworkEdge[];

    return { nodes: positionedNodes, edges: positionedEdges, segments: positionedSegs };
  }, [nodes, edges, segments]);

  // Expanded view keeps all 24 nodes cleanly remapped into an uncluttered HTML-headered 880x360 canvas
  const expandedLayout = useMemo(() => {
    if (nodes.length === 0) {
      return { nodes: [] as NetworkNode[], edges: [] as NetworkEdge[], segments: [] as SegmentMeta[] };
    }
    const segCount = Math.max(1, segments.length);
    const colW = Math.round(840 / segCount);
    const expSegs: SegmentMeta[] = segments.map((s, idx) => ({
      ...s,
      xCenter: Math.round(20 + colW * (idx + 0.5)),
      colWidth: colW,
    }));

    const expNodes: NetworkNode[] = [];
    const nodeByKeyId = new Map<number, NetworkNode>();
    expSegs.forEach((seg) => {
      const segMembers = nodes
        .filter((n) => n.segmentId === seg.id)
        .sort((a, b) => b.influenceScore - a.influenceScore);
      const count = Math.max(1, segMembers.length);
      const topY = 44;
      const bottomY = 304;
      const xStagger = segCount >= 4 ? 26 : 34;
      segMembers.forEach((m, i) => {
        const y = count === 1 ? (topY + bottomY) / 2 : Math.round(topY + (i / (count - 1)) * (bottomY - topY));
        const x = seg.xCenter + (count > 2 ? (i % 2 === 0 ? -1 : 1) * xStagger : 0);
        const cloned: NetworkNode = { ...m, x: Math.round(x), y };
        expNodes.push(cloned);
        nodeByKeyId.set(cloned.keyId, cloned);
      });
    });

    const expEdges: NetworkEdge[] = edges
      .map((e) => {
        const s = nodeByKeyId.get(e.s.keyId);
        const tg = nodeByKeyId.get(e.tg.keyId);
        if (!s || !tg) return null;
        return { ...e, s, tg };
      })
      .filter(Boolean) as NetworkEdge[];

    return { nodes: expNodes, edges: expEdges, segments: expSegs };
  }, [nodes, edges, segments]);

  const inlineFocusIdx = hoveredIdx !== null ? hoveredIdx : selectedIdx;
  const inlineSegFocus = hoveredSegId !== null ? hoveredSegId : selectedSegId;
  const inlineNeighborhood = useMemo(
    () =>
      computeNeighborhoodForGraph(
        inlineFocusIdx,
        hoveredEdgeIdx,
        inlineSegFocus,
        inlineBackbone.nodes,
        inlineBackbone.edges
      ),
    [computeNeighborhoodForGraph, inlineFocusIdx, hoveredEdgeIdx, inlineSegFocus, inlineBackbone.nodes, inlineBackbone.edges]
  );

  const vizFocusIdx = vizHoveredIdx !== null ? vizHoveredIdx : vizSelectedIdx;
  const vizNeighborhood = useMemo(
    () =>
      computeNeighborhoodForGraph(
        vizFocusIdx,
        vizHoveredEdgeIdx,
        null,
        expandedLayout.nodes,
        expandedLayout.edges
      ),
    [computeNeighborhoodForGraph, vizFocusIdx, vizHoveredEdgeIdx, expandedLayout.nodes, expandedLayout.edges]
  );

  const topKolNode = useMemo(() => {
    if (nodes.length === 0) return null;
    return [...nodes].sort((a, b) => b.influenceScore - a.influenceScore || b.inDegree - a.inDegree)[0];
  }, [nodes]);

  const relBreakdown = topic?.networkGraph?.relationshipBreakdown || null;
  const relationshipSummaryText = useMemo(() => {
    if (!relBreakdown || !relBreakdown.total) {
      return `${edges.length} links`;
    }
    const parts: string[] = [];
    if (relBreakdown.follow > 0) parts.push(`${relBreakdown.follow} follows`);
    if (relBreakdown.reply > 0) parts.push(`${relBreakdown.reply} replies`);
    if (relBreakdown.quote > 0) parts.push(`${relBreakdown.quote} quotes`);
    if (relBreakdown.mention > 0) parts.push(`${relBreakdown.mention} mentions`);
    if (relBreakdown.repost > 0) parts.push(`${relBreakdown.repost} reposts`);
    return `${relBreakdown.total} (${parts.slice(0, 2).join(" · ")})`;
  }, [relBreakdown, edges.length]);

  const originSegment = segments[0] || null;
  const peakSegment = useMemo(() => {
    if (segments.length === 0) return null;
    return segments.reduce(
      (best, cur) => (cur.kolCount > best.kolCount || cur.totalFollowers > best.totalFollowers ? cur : best),
      segments[segments.length - 1]
    );
  }, [segments]);

  const amplificationFactor = topic?.networkGraph?.amplificationFactor || null;
  const formattedLiftLabel = amplificationFactor
    ? /lift/i.test(String(amplificationFactor))
      ? String(amplificationFactor)
      : `${amplificationFactor} reach lift`
    : null;

  const activeNode =
    (inlineFocusIdx !== null ? nodes.find((n) => n.keyId === inlineFocusIdx) : null) ||
    topKolNode ||
    nodes[0] ||
    null;
  const activeRoleMeta = activeNode ? roleBadgeMeta(activeNode.kolRole, activeNode.tier) : null;

  const activatedNodesSorted = useMemo(() => {
    return nodes
      .filter((n) => n.step <= vizProgress)
      .slice()
      .sort((a, b) => b.step - a.step || b.influenceScore - a.influenceScore);
  }, [nodes, vizProgress]);

  const latestActiveNode =
    (vizFocusIdx !== null ? nodes.find((n) => n.keyId === vizFocusIdx) : activatedNodesSorted[0]) ||
    topKolNode ||
    nodes[0] ||
    null;

  const activeVizSegmentIdx = useMemo(() => {
    let idx = 0;
    segments.forEach((seg, i) => {
      if (vizProgress >= seg.step) idx = i;
    });
    return idx;
  }, [segments, vizProgress]);

  const vizNarrativeText = useMemo(() => {
    const curSeg = segments[activeVizSegmentIdx];
    const firstSeg = segments[0];
    if (!curSeg || !firstSeg) return "Tracing link topology and user-segment propagation over time.";
    const domLabel = SENTIMENT_COLORS[curSeg.dominantSentiment]?.label || "Neutral";
    if (activeVizSegmentIdx === 0) {
      return `Originating inside ${curSeg.label} (${curSeg.relativeTime}, ${curSeg.nodeCount} accounts, mostly ${domLabel.toLowerCase()} sentiment)${curSeg.topKol ? ` led by ${curSeg.topKol}` : ""}.`;
    }
    const flow = segmentFlows[activeVizSegmentIdx - 1];
    return `Propagated from ${firstSeg.label} into ${curSeg.label} (${curSeg.relativeTime}${flow?.explicitLinks ? ` · ${flow.explicitLinks} cross-segment links` : ""}) — ${domLabel.toLowerCase()} stance led by ${curSeg.topKol || "segment voices"}.`;
  }, [segments, activeVizSegmentIdx, segmentFlows]);

  // Shared Hybrid Canvas: Native Google Sans HTML Headers & Node Discs + SVG Hairline/Dot Grid & Bezier Edges
  const renderTopologyStage = ({
    mode,
    graphNodes,
    graphEdges,
    graphSegments,
    progress,
    isAnimatedPlayback,
    focusIdx,
    activeEdgeIdx,
    activeSegId,
    neighborhood,
    onHover,
    onSelect,
    onHoverEdge,
    onHoverSeg,
    onSelectSeg,
    onClearSelect,
  }: {
    mode: "inline" | "expanded";
    graphNodes: NetworkNode[];
    graphEdges: NetworkEdge[];
    graphSegments: SegmentMeta[];
    progress: number;
    isAnimatedPlayback: boolean;
    focusIdx: number | null;
    activeEdgeIdx: number | null;
    activeSegId: string | null;
    neighborhood: { cNodes: Set<number>; cEdges: Set<number>; hasFocus: boolean };
    onHover: (keyId: number | null) => void;
    onSelect: (keyId: number) => void;
    onHoverEdge: (edgeIdx: number | null) => void;
    onHoverSeg?: (segId: string | null) => void;
    onSelectSeg?: (segId: string) => void;
    onClearSelect: () => void;
  }) => {
    const isExpanded = mode === "expanded";
    const vbWidth = isExpanded ? 880 : 760;
    const vbHeight = isExpanded ? 355 : 268;
    const radScale = isExpanded ? 1.0 : 1.05;
    const scope = `${uid}-${mode}`;
    const hoveredEdgeObj = activeEdgeIdx !== null ? graphEdges[activeEdgeIdx] || null : null;

    return (
      <div className="w-full bg-[#fafbfd]">
        {/* Interactive Native Google Sans Segment Headers Strip */}
        <div
          className="grid border-b border-gray-200/75 bg-white/90 px-2 sm:px-3"
          style={{ gridTemplateColumns: `repeat(${Math.max(1, graphSegments.length)}, minmax(0, 1fr))` }}
        >
          {graphSegments.map((seg, sIdx) => {
            const isSegReached = progress >= seg.step;
            const isSegActive = activeSegId === seg.id;
            const activeSegNodes = graphNodes.filter((n) => n.segmentId === seg.id && n.step <= progress);
            const useStatic = progress >= 99;
            const mix = useStatic
              ? seg.sentimentMix
              : {
                  positive: activeSegNodes.filter((n) => n.sentiment === "positive").length,
                  mixed: activeSegNodes.filter((n) => n.sentiment === "mixed").length,
                  negative: activeSegNodes.filter((n) => n.sentiment === "negative").length,
                  neutral: activeSegNodes.filter((n) => n.sentiment === "neutral").length,
                };
            const mixTotal = Math.max(1, mix.positive + mix.mixed + mix.neutral + mix.negative);

            return (
              <button
                key={`hdr-${seg.id}`}
                type="button"
                onMouseEnter={() => onHoverSeg?.(seg.id)}
                onMouseLeave={() => onHoverSeg?.(null)}
                onClick={() => onSelectSeg?.(seg.id)}
                className={`relative py-2.5 px-2 text-center transition-all duration-200 cursor-pointer ${
                  sIdx > 0 ? "border-l border-dashed border-gray-200/90" : ""
                } ${isSegActive ? "bg-blue-50/45" : "hover:bg-gray-50/75"}`}
                style={{ opacity: isSegReached ? 1 : 0.4 }}
                title={`Spotlight ${seg.label} links & sentiment`}
              >
                {sIdx > 0 && progress >= seg.step && (
                  <span
                    aria-hidden="true"
                    className="hidden sm:flex items-center justify-center w-4 h-4 rounded-full bg-white border border-gray-200 text-gray-400 text-[9px] font-bold absolute -left-2 top-3 z-10 shadow-2xs"
                  >
                    →
                  </span>
                )}
                <div
                  className={`text-[10.5px] font-bold uppercase tracking-[0.07em] truncate ${
                    sIdx === 0
                      ? "text-[#b06000]"
                      : sIdx === graphSegments.length - 1
                        ? "text-[#1a73e8]"
                        : "text-gray-700"
                  }`}
                >
                  {seg.label}
                </div>
                <div className="text-[10.5px] text-gray-400 font-medium tnum mt-0.5 truncate">
                  {seg.relativeTime} · {seg.nodeCount} accts
                </div>
                <div className="mx-auto mt-1.5 w-24 sm:w-28 h-[3px] rounded-full bg-gray-100 overflow-hidden flex">
                  <span style={{ width: `${(mix.positive / mixTotal) * 100}%`, backgroundColor: SENTIMENT_COLORS.positive.bar }} />
                  <span style={{ width: `${(mix.mixed / mixTotal) * 100}%`, backgroundColor: SENTIMENT_COLORS.mixed.bar }} />
                  <span style={{ width: `${(mix.neutral / mixTotal) * 100}%`, backgroundColor: SENTIMENT_COLORS.neutral.bar }} />
                  <span style={{ width: `${(mix.negative / mixTotal) * 100}%`, backgroundColor: SENTIMENT_COLORS.negative.bar }} />
                </div>
              </button>
            );
          })}
        </div>

        {/* Hybrid Stage: Architectural Dot Grid + Interactive SVG Directed Curves + Spring HTML Nodes */}
        <div
          className="relative mx-auto w-full select-none overflow-hidden"
          style={{
            aspectRatio: `${vbWidth} / ${vbHeight}`,
            maxWidth: isExpanded ? `calc(46vh * ${vbWidth} / ${vbHeight})` : undefined,
            backgroundColor: "#fafbfd",
            backgroundImage:
              "linear-gradient(to right, rgba(226, 232, 240, 0.45) 1px, transparent 1px), linear-gradient(to bottom, rgba(226, 232, 240, 0.45) 1px, transparent 1px), radial-gradient(#cbd5e1 1.15px, transparent 1.15px)",
            backgroundSize: "28px 28px, 28px 28px, 28px 28px",
            backgroundPosition: "-1px -1px, -1px -1px, -1px -1px",
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClearSelect();
          }}
        >
          {/* SVG Layer: Column Hairlines & Interactive Flowing Bezier Links */}
          <svg
            viewBox={`0 0 ${vbWidth} ${vbHeight}`}
            className="absolute inset-0 w-full h-full pointer-events-none"
          >
            <defs>
              <marker id={`${scope}-arrow-muted`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.2" markerHeight="5.2" orient="auto-start-reverse">
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#94a3b8" />
              </marker>
              <marker id={`${scope}-arrow-active`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.2" markerHeight="6.2" orient="auto-start-reverse">
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#1a73e8" />
              </marker>
              <marker id={`${scope}-arrow-bridge`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#16a34a" />
              </marker>
              <radialGradient id={`${scope}-photon-blue`}>
                <stop offset="0%" stopColor="#1a73e8" stopOpacity="0.85" />
                <stop offset="55%" stopColor="#1a73e8" stopOpacity="0.25" />
                <stop offset="100%" stopColor="#1a73e8" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${scope}-photon-green`}>
                <stop offset="0%" stopColor="#16a34a" stopOpacity="0.85" />
                <stop offset="55%" stopColor="#16a34a" stopOpacity="0.25" />
                <stop offset="100%" stopColor="#16a34a" stopOpacity="0" />
              </radialGradient>
            </defs>

            {graphSegments.slice(0, -1).map((seg) => {
              const dividerX = seg.xCenter + seg.colWidth / 2;
              return (
                <line
                  key={`div-${seg.id}`}
                  x1={dividerX}
                  y1={0}
                  x2={dividerX}
                  y2={vbHeight}
                  stroke="#e2e8f0"
                  strokeWidth="1"
                  strokeDasharray="3 4"
                />
              );
            })}

            {graphEdges.map((e, i) => {
              const edgeStart = Math.min(e.s.step + 1, Math.max(0, e.step - 9));
              const edgeSpan = isExpanded ? 14 : 10;
              if (progress < edgeStart) return null;

              const drawFrac = progress >= 100 ? 1 : easeOutCubic((progress - edgeStart) / edgeSpan);
              const isFocused = !neighborhood.hasFocus || neighborhood.cEdges.has(i);
              const isHighlighted = neighborhood.hasFocus && neighborhood.cEdges.has(i);
              const isDirectReplyQuote = e.type === "reply" || e.type === "quote" || e.type === "follow";
              const bend = ((i % 5) - 2) * (isExpanded ? 14 : 13);

              const targetVr = getVisualRadius(e.tg, radScale);
              const geom = buildEdgeGeometry(e.s.x, e.s.y, e.tg.x, e.tg.y, targetVr, bend);

              const isActivelyTraveling = drawFrac > 0.04 && drawFrac < 0.98;
              const strokeCol =
                lens === "sentiment" && (isHighlighted || isActivelyTraveling)
                  ? SENTIMENT_COLORS[e.s.sentiment]?.stroke || "#1a73e8"
                  : edgeColorForType(e.type, isHighlighted, e.crossSegment);

              const marker =
                isHighlighted || e.type === "reply"
                  ? `url(#${scope}-arrow-active)`
                  : e.type === "quote"
                    ? `url(#${scope}-arrow-bridge)`
                    : `url(#${scope}-arrow-muted)`;

              const photonPos = isActivelyTraveling ? evalQuadBezier(geom, drawFrac) : null;
              const trailPos = isActivelyTraveling ? evalQuadBezier(geom, Math.max(0, drawFrac - 0.14)) : null;

              return (
                <g key={`e-${i}`}>
                  <path
                    d={geom.d}
                    fill="none"
                    stroke={strokeCol}
                    strokeWidth={isHighlighted ? 2.2 : isActivelyTraveling ? 1.9 : isDirectReplyQuote || e.crossSegment ? 1.55 : 1.25}
                    className={isHighlighted && drawFrac >= 0.99 ? "net-edge-flowing" : undefined}
                    strokeDasharray={
                      drawFrac < 0.999
                        ? `${(geom.approxLen * drawFrac).toFixed(1)} ${geom.approxLen.toFixed(1)}`
                        : isHighlighted
                          ? undefined
                          : e.type === "mention"
                            ? "4 3"
                            : undefined
                    }
                    markerEnd={drawFrac > 0.72 ? marker : undefined}
                    style={{
                      opacity: !neighborhood.hasFocus
                        ? isActivelyTraveling
                          ? 0.95
                          : e.crossSegment || isDirectReplyQuote
                            ? 0.84
                            : 0.65
                        : isFocused
                          ? 0.96
                          : 0.12,
                      transition: "opacity 0.25s ease, stroke 0.25s ease, stroke-width 0.2s ease",
                    }}
                  />
                  {/* Generous invisible hit path for silky edge hover inspection */}
                  <path
                    d={geom.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14}
                    className="pointer-events-auto cursor-pointer"
                    onMouseEnter={() => onHoverEdge(i)}
                    onMouseLeave={() => onHoverEdge(null)}
                  />
                  {photonPos && trailPos && (isAnimatedPlayback || progress < 99.5) && (
                    <g className="pointer-events-none">
                      <circle
                        cx={photonPos.x}
                        cy={photonPos.y}
                        r={isExpanded ? 9 : 7.5}
                        fill={`url(#${scope}-photon-${e.type === "quote" ? "green" : "blue"})`}
                      />
                      <line
                        x1={trailPos.x}
                        y1={trailPos.y}
                        x2={photonPos.x}
                        y2={photonPos.y}
                        stroke={strokeCol}
                        strokeWidth={2.4}
                        strokeLinecap="round"
                        strokeOpacity={0.55}
                      />
                      <circle
                        cx={photonPos.x}
                        cy={photonPos.y}
                        r={isExpanded ? 3.2 : 2.8}
                        fill={strokeCol}
                        stroke="#ffffff"
                        strokeWidth={1.3}
                      />
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Persistent Native HTML Node Discs with Sleek Spring Entrances */}
          {graphNodes.map((n) => {
            const isEntered = progress >= n.step;
            const vr = getVisualRadius(n, radScale);
            const roleStyle = roleBadgeMeta(n.kolRole, n.tier);
            const sentStyle = SENTIMENT_COLORS[n.sentiment] || SENTIMENT_COLORS.neutral;
            const initials = getMonogram(n.label, n.displayName);

            const isFocused = !neighborhood.hasFocus || neighborhood.cNodes.has(n.keyId);
            const isSelected = focusIdx === n.keyId;
            const isKol = n.kolRole === "kol" || n.tier === "hub";
            const freshlyIgnited = progress < 100 && progress - n.step >= 0 && progress - n.step <= 18;

            const fillCol =
              lens === "sentiment"
                ? sentStyle.fill
                : isSelected
                  ? roleStyle.selectedFill
                  : roleStyle.fill;
            const strokeCol =
              lens === "sentiment"
                ? sentStyle.stroke
                : isSelected
                  ? roleStyle.selectedStroke
                  : roleStyle.stroke;
            const txtCol =
              lens === "sentiment"
                ? sentStyle.text
                : isSelected
                  ? roleStyle.selectedText
                  : roleStyle.text;

            const showPhoto = Boolean(n.avatarUrl && !failedAvatars.has(n.avatarUrl));
            const showVerified = Boolean(n.verified || (isKol && n.followers >= 1_000_000));
            const showLabel =
              !isExpanded ||
              isKol ||
              n.kolRole === "bridge" ||
              n.kolRole === "seed" ||
              isSelected ||
              freshlyIgnited ||
              n.degree > 0 ||
              (neighborhood.hasFocus && neighborhood.cNodes.has(n.keyId));

            const handleDisplay = `@${n.label.length > (isExpanded ? 15 : 14) ? n.label.slice(0, isExpanded ? 14 : 13) + "…" : n.label}`;
            const targetScale = !isEntered ? 0.45 : isSelected ? 1.1 : !isFocused ? 0.94 : 1;

            return (
              <button
                key={`node-${n.keyId}`}
                type="button"
                disabled={!isEntered}
                onMouseEnter={() => onHover(n.keyId)}
                onMouseLeave={() => onHover(null)}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelect(n.keyId);
                }}
                aria-label={`Inspect @${n.label}`}
                className="group absolute rounded-full flex items-center justify-center cursor-pointer hover:scale-105 focus-visible:outline-2 focus-visible:outline-[#1a73e8] focus-visible:outline-offset-2"
                style={{
                  left: `${(n.x / vbWidth) * 100}%`,
                  top: `${(n.y / vbHeight) * 100}%`,
                  width: `${((vr * 2) / vbWidth) * 100}%`,
                  aspectRatio: "1 / 1",
                  backgroundColor: fillCol,
                  border: `${isKol || isSelected ? 2.2 : 1.8}px solid ${strokeCol}`,
                  boxShadow: isSelected
                    ? `0 0 0 4px ${lens === "sentiment" ? "rgba(26,115,232,0.22)" : roleStyle.ring}, 0 6px 14px rgba(15,23,42,0.12)`
                    : isKol
                      ? `0 0 0 3px ${roleStyle.ring}, 0 2px 6px rgba(26,115,232,0.16)`
                      : "0 1px 3px rgba(15,23,42,0.08)",
                  opacity: !isEntered ? 0 : isFocused ? 1 : 0.22,
                  pointerEvents: isEntered ? "auto" : "none",
                  zIndex: isSelected ? 30 : isKol ? 20 : 10,
                  transform: `translate(-50%, -50%) scale(${targetScale})`,
                  transition:
                    "transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms ease, box-shadow 240ms ease, background-color 220ms ease",
                }}
              >
                {freshlyIgnited && (
                  <span
                    aria-hidden="true"
                    className="net-pulse-ring absolute -inset-1.5 rounded-full border-2 pointer-events-none"
                    style={{ borderColor: strokeCol }}
                  />
                )}

                {showPhoto ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={n.avatarUrl!}
                    alt={n.displayName || n.label}
                    className="w-full h-full rounded-full object-cover"
                    onError={() => markAvatarFailed(n.avatarUrl!)}
                  />
                ) : (
                  <span
                    className="font-bold tracking-tight select-none leading-none group-hover:scale-105 transition-transform"
                    style={{
                      color: txtCol,
                      fontSize: isExpanded ? (isKol ? "11.5px" : "10px") : isKol ? "12px" : "10.5px",
                    }}
                  >
                    {initials}
                  </span>
                )}

                {/* Subtle Platform Rim Dot pushed neatly to outer corner */}
                <span
                  aria-hidden="true"
                  className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-[1.5px] ring-white pointer-events-none"
                  style={{
                    backgroundColor:
                      n.platform === "reddit" ? "#FF4500" : n.platform === "telegram" ? "#24A1DE" : "#111827",
                  }}
                />

                {showVerified && (
                  <span
                    title="Verified Hub"
                    className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#1a73e8] ring-[1.5px] ring-white flex items-center justify-center pointer-events-none"
                  >
                    <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="2.5 6.2 5 8.6 9.5 3.6" />
                    </svg>
                  </span>
                )}

                {showLabel && (
                  <div className="pointer-events-none absolute top-[calc(100%+4px)] left-1/2 -translate-x-1/2 whitespace-nowrap px-1.5 py-[1px] rounded bg-[#fafbfd]/90 flex items-center gap-1">
                    <span
                      className={`leading-tight ${
                        isExpanded ? "text-[10.5px]" : "text-[11px]"
                      } ${isKol || isSelected ? "font-semibold text-gray-900" : "font-medium text-gray-700"}`}
                    >
                      {handleDisplay}
                    </span>
                    {n.followers >= 1000 && (isKol || isSelected) && (
                      <span className="text-[10px] font-medium text-gray-400 tnum">
                        · {fmtCount(n.followers)}
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}

          {/* Sleek Edge Relationship Tooltip Pill on Link Hover */}
          {hoveredEdgeObj && (
            <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 z-40 bg-white/95 backdrop-blur-xs border border-gray-200/90 shadow-sm rounded-full px-3 py-1 flex items-center gap-1.5 text-[11px] font-medium text-gray-700 whitespace-nowrap">
              <strong className="text-gray-900">@{hoveredEdgeObj.s.label}</strong>
              <span className="text-[#1a73e8] font-semibold">→ {hoveredEdgeObj.type} →</span>
              <strong className="text-gray-900">@{hoveredEdgeObj.tg.label}</strong>
              {hoveredEdgeObj.crossSegment && (
                <span className="text-gray-400 border-l border-gray-200 pl-1.5">
                  {hoveredEdgeObj.s.segmentLabel.split(" ")[0]} → {hoveredEdgeObj.tg.segmentLabel.split(" ")[0]}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4 mb-2">
        <div className="max-w-xl">
          <div className="flex items-center gap-2.5">
            {sectionPrefix}
            <h2 className="text-xl font-bold text-gray-900 tracking-tight">How it spread</h2>
          </div>
          <p className="text-sm text-gray-600 leading-relaxed mt-1.5">
            Maps key interaction links, highlights Key Opinion Leaders, and traces how conversation and sentiment move across user segments.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center bg-gray-50 border border-gray-100 rounded-lg p-0.5 text-xs font-medium text-gray-600">
            <button
              type="button"
              onClick={() => setLens("segments")}
              className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                lens === "segments" ? "bg-white shadow-sm font-bold text-gray-900" : "hover:bg-gray-100"
              }`}
            >
              Segments
            </button>
            <button
              type="button"
              onClick={() => setLens("sentiment")}
              className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                lens === "sentiment" ? "bg-white shadow-sm font-bold text-gray-900" : "hover:bg-gray-100"
              }`}
            >
              Sentiment
            </button>
          </div>

          <button
            type="button"
            onClick={openVisualizeMode}
            className="text-xs font-semibold text-[#1a73e8] bg-blue-50/80 hover:bg-blue-100 border border-blue-100 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
            Visualize
          </button>
        </div>
      </div>

      {/* Quiet Single-Line Topology Summary */}
      <div className="flex items-center gap-3 text-xs text-gray-500 mb-3.5 h-5 overflow-hidden whitespace-nowrap">
        <span className="inline-flex items-center gap-1.5 shrink-0">
          <span className="w-2 h-2 rounded-full bg-[#1a73e8]" />
          Top KOL <strong className="font-semibold text-gray-900 tnum">{topKolNode ? `@${topKolNode.label} (${fmtCount(topKolNode.followers)})` : "Pending"}</strong>
        </span>
        {originSegment && peakSegment && (
          <>
            <span className="text-gray-200 shrink-0">|</span>
            <span className="truncate min-w-0">
              Spread <strong className="font-semibold text-gray-900">{originSegment.label} → {peakSegment.label}</strong>
            </span>
          </>
        )}
        <span className="text-gray-200 shrink-0">|</span>
        <span className="tnum shrink-0">
          <strong className="font-semibold text-gray-900">{relationshipSummaryText}</strong>
          {formattedLiftLabel && (
            <> · <strong className="font-semibold text-[#1a73e8]">{formattedLiftLabel}</strong></>
          )}
        </span>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-200/80 relative overflow-hidden interactive-card trend-network-card">
        {renderTopologyStage({
          mode: "inline",
          graphNodes: inlineBackbone.nodes,
          graphEdges: inlineBackbone.edges,
          graphSegments: inlineBackbone.segments,
          progress: netStep,
          isAnimatedPlayback: isPlaying,
          focusIdx: inlineFocusIdx,
          activeEdgeIdx: hoveredEdgeIdx,
          activeSegId: inlineSegFocus,
          neighborhood: inlineNeighborhood,
          onHover: setHoveredIdx,
          onSelect: (keyId) => {
            setSelectedSegId(null);
            setSelectedIdx((prev) => (prev === keyId ? null : keyId));
          },
          onHoverEdge: setHoveredEdgeIdx,
          onHoverSeg: setHoveredSegId,
          onSelectSeg: (segId) => {
            setSelectedIdx(null);
            setSelectedSegId((prev) => (prev === segId ? null : segId));
          },
          onClearSelect: () => {
            setSelectedIdx(null);
            setSelectedSegId(null);
          },
        })}

        {/* Fixed-Height Single-Line Inspector Drawer (0px shift across all nodes) */}
        {activeNode && activeRoleMeta && (
          <div className="border-t border-gray-100 bg-white px-4 sm:px-5 h-[66px] flex items-center gap-3 overflow-hidden">
            <AccountAvatar
              node={activeNode}
              lens={lens}
              size={34}
              failedAvatars={failedAvatars}
              onAvatarError={markAvatarFailed}
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-3 h-5">
                <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                  <span className="text-xs font-bold text-gray-900 truncate">
                    {activeNode.displayName ? `${activeNode.displayName} (@${activeNode.label})` : `@${activeNode.label}`}
                  </span>
                  <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border ${activeRoleMeta.badgeClass}`}>
                    {activeRoleMeta.shortLabel}
                  </span>
                  <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-gray-50 border border-gray-200/80 text-gray-600">
                    {activeNode.segmentLabel}
                  </span>
                  <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border ${SENTIMENT_COLORS[activeNode.sentiment].badge}`}>
                    {SENTIMENT_COLORS[activeNode.sentiment].label}
                  </span>
                </div>
                <div className="shrink-0 whitespace-nowrap flex items-center gap-2.5 text-[11px] text-gray-500 font-medium tnum">
                  <span><strong className="text-gray-900">{fmtCount(activeNode.followers)}</strong> fol.</span>
                  <span>KOL <strong className="text-[#1a73e8]">{activeNode.influenceScore}</strong></span>
                  <span className="hidden sm:inline">PR <strong className="text-gray-900">{activeNode.pagerank.toFixed(1)}%</strong></span>
                  <span className="hidden md:inline">Links <strong className="text-gray-900">{activeNode.inDegree}→{activeNode.outDegree}</strong></span>
                </div>
              </div>
              <p className="text-[11.5px] text-gray-500 truncate h-4 leading-4 mt-1">
                {activeNode.samplePost
                  ? `“${activeNode.samplePost}”`
                  : activeNode.bio
                    ? activeNode.bio
                    : "No post excerpt captured for this profile"}
              </p>
            </div>
          </div>
        )}

        {/* Scrubber & Minimalist Legend */}
        <div className="border-t border-gray-100 px-4 sm:px-5 py-3 bg-gray-50/50">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handlePlay}
              aria-label={isPlaying ? "Playing spread" : "Replay spread animation"}
              title="Replay spread"
              className="w-7 h-7 rounded-full bg-white border border-gray-200/90 hover:border-gray-300 text-gray-600 hover:text-[#1a73e8] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              {isPlaying ? (
                <span className="w-2 h-2 rounded-full bg-[#1a73e8] animate-pulse" />
              ) : (
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="6 4 20 12 6 20 6 4" />
                </svg>
              )}
            </button>
            <input
              type="range"
              min="0"
              max="100"
              step="0.5"
              value={netStep}
              onChange={handleScrub}
              aria-label="Scrub temporal propagation across user segments"
              className="w-full accent-blue-600 cursor-pointer"
            />
            <span className="text-[11px] font-semibold text-gray-400 tnum shrink-0 w-9 text-right">
              {Math.round(netStep)}%
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 mt-2 text-[11px] text-gray-500 font-medium whitespace-nowrap overflow-hidden">
            {lens === "segments" ? (
              <div className="flex items-center gap-3.5 shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#1a73e8] inline-block" /> Key Opinion Leader
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-white border-2 border-[#16a34a] inline-block" /> Bridge
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#fef3c7] border-2 border-[#d97706] inline-block" /> Seed
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-3.5 shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#16a34a] inline-block" /> Positive
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#f59e0b] inline-block" /> Mixed
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-white border-2 border-[#94a3b8] inline-block" /> Neutral
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#dc2626] inline-block" /> Critical
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={openVisualizeMode}
              className="text-[11px] font-medium text-[#1a73e8] hover:underline cursor-pointer truncate"
            >
              Showing {inlineBackbone.nodes.length} key accounts · Full {nodes.length}-node map in Visualize →
            </button>
          </div>
        </div>
      </div>

      {/* Aperture-Native Visualize Mode Dialog */}
      <dialog
        ref={dialogRef}
        closedby="any"
        aria-labelledby={modalTitleId}
        onClose={handleDialogClose}
        onPointerDown={handleDialogPointerDown}
        onPointerUp={handleDialogPointerUp}
        className="visualize-dialog text-left overflow-hidden"
      >
        <div className="flex flex-col max-h-[92vh] bg-white">
          <div className="flex flex-wrap items-start justify-between gap-4 px-5 sm:px-7 py-4 border-b border-gray-100 bg-white">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-1.5">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-blue-50/90 border border-blue-100 text-[#1a73e8] text-[10.5px] font-bold uppercase tracking-wider">
                  <span className={`w-1.5 h-1.5 rounded-full bg-[#1a73e8] ${isVizPlaying ? "animate-pulse" : ""}`} />
                  Visualize Mode
                </span>
                <span className="text-[11px] font-medium text-gray-500 bg-gray-50 border border-gray-200/70 px-2.5 py-0.5 rounded-full tnum">
                  {relationshipSummaryText}
                </span>
                {formattedLiftLabel && (
                  <span className="text-[11px] font-semibold text-blue-700 bg-blue-50/70 border border-blue-100/60 px-2.5 py-0.5 rounded-full tnum">
                    {formattedLiftLabel}
                  </span>
                )}
              </div>
              <h3 id={modalTitleId} className="text-lg sm:text-xl font-bold text-gray-900 tracking-tight truncate">
                {topic?.name ? `${topic.name} · Segment & Sentiment Spread` : "Segment & Sentiment Spread"}
              </h3>
              <p className="text-xs text-gray-500 mt-1 truncate h-4">{vizNarrativeText}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="flex items-center bg-gray-50 border border-gray-100 rounded-lg p-0.5 text-xs font-medium text-gray-600">
                <button
                  type="button"
                  onClick={() => setLens("segments")}
                  className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                    lens === "segments" ? "bg-white shadow-sm font-bold text-gray-900" : "hover:bg-gray-100"
                  }`}
                >
                  Segments
                </button>
                <button
                  type="button"
                  onClick={() => setLens("sentiment")}
                  className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                    lens === "sentiment" ? "bg-white shadow-sm font-bold text-gray-900" : "hover:bg-gray-100"
                  }`}
                >
                  Sentiment
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (vizProgress >= 99.5) {
                    handleVizRestart();
                  } else {
                    setIsVizPlaying((p) => !p);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#1a73e8] hover:bg-blue-700 text-white transition-colors cursor-pointer"
              >
                {isVizPlaying ? (
                  <>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="6" y="4" width="4" height="16" rx="1" />
                      <rect x="14" y="4" width="4" height="16" rx="1" />
                    </svg>
                    Pause
                  </>
                ) : (
                  <>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="6 4 20 12 6 20 6 4" />
                    </svg>
                    {vizProgress >= 99.5 ? "Replay" : "Play"}
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleVizRestart}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-gray-600 hover:text-gray-900 bg-gray-50 hover:bg-gray-100 border border-gray-200/80 transition-colors cursor-pointer"
                title="Restart timeline from origin segment"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="1 4 1 10 7 10" />
                  <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                </svg>
                Restart
              </button>

              <div className="flex items-center bg-gray-50 border border-gray-100 rounded-lg p-0.5 text-xs font-medium text-gray-600">
                {([0.5, 1, 2] as PlaybackSpeed[]).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setVizSpeed(spd)}
                    className={`px-2 py-1 rounded-md transition-all cursor-pointer tnum ${
                      vizSpeed === spd
                        ? "bg-white shadow-sm font-bold text-gray-900"
                        : "hover:bg-gray-100 text-gray-600"
                    }`}
                  >
                    {spd}×
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={closeVisualizeMode}
                aria-label="Close Visualize Mode"
                className="p-2 text-gray-400 hover:text-gray-700 hover:bg-gray-100 active:bg-gray-200 rounded-full transition-all cursor-pointer"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>

          <div className="px-5 sm:px-7 pt-2.5 pb-0 flex flex-wrap items-center justify-between gap-2 bg-white border-b border-gray-100">
            <div className="flex items-center gap-4 overflow-x-auto text-xs font-semibold">
              {segments.map((seg, idx) => {
                const active = activeVizSegmentIdx === idx;
                const reached = vizProgress >= seg.step;
                return (
                  <button
                    key={`tab-${seg.id}`}
                    type="button"
                    onClick={() => {
                      setIsVizPlaying(false);
                      setVizProgress(Math.min(100, Math.max(seg.step + 14, idx === segments.length - 1 ? 100 : seg.step + 16)));
                    }}
                    className={`pb-2 border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
                      active
                        ? "border-[#1a73e8] text-gray-900"
                        : reached
                          ? "border-transparent text-gray-600 hover:text-gray-900"
                          : "border-transparent text-gray-400 hover:text-gray-700"
                    }`}
                  >
                    {idx + 1}. {seg.label} ({seg.relativeTime})
                  </button>
                );
              })}
            </div>
            <div className="pb-2 text-[11px] font-medium text-gray-500 tnum">
              <strong className="text-gray-900">{activatedNodesSorted.length}</strong> / {nodes.length} accounts ·{" "}
              <strong className="text-[#1a73e8]">{Math.round(vizProgress)}%</strong> complete
            </div>
          </div>

          <div className="px-4 sm:px-7 py-2 flex-1 min-h-0 flex items-center justify-center bg-[#fafbfd]">
            {renderTopologyStage({
              mode: "expanded",
              graphNodes: expandedLayout.nodes,
              graphEdges: expandedLayout.edges,
              graphSegments: expandedLayout.segments,
              progress: vizProgress,
              isAnimatedPlayback: isVizPlaying,
              focusIdx: vizFocusIdx,
              activeEdgeIdx: vizHoveredEdgeIdx,
              activeSegId: null,
              neighborhood: vizNeighborhood,
              onHover: setVizHoveredIdx,
              onSelect: (keyId) => setVizSelectedIdx((prev) => (prev === keyId ? null : keyId)),
              onHoverEdge: setVizHoveredEdgeIdx,
              onClearSelect: () => setVizSelectedIdx(null),
            })}
          </div>

          <div className="border-t border-gray-100 bg-gray-50/70 px-5 sm:px-7 py-3 space-y-2.5">
            {latestActiveNode && (
              <div className="flex items-center gap-3 bg-white border border-gray-100 rounded-xl shadow-2xs px-3.5 h-[62px] overflow-hidden">
                <AccountAvatar
                  node={latestActiveNode}
                  lens={lens}
                  size={34}
                  failedAvatars={failedAvatars}
                  onAvatarError={markAvatarFailed}
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-3 h-5">
                    <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                      <span className="text-xs font-bold text-gray-900 truncate">
                        {latestActiveNode.displayName
                          ? `${latestActiveNode.displayName} (@${latestActiveNode.label})`
                          : `@${latestActiveNode.label}`}
                      </span>
                      <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border ${roleBadgeMeta(latestActiveNode.kolRole, latestActiveNode.tier).badgeClass}`}>
                        {roleBadgeMeta(latestActiveNode.kolRole, latestActiveNode.tier).shortLabel}
                      </span>
                      <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-gray-50 border border-gray-200/80 text-gray-600">
                        {latestActiveNode.segmentLabel}
                      </span>
                      <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border ${SENTIMENT_COLORS[latestActiveNode.sentiment].badge}`}>
                        {SENTIMENT_COLORS[latestActiveNode.sentiment].label}
                      </span>
                    </div>
                    <div className="shrink-0 whitespace-nowrap text-[11px] font-medium text-gray-500 tnum flex items-center gap-2.5">
                      <span>KOL <strong className="text-[#1a73e8]">{latestActiveNode.influenceScore}</strong></span>
                      <span>PR <strong className="text-gray-900">{latestActiveNode.pagerank.toFixed(1)}%</strong></span>
                      <span><strong className="text-gray-900">{fmtCount(latestActiveNode.followers)}</strong> fol.</span>
                    </div>
                  </div>
                  <p className="text-[11.5px] text-gray-500 truncate h-4 leading-4 mt-1">
                    {latestActiveNode.samplePost
                      ? `“${latestActiveNode.samplePost}”`
                      : latestActiveNode.bio
                        ? latestActiveNode.bio
                        : "No post excerpt captured for this profile"}
                  </p>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
              {activatedNodesSorted.slice(0, 7).map((n) => {
                const isCardSelected = vizFocusIdx === n.keyId;
                return (
                  <button
                    key={`strip-${n.keyId}`}
                    type="button"
                    onClick={() => setVizSelectedIdx((prev) => (prev === n.keyId ? null : n.keyId))}
                    className={`shrink-0 flex items-center gap-2 px-2.5 py-1.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      isCardSelected
                        ? "bg-blue-50/70 border-blue-200 shadow-2xs"
                        : "bg-white border-gray-100 hover:border-gray-200"
                    }`}
                  >
                    <AccountAvatar
                      node={n}
                      lens={lens}
                      size={26}
                      failedAvatars={failedAvatars}
                      onAvatarError={markAvatarFailed}
                    />
                    <div className="leading-tight">
                      <div className="text-[11px] font-semibold text-gray-900 max-w-[100px] truncate">
                        @{n.label}
                      </div>
                      <div className="text-[9.5px] text-gray-400 font-medium truncate max-w-[105px]">
                        {n.segmentLabel.split(" ")[0]} · {SENTIMENT_COLORS[n.sentiment].label}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="pt-0.5">
              <input
                type="range"
                min="0"
                max="100"
                step="0.25"
                value={vizProgress}
                onChange={handleVizScrub}
                aria-label="Scrub Visualize Mode segment cascade animation"
                className="w-full accent-blue-600 cursor-pointer"
              />
            </div>
          </div>
        </div>
      </dialog>
    </>
  );
}
