import config from "../../rstest.config.ts";

export default {
  ...config,
  reporters: [["json", { outputPath: process.env.BENCH_OUTPUT }]],
};
