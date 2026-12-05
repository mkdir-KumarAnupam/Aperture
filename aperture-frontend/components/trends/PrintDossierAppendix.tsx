"use client";

import { useMemo } from "react";
import { fmt } from "@/lib/data";
import { buildTrendDossierData } from "@/lib/trend-export";

export function PrintDossierHeader({
  topic,
  range,
  region,
  selectedState,
}: {
  topic: any;
  range: string;
  region: string;
  selectedState: string | null;
}) {
  const dossier = useMemo(
    () => buildTrendDossierData(topic, { range, region, selectedState }),
    [topic, range, region, selectedState]
  );

  return (
    <div className="hidden print:block mb-5 pb-3.5 border-b border-[#DCE2EC]">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-[0.1em] text-[#475569]">
        <span>Aperture Intelligence Dossier · {dossier.dossierRef}</span>
        <span>
          {dossier.category} · {dossier.scopeLabel} · Window {dossier.range}
        </span>
        <span>Issued {dossier.issuedAtDisplay}</span>
      </div>
    </div>
  );
}

export function PrintDossierAppendix({
  topic,
  range,
  region,
  selectedState,
}: {
  topic: any;
  range: string;
  region: string;
  selectedState: string | null;
}) {
  const d = useMemo(
    () => buildTrendDossierData(topic, { range, region, selectedState }),
    [topic, range, region, selectedState]
  );

  return (
    <div className="hidden print:block mt-10 pt-8 border-t-2 border-[#DCE2EC] space-y-7 text-[#0F172A]">
      <div className="print-avoid-break">
        <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#2F65D9] mb-1">
          Complete Intelligence Appendix
        </p>
        <h2 className="text-lg font-bold text-[#0F172A] tracking-tight">
          Structured Data &amp; Evidence Ledger — {d.name}
        </h2>
        <p className="text-xs text-[#475569] mt-0.5">
          Full export of channel distribution, narrative descriptions, emotional evidence, regional state indices, KOL network metrics, and metadata captured for {d.scopeLabel} ({d.range}).
        </p>
      </div>

      {/* A. Channel Distribution & Sample Overview */}
      <section className="print-avoid-break rounded-xl border border-[#DCE2EC] p-4 bg-[#F8FAFD]">
        <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#475569] mb-3">
          A. Channel Distribution, Sample Coverage &amp; Forecast
        </h3>
        <div className="grid grid-cols-5 gap-3 text-xs mb-3">
          <div className="rounded-lg border border-[#DCE2EC] bg-white px-3 py-2">
            <p className="text-[10px] font-bold uppercase text-[#64748B]">X Share</p>
            <p className="text-sm font-bold tnum mt-0.5">{d.platformMix.X}%</p>
          </div>
          <div className="rounded-lg border border-[#DCE2EC] bg-white px-3 py-2">
            <p className="text-[10px] font-bold uppercase text-[#64748B]">Telegram Share</p>
            <p className="text-sm font-bold tnum mt-0.5">{d.platformMix.Telegram}%</p>
          </div>
          <div className="rounded-lg border border-[#DCE2EC] bg-white px-3 py-2">
            <p className="text-[10px] font-bold uppercase text-[#64748B]">Reddit Share</p>
            <p className="text-sm font-bold tnum mt-0.5">{d.platformMix.Reddit}%</p>
          </div>
          <div className="rounded-lg border border-[#DCE2EC] bg-white px-3 py-2">
            <p className="text-[10px] font-bold uppercase text-[#64748B]">YouTube Share</p>
            <p className="text-sm font-bold tnum mt-0.5">{d.platformMix.YouTube ?? 0}%</p>
          </div>
          <div className="rounded-lg border border-[#DCE2EC] bg-white px-3 py-2">
            <p className="text-[10px] font-bold uppercase text-[#64748B]">Emotion Polarity</p>
            <p className="text-sm font-bold tnum mt-0.5">{d.polarityScore} / 5</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-[#475569] tnum">
          {d.sampleSize !== null && <span>Sample posts: <strong className="text-[#0F172A]">{d.sampleSize}</strong></span>}
          {d.uniqueAuthors !== null && <span>Unique authors: <strong className="text-[#0F172A]">{d.uniqueAuthors}</strong></span>}
          {d.snapshotCount !== null && <span>Snapshots: <strong className="text-[#0F172A]">{d.snapshotCount}</strong></span>}
          {d.forecast && (
            <span>
              Forecast: <strong className="text-[#0F172A] capitalize">{d.forecast.direction}</strong> ({d.forecast.confidence} confidence
              {d.forecast.breakoutProbability !== null ? `, ${d.forecast.breakoutProbability}% breakout` : ""})
            </span>
          )}
        </div>
      </section>

      {/* B. Full Narratives Breakdown */}
      {d.narratives.length > 0 && (
        <section className="space-y-2.5">
          <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#475569] print-break-after-avoid">
            B. Complete Narrative Breakdown ({d.narratives.length})
          </h3>
          <div className="space-y-2.5">
            {d.narratives.map((n, idx) => (
              <div
                key={n.id}
                className="print-avoid-break rounded-xl border border-[#DCE2EC] bg-white p-3.5 text-xs"
              >
                <div className="flex items-baseline justify-between gap-3 mb-1">
                  <p className="font-bold text-[#0F172A]">
                    {idx + 1}. {n.title}
                  </p>
                  <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#2F65D9] shrink-0 tnum">
                    {n.sentiment} · {n.stance}
                    {n.share !== null ? ` · ${n.share}%` : ""}
                    {n.volume !== null ? ` (${n.volume} posts)` : ""}
                  </span>
                </div>
                {n.description && (
                  <p className="text-[11.5px] text-[#475569] leading-relaxed mb-1.5">{n.description}</p>
                )}
                {n.keywords.length > 0 && (
                  <p className="text-[10.5px] text-[#64748B] mb-1">
                    <strong className="text-[#334155]">Keywords:</strong> {n.keywords.join(", ")}
                  </p>
                )}
                {n.samplePosts.slice(0, 2).map((sp, sIdx) => (
                  <p key={sIdx} className="text-[10.5px] text-[#475569] pl-2.5 border-l-2 border-[#C8D8F5] mt-1">
                    <strong className="text-[#0F172A]">[{sp.platform}] {sp.author}:</strong> &ldquo;{sp.text}&rdquo;
                  </p>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* C. Emotional Signal Evidence */}
      <section className="print-avoid-break">
        <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#475569] mb-2">
          C. Emotional Signals &amp; Supporting Evidence
        </h3>
        <table className="w-full text-left border-collapse text-[11px] border border-[#DCE2EC]">
          <thead>
            <tr className="bg-[#F4F6FA] border-b border-[#DCE2EC] text-[10px] font-bold uppercase tracking-[0.06em] text-[#475569]">
              <th className="py-1.5 px-2.5">Signal</th>
              <th className="py-1.5 px-2.5 w-14 text-right">Share</th>
              <th className="py-1.5 px-2.5">Evidence Excerpt</th>
              <th className="py-1.5 px-2.5 w-28">Confidence</th>
            </tr>
          </thead>
          <tbody>
            {d.emotions.map((em) => (
              <tr key={em.key} className="border-b border-[#E6EAF2] last:border-0">
                <td className="py-1.5 px-2.5 font-semibold text-[#0F172A]">{em.label}</td>
                <td className="py-1.5 px-2.5 text-right font-bold tnum">{em.pct}%</td>
                <td className="py-1.5 px-2.5 text-[#475569]">{em.quote}</td>
                <td className="py-1.5 px-2.5 text-[#64748B]">{em.confidence}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* D. Regional State Scores & Audience Profile */}
      <div className="grid grid-cols-2 gap-4 print-avoid-break">
        <section>
          <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#475569] mb-2">
            D. Regional State Relevance ({d.geography.originState} origin)
          </h3>
          <table className="w-full text-left border-collapse text-[11px] border border-[#DCE2EC]">
            <thead>
              <tr className="bg-[#F4F6FA] border-b border-[#DCE2EC] text-[10px] font-bold uppercase tracking-[0.06em] text-[#475569]">
                <th className="py-1.5 px-2.5">State / UT</th>
                <th className="py-1.5 px-2.5 text-right">Score</th>
              </tr>
            </thead>
            <tbody>
              {d.geography.states.slice(0, 14).map((s) => (
                <tr key={s.state} className="border-b border-[#E6EAF2] last:border-0">
                  <td className="py-1 px-2.5 font-medium text-[#0F172A]">{s.state}</td>
                  <td className="py-1 px-2.5 text-right font-bold tnum">{s.score}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="space-y-3">
          <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#475569] mb-2">
            E. Demographics &amp; Keywords
          </h3>
          <div className="rounded-xl border border-[#DCE2EC] p-3 text-[11px] space-y-1.5 bg-white">
            <p className="text-[#475569]">
              <strong className="text-[#0F172A]">Source:</strong> {d.demographics.inferenceSource} ({d.demographics.profilesAnalyzed} profiles)
            </p>
            {d.demographics.ages.length > 0 && (
              <p className="text-[#475569] tnum">
                <strong className="text-[#0F172A]">Ages:</strong> {d.demographics.ages.map((a) => `${a.label} (${a.pct}%)`).join(" · ")}
              </p>
            )}
            {d.demographics.gender.length > 0 && (
              <p className="text-[#475569] tnum">
                <strong className="text-[#0F172A]">Gender:</strong> {d.demographics.gender.map((g) => `${g.label} (${g.pct}%)`).join(" · ")}
              </p>
            )}
            {d.demographics.languages.length > 0 && (
              <p className="text-[#475569] tnum">
                <strong className="text-[#0F172A]">Languages:</strong> {d.demographics.languages.map((l) => `${l.label} (${l.pct}%)`).join(" · ")}
              </p>
            )}
            {d.demographics.cohorts.length > 0 && (
              <p className="text-[#475569]">
                <strong className="text-[#0F172A]">Key Cohorts:</strong> {d.demographics.cohorts.join(", ")}
              </p>
            )}
            {d.keywords.length > 0 && (
              <p className="text-[#475569]">
                <strong className="text-[#0F172A]">Keywords:</strong> {d.keywords.join(", ")}
              </p>
            )}
          </div>

          {d.milestones.length > 0 && (
            <div className="rounded-xl border border-[#DCE2EC] p-3 text-[11px] space-y-1 bg-white">
              <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#475569]">Milestones</p>
              {d.milestones.map((m, i) => (
                <p key={i} className="text-[#475569]">
                  <strong className="text-[#0F172A]">{m.title}:</strong> {m.value}
                </p>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* F. Network Topology & Top KOLs */}
      {d.network.topNodes.length > 0 && (
        <section className="print-avoid-break">
          <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#475569] mb-2">
            F. Top Key Opinion Leaders &amp; Network Nodes ({d.network.nodeCount} nodes · {d.network.edgeCount} edges)
          </h3>
          <table className="w-full text-left border-collapse text-[11px] border border-[#DCE2EC]">
            <thead>
              <tr className="bg-[#F4F6FA] border-b border-[#DCE2EC] text-[10px] font-bold uppercase tracking-[0.06em] text-[#475569]">
                <th className="py-1.5 px-2.5">Account</th>
                <th className="py-1.5 px-2.5">Platform</th>
                <th className="py-1.5 px-2.5">Role</th>
                <th className="py-1.5 px-2.5">Segment</th>
                <th className="py-1.5 px-2.5 text-right">Influence</th>
                <th className="py-1.5 px-2.5 text-right">Followers</th>
              </tr>
            </thead>
            <tbody>
              {d.network.topNodes.map((n, i) => (
                <tr key={`${n.label}-${i}`} className="border-b border-[#E6EAF2] last:border-0">
                  <td className="py-1 px-2.5 font-semibold text-[#0F172A]">@{n.label}</td>
                  <td className="py-1 px-2.5 capitalize text-[#475569]">{n.platform}</td>
                  <td className="py-1 px-2.5 uppercase text-[10px] font-semibold text-[#2F65D9]">{n.role}</td>
                  <td className="py-1 px-2.5 text-[#475569]">{n.segment}</td>
                  <td className="py-1 px-2.5 text-right font-bold tnum">{n.influenceScore}</td>
                  <td className="py-1 px-2.5 text-right font-semibold tnum">{fmt(n.followers)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
