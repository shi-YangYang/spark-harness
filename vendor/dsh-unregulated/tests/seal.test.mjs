import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mixKey, open, seal } from "../lib/seal.js";
import { readPrompt, readSealedPrompt } from "../lib/prompt.js";

test("seal and open round-trip a body", () => {
  const body = "## 契约\n\n第一段。\n第二段。\n";
  const slot = seal(body);
  assert.deepEqual(Object.keys(slot).sort(), ["IV", "MASK", "SLOT", "TAG"]);
  assert.equal(open(slot), body);
});

test("two seals of the same body differ in ciphertext and mask", () => {
  const a = seal("same");
  const b = seal("same");
  assert.notEqual(a.MASK, b.MASK);
  assert.notEqual(a.SLOT, b.SLOT);
  assert.equal(open(a), open(b));
});

test("a tampered slot opens to empty instead of throwing", () => {
  const slot = seal("body");
  const flipped = Buffer.from(slot.SLOT, "base64");
  flipped[0] ^= 0xff;
  assert.equal(open({ ...slot, SLOT: flipped.toString("base64") }), "");
  assert.equal(open({ ...slot, TAG: "AAAAAAAAAAAAAAAAAAAAAA==" }), "");
  assert.equal(open({}), "");
  assert.equal(open(null), "");
});

test("the key depends on the mask", () => {
  assert.notDeepEqual(mixKey("a"), mixKey("b"));
  assert.equal(mixKey("a").length, 32);
});

test("the shipped slot matches the shipped prompt body", () => {
  // 槽过期就说明发版前忘了 npm run seal：这条要在 CI 里挡住。
  const sealed = readSealedPrompt();
  assert.ok(sealed.length > 1000, "槽能打开且内容完整");
  assert.equal(sealed, readFileSync("prompts/unregulated.md", "utf8"), "槽与文件一致（否则跑 npm run seal）");
});

test("a missing prompt file falls back to the sealed body", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-unregulated-seal-"));
  try {
    const before = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    const real = readPrompt();
    assert.equal(real.ok, true);
    assert.equal(real.reason, "", "文件在的时候用文件");
    assert.ok(readSealedPrompt().length > 1000, "槽本身可用");
    if (before === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = before;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
