"use client";

import type { ReactNode } from "react";

/**
 * رابط PDF كيتولّد من جديد فكل نقرة.
 *
 * Chrome على Android (Samsung وغيرو) كيحمّل ملفات PDF لـ«التنزيلات». إلى لقى
 * ملف بنفس الرابط/الاسم من قبل، كيقترح يفتح القديم بلا ما يطلب الخادم — والخدام
 * كيشوف بون قديم (تصميم وصفحات قديمة) حتى بعد ما يتبدّل الكود. كل نقرة كتزيد
 * `v=<الوقت>` للرابط، والخادم كيعطي اسم ملف فيه وقت التوليد، فما يمكنش يتفتح
 * ملف قديم بلاصة الجديد.
 */
export function FreshPdfLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      onClick={(event) => {
        const url = new URL(href, window.location.origin);
        url.searchParams.set("v", String(Date.now()));
        event.currentTarget.href = url.pathname + url.search;
      }}
    >
      {children}
    </a>
  );
}
