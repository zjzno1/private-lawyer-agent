import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Password hashing with scrypt from Node itself, so no native dependency is needed.
 *
 * Passwords are short and people pick guessable ones, so unlike the random visitor token a plain SHA-256 is
 * not enough: a leaked table could be tried at billions of guesses per second on a GPU. scrypt is slow on
 * purpose and needs memory (128 × N × r bytes, here 32 MiB), which GPUs have little of per core.
 */
export interface ScryptParams {
  /** log2 of N, the cost. */
  logN: number;
  r: number;
  p: number;
}

/** About 60 ms on a small server. OWASP's minimum for scrypt is N = 2^17 with 128 MiB; see the deployment notes. */
export const DEFAULT_PARAMS: ScryptParams = { logN: 15, r: 8, p: 1 };
const KEY_BYTES = 32;
const SALT_BYTES = 16;

function derive(password: string, salt: Buffer, { logN, r, p }: ScryptParams): Promise<Buffer> {
  const N = 2 ** logN;
  // Node refuses more than 32 MiB by default, which is exactly what N = 2^15, r = 8 needs; leave room.
  const options: ScryptOptions = { N, r, p, maxmem: 256 * N * r };
  // The callback version runs on libuv's thread pool, so the event loop keeps serving other requests.
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, KEY_BYTES, options, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** `scrypt$<logN>$<r>$<p>$<salt>$<hash>`: the parameters travel with the hash, so they can be raised later. */
export async function hashPassword(password: string, params = DEFAULT_PARAMS): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, params);
  return ["scrypt", params.logN, params.r, params.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

function parse(stored: string): { params: ScryptParams; salt: Buffer; key: Buffer } | undefined {
  const [scheme, logN, r, p, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) return undefined;
  const params = { logN: Number(logN), r: Number(r), p: Number(p) };
  if (![params.logN, params.r, params.p].every((n) => Number.isInteger(n) && n > 0) || params.logN > 20) {
    return undefined;
  }
  return { params, salt: Buffer.from(salt, "base64url"), key: Buffer.from(key, "base64url") };
}

export interface Verification {
  ok: boolean;
  /** The hash was made with weaker parameters than today's; store a new one now that the password is known. */
  needsRehash: boolean;
}

export async function verifyPassword(password: string, stored: string, current = DEFAULT_PARAMS): Promise<Verification> {
  const parsed = parse(stored);
  if (!parsed) return { ok: false, needsRehash: false };
  const key = await derive(password, parsed.salt, parsed.params);
  // Compares every byte even after a difference, so the time taken reveals nothing about the hash.
  const ok = key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
  const { params } = parsed;
  return { ok, needsRehash: ok && (params.logN < current.logN || params.r < current.r || params.p < current.p) };
}

let dummy: Promise<string> | undefined;
/**
 * Spends the same time as checking a real password. Used when the user does not exist, so that the response
 * time does not tell whether a name is registered.
 */
export async function verifyDummy(password: string): Promise<void> {
  await verifyPassword(password, await (dummy ??= hashPassword("not a real password")));
}
