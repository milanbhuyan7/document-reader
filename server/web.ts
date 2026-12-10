import express from "express";
import next from "next";
import { createApi } from "./api";
import type { AI } from "./ai";
import { initializeStore } from "./store";

export async function startWeb(ai: AI, port: number, dev: boolean, host = "0.0.0.0") {
  await initializeStore();
  const app = next({ dev, hostname: host, port });
  await app.prepare();
  const handle = app.getRequestHandler();
  const server = express();
  server.disable("x-powered-by");
  if (process.env.TRUST_PROXY_HOPS) server.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS));
  server.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY", "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    });
    next();
  });
  server.use("/api", createApi(ai));
  server.use((req, res) => handle(req, res));
  return server.listen(port, host, () => console.log(`ViralLens listening on port ${port}`));
}
