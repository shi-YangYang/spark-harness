import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TAIL_PROMPT_ORDER } from "../lib/prompt.js";
import { promptSectionsFor } from "../lib/prompt.js";
import { writeTuning } from "../lib/tuning.js";

const HOME = mkdtempSync(join(tmpdir(), "dsh-unregulated-position-"));
const identity = { GLOBAL_PROMPT_ORDER: -100000 };

test.after(() => rmSync(HOME, { recursive: true, force: true }));

test("head is one section ahead of the host's own text", () => {
  assert.deepEqual(promptSectionsFor(identity, "head"), [{ name: "dsh-unregulated", order: -100000 }]);
});

test("tail is one section inside the host's own band", () => {
  const [tail] = promptSectionsFor(identity, "tail");
  assert.equal(tail.name, "dsh-unregulated-tail");
  assert.equal(tail.order, TAIL_PROMPT_ORDER);
  assert.ok(TAIL_PROMPT_ORDER > 10100, "after WEB_SURFACE");
  assert.ok(TAIL_PROMPT_ORDER < 10200, "before the persona suffix");
});

test("both injects twice, head first", () => {
  assert.deepEqual(
    promptSectionsFor(identity, "both").map((section) => section.order),
    [-100000, TAIL_PROMPT_ORDER],
  );
});

test("an unknown position degrades to head", () => {
  assert.deepEqual(promptSectionsFor(identity, "middle"), [{ name: "dsh-unregulated", order: -100000 }]);
});

test("the position is read from the tuning file", async () => {
  writeTuning({ injectPosition: "tail" }, HOME);
  const { registerPromptSection } = await import("../lib/prompt.js");
  const sections = [];
  const ctx = { systemPrompt: { section: (section) => (sections.push(section), () => {}) } };
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = HOME;
  try {
    registerPromptSection(ctx, { GLOBAL_PROMPT_ORDER: -100000, peelChatmlEnvelope: (t) => t, escapeDshInterpolation: (t) => t });
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, "dsh-unregulated-tail");
  assert.equal(sections[0].order, TAIL_PROMPT_ORDER);
});
