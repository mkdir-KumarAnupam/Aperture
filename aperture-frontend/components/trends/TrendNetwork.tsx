"use client";

import { useEffect, useState, useRef, useMemo, useCallback, useId } from "react";
import { PlatformIcon } from "./PlatformIcon";
import { useTheme } from "@/lib/theme";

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
  allTypes?: string[];
  interactionCount?: number;
  isBidirectional?: boolean;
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
  fromSentiment?: NodeSentiment;
  toSentiment?: NodeSentiment;
  firstTransitionAt?: string | null;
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
  { fill: string; stroke: string; ring: string; text: string; bar: string; badge: string; label: string }
> = {
  positive: {
    fill: "#16a34a",
    stroke: "#15803d",
    ring: "light-dark(rgba(22, 163, 74, 0.22), rgba(52, 211, 153, 0.28))",
    text: "#ffffff",
    bar: "light-dark(#16a34a, #3CC48C)",
    badge: "bg-emerald-50/90 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-800/60",
    label: "Positive",
  },
  mixed: {
    fill: "#d97706",
    stroke: "#b45309",
    ring: "light-dark(rgba(245, 158, 11, 0.24), rgba(232, 185, 49, 0.28))",
    text: "#ffffff",
    bar: "light-dark(#f59e0b, #E8B931)",
    badge: "bg-amber-50/90 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200/80 dark:border-amber-800/60",
    label: "Mixed",
  },
  neutral: {
    fill: "light-dark(#FFFFFF, #17171D)",
    stroke: "light-dark(#CBD5E1, #343440)",
    ring: "light-dark(rgba(148, 163, 184, 0.18), rgba(161, 161, 170, 0.14))",
    text: "var(--ap-ink-secondary)",
    bar: "light-dark(#CBD5E1, #3F3F4C)",
    badge: "bg-[#F4F6FA] dark:bg-[#191920] text-[#475569] dark:text-zinc-300 border-[#DCE2EC] dark:border-[#2A2A34]",
    label: "Neutral",
  },
  negative: {
    fill: "#dc2626",
    stroke: "#b91c1c",
    ring: "light-dark(rgba(220, 38, 38, 0.22), rgba(229, 107, 111, 0.28))",
    text: "#ffffff",
    bar: "light-dark(#dc2626, #E56B6F)",
    badge: "bg-red-50/90 dark:bg-rose-950/60 text-red-700 dark:text-rose-300 border-red-200/80 dark:border-rose-800/60",
    label: "Critical",
  },
};

function splitAccountIdentity(node: Pick<NetworkNode, "label" | "displayName">): {
  primary: string;
  handle: string | null;
} {
  const cleanHandle = `@${node.label.replace(/^@+/, "")}`;
  const rawName = (node.displayName || "").trim();
  if (!rawName) {
    return { primary: cleanHandle, handle: null };
  }
  const normName = rawName.replace(/^@+/, "").toLowerCase();
  const normLabel = node.label.replace(/^@+/, "").toLowerCase();
  if (normName === normLabel) {
    return { primary: cleanHandle, handle: null };
  }
  return { primary: rawName, handle: cleanHandle };
}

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

function formatPlatformMeta(platform: string): { short: string; full: string } {
  const p = (platform || "").toLowerCase();
  if (p === "youtube" || p === "yt") return { short: "YT", full: "YouTube" };
  if (p === "reddit") return { short: "RD", full: "Reddit" };
  if (p === "telegram" || p === "tg") return { short: "TG", full: "Telegram" };
  if (p === "news" || p === "press") return { short: "Press", full: "News" };
  return { short: "X", full: "X (Twitter)" };
}

function consolidateNetworkEdges(rawEdges: NetworkEdge[]): NetworkEdge[] {
  const edgePriority: Record<string, number> = { reply: 5, quote: 4, repost: 3, follow: 2, mention: 1 };
  const buckets = new Map<
    string,
    {
      edges: NetworkEdge[];
      forwardWeight: number;
      reverseWeight: number;
      minKey: number;
      maxKey: number;
    }
  >();

  for (const e of rawEdges) {
    if (e.s.keyId === e.tg.keyId) continue;
    const minKey = Math.min(e.s.keyId, e.tg.keyId);
    const maxKey = Math.max(e.s.keyId, e.tg.keyId);
    const pairKey = `${minKey}-${maxKey}`;
    const w = Math.max(1, Number(e.weight || 1));
    let bucket = buckets.get(pairKey);
    if (!bucket) {
      bucket = { edges: [], forwardWeight: 0, reverseWeight: 0, minKey, maxKey };
      buckets.set(pairKey, bucket);
    }
    bucket.edges.push(e);
    if (e.s.keyId === minKey) bucket.forwardWeight += w;
    else bucket.reverseWeight += w;
  }

  const out: NetworkEdge[] = [];
  for (const b of buckets.values()) {
    const forward = b.edges.filter((e) => e.s.keyId === b.minKey);
    const reverse = b.edges.filter((e) => e.s.keyId === b.maxKey);
    const isBidirectional = forward.length > 0 && reverse.length > 0;

    // Pick strongest primary direction (ties break to earlier sender step, then forward)
    const sorted = [...b.edges].sort((a, c) => {
      const pa = edgePriority[(a.type || "").toLowerCase()] || 1;
      const pc = edgePriority[(c.type || "").toLowerCase()] || 1;
      return pc + Number(c.weight || 1) - (pa + Number(a.weight || 1)) || a.s.step - c.s.step;
    });
    const primary = sorted[0];
    const allTypes = Array.from(new Set(b.edges.map((e) => (e.type || "mention").toLowerCase())));
    const totalInteractions = b.edges.reduce((acc, e) => acc + Math.max(1, Number(e.weight || 1)), 0);

    out.push({
      ...primary,
      step: Math.min(...b.edges.map((e) => e.step)),
      weight: totalInteractions,
      allTypes,
      interactionCount: Math.max(b.edges.length, totalInteractions),
      isBidirectional,
      crossSegment: primary.s.segmentId !== primary.tg.segmentId,
    });
  }
  return out;
}

