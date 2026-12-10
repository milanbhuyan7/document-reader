import express from "express";
import next from "next";
import { createApi } from "./api";
import type { AI } from "./ai";

export async function startWeb(ai: AI, port: number, dev: boolean) {
  const app = next({ dev, hostname: "0.0.0.0", port });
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
  return server.listen(port, "0.0.0.0", () => console.log(`ViralLens listening on port ${port}`));
}
