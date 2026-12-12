import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  // «server-only» يرمي خارج بيئة React Server — الاختبارات تستورد وحدات
  // الخادم مباشرة، فنعطيها نسخته الفارغة (نفس ما يفعله Next في الخادم).
  resolve: { alias: { "server-only": new URL("./node_modules/server-only/empty.js", import.meta.url).pathname } },
  test: {
    environment: "jsdom",
    // المسار المُفعَّل للموافقة يبقى مُختبَراً؛ المسار المطفأ (الإنتاج) له اختباره الخاص.
    env: { NEXT_PUBLIC_AD_CONSENT_ENABLED: "on" },
    // اختبارات التكامل (createOrder.test.ts، adminDashboardStats.test.ts...)
    // تكتب فعلياً على نفس قاعدة Postgres المحلية المشتركة. أغلبها معزول
    // بأسماء اختبار فريدة (SKU/هاتف)، لكن أي اختبار يتحقق من مجموع عالمي
    // غير مُصفّى (مثل عدد/قيمة طلبات "اليوم" فـgetDashboardOrderStats)
    // يتأثر فعلياً بملفات أخرى تُنشئ/تحذف طلبات فاللحظة نفسها إذا عملت
    // الملفات بالتوازي — فتصبح النتيجة متذبذبة (flaky) دون أي خطأ حقيقي فـ
    // الكود نفسه. تشغيل ملفات الاختبار تباعاً (بدل التوازي) يزيل هذا
    // التذبذب تماماً، بكلفة زمنية صغيرة جداً على حجم هذه الحزمة الحالي.
    fileParallelism: false,
  },
});
