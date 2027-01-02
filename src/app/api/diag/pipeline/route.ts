import postgres from "postgres";
import { NextResponse, type NextRequest } from "next/server";
import { sql as appSql, dbGuard } from "@/lib/db";
import { runAfterResponse } from "@/lib/afterResponse";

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

  // إرسال بعد الجواب: هل يكتمل عمل 3 ثوانٍ؟ `old` هو النمط السابق (void).
  const mark = q.get("after");
  if (mark) {
    const work = async () => {
      await new Promise((r) => setTimeout(r, 3000));
      console.log(`[diag-after] done ${mark.slice(0, 20)}`);
    };
    if (q.get("old") === "1") void work();
    else runAfterResponse(work);
    console.log(`[diag-after] answered ${mark.slice(0, 20)}`);
    return NextResponse.json({ answered: true });
  }

  // كود الموقع نفسه (lib/db): قراءات متزامنة ومعاملات قراءة داخلها استعلامات متوازية.
  if (q.get("app") === "1") {
    const lat: number[] = [];
    const tx: number[] = [];
    const errors: Record<string, number> = {};
    const t00 = Date.now();
    const n = Math.min(60, Number(q.get("rounds") ?? 20));
    const timed = async (into: number[], run: () => Promise<unknown>) => {
      const t = Date.now();
      try {
        await run();
        into.push(Date.now() - t);
      } catch (e) {
        const key = (e as { code?: string }).code ?? (e as Error).message.slice(0, 120);
        errors[key] = (errors[key] ?? 0) + 1;
      }
    };
    for (let r = 0; r < n && Date.now() - t00 < 42_000; r++) {
      await dbGuard.ensureLive();
      await Promise.all([
        ...Array.from({ length: 30 }, (_, i) =>
          timed(lat, async () =>
            i % 2
              ? appSql`select count(*) from public.products`
              : appSql`select id, sku from public.products where id > ${i} order by id limit ${10 + i}`
          )
        ),
        ...Array.from({ length: 3 }, (_, i) =>
          timed(tx, () =>
            appSql.begin("read only", async (trx) => {
              await trx`select ${i}::int as x`;
              return Promise.all([
                trx`select count(*) from public.products`,
                trx`select id from public.products where id > ${i} limit 5`,
                trx`select count(*) from public.categories`,
              ]);
            })
          )
        ),
      ]);
    }
    const p = (a: number[], x: number) => [...a].sort((m, o) => m - o)[Math.min(a.length - 1, Math.floor(a.length * x))] ?? null;
    return NextResponse.json({
      reads: lat.length, readMs: [p(lat, 0.5), p(lat, 0.95), p(lat, 1)],
      transactions: tx.length, txMs: [p(tx, 0.5), p(tx, 0.95), p(tx, 1)], errors, stats: dbGuard.stats(),
    });
  }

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