function roleBadgeMeta(role: KolRole, tier: CascadeTier) {
  if (role === "kol" || tier === "hub") {
    return {
      label: "Key Opinion Leader (KOL)",
      shortLabel: "Key Voice",
      explanation: "High-reach or central account amplifying the trend",
      badgeClass: "bg-[#EDF2FC] dark:bg-[#192236] text-[#2F65D9] dark:text-[#7AA4FF] border-[#C8D8F5] dark:border-[#2E477B]",
      fill: "light-dark(#2F65D9, #4B7EF0)",
      stroke: "light-dark(#1E4EC2, #6E9BFF)",
      ring: "light-dark(rgba(47, 101, 217, 0.22), rgba(91, 141, 249, 0.30))",
      text: "#ffffff",
      selectedFill: "light-dark(#1E4EC2, #3D71E6)",
      selectedStroke: "light-dark(#153B96, #8BB1FF)",
      selectedText: "#ffffff",
      halo: "#2F65D9",
    };
  }
  if (role === "bridge") {
    return {
      label: "Community Connector",
      shortLabel: "Connector",
      explanation: "Connects discussion across distinct communities",
      badgeClass: "bg-emerald-50/90 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-800/60",
      fill: "light-dark(#FFFFFF, #151A18)",
      stroke: "light-dark(#16a34a, #3CC48C)",
      ring: "light-dark(rgba(22, 163, 74, 0.22), rgba(60, 196, 140, 0.26))",
      text: "light-dark(#14532D, #A7F3D0)",
      selectedFill: "#16a34a",
      selectedStroke: "#15803d",
      selectedText: "#ffffff",
      halo: "#16a34a",
    };
  }
  if (role === "seed" || tier === "origin") {
    return {
      label: "Early Poster",
      shortLabel: "Early Poster",
      explanation: "Among the earliest observed voices on this topic",
      badgeClass: "bg-amber-50/90 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200/80 dark:border-amber-800/60",
      fill: "light-dark(#FFFBEB, #271C0B)",
      stroke: "light-dark(#D97706, #E59A28)",
      ring: "light-dark(rgba(217, 119, 6, 0.20), rgba(229, 154, 40, 0.24))",
      text: "light-dark(#92400E, #FDE68A)",
      selectedFill: "#d97706",
      selectedStroke: "#b45309",
      selectedText: "#ffffff",
      halo: "#f59e0b",
    };
  }
  return {
    label: "Participant",
    shortLabel: "Participant",
    explanation: "Active mapped account within this community",
    badgeClass: "bg-[#F4F6FA] dark:bg-[#191920] text-[#475569] dark:text-zinc-300 border-[#DCE2EC] dark:border-[#2A2A34]",
    fill: "light-dark(#FFFFFF, #17171D)",
    stroke: "light-dark(#94A3B8, #4A4A58)",
    ring: "light-dark(rgba(100, 116, 139, 0.16), rgba(161, 161, 170, 0.16))",
    text: "var(--ap-ink)",
    selectedFill: "light-dark(#1E293B, #2E2E3A)",
    selectedStroke: "light-dark(#0F172A, #7AA4FF)",
    selectedText: "#ffffff",
    halo: "#2F65D9",
  };
}

