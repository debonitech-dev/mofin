import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: size.width,
          height: size.height,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#17b88f",
        }}
      >
        <span
          style={{
            fontSize: size.width * 0.56,
            fontWeight: 800,
            color: "#0d2b24",
            lineHeight: 1,
          }}
        >
          F
        </span>
      </div>
    ),
    { ...size }
  );
}
