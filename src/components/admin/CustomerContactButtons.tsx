import { buildWhatsAppLink } from "@/lib/whatsapp";
import { toInternationalDigits } from "@/lib/phone";

/**
 * «اتصل» و«واتساب» لرقم زبون مغربي (0XXXXXXXXX). روابط عادية: tel: كيفتح
 * الهاتف، وواتساب كيفتح محادثة مباشرة مع الزبون برسالة فيها المرجع.
 */
export function CustomerContactButtons({
  phone,
  message,
  size = "md",
}: {
  phone: string;
  message?: string;
  size?: "sm" | "md";
}) {
  const digits = toInternationalDigits(phone);
  const base =
    size === "sm"
      ? "inline-flex min-h-9 items-center justify-center rounded-full px-3 text-xs font-semibold"
      : "inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-4 text-sm font-semibold";
  return (
    <div className="flex gap-2">
      <a href={`tel:+${digits}`} className={`${base} border border-neutral-300 bg-white text-neutral-800`}>
        📞 اتصل
      </a>
      <a
        href={buildWhatsAppLink(phone, message ?? "")}
        target="_blank"
        rel="noopener noreferrer"
        className={`${base} bg-whatsapp text-white`}
      >
        واتساب
      </a>
    </div>
  );
}
