import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Spenmate",
    short_name: "Spenmate",
    description:
      "See what is safe to spend, keep upcoming bills and goals in view, and decide what comes next.",
    start_url: "/",
    display: "standalone",
    background_color: "#f9f9f9",
    theme_color: "#7c3aed",
    icons: [
      {
        src: "/favicon.png",
        sizes: "220x220",
        type: "image/png",
      },
      {
        src: "/favicon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
    ],
  };
}
