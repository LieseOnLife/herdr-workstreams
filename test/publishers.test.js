import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readlinkSync, existsSync, rmSync, writeFileSync, copyFileSync, lstatSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as moduleApi from "node:module";

const repo = fileURLToPath(new URL("..", import.meta.url));
const publishers = [
  ["omp", "ts", ".omp/agent/extensions"],
  ["pi", "ts", ".pi/agent/extensions"],
  ["claude", "js", ".claude/hooks"],
  ["codex", "js", ".codex/hooks"],
];

function run(home, ...args) {
  return spawnSync("sh", [path.join(repo, "install.sh"), ...args], {
    encoding: "utf8", env: { ...process.env, HOME: home, HERDR_APP_HOME: path.join(home, "herdr"), HERDR_WORKSTREAMS_BIN: path.join(home, "bin") },
  });
}

test("publisher files parse", async t => {
  for (const [agent, ext] of publishers) {
    const file = path.join(repo, "publishers", agent, `herdr-glance.${ext}`);
    if (ext === "ts") {
      if (!moduleApi.stripTypeScriptTypes) { t.diagnostic("TypeScript syntax check unavailable in this Node version"); continue; }
      const js = moduleApi.stripTypeScriptTypes(readFileSync(file, "utf8"), { mode: "strip" });
      const checked = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: js, encoding: "utf8" });
      assert.equal(checked.status, 0, `${file}: ${checked.stderr}`);
    } else {
      const checked = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(checked.status, 0, `${file}: ${checked.stderr}`);
    }
  }
});

test("publisher installation is opt-in, previews without writes, and preserves different files", () => {
  const home = mkdtempSync(path.join(tmpdir(), "herdr-publishers-"));
  try {
    let result = run(home, "--publishers", "--dry-run");
    assert.equal(result.status, 0, result.stderr);
    for (const [agent, ext, dir] of publishers) {
      assert.ok(result.stdout.includes(path.join(home, dir, `herdr-glance.${ext}`)), result.stdout);
      assert.ok(result.stdout.includes(path.join(repo, "publishers", agent, `herdr-glance.${ext}`)), result.stdout);
    }
    assert.deepEqual(requireDirs(home), []);

    const different = path.join(home, publishers[2][2], "herdr-glance.js");
    const identical = path.join(home, publishers[1][2], "herdr-glance.ts");
    mkdirSync(path.dirname(different), { recursive: true });
    mkdirSync(path.dirname(identical), { recursive: true });
    writeFileSync(different, "custom hook\n");
    copyFileSync(path.join(repo, "publishers/pi/herdr-glance.ts"), identical);
    result = run(home, "--publishers");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(different, "utf8"), "custom hook\n");
    assert.match(result.stderr, /Skipped publisher/);
    for (const [agent, ext, dir] of publishers.filter(([agent]) => agent !== "claude")) {
      const dest = path.join(home, dir, `herdr-glance.${ext}`);
      assert.ok(lstatSync(dest).isSymbolicLink());
      assert.equal(readlinkSync(dest), path.join(repo, "publishers", agent, `herdr-glance.${ext}`));
    }
    result = run(home, "--publishers");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(different, "utf8"), "custom hook\n");
    const codex = path.join(home, publishers[3][2], "herdr-glance.js");
    rmSync(codex);
    symlinkSync(path.join(home, "other"), codex);
    result = run(home, "--publishers");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readlinkSync(codex), path.join(home, "other"));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("dry run reports a conflicting mod without hiding publisher links", () => {
  const home = mkdtempSync(path.join(tmpdir(), "herdr-mod-conflict-"));
  try {
    const conflict = path.join(home, "herdr/mods/workstreams");
    mkdirSync(conflict, { recursive: true });
    const result = run(home, "--publishers", "--dry-run");
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(`Would skip conflicting mod: ${conflict}`));
    assert.ok(result.stdout.includes(path.join(home, ".codex/hooks/herdr-glance.js")));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

function requireDirs(home) {
  return [".omp", ".pi", ".claude", ".codex", "herdr", "bin"].filter(dir => existsSync(path.join(home, dir)));
}

test("normal installation does not install publishers", () => {
  const home = mkdtempSync(path.join(tmpdir(), "herdr-no-publishers-"));
  try {
    const result = run(home);
    assert.equal(result.status, 0, result.stderr);
    for (const [, ext, dir] of publishers) assert.equal(existsSync(path.join(home, dir, `herdr-glance.${ext}`)), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
