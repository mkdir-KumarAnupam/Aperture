import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  compress: true,
  poweredByHeader: false,
  devIndicators: false,
  experimental: {
    staleTimes: {
      dynamic: 30,
      static: 180,
    },
  },
  turbopack: {
    // Isolate Turbopack file watching to aperture-frontend/ so scraper/dataIngestion
    // writes in the parent repo never trigger endless recompiles or browser reloads.
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
