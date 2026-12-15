import { sql } from "@/lib/db";
import { isValidMoroccanPhone } from "@/lib/phone";
import { isManualOrderSource, ORDER_SOURCE_LABELS, type OrderSource } from "@/lib/orders/orderSource";
import { MAX_DELIVERY_COST_MAD } from "@/lib/orders/deliveryCost";

/**
 * قراءة «بون» واتساب من JSON وتحويله إلى مسودّة معروضة — **بلا إنشاء أي
 * طلب وبلا لمس المخزون.**
 *
 * الفصل بين القراءة والإنشاء هو كل الفكرة: ما يصل من محادثة واتساب قد يحمل
 * SKU مكتوباً بيد بشرية، أو كمية صفراً، أو ثمناً نُسخ خطأً. فنُطابق كل شيء
 * مع قاعدة البيانات ونعرض النتيجة كاملةً — بالتكلفة والربح — ليقرّرها إنسان
 * قبل أن يتحرّك رقم مخزون واحد. الإنشاء بعد ذلك يمرّ من نفس
 * createManualOrder المُختبَر، لا من مسار ثانٍ.
 *
 * الأسعار: `unit_price` في البون هو ما اتُّفق عليه مع الزبون فعلاً، فيُقبَل
 * كما هو. وإن غاب، يُملأ من سعر المنتج الحالي. أما التكلفة فتُقرأ من
 * القاعدة دائماً ولا تُقبَل من الملف إطلاقاً.
 */

export type ImportedItemDraft = {
  sku: string;
  productId: number;
  name: string;
  quantity: number;
  unitPrice: number;
  /** null = لا ثمن شراء مسجَّل؛ ربح هذا السطر غير معروف. */
  purchasePrice: number | null;
  stockQuantity: number;
  /** true إذا كان الثمن مأخوذاً من المنتج لأن البون لم يذكره. */
  priceFromCatalog: boolean;
};

export type ImportedOrderDraft = {
  customerName: string;
  phone: string;
  city: string;
  address: string;
  notes: string;
  source: OrderSource;
  deliveryFee: number;
  /**
   * تكلفة التوصيل الفعلية إن ذكرها البون. null = غير مسجَّلة.
   *
   * اختياري تماماً، وغيابه ليس خطأً: البونات المكتوبة قبل هذا الحقل — وهي
   * كل ما وصلنا حتى الآن — تبقى تُستورَد كما هي، والتكلفة تُسجَّل لاحقاً من
   * صفحة الطلب حين تصل فاتورة شركة التوصيل. ولا يُقرأ صفراً عند الغياب،
   * لنفس السبب الذي في lib/orders/deliveryCost.ts.
   */
  actualDeliveryCost: number | null;
  items: ImportedItemDraft[];
};

export type ImportIssue = { field: string; message: string };

export type ImportResult =
  | { ok: true; draft: ImportedOrderDraft; warnings: ImportIssue[] }
  | { ok: false; errors: ImportIssue[] };

const MAX_ITEMS = 60;
const MAX_JSON_BYTES = 200_000;

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** يقبل الرقم كرقم أو كنص ("45" أو "45.50") — البونات تأتي بالشكلين. */
function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * الخطوة الأولى: هل النص JSON صالح أصلاً وبالشكل المتوقَّع؟
 * تُفصَل عن مطابقة المنتجات لأن خطأ الصياغة يستحقّ رسالة تقول أين هو.
 */
export function parseOrderJson(raw: string): { ok: true; value: unknown } | { ok: false; errors: ImportIssue[] } {
  const text = raw.trim();
  if (!text) return { ok: false, errors: [{ field: "json", message: "الصق بيانات البون أو ارفع الملف أولاً." }] };
  if (new TextEncoder().encode(text).length > MAX_JSON_BYTES) {
    return { ok: false, errors: [{ field: "json", message: "الملف كبير جداً (الحد 200 كيلوبايت)." }] };
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    return {
      ok: false,
      errors: [{ field: "json", message: `الملف ليس JSON صالحاً${detail ? ` — ${detail}` : ""}.` }],
    };
  }

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, errors: [{ field: "json", message: "المتوقَّع كائن JSON واحد يصف البون، لا قائمة ولا نصاً." }] };
  }
  return { ok: true, value };
}

/**
 * الخطوة الثانية: مطابقة كل SKU مع منتج حقيقي، والتحقّق من كل رقم.
 *
 * تُجمَع **كل** الأخطاء ثم تُعاد معاً: من يلصق بوناً فيه ثلاثة أخطاء يريد
 * رؤيتها الثلاثة، لا أن يُصلح واحداً ليُفاجأ بالتالي.
 */
