import express from "express";
import { AppDatabase } from "./db.js";
import { Hub } from "./hub.js";
import { requireCsrfHeader } from "./auth.js";
import { registerRoutes } from "./routes.js";

export function createApp(options: { database?: AppDatabase } = {}) {
  const app = express();
  const database = options.database ?? new AppDatabase();
  const hub = new Hub(database);
  const production = process.env.NODE_ENV === "production";

  app.disable("x-powered-by");
  if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
    if (production && !req.path.startsWith("/api/")) {
      res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; worker-src 'self' blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'");
    }
    next();
  });
  app.use(express.json({ limit: "10mb" }));
  app.use("/api", requireCsrfHeader);
  registerRoutes(app, database, hub);
  app.use("/api", (_req, res) => { res.status(404).json({ error: { code: "NOT_FOUND", message: "المسار غير موجود." } }); });
  // معالج أخطاء عام (JSON فاسد، حجم زائد…) دون تسريب تفاصيل
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : 500;
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: { code: status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST", message: status === 413 ? "الطلب أكبر من الحد المسموح." : "طلب غير صالح." } });
  });
  return { app, database, hub };
}
