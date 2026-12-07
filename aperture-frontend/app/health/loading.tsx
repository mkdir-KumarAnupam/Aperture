import { NavBar } from "@/components/NavBar";

export default function HealthLoading() {
  return (
    <div className="min-h-screen bg-[#F4F6FA] dark:bg-[#0A0A0D] text-[#0F172A] dark:text-zinc-100 research-desk-bg trends-table-surface">
      <NavBar activeTab="Health" variant="research" surface="paper" />
      <main className="mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-8 pt-6 pb-16">
        <div className="animate-pulse space-y-6">
          <div className="rounded-3xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95 p-6 shadow-xs flex items-center justify-between">
            <div className="space-y-2.5">
              <div className="h-7 w-56 rounded-xl bg-[#E8EDF6] dark:bg-[#1E1E26]" />
              <div className="h-4 w-80 rounded bg-[#EEF2F9] dark:bg-[#1A1A20]" />
            </div>
            <div className="h-14 w-28 rounded-2xl bg-[#EEF2F9] dark:bg-[#1A1A20]" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-40 rounded-2xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95 p-5" />
            ))}
          </div>
          <div className="h-72 rounded-3xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95" />
        </div>
      </main>
    </div>
  );
}
