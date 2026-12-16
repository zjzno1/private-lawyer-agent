"use client";

import type { Account } from "@pla/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { getAccount } from "../lib/auth-client";
import styles from "./shell.module.css";

/** "登录", or the account's name linking to its settings. Nothing until known, so it does not flicker. */
export function AccountLink() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    // If the API is down the status badge says so; offering to log in is still right.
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
