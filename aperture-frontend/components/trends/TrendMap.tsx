"use client";

import { useEffect, useMemo, useState, useRef } from "react";
import { stateScore, REGION_OF, lerpColor, C } from "@/lib/data";

const EXTRA: Record<string, string> = {
  orissa:'Odisha',uttaranchal:'Uttarakhand',nctofdelhi:'Delhi',pondicherry:'Andhra Pradesh',puducherry:'Andhra Pradesh',chandigarh:'Punjab',lakshadweep:'Kerala',daman:'Gujarat',dadranagarhaveli:'Gujarat',damandiu:'Gujarat',
  inka:'Karnataka',intg:'Telangana',inmh:'Maharashtra',indl:'Delhi',inup:'Uttar Pradesh',inbr:'Bihar',inrj:'Rajasthan',ingj:'Gujarat',intn:'Tamil Nadu',inwb:'West Bengal',inpb:'Punjab',inkl:'Kerala',inas:'Assam',inmp:'Madhya Pradesh',inap:'Andhra Pradesh'
};

const norm = (s: string) => (s||'').toLowerCase().replace(/&/g,' and ').replace(/\band\b/g,' ').replace(/[^a-z]/g,'');
import { STATES } from "@/lib/data";

const SN = STATES.map(([name]) => ({ name: name as string, n: norm(name as string) }));

function matchState(label: string | null) {
  const l = norm(label || '');
  if (!l) return null;
  if (EXTRA[l]) return EXTRA[l];
  let h = SN.find((s) => s.n === l) || SN.find((s) => l.includes(s.n) || s.n.includes(l));
  if (h) return h.name;
  for (const k in EXTRA) {
    if (l.includes(k)) return EXTRA[k];
  }
  return null;
}

