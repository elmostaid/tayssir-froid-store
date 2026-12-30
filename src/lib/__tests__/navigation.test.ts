import { describe, expect, test } from "vitest";
import { buildNavItems, WASHING_CATEGORY_SLUGS, WASHING_NAV_ITEM } from "@/lib/navigation";
import { WASHING_TABS } from "@/app/(storefront)/washing-machines/page";
import type { Category } from "@/lib/types";

const cat = (id: number, slug: string, name_ar: string): Category => ({
  id,
  slug,
  name_ar,
  name_fr: null,
  description_ar: null,
  parent_id: null,
  sort_order: id,
});

const CATEGORIES: Category[] = [
  cat(1, "fridge-parts", "قطع غيار الثلاجات"),
  cat(2, "standard-washing-machine-parts", "قطع غيار مكينة الصابون العادية"),
  cat(3, "semi-automatic-washing-machine-parts", "قطع غيار مكينة الصابون نصف أوتوماتيك"),
  cat(4, "gas-water-heater-parts", "قطع غيار الشوفو بالغاز"),
  cat(5, "automatic-washing-machine-parts", "قطع غيار مكينة الصابون أوتوماتيك"),
  cat(6, "cocotte-parts", "قطع غيار الكوكوط"),
];

describe("القائمة الرئيسية: رابط واحد لمكينة الصابون", () => {
  test("التصنيفات الثلاثة تُعوَّض برابط واحد «مكينة الصابون (عادية/اتومتيك/نصف اتومتيك)» نحو /washing-machines، في موضع أولها", () => {
    expect(buildNavItems(CATEGORIES)).toEqual([
      { key: "category-1", href: "/category/fridge-parts", label: "قطع غيار الثلاجات" },
      { key: "washing-machines", href: "/washing-machines", label: "مكينة الصابون (عادية/اتومتيك/نصف اتومتيك)" },
      { key: "category-4", href: "/category/gas-water-heater-parts", label: "قطع غيار الشوفو بالغاز" },
      { key: "category-6", href: "/category/cocotte-parts", label: "قطع غيار الكوكوط" },
    ]);
  });

  test("باقي التصنيفات تبقى كما هي، بنفس الترتيب والأسماء والروابط", () => {
    const others = CATEGORIES.filter((c) => !WASHING_CATEGORY_SLUGS.includes(c.slug));
    const items = buildNavItems(CATEGORIES).filter((i) => i.key !== WASHING_NAV_ITEM.key);
    expect(items.map((i) => [i.href, i.label])).toEqual(others.map((c) => [`/category/${c.slug}`, c.name_ar]));
  });

  test("الرابط يظهر مرة واحدة فقط، حتى لو نُشر تصنيف واحد من الثلاثة", () => {
    expect(buildNavItems(CATEGORIES).filter((i) => i.href === "/washing-machines")).toHaveLength(1);
    const onlyOne = buildNavItems([CATEGORIES[0], CATEGORIES[4]]);
    expect(onlyOne.map((i) => i.href)).toEqual(["/category/fridge-parts", "/washing-machines"]);
  });

  test("لا تصنيف منشور لمكينة الصابون ← لا رابط (لا صفحة فارغة)", () => {
    expect(buildNavItems([CATEGORIES[0], CATEGORIES[3]]).map((i) => i.href)).toEqual([
      "/category/fridge-parts",
      "/category/gas-water-heater-parts",
    ]);
    expect(buildNavItems([])).toEqual([]);
  });

  test("نفس تصنيفات صفحة /washing-machines بالضبط", () => {
    expect([...WASHING_CATEGORY_SLUGS].sort()).toEqual(WASHING_TABS.map((t) => t.categorySlug).sort());
  });
});
