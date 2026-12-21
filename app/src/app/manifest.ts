import type { MetadataRoute } from "next";

/**
 * Web app manifest, so GnuDash installs to a phone's home screen as an app.
 * The icons are full-bleed (white tile, the gnu head inside the central 80%
 * safe circle), so the same files serve as "any" and "maskable": Android crops
 * them to its circle instead of shrinking a square onto a white disc.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "GnuDash",
    short_name: "GnuDash",
    description: "Personal finance dashboard for GNUCash",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