function edgeColorForType(type: string, isHighlighted: boolean, crossSegment?: boolean, isDark?: boolean): string {
  if (isHighlighted) return isDark ? "#7AA4FF" : "#2F65D9";
  const t = (type || "").toLowerCase();
  if (t === "reply") return isDark ? "#5B8DF9" : "#2F65D9";
  if (t === "quote" || t === "repost") return isDark ? "#3CC48C" : "#16a34a";
  if (t === "follow") return isDark ? "#B685F6" : "#7c3aed";
  if (crossSegment) return isDark ? "#71717A" : "#64748b";
  return isDark ? "#464655" : "#94a3b8";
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
      <span className="absolute -bottom-1 -right-1 ring-2 ring-white dark:ring-[#121216] rounded-full">
        <PlatformIcon platform={node.platform} size="xs" shape="circle" className="!w-3 !h-3" />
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
  const { isDark } = useTheme();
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

      const consolidatedEdges = consolidateNetworkEdges(mappedEdges);

      setNodes(mappedNodes);
      setEdges(consolidatedEdges);
      setSegments(defaultSegments);
      setSegmentFlows(Array.isArray(realNet.segmentFlows) ? realNet.segmentFlows : []);
      setNetStep(100);
      return;
    }

    // No silent synthetic fallback: reflect true empty network state when actors/links haven't formed yet
    setNodes([]);
    setEdges([]);
    setSegments([]);
    setSegmentFlows([]);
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
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (netStep >= 99.5) {
      setNetStep(0);
    }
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

  // Minimalist inline backbone: up to 3 segments, ~9 connected accounts, clean breathable coordinates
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

    // 1. Pull real cross-segment & high-influence connected edge pairs first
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

  // Expanded view keeps all mapped nodes cleanly remapped into 880x355 canvas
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
    const flow =
      segmentFlows.find((f) => f.toId === curSeg.id) ||
      segmentFlows[activeVizSegmentIdx - 1];
    const sourceLabel = flow?.fromLabel || firstSeg.label;
    const sentimentTransition =
      flow?.fromSentiment && flow?.toSentiment && flow.fromSentiment !== flow.toSentiment
        ? ` · sentiment shift ${flow.fromSentiment} → ${flow.toSentiment}`
        : "";
    return `Propagated chronologically from ${sourceLabel} into ${curSeg.label} (${curSeg.relativeTime}${flow?.explicitLinks ? ` · ${flow.explicitLinks} directed links` : ""}${sentimentTransition}) — ${domLabel.toLowerCase()} stance led by ${curSeg.topKol || "segment voices"}.`;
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

    const relationVerb = (edge: NetworkEdge): string => {
      const t = (edge.type || "mention").toLowerCase();
      if (edge.isBidirectional) return "mutual links ↔";
      if (t === "reply") return "→ reply →";
      if (t === "quote") return "→ quote →";
      if (t === "repost") return "→ repost →";
      if (t === "follow") return "→ follow →";
      return "→ mention →";
    };

    return (
      <div className="trend-network-stage-wrap w-full bg-transparent">
        {/* Clean Editorial Segment Phase Strip */}
        <div
          className="grid border-b border-[#E2E7F0] dark:border-[#22222A] bg-[#FFFFFF]/88 dark:bg-[#131318]/92 px-2 sm:px-3"
          style={{ gridTemplateColumns: `repeat(${Math.max(1, graphSegments.length)}, minmax(0, 1fr))` }}
        >
          {graphSegments.map((seg, sIdx) => {
            const isSegReached = progress >= seg.step;
            const isSegActive = activeSegId === seg.id;
            const shownInSeg = graphNodes.filter((n) => n.segmentId === seg.id).length;
            const mappedInSeg = nodes.filter((n) => n.segmentId === seg.id).length;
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

            const countText =
              mode === "inline" && shownInSeg < mappedInSeg
                ? `${shownInSeg} of ${mappedInSeg} accts`
                : `${mappedInSeg} ${mappedInSeg === 1 ? "acct" : "accts"}`;

            return (
              <button
                key={`hdr-${seg.id}`}
                type="button"
                onMouseEnter={() => onHoverSeg?.(seg.id)}
                onMouseLeave={() => onHoverSeg?.(null)}
                onClick={() => onSelectSeg?.(seg.id)}
                className={`relative py-2.5 px-2.5 text-center transition-colors duration-200 cursor-pointer ${
                  sIdx > 0 ? "border-l border-[#E7ECF4] dark:border-[#212128]" : ""
                } ${isSegActive ? "bg-[#EDF2FC]/55 dark:bg-[#192236]/45" : "hover:bg-[#F5F7FB]/80 dark:hover:bg-[#191920]/70"}`}
                style={{ opacity: isSegReached ? 1 : 0.42 }}
                title={`Spotlight ${seg.label} links & sentiment`}
              >
                {sIdx > 0 && progress >= seg.step && (
                  <span
                    aria-hidden="true"
                    className="hidden sm:flex items-center justify-center w-4 h-4 rounded-full bg-[#FFFFFF] dark:bg-[#17171D] border border-[#DCE2EC] dark:border-[#2C2C36] text-[#64748B] dark:text-zinc-400 text-[9px] font-bold absolute -left-2 top-1/2 -translate-y-1/2 z-10 shadow-2xs"
                  >
                    →
                  </span>
                )}
                <div
                  className={`text-[10.5px] font-bold uppercase tracking-[0.08em] truncate ${
                    sIdx === 0
                      ? "text-[#A15C07] dark:text-amber-400"
                      : sIdx === graphSegments.length - 1
                        ? "text-[#2F65D9] dark:text-[#7AA4FF]"
                        : "text-[#334155] dark:text-zinc-200"
                  }`}
                >
                  {seg.label}
                </div>
                <div className="text-[10.5px] text-[#64748B] dark:text-zinc-400 font-medium tnum mt-0.5 truncate">
                  {seg.relativeTime} · {countText}
                </div>
                <div className="mx-auto mt-1.5 w-24 sm:w-28 h-[3px] rounded-full bg-[#E8ECF4] dark:bg-[#1F1F27] overflow-hidden flex gap-px p-[0.5px]">
                  <span className="rounded-l-full" style={{ width: `${(mix.positive / mixTotal) * 100}%`, backgroundColor: SENTIMENT_COLORS.positive.bar }} />
                  <span style={{ width: `${(mix.mixed / mixTotal) * 100}%`, backgroundColor: SENTIMENT_COLORS.mixed.bar }} />
                  <span style={{ width: `${(mix.neutral / mixTotal) * 100}%`, backgroundColor: SENTIMENT_COLORS.neutral.bar }} />
                  <span className="rounded-r-full" style={{ width: `${(mix.negative / mixTotal) * 100}%`, backgroundColor: SENTIMENT_COLORS.negative.bar }} />
                </div>
                {isSegActive && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 inset-x-5 h-[2px] rounded-full bg-[#2F65D9] dark:bg-[#5B8DF9]"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Hybrid Stage: Architectural Micro-Dot Matrix + Consolidated Directed Curves + Elevated Nodes */}
        <div
          className="trend-network-stage relative mx-auto w-full select-none overflow-hidden"
          style={{
            aspectRatio: `${vbWidth} / ${vbHeight}`,
            maxWidth: isExpanded ? `calc(46vh * ${vbWidth} / ${vbHeight})` : undefined,
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClearSelect();
          }}
        >
          {/* SVG Layer: Subtle Phase Bands, Hairlines & Consolidated Links */}
          <svg
            viewBox={`0 0 ${vbWidth} ${vbHeight}`}
            className="absolute inset-0 w-full h-full pointer-events-none"
          >
            <defs>
              <marker id={`${scope}-arrow-muted`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                <path d="M 0 1.8 L 8 5 L 0 8.2 z" fill={isDark ? "#525260" : "#94a3b8"} />
              </marker>
              <marker id={`${scope}-arrow-active`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.8" markerHeight="5.8" orient="auto-start-reverse">
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill={isDark ? "#7AA4FF" : "#2F65D9"} />
              </marker>
              <marker id={`${scope}-arrow-bridge`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.4" markerHeight="5.4" orient="auto-start-reverse">
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill={isDark ? "#3CC48C" : "#16a34a"} />
              </marker>
              <radialGradient id={`${scope}-photon-blue`}>
                <stop offset="0%" stopColor={isDark ? "#7AA4FF" : "#2F65D9"} stopOpacity="0.9" />
                <stop offset="55%" stopColor={isDark ? "#5B8DF9" : "#2F65D9"} stopOpacity="0.24" />
                <stop offset="100%" stopColor="#2F65D9" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${scope}-photon-green`}>
                <stop offset="0%" stopColor={isDark ? "#3CC48C" : "#16a34a"} stopOpacity="0.9" />
                <stop offset="55%" stopColor={isDark ? "#3CC48C" : "#16a34a"} stopOpacity="0.24" />
                <stop offset="100%" stopColor="#16a34a" stopOpacity="0" />
              </radialGradient>
            </defs>

            {graphSegments.map((seg, idx) =>
              idx % 2 === 1 ? (
                <rect
                  key={`band-${seg.id}`}
                  x={seg.xCenter - seg.colWidth / 2}
                  y={0}
                  width={seg.colWidth}
                  height={vbHeight}
                  fill={isDark ? "rgba(255,255,255,0.014)" : "rgba(15,23,42,0.015)"}
                />
              ) : null
            )}

            {graphSegments.slice(0, -1).map((seg) => {
              const dividerX = seg.xCenter + seg.colWidth / 2;
              return (
                <line
                  key={`div-${seg.id}`}
                  x1={dividerX}
                  y1={8}
                  x2={dividerX}
                  y2={vbHeight - 8}
                  stroke={isDark ? "rgba(255,255,255,0.07)" : "rgba(15,23,42,0.08)"}
                  strokeWidth="1"
                  strokeDasharray="3 5"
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
              const edgeTypeLower = (e.type || "mention").toLowerCase();
              const isDirectReplyQuote = edgeTypeLower === "reply" || edgeTypeLower === "quote" || edgeTypeLower === "follow";
              const canonicalSign = e.s.keyId < e.tg.keyId ? 1 : -1;
              const bend = canonicalSign * (((i % 3) + 1) * (isExpanded ? 13 : 12));

              const targetVr = getVisualRadius(e.tg, radScale);
              const geom = buildEdgeGeometry(e.s.x, e.s.y, e.tg.x, e.tg.y, targetVr, bend);

              const isActivelyTraveling = drawFrac > 0.04 && drawFrac < 0.98;
              const strokeCol =
                lens === "sentiment" && (isHighlighted || isActivelyTraveling)
                  ? SENTIMENT_COLORS[e.s.sentiment]?.stroke || (isDark ? "#7AA4FF" : "#2F65D9")
                  : edgeColorForType(e.type, isHighlighted, e.crossSegment, isDark);

              const marker =
                isHighlighted || edgeTypeLower === "reply"
                  ? `url(#${scope}-arrow-active)`
                  : edgeTypeLower === "quote"
                    ? `url(#${scope}-arrow-bridge)`
                    : `url(#${scope}-arrow-muted)`;

              const photonPos = isActivelyTraveling ? evalQuadBezier(geom, drawFrac) : null;
              const trailPos = isActivelyTraveling ? evalQuadBezier(geom, Math.max(0, drawFrac - 0.14)) : null;

              return (
                <g key={`e-${i}`}>
                  {isHighlighted && drawFrac > 0.2 && (
                    <path
                      d={geom.d}
                      fill="none"
                      stroke={strokeCol}
                      strokeWidth={6}
                      strokeOpacity={isDark ? 0.14 : 0.12}
                    />
                  )}
                  <path
                    d={geom.d}
                    fill="none"
                    stroke={strokeCol}
                    strokeWidth={isHighlighted ? 2.15 : isActivelyTraveling ? 1.9 : isDirectReplyQuote || e.crossSegment ? 1.55 : 1.25}
                    className={isHighlighted && drawFrac >= 0.99 ? "net-edge-flowing" : undefined}
                    strokeDasharray={
                      drawFrac < 0.999
                        ? `${(geom.approxLen * drawFrac).toFixed(1)} ${geom.approxLen.toFixed(1)}`
                        : isHighlighted
                          ? undefined
                          : edgeTypeLower === "mention"
                            ? "4 3"
                            : undefined
                    }
                    markerStart={e.isBidirectional && drawFrac > 0.72 ? marker : undefined}
                    markerEnd={drawFrac > 0.72 ? marker : undefined}
                    style={{
                      opacity: !neighborhood.hasFocus
                        ? isActivelyTraveling
                          ? 0.96
                          : e.crossSegment || isDirectReplyQuote
                            ? 0.86
                            : 0.68
                        : isFocused
                          ? 0.98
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
                        fill={`url(#${scope}-photon-${edgeTypeLower === "quote" ? "green" : "blue"})`}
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
                        stroke="var(--chart-dot-ring)"
                        strokeWidth={1.3}
                      />
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Calm Native HTML Node Discs with Crisp Single-Line Pills */}
          {graphNodes.map((n) => {
            const isEntered = progress >= n.step;
            const vr = getVisualRadius(n, radScale);
            const roleStyle = roleBadgeMeta(n.kolRole, n.tier);
            const sentStyle = SENTIMENT_COLORS[n.sentiment] || SENTIMENT_COLORS.neutral;
            const initials = getMonogram(n.label, n.displayName);

            const isFocused = !neighborhood.hasFocus || neighborhood.cNodes.has(n.keyId);
            const isSelected = focusIdx === n.keyId;
            const isKol = n.kolRole === "kol" || n.tier === "hub";
            const isBridge = n.kolRole === "bridge";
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
              isBridge ||
              n.kolRole === "seed" ||
              isSelected ||
              freshlyIgnited ||
              n.degree > 0 ||
              (neighborhood.hasFocus && neighborhood.cNodes.has(n.keyId));

            const cleanHandle = `@${n.label.replace(/^@+/, "")}`;
            const targetScale = !isEntered ? 0.45 : isSelected ? 1.1 : !isFocused ? 0.94 : 1;
            const isSolidDisc =
              isKol ||
              isSelected ||
              (lens === "sentiment" && n.sentiment !== "neutral");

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
                title={`${cleanHandle} · ${roleStyle.shortLabel} · ${formatPlatformMeta(n.platform).full}${n.followers > 0 ? ` · ${fmtCount(n.followers)} followers` : ""}`}
                aria-label={`Inspect ${cleanHandle}`}
                className="group absolute rounded-full flex items-center justify-center cursor-pointer hover:scale-105 focus-visible:outline-2 focus-visible:outline-[#2F65D9] focus-visible:outline-offset-2"
                style={{
                  left: `${(n.x / vbWidth) * 100}%`,
                  top: `${(n.y / vbHeight) * 100}%`,
                  width: `${((vr * 2) / vbWidth) * 100}%`,
                  aspectRatio: "1 / 1",
                  backgroundColor: fillCol,
                  border: `${isKol || isBridge || isSelected ? 2 : 1.5}px solid ${strokeCol}`,
                  boxShadow: isSelected
                    ? `inset 0 1px 0 ${isSolidDisc ? "rgba(255,255,255,0.34)" : "var(--ap-highlight)"}, 0 0 0 4px ${lens === "sentiment" ? sentStyle.ring : roleStyle.ring}, 0 8px 18px -4px rgba(0,0,0,0.22)`
                    : isKol
                      ? `inset 0 1px 0 rgba(255,255,255,0.32), 0 0 0 3px ${roleStyle.ring}, 0 4px 10px -2px rgba(47,101,217,0.26)`
                      : `inset 0 1px 0 ${isSolidDisc ? "rgba(255,255,255,0.25)" : "var(--ap-highlight)"}, 0 1px 0 var(--ap-bevel), 0 3px 8px -3px rgba(0,0,0,0.16)`,
                  opacity: !isEntered ? 0 : isFocused ? 1 : 0.22,
                  pointerEvents: isEntered ? "auto" : "none",
                  zIndex: isSelected ? 30 : isKol ? 20 : 10,
                  transform: `translate(-50%, -50%) scale(${targetScale})`,
                  transition:
                    "transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms ease, box-shadow 240ms ease, background-color 220ms ease",
                }}
              >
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
                    className="relative z-0 font-bold tracking-tight select-none leading-none group-hover:scale-105 transition-transform"
                    style={{
                      color: txtCol,
                      fontSize: isExpanded ? (isKol ? "10.5px" : "9px") : isKol ? "11px" : "9.5px",
                    }}
                  >
                    {initials}
                  </span>
                )}

                {showVerified && (
                  <span
                    title="Verified Hub"
                    className="absolute -top-1 -right-1 z-10 w-3.5 h-3.5 rounded-full bg-[#2F65D9] ring-[1.5px] ring-[#FFFFFF] dark:ring-[#111116] flex items-center justify-center pointer-events-none"
                  >
                    <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="2.5 6.2 5 8.6 9.5 3.6" />
                    </svg>
                  </span>
                )}

                {showLabel && (
                  <div className="pointer-events-none absolute top-[calc(100%+5px)] left-1/2 -translate-x-1/2 whitespace-nowrap px-1.5 py-[1.5px] rounded-md bg-[#FFFFFF]/95 dark:bg-[#14141A]/95 border border-[#E2E8F0]/90 dark:border-[#262630] shadow-[0_1px_2px_rgba(15,23,42,0.06)] dark:shadow-[0_2px_6px_rgba(0,0,0,0.45)] flex items-center gap-1">
                    <span
                      className={`leading-tight max-w-[106px] truncate ${
                        isExpanded ? "text-[10px]" : "text-[10.5px]"
                      } ${isKol || isSelected ? "font-semibold text-[#0F172A] dark:text-zinc-100" : "font-medium text-[#334155] dark:text-zinc-300"}`}
                    >
                      {cleanHandle}
                    </span>
                    {n.followers >= 1000 && (
                      <span className="text-[9.5px] font-semibold text-[#64748B] dark:text-zinc-400 tnum shrink-0 border-l border-[#E2E8F0] dark:border-[#2A2A34] pl-1">
                        {fmtCount(n.followers)}
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}

          {/* Sleek Edge Relationship Tooltip Pill on Link Hover */}
          {hoveredEdgeObj && (
            <div className="pointer-events-none absolute bottom-2.5 left-1/2 -translate-x-1/2 z-40 bg-[#FFFFFF]/95 dark:bg-[#14141A]/95 backdrop-blur-xs border border-[#DCE2EC] dark:border-[#2A2A34] shadow-sm rounded-full px-3 py-1 flex items-center gap-1.5 text-[11px] font-medium text-[#475569] dark:text-zinc-300 whitespace-nowrap">
              <strong className="text-[#0F172A] dark:text-zinc-100">@{hoveredEdgeObj.s.label}</strong>
              <span className="text-[#2F65D9] dark:text-[#7AA4FF] font-semibold">{relationVerb(hoveredEdgeObj)}</span>
              <strong className="text-[#0F172A] dark:text-zinc-100">@{hoveredEdgeObj.tg.label}</strong>
              {(hoveredEdgeObj.interactionCount || 1) > 1 && (
                <span className="text-[#64748B] dark:text-zinc-400 border-l border-[#E2E8F0] dark:border-[#2A2A34] pl-1.5 tnum">
                  {hoveredEdgeObj.interactionCount}×
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  const activeIdentity = activeNode ? splitAccountIdentity(activeNode) : null;
  const vizActiveIdentity = latestActiveNode ? splitAccountIdentity(latestActiveNode) : null;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4 mb-2.5">
        <div className="max-w-xl">
          <div className="flex items-center gap-2.5">
            {sectionPrefix}
            <h2 className="text-[1.25rem] font-bold text-[#0F172A] dark:text-zinc-100 tracking-[-0.015em]">How it spread</h2>
          </div>
          <p className="text-[0.875rem] text-[#525E70] dark:text-zinc-400 leading-[1.55] text-pretty mt-1.5">
            Shows who is replying to or quoting whom, top voices driving reach, and how mood shifts across groups.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center bg-[#F4F6FA] dark:bg-[#0D0D11] border border-[#DCE2EC] dark:border-[#24242C] rounded-lg p-0.5 text-xs font-medium text-[#525E70] dark:text-zinc-400 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)]">
            <button
              type="button"
              onClick={() => setLens("segments")}
              className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                lens === "segments" ? "bg-[#FFFFFF] dark:bg-[#1B1B22] shadow-xs font-bold text-[#0F172A] dark:text-zinc-100" : "hover:bg-[#FFFFFF]/60 dark:hover:bg-[#18181D]"
              }`}
            >
              User Roles
            </button>
            <button
              type="button"
              onClick={() => setLens("sentiment")}
              className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                lens === "sentiment" ? "bg-[#FFFFFF] dark:bg-[#1B1B22] shadow-xs font-bold text-[#0F172A] dark:text-zinc-100" : "hover:bg-[#FFFFFF]/60 dark:hover:bg-[#18181D]"
              }`}
            >
              Mood
            </button>
          </div>

          <button
            type="button"
            disabled={nodes.length === 0}
            onClick={openVisualizeMode}
            className="trends-plate-3d text-xs font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:border-[#BFD0EC] dark:hover:border-[#39558B] disabled:opacity-45 disabled:pointer-events-none px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
            Visualize
          </button>
        </div>
      </div>

      {/* Editorial Single-Line Telemetry Summary */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[#5B6472] dark:text-zinc-400 mb-3.5">
        <span className="inline-flex items-center gap-1.5 shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-[#2F65D9] dark:bg-[#5B8DF9]" aria-hidden="true" />
          Top voice <strong className="font-semibold text-[#0F172A] dark:text-zinc-100 tnum">{topKolNode ? `@${topKolNode.label} (${fmtCount(topKolNode.followers)})` : "Pending"}</strong>
        </span>
        {originSegment && peakSegment && (
          <span className="truncate min-w-0 inline-flex items-center gap-1.5">
            <span className="text-[#CBD5E1] dark:text-zinc-700" aria-hidden="true">·</span>
            Spread <strong className="font-semibold text-[#0F172A] dark:text-zinc-100">{originSegment.label} → {peakSegment.label}</strong>
          </span>
        )}
        <span className="tnum shrink-0 inline-flex items-center gap-1.5">
          <span className="text-[#CBD5E1] dark:text-zinc-700" aria-hidden="true">·</span>
          <strong className="font-semibold text-[#0F172A] dark:text-zinc-100">{relationshipSummaryText}</strong>
          {formattedLiftLabel && (
            <> · <strong className="font-semibold text-[#2F65D9] dark:text-[#7AA4FF]">{formattedLiftLabel}</strong></>
          )}
        </span>
      </div>

      <div className="trends-paper-card-3d rounded-[20px] relative overflow-hidden interactive-card trend-network-card">
        {nodes.length === 0 ? (
          <div className="px-6 py-12 text-center bg-transparent">
            <p className="text-[13px] font-bold text-[#0F172A] dark:text-zinc-100">
              No reply or quote map yet
            </p>
            <p className="text-[12px] text-[#5B6472] dark:text-zinc-400 mt-1 max-w-md mx-auto leading-relaxed">
              Not enough direct replies, quotes, or mentions between accounts yet to draw a connection map.
            </p>
          </div>
        ) : (
          <>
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

        {/* Fixed-Height Single-Row Inspector Strip (0px shift across all nodes) */}
        {activeNode && activeRoleMeta && activeIdentity && (
          <div className="border-t border-[#E4E8F0] dark:border-[#212128] bg-[#FFFFFF]/90 dark:bg-[#121217]/95 px-4 sm:px-5 h-[68px] flex items-center gap-3 overflow-hidden">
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
                  <span className="text-[12.5px] font-bold text-[#0F172A] dark:text-zinc-100 truncate">
                    {activeIdentity.primary}
                  </span>
                  {activeIdentity.handle && (
                    <span className="text-[11px] font-medium text-[#64748B] dark:text-zinc-400 shrink-0 hidden sm:inline">
                      {activeIdentity.handle}
                    </span>
                  )}
                  <span
                    title={activeRoleMeta.explanation}
                    className={`shrink-0 text-[10px] font-semibold px-1.5 py-[1px] rounded-md border ${activeRoleMeta.badgeClass}`}
                  >
                    {activeRoleMeta.shortLabel}
                  </span>
                  <span className="shrink-0 text-[10px] font-medium px-1.5 py-[1px] rounded-md bg-[#F4F6FA] dark:bg-[#191920] border border-[#DCE2EC] dark:border-[#292933] text-[#475569] dark:text-zinc-300">
                    {activeNode.segmentLabel}
                  </span>
                  <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-[1px] rounded-md border ${SENTIMENT_COLORS[activeNode.sentiment].badge}`}>
                    {SENTIMENT_COLORS[activeNode.sentiment].label}
                  </span>
                </div>
                <div className="shrink-0 whitespace-nowrap flex items-center gap-2.5 text-[11px] text-[#64748B] dark:text-zinc-400 font-medium tnum">
                  <span><strong className="text-[#0F172A] dark:text-zinc-100">{fmtCount(activeNode.followers)}</strong> fol.</span>
                  <span title="Composite score (0–100) from followers, engagement & links">
                    Influence <strong className="text-[#2F65D9] dark:text-[#7AA4FF]">{activeNode.influenceScore}</strong>/100
                  </span>
                  <span className="hidden sm:inline" title="PageRank centrality share across mapped accounts">
                    Share <strong className="text-[#0F172A] dark:text-zinc-100">{activeNode.pagerank.toFixed(1)}%</strong>
                  </span>
                  <span className="hidden md:inline"><strong className="text-[#0F172A] dark:text-zinc-100">{activeNode.inDegree}</strong> in · <strong className="text-[#0F172A] dark:text-zinc-100">{activeNode.outDegree}</strong> out</span>
                </div>
              </div>
              <p className="text-[11.5px] text-[#5B6472] dark:text-zinc-400 truncate h-4 leading-4 mt-1">
                {activeNode.samplePost
                  ? `“${activeNode.samplePost}”`
                  : activeNode.bio
                    ? activeNode.bio
                    : "No post excerpt captured in this monitoring window"}
              </p>
            </div>
          </div>
        )}

        {/* Calm Single-Bar Scrubber & Circular Node Legend */}
        <div className="border-t border-[#E4E8F0] dark:border-[#212128] px-4 sm:px-5 py-3 bg-[#F6F8FC]/75 dark:bg-[#0D0D11]/90">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handlePlay}
              aria-label={isPlaying ? "Pause spread" : "Replay spread animation"}
              title={isPlaying ? "Pause" : "Replay spread"}
              className="trends-plate-3d w-7 h-7 rounded-full text-[#475569] dark:text-zinc-300 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              {isPlaying ? (
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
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
              aria-valuetext={`${Math.round(netStep)}% spread timeline`}
              style={{ "--slider-progress": `${netStep}%` } as React.CSSProperties}
              className="aperture-range flex-1"
            />
            <span className="text-[11px] font-semibold text-[#64748B] dark:text-zinc-400 tnum shrink-0 w-9 text-right">
              {Math.round(netStep)}%
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 mt-1.5 text-[11px] text-[#5B6472] dark:text-zinc-400 font-medium whitespace-nowrap overflow-hidden">
            {lens === "segments" ? (
              <div className="flex items-center gap-3.5 shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#2F65D9] dark:bg-[#4B7EF0] ring-2 ring-[#2F65D9]/20 dark:ring-[#5B8DF9]/25 inline-block" /> Key Voice
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#FFFFFF] dark:bg-[#151A18] border-[1.75px] border-[#16a34a] dark:border-[#3CC48C] inline-block" /> Connector
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#FFFBEB] dark:bg-[#271C0B] border-[1.75px] border-[#d97706] inline-block" /> Early Poster
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#FFFFFF] dark:bg-[#17171D] border-[1.75px] border-[#94A3B8] dark:border-[#4A4A58] inline-block" /> Participant
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-3.5 shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#16a34a] inline-block" /> Positive
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#d97706] inline-block" /> Mixed
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#FFFFFF] dark:bg-[#17171D] border-[1.75px] border-[#CBD5E1] dark:border-[#353542] inline-block" /> Neutral
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#dc2626] inline-block" /> Critical
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={openVisualizeMode}
              className="text-[11px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:underline cursor-pointer truncate"
            >
              Showing {inlineBackbone.nodes.length} of {nodes.length} accounts · Open full map →
            </button>
          </div>
        </div>
          </>
        )}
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
        <div className="flex flex-col max-h-[92vh] bg-[#FFFFFF] dark:bg-[#111115]">
          <div className="flex flex-wrap items-start justify-between gap-4 px-5 sm:px-7 py-4 border-b border-[#E4E8F0] dark:border-[#212128] bg-[#FFFFFF] dark:bg-[#121217]">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-1.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#2F65D9] dark:text-[#7AA4FF]">
                  Account Network
                </span>
                <span className="text-[11px] font-medium text-[#475569] dark:text-zinc-300 bg-[#F4F6FA] dark:bg-[#191920] border border-[#DCE2EC] dark:border-[#282832] px-2.5 py-0.5 rounded-full tnum">
                  {relationshipSummaryText}
                </span>
                {formattedLiftLabel && (
                  <span className="text-[11px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] bg-[#EDF2FC] dark:bg-[#192236] border border-[#C8D8F5] dark:border-[#2E477B] px-2.5 py-0.5 rounded-full tnum">
                    {formattedLiftLabel}
                  </span>
                )}
              </div>
              <h3 id={modalTitleId} className="text-lg sm:text-xl font-bold text-[#0F172A] dark:text-zinc-100 tracking-tight truncate">
                {topic?.name ? `${topic.name} · Segment & Sentiment Spread` : "Segment & Sentiment Spread"}
              </h3>
              <p className="text-xs text-[#5B6472] dark:text-zinc-400 mt-1 truncate h-4">{vizNarrativeText}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="flex items-center bg-[#F4F6FA] dark:bg-[#0D0D11] border border-[#DCE2EC] dark:border-[#24242C] rounded-lg p-0.5 text-xs font-medium text-[#525E70] dark:text-zinc-400">
                <button
                  type="button"
                  onClick={() => setLens("segments")}
                  className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                    lens === "segments" ? "bg-[#FFFFFF] dark:bg-[#1B1B22] shadow-xs font-bold text-[#0F172A] dark:text-zinc-100" : "hover:bg-[#FFFFFF]/60 dark:hover:bg-[#18181D]"
                  }`}
                >
                  User Roles
                </button>
                <button
                  type="button"
                  onClick={() => setLens("sentiment")}
                  className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                    lens === "sentiment" ? "bg-[#FFFFFF] dark:bg-[#1B1B22] shadow-xs font-bold text-[#0F172A] dark:text-zinc-100" : "hover:bg-[#FFFFFF]/60 dark:hover:bg-[#18181D]"
                  }`}
                >
                  Mood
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
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#2F65D9] hover:bg-[#2352B8] text-white transition-colors cursor-pointer"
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
                className="trends-plate-3d inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#475569] dark:text-zinc-300 hover:text-[#0F172A] dark:hover:text-white transition-colors cursor-pointer"
                title="Restart timeline from origin segment"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="1 4 1 10 7 10" />
                  <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                </svg>
                Restart
              </button>

              <div className="flex items-center bg-[#F4F6FA] dark:bg-[#0D0D11] border border-[#DCE2EC] dark:border-[#24242C] rounded-lg p-0.5 text-xs font-medium text-[#525E70] dark:text-zinc-400">
                {([0.5, 1, 2] as PlaybackSpeed[]).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setVizSpeed(spd)}
                    className={`px-2 py-1 rounded-md transition-all cursor-pointer tnum ${
                      vizSpeed === spd
                        ? "bg-[#FFFFFF] dark:bg-[#1B1B22] shadow-xs font-bold text-[#0F172A] dark:text-zinc-100"
                        : "hover:bg-[#FFFFFF]/60 dark:hover:bg-[#18181D]"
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
                className="p-2 text-[#64748B] dark:text-zinc-400 hover:text-[#0F172A] dark:hover:text-white hover:bg-[#F4F6FA] dark:hover:bg-[#1B1B22] rounded-full transition-colors cursor-pointer"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>

          <div className="px-5 sm:px-7 pt-2.5 pb-0 flex flex-wrap items-center justify-between gap-2 bg-[#FFFFFF] dark:bg-[#121217] border-b border-[#E4E8F0] dark:border-[#212128]">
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
                        ? "border-[#2F65D9] dark:border-[#5B8DF9] text-[#0F172A] dark:text-zinc-100"
                        : reached
                          ? "border-transparent text-[#475569] dark:text-zinc-300 hover:text-[#0F172A] dark:hover:text-white"
                          : "border-transparent text-[#94A3B8] dark:text-zinc-500 hover:text-[#475569] dark:hover:text-zinc-300"
                    }`}
                  >
                    {idx + 1}. {seg.label} ({seg.relativeTime})
                  </button>
                );
              })}
            </div>
            <div className="pb-2 text-[11px] font-medium text-[#64748B] dark:text-zinc-400 tnum">
              <strong className="text-[#0F172A] dark:text-zinc-100">{activatedNodesSorted.length}</strong> / {nodes.length} accounts ·{" "}
              <strong className="text-[#2F65D9] dark:text-[#7AA4FF]">{Math.round(vizProgress)}%</strong> complete
            </div>
          </div>

          <div className="px-4 sm:px-7 py-2 flex-1 min-h-0 flex items-center justify-center bg-[#FAFBFD] dark:bg-[#0B0B0F]">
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

          <div className="border-t border-[#E4E8F0] dark:border-[#212128] bg-[#F6F8FC]/85 dark:bg-[#0D0D11] px-5 sm:px-7 py-3 space-y-2.5">
            {latestActiveNode && vizActiveIdentity && (
              <div className="trends-plate-3d flex items-center gap-3 rounded-xl px-3.5 h-[62px] overflow-hidden">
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
                      <span className="text-xs font-bold text-[#0F172A] dark:text-zinc-100 truncate">
                        {vizActiveIdentity.primary}
                      </span>
                      {vizActiveIdentity.handle && (
                        <span className="text-[11px] font-medium text-[#64748B] dark:text-zinc-400 shrink-0 hidden sm:inline">
                          {vizActiveIdentity.handle}
                        </span>
                      )}
                      <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-[1px] rounded-md border ${roleBadgeMeta(latestActiveNode.kolRole, latestActiveNode.tier).badgeClass}`}>
                        {roleBadgeMeta(latestActiveNode.kolRole, latestActiveNode.tier).shortLabel}
                      </span>
                      <span className="shrink-0 text-[10px] font-medium px-1.5 py-[1px] rounded-md bg-[#F4F6FA] dark:bg-[#191920] border border-[#DCE2EC] dark:border-[#292933] text-[#475569] dark:text-zinc-300">
                        {latestActiveNode.segmentLabel}
                      </span>
                      <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-[1px] rounded-md border ${SENTIMENT_COLORS[latestActiveNode.sentiment].badge}`}>
                        {SENTIMENT_COLORS[latestActiveNode.sentiment].label}
                      </span>
                    </div>
                    <div className="shrink-0 whitespace-nowrap text-[11px] font-medium text-[#64748B] dark:text-zinc-400 tnum flex items-center gap-2.5">
                      <span>KOL <strong className="text-[#2F65D9] dark:text-[#7AA4FF]">{latestActiveNode.influenceScore}</strong></span>
                      <span>PR <strong className="text-[#0F172A] dark:text-zinc-100">{latestActiveNode.pagerank.toFixed(1)}%</strong></span>
                      <span><strong className="text-[#0F172A] dark:text-zinc-100">{fmtCount(latestActiveNode.followers)}</strong> fol.</span>
                    </div>
                  </div>
                  <p className="text-[11.5px] text-[#5B6472] dark:text-zinc-400 truncate h-4 leading-4 mt-1">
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
                        ? "bg-[#EDF2FC] dark:bg-[#192236] border-[#BFD0EC] dark:border-[#34508A] shadow-2xs"
                        : "trends-plate-3d hover:border-[#BFD0EC] dark:hover:border-[#384A6B]"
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
                      <div className="text-[11px] font-semibold text-[#0F172A] dark:text-zinc-100 max-w-[100px] truncate">
                        @{n.label}
                      </div>
                      <div className="text-[9.5px] text-[#64748B] dark:text-zinc-400 font-medium truncate max-w-[105px]">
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
                aria-valuetext={`${Math.round(vizProgress)}% spread timeline`}
                style={{ "--slider-progress": `${vizProgress}%` } as React.CSSProperties}
                className="aperture-range w-full"
              />
            </div>
          </div>
        </div>
      </dialog>
    </>
  );
}
