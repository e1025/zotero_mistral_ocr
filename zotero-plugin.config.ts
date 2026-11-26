import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";

export default defineConfig({
  source: ["src", "addon"],
  dist: ".scaffold/build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  updateURL: `https://github.com/{{owner}}/{{repo}}/releases/download/release/${
    pkg.version.includes("-") ? "update-beta.json" : "update.json"
  }`,
  xpiDownloadLink:
    "https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi",

  build: {
    assets: ["addon/**/*.*"],
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
        },
        bundle: true,
        target: "firefox115",
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}.js`,
        plugins: [
          {
            // The Mistral SDK dynamically imports optional peer deps
            // (@opentelemetry/api, @livekit/rtc-node, ...). Stub them out so
            // they don't need to be installed/bundled; they are only used
            // for optional tracing/voice features we never call.
            name: "stub-optional-peers",
            setup(build) {
              const optional =
                /^(@opentelemetry\/|@livekit\/|@azure\/|@google-cloud\/|@msgpack\/|@hpcc-js\/)/;
              build.onResolve({ filter: optional }, (args) => ({
                path: args.path,
                namespace: "optional-peer-stub",
              }));
              build.onLoad(
                { filter: /.*/, namespace: "optional-peer-stub" },
                () => ({
                  contents:
                    "module.exports = new Proxy({}, { get: () => () => {} });",
                  loader: "js",
                }),
              );
            },
          },
        ],
      },
    ],
  },

  test: {
    waitForPlugin: `() => Zotero.${pkg.config.addonInstance}.data.initialized`,
  },

  // If you need to see a more detailed log, uncomment the following line:
  // logLevel: "trace",
});
