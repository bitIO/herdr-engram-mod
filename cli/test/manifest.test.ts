import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const cli = join(import.meta.dirname, "..");
const manifest = readFileSync(join(cli, "herdr-plugin.toml"), "utf8");
const top = manifest.split(/^\[/m)[0]; // keys before the first table
const field = (k: string) => top.match(new RegExp(`^${k}\\s*=\\s*"([^"]+)"`, "m"))?.[1];

test("manifest has the metadata the marketplace and `herdr plugin install` require", () => {
  assert.match(field("id") ?? "", /^[A-Za-z0-9.:_-]+$/);
  assert.ok(field("name"));
  assert.match(field("version") ?? "", /^\d+\.\d+\.\d+$/);
  assert.match(field("min_herdr_version") ?? "", /^\d+\.\d+\.\d+$/);
});

test("plugin installs from the cli/ subdirectory alone: no build step, every command file is inside it", () => {
  assert.ok(!manifest.includes("[[build]]"));
  for (const [, file] of manifest.matchAll(/command = \["node", "([^"]+)"\]/g)) assert.ok(existsSync(join(cli, file)), file);
});

test("README documents the marketplace install of this plugin id and the release steps", () => {
  const readme = readFileSync(join(cli, "..", "README.md"), "utf8");
  assert.ok(readme.includes("herdr plugin install bitIO/herdr-engram-mod/cli"));
  assert.ok(readme.includes("herdr-plugin"));
  assert.ok(readme.includes(`v${field("version")}`));
});

test("app mod ships a recipe in AGENTS.md's order, a preview, and its install name", () => {
  const app = join(cli, "..", "app");
  const recipe = readFileSync(join(app, "RECIPE.md"), "utf8");
  const at = ["# engram", "![engram](preview.png)", "## What you see", "## How it behaves", "## Built from", "## Watch out", "## Done when"].map((h) => recipe.indexOf(h));
  assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1])), String(at));
  assert.ok(recipe.includes("mods/engram"));
  for (const word of ["sqlite3 -readonly", "curl", "hc ls", "~/.engram/engram.db", "~/.claude/sessions", "engram-toggle", "engram-panel", "cmd-alt-e"]) assert.ok(recipe.includes(word), word);
  assert.ok(readFileSync(join(app, "preview.png")).subarray(1, 4).toString() === "PNG");
  assert.ok(recipe.includes(JSON.stringify(readFileSync(join(app, "mods", "engram", "main.js"), "utf8").match(/VERSION = "(v[\d.]+)"/)[1]).slice(1, -1)));
});
