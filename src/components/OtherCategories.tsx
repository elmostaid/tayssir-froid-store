import Link from "@/components/Link";
import { NavLabel } from "@/components/NavLabel";
import { buildOtherNavItems } from "@/lib/navigation";
import { getFilteredCategories } from "@/lib/queries/catalog";

const CHIP_CLASS =
  "flex min-h-9 items-center rounded-full border border-neutral-300 bg-white px-3 text-xs font-medium text-neutral-700 transition-colors hover:border-brand-turquoise hover:text-brand-turquoise-dark";

/**
 * مربع «كتقلّب على شي حاجة أخرى؟» — آخر عنصر في صفحات التصفّح، قبل الفوتر.
 *
 * المصدر هو نفسه مصدر القائمة الرئيسية (`getFilteredCategories` ثم
 * `buildNavItems`): تصنيف جديد يظهر وحده، والمخفي لا يظهر، والأسماء هي أسماء
 * لوحة الإدارة. وهو نفس القراءة التي يجريها `SiteHeader` في نفس الطلب
 * (`cache()`)، فلا استعلام إضافي.
 *
 * يوضع في الصفحة لا في التخطيط المشترك: الصفحة وحدها تعرف التصنيف الحالي
 * (صفحة المنتج مثلاً)، وبذلك لا يظهر في /checkout ولا في السلة.
 */
export async function OtherCategories({
  currentSlugs,
  allHref = "/",
}: {
  /** تصنيف الصفحة الحالية (أو تصنيفاتها)، لا يُعرض ضمن الروابط. */
  currentSlugs?: readonly string[];
  /** وجهة «كل التصنيفات». في الرئيسية نفسها: قسم التصنيفات. */
  allHref?: string;
}) {
  const categories = await getFilteredCategories("OtherCategories.getCategories");
  const items = buildOtherNavItems(categories, currentSlugs);

  return (
    <section data-other-categories className="mt-10 rounded-xl bg-brand-turquoise-tint p-4">
      <h2 className="text-sm font-bold text-neutral-800">كتقلّب على شي حاجة أخرى؟</h2>
      <p className="mt-1 text-xs text-neutral-600">
        تقدر تجمع البياس من مختلف التصنيفات فسلة وحدة وتكمل طلبية وحدة.
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {items.map((item) => (
          <Link key={item.key} href={item.href} className={CHIP_CLASS}>
            <NavLabel label={item.label} />
          </Link>
        ))}
        <Link href={allHref} className={CHIP_CLASS}>
          كل التصنيفات
        </Link>
      </div>
    </section>
  );
}
