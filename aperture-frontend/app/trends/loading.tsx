import { NavBar } from "@/components/NavBar";

export default function TrendsLoading() {
  return (
    <div className="min-h-screen bg-[#F4F6FA] dark:bg-[#0A0A0D] text-[#0F172A] dark:text-zinc-100 research-desk-bg trends-table-surface">
      <NavBar activeTab="Trends" variant="research" surface="paper" />
      <main className="mx-auto max-w-[1440px] px-4 sm:px-6 pt-5 pb-16">
        <div className="grid grid-cols-1 lg:grid-cols-[276px_minmax(0,1fr)] gap-6 animate-pulse">
          <aside className="hidden lg:block rounded-2xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95 p-4 space-y-3 h-[78vh]">
            <div className="h-9 w-full rounded-xl bg-[#EEF2F9] dark:bg-[#1A1A20]" />
            <div className="h-24 w-full rounded-2xl bg-[#F4F7FC] dark:bg-[#16161B] border border-[#E8EDF6] dark:border-[#232329]" />
            <div className="h-4 w-28 rounded bg-[#E8EDF6] dark:bg-[#1E1E26] mt-4" />
            {[1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div key={i} className="h-11 rounded-xl bg-[#F4F7FC] dark:bg-[#16161B] border border-[#E8EDF6] dark:border-[#232329]" />
            ))}
          </aside>
          <section className="space-y-5">
            <div className="rounded-3xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95 p-6 sm:p-8 shadow-xs space-y-5">
              <div className="flex items-center justify-between gap-4">
                <div className="h-8 w-64 rounded-xl bg-[#E8EDF6] dark:bg-[#1E1E26]" />
                <div className="h-8 w-44 rounded-xl bg-[#EEF2F9] dark:bg-[#1A1A20]" />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-20 rounded-2xl bg-[#F6F8FC] dark:bg-[#16161B] border border-[#E8EDF6] dark:border-[#232329]" />
                ))}
              </div>
              <div className="h-64 rounded-2xl bg-[#F6F8FC] dark:bg-[#16161B] border border-[#E8EDF6] dark:border-[#232329]" />
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
