"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { setApiKey, useApiKey, useModelInfo } from "../../lib/api-key";
import styles from "../auth.module.css";
import { Shell } from "../shell";

/** Where to get a key, for hosts we know. */
const KEY_PAGES: Record<string, { name: string; url: string }> = {
  "api.deepseek.com": { name: "DeepSeek", url: "https://platform.deepseek.com/api_keys" },
};

export function ApiKeyForm() {
  const saved = useApiKey();
  const info = useModelInfo();
  const [value, setValue] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  const vendor = info && KEY_PAGES[info.host];

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!value.trim() || !setApiKey(value)) {
      setNotice(undefined);
      setError("这不像一个 API key。请完整复制，不要带空格或中文。");
      inputRef.current?.focus();
      return;
    }
    setValue("");
    setVisible(false);
    setError(undefined);
    setNotice("已保存在这个浏览器里，提问时会自动使用。");
  }

  function remove() {
    setApiKey(undefined);
    setError(undefined);
    setNotice("已从这个浏览器删除。");
    inputRef.current?.focus();
  }

  return (
    <Shell current="api-key">
      <div className={styles.page}>
        <main className={styles.main}>
          <h1 className={styles.title}>使用自己的 API key</h1>
          <form className={styles.card} onSubmit={submit} noValidate>
            <p className={styles.hint}>
              {info
                ? info.keyRequired
                  ? `提问需要你自己的 ${vendor?.name ?? info.host} API key，费用由你的账户承担，一次回答通常不到 1 美分。`
                  : `不填也可以提问。填写后改用你自己的 ${vendor?.name ?? info.host} 账户付费。`
                : "填写后，提问会使用你自己的账户付费。"}
              {vendor && (
                <>
                  {" "}
                  <a href={vendor.url} target="_blank" rel="noreferrer">
                    去 {vendor.name} 创建 key
                  </a>
                </>
              )}
            </p>
            {saved && (
              <p className={styles.success}>
                当前已保存：<code>…{saved.slice(-4)}</code>
              </p>
            )}
            <div className={styles.field}>
              <label htmlFor="api-key">{saved ? "换一个 API key" : "API key"}</label>
              <div className={styles.inputRow}>
                {/* Not a login password: "off" and a neutral name keep password managers from offering one. */}
                <input
                  id="api-key"
                  ref={inputRef}
                  className={styles.input}
                  type={visible ? "text" : "password"}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={256}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  aria-invalid={error !== undefined}
                  aria-describedby={error ? "api-key-error api-key-hint" : "api-key-hint"}
                />
                <button
                  type="button"
                  className={styles.secondary}
                  aria-pressed={visible}
                  aria-controls="api-key"
                  onClick={() => setVisible((v) => !v)}
                >
                  {visible ? "隐藏" : "显示"}
                </button>
              </div>
              {error && (
                <p id="api-key-error" role="alert" className={styles.error}>
                  {error}
                </p>
              )}
              <p id="api-key-hint" className={styles.hint}>
                key 只保存在这个浏览器里。提问时随问题发给本站服务器，用来调用模型，用完即丢，不存数据库也不写日志。建议为本站单独建一个
                key 并设置额度，不用时随时删除。在公用电脑上用完请删除。
              </p>
            </div>
            <p role="status" className={styles.success} hidden={!notice}>
              {notice}
            </p>
            <button type="submit" className={styles.button}>
              保存
            </button>
            {saved && (
              <button type="button" className={styles.danger} onClick={remove}>
                删除已保存的 key
              </button>
            )}
            {saved && <Link href="/">开始提问</Link>}
          </form>
        </main>
      </div>
    </Shell>
  );
}
