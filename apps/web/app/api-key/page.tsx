import type { Metadata } from "next";
import { ApiKeyForm } from "./api-key-form";

export const metadata: Metadata = { title: "API key · 合同法律研究助手" };

export default function ApiKeyPage() {
  return <ApiKeyForm />;
}
