import type { Metadata } from "next";
import { AccountPanel } from "./account-panel";

export const metadata: Metadata = { title: "账号 · 合同法律研究助手" };

export default function AccountPage() {
  return <AccountPanel />;
}
