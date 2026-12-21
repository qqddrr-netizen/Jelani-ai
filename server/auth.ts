import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const COOKIE = "jilani_owner";
const TTL_MS = 12 * 60 * 60 * 1000;
const bootSecret = crypto.randomBytes(32).toString("hex");

/** سر توقيع الجلسة: APP_SECRET إن وُجد (تبقى الجلسات بعد إعادة التشغيل) وإلا سر مؤقت. */
function signingSecret(): string {
  const configured = (process.env.APP_SECRET ?? "").trim();
  return configured.length >= 32 ? configured : bootSecret;
}

function sign(payload: string): string {
  return crypto.createHmac("sha256", signingSecret()).update(payload).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function verifyScrypt(password: string, encoded: string): boolean {
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, nText, rText, pText, salt, expectedHex] = parts;
  const N = Number(nText), r = Number(rText), p = Number(pText);
  if (![N, r, p].every(Number.isInteger) || !/^[0-9a-f]+$/i.test(salt) || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
  try {
    const actual = crypto.scryptSync(password, Buffer.from(salt, "hex"), expectedHex.length / 2, { N, r, p });
    const expected = Buffer.from(expectedHex, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function verifyPlain(password: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(password, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

export function ownerConfigured(): boolean {
  return Boolean((process.env.OWNER_PASSWORD_HASH ?? "").trim() || (process.env.OWNER_PASSWORD ?? "").trim());
}

function passwordValid(password: string): boolean {
  const hash = (process.env.OWNER_PASSWORD_HASH ?? "").trim();
  if (hash) return verifyScrypt(password, hash);
  const plain = (process.env.OWNER_PASSWORD ?? "").trim();
  return plain ? verifyPlain(password, plain) : false;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    try { out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}

function cookieAttributes(maxAgeSeconds: number): string {
  const secure = process.env.PUBLIC_HTTPS === "true";
  return ["Path=/", "HttpOnly", "SameSite=Lax", ...(secure ? ["Secure"] : []), `Max-Age=${maxAgeSeconds}`].join("; ");
}

export function isAuthenticated(req: Request): boolean {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return false;
  const [expires, nonce, signature] = token.split(".");
  if (!expires || !nonce || !signature) return false;
  if (!safeEqual(signature, sign(`${expires}.${nonce}`))) return false;
  return Number(expires) > Date.now();
}

function issueSession(res: Response): void {
  const expires = Date.now() + TTL_MS;
  const nonce = crypto.randomBytes(12).toString("base64url");
  const payload = `${expires}.${nonce}`;
  res.setHeader("Set-Cookie", `${COOKIE}=${encodeURIComponent(`${payload}.${sign(payload)}`)}; ${cookieAttributes(Math.floor(TTL_MS / 1000))}`);
}

export function clearSession(res: Response): void {
  res.setHeader("Set-Cookie", `${COOKIE}=; ${cookieAttributes(0)}`);
}

// ---- تحديد محاولات الدخول (لكل IP + حد عام)
const attempts = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 10 * 60 * 1000;
const PER_IP = 6;
const GLOBAL = 40;

function bump(key: string, now: number): { count: number; resetAt: number } {
  const current = attempts.get(key);
  const record = current && current.resetAt > now ? current : { count: 0, resetAt: now + WINDOW_MS };
  record.count += 1;
  attempts.set(key, record);
  return record;
}

export function resetLoginLimits(): void { attempts.clear(); }

export function login(req: Request, res: Response): { ok: true } | { ok: false; status: number; code: string; message: string } {
  if (!ownerConfigured()) return { ok: false, status: 503, code: "OWNER_NOT_CONFIGURED", message: "لم تُضبط كلمة مرور المالك على الخادم (OWNER_PASSWORD_HASH)." };
  const now = Date.now();
  const ip = bump(`ip:${req.ip ?? "unknown"}`, now);
  const global = bump("global", now);
  if (ip.count > PER_IP || global.count > GLOBAL) {
    res.setHeader("Retry-After", String(Math.ceil((Math.max(ip.resetAt, global.resetAt) - now) / 1000)));
    return { ok: false, status: 429, code: "LOGIN_RATE_LIMITED", message: "محاولات دخول كثيرة. حاول لاحقًا." };
  }
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!password || !passwordValid(password)) return { ok: false, status: 401, code: "LOGIN_INVALID", message: "كلمة المرور غير صحيحة." };
  attempts.delete(`ip:${req.ip ?? "unknown"}`);
  issueSession(res);
  return { ok: true };
}

export function requireOwner(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthenticated(req)) {
    res.status(401).json({ error: { code: "AUTH_REQUIRED", message: "يجب تسجيل الدخول." } });
    return;
  }
  next();
}

/** حماية CSRF: أي طلب يغيّر الحالة يجب أن يحمل هذا الهيدر (لا يمكن إرساله عبر نماذج HTML عابرة للمواقع). */
export function requireCsrfHeader(req: Request, res: Response, next: NextFunction): void {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) { next(); return; }
  if (req.get("x-requested-with") !== "jilani") {
    res.status(403).json({ error: { code: "CSRF_BLOCKED", message: "طلب غير مسموح." } });
    return;
  }
  next();
}

export function createRateLimiter(options: { name: string; maxRequests: number; windowMs: number }) {
  const counters = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = `${options.name}:${req.ip ?? "unknown"}`;
    const current = counters.get(key);
    const record = current && current.resetAt > now ? current : { count: 0, resetAt: now + options.windowMs };
    record.count += 1;
    counters.set(key, record);
    if (counters.size > 2000) for (const [k, v] of counters) if (v.resetAt <= now) counters.delete(k);
    if (record.count > options.maxRequests) {
      res.setHeader("Retry-After", String(Math.ceil((record.resetAt - now) / 1000)));
      res.status(429).json({ error: { code: "RATE_LIMITED", message: "طلبات كثيرة مؤقتًا. انتظر قليلًا." } });
      return;
    }
    next();
  };
}
