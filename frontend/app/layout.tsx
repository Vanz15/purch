import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastProvider } from "@/lib/ui";
import { LaunchScreen } from "@/components/LaunchScreen";

export const metadata: Metadata = {
  title: "Purch — Budget tracking, reimagined",
  description:
    "Log expenses the way you text — casually. Purch extracts the item, amount, and category, and reacts in the tone you pick.",
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    shortcut: "/icon.svg",
    apple: "/icon.svg",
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
      </body>
    </html>
  );
}
