import type { NextConfig } from "next";

function supabaseRemotePattern(): { protocol: "http" | "https"; hostname: string; port?: string } | null {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    return {
      protocol: url.protocol === "http:" ? "http" : "https",
      hostname: url.hostname,
      ...(url.port ? { port: url.port } : {}),
    };
  } catch {
    return null;
  }
}

const supabasePattern = supabaseRemotePattern();

// Uploaded files on Cloudflare R2 (NEXT_PUBLIC_FILES_URL, e.g. https://files.customdripchennai.com).
function filesRemotePattern(): { protocol: "https"; hostname: string } | null {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_FILES_URL ?? "");
    return url.protocol === "https:" ? { protocol: "https", hostname: url.hostname } : null;
  } catch {
    return null;
  }
}

const filesPattern = filesRemotePattern();

// The local Supabase CLI serves storage from a private IP (127.0.0.1), which Next.js's
// image optimizer blocks by default as an SSRF precaution. That protection only matters
// for a real, publicly reachable Supabase project (always a public https hostname in
// production) — so it's safe to relax purely for local development against 127.0.0.1.
const isLocalSupabase = supabasePattern?.hostname === "127.0.0.1" || supabasePattern?.hostname === "localhost";

const nextConfig: NextConfig = {
  // Dev only: lets phones on the same Wi-Fi load the dev server by LAN IP (IPs change via DHCP).
  allowedDevOrigins: ["192.168.0.*", "10.*.*.*"],
  images: {
    ...(isLocalSupabase ? { dangerouslyAllowLocalIP: true } : {}),
    // Next 16 only serves quality 75 unless others are allow-listed; 90 is used for hero banners.
    qualities: [75, 90],
    remotePatterns: [
      // Covers both a hosted Supabase project (https) and the local Supabase CLI (http,
      // 127.0.0.1) used during local development.
      ...(supabasePattern ? [{ ...supabasePattern, pathname: "/storage/v1/object/public/**" as const }] : []),
      ...(filesPattern ? [filesPattern] : []),
      // Keep this list to hosts only the shop can upload to. Never add a public image service
      // (e.g. placehold.co, which serves SVGs with any text in them) — the image optimizer would
      // fetch from it for anyone who asks.
    ],
  },
};

export default nextConfig;
