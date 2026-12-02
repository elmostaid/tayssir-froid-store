import { FALLBACK_SETTINGS, getSettings } from "@/lib/queries/settings";
import { safeQuery } from "@/lib/safeQuery";
import { storeContactFromSettings, type StoreContact } from "@/lib/pdf/docParts";

/** معلومات الاتصال الحالية ديال الموقع (جدول settings)، مع نفس الاحتياط ديال الموقع. */
export async function getStoreContact(): Promise<StoreContact> {
  const settings = await safeQuery(() => getSettings(), FALLBACK_SETTINGS, "pdf.getStoreContact");
  return storeContactFromSettings(settings.whatsappNumber);
}
