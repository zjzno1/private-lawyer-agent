const KEY = "visitor-token";
let fallback: string | undefined;

/** 256 random bits. `getRandomValues` also works on plain HTTP, unlike `randomUUID`. */
function createToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The secret that identifies this browser to the API when nobody is logged in. Read on every call, so that
 * tabs opened at the same time settle on one token. If storage is blocked, conversations last until the page
 * is closed.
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

/**
 * Starts a new anonymous identity, after logging out or deleting the account: whoever uses this browser
 * next must not continue as the previous visitor.
 */
export function resetVisitorToken(): void {
  fallback = undefined;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the in-memory token was the only one.
  }
}
