import type { MetadataRoute } from "next";
import { BRAND_ICON_192_SRC, BRAND_ICON_512_SRC, BRAND_MASKABLE_512_SRC, PRODUCT_NAME } from "@/lib/brand";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: PRODUCT_NAME,
    short_name: PRODUCT_NAME,
    description:
      "See what is safe to spend, keep upcoming bills and goals in view, and decide what comes next.",
    start_url: "/",
    display: "standalone",
    background_color: "#f9f9f9",
    theme_color: "#7c3aed",
    icons: [
      {
        src: BRAND_ICON_192_SRC,
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: BRAND_ICON_512_SRC,
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: BRAND_MASKABLE_512_SRC,
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
