import { ApiStatus } from "./api-status";

export default function HomePage() {
  return (
    <main style={{ maxWidth: 720, margin: "4rem auto", padding: "0 1rem" }}>
      <h1>Private Lawyer Agent</h1>
      <p>基于民法典的法律研究助手：检索法条、分析问题，每条引用都可核验。</p>
      <ApiStatus />
    </main>
  );
}
