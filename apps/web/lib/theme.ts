export type Theme = "light" | "dark";

const KEY = "theme";
const prefersDark = () => window.matchMedia("(prefers-color-scheme: dark)");

/** Runs in <head> before the first paint, so that a saved theme does not flash. Storage may be blocked. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem("${KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

export function currentTheme(): Theme {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === "light" || chosen === "dark") return chosen;
  return prefersDark().matches ? "dark" : "light";
}

/** Choosing what the system uses anyway drops the choice, so the page follows the system again. */
export function setTheme(theme: Theme): void {
  const followsSystem = theme === (prefersDark().matches ? "dark" : "light");
  if (followsSystem) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try {
    if (followsSystem) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // Still applies to this page.
  }
}

export function onSystemThemeChange(listener: () => void): () => void {
  const media = prefersDark();
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
