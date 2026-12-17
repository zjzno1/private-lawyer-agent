"use client";

import type { Account } from "@pla/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { changePassword, deleteAccount, getAccount, logOut } from "../../lib/auth-client";
import styles from "../auth.module.css";
import { PasswordField } from "../password-field";
import { Shell } from "../shell";

/** 读取账号的状态。用联合类型，避免出现“正在读取却又有错误”这样矛盾的组合。 */
type Load = { status: "loading" } | { status: "error"; message: string } | { status: "done"; account: Account | null };
type Outcome = { ok: boolean; message: string } | undefined;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : "请求失败，请稍后再试。");

/** 账号页面：退出登录、修改密码、注销账号。 */
export function AccountPanel() {
  const router = useRouter();
  const [load, setLoad] = useState<Load>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    getAccount(controller.signal)
      .then((account) => setLoad({ status: "done", account }))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setLoad({ status: "error", message: messageOf(err) });
      });
    return () => controller.abort();
  }, []);

  return (
    <Shell>
      <div className={styles.page}>
        <main className={styles.main}>
          <h1 className={styles.title}>账号</h1>
          {load.status === "loading" && <p>正在读取…</p>}
          {load.status === "error" && (
            <p role="alert" className={styles.error}>
              {load.message}
            </p>
          )}
          {load.status === "done" && !load.account && (
            <p>
              还没有登录。<Link href="/login">去登录</Link>
            </p>
          )}
          {load.status === "done" && load.account && (
            <>
              <LogOut username={load.account.username} onDone={() => router.replace("/")} />
              <ChangePassword />
              <DeleteAccount onDone={() => router.replace("/")} />
            </>
          )}
        </main>
      </div>
    </Shell>
  );
}

/** 当前账号和退出登录按钮。 */
function LogOut({ username, onDone }: { username: string; onDone: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <section className={styles.card} aria-labelledby="who">
      <h2 id="who" className={styles.cardTitle}>
        已登录：{username}
      </h2>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <button
        type="button"
        className={styles.secondary}
        disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            await logOut();
            onDone();
          } catch (err) {
            setError(messageOf(err));
            setPending(false);
          }
        }}
      >
        {pending ? "正在退出…" : "退出登录"}
      </button>
    </section>
  );
}

/** 修改密码的表单。 */
function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setOutcome(undefined);
    try {
      await changePassword({ currentPassword: current, newPassword: next });
      setCurrent("");
      setNext("");
      setOutcome({ ok: true, message: "密码已修改。其他设备上的登录都已退出。" });
    } catch (err) {
      setOutcome({ ok: false, message: messageOf(err) });
    } finally {
      setPending(false);
    }
  }

  return (
    <form className={styles.card} onSubmit={submit} aria-labelledby="change-password">
      <h2 id="change-password" className={styles.cardTitle}>
        修改密码
      </h2>
      <PasswordField id="current-password" label="当前密码" autoComplete="current-password" value={current} onChange={setCurrent} />
      <PasswordField id="new-password" label="新密码" autoComplete="new-password" value={next} onChange={setNext} hint="修改后，其他设备需要重新登录。" />
      {outcome && (
        <p role={outcome.ok ? "status" : "alert"} className={outcome.ok ? styles.success : styles.error}>
          {outcome.message}
        </p>
      )}
      <button type="submit" className={styles.button} disabled={pending || !current || !next}>
        {pending ? "正在修改…" : "修改密码"}
      </button>
    </form>
  );
}

/** 注销账号：需要再次确认并输入密码。 */
function DeleteAccount({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!window.confirm("注销后，账号和其中的所有对话会立即删除，无法恢复。确定注销吗？")) return;
    setPending(true);
    setError(undefined);
    try {
      await deleteAccount(password);
      onDone();
    } catch (err) {
      setError(messageOf(err));
      setPending(false);
    }
  }

  return (
    <form className={styles.card} onSubmit={submit} aria-labelledby="delete-account">
      <h2 id="delete-account" className={styles.cardTitle}>
        注销账号
      </h2>
      <p className={styles.hint}>账号和其中的所有对话会立即删除，无法恢复。</p>
      <PasswordField id="delete-password" label="输入密码确认" autoComplete="current-password" value={password} onChange={setPassword} />
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <button type="submit" className={styles.danger} disabled={pending || !password}>
        {pending ? "正在注销…" : "注销账号"}
      </button>
    </form>
  );
}
