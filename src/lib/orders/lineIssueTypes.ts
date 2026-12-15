/**
 * أنواع تشخيص سطور الطلب — بلا أي استيراد لقاعدة البيانات، فتُستعمل بأمان
 * في مكوّنات المتصفح. التشخيص نفسه في lineIssues.ts.
 */

export type LineIssueReason =
  /** المعرّف لا يقابل أي منتج (حُذف، أو معرّف خاطئ في مسودة قديمة). */
  | "deleted"
  /** المنتج «مسودة»: غير منشور. */
  | "draft"
  /** المنتج «مؤرشف». */
  | "archived"
  /** تصنيف المنتج معطَّل، فالمنتج مخفي معه. */
  | "category_inactive"
  /** النوع (variant) غير موجود أو معطَّل أو لا يخصّ هذا المنتج. */
  | "variant_missing"
  /** مجموع الكمية المطلوبة يتجاوز المخزون المتوفر. */
  | "insufficient_stock"
  /** الكمية ليست عدداً صحيحاً موجباً. */
  | "invalid_quantity";

export type LineIssue = {
  productId: number;
  variantId: number | null;
  reason: LineIssueReason;
  /** null حين لا يوجد المنتج أصلاً. */
  sku: string | null;
  name: string | null;
  /** storage_path لأول صورة؛ الرابط يُحلّ في الإجراء. */
  imagePath: string | null;
  imageUrl?: string | null;
  quantity: number;
  /** المخزون المتوفر (لسبب insufficient_stock). */
  available: number | null;
  /** رسالة كاملة بالعربية: المنتج + السبب + ما يمكن فعله. */
  message: string;
};

export const LINE_ISSUE_LABELS: Record<LineIssueReason, string> = {
  deleted: "منتج محذوف أو معرّف غير صحيح",
  draft: "منتج غير منشور (مسودة)",
  archived: "منتج مؤرشف",
  category_inactive: "تصنيفه معطَّل",
  variant_missing: "النوع المختار غير متوفر",
  insufficient_stock: "المخزون غير كافٍ",
  invalid_quantity: "كمية غير صالحة",
};

/** ملخّص واحد يُعرض فوق القائمة: عدد المنتجات وأوّلها. */
export function lineIssuesSummary(issues: LineIssue[]): string {
  if (issues.length === 1) return issues[0].message;
  return `${issues.length} منتجات تمنع حفظ الطلب — كلها معلَّمة بالأحمر أدناه، مع سبب كل واحد.`;
}
