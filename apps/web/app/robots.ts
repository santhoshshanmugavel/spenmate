import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/privacy-policy", "/terms"],
        disallow: [
          "/login",
          "/signup",
          "/auth",
          "/home",
          "/api/",
          "/oauth/",
          "/settings",
          "/onboarding",
          "/verify-2fa",
          "/spensa",
          "/cash-flow",
          "/goals",
          "/plans",
          "/smart-save",
          "/vehicles",
        ],
      },
    ],
    sitemap: "https://spenmate.com/sitemap.xml",
    host: "https://spenmate.com",
  };
}
