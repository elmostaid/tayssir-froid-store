import type { ReactNode } from "react";
import { SEGMENT_LABELS, type Segment } from "@/lib/crm/customers";

/** قطع عرض صغيرة مشتركة بين صفحات الإدارة التجارية (مكوّنات خادم). */

const SEGMENT_CLASSES: Record<Segment, string> = {
  loyal: "bg-green-100 text-green-800",
  regular: "bg-brand-turquoise-tint text-brand-turquoise-dark",
  new: "bg-sky-100 text-sky-800",
  one_time: "bg-neutral-100 text-neutral-700",
  inactive: "bg-amber-100 text-amber-900",
  prospect: "bg-neutral-100 text-neutral-500",
};

export function SegmentBadge({ segment, vip }: { segment: Segment; vip?: boolean }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${SEGMENT_CLASSES[segment]}`}>
        {SEGMENT_LABELS[segment]}
      </span>
      {vip && <span className="rounded-full bg-brand-orange px-2 py-0.5 text-[11px] font-bold text-white">VIP</span>}
    </span>
  );
}

export function Stat({ label, value, tone, note }: { label: string; value: ReactNode; tone?: "orange" | "green" | "amber"; note?: string }) {
  const color =
    tone === "orange" ? "text-brand-orange" : tone === "green" ? "text-green-800" : tone === "amber" ? "text-amber-800" : "text-neutral-800";
  return (
    <div className="rounded-lg bg-neutral-50 p-2">
      <dt className="text-[11px] text-neutral-500">{label}</dt>
      <dd className={`mt-0.5 text-sm font-bold tabular-nums ${color}`}>{value}</dd>
      {note && <p className="text-[10px] leading-snug text-neutral-500">{note}</p>}
    </div>
  );
}

export function SectionTitle({ children, tone = "turquoise" }: { children: ReactNode; tone?: "turquoise" | "orange" }) {
  return (
    <h2
      className={`mt-6 border-r-4 pr-3 text-base font-bold text-neutral-800 ${tone === "orange" ? "border-brand-orange" : "border-brand-turquoise"}`}
    >
      {children}
    </h2>
  );
}

/** «12 يوماً» بصيغة عربية مختصرة. */
export function days(n: number | null): string {
  if (n === null) return "—";
  if (n === 0) return "اليوم";
  if (n === 1) return "يوم";
  if (n === 2) return "يومان";
  return n <= 10 ? `${n} أيام` : `${n} يوماً`;
}

export function shortDate(day: string | null): string {
  if (!day) return "—";
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y}`;
}

/** درهم بلا كسور — للأرقام الكبيرة في البطاقات. */
export function mad0(cents: number | null): string {
  if (cents === null) return "—";
  return `${new Intl.NumberFormat("ar-MA", { maximumFractionDigits: 0 }).format(Math.round(cents / 100))} د`;
}

export function pct(v: number | null): string {
  return v === null ? "—" : `${new Intl.NumberFormat("ar-MA", { maximumFractionDigits: 1 }).format(v * 100)}%`;
}
