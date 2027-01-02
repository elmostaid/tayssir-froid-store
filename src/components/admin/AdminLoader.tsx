import { ADMIN_LOADER_CSS, ADMIN_LOADER_HTML } from "@/components/admin/adminLoaderMarkup";

/** شاشة التحميل بألوان تيسير فروة. المحتوى ثابت من الكود، لا مُدخل فيه. */
export function AdminLoader({ className = "" }: { className?: string }) {
  return (
    <div role="status" aria-live="polite" className={className}>
      <style dangerouslySetInnerHTML={{ __html: ADMIN_LOADER_CSS }} />
      <div className="tfl" dangerouslySetInnerHTML={{ __html: ADMIN_LOADER_HTML }} />
    </div>
  );
}
