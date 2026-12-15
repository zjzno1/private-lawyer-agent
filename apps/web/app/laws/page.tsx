import type { Metadata } from "next";
import { LawSearch } from "./law-search";

export const metadata: Metadata = { title: "查法条 · 合同法律研究助手" };

export default function LawsPage() {
  return <LawSearch />;
}
