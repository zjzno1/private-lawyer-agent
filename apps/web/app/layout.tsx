import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SIDEBAR_SCRIPT } from "../lib/sidebar";
import { THEME_SCRIPT } from "../lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: "合同法律研究助手",
  description: "研究中国合同法律问题，每句引文都能对照法条原文核对。",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        {/* Constant strings. They set data attributes before React runs, hence suppressHydrationWarning. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT + ";" + SIDEBAR_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
