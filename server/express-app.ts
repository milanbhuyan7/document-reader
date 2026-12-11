import express from "express";
import { createApi } from "./api";
import { configuredAI, type AI } from "./ai";

export function createExpressApp(ai: AI = configuredAI()) {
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
  return server;
}