export function TrendMap({ topic, region, selectedState, setSelectedState }: { topic: any; region: string; selectedState: string | null; setSelectedState: (s: string | null) => void; }) {
  const mapRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [mapSvgStr, setMapSvgStr] = useState<string | null>(null);
  const [mapState, setMapState] = useState<'loading' | 'ok' | 'fail'>('loading');
  const [tip, setTip] = useState<{ html: string; x: number; y: number } | null>(null);

  const originState = useMemo(() => {
    const hubs: string[] = Array.isArray(topic?.hubs) ? topic.hubs : [];
    if (region === 'All India') {
      if (hubs[0]) return hubs[0];
    } else {
      const matchInZone = hubs.find((h) => REGION_OF[h] === region);
      if (matchInZone) return matchInZone;
    }
    const scored = Object.entries((topic?.stateScores || {}) as Record<string, number>)
      .filter(([st, val]) => Number(val) > 0 && (region === 'All India' || REGION_OF[st] === region))
      .sort((a, b) => Number(b[1]) - Number(a[1]));
    return scored[0]?.[0] || hubs[0] || null;
  }, [topic, region]);

  const isZoneFallbackOrigin = Boolean(
    region !== 'All India' && originState && topic?.hubs?.[0] && originState !== topic.hubs[0]
  );

  useEffect(() => {
    async function fetchMap() {
      try {
        const res = await fetch('https://cdn.jsdelivr.net/npm/@svg-maps/india@1.0.1/india.svg');
        if (res.ok) {
          const txt = await res.text();
          setMapSvgStr(txt);
          setMapState('ok');
        } else {
          setMapState('fail');
        }
      } catch (e) {
        setMapState('fail');
      }
    }
    fetchMap();
  }, []);

  useEffect(() => {
    if (mapState !== 'ok' || !mapSvgStr || !mapRef.current) return;
    const host = mapRef.current;
    host.innerHTML = '';
    
    const doc = new DOMParser().parseFromString(mapSvgStr, 'image/svg+xml');
    const svg = doc.querySelector('svg');
    if (!svg) return;
    
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.setAttribute('style', `width:100%;height:100%;transform-origin:center;transform:scale(${zoom});transition:transform 0.4s cubic-bezier(0.2, 0.8, 0.2, 1)`);

    let defs = svg.querySelector('defs');
    if (!defs) {
      defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
      svg.prepend(defs);
    }

    if (!svg.querySelector('#checkPattern')) {
      const pattern = document.createElementNS('http://www.w3.org/2000/svg', 'pattern');
      pattern.setAttribute('id', 'checkPattern');
      pattern.setAttribute('patternUnits', 'userSpaceOnUse');
      pattern.setAttribute('width', '8');
      pattern.setAttribute('height', '8');
      pattern.setAttribute('patternTransform', 'rotate(45)');

      const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bg.setAttribute('width', '8');
      bg.setAttribute('height', '8');
      bg.setAttribute('fill', '#fbbc04');

      const line1 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line1.setAttribute('x1', '0'); line1.setAttribute('y1', '0');
      line1.setAttribute('x2', '0'); line1.setAttribute('y2', '8');
      line1.setAttribute('stroke', '#ffffff');
      line1.setAttribute('stroke-width', '2');
      line1.setAttribute('opacity', '0.8');

      const line2 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line2.setAttribute('x1', '0'); line2.setAttribute('y1', '0');
      line2.setAttribute('x2', '8'); line2.setAttribute('y2', '0');
      line2.setAttribute('stroke', '#ffffff');
      line2.setAttribute('stroke-width', '2');
      line2.setAttribute('opacity', '0.8');

      pattern.appendChild(bg);
      pattern.appendChild(line1);
      pattern.appendChild(line2);
      defs.appendChild(pattern);
    }

    let styleEl = svg.querySelector('style#mapHoverStyle');
    if (!styleEl) {
      styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      styleEl.setAttribute('id', 'mapHoverStyle');
      styleEl.textContent = `
        path.map-state {
          transition: fill 0.2s ease, stroke 0.15s ease, stroke-width 0.15s ease;
        }
        path.map-state.in-region {
          cursor: pointer;
        }
        path.map-state.in-region:hover {
          stroke: #202124 !important;
          stroke-width: 2.5px !important;
        }
      `;
      svg.prepend(styleEl);
    }

    const paths = svg.querySelectorAll('path');
    paths.forEach(p => {
      const id = p.getAttribute('name') || p.getAttribute('title') || p.getAttribute('id');
      const sName = matchState(id);
      if (!sName) { p.setAttribute('fill', '#f1f3f4'); return; }

      const score = stateScore(topic, sName);
      const inRegion = region === 'All India' || REGION_OF[sName] === region;
      const isSelected = selectedState === sName;
      const isOrigin = Boolean(originState && sName === originState);

      let fill = '#f1f3f4';
      if (inRegion) fill = lerpColor(score / 100);
      if (selectedState && !isSelected && inRegion) fill = '#e8eaed';
      if (isSelected) fill = C.yellow;
      if (isOrigin && inRegion) fill = 'url(#checkPattern)';

      p.classList.add('map-state');
      if (inRegion) {
        p.classList.add('in-region');
        p.setAttribute('data-sname', sName);
        p.setAttribute('data-score', String(score));
        if (isOrigin) p.setAttribute('data-origin', 'true');
      } else {
        p.classList.remove('in-region');
        p.removeAttribute('data-sname');
        p.removeAttribute('data-score');
        p.removeAttribute('data-origin');
      }

      p.setAttribute('fill', fill);
      p.setAttribute('stroke', isOrigin ? '#f9ab00' : isSelected ? '#2F65D9' : '#ffffff');
      p.setAttribute('stroke-width', isOrigin || isSelected ? '2.5' : '1.5');
      if (isOrigin) p.parentNode?.appendChild(p);
    });

    svg.addEventListener('mousemove', (ev) => {
      const target = (ev.target as Element)?.closest('path.map-state.in-region');
      if (target) {
        const sName = target.getAttribute('data-sname');
        const score = target.getAttribute('data-score');
        const hostRect = host.getBoundingClientRect();
        setTip({
          html: `<p class="font-bold text-white mb-0.5">${sName}</p><p class="text-gray-400">Relevance score: <span class="text-white font-medium">${score}</span></p>`,
          x: ev.clientX - hostRect.left,
          y: ev.clientY - hostRect.top
        });
      } else {
        setTip(null);
      }
    });

    svg.addEventListener('mouseleave', () => {
      setTip(null);
    });

    svg.addEventListener('click', (ev) => {
      const target = (ev.target as Element)?.closest('path.map-state.in-region');
      if (target) {
        const sName = target.getAttribute('data-sname');
        if (sName) {
          setSelectedState(selectedState === sName ? null : sName);
        }
      }
    });

    host.appendChild(svg);
  }, [mapState, mapSvgStr, topic, region, selectedState, zoom, setSelectedState, originState]);

  return (
    <div className="relative w-full min-h-[500px] trends-plate-3d rounded-2xl overflow-hidden interactive-card trend-map-card">
      <div ref={mapRef} className="w-full h-[500px] flex items-center justify-center trend-map-inner">
        {mapState === 'loading' && <p className="text-sm font-medium text-gray-400 animate-pulse">Loading map geometry...</p>}
        {mapState === 'fail' && <p className="text-sm text-gray-400">Map data unavailable.</p>}
      </div>

      {tip && (
        <div
          className="absolute z-20 pointer-events-none bg-gray-900 text-white shadow-xl rounded-md px-3 py-2 text-xs transition-all duration-75 ease-out"
          style={{ left: Math.min(tip.x + 14, 500), top: tip.y - 10 }}
          dangerouslySetInnerHTML={{ __html: tip.html }}
        ></div>
      )}

      <div className="absolute right-3 top-3 flex flex-col bg-[#FFFFFF] border border-[#DCE2EC] rounded-md shadow-sm text-gray-600 overflow-hidden">
        <button onClick={() => setZoom((z) => Math.min(3, z + 0.5))} className="w-8 h-8 hover:bg-[#F4F6FA] hover:text-[#2F65D9] border-b border-[#E6EAF2] transition-colors text-lg cursor-pointer" aria-label="Zoom in">+</button>
        <button onClick={() => setZoom((z) => Math.max(1, z - 0.5))} className="w-8 h-8 hover:bg-[#F4F6FA] hover:text-[#2F65D9] transition-colors text-lg cursor-pointer" aria-label="Zoom out">−</button>
      </div>

      <div className="absolute bottom-4 left-4 bg-[#FFFFFF]/95 backdrop-blur-xs px-3 py-2 rounded-lg border border-[#DCE2EC] shadow-sm text-[10px] font-bold text-gray-600 uppercase tracking-widest flex items-center gap-2 select-none z-10">
        <span>Low</span>
        <div className="segmented-scale">
          <span className="seg-1"></span><span className="seg-2"></span><span className="seg-3"></span><span className="seg-4"></span><span className="seg-5"></span>
        </div>
        <span>High</span>
      </div>

      <div className="absolute bottom-4 right-4 bg-[#FFFFFF]/95 backdrop-blur-xs px-3 py-2 rounded-lg border border-[#DCE2EC] shadow-sm flex items-center gap-1.5 select-none z-10">
        <span 
          className="w-3.5 h-3.5 rounded-[3px] border border-[#f9ab00] shrink-0 shadow-xs" 
          style={{ 
            backgroundColor: '#fbbc04',
            backgroundImage: 'repeating-linear-gradient(45deg, transparent, transparent 2px, rgba(255,255,255,0.75) 2px, rgba(255,255,255,0.75) 4px)'
          }}
        />
        <span className="text-[11px] font-semibold text-gray-700 whitespace-nowrap">
          {originState
            ? `${isZoneFallbackOrigin ? `${region} hub` : "Origin"}: ${originState}`
            : "Trend origin"}
          {topic?.geoMeta?.source && topic.geoMeta.source !== "google_trends" && (
            <span className="ml-1 text-[10px] font-normal text-gray-400">
              ({topic.geoMeta.source === "social_signals" ? "social" : "est."})
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
