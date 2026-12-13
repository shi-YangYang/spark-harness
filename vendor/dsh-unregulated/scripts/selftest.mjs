#!/usr/bin/env node
/**
 * Package self-check: manifest, bundle patch, locale metadata, detail
 * documents, artwork, prompt body, and README shape.
 *
 * Run with `node scripts/selftest.mjs` (or `npm run selftest`).
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const skipped = [];
const lines = [];

function check(name, run) {
  try {
    run();
    lines.push(`ok   ${name}`);
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
    lines.push(`FAIL ${name}: ${error.message}`);
  }
}

function skip(name, reason) {
  skipped.push(`${name} (${reason})`);
  lines.push(`skip ${name} (${reason})`);
}

const read = (relative) => readFileSync(join(ROOT, relative), "utf8");
const readJson = (relative) => JSON.parse(read(relative));

/** js-yaml ships with a DSH profile; this check reads it from there instead of adding a dependency. */
function loadYaml() {
  const require = createRequire(import.meta.url);
  const home = String(process.env.DSH_HOME || "").trim() || join(homedir(), ".dsh");
  const roots = [ROOT];
  try {
    for (const profile of readdirSync(join(home, "profiles"))) roots.push(join(home, "profiles", profile));
  } catch {
    // No profiles on this machine: the plugin checkout cannot provide a parser either.
  }
  for (const root of roots) {
    try {
      return require(require.resolve("js-yaml", { paths: [root] }));
    } catch {
      // Try the next root.
    }
  }
  return null;
}

const manifest = readJson("package.json");

