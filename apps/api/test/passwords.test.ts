import { describe, expect, it } from "vitest";
import { hashPassword, verifyDummy, verifyPassword } from "../src/services/passwords";

/** Cheap parameters keep the tests fast; the format and the logic are the same. */
const FAST = { logN: 10, r: 8, p: 1 };

describe("passwords", () => {
  it("accepts the right password and rejects others", async () => {
    const stored = await hashPassword("correct horse", FAST);
    expect(stored).toMatch(/^scrypt\$10\$8\$1\$[\w-]+\$[\w-]+$/);
    expect(await verifyPassword("correct horse", stored, FAST)).toEqual({ ok: true, needsRehash: false });
    expect((await verifyPassword("correct hors", stored, FAST)).ok).toBe(false);
    expect((await verifyPassword("", stored, FAST)).ok).toBe(false);
  });

  it("salts every hash, so equal passwords do not look equal", async () => {
    expect(await hashPassword("same password", FAST)).not.toBe(await hashPassword("same password", FAST));
  });

  it("treats full-width and half-width characters alike", async () => {
    const stored = await hashPassword("ｐａｓｓｗｏｒｄ１", FAST);
    expect((await verifyPassword("password1", stored, FAST)).ok).toBe(true);
  });

  it("asks for a new hash when the parameters were weaker", async () => {
    const stored = await hashPassword("old password", FAST);
    expect(await verifyPassword("old password", stored, { logN: 11, r: 8, p: 1 })).toEqual({ ok: true, needsRehash: true });
    expect(await verifyPassword("wrong", stored, { logN: 11, r: 8, p: 1 })).toEqual({ ok: false, needsRehash: false });
  });

  it("rejects malformed or hostile stored values without throwing", async () => {
    for (const stored of ["", "plain", "bcrypt$x", "scrypt$abc$8$1$c2FsdA$a2V5", "scrypt$30$8$1$c2FsdA$a2V5"]) {
      expect((await verifyPassword("x", stored)).ok).toBe(false);
    }
  });

  it("takes about as long for an unknown user as for a wrong password", async () => {
    const stored = await hashPassword("pw-123456");
    const time = async (fn: () => Promise<unknown>) => {
      const start = performance.now();
      await fn();
      return performance.now() - start;
    };
    await verifyDummy("warm up");
    const real = await time(() => verifyPassword("wrong", stored));
    const fake = await time(() => verifyDummy("wrong"));
    expect(fake).toBeGreaterThan(real / 3);
  });
});
