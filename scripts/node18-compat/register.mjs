// Compatibility preload for running the dev tooling on the installed
// Node.js 18 (zotero-plugin-scaffold, c12, bumpp and eslint use a few
// Node >= 20.12 / 21 APIs). On newer Node versions every patch below is
// skipped, so this is a no-op there.
//
// Usage: node --import ./scripts/node18-compat/register.mjs <script>
// (wired into the npm scripts in package.json)

import { register } from "node:module";
import util from "node:util";

// ES2023 array copy methods (missing on Node 18).
if (!Array.prototype.toSorted) {
  Array.prototype.toSorted = function (compareFn) {
    return [...this].sort(compareFn);
  };
}
if (!Array.prototype.toReversed) {
  Array.prototype.toReversed = function () {
    return [...this].reverse();
  };
}
if (!Array.prototype.toSpliced) {
  Array.prototype.toSpliced = function (start, deleteCount, ...items) {
    const copy = [...this];
    copy.splice(start, deleteCount, ...items);
    return copy;
  };
}
if (!Array.prototype.with) {
  Array.prototype.with = function (index, value) {
    const copy = [...this];
    copy[index] = value;
    return copy;
  };
}

// CJS consumers (e.g. eslint's stylish formatter does
// `const { styleText } = require("node:util")`): the builtin's exports
// object is mutable, so patching it here is visible to later requires.
if (typeof util.styleText !== "function") {
  util.styleText = (_format, text) => String(text);
}
if (typeof util.parseEnv !== "function") {
  util.parseEnv = (content) => {
    const out = {};
    for (const line of String(content).split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq < 0) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      out[k] = v;
    }
    return out;
  };
}

// ESM consumers (scaffold/bumpp do `import { styleText } from "node:util"`):
// builtin named exports are fixed at link time, so route "node:util"
// through a synthetic module that adds the missing exports.
register("./loader.mjs", import.meta.url);
