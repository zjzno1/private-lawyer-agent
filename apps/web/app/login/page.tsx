import type { Metadata } from "next";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "登录 · 合同法律研究助手" };

export default function LoginPage() {
  return <LoginForm />;
}
