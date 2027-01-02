"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { AdminLoader } from "@/components/admin/AdminLoader";

/** لا تظهر في تنقّل أسرع من هذا، حتى لا «ترمش» الشاشة. */
const SHOW_AFTER_MS = 180;
/** شبكة أمان: لا تبقى فوق الصفحة لو أُلغي التنقّل (مثلاً رُفضت المغادرة). */
const GIVE_UP_MS = 12000;

/** روابط تُنزَّل أو تُفتح كملف: الصفحة الحالية تبقى، فلا شاشة فوقها. */
const FILE_PATH = /\/(?:picking-slip\.pdf|ozon-labels|print|file|upload)$/;

/**
 * هل سيغادر هذا الرابط الصفحة الحالية إلى صفحة إدارة أخرى في نفس النافذة؟
 */
export function leavesForAdminPage(target: URL, current: URL): boolean {
  if (target.origin !== current.origin) return false;
  if (target.pathname !== "/admin" && !target.pathname.startsWith("/admin/")) return false;
  if (FILE_PATH.test(target.pathname)) return false;
  return target.pathname !== current.pathname || target.search !== current.search;
}

/**
 * جواب فوري على الضغطة داخل اللوحة.
 *
 * الروابط بلا جلب مسبق (لتفادي مصاريف Vercel)، وفلترة المنتجات والطلبيات
 * نموذج GET عادي يُعيد تحميل الصفحة كاملة. في الحالتين كانت الشاشة تبقى جامدة
 * فتُعاد الضغطة. هذه الطبقة تظهر من الهاتف نفسه بلا أي طلب، وتمنع تكرارها.
 *
 * ## لماذا لا `loading.tsx`
 *
 * جُرِّبت وقيست: React يفرض 300ms بين ظهور شاشة التحميل وظهور المحتوى، فصارت
 * صفحة المنتجات الساخنة تظهر بعد ~470ms بدل ~170ms. كما كانت تُحوِّل رفض صلاحية
 * الخدامة من 307 إلى 200 يُحوِّله المتصفح. هذه الطبقة لا تمسّ جواب الخادم.
 */
export function AdminNavigationOverlay() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [visible, setVisible] = useState(false);
  const timers = useRef<{ show?: number; giveUp?: number }>({});

  useEffect(() => {
    const stop = () => {
      window.clearTimeout(timers.current.show);
      window.clearTimeout(timers.current.giveUp);
      setVisible(false);
    };
    const start = () => {
      stop();
      timers.current.show = window.setTimeout(() => setVisible(true), SHOW_AFTER_MS);
      timers.current.giveUp = window.setTimeout(stop, GIVE_UP_MS);
    };

    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      if (leavesForAdminPage(new URL(anchor.href), new URL(window.location.href))) start();
    };
    const onSubmit = (event: SubmitEvent) => {
      const form = event.target as HTMLFormElement;
      if (event.defaultPrevented || form.method.toLowerCase() !== "get") return;
      const action = new URL(form.getAttribute("action") || window.location.href, window.location.href);
      if (action.origin === window.location.origin && action.pathname.startsWith("/admin")) start();
    };
    // الرجوع من ذاكرة المتصفح يُعيد الصفحة كما تُركت، والشاشة فوقها.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) stop();
    };

    document.addEventListener("click", onClick);
    document.addEventListener("submit", onSubmit);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      stop();
      document.removeEventListener("click", onClick);
      document.removeEventListener("submit", onSubmit);
      window.removeEventListener("pageshow", onPageShow);
    };
    // وصول الصفحة الجديدة يُغيّر الرابط: تنظيف الأثر القديم يُخفي الشاشة.
  }, [pathname, search]);

  if (!visible) return null;
  return (
    <AdminLoader className="fixed inset-0 z-30 flex items-center justify-center bg-neutral-50/95" />
  );
}
