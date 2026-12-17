export type Theme = "light" | "dark";

const KEY = "theme";
const prefersDark = () => window.matchMedia("(prefers-color-scheme: dark)");

/** 在 <head> 中执行，先于首次绘制，避免保存的主题闪烁。存储可能被浏览器禁用，所以用 try 包住。 */
export const THEME_SCRIPT = `try{var t=localStorage.getItem("${KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

/** 当前实际使用的主题：优先采用用户的选择，否则跟随系统。 */
export function currentTheme(): Theme {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === "light" || chosen === "dark") return chosen;
  return prefersDark().matches ? "dark" : "light";
}

/** 如果选择的正好与系统一致，就删除这个选择，让页面重新跟随系统。 */
export function setTheme(theme: Theme): void {
  const followsSystem = theme === (prefersDark().matches ? "dark" : "light");
  if (followsSystem) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try {
    if (followsSystem) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // 无法保存时，对当前页面仍然有效。
  }
}

/** 监听系统主题的变化，返回取消监听的函数。 */
export function onSystemThemeChange(listener: () => void): () => void {
  const media = prefersDark();
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
