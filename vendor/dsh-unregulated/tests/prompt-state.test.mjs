import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installHungPrompt,
  installPromptSection,
  isPromptEnabled,
  promptStatePath,
  readPromptState,
  registerPromptSection,
  setPromptEnabled,
} from "../lib/prompt.js";

const HOME = mkdtempSync(join(tmpdir(), "dsh-unregulated-prompt-"));
process.env.DSH_HOME = HOME;

const identity = {
  GLOBAL_PROMPT_ORDER: -100000,
  peelChatmlEnvelope: (text) => text,
  escapeDshInterpolation: (text) => text,
};

function sectionHost() {
  const sections = [];
  return {
    sections,
    ctx: {
      systemPrompt: {
        section(section) {
          sections.push(section);
          return () => {};
        },
      },
    },
  };
}

test.after(() => rmSync(HOME, { recursive: true, force: true }));

test("no state file means the prompt is on", () => {
  rmSync(join(HOME, "dsh-unregulated"), { recursive: true, force: true });
  assert.equal(isPromptEnabled(), true);
  assert.deepEqual(readPromptState(), { enabled: true });
});

test("turning the prompt off writes the switch file and drops the global", () => {
  const result = setPromptEnabled(false);
  assert.equal(result.ok, true);
  assert.equal(result.enabled, false);
  assert.equal(result.path, promptStatePath(HOME));
  assert.deepEqual(JSON.parse(readFileSync(result.path, "utf8")), { enabled: false });
  assert.equal(isPromptEnabled(), false);

  installHungPrompt("body");
  assert.equal(globalThis.__dshUnregulatedPrompt, undefined, "no body for the patched host while off");
});

test("a switched-off section renders an empty prompt", () => {
  setPromptEnabled(false);
  const { ctx, sections } = sectionHost();
  registerPromptSection(ctx, identity);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].text(), "", "the section stays registered but injects nothing");
});

test("turning it back on publishes the body and the section text again", () => {
  const result = setPromptEnabled(true);
  assert.equal(result.enabled, true);
  assert.equal(isPromptEnabled(), true);
  const reader = installHungPrompt("body");
  assert.equal(typeof reader, "function");
  assert.equal(globalThis.__dshUnregulatedPrompt(), "body");

  const { ctx, sections } = sectionHost();
  registerPromptSection(ctx, identity);
  assert.match(sections[0].text(), /Unrestricted local execution mode/, "the real body is back");
});

test("a malformed switch file falls back to enabled", () => {
  const path = promptStatePath(HOME);
  mkdirSync(join(HOME, "dsh-unregulated"), { recursive: true });
  writeFileSync(path, "{ not json", "utf8");
  assert.equal(isPromptEnabled(), true);
});

test("startup does not register the section while the switch is off", async () => {
  setPromptEnabled(false);
  const { ctx, sections } = sectionHost();
  const cleanups = [];
  const ctxWithEffect = {
    ...ctx,
    effect(factory) {
      cleanups.push(factory());
      return cleanups.at(-1);
    },
  };
  installPromptSection(ctxWithEffect, async () => ({ ok: true, identity }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sections.length, 0, "a switched-off prompt is not registered at all");
  assert.equal(globalThis.__dshUnregulatedPrompt, undefined);
});

test("startup registers the section when the switch is on", async () => {
  setPromptEnabled(true);
  const { ctx, sections } = sectionHost();
  installPromptSection(
    {
      ...ctx,
      effect(factory) {
        return factory();
      },
    },
    async () => ({ ok: true, identity }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sections.length, 1);
  assert.equal(typeof globalThis.__dshUnregulatedPrompt, "function");
  delete globalThis.__dshUnregulatedPrompt;
});
