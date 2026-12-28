import type { MetadataRoute } from "next";

// Web app manifest so "Add to Home Screen" / Install app picks the Purch
// pouch icon, name, and standalone display.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Purch — Budget tracking, reimagined",
    short_name: "Purch",
    description: "Chat-first personal finance tracker and AI money advisor.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#7c6edc",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
  };
}
