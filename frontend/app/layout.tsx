import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastProvider } from "@/lib/ui";
import { LaunchScreen } from "@/components/LaunchScreen";
import { ServerWakeOverlay } from "@/components/ServerWakeOverlay";

export const metadata: Metadata = {
  title: "Purch — Budget tracking, reimagined",
  description:
    "Log expenses the way you text — casually. Purch extracts the item, amount, and category, and reacts in the tone you pick.",
  applicationName: "Purch",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: "/icon.svg",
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
        <ToastProvider>
          <div className="overflow-hidden md:m-3 md:rounded-[28px] md:shadow-lg" style={{ background: 'var(--purch-bg)' }}>
            {children}
          </div>
        </ToastProvider>
        <ServerWakeOverlay />
      </body>
    </html>
  );
}
