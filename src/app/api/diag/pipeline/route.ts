import postgres from "postgres";
import { NextResponse, type NextRequest } from "next/server";

/**
 * مسار قياس **مؤقَّت** — المعاينة وحدها، يُحذف بعد القياس. قراءة فقط.
 * يقارن max_pipeline على Supavisor الحقيقي بنفس إعدادات db.ts، بعملاء
 * مستقلّين عن عميل الموقع.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const LIMIT_MS = 4000;

export async function GET(request: NextRequest) {
  const url = process.env.DATABASE_URL;
  if (process.env.VERCEL_ENV !== "preview" || !url) return new NextResponse(null, { status: 404 });
  const q = request.nextUrl.searchParams;
  const int = (k: string, d: number, max: number) => Math.min(max, Math.max(0, Number(q.get(k) ?? d) || 0));
  const pipeline = int("p", 100, 100);
  const rounds = int("rounds", 10, 60);
  const width = int("width", 9, 40);
  const warm = q.get("warm") === "1";

  const make = () =>
    postgres(url, {
      max: 5, idle_timeout: 20, connect_timeout: 5, max_lifetime: 1800,
      connection: { statement_timeout: 8000 }, prepare: false,
      // الخيار موجود في postgres.js وغائب عن تعريف أنواعه.
      ...({ max_pipeline: pipeline } as object),
    });
  let sql = make();
  const lat: number[] = [];
  const roundMs: number[] = [];
  const hung = { param: 0, noparam: 0 };
  const errors: Record<string, number> = {};
  let ok = 0;
  const started = Date.now();
  for (let r = 0; r < rounds && Date.now() - started < 42_000; r++) {
    if (!warm && r > 0) { void sql.end({ timeout: 0 }).catch(() => {}); sql = make(); }
    const client = sql;
    const t0 = Date.now();
    let roundHung = false;
    await Promise.all(
      Array.from({ length: width }, (_, i) => {
        const kind = i % 9 < 5 ? "noparam" : "param";
        const query =
          kind === "noparam"
            ? client`select count(*) from public.products`
            : client`select id, sku from public.products where id > ${i} order by id limit ${10 + i}`;
        let done = false;
        return Promise.race([
          query.then(
            () => { if (!done) { done = true; ok++; lat.push(Date.now() - t0); } },
            (e: { code?: string; message?: string; stack?: string }) => {
              if (done) return;
              done = true;
              // بلا رمز = خطأ داخل المكتبة نفسها: الرسالة وموضعها، بلا أي بيانات اتصال.
              const key = e.code ?? `${e.message?.slice(0, 120)} @ ${e.stack?.split("\n")[1]?.trim().slice(0, 120)}`;
              errors[key] = (errors[key] ?? 0) + 1;
            }
          ),
          new Promise<void>((res) => setTimeout(() => { if (!done) { done = true; roundHung = true; hung[kind]++; } res(); }, LIMIT_MS)),
        ]);
      })
    );
    roundMs.push(Date.now() - t0);
    if (roundHung && warm) { void sql.end({ timeout: 0 }).catch(() => {}); sql = make(); }
  }
  void sql.end({ timeout: 0 }).catch(() => {});
  const pct = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] ?? null;
  return NextResponse.json({
    pipeline, width, warm, rounds: roundMs.length, total: roundMs.length * width, ok, hung, errors,
    roundsWithHang: roundMs.filter((m) => m >= LIMIT_MS).length,
    queryMs: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: pct(lat, 1) },
    roundMs: { p50: pct(roundMs, 0.5), p95: pct(roundMs, 0.95) },
  });
}
