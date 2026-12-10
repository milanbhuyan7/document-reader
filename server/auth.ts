import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Request, Response, Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { HttpError } from "./errors";
import { createSession, createUser, deleteSession, userByEmail, userBySession } from "./store";

const derive = promisify(scrypt);
const sessionLength = 7 * 86400_000;
const cookieName = process.env.SECURE_COOKIES === "1" ? "__Host-virallens" : "virallens";
const cookieOptions = { httpOnly: true, sameSite: "lax" as const, path: "/", secure: process.env.SECURE_COOKIES === "1" };

function tokenDigest(request: Request) {
  const token = request.headers.cookie?.split(";").map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? digest(token) : undefined;
}

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function login(request: Request, response: Response, user: { id: string; email: string }) {
  const previous = tokenDigest(request);
  if (previous) deleteSession(previous);
  const token = randomBytes(32).toString("hex");
  createSession(digest(token), user.id, Date.now() + sessionLength);
  response.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionLength });
  response.json({ email: user.email });
}

export function requireUser(request: Request) {
  const token = tokenDigest(request);
  const user = token && userBySession(token);
  if (!user) throw new HttpError(401, "Sign in to continue.");
  const expected = request.get("X-Workspace-Account");
  if (expected && expected !== user.email) {
    throw new HttpError(401, "The signed-in account changed. Reload the workspace.");
  }
  return user;
}

export function authRoutes(router: Router) {
  const limit = rateLimit({
    windowMs: 15 * 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false,
    message: { error: "Too many sign-in attempts. Try again in a few minutes." },
  });
  const credentials = z.object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(10).max(128),
  });
  router.post("/auth/signup", limit, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const salt = randomBytes(16).toString("hex");
    const hash = (await derive(password, salt, 64) as Buffer).toString("hex");
    const id = randomUUID();
    if (!createUser(id, email, salt + ":" + hash)) throw new HttpError(409, "An account already uses this email.");
    login(req, res, { id, email });
  });
  router.post("/auth/login", limit, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const user = userByEmail(email);
    const [salt, hash] = (user?.password ?? "00000000000000000000000000000000:" + "0".repeat(128)).split(":");
    const result = await derive(password, salt, 64) as Buffer;
    if (!timingSafeEqual(result, Buffer.from(hash, "hex")) || !user) {
      throw new HttpError(401, "Email or password is incorrect.");
    }
    login(req, res, user);
  });
  router.get("/auth/session", (req, res) => res.json({ email: requireUser(req).email }));
  router.post("/auth/logout", (req, res) => {
    const token = tokenDigest(req);
    if (token) deleteSession(token);
    res.clearCookie(cookieName, cookieOptions).sendStatus(204);
  });
}
