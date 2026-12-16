import type { NextConfig } from "next";

const config: NextConfig = {
  // Every page runs in the browser and talks to the API over HTTP, so the build is plain files that any
  // static host can serve (Cloudflare Pages, nginx). NEXT_PUBLIC_API_BASE_URL is fixed at build time.
  output: "export",
  // Workspace packages ship TypeScript source; let Next compile them.
  transpilePackages: ["@pla/shared"],
  reactStrictMode: true,
  // The default corner covers the account link in the sidebar.
  devIndicators: { position: "bottom-right" },
};

export default config;
