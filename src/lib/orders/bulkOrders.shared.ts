// تعريفات الإدارة الجماعية للطلبيات — بلا أي استيراد لـ@/lib/db، فتُستعمل
// من مكوّنات العميل والخادم معاً.
import type { CancellationReason } from "@/lib/orders/orderStatus";

export const BULK_ACTIONS = ["cancel", "archive", "cancel_archive", "unarchive"] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export const BULK_ACTION_LABELS: Record<BulkAction, string> = {
  cancel: "إلغاء المحددة",
  archive: "أرشفة المحددة",
  cancel_archive: "إلغاء وأرشفة المحددة",
  unarchive: "إخراج من الأرشيف",
};

/** أقصى عدد طلبيات في نداء واحد للخادم — الواجهة تقسّم التحديد الأكبر دفعات. */
export const BULK_CHUNK_SIZE = 25;
/** أقصى عدد طلبيات في عملية واحدة من الواجهة. */
export const BULK_MAX_SELECTION = 500;

export type BulkSkipReason =
  | "not_found"
  | "confirmed"
  | "previously_confirmed"
  | "returned"
  | "already_cancelled"
  | "already_archived"
  | "not_cancelled"
  | "not_archived"
  | "carrier_linked";

export const BULK_SKIP_LABELS: Record<BulkSkipReason, string> = {
  not_found: "غير موجودة",
  confirmed: "مؤكدة أو قيد التجهيز أو مرسلة أو مسلّمة — محمية",
  previously_confirmed: "سبق تأكيدها — محمية",
  returned: "راجعة — مرتبطة بالتوصيل والتسويات",
  already_cancelled: "ملغاة مسبقاً",
  already_archived: "مؤرشفة مسبقاً",
  not_cancelled: "غير ملغاة — لا تُؤرشف إلا الملغاة",
  not_archived: "ليست في الأرشيف",
  carrier_linked: "مرتبطة بفاتورة أو تسوية التوصيل — محمية",
};

export type BulkOrderOutcome =
  | { orderId: number; orderNumber: string | null; result: "done"; did: "cancelled" | "archived" | "cancelled_archived" | "unarchived" }
  | { orderId: number; orderNumber: string | null; result: "skipped"; reason: BulkSkipReason }
  | { orderId: number; orderNumber: string | null; result: "failed"; error: string };

export type BulkPreview = {
  total: number;
  eligible: number;
  skipped: { reason: BulkSkipReason; count: number }[];
};

export type BulkRunResult =
  | { ok: true; outcomes: BulkOrderOutcome[]; replayed: boolean }
  | { ok: false; error: string };

export type BulkRequest = {
  action: BulkAction;
  orderIds: number[];
  requestKey: string;
  reason?: CancellationReason | null;
  note?: string | null;
};

/** فلتر «غير مؤكدة منذ…» — مدّة بالساعات. الفلترة للمراجعة فقط، لا إلغاء تلقائي. */
export const UNCONFIRMED_AGE_OPTIONS = [
  { value: "24h", label: "أكثر من 24 ساعة", hours: 24 },
  { value: "48h", label: "أكثر من 48 ساعة", hours: 48 },
  { value: "3d", label: "أكثر من 3 أيام", hours: 72 },
  { value: "7d", label: "أكثر من 7 أيام", hours: 168 },
  { value: "15d", label: "أكثر من 15 يوماً", hours: 360 },
  { value: "30d", label: "أكثر من 30 يوماً", hours: 720 },
] as const;

export function ageHours(value: string | undefined): number | undefined {
  return UNCONFIRMED_AGE_OPTIONS.find((o) => o.value === value)?.hours;
}
