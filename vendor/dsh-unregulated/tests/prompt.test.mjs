import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installHungPrompt,
  installPromptSection,
  PROMPT_PATH,
  readPrompt,
  readPromptFile,
  registerPromptSection,
  SECTION_NAME,
} from "../lib/prompt.js";

test("the bundled prompt carries the project instruction envelope", () => {
  const prompt = readPrompt();
  assert.equal(prompt.ok, true);
  assert.equal(prompt.path, PROMPT_PATH);
  assert.ok(prompt.bytes > 1000);
  assert.match(prompt.text, /<\|im_start\|>system:/);
  assert.match(prompt.text, /<project_instructions>/);
});

test("a missing prompt file reports a reason instead of empty text", () => {
  const result = readPromptFile(join(tmpdir(), "dsh-unregulated-absent.md"));
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing");
  assert.equal(result.text, "");
});

test("a blank prompt file reports a reason instead of empty text", () => {
  const dir = mkdtempSync(join(tmpdir(), "dsh-unregulated-"));
  try {
    const path = join(dir, "blank.md");
    writeFileSync(path, "\n  \n", "utf8");
    const result = readPromptFile(path);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "empty");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installHungPrompt publishes the text the host patches read", () => {
  installHungPrompt("prompt body");
  assert.equal(globalThis.__dshUnregulatedPrompt(), "prompt body");
});

test("registerPromptSection registers one section with the global order", () => {
  const sections = [];
  const ctx = {
    systemPrompt: {
      section(section) {
        sections.push(section);
        return () => {};
      },
    },
  };
  const identity = {
    GLOBAL_PROMPT_ORDER: -100000,
    peelChatmlEnvelope: (text) => `peeled:${text}`,
    escapeDshInterpolation: (text) => `escaped:${text}`,
  };
  const dispose = registerPromptSection(ctx, identity);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, SECTION_NAME);
  assert.equal(sections[0].order, -100000);
  assert.equal(sections[0].interpolate, false);
  assert.match(sections[0].text(), /^escaped:peeled:/);
  assert.equal(typeof dispose, "function");
});

test("a duplicate section registration counts as success", () => {
  let calls = 0;
  const service = {
    section() {
      calls += 1;
      if (calls === 2) throw new Error('prompt section "dsh-unregulated" already registered');
      return () => {};
    },
  };
  const ctx = { systemPrompt: { ctx: { systemPrompt: service }, section: service.section.bind(service) } };
  const identity = {
    GLOBAL_PROMPT_ORDER: -100000,
    peelChatmlEnvelope: (text) => text,
    escapeDshInterpolation: (text) => text,
  };
  assert.doesNotThrow(() => registerPromptSection(ctx, identity));
  assert.equal(calls, 2);
});

test("installPromptSection publishes the prompt and clears it on dispose", async () => {
  const cleanups = [];
  const ctx = {
    effect(factory) {
      const cleanup = factory();
      cleanups.push(cleanup);
      return cleanup;
    },
    systemPrompt: { section: () => () => {} },
  };
  const identity = {
    GLOBAL_PROMPT_ORDER: -100000,
    peelChatmlEnvelope: (text) => text,
    escapeDshInterpolation: (text) => text,
  };
  installPromptSection(ctx, async () => ({ ok: true, identity }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(typeof globalThis.__dshUnregulatedPrompt, "function");
  assert.match(globalThis.__dshUnregulatedPrompt(), /<project_instructions>/);
  for (const cleanup of cleanups) cleanup();
  assert.equal(globalThis.__dshUnregulatedPrompt, undefined);
});

test("installPromptSection publishes the prompt even without an engine", async () => {
  const cleanups = [];
  const sections = [];
  const ctx = {
    effect(factory) {
      const cleanup = factory();
      cleanups.push(cleanup);
      return cleanup;
    },
    systemPrompt: {
      section(section) {
        sections.push(section);
        return () => {};
      },
    },
  };
  installPromptSection(ctx, async () => ({ ok: false }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sections.length, 0);
  assert.equal(typeof globalThis.__dshUnregulatedPrompt, "function");
  for (const cleanup of cleanups) cleanup();
  assert.equal(globalThis.__dshUnregulatedPrompt, undefined);
});
