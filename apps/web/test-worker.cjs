// Vite's ?worker import exposes a constructor and defers execution to the worker.
module.exports.pitch = function () {
  const entry = JSON.stringify(this.resourcePath);
  return `export default class WorkerWrapper {
    constructor(options) { return new Worker(new URL(${entry}, import.meta.url), options); }
  }`;
};
