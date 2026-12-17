"use client";

import { AUTH_LIMITS } from "@pla/shared";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { logIn, register } from "../../lib/auth-client";
import styles from "../auth.module.css";
import { PasswordField } from "../password-field";
import { Shell } from "../shell";

type Mode = "login" | "register";

/** 登录和注册共用的表单。 */
export function LoginForm() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      await (mode === "login" ? logIn : register)({ username, password });
      router.replace("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "请求失败，请稍后再试。");
      // 成功时保持等待状态，直到页面跳转；只有失败时才恢复按钮。
      setPending(false);
    }
  }

  function switchTo(next: Mode) {
    setMode(next);
    setError(undefined);
  }

  const registering = mode === "register";
  return (
    <Shell>
      <div className={styles.page}>
        <main className={styles.main}>
          <h1 className={styles.title}>{registering ? "注册" : "登录"}</h1>
          <div className={styles.tabs} role="group" aria-label="登录或注册">
            <button type="button" className={styles.tab} aria-pressed={!registering} onClick={() => switchTo("login")}>
              登录
            </button>
            <button type="button" className={styles.tab} aria-pressed={registering} onClick={() => switchTo("register")}>
              注册
            </button>
          </div>

          <form className={styles.card} onSubmit={submit}>
            <div className={styles.field}>
              <label htmlFor="username">用户名</label>
              <input
                id="username"
                className={styles.input}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                minLength={registering ? AUTH_LIMITS.usernameMin : 1}
                maxLength={AUTH_LIMITS.usernameMax}
                pattern={registering ? "[A-Za-z0-9_\\-]+" : undefined}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                aria-describedby={registering ? "username-hint" : undefined}
              />
              {registering && (
                <p id="username-hint" className={styles.hint}>
                  {AUTH_LIMITS.usernameMin}–{AUTH_LIMITS.usernameMax} 个字符，字母、数字、下划线或短横线，不区分大小写。
                </p>
              )}
            </div>
            <PasswordField
              id="password"
              label="密码"
              autoComplete={registering ? "new-password" : "current-password"}
              value={password}
              onChange={setPassword}
              hint={registering ? `至少 ${AUTH_LIMITS.passwordMin} 个字符。不收集邮箱，忘记密码无法找回，建议用密码管理器保存。` : undefined}
            />
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <button type="submit" className={styles.button} disabled={pending}>
              {pending ? (registering ? "注册中…" : "登录中…") : registering ? "注册并登录" : "登录"}
            </button>
            <p className={styles.hint}>
              登录后，这个浏览器里之前的对话会并入账号，换设备也能看到；正在生成的回答在关掉页面后也会继续，回来就能看到。不登录也可以直接提问。
            </p>
          </form>
        </main>
      </div>
    </Shell>
  );
}
