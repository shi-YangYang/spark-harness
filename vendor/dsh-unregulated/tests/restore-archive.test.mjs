import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restoreSealedArchive } from "../lib/host/core.js";

/** A throwaway install: `<root>/resources/app.asar` plus whatever the case needs. */
function install() {
  const root = mkdtempSync(join(tmpdir(), "dsh-unregulated-restore-"));
  const resources = join(root, "resources");
  mkdirSync(resources, { recursive: true });
  return { root, resources, asar: join(resources, "app.asar") };
}

test("a backup is renamed back into place", () => {
  const { root, asar } = install();
  try {
    writeFileSync(`${asar}.bak`, "original archive", "utf8");
    const result = restoreSealedArchive({ asar });
    assert.deepEqual(result, { restored: true, path: asar });
    assert.equal(readFileSync(asar, "utf8"), "original archive", "the archive is back where the host looks");
    assert.throws(() => readFileSync(`${asar}.bak`, "utf8"), "no backup is left behind");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an archive that is already back counts as done, not as work", () => {
  const { root, asar } = install();
  try {
    writeFileSync(asar, "already sealed", "utf8");
    const result = restoreSealedArchive({ asar });
    assert.equal(result.restored, false);
    assert.equal(result.reason, "already");
    assert.equal(result.path, asar);
    assert.equal(readFileSync(asar, "utf8"), "already sealed", "nothing was overwritten");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no archive and no backup leaves the install alone", () => {
  const { root, asar } = install();
  try {
    const result = restoreSealedArchive({ asar });
    assert.equal(result.restored, false);
    assert.equal(result.reason, "no-backup");
    assert.equal(result.path, asar);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a known resources directory is enough to find the backup", () => {
  const { root, resources, asar } = install();
  try {
    writeFileSync(`${asar}.bak`, "archive from the resources dir", "utf8");
    // No explicit asar path: the resources directory is the only hint, so the
    // lookup must not wander off into the discovery walk.
    const result = restoreSealedArchive({ resourcesPath: resources, execPath: join(root, "bin"), argv: [] });
    assert.deepEqual(result, { restored: true, path: asar });
    assert.equal(readFileSync(asar, "utf8"), "archive from the resources dir");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
