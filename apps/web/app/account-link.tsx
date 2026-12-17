"use client";

import type { Account } from "@pla/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { getAccount } from "../lib/auth-client";
import styles from "./shell.module.css";

/** 显示“登录”，或者指向账号设置的用户名。状态未知时什么都不显示，避免闪烁。 */
export function AccountLink() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    // 如果 API 无法访问，状态标记会说明；这里仍然显示登录入口。
    getAccount(controller.signal).then(setAccount, () => {
      if (!controller.signal.aborted) setAccount(null);
    });
    return () => controller.abort();
  }, []);

  if (account === undefined) return null;
  return account ? (
    <Link href="/account" className={styles.account} title={`已登录：${account.username}`}>
      <span className={styles.avatar} aria-hidden="true">
        {account.username[0]}
      </span>
      <span className={styles.accountName}>{account.username}</span>
    </Link>
  ) : (
    <Link href="/login" className={styles.account}>
      登录
    </Link>
  );
}
