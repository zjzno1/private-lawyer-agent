import type { NextConfig } from "next";

const config: NextConfig = {
  // Workspace packages ship TypeScript source; let Next compile them.
  transpilePackages: ["@pla/shared"],
  reactStrictMode: true,
};

export default config;
