import type { Metadata } from "next";
import { headers } from "next/headers";
import { SmoothRouteTransition } from "@/components/SmoothRouteTransition";
import { AppCapabilitiesProvider } from "@/lib/app-capabilities";
import { isLocalSettingsAllowed } from "@/lib/settings-service";
import "./globals.css";

export const metadata: Metadata = {
  title: "Aperture — Explore what India is talking about",
  description: "Real-time social listening and trend intelligence."
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  let settingsEnabled = false;
  try {
    settingsEnabled = isLocalSettingsAllowed(await headers());
  } catch {
    settingsEnabled = false;
  }

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" suppressHydrationWarning />
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var s=localStorage.getItem("aperture-color-scheme"),v=s==="light"||s==="dark"?s:"light dark",m=document.querySelector('meta[name="color-scheme"]');if(!m){m=document.createElement("meta");m.name="color-scheme";document.head.appendChild(m);}m.content=v;}catch(e){}`,
          }}
        />
        <link
          rel="preload"
          href="/fonts/google-sans-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
      </head>
      <body className="relative flex flex-col min-h-screen overflow-x-clip">
        <AppCapabilitiesProvider settingsEnabled={settingsEnabled}>
          <SmoothRouteTransition>{children}</SmoothRouteTransition>
        </AppCapabilitiesProvider>
      </body>
    </html>
  );
}
