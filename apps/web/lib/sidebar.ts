/** Whether the sidebar is collapsed on wide screens. Kept on <html>, so that CSS alone shows and hides. */
const KEY = "sidebar";

/** Runs in <head> before the first paint, like THEME_SCRIPT. */
export const SIDEBAR_SCRIPT = `try{if(localStorage.getItem("${KEY}")==="collapsed")document.documentElement.dataset.sidebar="collapsed"}catch(e){}`;

export function setCollapsed(collapsed: boolean): void {
  if (collapsed) document.documentElement.dataset.sidebar = "collapsed";
  else delete document.documentElement.dataset.sidebar;
  try {
    if (collapsed) localStorage.setItem(KEY, "collapsed");
    else localStorage.removeItem(KEY);
  } catch {
    // Still applies to this page.
  }
}
