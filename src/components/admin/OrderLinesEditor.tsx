"use client";

import { useEffect, useRef, useState } from "react";
import { formatMad } from "@/lib/format";
import { checkOrderLinesAction, searchProductsAction } from "@/app/admin/(protected)/orders/actions";
import type { ProductSearchResult } from "@/lib/queries/adminProductSearch";
import { LINE_ISSUE_LABELS, type LineIssue } from "@/lib/orders/lineIssueTypes";

/**
 * محرّر سطور الطلب — مشترك بين إنشاء طلب يدوي وتعديل طلب قائم، لأن العمل
 * واحد: ابحث عن منتج، اختره، حدّد كمية وثمناً، وشاهد المجموع يتحدّث.
 *
 * الثمن يُملأ تلقائياً من المنتج ويبقى قابلاً للتعديل: طلبات واتساب تُبرَم
 * بالكلام، وتسجيل ما اتُّفق عليه فعلاً أصدق من فرض قائمة الأسعار.
 *
 * الأرقام هنا **للمعاينة وحدها**. الخادم يُعيد قراءة كل شيء من قاعدة
 * البيانات عند الحفظ ولا يثق بأي رقم قادم من هذا النموذج — ثمن الشراء
 * خصوصاً يُقرأ هناك، فما يُعرض أدناه تقدير يساعد على القرار لا مصدر حساب.
 */

export type EditableLine = {
  productId: number;
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
  /** null = لا ثمن شراء مسجَّل، فالربح غير معروف لهذا السطر. */
  purchasePrice: number | null;
  stockQuantity: number;
  /** الكمية المحجوزة أصلاً لهذا السطر في الطلب (0 لسطر جديد). */
  reservedQuantity: number;
};

const SEARCH_DEBOUNCE_MS = 300;
/** إعادة التحقق بعد آخر تعديل في السطور (كمية، حذف، استبدال، إضافة). */
const CHECK_DEBOUNCE_MS = 500;

const BLOCKED_LABELS: Record<NonNullable<ProductSearchResult["blockedReason"]>, string> = {
  archived: "مؤرشف — لن يقبله الحفظ",
  category_inactive: "تصنيفه معطَّل — لن يقبله الحفظ",
};

