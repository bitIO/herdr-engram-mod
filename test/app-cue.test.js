import { test } from "node:test";
import assert from "node:assert/strict";
import { projectSwitched } from "../app/mods/engram/feed.js";

const feed = (project, all = false) => ({ project, all });

test("projectSwitched only for a move between two projects", () => {
  assert.equal(projectSwitched(null, feed("a")), false); // first load
  assert.equal(projectSwitched(feed("a"), feed("a")), false); // poll
  assert.equal(projectSwitched(feed("a"), feed("b")), true);
  assert.equal(projectSwitched(feed("a"), feed("a", true)), false); // scope toggle
  assert.equal(projectSwitched(feed("a", true), feed("b")), false);
  assert.equal(projectSwitched(feed("a"), feed(null)), false); // no project resolved
});
