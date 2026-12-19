import assert from "node:assert/strict";
import { getEditorSide, parseEditorSide, setEditorSide } from "../src/lib/state/editorSide";

assert.equal(parseEditorSide(null), "right");
assert.equal(parseEditorSide("left"), "left");
assert.equal(parseEditorSide("right"), "right");
assert.equal(parseEditorSide("invalid"), "right");

let stored: string | null = "invalid";
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: () => stored,
    setItem: (_key: string, value: string) => { stored = value; },
  },
});
assert.equal(getEditorSide(), "right", "invalid stored preference uses the default");
setEditorSide("left");
assert.equal(stored, "left");
assert.equal(getEditorSide(), "left");

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: () => { throw new Error("storage blocked"); },
    setItem: () => { throw new Error("storage blocked"); },
  },
});
setEditorSide("right");
assert.equal(getEditorSide(), "right", "blocked storage still permits an in-memory preference");
setEditorSide("left");
assert.equal(getEditorSide(), "left", "blocked storage still permits toggling");

console.log("Editor side preference checks passed.");