/** يمرّر الشاشة إلى بطاقة المنتج ويضع المؤشّر في خانة كميته. */
export function scrollToOrderLine(productId: number) {
  const card = document.getElementById(`order-line-${productId}`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  window.setTimeout(() => card.querySelector<HTMLInputElement>("input[type=number]")?.focus({ preventScroll: true }), 350);
}

const linesKeyOf = (lines: EditableLine[]) => lines.map((l) => `${l.productId}x${l.quantity}`).join(",");
const SEARCH_OFFLINE_MESSAGE =
  "تعذّر الاتصال بالخادم أثناء البحث (الإنترنت أو الخادم). المنتجات والمعلومات اللي دخلتي باقية — عاود المحاولة.";

function Money({ value, muted }: { value: number; muted?: boolean }) {
  return (
    <span className={`tabular-nums ${muted ? "text-neutral-500" : "font-semibold text-neutral-800"}`}>
      {formatMad(value)}
    </span>
  );
}

export function OrderLinesEditor({
  initialLines,
  initialDeliveryFee,
  disabled = false,
  // صفحة تفاصيل الطلب تحمل أصلاً نموذجاً مستقلاً للتوصيل وحده. تسمية
  // مختلفة هنا تمنع أن يبدو الحقلان نفس الشيء مرتين على الشاشة نفسها.
  deliveryFeeLabel = "مصاريف التوصيل",
  onChange,
  checkMode,
  saveIssues,
  onIssuesChange,
  overStockBlocksSave = false,
}: {
  initialLines: EditableLine[];
  initialDeliveryFee: number;
  disabled?: boolean;
  deliveryFeeLabel?: string;
  /** يُبلَّغ به الأب عند كل تغيير (لحفظ مسودّة الطلب اليدوي). اختياري. */
  onChange?: (lines: EditableLine[], deliveryFee: number) => void;
  /**
   * إعادة تحقق تلقائية من الخادم بعد كل تعديل: «create» يفحص المخزون أيضاً
   * (الطلب الجديد يُرفض إن نقص)، و«edit» حالة المنتج وحدها (التعديل يحفظ
   * السطر الناقص بحالة «غير متوفر»). بدونه لا فحص حيّ.
   */
  checkMode?: "create" | "edit";
  /** تشخيص آخر محاولة حفظ فاشلة — يُعرض فوراً حتى يصل الفحص الحيّ التالي. */
  saveIssues?: LineIssue[];
  /** عدد المشاكل الحالية بعد كل فحص (لإخفاء رسالة الحفظ القديمة بعد الحل). */
  onIssuesChange?: (count: number) => void;
  /** الطلب الجديد يرفض الحفظ إن تجاوزت الكمية المتاح؛ التعديل يحفظه «غير متوفر». */
  overStockBlocksSave?: boolean;
}) {
  const [lines, setLines] = useState<EditableLine[]>(initialLines);
  const [deliveryFee, setDeliveryFee] = useState(initialDeliveryFee);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<ProductSearchResult[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  // مُتحكَّم فيه: React 19 يُعيد ضبط الحقول غير المتحكَّم فيها بعد كل إرسال
  // نموذج، فكان الإقرار يُمحى بعد حفظ فاشل ويُرفض الحفظ التالي بلا سبب ظاهر.
  const [acknowledgedBelowCost, setAcknowledgedBelowCost] = useState(false);

  // ## المشاكل التي تمنع الحفظ — كلها، بالاسم والسبب
  //
  // مصدر واحد: تشخيص الخادم (diagnoseOrderLines)، نفس ما يفحصه الحفظ. يصل
  // إمّا من محاولة حفظ فاشلة (saveIssues) أو من الفحص الحيّ بعد كل تعديل.
  // `key` يربط النتيجة بالسطور التي فُحصت: تعديلٌ بعدها يعني «قيد إعادة التحقق».
  const linesKey = linesKeyOf(lines);
  const [live, setLive] = useState<{ key: string; issues: LineIssue[] } | null>(
    saveIssues && saveIssues.length > 0 ? { key: linesKeyOf(initialLines), issues: saveIssues } : null
  );
  const [prevSaveIssues, setPrevSaveIssues] = useState(saveIssues);
  if (saveIssues !== prevSaveIssues) {
    // محاولة حفظ جديدة: تشخيصها هو الأحدث (نمط «اشتقاق الحالة من الخصائص»).
    setPrevSaveIssues(saveIssues);
    setLive({ key: linesKey, issues: saveIssues ?? [] });
  }
  const [resolvedNotice, setResolvedNotice] = useState(false);
  const [replacing, setReplacing] = useState<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const checkSeq = useRef(0);
  const hadIssues = useRef(false);

  useEffect(() => {
    if (!checkMode) return;
    const seq = ++checkSeq.current;
    const items = lines.map((l) => ({ productId: l.productId, quantity: l.quantity, reservedQuantity: l.reservedQuantity }));
    const key = linesKeyOf(lines);
    const timer = window.setTimeout(async () => {
      if (items.length === 0) {
        if (seq === checkSeq.current) setLive({ key, issues: [] });
        return;
      }
      try {
        const response = await checkOrderLinesAction(items, checkMode);
        if (seq !== checkSeq.current || !response.ok) return;
        setLive({ key, issues: response.issues });
      } catch {
        // الفحص الحيّ مساعدة لا شرط: انقطاعٌ هنا لا يمسّ السطور، والحفظ يفحص من جديد.
      }
    }, CHECK_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // linesKey يكفي: الثمن لا يغيّر التشخيص.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey, checkMode]);

  const present = new Set(lines.map((l) => l.productId));
  const issues = (live?.issues ?? []).filter((issue) => present.has(issue.productId));
  const rechecking = Boolean(checkMode) && live !== null && live.key !== linesKey;
  const issueByProduct = new Map(issues.map((issue) => [issue.productId, issue]));

  useEffect(() => {
    onIssuesChange?.(issues.length);
    if (issues.length > 0) {
      hadIssues.current = true;
    } else if (hadIssues.current && !rechecking && live) {
      hadIssues.current = false;
      setResolvedNotice(true);
    }
  }, [issues.length, rechecking, live, onIssuesChange]);

  useEffect(() => {
    onChange?.(lines, deliveryFee);
  }, [lines, deliveryFee, onChange]);

  // ## البحث لا يُسقط الصفحة أبداً
  //
  // كان كل حرف يُطلق إجراء خادم داخل startTransition بلا معالجة أخطاء:
  // أيّ فشل واحد (انقطاع الإنترنت لحظة، مهلة قاعدة بيانات، جواب 500)
  // يُرمى داخل الانتقال فيصعد إلى حدّ الخطأ الجذري — «This page couldn't
  // load» — وتضيع كل بيانات الطلبية. الآن:
  //   1. انتظار 300ms بعد آخر حرف (طلب واحد للكلمة بدل طلب لكل حرف).
  //   2. رقم تسلسلي: جوابٌ قديم يصل متأخّراً لا يكتب فوق نتيجة أحدث.
  //   3. try/catch: الفشل رسالة صغيرة تحت الخانة مع «عاود»، والسطور باقية.
  const searchSeq = useRef(0);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      searchSeq.current += 1;
    },
    []
  );

  async function doSearch(query: string) {
    const id = ++searchSeq.current;
    setIsSearching(true);
    setSearchError(null);
    try {
      const response = await searchProductsAction(query);
      if (id !== searchSeq.current) return;
      if (response.ok) setResults(response.results);
      else {
        setResults([]);
        setSearchError(response.error);
      }
    } catch {
      if (id !== searchSeq.current) return;
      setResults([]);
      setSearchError(SEARCH_OFFLINE_MESSAGE);
    } finally {
      if (id === searchSeq.current) setIsSearching(false);
    }
  }

  function runSearch(value: string) {
    setTerm(value);
    setSearchError(null);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const query = value.trim();
    if (query.length < 2) {
      searchSeq.current += 1;
      setIsSearching(false);
      setResults([]);
      return;
    }
    searchTimer.current = setTimeout(() => void doSearch(query), SEARCH_DEBOUNCE_MS);
  }

  function addProduct(product: ProductSearchResult) {
    if (replacing !== null) {
      const target = replacing;
      setLines((current) => {
        const old = current.find((line) => line.productId === target);
        const quantity = old?.quantity ?? Math.max(1, product.minOrderQty);
        const others = current.filter((line) => line.productId !== target);
        const existing = others.find((line) => line.productId === product.id);
        if (existing) {
          return others.map((line) =>
            line.productId === product.id ? { ...line, quantity: line.quantity + quantity } : line
          );
        }
        const replacement: EditableLine = {
          productId: product.id,
          sku: product.sku,
          name: product.name,
          quantity,
          unitPrice: product.salePriceMad,
          purchasePrice: product.purchasePriceMad,
          stockQuantity: product.stockQuantity,
          reservedQuantity: 0,
        };
        // البديل يأخذ مكان القديم في الترتيب نفسه.
        const index = current.findIndex((line) => line.productId === target);
        const next = [...others];
        next.splice(Math.max(0, Math.min(index, next.length)), 0, replacement);
        return next;
      });
      setReplacing(null);
      setTerm("");
      setResults([]);
      return;
    }
    setLines((current) => {
      const existing = current.find((line) => line.productId === product.id);
      if (existing) {
        return current.map((line) =>
          line.productId === product.id ? { ...line, quantity: line.quantity + 1 } : line
        );
      }
      return [
        ...current,
        {
          productId: product.id,
          sku: product.sku,
          name: product.name,
          quantity: Math.max(1, product.minOrderQty),
          unitPrice: product.salePriceMad,
          purchasePrice: product.purchasePriceMad,
          stockQuantity: product.stockQuantity,
          reservedQuantity: 0,
        },
      ];
    });
    setTerm("");
    setResults([]);
  }

  const patch = (productId: number, changes: Partial<EditableLine>) =>
    setLines((current) =>
      current.map((line) => (line.productId === productId ? { ...line, ...changes } : line))
    );

  const remove = (productId: number) => {
    if (replacing === productId) setReplacing(null);
    setLines((current) => current.filter((line) => line.productId !== productId));
  };

  function startReplace(productId: number) {
    setReplacing(productId);
    setResolvedNotice(false);
    searchInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => searchInputRef.current?.focus({ preventScroll: true }), 300);
  }

  const itemsSubtotal = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const knownCost = lines.reduce(
    (sum, line) => sum + (line.purchasePrice ?? 0) * line.quantity,
    0
  );
  const linesMissingCost = lines.filter((line) => line.purchasePrice === null);
  // البيع تحت التكلفة: نحسبه هنا للعرض، والخادم يفحصه من جديد ويرفض بدون
  // الإقرار مهما فعل المتصفح (lib/orders/belowCost.ts).
  const belowCost = lines
    .filter((line) => line.purchasePrice !== null && line.unitPrice < line.purchasePrice)
    .map((line) => ({
      ...line,
      lossPerUnit: (line.purchasePrice ?? 0) - line.unitPrice,
      lossTotal: ((line.purchasePrice ?? 0) - line.unitPrice) * line.quantity,
    }));
  const finalTotal = itemsSubtotal + deliveryFee;
  const grossProfit = itemsSubtotal - knownCost;

  return (
    <div className="flex flex-col gap-3">
      {/* البحث */}
      <div>
        <label className="mb-1 block text-xs font-semibold text-neutral-700">
          ابحث عن منتج بالاسم أو الـSKU
        </label>
        {replacing !== null && (
          <p className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs font-semibold text-amber-900">
            <span>
              اختر المنتج البديل لـ«{lines.find((l) => l.productId === replacing)?.name ?? ""}» — تبقى نفس الكمية.
            </span>
            <button
              type="button"
              onClick={() => setReplacing(null)}
              className="rounded-full border border-amber-400 px-2 py-0.5"
            >
              إلغاء الاستبدال
            </button>
          </p>
        )}
        <input
          ref={searchInputRef}
          type="search"
          value={term}
          disabled={disabled}
          onChange={(event) => runSearch(event.target.value)}
          placeholder="مثال: ضاغط، أو TF-RF-006"
          className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm disabled:bg-neutral-100"
        />
        {isSearching && <p className="mt-1 text-[11px] text-neutral-500">جارٍ البحث…</p>}
        {searchError && (
          <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-red-600">
            <span>{searchError}</span>
            {term.trim().length >= 2 && (
              <button
                type="button"
                onClick={() => void doSearch(term.trim())}
                className="rounded-full border border-red-300 px-2 py-0.5 font-semibold"
              >
                عاود البحث
              </button>
            )}
          </p>
        )}
        {results.length > 0 && (
          <ul className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-neutral-200 bg-white">
            {results.map((product) => (
              <li key={product.id} className="border-b border-neutral-100 last:border-0">
                <button
                  type="button"
                  onClick={() => addProduct(product)}
                  className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-right hover:bg-neutral-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-neutral-800">
                      {product.name}
                    </span>
                    <span className="block text-[11px] text-neutral-500" dir="ltr">
                      {product.sku}
                    </span>
                  </span>
                  <span className="shrink-0 text-left">
                    <span className="block text-sm font-semibold text-brand-orange">
                      {formatMad(product.salePriceMad)}
                    </span>
                    <span
                      className={`block text-[11px] ${
                        product.stockQuantity > 0 ? "text-neutral-500" : "text-red-600"
                      }`}
                    >
                      المخزون {product.stockQuantity}
                      {product.isOutOfStock ? " · موقوف على الموقع" : ""}
                    </span>
                    {product.blockedReason && (
                      <span className="block text-[11px] font-semibold text-red-600">
                        {BLOCKED_LABELS[product.blockedReason]}
                      </span>
                    )}
                    {!product.blockedReason && product.isDraft && (
                      <span className="block text-[11px] font-semibold text-amber-700">
                        غير منشور على الموقع — يُباع يدوياً فقط، بشرط المخزون
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* المشاكل التي تمنع الحفظ — كلها دفعة واحدة */}
      {issues.length > 0 && (
        <div role="alert" className="rounded-lg border-2 border-red-500 bg-red-50 p-3">
          <p className="text-sm font-bold text-red-700">
            {issues.length === 1 ? "منتج واحد يمنع حفظ الطلب" : `${issues.length} منتجات تمنع حفظ الطلب`}
            {rechecking && <span className="ms-2 text-[11px] font-normal">· جارٍ إعادة التحقق…</span>}
          </p>
          <ul className="mt-1 space-y-1 text-xs text-red-800">
            {issues.map((issue) => (
              <li key={`${issue.productId}:${issue.reason}`} className="flex flex-wrap items-center gap-x-2">
                <span className="font-semibold">{issue.name ?? `منتج #${issue.productId}`}</span>
                {issue.sku && <span dir="ltr" className="text-[11px]">{issue.sku}</span>}
                <span>— {LINE_ISSUE_LABELS[issue.reason]}</span>
                <button
                  type="button"
                  onClick={() => scrollToOrderLine(issue.productId)}
                  className="rounded-full border border-red-300 bg-white px-2 py-0.5 text-[11px] font-semibold"
                >
                  انتقل إليه
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => scrollToOrderLine(issues[0].productId)}
            className="mt-2 min-h-10 rounded-full bg-red-600 px-4 text-xs font-semibold text-white"
          >
            الانتقال إلى المنتج الذي فيه المشكلة
          </button>
          <p className="mt-1 text-[11px] text-red-700">
            عدّل الكمية أو استبدل المنتج أو احذفه من بطاقته — يُعاد التحقق تلقائياً. باقي المنتجات
            والأثمنة وبيانات الزبون محفوظة كما هي.
          </p>
        </div>
      )}
      {issues.length === 0 && resolvedNotice && (
        <p role="status" className="rounded-lg border border-green-300 bg-green-50 p-2 text-xs font-semibold text-green-800">
          ✓ تم حلّ كل المشاكل في المنتجات — يمكنك الحفظ الآن.
        </p>
      )}

      {/* السطور */}
      {lines.length === 0 ? (
        <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-center text-xs text-neutral-500">
          لم تُضف أي منتج بعد.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {lines.map((line) => {
            // المتاح لهذا السطر = المخزون الحالي + ما يحجزه الطلب أصلاً،
            // لأن تخفيض الكمية يُرجع الفرق قبل أن يُحجز الجديد.
            const available = line.stockQuantity + line.reservedQuantity;
            const overStock = line.quantity > available;
            const issue = issueByProduct.get(line.productId);
            return (
              <li
                key={line.productId}
                id={`order-line-${line.productId}`}
                data-issue={issue?.reason}
                className={`scroll-mt-24 rounded-lg p-3 ${
                  issue ? "border-2 border-red-500 bg-red-50" : "border border-neutral-200 bg-white"
                }`}
              >
                <input type="hidden" name="productId" value={line.productId} />
                <input type="hidden" name="quantity" value={line.quantity} />
                <input type="hidden" name="unitPrice" value={line.unitPrice} />

                <div className="flex items-start justify-between gap-2">
                  {issue?.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element -- صورة مصغّرة من مخزن المنتجات، بلا تحسين
                    <img
                      src={issue.imageUrl}
                      alt=""
                      className="h-12 w-12 shrink-0 rounded-md border border-red-200 bg-white object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-neutral-800">{line.name}</p>
                    <p className="text-[11px] text-neutral-500" dir="ltr">
                      {line.sku}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => remove(line.productId)}
                    className="shrink-0 rounded-full px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-40"
                  >
                    حذف
                  </button>
                </div>

                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <label className="text-[11px] text-neutral-600">
                    <span className="mb-1 block">الكمية</span>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={line.quantity}
                      disabled={disabled}
                      onChange={(event) =>
                        patch(line.productId, {
                          quantity: Math.max(1, Math.floor(Number(event.target.value) || 1)),
                        })
                      }
                      className={`min-h-10 w-full rounded-lg border px-2 text-sm tabular-nums ${
                        overStock ? "border-red-400 bg-red-50" : "border-neutral-300"
                      }`}
                    />
                  </label>
                  <label className="text-[11px] text-neutral-600">
                    <span className="mb-1 block">ثمن البيع</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={line.unitPrice}
                      disabled={disabled}
                      onChange={(event) =>
                        patch(line.productId, { unitPrice: Math.max(0, Number(event.target.value) || 0) })
                      }
                      className="min-h-10 w-full rounded-lg border border-neutral-300 px-2 text-sm tabular-nums"
                    />
                  </label>
                  <div className="text-[11px] text-neutral-600">
                    <span className="mb-1 block">المجموع</span>
                    <p className="min-h-10 pt-2">
                      <Money value={line.unitPrice * line.quantity} />
                    </p>
                  </div>
                  <div className="text-[11px] text-neutral-600">
                    <span className="mb-1 block">المتاح</span>
                    <p className={`min-h-10 pt-2 tabular-nums ${overStock ? "font-semibold text-red-600" : "text-neutral-500"}`}>
                      {available}
                    </p>
                  </div>
                </div>

                {issue && (
                  <div className="mt-2 rounded-md border border-red-300 bg-white p-2 text-[11px] text-red-800">
                    <p className="font-bold text-red-700">⛔ {LINE_ISSUE_LABELS[issue.reason]}</p>
                    <p className="mt-0.5 leading-relaxed">{issue.message}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {issue.reason === "insufficient_stock" && (issue.available ?? 0) > 0 && (
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => patch(line.productId, { quantity: issue.available ?? line.quantity })}
                          className="min-h-9 rounded-full border border-red-400 px-3 font-semibold disabled:opacity-40"
                        >
                          اجعل الكمية {issue.available} (المتوفر)
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => startReplace(line.productId)}
                        className="min-h-9 rounded-full border border-red-400 px-3 font-semibold disabled:opacity-40"
                      >
                        استبدال المنتج
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => remove(line.productId)}
                        className="min-h-9 rounded-full bg-red-600 px-3 font-semibold text-white disabled:opacity-40"
                      >
                        إزالة من الطلب
                      </button>
                      {issue.reason !== "deleted" && issue.reason !== "insufficient_stock" && (
                        <a
                          href={`/admin/products/${line.productId}`}
                          target="_blank"
                          rel="noopener"
                          className="flex min-h-9 items-center rounded-full border border-neutral-300 bg-white px-3 font-semibold text-neutral-700"
                        >
                          فتح صفحة المنتج ↗
                        </a>
                      )}
                    </div>
                  </div>
                )}
                {overStock && !issue && (
                  <p className="mt-1 text-[11px] font-semibold text-red-600">
                    {overStockBlocksSave
                      ? "الكمية تتجاوز المتاح — لن يُحفظ الطلب حتى تخفّض الكمية أو تصحّح المخزون."
                      : "الكمية تتجاوز المتاح — سيُحفظ السطر بحالة «غير متوفر» بلا حجز مخزون، وينتقل الطلب إلى «يحتاج مراجعة». باقي السطور تُحفظ عادياً."}
                  </p>
                )}
                {line.purchasePrice !== null && line.unitPrice < line.purchasePrice && (
                  <p className="mt-1 rounded-md bg-red-50 px-2 py-1 text-[11px] font-bold text-red-700">
                    ثمن البيع أقل من ثمن الشراء: ستخسر{" "}
                    {formatMad(line.purchasePrice - line.unitPrice)} في القطعة الواحدة
                    {line.quantity > 1 && <> و{formatMad((line.purchasePrice - line.unitPrice) * line.quantity)} في هذا السطر</>}.
                  </p>
                )}
                {line.purchasePrice === null && (
                  <p className="mt-1 text-[11px] text-amber-700">
                    لا ثمن شراء مسجَّل لهذا المنتج — ربح هذا السطر غير معروف.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* التوصيل والمجاميع */}
      <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3">
        <label className="text-[11px] text-neutral-600">
          <span className="mb-1 block font-semibold">{deliveryFeeLabel}</span>
          <input
            type="number"
            name="deliveryFee"
            min={0}
            step="0.01"
            value={deliveryFee}
            disabled={disabled}
            onChange={(event) => setDeliveryFee(Math.max(0, Number(event.target.value) || 0))}
            className="min-h-10 w-32 rounded-lg border border-neutral-300 px-2 text-sm tabular-nums"
          />
        </label>

        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt className="text-neutral-600">مجموع السلع</dt>
          <dd className="text-left">
            <Money value={itemsSubtotal} />
          </dd>
          <dt className="text-neutral-600">التوصيل</dt>
          <dd className="text-left">
            <Money value={deliveryFee} muted />
          </dd>
          <dt className="font-semibold text-neutral-800">المجموع النهائي</dt>
          <dd className="text-left text-base font-bold tabular-nums text-brand-orange">
            {formatMad(finalTotal)}
          </dd>
          <dt className="border-t border-neutral-200 pt-1 text-neutral-600">تكلفة شراء السلع</dt>
          <dd className="border-t border-neutral-200 pt-1 text-left">
            <Money value={knownCost} muted />
          </dd>
          <dt className="text-neutral-600">الربح الخام (بلا توصيل)</dt>
          <dd className="text-left">
            <span className="tabular-nums font-bold text-brand-turquoise-dark">
              {formatMad(grossProfit)}
            </span>
          </dd>
        </dl>

        {belowCost.length > 0 && (
          <div className="mt-3 rounded-lg border-2 border-red-400 bg-red-50 p-3">
            <p className="text-sm font-bold text-red-700">
              {belowCost.length === 1 ? "منتج يُباع" : `${belowCost.length} منتجات تُباع`} تحت ثمن
              الشراء — مجموع الخسارة {formatMad(belowCost.reduce((sum, l) => sum + l.lossTotal, 0))}
            </p>
            <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs text-red-700">
              {belowCost.map((line) => (
                <li key={line.productId}>
                  <span className="font-semibold">{line.name}</span>: بيع{" "}
                  {formatMad(line.unitPrice)} · شراء {formatMad(line.purchasePrice ?? 0)} — ستخسر{" "}
                  {formatMad(line.lossPerUnit)} في القطعة
                  {line.quantity > 1 && <> ({formatMad(line.lossTotal)} في السطر)</>}
                </li>
              ))}
            </ul>
            <label className="mt-2 flex items-start gap-2 rounded-md bg-white p-2 text-xs font-semibold text-red-800">
              <input
                type="checkbox"
                name="acknowledgeBelowCost"
                checked={acknowledgedBelowCost}
                onChange={(event) => setAcknowledgedBelowCost(event.target.checked)}
                disabled={disabled}
                className="mt-0.5 h-4 w-4 shrink-0 accent-red-600"
              />
              <span>أفهم أن هذا يُباع تحت التكلفة وأريد المتابعة</span>
            </label>
            <p className="mt-1 text-[11px] text-red-700">
              بدون هذا التأكيد لن يُحفظ الطلب ولن يتغيّر أي مخزون.
            </p>
          </div>
        )}

        {linesMissingCost.length > 0 && (
          <p className="mt-2 text-[11px] leading-relaxed text-amber-700">
            {linesMissingCost.length} من السطور بلا ثمن شراء مسجَّل، فالتكلفة أعلاه ناقصة والربح
            الظاهر أكبر من الحقيقي. لا نُخمّن ثمناً غير موجود.
          </p>
        )}
        <p className="mt-1 text-[11px] text-neutral-500">
          التوصيل هنا ما يدفعه الزبون، لا ما يكلّفنا — لذلك لا يدخل الربح.
        </p>
      </div>
    </div>
  );
}
