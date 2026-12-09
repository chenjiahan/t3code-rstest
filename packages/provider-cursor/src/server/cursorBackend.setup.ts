// @effect-diagnostics nodeBuiltinImport:off -- The external Cursor SDK reads its loopback URL at module initialization.
import { createServer } from "node:net";

const server = createServer();
await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
const address = server.address();
await new Promise<void>((done) => server.close(() => done()));
if (!address || typeof address === "string") throw new Error("Expected a loopback TCP address");
process.env.CURSOR_BACKEND_URL = `http://127.0.0.1:${address.port}`;
