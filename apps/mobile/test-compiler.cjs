const { transformAsync } = require("@babel/core");
const config = require("./babel.config.js")({ cache() {} });

module.exports = function (code) {
  const callback = this.async();
  const platform = process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios";
  transformAsync(code, {
    ...config,
    presets: config.presets.map(([name, options]) => [
      require.resolve(name),
      { ...options, enableBabelRuntime: false },
    ]),
    filename: this.resourcePath,
    babelrc: false,
    configFile: false,
    sourceMaps: true,
    caller: {
      name: "metro",
      bundler: "metro",
      platform,
      isDev: false,
      isServer: false,
      isNodeModule: false,
      supportsStaticESM: true,
      supportsReactCompiler: true,
    },
  }).then((result) => callback(null, result.code, result.map), callback);
};
