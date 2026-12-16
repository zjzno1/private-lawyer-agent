"use client";

import { useEffect, useState } from "react";
import { currentTheme, onSystemThemeChange, setTheme, type Theme } from "../lib/theme";
import { Icon } from "./icons";
import styles from "./shell.module.css";

export function ThemeToggle() {
  // Unknown while the page is prerendered.
  const [theme, setCurrent] = useState<Theme>();

  useEffect(() => {
    const sync = () => setCurrent(currentTheme());
    sync();
    return onSystemThemeChange(sync);
  }, []);

  return (
    <button
      type="button"
      className={styles.iconButton}
      aria-label="切换深浅色"
      title="切换深浅色"
      onClick={() => {
        setTheme(currentTheme() === "dark" ? "light" : "dark");
        setCurrent(currentTheme());
      }}
    >
      <Icon name={theme === "dark" ? "sun" : "moon"} />
    </button>
  );
}
