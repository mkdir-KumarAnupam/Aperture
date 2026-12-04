import type { Metadata } from "next";
import { SmoothRouteTransition } from "@/components/SmoothRouteTransition";
import "./globals.css";

export const metadata: Metadata = {
  title: "Aperture — Explore what India is talking about",
  description: "Real-time social listening and trend intelligence."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Google+Sans:wght@400;500;600;700&display=swap" />
      </head>
      <body className="relative flex flex-col min-h-screen bg-[#F8F9FB] text-[#202124] overflow-x-clip">
        <SmoothRouteTransition>{children}</SmoothRouteTransition>
      </body>
    </html>
  );
}
