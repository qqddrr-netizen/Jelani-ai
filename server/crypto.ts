import crypto from "node:crypto";

/** تشفير AES-256-GCM لمفاتيح المزودين المحفوظة من الواجهة. المفتاح الرئيسي من APP_SECRET. */
function deriveKey(secret: string): Buffer {
  return crypto.createHash("sha256").update(`jilani-hub:v1:${secret}`).digest();
}

export function encryptSecret(plain: string, secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(secret), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), body.toString("base64")].join(":");
}

export function decryptSecret(payload: string, secret: string): string | null {
  try {
    const [version, iv, tag, body] = payload.split(":");
    if (version !== "v1" || !iv || !tag || !body) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(secret), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function appSecret(): string {
  const value = (process.env.APP_SECRET ?? "").trim();
  return value.length >= 32 ? value : "";
}
