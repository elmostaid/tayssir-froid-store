import type { Category } from "@/lib/types";

/**
 * روابط القائمة الرئيسية (الهاتف والحاسوب) انطلاقاً من التصنيفات المنشورة.
 *
 * عرضٌ فقط: التصنيفات الثلاثة لمكينة الصابون تبقى كما هي في قاعدة البيانات
 * ولوحة الإدارة، بمنتجاتها وروابطها القديمة (/category/...). في القائمة
 * تُعوَّض برابط واحد «مكينة الصابون (عادية/اتومتيك/نصف اتومتيك)» نحو الصفحة الموجودة /washing-machines،
 * في موضع أول واحد منها. إذا لم يكن أيٌّ منها منشوراً، لا يظهر الرابط.
 */

export type NavItem = { key: string; href: string; label: string };

/** نفس تصنيفات صفحة /washing-machines (WASHING_TABS) — اختبار يحرس التطابق. */
export const WASHING_CATEGORY_SLUGS: readonly string[] = [
  "automatic-washing-machine-parts",
  "semi-automatic-washing-machine-parts",
  "standard-washing-machine-parts",
];

export const WASHING_NAV_ITEM: NavItem = {
  key: "washing-machines",
  href: "/washing-machines",
  label: "مكينة الصابون (عادية/اتومتيك/نصف اتومتيك)",
};

export function buildNavItems(categories: Category[]): NavItem[] {
  const items: NavItem[] = [];
  let washingAdded = false;
  for (const category of categories) {
    if (WASHING_CATEGORY_SLUGS.includes(category.slug)) {
      if (!washingAdded) {
        items.push(WASHING_NAV_ITEM);
        washingAdded = true;
      }
      continue;
    }
    items.push({ key: `category-${category.id}`, href: `/category/${category.slug}`, label: category.name_ar });
  }
  return items;
}

/**
 * روابط مربع «كتقلّب على شي حاجة أخرى؟»: نفس روابط القائمة الرئيسية، ناقص
 * التصنيف الذي يوجد فيه الزائر (`currentSlugs`). أي نوع من مكينة الصابون
 * يُخفي الرابط الموحّد كله، لأن الأنواع الثلاثة وجهة واحدة في القائمة.
 */
export function buildOtherNavItems(
  categories: Category[],
  currentSlugs: readonly string[] = []
): NavItem[] {
  const onWashing = currentSlugs.some((slug) => WASHING_CATEGORY_SLUGS.includes(slug));
  return buildNavItems(
    categories.filter(
      (category) =>
        !currentSlugs.includes(category.slug) &&
        !(onWashing && WASHING_CATEGORY_SLUGS.includes(category.slug))
    )
  );
}
