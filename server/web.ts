import next from "next";
import type { AI } from "./ai";
import { createExpressApp } from "./express-app";
import { initializeStore } from "./store";

export async function startWeb(ai: AI, port: number, dev: boolean, host = "0.0.0.0") {
  await initializeStore();
  const app = next({ dev, hostname: host, port });
  await app.prepare();
  const handle = app.getRequestHandler();
  const server = createExpressApp(ai);
  server.use((req, res) => handle(req, res));
  return server.listen(port, host, () => console.log(`ViralLens listening on port ${port}`));
}
