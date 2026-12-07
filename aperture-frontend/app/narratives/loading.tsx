import { NavBar } from "@/components/NavBar";

export default function NarrativesLoading() {
  return (
    <div className="research-desk-bg trends-table-surface min-h-screen overflow-x-clip">
      <NavBar activeTab="Narratives" variant="research" surface="paper" />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-16 space-y-5">
        <div className="trends-paper-card-3d rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="h-10 w-full rounded-xl skeleton-shimmer" />
          <div className="flex flex-wrap gap-2">
            <div className="h-9 w-32 rounded-xl skeleton-shimmer" />
            <div className="h-9 w-28 rounded-xl skeleton-shimmer" />
            <div className="h-9 w-36 rounded-xl skeleton-shimmer" />
          </div>
        </div>

        <section aria-busy="true" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="trends-paper-card-3d rounded-2xl p-5 space-y-4">
              <div className="flex justify-between">
                <div className="h-5 w-20 rounded-sm skeleton-shimmer" />
                <div className="h-4 w-14 rounded skeleton-shimmer" />
              </div>
              <div className="h-6 w-4/5 rounded-lg skeleton-shimmer" />
              <div className="space-y-2">
                <div className="h-3.5 w-full rounded skeleton-shimmer" />
                <div className="h-3.5 w-2/3 rounded skeleton-shimmer" />
              </div>
              <div className="pt-3 border-t border-[#E6EAF2] dark:border-[#212127] flex justify-between items-center">
                <div className="h-4 w-16 rounded skeleton-shimmer" />
                <div className="h-7 w-20 rounded-lg skeleton-shimmer" />
              </div>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
