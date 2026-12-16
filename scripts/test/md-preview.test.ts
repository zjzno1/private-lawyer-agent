import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error 纯 JS 脚本，无类型声明
import { createPreviewServer, isSamePreview, listMarkdown, resolveSafe } from "../md-preview.mjs";

let root: string;
let base: string;
let server: ReturnType<typeof createPreviewServer>;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "md-preview-"));
  await mkdir(path.join(root, "docs/子目录"), { recursive: true });
  await mkdir(path.join(root, "node_modules/pkg"), { recursive: true });
  await mkdir(path.join(root, ".claude/worktrees/x"), { recursive: true });
  await writeFile(path.join(root, ".claude/worktrees/x/README.md"), "忽略");
  await writeFile(path.join(root, "README.md"), "# 首页");
  await writeFile(path.join(root, "docs/a.md"), "# A");
  await writeFile(path.join(root, "docs/子目录/中文.MD"), "# 中文");
  await writeFile(path.join(root, "docs/note.txt"), "不是 md");
  await writeFile(path.join(root, "docs/logo.png"), "png");
  await writeFile(path.join(root, "node_modules/pkg/README.md"), "忽略");
  await writeFile(path.join(root, ".env"), "SECRET=1");
  server = createPreviewServer(root);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(root, { recursive: true, force: true });
});

describe("listMarkdown", () => {
  it("递归收集 md（含大写扩展名），跳过 node_modules、.claude 与非 md", async () => {
    expect(await listMarkdown(root)).toEqual(["docs/a.md", "docs/子目录/中文.MD", "README.md"].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")));
  });
  it("根目录不存在时返回空数组", async () => {
    expect(await listMarkdown(path.join(root, "nope"))).toEqual([]);
  });
});

describe("resolveSafe", () => {
  it("合法相对路径解析到根目录内", () => {
    expect(resolveSafe(root, "docs/a.md")).toBe(path.join(root, "docs/a.md"));
  });
  it.each(["", "../x.md", "docs/../../x.md", "/etc/passwd", "a\0.md", "."])("拒绝越界或非法路径 %j", (rel) => {
    expect(resolveSafe(root, rel)).toBeNull();
  });
});

describe("HTTP", () => {
  it("首页返回 HTML，/api/tree 返回文件列表", async () => {
    const page = await fetch(base + "/");
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await (await fetch(base + "/api/tree")).json()).toContain("README.md");
  });
  it("读取 md 与图片", async () => {
    const md = await fetch(base + "/api/file?path=" + encodeURIComponent("docs/子目录/中文.MD"));
    expect(await md.text()).toBe("# 中文");
    const img = await fetch(base + "/raw?path=docs/logo.png");
    expect(img.headers.get("content-type")).toBe("image/png");
  });
  it("拒绝路径穿越、非白名单类型、不存在文件", async () => {
    expect((await fetch(base + "/api/file?path=" + encodeURIComponent("../../etc/hosts"))).status).toBe(400);
    expect((await fetch(base + "/api/file?path=.env")).status).toBe(415);
    expect((await fetch(base + "/api/file?path=docs/note.txt")).status).toBe(415);
    expect((await fetch(base + "/api/file?path=docs/missing.md")).status).toBe(404);
    expect((await fetch(base + "/api/file")).status).toBe(400);
    expect((await fetch(base + "/unknown")).status).toBe(404);
  });
});

describe("重复启动", () => {
  const script = path.resolve(import.meta.dirname, "../md-preview.mjs");
  const run = (dir: string, port: number) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(process.execPath, [script, dir, "--port", String(port)]);
      let output = "";
      child.stdout.on("data", (d) => (output += d));
      child.stderr.on("data", (d) => (output += d));
      child.on("close", (code) => resolve({ code, output }));
    });
  const portOf = (s: { address(): unknown }) => (s.address() as AddressInfo).port;

  it("同一根目录已在运行时，提示地址并正常退出", async () => {
    const { code, output } = await run(root, portOf(server));
    expect(code).toBe(0);
    expect(output).toContain("预览已在运行");
  });
  it("端口上是另一个根目录的预览时，报端口占用", async () => {
    const { code, output } = await run(path.join(root, "docs"), portOf(server));
    expect(code).toBe(1);
    expect(output).toContain("已被其他程序占用");
  });
  it("端口被其他程序占用时，报端口占用", async () => {
    const other = createServer((_, res) => res.end("other"));
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const { code, output } = await run(root, portOf(other));
    await new Promise((r) => other.close(r));
    expect(code).toBe(1);
    expect(output).toContain("已被其他程序占用");
  });
  it("没有服务时 isSamePreview 返回 false", async () => {
    expect(await isSamePreview("http://127.0.0.1:1", root)).toBe(false);
  });
});
