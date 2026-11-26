// ESM loader hook used by register.mjs: re-export the real node:util and
// add the exports that only exist on Node >= 20.12 / 21.
const POLY = "node18-compat:node-util";

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "node:util" && context.parentURL !== POLY) {
    return { url: POLY, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === POLY) {
    return {
      format: "module",
      shortCircuit: true,
      source: [
        'export * from "node:util";',
        'import util from "node:util";',
        "export default util;",
        "export const styleText = (_format, text) => String(text);",
        "export const parseEnv = (content) => {",
        "  const out = {};",
        "  for (const line of String(content).split(/\\r?\\n/)) {",
        "    const t = line.trim();",
        '    if (!t || t.startsWith("#")) continue;',
        "    const eq = t.indexOf('=');",
        "    if (eq < 0) continue;",
        "    const k = t.slice(0, eq).trim();",
        "    let v = t.slice(eq + 1).trim();",
        "    if ((v.startsWith('\"') && v.endsWith('\"')) || (v.startsWith(\"'\") && v.endsWith(\"'\"))) v = v.slice(1, -1);",
        "    out[k] = v;",
        "  }",
        "  return out;",
        "};",
      ].join("\n"),
    };
  }
  return nextLoad(url, context);
}
