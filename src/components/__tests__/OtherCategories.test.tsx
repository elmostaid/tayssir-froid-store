import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { buildNavItems, buildOtherNavItems, WASHING_NAV_ITEM } from "@/lib/navigation";
import type { Category } from "@/lib/types";

const published = vi.hoisted(() => ({ current: [] as Category[] }));
vi.mock("@/lib/queries/catalog", () => ({
  getFilteredCategories: async () => published.current,
}));

import { OtherCategories } from "@/components/OtherCategories";

const cat = (id: number, slug: string, name_ar: string): Category => ({
  id, slug, name_ar, name_fr: null, description_ar: null, parent_id: null, sort_order: id,
});

// نفس تصنيفات الموقع الرسمي المنشورة وأسماؤها (شوفو الكهرباء مخفي فلا يصل).
const LIVE = [
  cat(1, "standard-washing-machine-parts", "بياس مكينة الصابون العادية"),
  cat(2, "semi-automatic-washing-machine-parts", "بياس مكينة الصابون سومي اتومتيك"),
  cat(3, "automatic-washing-machine-parts", "بياس مكينة الصابون اوتومتيك"),
  cat(4, "refrigerator-spare-parts", "بياس ثلاجة"),
  cat(5, "blender-parts", "بياس العصارة"),
  cat(6, "gas-water-heater-parts", "بياس شوفو الغاز والكهرباء"),
  cat(7, "split-ac-parts", "بياس كليمة سبليت"),
];

const show = async (props: Parameters<typeof OtherCategories>[0] = {}) => {
  render(await OtherCategories(props));
  return screen.getAllByRole("link").map((a) => [a.getAttribute("href"), a.textContent]);
};

beforeEach(() => { published.current = LIVE; });
afterEach(cleanup);

describe("buildOtherNavItems", () => {
  test("بلا تصنيف حالي: نفس روابط القائمة الرئيسية بالضبط", () => {
    expect(buildOtherNavItems(LIVE)).toEqual(buildNavItems(LIVE));
  });

  test("التصنيف الحالي وحده يُستثنى", () => {
    expect(buildOtherNavItems(LIVE, ["blender-parts"])).toEqual(
      buildNavItems(LIVE).filter((item) => item.href !== "/category/blender-parts")
    );
  });

  test.each(["standard", "semi-automatic", "automatic"])(
    "داخل نوع %s من مكينة الصابون: الرابط الموحّد كله يختفي",
    (type) => {
      const items = buildOtherNavItems(LIVE, [`${type}-washing-machine-parts`]);
      expect(items).toEqual(buildNavItems(LIVE).filter((item) => item.key !== WASHING_NAV_ITEM.key));
    }
  );
});

describe("مربع «كتقلّب على شي حاجة أخرى؟»", () => {
  test("النص والعنوان وزر «كل التصنيفات»، ومكينة الصابون رابط واحد", async () => {
    const links = await show({ currentSlugs: ["refrigerator-spare-parts"] });
    expect(screen.getByRole("heading").textContent).toBe("كتقلّب على شي حاجة أخرى؟");
    screen.getByText("تقدر تجمع البياس من مختلف التصنيفات فسلة وحدة وتكمل طلبية وحدة.");
    expect(links).toEqual([
      ["/washing-machines", "مكينة الصابون (عادية/اتومتيك/نصف اتومتيك)"],
      ["/category/blender-parts", "بياس العصارة"],
      ["/category/gas-water-heater-parts", "بياس شوفو الغاز والكهرباء"],
      ["/category/split-ac-parts", "بياس كليمة سبليت"],
      ["/", "كل التصنيفات"],
    ]);
  });

  test("تصنيف جديد يظهر تلقائياً، والذي أُخفي لا يظهر", async () => {
    published.current = [...LIVE.filter((c) => c.slug !== "blender-parts"), cat(9, "new-parts", "تصنيف جديد")];
    const hrefs = (await show()).map(([href]) => href);
    expect(hrefs).toContain("/category/new-parts");
    expect(hrefs).not.toContain("/category/blender-parts");
    expect(hrefs).not.toContain("/category/electric-water-heater-parts");
  });

  test("تعذُّر قراءة التصنيفات لا يُسقط الصفحة: يبقى زر «كل التصنيفات»", async () => {
    published.current = [];
    expect(await show()).toEqual([["/", "كل التصنيفات"]]);
    expect(within(document.body).getAllByRole("link")).toHaveLength(1);
  });
});

describe("أين يظهر المربع", () => {
  const source = (file: string) =>
    readFileSync(path.join(process.cwd(), "src/app/(storefront)", file), "utf8");
  const count = (file: string) => source(file).split("<OtherCategories").length - 1;

  test.each([
    "page.tsx",
    "category/[slug]/page.tsx",
    "product/[slug]/page.tsx",
    "search/page.tsx",
    "campaignLanding.tsx",
    "campaignOverview.tsx",
  ])("%s: مرة واحدة، وآخر عنصر في الصفحة", (file) => {
    expect(count(file)).toBe(1);
    expect(source(file)).toMatch(/<OtherCategories[^\n]*\/>\n {4}<\/div>\n {2}\);\n}\s*$/);
  });

  test.each([
    "layout.tsx",
    "checkout/page.tsx",
    "cart/page.tsx",
    "order/[reference]/page.tsx",
    "washing-machines/page.tsx",
    "water-heaters/page.tsx",
  ])("%s: لا يُضاف هنا (غير مطلوب، أو موجود عبر مكوّن الصفحة)", (file) => {
    expect(count(file)).toBe(0);
  });
});
