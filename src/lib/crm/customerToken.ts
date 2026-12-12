import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac } from "crypto";
import { isPhoneKey } from "@/lib/crm/phoneKey";

/**
 * رابط ملف الزبون بلا رقم هاتف.
 *
 * `/admin/customers/0612345678` كان سيضع الرقم في سجل المتصفح وفي سجلات
 * Vercel وفي أي لقطة شاشة. الرمز هنا تشفير AES-256-GCM لمفتاح الزبون،
 * بمتجه تهيئة مشتق منه (HMAC) — فالرمز ثابت لنفس الزبون (الرابط المحفوظ
 * يبقى صالحاً) ولا يُقرأ الرقم منه بدون سرّ الخادم، ولا يُزوَّر رمز صالح.
 *
 * السرّ: SUPABASE_SERVICE_ROLE_KEY (أو DATABASE_URL احتياطاً) — موجودان في
 * الخادم وحده ولا يصلان للمتصفح. تغيير السرّ يُبطل الروابط القديمة فقط.
 */

const LABEL = "tayssir-crm-customer-link-v1";

function keyMaterial(): { enc: Buffer; iv: Buffer } {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.DATABASE_URL;
  if (!secret) throw new Error("customerToken: لا يوجد سرّ خادم لتوليد روابط الزبائن");
  const base = createHash("sha256").update(`${LABEL}:${secret}`).digest();
  return {
    enc: createHmac("sha256", base).update("enc").digest(),
    iv: createHmac("sha256", base).update("iv").digest(),
  };
}

export function customerToken(phoneKey: string): string {
  if (!isPhoneKey(phoneKey)) throw new Error("customerToken: مفتاح زبون غير صالح");
  const { enc, iv } = keyMaterial();
  const nonce = createHmac("sha256", iv).update(phoneKey).digest().subarray(0, 12);
  const cipher = createCipheriv("aes-256-gcm", enc, nonce);
  const body = Buffer.concat([cipher.update(phoneKey, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64url");
}

/** null لأي رمز مُعدَّل أو منتهٍ أو مزوّر — لا استثناء. */
export function phoneKeyFromToken(token: string | null | undefined): string | null {
  if (!token || token.length > 80) return null;
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 12 + 10 + 16) return null;
    const { enc } = keyMaterial();
    const decipher = createDecipheriv("aes-256-gcm", enc, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const key = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString("utf8");
    return isPhoneKey(key) ? key : null;
  } catch {
    return null;
  }
}
