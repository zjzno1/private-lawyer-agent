import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * 使用 Node 自带的 scrypt 计算密码哈希，不需要原生依赖。
 * 密码很短，人们又喜欢用容易猜到的，所以不能像随机的访客令牌那样只用 SHA-256：表一旦泄露，用 GPU
 * 每秒可以尝试几十亿次。scrypt 有意设计得很慢，而且需要大量内存（128 × N × r 字节，这里是 32 MiB），而 GPU
 * 每个核心的内存很少。
 */
export interface ScryptParams {
  /** N（计算成本）以 2 为底的对数。 */
  logN: number;
  r: number;
  p: number;
}

/** 在小型服务器上约 60 毫秒。OWASP 对 scrypt 的最低建议是 N = 2^17、128 MiB，见部署说明。 */
export const DEFAULT_PARAMS: ScryptParams = { logN: 15, r: 8, p: 1 };
const KEY_BYTES = 32;
const SALT_BYTES = 16;

/** 由密码和盐计算出密钥。 */
function derive(password: string, salt: Buffer, { logN, r, p }: ScryptParams): Promise<Buffer> {
  const N = 2 ** logN;
  // Node 默认拒绝超过 32 MiB 的内存，而 N = 2^15、r = 8 正好需要这么多，所以留出余量。
  const options: ScryptOptions = { N, r, p, maxmem: 256 * N * r };
  // 回调版本在 libuv 的线程池中运行，事件循环可以继续处理其他请求。
  return new Promise((resolve, reject) =>
    // NFKC 统一字符的不同编码形式，这样在不同设备上输入的同一个密码结果一致。
    scrypt(password.normalize("NFKC"), salt, KEY_BYTES, options, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** `scrypt$<logN>$<r>$<p>$<salt>$<hash>`：参数和哈希保存在一起，以后可以提高。 */
export async function hashPassword(password: string, params = DEFAULT_PARAMS): Promise<string> {
  // 每个密码使用不同的随机盐，相同的密码也会得到不同的哈希，预先计算的彩虹表因此无效。
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, params);
  return ["scrypt", params.logN, params.r, params.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

/** 解析保存的哈希，格式不正确时返回 undefined。 */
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
  /** 哈希使用的参数比现在的弱；既然此刻知道密码，就应该保存一个新的哈希。 */
  needsRehash: boolean;
}

/** 校验密码，并报告哈希是否需要升级。 */
export async function verifyPassword(password: string, stored: string, current = DEFAULT_PARAMS): Promise<Verification> {
  const parsed = parse(stored);
  if (!parsed) return { ok: false, needsRehash: false };
  const key = await derive(password, parsed.salt, parsed.params);
  // 即使发现不同也会比较完所有字节，所以耗时不会泄露哈希的任何信息。
  const ok = key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
  const { params } = parsed;
  return { ok, needsRehash: ok && (params.logN < current.logN || params.r < current.r || params.p < current.p) };
}

let dummy: Promise<string> | undefined;
/** 花费与校验真实密码相同的时间。用户不存在时使用，这样响应时间不会透露某个用户名是否已注册。 */
export async function verifyDummy(password: string): Promise<void> {
  await verifyPassword(password, await (dummy ??= hashPassword("not a real password")));
}
