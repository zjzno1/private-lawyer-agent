import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { isIP } from "node:net";

let warnedMissingHeader = false;

/**
 * Who is asking, for rate limits. `header` is set when a proxy in front of the API reports the visitor's
 * address. Without it the address of the connection is used.
 */
export function clientAddress(c: Context, header?: string): string {
  if (header) {
    // Proxies append to x-forwarded-for, so the last entry is the one written by our own proxy.
    const reported = c.req.header(header)?.split(",").at(-1)?.trim();
    if (reported) return addressKey(reported);
    if (!warnedMissingHeader) {
      warnedMissingHeader = true;
      console.warn(`[api] request without the ${header} header; counting it under the connection address`);
    }
  }
  return addressKey(connectionAddress(c));
}

function connectionAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    // Requests built in tests have no connection.
    return undefined;
  }
}

/**
 * The address as one key. An IPv6 user usually controls a whole /64 network and could pick a new address
 * for every request, so IPv6 addresses are grouped by their first 64 bits.
 */
export function addressKey(raw: string | undefined): string {
  if (!raw) return "unknown";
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

/** The first four groups of an IPv6 address, written out in full. */
function networkOf(address: string): string {
  // An IPv4 part at the end takes the place of two groups.
  const groups = (part: string) => (part ? part.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : []);
  const [head = "", tail] = address.split("::");
  const front = groups(head);
  const back = tail === undefined ? [] : groups(tail);
  const all = tail === undefined ? front : [...front, ...Array<string>(8 - front.length - back.length).fill("0"), ...back];
  return all
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":");
}
