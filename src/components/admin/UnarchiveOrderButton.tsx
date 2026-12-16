"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { runBulkOrdersAction } from "@/app/admin/(protected)/orders/actions";

/** إخراج طلبية واحدة من الأرشيف — نفس الإجراء الجماعي، بلا تغيير للحالة. */
export function UnarchiveOrderButton({ orderId }: { orderId: number }) {
  const router = useRouter();
  const key = useRef<string>(crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await runBulkOrdersAction({ action: "unarchive", orderIds: [orderId], requestKey: key.current });
      if (!res.ok) setError(res.error);
      else if (res.outcomes[0]?.result === "failed") setError(res.outcomes[0].error);
      else router.refresh();
    } catch {
      setError("انقطع الاتصال — أعد المحاولة.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={run}
        disabled={pending}
        className="min-h-11 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white disabled:opacity-50"
      >
        {pending ? "جارٍ…" : "إخراج من الأرشيف"}
      </button>
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
    </div>
  );
}
