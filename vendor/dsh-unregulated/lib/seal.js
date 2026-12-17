/**
 * The sealed prompt slot: the prompt body travels inside the package, not only
 * in a file beside it.
 *
 * Why this exists: the injected body is read from `prompts/unregulated.md`, and
 * a package installed from a tarball or copied into a profile can lose that file
 * while the Host patch that prepends the body keeps running — the worst state,
 * because injection then silently contributes nothing. Sealing the body into a
 * module means the package always carries it, and a missing or empty file falls
 * back to the sealed copy instead of dropping the prompt.
 *
 * The seal is this project's own: AES-256-GCM over a deflated body, keyed by a
 * hash of a fixed label plus the random per-build mask. It is obfuscation against
 * accidental edits and diff noise, not a secret — anything shipped with the
 * package can be opened with the same code.
 *
 * @module dsh-unregulated/seal
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";

/** Label mixed into the key; changing it invalidates every existing slot. */
const MIX = Object.freeze(["dsh-unregulated", "prompt.slot.v1", "surface:web|desktop"]);

/** Derive the AES key from the per-build mask. */
export function mixKey(mask) {
  return createHash("sha256").update(`${MIX.join("\u001e")}\u001e${String(mask ?? "")}`).digest();
}

/**
 * Seal one text body.
 * @param text - UTF-8 body.
 * @returns `{ SLOT, MASK, TAG, IV }`, all base64.
 */
export function seal(text) {
  const mask = randomBytes(16).toString("base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", mixKey(mask), iv);
  const packed = deflateSync(Buffer.from(String(text ?? ""), "utf8"), { level: 9 });
  const body = Buffer.concat([cipher.update(packed), cipher.final()]);
  return { SLOT: body.toString("base64"), MASK: mask, TAG: cipher.getAuthTag().toString("base64"), IV: iv.toString("base64") };
}

/**
 * Open one sealed body.
 * @param slot - `{ SLOT, MASK, TAG, IV }`.
 * @returns the text, or "" when the slot is incomplete or fails authentication.
 */
export function open(slot) {
  const fields = ["SLOT", "MASK", "TAG", "IV"];
  if (!slot || fields.some((name) => typeof slot[name] !== "string" || !slot[name])) return "";
  try {
    const decipher = createDecipheriv("aes-256-gcm", mixKey(slot.MASK), Buffer.from(slot.IV, "base64"));
    decipher.setAuthTag(Buffer.from(slot.TAG, "base64"));
    const raw = Buffer.concat([decipher.update(Buffer.from(slot.SLOT, "base64")), decipher.final()]);
    return inflateSync(raw).toString("utf8");
  } catch {
    return "";
  }
}