export async function buildOrderDraft(input: unknown): Promise<ImportResult> {
  const record = input as Record<string, unknown>;
  const errors: ImportIssue[] = [];
  const warnings: ImportIssue[] = [];

  const customerName = asText(record.customer_name);
  const phone = asText(record.phone);
  const city = asText(record.city);
  const address = asText(record.address);
  const notes = asText(record.notes);

  if (!customerName) errors.push({ field: "customer_name", message: "اسم الزبون مفقود في البون." });
  if (!phone) errors.push({ field: "phone", message: "رقم الهاتف مفقود في البون." });
  else if (!isValidMoroccanPhone(phone))
    errors.push({ field: "phone", message: `رقم الهاتف "${phone}" غير صالح (رقم مغربي يبدأ بـ06 أو 07 أو 05).` });
  if (!city) errors.push({ field: "city", message: "المدينة مفقودة في البون." });
  if (!address) errors.push({ field: "address", message: "العنوان مفقود في البون." });

  const rawSource = asText(record.source) || "whatsapp";
  if (!isManualOrderSource(rawSource)) {
    errors.push({
      field: "source",
      message: `المصدر "${rawSource}" غير مقبول. المسموح: ${Object.entries(ORDER_SOURCE_LABELS)
        .filter(([key]) => key !== "website")
        .map(([key, label]) => `${key} (${label})`)
        .join("، ")}.`,
    });
  }

  const deliveryFeeRaw = record.delivery_fee ?? 0;
  const deliveryFee = asNumber(deliveryFeeRaw);
  if (deliveryFee === null || deliveryFee < 0) {
    errors.push({ field: "delivery_fee", message: "مصاريف التوصيل غير صالحة — المتوقَّع رقم أكبر من أو يساوي صفر." });
  }

  // اختياري: نتحقّق منه فقط إن كان مذكوراً فعلاً. `null` أو غياب المفتاح
  // كلاهما يعني «غير مسجَّلة» ويمرّ بلا اعتراض.
  let actualDeliveryCost: number | null = null;
  const actualCostRaw = record.actual_delivery_cost;
  if (actualCostRaw !== undefined && actualCostRaw !== null && actualCostRaw !== "") {
    const parsed = asNumber(actualCostRaw);
    if (parsed === null || parsed < 0 || parsed > MAX_DELIVERY_COST_MAD) {
      errors.push({
        field: "actual_delivery_cost",
        message:
          "تكلفة التوصيل الفعلية غير صالحة — المتوقَّع رقم أكبر من أو يساوي صفر، أو حذف الحقل إن لم تكن معروفة.",
      });
    } else {
      actualDeliveryCost = Math.round(parsed * 100) / 100;
    }
  }

  const rawItems = record.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    errors.push({ field: "items", message: "البون لا يحتوي على أي منتج." });
    return { ok: false, errors };
  }
  if (rawItems.length > MAX_ITEMS) {
    errors.push({ field: "items", message: `عدد المنتجات (${rawItems.length}) يتجاوز الحد المسموح (${MAX_ITEMS}).` });
    return { ok: false, errors };
  }

  // نجمع الأكواد أولاً ثم نجلبها باستعلام واحد بدل استعلام لكل سطر.
  const requested = rawItems.map((item, index) => {
    const row = (item ?? {}) as Record<string, unknown>;
    return {
      index,
      sku: asText(row.sku),
      quantity: asNumber(row.quantity),
      unitPrice: row.unit_price === undefined || row.unit_price === null ? null : asNumber(row.unit_price),
      hadPrice: row.unit_price !== undefined && row.unit_price !== null,
    };
  });

  // نبحث بالحروف الصغيرة: البون يُكتب بيد بشرية وقد يأتي الكود بأي حالة،
  // بينما الأكواد في القاعدة بحروف كبيرة. المطابقة تبقى دقيقة — lower() على
  // الطرفين، لا بحث جزئي.
  const skus = [...new Set(requested.map((r) => r.sku.toLowerCase()).filter(Boolean))];
  const products = skus.length
    ? await sql<
        {
          id: number;
          sku: string;
          name_ar: string;
          sale_price: string;
          purchase_price: string | null;
          stock_quantity: number;
          status: string;
          category_active: boolean | null;
        }[]
      >`
        select p.id, p.sku, p.name_ar, p.sale_price, p.purchase_price, p.stock_quantity,
               p.status, c.is_active as category_active
        from public.products p
        left join public.categories c on c.id = p.category_id
        where lower(p.sku) = any(${skus})
      `
    : [];

  // المطابقة غير حسّاسة لحالة الأحرف: البون يُكتب بيد بشرية.
  const bySku = new Map(products.map((p) => [p.sku.toLowerCase(), p]));
  const items: ImportedItemDraft[] = [];

  for (const line of requested) {
    const where = `items[${line.index}]`;

    if (!line.sku) {
      errors.push({ field: where, message: `السطر رقم ${line.index + 1}: كود المنتج (sku) مفقود.` });
      continue;
    }
    const product = bySku.get(line.sku.toLowerCase());
    if (!product) {
      errors.push({ field: where, message: `الكود "${line.sku}" غير موجود في قاعدة البيانات.` });
      continue;
    }
    if (line.quantity === null || !Number.isInteger(line.quantity) || line.quantity <= 0) {
      errors.push({
        field: where,
        message: `الكمية المطلوبة من "${product.name_ar}" غير صالحة — المتوقَّع عدد صحيح أكبر من صفر.`,
      });
      continue;
    }
    if (line.hadPrice && (line.unitPrice === null || line.unitPrice < 0)) {
      errors.push({ field: where, message: `ثمن البيع لـ"${product.name_ar}" غير صالح.` });
      continue;
    }

    // المخزون يُفحَص هنا للعرض والتحذير فقط؛ الحجز الذرّي الحقيقي يقع عند
    // الإنشاء، وهو وحده ما يمنع المخزون السالب.
    if (product.stock_quantity < line.quantity) {
      errors.push({
        field: where,
        message: `المخزون المتوفر من "${product.name_ar}" هو ${product.stock_quantity} فقط، والبون يطلب ${line.quantity}.`,
      });
      continue;
    }

    const catalogPrice = Number(product.sale_price);
    const unitPrice = line.hadPrice && line.unitPrice !== null ? line.unitPrice : catalogPrice;

    if (line.hadPrice && unitPrice !== catalogPrice) {
      warnings.push({
        field: where,
        message: `"${product.name_ar}": ثمن البون ${unitPrice} يختلف عن سعر المنتج ${catalogPrice}.`,
      });
    }
    if (product.purchase_price === null) {
      warnings.push({ field: where, message: `"${product.name_ar}": لا ثمن شراء مسجَّل، فربح هذا السطر غير معروف.` });
    }
    // نفس شروط الحفظ حرفياً (resolveLines + lineIssues.ts): المؤرشف والتصنيف
    // المعطَّل مرفوضان، و«المسودة» مقبولة يدوياً بشرط المخزون (فُحص أعلاه).
    if (product.status === "archived") {
      warnings.push({
        field: where,
        message: `"${product.name_ar}" (${product.sku}) مؤرشف — لن يُقبل عند الحفظ. استبدله أو احذفه.`,
      });
    } else if (product.status === "draft" && product.category_active === true) {
      warnings.push({
        field: where,
        message: `"${product.name_ar}" (${product.sku}) غير منشور على الموقع — مقبول في الطلب اليدوي بشرط المخزون، ويبقى مخفياً عن الزبائن.`,
      });
    } else if (product.category_active !== true) {
      warnings.push({
        field: where,
        message: `"${product.name_ar}" (${product.sku}) في تصنيف معطَّل — لن يُقبل عند الحفظ حتى يُفعَّل التصنيف، أو استبدله أو احذفه.`,
      });
    }

    items.push({
      sku: product.sku,
      productId: product.id,
      name: product.name_ar,
      quantity: line.quantity,
      unitPrice,
      purchasePrice: product.purchase_price === null ? null : Number(product.purchase_price),
      stockQuantity: product.stock_quantity,
      priceFromCatalog: !line.hadPrice,
    });
  }

  // ## نفس المنتج في أكثر من سطر
  //
  // محرّر الطلب يحمل سطراً واحداً لكل منتج (الكمية والثمن والحذف بالمنتج)،
  // فسطران لنفس المنتج كانا يظهران بطاقتين متطابقتين يعدّل حذفُ إحداهما
  // الأخرى. بنفس الثمن: يُدمجان بمجموع الكمية مع تنبيه، فلا يضيع شيء. بثمنين
  // مختلفين: لا نختار ثمناً بدل المدير — يُرفض البون مع ذكر الثمنين. والمخزون
  // يُقارن بالمجموع لا بكل سطر وحده (نفس ما يفعله الحفظ).
  const merged: ImportedItemDraft[] = [];
  const byProduct = new Map<number, { item: ImportedItemDraft; lines: number; prices: Set<number> }>();
  for (const item of items) {
    const group = byProduct.get(item.productId);
    if (!group) {
      const copy = { ...item };
      byProduct.set(item.productId, { item: copy, lines: 1, prices: new Set([item.unitPrice]) });
      merged.push(copy);
      continue;
    }
    group.lines += 1;
    group.prices.add(item.unitPrice);
    group.item.quantity += item.quantity;
  }
  for (const { item, lines, prices } of byProduct.values()) {
    if (lines < 2) continue;
    if (prices.size > 1) {
      errors.push({
        field: "items",
        message: `"${item.name}" (${item.sku}) مكرّر في ${lines} أسطر بأثمنة مختلفة (${[...prices].join(" و ")}) — وحّد الثمن في البون ثم أعد القراءة.`,
      });
      continue;
    }
    warnings.push({
      field: "items",
      message: `"${item.name}" (${item.sku}) مكرّر في ${lines} أسطر بنفس الثمن — دُمج في سطر واحد بكمية ${item.quantity}.`,
    });
    if (item.stockQuantity < item.quantity) {
      errors.push({
        field: "items",
        message: `المخزون المتوفر من "${item.name}" هو ${item.stockQuantity} فقط، ومجموع أسطره في البون ${item.quantity}.`,
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    warnings: warnings.filter((w, i) => warnings.findIndex((x) => x.message === w.message) === i),
    draft: {
      customerName,
      phone,
      city,
      address,
      notes,
      source: rawSource as OrderSource,
      deliveryFee: deliveryFee ?? 0,
      actualDeliveryCost,
      items: merged,
    },
  };
}
