const KEY = "visitor-token";
let fallback: string | undefined;

/** 256 位随机数。`getRandomValues` 在纯 HTTP 下也能使用，`randomUUID` 则不行。 */
function createToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 未登录时，向 API 标识这个浏览器的密钥。每次调用都重新读取，这样同时打开的标签页最终会使用同一个令牌。
 * 如果存储被禁用，对话只能保持到页面关闭为止。
 */
export function visitorToken(): string {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored) return stored;
    const token = (fallback ??= createToken());
    localStorage.setItem(KEY, token);
    return token;
  } catch {
    return (fallback ??= createToken());
  }
}

/** 换一个新的匿名身份，在退出登录或注销账号之后调用：下一个使用这个浏览器的人，不能继续沿用之前访客的身份。 */
export function resetVisitorToken(): void {
  fallback = undefined;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // 存储被禁用：内存中的令牌就是唯一的一份，已经清除。
  }
}
