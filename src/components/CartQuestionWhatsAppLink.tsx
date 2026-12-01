"use client";

import { useMemo } from "react";
import { useCart } from "@/components/CartProvider";
import { buildWhatsAppLink } from "@/lib/whatsapp";
import { buildCartQuestionMessage } from "@/lib/orders/orderMessage";
import { trackAnalyticsEvent } from "@/lib/analytics/track";

/**
 * «عندك سؤال على هاد المنتجات؟ راسلنا على واتساب» — صفحة السلة.
 *
 * قرار المالك (2026-12-01): السؤال كيفتح واتساب مباشرة، بلا خانة هاتف وبلا
 * تسجيل طلبية. الشراء عبر واتساب (CartWhatsAppButton) هو اللي كيطلب الهاتف
 * وكيسجل السلة. الحدث الداخلي whatsapp_from_cart كيبقى كما كان على هاد
 * الرابط (قياس داخلي، ماشي Meta)، باش ما يتبدلش التتبع.
 */
export function CartQuestionWhatsAppLink({
  whatsappNumber,
  storeName,
  label,
  className,
}: {
  whatsappNumber: string;
  storeName: string;
  label: string;
  className?: string;
}) {
  const { items, subtotal } = useCart();
  const href = useMemo(
    () =>
      items.length === 0
        ? null
        : buildWhatsAppLink(whatsappNumber, buildCartQuestionMessage({ storeName, items, whatsappNumber })),
    [items, whatsappNumber, storeName]
  );
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => trackAnalyticsEvent("whatsapp_from_cart", { cartValue: subtotal })}
      className={className}
    >
      <svg viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true">
        <path d="M12 2C6.48 2 2 6.48 2 12c0 1.85.5 3.58 1.36 5.07L2 22l5.11-1.34A9.94 9.94 0 0 0 12 22c5.52 0 10-4.48 10-10S17.52 2 12 2Zm0 18c-1.6 0-3.1-.43-4.4-1.19l-.32-.19-3.03.8.81-2.95-.2-.3A7.95 7.95 0 0 1 4 12c0-4.41 3.59-8 8-8s8 3.59 8 8-3.59 8-8 8Zm4.4-5.9c-.24-.12-1.42-.7-1.64-.78-.22-.08-.38-.12-.54.12-.16.24-.62.78-.76.94-.14.16-.28.18-.52.06-.24-.12-1.02-.38-1.94-1.2-.72-.64-1.2-1.44-1.34-1.68-.14-.24-.02-.37.1-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.54-1.3-.74-1.78-.2-.47-.4-.4-.54-.41h-.46c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2s.86 2.32.98 2.48c.12.16 1.7 2.6 4.12 3.64.58.25 1.03.4 1.38.51.58.18 1.11.16 1.53.1.47-.07 1.42-.58 1.62-1.14.2-.56.2-1.04.14-1.14-.06-.1-.22-.16-.46-.28Z" />
      </svg>
      {label}
    </a>
  );
}
