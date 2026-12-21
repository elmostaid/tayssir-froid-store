/**
 * رقم التتبع الذي **نختاره نحن** لكل كرطونة (توثيق OzonExpress: حقل
 * «tracking-number (optionnel) — Numéro de suivi personnalisé»).
 *
 * هو أساس منع التكرار: نعرفه قبل النداء، فإن ضاع الجواب نسأل OzonExpress
 * عنه بـparcel-info بدل إرسال الطرد مرة ثانية. ثابت لنفس (الطلبية، الجيل،
 * الكرطونة)، ولا يُعاد استعماله أبداً (فهرس فريد في القاعدة).
 *
 * الصيغة: TF + أرقام رقم الطلبية + G<الجيل> + C<الكرطونة>
 *   TF-2026-0629، الجيل 1، الكرطونة 2 ← TF20260629G1C2
 */
export function ourTrackingNumber(orderNumber: string, generation: number, seq: number): string {
  const digits = orderNumber.replace(/\D/g, "");
  if (digits.length < 4) throw new Error(`رقم طلبية غير متوقَّع: ${orderNumber}`);
  const code = `TF${digits}G${generation}C${seq}`;
  if (!/^[A-Z0-9]{6,40}$/.test(code)) throw new Error(`رقم تتبع غير صالح: ${code}`);
  return code;
}
