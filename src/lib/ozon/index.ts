import { createHttpOzonClient, type OzonClient } from "@/lib/ozon/client";
import { ozonCredentials, ozonMode, type OzonMode } from "@/lib/ozon/config";
import { createMockOzonClient } from "@/lib/ozon/mockClient";

/** العميل حسب OZON_MODE. null = الربط مطفأ (أو readonly/live بلا مفاتيح). */
export function getOzonClient(mode: OzonMode = ozonMode()): OzonClient | null {
  if (mode === "off") return null;
  if (mode === "mock") return createMockOzonClient();
  const credentials = ozonCredentials();
  return credentials ? createHttpOzonClient(credentials, mode) : null;
}
