import { readFileSync } from "node:fs";
import path from "node:path";
import { ImageResponse } from "next/og";

export const size = {
  width: 1200,
  height: 630,
};

export const contentType = "image/png";

function getBrandIconDataUri(): string {
  const iconPath = path.join(
    process.cwd(),
    "public/images/brand/spenmate-icon-bg.png",
  );
  const buffer = readFileSync(iconPath);
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

export default function OpenGraphImage() {
  const iconSrc = getBrandIconDataUri();

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background:
            "radial-gradient(circle at 82% 20%, rgba(124, 58, 237, 0.28), transparent 45%), linear-gradient(135deg, #060818 0%, #0E112B 55%, #17123A 100%)",
          color: "#FAFAFC",
          fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "16px",
              fontSize: "34px",
              fontWeight: 700,
              letterSpacing: "-0.02em",
            }}
          >
            <img
              src={iconSrc}
              width={48}
              height={48}
              alt="Spenmate"
              style={{ borderRadius: "12px" }}
            />
            <span>Spenmate</span>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              padding: "10px 22px",
              borderRadius: "999px",
              background: "rgba(124, 58, 237, 0.22)",
              border: "1px solid rgba(167, 139, 250, 0.4)",
              color: "#E9D5FF",
              fontSize: "22px",
              fontWeight: 600,
            }}
          >
            spenmate.com
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: "48px",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", maxWidth: "660px", gap: "18px" }}>
            <div style={{ fontSize: "22px", fontWeight: 600, color: "#C4B5FD" }}>
              Safe-to-Spend planning
            </div>
            <div style={{ fontSize: "58px", fontWeight: 700, lineHeight: 1.08, letterSpacing: "-0.03em" }}>
              Know what is safe to spend after your plans.
            </div>
            <div style={{ fontSize: "24px", lineHeight: 1.45, color: "rgba(250, 250, 252, 0.78)" }}>
              Tracked accounts, upcoming payments, budgets, goals, and confirmation-first AI in one web app.
            </div>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "360px",
              padding: "28px",
              borderRadius: "24px",
              background: "#FFFFFF",
              color: "#0B0D1F",
              boxShadow: "0 28px 60px rgba(0, 0, 0, 0.45)",
              gap: "14px",
            }}
          >
            <div style={{ fontSize: "18px", fontWeight: 700, color: "#7C3AED" }}>Safe to spend</div>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                padding: "18px 20px",
                borderRadius: "16px",
                background: "#EDE8FB",
              }}
            >
              <div style={{ fontSize: "44px", fontWeight: 800, color: "#0B0D1F" }}>₹30,000</div>
              <div style={{ fontSize: "16px", fontWeight: 500, color: "rgba(11,13,31,0.75)", marginTop: "4px" }}>
                ₹83,000 owned cash − ₹53,000 planned
              </div>
            </div>
            <div style={{ fontSize: "15px", color: "rgba(11,13,31,0.65)" }}>
              Credit limits & investments kept separate
            </div>
          </div>
        </div>
      </div>
    ),
    {
      ...size,
    },
  );
}
