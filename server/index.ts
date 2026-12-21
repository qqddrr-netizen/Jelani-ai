import path from "node:path";
import express from "express";
import { createApp } from "./app.js";
import { ownerConfigured } from "./auth.js";
import { appSecret } from "./crypto.js";
import { seedMemories } from "./seed.js";

const port = Number(process.env.PORT ?? 3000);
const { app, database } = createApp();
const seeded = seedMemories(database, process.env.MEMORY_SEED);
if (seeded) console.log(`تم تحميل ${seeded} عنصر من MEMORY_SEED`);

if (process.env.NODE_ENV === "production") {
  const publicDir = path.resolve(process.cwd(), "dist/public");
  app.use(express.static(publicDir, { index: false }));
  app.use((req, res, next) => {
    if (req.path.startsWith("/api/")) { next(); return; }
    res.sendFile(path.join(publicDir, "index.html"));
  });
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({ server: { middlewareMode: true }, appType: "spa" });
  app.use(vite.middlewares);
}

if (!ownerConfigured()) console.warn("[تنبيه] OWNER_PASSWORD_HASH غير مضبوط: لن يستطيع أحد تسجيل الدخول. شغّل: pnpm hash-password");
if (!appSecret()) console.warn("[تنبيه] APP_SECRET غير مضبوط (32 حرفًا+): الجلسات مؤقتة ولا يمكن حفظ مفاتيح المزودين من الواجهة.");

app.listen(port, "0.0.0.0", () => console.log(`JILANI HUB listening on ${port}`));
