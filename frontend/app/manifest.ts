import type { MetadataRoute } from "next";

// Web app manifest so "Add to Home Screen" / Install app picks the Purch
// pouch icon, name, and standalone display.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Purch — Budget tracking, reimagined",
    short_name: "Purch",
    description: "Chat-first personal finance tracker and AI money advisor.",
    start_url: "/home",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    lang: "en-PH",
    categories: ["finance", "productivity"],
    background_color: "#ffffff",
    theme_color: "#7c6edc",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
