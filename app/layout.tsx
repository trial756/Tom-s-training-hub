import type { Metadata, Viewport } from "next";
import { Barlow_Condensed, Inter } from "next/font/google";
import "./globals.css";
import BottomNav from "@/components/BottomNav";
import GarminSync from "@/components/GarminSync";
import ActiveWorkoutPill from "@/components/ActiveWorkoutPill";
import OfflineBar from "@/components/OfflineBar";
import DemoBanner from "@/components/DemoBanner";
import ServiceWorker from "@/components/ServiceWorker";
import AuthGuard from "@/components/AuthGuard";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
// Headlines and big numbers: condensed and heavy, sporty without losing Inter for reading.
const display = Barlow_Condensed({ subsets: ["latin"], weight: ["600", "700", "800"], style: ["normal", "italic"], variable: "--font-display", display: "swap" });

export const metadata: Metadata = {
  title: "DIALED",
  description: "Set the goal; DIALED writes the plan, reads your readiness and adjusts to what you log.",
  manifest: "/manifest.json",
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "DIALED",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: "#080808",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${display.variable}`}>
      <body className="min-h-screen bg-base-950 text-ink font-sans">
        <div className="mx-auto flex min-h-screen max-w-lg flex-col">
          <DemoBanner />
          <OfflineBar />
          <main className="flex-1 pb-24 pt-4">{children}</main>
          <AuthGuard />
          <ActiveWorkoutPill />
          <BottomNav />
          <GarminSync />
          <ServiceWorker />
        </div>
      </body>
    </html>
  );
}
