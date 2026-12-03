import Link from "next/link";
import React from "react";

export function NavBar({
  activeTab = "Overview",
  variant = "default",
  showScrollProgress = false,
  rightSlot,
}: {
  activeTab?: string;
  variant?: "default" | "research";
  showScrollProgress?: boolean;
  rightSlot?: React.ReactNode;
}) {
  const isResearch = variant === "research";

  return (
    <nav
      className={
        isResearch
          ? "top-0 z-40 sticky flex justify-between items-center bg-white/90 backdrop-blur-md shadow-[0_1px_0_rgba(255,255,255,0.7),0_4px_16px_-10px_rgba(15,23,42,0.06)] px-6 py-2.5 border-gray-200/80 border-b transition-colors duration-300"
          : "top-0 z-40 sticky flex justify-between items-center bg-white shadow-[0_1px_2px_rgba(0,0,0,0.02)] px-6 py-3 border-gray-100 border-b"
      }
    >
      <div className="flex items-center space-x-5">
        <Link
          href="/"
          className="font-bold text-gray-900 hover:text-[#1a73e8] text-lg sm:text-xl tracking-tight transition-colors duration-200"
        >
          Aperture
        </Link>

        {isResearch ? (
          <div
            role="navigation"
            aria-label="Primary sections"
            className="hidden md:flex items-center bg-[#F4F5F7] border border-gray-200/80 rounded-xl p-0.5 text-[13px]"
          >
            <Link
              href="/"
              className={`px-3 py-1 rounded-[9px] transition-all duration-200 ${
                activeTab === "Overview"
                  ? "bg-white text-gray-900 font-semibold shadow-2xs"
                  : "text-gray-600 hover:text-gray-900 font-medium"
              }`}
            >
              Overview
            </Link>
            <Link
              href="/trends"
              className={`px-3 py-1 rounded-[9px] transition-all duration-200 ${
                activeTab === "Trends"
                  ? "bg-white text-gray-900 font-semibold shadow-2xs"
                  : "text-gray-600 hover:text-gray-900 font-medium"
              }`}
            >
              Trends
            </Link>
          </div>
        ) : (
          <div className="hidden md:flex items-center text-sm">
            <Link
              href="/"
              className={`px-3 py-1.5 ${
                activeTab === "Overview"
                  ? "border-blue-600 border-b-2 font-medium text-blue-600"
                  : "rounded-md text-gray-500 hover:text-gray-900 transition-colors duration-300"
              }`}
            >
              Overview
            </Link>
            <Link
              href="/trends"
              className={`px-3 py-1.5 ${
                activeTab === "Trends"
                  ? "border-blue-600 border-b-2 font-medium text-blue-600"
                  : "rounded-md text-gray-500 hover:text-gray-900 transition-colors duration-300"
              }`}
            >
              Trends
            </Link>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2.5 sm:gap-3">
        {rightSlot || (
          <>
            <span className="hidden sm:inline-flex items-center gap-1.5 bg-[#F4F5F7] border border-gray-200/80 px-3 py-1 rounded-xl text-gray-700 text-xs font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-[#1a73e8]" aria-hidden="true" />
              India · National
            </span>
            <Link
              href="/trends"
              className="inline-flex items-center gap-1.5 bg-[#F4F5F7] hover:bg-white border border-gray-200/80 hover:border-[#1a73e8]/45 px-3 py-1.5 rounded-xl text-gray-800 hover:text-[#1a73e8] text-xs font-semibold transition-all duration-200 shadow-2xs"
            >
              <span>Explore Reports</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </Link>
          </>
        )}
      </div>

      {showScrollProgress && (
        <div
          aria-hidden="true"
          className="nav-scroll-progress pointer-events-none absolute inset-x-0 bottom-0 h-[2px] origin-left bg-[#1a73e8]/85"
        />
      )}
    </nav>
  );
}