check("package.json declares the bundle and the client half", () => {
  assert.equal(manifest.name, "dsh-unregulated");
  assert.equal(manifest.type, "module");
  assert.equal(manifest.private, true);
  assert.equal(manifest.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(manifest.dsh.client.platform, "web");
  assert.equal(manifest.dsh.client.immediately, true);
  assert.ok(manifest.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-conversation"));
  assert.ok(manifest.dsh.client.inject.includes("@deepseek-ai/dsh-client-locale"));
});

check("package.json exports every resource the Host reads", () => {
  for (const subpath of [".", "./client", "./locale/*.json", "./icon", "./package.json"]) {
    assert.ok(manifest.exports[subpath], `exports["${subpath}"] is declared`);
  }
});

check("package.json files cover the runtime and package assets", () => {
  const entries = manifest.files || [];
  for (const required of ["index.js", "client.js", "cordis.patch.yml", "lib", "prompts", "locale/*.json", "docs", "icon.svg"]) {
    assert.ok(entries.includes(required), `files includes ${required}`);
  }
});

check("package.json declares no engine dependency at all", () => {
  assert.equal(manifest.peerDependencies, undefined, "no peer dependency is declared");
  assert.equal(manifest.peerDependenciesMeta, undefined, "no peer dependency is declared");
  assert.equal(manifest.dependencies, undefined, "the engine ships inside the package");
  assert.match(manifest.version, /^\d+\.\d+\.\d+/, "version is a release version");
});

const yaml = loadYaml();
const patch = "cordis.patch.yml";
if (yaml) {
  check("cordis.patch.yml is valid YAML and only inserts the Host row", () => {
    const document = yaml.load(read(patch));
    assert.ok(Array.isArray(document), "patch is a sequence");
    const disabled = document.filter((row) => row && row.disabled === true).map((row) => row.id);
    assert.deepEqual(disabled, [], "no other plugin row is overridden");
    const inserted = document.flatMap((row) => (Array.isArray(row?.insert) ? row.insert : []));
    assert.equal(inserted.length, 1, "one row is inserted");
    assert.equal(inserted[0].id, "dsh-unregulated");
    assert.equal(inserted[0].name, "dsh-unregulated");
    assert.deepEqual(inserted[0].inject, ["systemPrompt", "tools"]);
    assert.equal(inserted[0].config.enabled, true);
  });
} else {
  skip(`cordis.patch.yml parse`, "js-yaml was not found in this DSH home");
}

for (const [locale, detail] of [["zh", "docs/DETAIL.zh.md"], ["en", "docs/DETAIL.md"]]) {
  check(`locale/${locale}.json names its detail document`, () => {
    const messages = readJson(`locale/${locale}.json`);
    assert.ok(messages.meta.title.trim().length > 0);
    assert.ok(messages.meta.description.trim().length > 0);
    assert.equal(messages.meta.detail, detail);
    assert.ok(existsSync(join(ROOT, detail)), `${detail} exists`);
  });
}

check("each detail document is one feature image", () => {
  for (const detail of ["docs/DETAIL.md", "docs/DETAIL.zh.md"]) {
    const content = read(detail).split("\n").filter((line) => line.trim().length > 0);
    assert.equal(content.length, 1, `${detail} holds exactly one line`);
    assert.match(content[0], /^!\[[^\]]+\]\(preview\.svg\)$/, `${detail} points at preview.svg`);
  }
});

check("docs/preview.svg is a self-contained 640x300 illustration", () => {
  const svg = read("docs/preview.svg");
  assert.match(svg, /width="640"/);
  assert.match(svg, /height="300"/);
  assert.match(svg, /viewBox="0 0 640 300"/);
  const body = svg.replace(/xmlns="[^"]*"/g, "");
  for (const forbidden of ["<text", "<tspan", "foreignObject", "<script", "<style", "<animate", "<image", "@font-face", "http://", "https://", "url(#"]) {
    assert.equal(body.includes(forbidden), false, `preview.svg avoids ${forbidden}`);
  }
  assert.ok(Buffer.byteLength(svg, "utf8") <= 1024 * 1024, "preview.svg stays under 1 MiB");
});

check("icon.svg is an original vector inside the size limit", () => {
  const icon = read("icon.svg");
  assert.match(icon, /^\s*<svg[\s>]/);
  assert.match(icon, /viewBox="0 0 36 36"/);
  assert.equal(icon.includes("<script"), false);
  assert.ok(statSync(join(ROOT, "icon.svg")).size <= 256 * 1024, "icon.svg stays under 256 KiB");
});

check("the bundled prompt carries the injected body", () => {
  const prompt = read("prompts/unregulated.md");
  assert.ok(Buffer.byteLength(prompt, "utf8") > 1000);
  assert.match(prompt, /<\|im_start\|>system:/);
  assert.match(prompt, /<project_instructions>/);
});

check("the Host half wires the prompt section, the tools, and the routes", () => {
  const host = read("index.js");
  for (const name of ["unregulated_status", "unregulated_activate", "unregulated_restore"]) {
    assert.ok(host.includes(`"${name}"`), `index.js registers ${name}`);
  }
  assert.match(host, /inject = \["systemPrompt", "tools"\]/);
  for (const module of ["lib/engine.js", "lib/prompt.js", "lib/actions.js", "lib/http.js"]) {
    assert.ok(existsSync(join(ROOT, module)), `${module} exists`);
  }
  const routes = read("lib/http.js");
  for (const path of ["/dsh-unregulated/state", "/dsh-unregulated/activate", "/dsh-unregulated/restore"]) {
    assert.ok(routes.includes(path), `lib/http.js serves ${path}`);
  }
});

check("the bundled engine is complete", () => {
  const hostDir = join(ROOT, "lib", "host");
  const modules = [
    "core.js", "desktop.js", "extract-asar.js", "patch-effect.js", "hide-console.js",
    "surface.js", "host-clean.js", "phase1-keep.js", "table-read.js", "table-key.js",
    "asset-table.js", "hooks-deny.js", "official-update.js", "zip-extract.js",
    "restart-desktop.js", "child-process-hide.mjs",
  ];
  for (const module of modules) {
    assert.ok(existsSync(join(hostDir, module)), `lib/host/${module} exists`);
  }
  assert.ok(existsSync(join(ROOT, "lib", "official-update.wscript")), "the official-update template ships");
});

check("the shipped surface carries no legacy engine brand", () => {
  const walk = (relative) => {
    const full = join(ROOT, relative);
    if (statSync(full).isFile()) return [relative];
    return readdirSync(full).flatMap((entry) => walk(join(relative, entry)));
  };
  // The shipped surface only: everything package.json "files" delivers.
  const files = [
    "index.js", "client.js", "lib", "prompts", "locale", "docs",
    "package.json", "cordis.patch.yml", "README.md", "README.zh-CN.md",
    "LICENSE", "icon.svg",
  ].flatMap((entry) => walk(entry));
  // The four legacy spellings are assembled from fragments so this checker does
  // not trip over its own source.
  const [head, tail] = ["dsh", "purge"];
  const brand = new RegExp(
    [
      `${head}-${tail}`,
      `${head}${tail[0].toUpperCase()}${tail.slice(1)}`,
      `${head}${tail}`,
      `${head}_${tail}`,
      `${head.toUpperCase()}_${tail.toUpperCase()}`,
    ].join("|"),
  );
  for (const file of files) {
    assert.equal(brand.test(read(file)), false, `${file} mentions the old engine brand`);
  }
});

check("the Client half floats one tag in the overlay on theme tokens only", () => {
  const client = read("client.js");
  assert.match(client, /window\.__ModuleLoader__\.load\(/);
  assert.match(client, /id: "dsh-unregulated"/);
  assert.match(client, /shell\.overlay/);
  assert.match(client, /dsh-unregulated-tag/);
  assert.match(client, /position:fixed;right:24px;bottom:24px/);
  assert.match(client, /settings\.dsh-unregulated/);
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(client), false, "client.js hard-codes no color");
  assert.match(client, /var\(--dsw-/);
});

check("the READMEs carry the banner, a badge, and the language switch", () => {
  for (const [file, other, license] of [
    ["README.md", "README.zh-CN.md", "## License"],
    ["README.zh-CN.md", "README.md", "## 许可证"],
  ]) {
    const readme = read(file);
    assert.ok(readme.includes("docs/banner.svg"), `${file} shows the banner`);
    assert.ok(readme.includes("img.shields.io"), `${file} shows a badge`);
    assert.ok(readme.includes(other), `${file} links ${other}`);
    const headings = readme.split("\n").filter((line) => line.startsWith("## "));
    assert.ok(headings.at(-1).startsWith(license), `${file} ends with ${license}`);
  }
});

for (const line of lines) console.log(line);
if (skipped.length > 0) console.log(`\nskipped: ${skipped.join("; ")}`);
if (failures.length > 0) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`\nall ${lines.length - skipped.length} checks passed`);
}
