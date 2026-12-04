"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import React from "react";
import { isModifiedClick, navigateSmooth } from "@/lib/route-transition";

export function NavBar({
  activeTab = "Overview",
  variant = "default",
  surface = "default",
  showScrollProgress = false,
  rightSlot,
}: {
  activeTab?: string;
  variant?: "default" | "research";
  surface?: "default" | "paper";
  showScrollProgress?: boolean;
  rightSlot?: React.ReactNode;
}) {
  const router = useRouter();
  const isResearch = variant === "research";
  const isPaper = surface === "paper";

  return (
    <nav
      className={
        isResearch
          ? isPaper
            ? "top-0 z-40 sticky flex justify-between items-center bg-white/92 backdrop-blur-md px-6 py-2.5 border-[#DCE2EC] border-b shadow-[inset_0_1px_0_rgba(255,255,255,0.98),0_2px_0_#E3E8F1,0_10px_24px_-16px_rgba(15,23,42,0.14)] transition-colors duration-300"
            : "top-0 z-40 sticky flex justify-between items-center bg-white/92 backdrop-blur-md px-6 py-2.5 border-gray-200/80 border-b shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_6px_20px_-14px_rgba(15,23,42,0.14)] transition-colors duration-300"
          : "top-0 z-40 sticky flex justify-between items-center bg-white px-6 py-3 border-gray-200/80 border-b"
      }
    >
      <div className="flex items-center space-x-5">
        <Link
          href="/"
          onClick={(e) => {
            if (isModifiedClick(e)) return;
            e.preventDefault();
            navigateSmooth(router, "/", "backward");
          }}
          className={`font-bold text-gray-900 text-lg sm:text-xl tracking-tight transition-colors duration-200 ${
            isPaper ? "hover:text-[#2F65D9]" : "hover:text-[#1a73e8]"
          }`}
        >
          Aperture
        </Link>

        {isResearch ? (
          <div
            role="navigation"
            aria-label="Primary sections"
            className={`hidden md:flex items-center rounded-xl p-0.5 text-[13px] border ${
              isPaper
                ? "bg-[#EEF1F6] border-[#DCE2EC] shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06)]"
                : "bg-[#EEF1F6] border-gray-200/80 shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06)]"
            }`}
          >
            <Link
              href="/desk"
              className={`px-3 py-1 rounded-[9px] transition-all duration-200 ${
                activeTab === "Overview"
                  ? "bg-white text-gray-900 font-semibold shadow-[inset_0_1px_0_#fff,0_2px_0_#E2E7F0,0_4px_10px_-4px_rgba(15,23,42,0.12)]"
                  : "text-gray-600 hover:text-gray-900 font-medium"
              }`}
            >
              Overview
            </Link>
            <Link
              href="/trends"
              className={`px-3 py-1 rounded-[9px] transition-all duration-200 ${
                activeTab === "Trends"
                  ? "bg-white text-gray-900 font-semibold shadow-[inset_0_1px_0_#fff,0_2px_0_#E2E7F0,0_4px_10px_-4px_rgba(15,23,42,0.12)]"
                  : "text-gray-600 hover:text-gray-900 font-medium"
              }`}
            >
              Trends
            </Link>
            <Link
              href="/health"
              onClick={(e) => {
                if (isModifiedClick(e)) return;
                e.preventDefault();
                navigateSmooth(router, "/health", "forward");
              }}
              className={`px-3 py-1 rounded-[9px] transition-all duration-200 ${
                activeTab === "Health"
                  ? "bg-white text-gray-900 font-semibold shadow-[inset_0_1px_0_#fff,0_2px_0_#E2E7F0,0_4px_10px_-4px_rgba(15,23,42,0.12)]"
                  : "text-gray-600 hover:text-gray-900 font-medium"
              }`}
            >
              Health
            </Link>
          </div>
        ) : (
          <div className="hidden md:flex items-center text-sm">
            <Link
              href="/desk"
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
            <Link
              href="/health"
              onClick={(e) => {
                if (isModifiedClick(e)) return;
                e.preventDefault();
                navigateSmooth(router, "/health", "forward");
              }}
              className={`px-3 py-1.5 ${
                activeTab === "Health"
                  ? "border-blue-600 border-b-2 font-medium text-blue-600"
                  : "rounded-md text-gray-500 hover:text-gray-900 transition-colors duration-300"
              }`}
            >
              Health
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
    </nav>
  );
}
