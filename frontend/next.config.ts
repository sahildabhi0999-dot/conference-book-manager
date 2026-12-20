import type { NextConfig } from "next";

// The browser talks to the FastAPI service directly, so it must be allowed as a connect target.
// Without NEXT_PUBLIC_API_BASE_URL (local development) the page calls port 8000 on its own host name
// (lib/admin-api.ts, apiBaseUrl), so both local names are allowed.
const apiOrigin = (() => {
  const configured = process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, "");
  if (!configured) return "http://localhost:8000 http://127.0.0.1:8000";
  try {
    return new URL(configured).origin;
  } catch {
    return configured;
  }
})();

const isDev = process.env.NODE_ENV !== "production";

// Next.js injects small inline bootstrap scripts, hence 'unsafe-inline' for scripts. Apart from this
// site and the API, the only third party allowed is Razorpay's checkout (script, frame and its
// telemetry), which the subscription payment page opens. The development server additionally needs
// 'unsafe-eval' for fast refresh.
const razorpay = "https://checkout.razorpay.com https://api.razorpay.com https://*.razorpay.com";
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://checkout.razorpay.com${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${razorpay}`,
  "font-src 'self' data:",
  `connect-src 'self' ${apiOrigin} ${razorpay}${isDev ? " ws: wss:" : ""}`,
  "worker-src 'self' blob:",
  // The paper review screen shows the original uploaded PDF in a frame from a blob: URL.
  `frame-src 'self' blob: ${razorpay}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The development server only serves its scripts to localhost by default; the README also documents
  // http://127.0.0.1:3001. No effect on production builds.
  allowedDevOrigins: ["127.0.0.1"],
  // Self-contained server bundle for the production image (Dockerfile.prod); no effect on `next dev`.
  output: "standalone",
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: 'camera=(), microphone=(), geolocation=(), payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com")' },
        ],
      },
    ];
  },
};

export default nextConfig;
