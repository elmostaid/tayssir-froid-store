import { redirect } from "next/navigation";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { getSettings } from "@/lib/queries/settings";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { loadSection } from "@/lib/admin/sectionData";
import { loadCrmRules, loadOrderFacts } from "@/lib/crm/data";
import { casablancaToday } from "@/lib/crm/facts";
import { activeWebMinimum } from "@/lib/orders/minOrderTrial";
import { trialImpact, type WindowStats } from "@/lib/orders/minOrderTrialImpact";
import { CRM_RULE_LABELS, DEFAULT_CRM_RULES } from "@/lib/crm/rules";
import { MinOrderTrialPanel } from "@/components/admin/crm/MinOrderTrialPanel";
import { CrmRulesForm } from "@/components/admin/crm/CrmRulesForm";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { mad0 } from "@/components/admin/crm/CrmBits";

export const dynamic = "force-dynamic";

export const metadata = { title: "الإعدادات" };

function StatsRow({ label, a, b }: { label: string; a: number | string; b?: number | string }) {
  return (
    <tr>
      <td className="p-1.5 text-neutral-700">{label}</td>
      <td className="p-1.5 text-left font-semibold tabular-nums">{a}</td>
      {b !== undefined && <td className="p-1.5 text-left tabular-nums text-neutral-600">{b}</td>}
    </tr>
  );
}

function compareRows(t: WindowStats, p?: WindowStats) {
  const rows: [string, (s: WindowStats) => number | string][] = [
    ["طلبيات الموقع", (s) => s.websiteOrders],
    ["منها تحت الحد", (s) => s.websiteBelowThreshold],
    ["مسلّمة (موقع)", (s) => s.websiteDelivered],
    ["مبيعات محققة (موقع)", (s) => mad0(s.websiteSalesCents)],
    ["ربح خام (موقع)", (s) => mad0(s.websiteGrossProfitCents)],
    ["ملغاة (موقع)", (s) => s.websiteCancelled],
    ["منها «شروط الجملة»", (s) => s.websiteCancelledWholesaleMinimum],
    ["زبائن جدد عبر الموقع", (s) => s.newWebsiteCustomers],
    ["زبائن جدد (كل القنوات)", (s) => s.newCustomersAllChannels],
    ["طلبيات واتساب/يدوية", (s) => s.whatsappOrders],
  ];
  return rows.map(([label, f]) => <StatsRow key={label} label={label} a={f(t)} b={p ? f(p) : undefined} />);
}

export default async function AdminSettingsPage() {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  if (!isOwnerAdmin(admin)) redirect("/admin/orders");

  // قراءة مباشرة (بدون safeQuery/fallback) عمداً — هذه لوحة الإدارة، فإذا
  // تعذّر الاتصال بقاعدة البيانات يجب أن يظهر خطأ حقيقي بدل حفظ إعدادات فوق
  // قيم افتراضية قد لا تطابق ما هو محفوظ فعلاً.
  const settings = await getSettings();
  const today = casablancaToday();
  const trial = settings.webMinOrderTrial;
  const extra = await loadSection(async () => {
    const orders = await loadOrderFacts();
    const rules = await loadCrmRules();
    return { impact: trialImpact({ orders, thresholdMad: trial.amountMad, startedOn: trial.startedOn, endsOn: trial.endsOn, today }), rules };
  }, "settings-crm");

  return (
    <div>
      <h1 className="text-xl font-bold text-neutral-800">إعدادات المتجر</h1>
      <p className="mt-1 text-xs text-neutral-500">
        كل تعديل هنا ينعكس مباشرة على الموقع العام (الترويسة، التذييل،
        الصفحة الرئيسية، صفحة المنتج، السلة، وإتمام الطلب) — مصدر واحد فقط،
        بدون الحاجة لأي تعديل فالكود.
      </p>
      <SettingsForm settings={settings} />

      <section className="mt-8 rounded-xl border-2 border-amber-300 bg-white p-4">
        <h2 className="text-base font-bold text-neutral-800">تجربة الحد الأدنى لطلبيات الموقع</h2>
        <p className="mt-1 text-xs text-neutral-500">إعداد مستقل بحفظ مستقل. مطفأ افتراضياً.</p>
        <div className="mt-3">
          <MinOrderTrialPanel trial={trial} active={activeWebMinimum(trial, today) !== null} today={today} />
        </div>
        {!extra.ok ? (
          <SectionUnavailable label="قياس أثر التجربة" />
        ) : extra.value.impact.mode === "simulation" ? (
          <div className="mt-4 rounded-lg bg-neutral-50 p-3 text-xs">
            <p className="font-semibold text-neutral-800">
              لو كان الحد ({trial.amountMad} درهم) مفعّلاً في آخر 28 يوماً ({extra.value.impact.window.from} ← {extra.value.impact.window.to}):
            </p>
            <p className="mt-1 text-neutral-700">
              {extra.value.impact.window.websiteBelowThreshold} طلبية موقع من {extra.value.impact.window.websiteOrders} كانت تحت الحد —
              {" "}{extra.value.impact.belowDelivered} منها سُلّمت (ربح خام {mad0(extra.value.impact.belowGrossProfitCents)}) و{extra.value.impact.belowCancelled} أُلغيت.
            </p>
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <p className="text-xs font-semibold text-neutral-800">
              قياس الأثر: {extra.value.impact.elapsedDays} يوماً من {extra.value.impact.totalDays}، مقابل نفس المدة قبل التجربة مباشرة.
            </p>
            <table className="mt-2 w-full text-xs">
              <thead className="text-neutral-500">
                <tr>
                  <th className="p-1.5 text-right" />
                  <th className="p-1.5 text-left">خلال التجربة ({extra.value.impact.trial.from} ← {extra.value.impact.trial.to})</th>
                  <th className="p-1.5 text-left">قبلها ({extra.value.impact.before.from} ← {extra.value.impact.before.to})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">{compareRows(extra.value.impact.trial, extra.value.impact.before)}</tbody>
            </table>
            <p className="mt-1 text-[11px] text-neutral-500">
              الطلبيات المرسلة في آخر أيام التجربة لم تُسوَّ بعد — أعد القراءة بعد أسبوع من نهايتها للحكم النهائي.
            </p>
          </div>
        )}
      </section>

      <section className="mt-8 rounded-xl border border-neutral-200 bg-white p-4">
        <h2 className="text-base font-bold text-neutral-800">معايير تصنيف الزبائن والفرص</h2>
        <p className="mt-1 text-xs text-neutral-500">القيم الافتراضية مأخوذة من دراسة 12/12/2026. أي تعديل يُطبَّق فوراً على صفحات الزبائن والفرص والمناطق.</p>
        <div className="mt-3">
          {extra.ok ? (
            <CrmRulesForm rules={extra.value.rules} labels={CRM_RULE_LABELS} defaults={{ ...DEFAULT_CRM_RULES }} />
          ) : (
            <SectionUnavailable label="معايير التصنيف" />
          )}
        </div>
      </section>
    </div>
  );
}
