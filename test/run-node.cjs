/* global console, process */
// Minimal describe/it harness so the pure-function tests in markdown.test.ts
// can run under plain Node (the bundled mocha requires Node >= 22).
// Usage: esbuild test/markdown.test.ts --bundle --platform=node --format=cjs
//          --outfile=.scaffold/markdown.test.cjs && node test/run-node.cjs
const tests = [];
let suite = "";
global.describe = (name, fn) => {
  const prev = suite;
  suite = (suite + " " + name).trim();
  fn();
  suite = prev;
};
global.it = (name, fn) => tests.push({ name: `${suite} > ${name}`, fn });

require("../.scaffold/markdown.test.cjs");

(async () => {
  let pass = 0;
  let fail = 0;
  for (const t of tests) {
    try {
      await t.fn();
      pass++;
      console.log("PASS", t.name);
    } catch (e) {
      fail++;
      console.log("FAIL", t.name, "\n   " + e.message);
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
