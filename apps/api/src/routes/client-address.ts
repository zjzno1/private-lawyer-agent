import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { isIP } from "node:net";

let warnedMissingHeader = false;

/** 请求来自谁，用于限流。API 前面的代理会传递访客地址时，设置 `header`；否则使用连接本身的地址。 */
export function clientAddress(c: Context, header?: string): string {
  if (header) {
    // 代理会在 x-forwarded-for 末尾追加地址，所以最后一项才是我们自己的代理写入的，前面的可能是伪造的。
    const reported = c.req.header(header)?.split(",").at(-1)?.trim();
    if (reported) return addressKey(reported);
    // 只警告一次，避免刷屏。
    if (!warnedMissingHeader) {
      warnedMissingHeader = true;
      console.warn(`[api] request without the ${header} header; counting it under the connection address`);
    }
  }
  return addressKey(connectionAddress(c));
}

/** TCP 连接对端的地址。 */
function connectionAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    // 测试中构造的请求没有连接。
    return undefined;
  }
}

/**
 * 把地址转换为一个键。IPv6 用户通常掌握整个 /64 网段，可以为每个请求换一个新地址，所以 IPv6 地址按前 64
 * 位归为一组。
 */
export function addressKey(raw: string | undefined): string {
  if (!raw) return "unknown";
  // 去掉 IPv4 映射前缀（::ffff:）和 IPv6 的区域标识（%eth0）。
  const address = raw.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "").replace(/%.*$/, "");
  switch (isIP(address)) {
    case 4:
      return address;
    case 6:
      return `${networkOf(address)}::/64`;
    default:
      return "unknown";
  }
}

/** IPv6 地址的前四组，完整写出。 */
function networkOf(address: string): string {
  // 末尾的 IPv4 部分占两组的位置。
  const groups = (part: string) => (part ? part.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : []);
  const [head = "", tail] = address.split("::");
  const front = groups(head);
  const back = tail === undefined ? [] : groups(tail);
  // "::" 表示连续的若干组 0，补齐到 8 组。
  const all = tail === undefined ? front : [...front, ...Array<string>(8 - front.length - back.length).fill("0"), ...back];
  return all
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":");
}
