import { NavBar } from "@/components/NavBar";

export default function SettingsLoading() {
  return (
    <div className="min-h-screen bg-[#F4F6FA] dark:bg-[#0A0A0D] text-[#0F172A] dark:text-zinc-100 research-desk-bg trends-table-surface">
      <NavBar activeTab="Settings" variant="research" surface="paper" />
      <main className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8 pt-6 pb-16">
        <div className="animate-pulse space-y-6">
          <div className="h-24 rounded-3xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95" />
          <div className="grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)] gap-6">
            <div className="h-80 rounded-2xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95" />
            <div className="h-[460px] rounded-3xl border border-[#DCE3EF] dark:border-[#232329] bg-white/95 dark:bg-[#121216]/95" />
          </div>
        </div>
      </main>
    </div>
  );
}
