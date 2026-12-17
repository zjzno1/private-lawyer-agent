import type { NextConfig } from "next";

const config: NextConfig = {
  // 每个页面都在浏览器中运行，通过 HTTP 访问 API，所以构建结果是纯静态文件，任何静态服务器都能托管（Cloudflare
  // Pages、nginx）。NEXT_PUBLIC_API_BASE_URL 在构建时就固定下来。
  output: "export",
  // 工作区中的包直接提供 TypeScript 源码，由 Next 编译。
  transpilePackages: ["@pla/shared"],
  reactStrictMode: true,
  // 默认的位置会挡住侧边栏中的账号链接。
  devIndicators: { position: "bottom-right" },
};

export default config;
