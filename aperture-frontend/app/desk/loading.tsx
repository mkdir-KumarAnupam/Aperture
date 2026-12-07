import { NavBar } from "@/components/NavBar";

export default function DeskLoading() {
  return (
    <div className="min-h-screen bg-[#F4F6FA] dark:bg-[#0A0A0D] text-[#0F172A] dark:text-zinc-100 research-desk-bg trends-table-surface">
      <NavBar activeTab="Overview" variant="research" surface="paper" />
      <main className="mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-8 pt-6 pb-16">
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 animate-pulse">
          <div className="rounded-3xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95 p-6 sm:p-8 shadow-xs space-y-5">
            <div className="flex items-center gap-2">
              <div className="h-6 w-24 rounded-full bg-[#E8EDF6] dark:bg-[#1E1E26]" />
              <div className="h-6 w-20 rounded-full bg-[#EEF2F9] dark:bg-[#1A1A20]" />
            </div>
            <div className="h-9 w-2/3 rounded-xl bg-[#E8EDF6] dark:bg-[#1E1E26]" />
            <div className="space-y-2.5 max-w-2xl">
              <div className="h-4 w-full rounded bg-[#EEF2F9] dark:bg-[#1A1A20]" />
              <div className="h-4 w-11/12 rounded bg-[#EEF2F9] dark:bg-[#1A1A20]" />
              <div className="h-4 w-4/5 rounded bg-[#EEF2F9] dark:bg-[#1A1A20]" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3">
              <div className="h-32 rounded-2xl border border-[#E6ECF5] dark:border-[#232329] bg-[#F8FAFD] dark:bg-[#16161B]" />
              <div className="h-32 rounded-2xl border border-[#E6ECF5] dark:border-[#232329] bg-[#F8FAFD] dark:bg-[#16161B]" />
              <div className="h-32 rounded-2xl border border-[#E6ECF5] dark:border-[#232329] bg-[#F8FAFD] dark:bg-[#16161B]" />
            </div>
          </div>
          <div className="rounded-3xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95 p-5 shadow-xs space-y-3">
            <div className="h-4 w-32 rounded bg-[#E8EDF6] dark:bg-[#1E1E26]" />
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-12 rounded-xl bg-[#F4F7FC] dark:bg-[#16161B] border border-[#E8EDF6] dark:border-[#232329]" />
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
