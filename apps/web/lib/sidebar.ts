/** 宽屏下侧边栏是否收起。状态保存在 <html> 上，所以只用 CSS 就能控制显示和隐藏。 */
const KEY = "sidebar";

/** 在 <head> 中执行，先于首次绘制，与 THEME_SCRIPT 相同。 */
export const SIDEBAR_SCRIPT = `try{if(localStorage.getItem("${KEY}")==="collapsed")document.documentElement.dataset.sidebar="collapsed"}catch(e){}`;

/** 收起或展开侧边栏，并记住选择。 */
export function setCollapsed(collapsed: boolean): void {
  if (collapsed) document.documentElement.dataset.sidebar = "collapsed";
  else delete document.documentElement.dataset.sidebar;
  try {
    if (collapsed) localStorage.setItem(KEY, "collapsed");
    else localStorage.removeItem(KEY);
  } catch {
    // 无法保存时，对当前页面仍然有效。
  }
}
