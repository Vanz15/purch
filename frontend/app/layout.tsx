import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastProvider } from "@/lib/ui";
import { LaunchScreen } from "@/components/LaunchScreen";
import { ServerWakeOverlay } from "@/components/ServerWakeOverlay";
import { PwaBoot } from "@/components/PwaBoot";

export const metadata: Metadata = {
  title: "Purch — Personal finance, chat-first",
  description:
    "Chat-first personal finance for Filipino money habits. Log expenses, manage wallets, set category limits, keep a daily streak, and get honest advice from your Personal Assistant.",
  applicationName: "Purch",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Purch",
    statusBarStyle: "default",
  },
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: "/icon-192.png",
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#ffffff",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col" style={{ background: '#F5F5F7' }}>
        <LaunchScreen />
        <PwaBoot />
        <ToastProvider>
          <div className="overflow-x-clip md:m-3 md:rounded-[28px] md:shadow-lg" style={{ background: 'var(--purch-bg)' }}>
            {children}
          </div>
        </ToastProvider>
        <ServerWakeOverlay />
      </body>
    </html>
  );
}
