import { Store } from "@latent/store";
import { buildServer, installShutdownHandlers } from "../../src/index.js";

/**
 * `#169` AC4 needs a request that is still running when the signal arrives, and
 * the shipped entry has no slow route to hold one open. This process is the
 * shipped entry plus one route and the same `installShutdownHandlers` call, so the
 * test exercises the real handler rather than a copy of it.
 */
const store = new Store(":memory:");
const app = buildServer({ auth: "off", store });
app.get("/__slow", async () => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { ok: true, marks: ["one", "two", "three"] };
});
installShutdownHandlers(app, store);
await app.listen({ port: 0, host: "127.0.0.1" });
console.log(`listening ${String(app.server.address() && typeof app.server.address() === "object" ? (app.server.address() as { port: number }).port : 0)}`);
