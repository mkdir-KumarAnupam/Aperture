export const C = {
  blue: "var(--emo-blue, #1a73e8)",
  green: "var(--emo-green, #34a853)",
  yellow: "var(--emo-yellow, #fbbc04)",
  red: "var(--emo-red, #ea4335)",
  purple: "var(--emo-purple, #a142f4)",
  grey: "var(--emo-grey, #9aa0a6)",
  teal: "var(--emo-teal, #12b5cb)",
};

export const EMO = [
  { k: "excitement", label: "Excitement", c: C.green },
  { k: "supportive", label: "Supportive", c: C.teal },
  { k: "anxiety", label: "Anxiety", c: C.yellow },
  { k: "sarcasm", label: "Sarcasm", c: C.purple },
  { k: "against", label: "Against", c: C.red },
  { k: "neutral", label: "Neutral", c: C.grey },
];

export const STATES = [
  ["Ladakh", "LDK", 4, 0],
  ["Jammu & Kashmir", "J&K", 3, 1],
  ["Himachal", "HP", 4, 1],
  ["Uttarakhand", "UK", 5, 1],
  ["Punjab", "PB", 3, 2],
  ["Haryana", "HR", 4, 2],
  ["Delhi", "DL", 5, 2],
  ["Sikkim", "SK", 8, 2],
  ["Arunachal", "AR", 10, 2],
  ["Rajasthan", "RJ", 2, 3],
  ["Uttar Pradesh", "UP", 5, 3],
  ["Bihar", "BR", 7, 3],
  ["Assam", "AS", 9, 3],
  ["Nagaland", "NL", 10, 3],
  ["Gujarat", "GJ", 2, 4],
  ["Madhya Pradesh", "MP", 4, 4],
  ["Jharkhand", "JH", 7, 4],
  ["West Bengal", "WB", 8, 4],
  ["Meghalaya", "ML", 9, 4],
  ["Manipur", "MN", 10, 4],
  ["Maharashtra", "MH", 3, 5],
  ["Chhattisgarh", "CG", 5, 5],
  ["Odisha", "OD", 7, 5],
  ["Tripura", "TR", 9, 5],
  ["Mizoram", "MZ", 10, 5],
  ["Goa", "GA", 2, 6],
  ["Telangana", "TS", 4, 6],
  ["Andhra Pradesh", "AP", 6, 6],
  ["Karnataka", "KA", 3, 7],
  ["Tamil Nadu", "TN", 5, 7],
  ["Andaman", "AN", 9, 7],
  ["Kerala", "KL", 4, 8],
];

export const RANGES = [
  { id: "1H", label: "1H", n: 12, step: "5 min" },
  { id: "3H", label: "3H", n: 18, step: "10 min" },
  { id: "6H", label: "6H", n: 24, step: "15 min" },
  { id: "12H", label: "12H", n: 24, step: "30 min" },
  { id: "1D", label: "1D", n: 24, step: "hourly" },
  { id: "7D", label: "7D", n: 28, step: "6 hourly" },
  { id: "30D", label: "30D", n: 30, step: "daily" },
];

export const REGIONS = ["All India", "North", "West", "South", "East & North-East"];

export const REGION_OF: Record<string, string> = {
  Ladakh: "North",
  "Jammu & Kashmir": "North",
  Himachal: "North",
  Uttarakhand: "North",
  Punjab: "North",
  Haryana: "North",
  Delhi: "North",
  Rajasthan: "North",
  "Uttar Pradesh": "North",
  Gujarat: "West",
  "Madhya Pradesh": "West",
  Maharashtra: "West",
  Goa: "West",
  Chhattisgarh: "West",
  Telangana: "South",
  "Andhra Pradesh": "South",
  Karnataka: "South",
  "Tamil Nadu": "South",
  Kerala: "South",
  Andaman: "South",
  Bihar: "East & North-East",
  Jharkhand: "East & North-East",
  "West Bengal": "East & North-East",
  Odisha: "East & North-East",
  Assam: "East & North-East",
  Sikkim: "East & North-East",
  Arunachal: "East & North-East",
  Nagaland: "East & North-East",
  Meghalaya: "East & North-East",
  Manipur: "East & North-East",
  Tripura: "East & North-East",
  Mizoram: "East & North-East",
};

