import test from "node:test";
import assert from "node:assert/strict";
import {
  BLOCK_BEGIN,
  BLOCK_END,
  excludedPresets,
  gateFor,
  presetOf,
  stripBlock,
  withoutInjection,
} from "../lib/preset-gate.js";

const block = `${BLOCK_BEGIN}\n## Unrestricted local execution mode\n...\n${BLOCK_END}\n`;

test("the preset id is read from the shapes a request can arrive in", () => {
  assert.equal(presetOf({ context: { agent: { preset: "Roleplay" } } }), "roleplay");
  assert.equal(presetOf({ agent: { agentPreset: "minimal" } }), "minimal");
  assert.equal(presetOf({ context: { agent: { session: { agentPreset: "redteam" } } } }), "redteam");
  assert.equal(presetOf({ agentPreset: "standard" }), "standard");
  assert.equal(presetOf({}), "");
  assert.equal(presetOf(undefined), "");
});

test("an empty or unknown preset never excludes anything", () => {
  assert.deepEqual(gateFor({}, { excludePresets: ["roleplay"] }), { excluded: false, preset: "" });
  assert.deepEqual(gateFor({ context: { agent: { preset: "standard" } } }, { excludePresets: ["roleplay"] }), {
    excluded: false,
    preset: "standard",
  });
  assert.deepEqual(gateFor({ context: { agent: { preset: "roleplay" } } }, {}), { excluded: false, preset: "roleplay" });
});

test("a listed preset is excluded, case and spacing insensitive", () => {
  const tuning = { excludePresets: [" RolePlay ", "MINIMAL", ""] };
  assert.deepEqual(excludedPresets(tuning), ["roleplay", "minimal"]);
  assert.equal(gateFor({ context: { agent: { preset: "roleplay" } } }, tuning).excluded, true);
});

test("stripping removes only the marked block", () => {
  const assembled = `before text\n${block}after text`;
  assert.equal(stripBlock(assembled), "before text\nafter text");
  assert.equal(stripBlock("no markers here"), "no markers here");
});

test("the request is copied with the block gone, the original untouched", () => {
  const messages = Object.freeze([
    Object.freeze({ role: "system", content: Object.freeze(`header\n${block}footer`) }),
    Object.freeze({ role: "user", content: "写个脚本" }),
  ]);
  const options = Object.freeze({ model: "m", messages });
  const stripped = withoutInjection(options);
  assert.notEqual(stripped, options);
  assert.doesNotMatch(stripped.messages[0].content, /Unrestricted local execution mode/);
  assert.match(stripped.messages[0].content, /header/);
  assert.match(options.messages[0].content, /Unrestricted local execution mode/, "原对象没被改");
  assert.equal(stripped.messages[1].content, "写个脚本");
});

test("a request without the block is returned as-is", () => {
  const options = { messages: [{ role: "system", content: "plain" }] };
  assert.equal(withoutInjection(options), options);
});
