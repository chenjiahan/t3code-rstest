// @effect-diagnostics nodeBuiltinImport:off -- The test runner loads workspace configuration before Effect services exist.
import { defineConfig, defineInlineProject, type Rspack, type RstestConfig } from "@rstest/core";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { matchesGlob, resolve, relative } from "node:path";
import webPackage from "./apps/web/package.json" with { type: "json" };
import { reactTests } from "./apps/mobile/test-project-files.mts";

const repo = import.meta.dirname;
const fromRoot = (path: string) => resolve(repo, path);
const setup = ["longTempDir", "providerEnv", "gitEnv"].map((name) =>
  fromRoot(`packages/shared/src/testing/${name}.ts`),
);
const ignored = [
  "**/.repos/**",
  "**/.t3/**",
  "**/node_modules/**",
  "**/dist/**",
  "**/dist-electron/**",
  "**/.{idea,git,cache,output,temp}/**",
];
const include = ["**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"];
const dirs = [
  "evals",
  "scripts",
  "oxlint-plugin-t3code",
  ...["apps", "infra", "packages"].flatMap((top) =>
    readdirSync(fromRoot(top)).map((dir) => `${top}/${dir}`),
  ),
].filter((dir) => {
  const file = fromRoot(`${dir}/package.json`);
  return (
    existsSync(file) &&
    (JSON.parse(readFileSync(file, "utf8")).scripts?.test || dir === "apps/mobile-nitro")
  );
});
const mobileRequire = createRequire(fromRoot("apps/mobile/package.json"));
const linkingManifest = mobileRequire.resolve("expo-linking/package.json");
const linkingRequire = createRequire(linkingManifest);
const contracts = JSON.parse(readFileSync(fromRoot("packages/contracts/package.json"), "utf8"));
const contractsAlias = Object.fromEntries(
  Object.entries<{ import: string }>(contracts.exports).map(([key, target]) => [
    "@t3tools/contracts" + key.slice(1) + "$",
    fromRoot("packages/contracts/" + target.import),
  ]),
);
const cwd = relative(repo, process.cwd()).replaceAll("\\", "/");
const projects = (dirs.includes(cwd) ? [cwd] : dirs).flatMap((dir) => {
  const root = fromRoot(dir);
  const base = {
    root,
    name: dir,
    include,
    exclude: ignored,
    setupFiles: setup,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    resolve: { alias: { "~": fromRoot("apps/web/src"), ...contractsAlias } },
    env: { VP_REMOTE_CACHE: "off", VP_REMOTE_CACHE_URL: "", T3_CACHED_TEST_INCLUDE: "" },
  };
  if (dir === "apps/web")
    return [
      defineInlineProject({
        ...base,
        source: {
          define: {
            "import.meta.env.APP_VERSION": JSON.stringify(
              process.env.APP_VERSION?.trim() || webPackage.version,
            ),
          },
        },
        output: {
          bundleDependencies: [
            "heic-to",
            "pdfjs-dist",
            /^speech-rule-engine\//,
            /^@pierre\/diffs/,
            /^@fontsource/,
          ],
        },
        tools: {
          swc: { jsc: { transform: { react: { runtime: "automatic" } } } },
          rspack: {
            plugins: [
              {
                apply(compiler: Rspack.Compiler) {
                  for (const rule of compiler.options.module.rules) {
                    if (!rule || typeof rule !== "object" || !Array.isArray(rule.use)) continue;
                    if (
                      rule.use.some((entry) =>
                        (typeof entry === "string"
                          ? entry
                          : entry && typeof entry === "object"
                            ? entry.loader
                            : undefined
                        )
                          ?.replaceAll("\\", "/")
                          .endsWith("/wasmLoader.mjs"),
                      )
                    ) {
                      rule.resourceQuery = { not: [/^\?(?:inline|url)(?:&|$)/] };
                    }
                  }
                },
              },
            ],
            module: {
              rules: [
                { resourceQuery: /^\?inline$/, type: "asset/inline" },
                {
                  resourceQuery: /^\?worker$/,
                  use: fromRoot("apps/web/test-worker.cjs"),
                  type: "javascript/auto",
                },
                { resourceQuery: /^\?worker&url$/, type: "asset/resource" },
                { resourceQuery: /^\?raw$/, type: "asset/source" },
                { resourceQuery: /^\?url(?:&|$)/, type: "asset/resource" },
                {
                  test: /ghostty-(?:vt|write-pty)\.wasm$/,
                  resourceQuery: /^\?url(?:&|$)/,
                  type: "asset/inline",
                },
              ],
            },
          },
        },
        include: ["src/**/*.test.{ts,tsx}"],
        exclude: [...ignored, "src/**/*.browser.test.{ts,tsx}"],
        testTimeout: 15_000,
        hookTimeout: 15_000,
      }),
    ];
  if (dir === "apps/mobile" || dir === "apps/desktop") {
    const mobile = dir === "apps/mobile";
    const dom = mobile ? reactTests : ["src/preview/PickPreload.test.ts"];
    const options = {
      ...base,
      output: {
        module: false,
        bundleDependencies: mobile
          ? ["expo-glass-effect", "@expo/ui", "expo-modules-core", "expo-linking"]
          : ["@clerk/electron", "@clerk/electron-passkeys"],
        externals: [
          ({ context, request, getResolve }, callback) => {
            if (
              mobile &&
              getResolve &&
              context &&
              request &&
              !request.startsWith("effect/testing/") &&
              /^(?:effect(?:\/|$)|@effect\/|react(?:-dom)?(?:\/|$)|gt-react-native\/testing$)/.test(
                request,
              )
            ) {
              return getResolve()(context, request, (error, file) => {
                if (error || !file) return callback();
                callback(null, file, "commonjs");
              });
            }
            if (context && request?.endsWith(".xml"))
              return callback(null, "commonjs " + resolve(context, request));
            callback();
          },
        ],
      },
      tools: { swc: { jsc: { transform: { react: { runtime: "automatic" as const } } } } },
      resolve: {
        alias: mobile
          ? {
              ...contractsAlias,
              "gt-react-native$": "gt-react-native/testing",
              "expo-modules-core$": linkingRequire.resolve("expo-modules-core"),
              "expo-linking/build/createURL$": resolve(linkingManifest, "../build/createURL.js"),
            }
          : {},
      },
      ...(mobile ? {} : { testTimeout: 15_000, hookTimeout: 10_000 }),
    } satisfies RstestConfig;
    return [
      defineInlineProject({
        ...options,
        ...(mobile ? { setupFiles: [...setup, resolve(root, "test-runtime.mts")] } : {}),
        ...(!mobile ? { globalSetup: [resolve(root, "scripts/ensure-electron-runtime.mjs")] } : {}),
        include: mobile
          ? ["**/*.test.{ts,tsx,mjs}"]
          : [...include, "../../native/kde-snap-shot/src/*.test.ts"],
        exclude: [...ignored, ...dom],
      }),
      defineInlineProject({
        ...options,
        name: dir + "-dom",
        include: dom,
        testEnvironment: "jsdom",
        setupFiles: mobile
          ? [...setup.slice(1), resolve(root, "test-runtime.mts"), resolve(root, "test-dom.mts")]
          : setup.slice(1),
        ...(mobile
          ? {
              tools: {
                ...options.tools,
                rspack: {
                  module: {
                    rules: [
                      {
                        test: /\.tsx?$/,
                        exclude: /\.test\.tsx?$/,
                        include: resolve(root, "src"),
                        enforce: "pre",
                        use: resolve(root, "test-compiler.cjs"),
                      },
                    ],
                  },
                },
              },
            }
          : {}),
      }),
    ];
  }
  if (dir === "packages/provider-cursor") {
    const sdkTest = "src/server/adapter.test.ts";
    return [
      defineInlineProject({ ...base, exclude: [...ignored, sdkTest] }),
      defineInlineProject({
        ...base,
        name: dir + "-sdk",
        include: [sdkTest],
        setupFiles: [...setup, resolve(root, "src/server/cursorBackend.setup.ts")],
      }),
    ];
  }
  if (dir === "apps/server")
    return [
      defineInlineProject({
        ...base,
        testTimeout: 120_000,
        hookTimeout: 120_000,
        setupFiles: [
          ...setup,
          resolve(root, "src/testUtils/gitConfig.setup.ts"),
          resolve(root, "src/testUtils/managedServiceEnv.setup.ts"),
          resolve(root, "src/testUtils/rstestProcessProbe.setup.ts"),
        ],
      }),
    ];
  if (dir === "apps/mobile-nitro")
    return [
      defineInlineProject({
        ...base,
        output: { module: false },
        include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
        setupFiles: [],
        testTimeout: 5000,
        hookTimeout: 10000,
      }),
    ];
  if (dir === "packages/client-runtime")
    return [
      defineInlineProject({
        ...base,
        include: ["src/**/*.test.ts"],
        testTimeout: 5000,
        hookTimeout: 10000,
      }),
    ];
  return [defineInlineProject(base)];
});
// Vite Task tracks config discovery as cache input. Restrict each cached invocation
// to its named files while preserving which project supplies their environment.
const cachedFiles =
  process.env.T3_CACHED_TEST_INCLUDE === "1"
    ? process.argv
        .filter((file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file))
        .map((file) => resolve(file))
    : undefined;
const selectedProjects = cachedFiles
  ? projects.flatMap((project) => {
      const exclude = Array.isArray(project.exclude) ? project.exclude : project.exclude?.patterns;
      const files = cachedFiles
        .map((file) => relative(project.root!, file).replaceAll("\\", "/"))
        .filter(
          (file) =>
            project.include?.some((pattern) => matchesGlob(file, pattern)) &&
            !exclude?.some((pattern) => matchesGlob(file, pattern)),
        );
      return files.length
        ? [{ ...project, include: files.map((file) => file.replace(/[\\*?[\]{}()!+@|]/g, "\\$&")) }]
        : [];
    })
  : projects;

export default defineConfig({
  root: process.cwd(),
  ...(!dirs.includes(cwd) || cwd === "apps/server" ? { pool: { maxWorkers: 1 } } : {}),
  projects: selectedProjects,
});