export const fmt = (n: number) => {
  if (n >= 1e6) {
    const val = (n / 1e6).toFixed(1);
    return val.endsWith(".0") ? val.slice(0, -2) + "M" : val + "M";
  }
  if (n >= 1e3) {
    const val = (n / 1e3).toFixed(1);
    return val.endsWith(".0") ? val.slice(0, -2) + "K" : val + "K";
  }
  return Math.round(n).toString();
};

export function rng(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const lerpColor = (t: number, dark = false) => {
  const clamped = Math.max(0, Math.min(1, t));
  const a = dark ? [27, 27, 34] : [232, 240, 254];
  const b = dark ? [84, 134, 242] : [26, 115, 232];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * clamped)).join(",")})`;
};

export function seriesFor(t: any, range: string, region: string, seedMod: string = "") {
  const R = RANGES.find((r) => r.id === range)!;
  const n = R.n;
  const fc = 6;
  const r = rng(hash(t.id + range + region + seedMod));
  const out = [];
  let base = 28 + r() * 22;
  for (let i = 0; i < n + fc; i++) {
    const p = i / (n - 1);
    base += (t.growth / 100) * (1.1 + r() * 1.4) - 0.6 + Math.sin(p * 7 + (hash(t.id + seedMod) % 6)) * 1.6;
    let v = base + r() * 9 - 4;
    t.events.forEach((e: any) => {
      const d = Math.abs(p - e.at);
      if (d < 0.06) v += 34 * (1 - d / 0.06);
    });
    out.push(Math.max(4, v));
  }
  const mx = Math.max(...out);
  const scale = seedMod ? 0.3 + (hash(seedMod) % 65) / 100 : 1;
  return out.map((v) => Math.min(100, (v / mx) * 100 * scale));
}

export function stateScore(t: any, name: string) {
  if (t?.isRealData || (t?.stateScores && Object.keys(t.stateScores).length > 0)) {
    return Math.round(Math.min(100, Math.max(0, Number(t?.stateScores?.[name] ?? 0))));
  }
  const h = hash(t.id + name) / 4294967296;
  let v = 22 + h * 58;
  if (t.hubs?.includes(name)) v = 76 + h * 24;
  return Math.round(Math.min(100, v));
}

export function regionFactor(t: any, state: string | null, region: string) {
  if (state) return (stateScore(t, state) / 100) * 0.34;
  if (region === "All India") return 1;
  const share = { North: 0.26, West: 0.24, South: 0.31, "East & North-East": 0.19 }[region] || 1;
  const boost = t.hubs.some((h: string) => REGION_OF[h] === region) ? 1.35 : 0.8;
  return share * boost;
}

export const volOf = (t: any, state: string | null, region: string) =>
  t.vol * regionFactor(t, state, region);
export const reachOf = (t: any, state: string | null, region: string) =>
  t.reach * regionFactor(t, state, region);

export function wavePath(s: number[]) {
  const n = s.length;
  const X = (i2: number) => (i2 / (n - 1)) * 1000;
  let d = `M0,${s[0] * 4}`;
  for (let k = 1; k < n; k++) {
    const cx = (X(k - 1) + X(k)) / 2;
    d += ` C${cx},${s[k - 1] * 4} ${cx},${s[k] * 4} ${X(k)},${s[k] * 4}`;
  }
  return d;
}

/** Build a C1-continuous two-period SVG wave path spanning 0..2000 for seamless CSS drift. */
export function seamlessWavePath(cyclePoints: number[]) {
  const repeated = [...cyclePoints.slice(0, -1), ...cyclePoints];
  const n = repeated.length;
  const xAt = (i: number) => (i / (n - 1)) * 2000;
  let d = `M0,${repeated[0] * 4}`;
  for (let k = 1; k < n; k++) {
    const cx = (xAt(k - 1) + xAt(k)) / 2;
    d += ` C${cx},${repeated[k - 1] * 4} ${cx},${repeated[k] * 4} ${xAt(k)},${repeated[k] * 4}`;
  }
  return d;
}

/**
 * Format growth velocity without extreme 1500%/2000% synthetic percentages.
 * Converts 100%+ surges into readable multipliers (e.g. 2.5x, 4.2x) cleanly.
 */
export function formatGrowthLabel(growth: number): string {
  const rounded = Math.round(Number(growth) || 0);
  if (rounded >= 100) {
    const mult = 1 + rounded / 100;
    const formatted = mult >= 10 ? String(Math.round(mult)) : mult.toFixed(1).replace(/\.0$/, "");
    return `${formatted}×`;
  }
  if (rounded > 0) return `+${rounded}%`;
  return `${rounded}%`;
}
