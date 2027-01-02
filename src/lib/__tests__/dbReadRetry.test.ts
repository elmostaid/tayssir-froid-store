import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { isRetryableRead, readRetryConfig } from "@/lib/dbReadRetry";

/** يبني وسيطات نداء الوسم كما تصل إلى الوكيل `sql`. */
const call = (strings: TemplateStringsArray, ...args: unknown[]) => ({ strings, args });
const retryable = (q: { strings: TemplateStringsArray; args: unknown[] }) =>
  isRetryableRead(q.strings, q.args);

describe("ما الذي يُعاد؟ القراءة المؤكَّدة وحدها", () => {
  test("قراءات حقيقية من المتجر ولوحة الإدارة", () => {
    expect(retryable(call`select id, sku from public.products where id = ${1}`)).toBe(true);
    expect(retryable(call`select count(*)::int as n from public.orders where status = any(${[]})`)).toBe(true);
    expect(
      retryable(call`
        -- تعليق
        select p.id, coalesce(sum(i.quantity) filter (where i.x), 0) from public.products p
        where lower(p.name_ar) like ${"%x%"} and exists (select 1 from public.order_items i where i.product_id = p.id)
      `)
    ).toBe(true);
    const order = call`order by sale_price asc`;
    expect(retryable(call`select id from public.products ${order} limit ${5}`)).toBe(true);
  });

  test("لا كتابة، ولا قفل، ولا دالة قد تكتب، ولا عبارة غير مفهومة", () => {
    for (const q of [
      call`insert into public.orders (id) values (${1})`,
      call`update public.products set stock_quantity = stock_quantity - ${1}`,
      call`delete from public.orders where id = ${1}`,
      call`with x as (insert into public.orders default values returning id) select id from x`,
      call`with x as (select 1) select * from x`,
      call`select id from public.products where id = ${1} for update`,
      call`select id from public.products where id = ${1} for share`,
      call`select id from public.products for no key update skip locked`,
      call`select public.purge_expired_tracking_identity(${180}) as purged`,
      call`select nextval('public.orders_id_seq')`,
      call`select "nextval"('public.orders_id_seq')`,
      call`select pg_advisory_lock(${1})`,
      call`select * into public.copy from public.orders`,
      call`select 1; drop table public.orders`,
    ]) {
      expect(retryable(q), q.strings.join("?")).toBe(false);
    }
    expect(isRetryableRead(null, [])).toBe(false);
  });

  test("الكتابة المخبّأة داخل جزء مدموج تُكتشف", () => {
    const lock = call`for update`;
    const fn = call`public.reserve_stock(${1})`;
    expect(retryable(call`select id from public.products ${lock}`)).toBe(false);
    expect(retryable(call`select ${fn}`)).toBe(false);
  });

  test("قيمة يكتبها زبون لا تغيّر التصنيف في أي اتجاه", () => {
    expect(retryable(call`select id from public.products where name = ${"x'; delete from orders"}`)).toBe(true);
    expect(retryable(call`update public.products set name = ${"select 1"}`)).toBe(false);
  });

  test("كل select في الكود يستدعي دالة من public غير قابل للإعادة", () => {
    const files = execSync("grep -rlw sql src --include=*.ts --include=*.tsx | grep -v __tests__")
      .toString()
      .trim()
      .split("\n");
    let checked = 0;
    for (const file of files) {
      for (const [, body] of readFileSync(file, "utf8").matchAll(/\bsql(?:<[^`]*>)?`([^`]*)`/g)) {
        if (!/public\.\w+\s*\(/.test(body) || /^\s*(insert|update|delete|with)/i.test(body)) continue;
        checked++;
        const strings = Object.assign([body], { raw: [body] }) as unknown as TemplateStringsArray;
        expect(isRetryableRead(strings, []), `${file}: ${body.slice(0, 80)}`).toBe(false);
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  test("مفتاح الإيقاف والمهلة", () => {
    expect(readRetryConfig({})).toEqual({ enabled: true, afterMs: 3000 });
    expect(readRetryConfig({ DB_READ_RETRY: "off" }).enabled).toBe(false);
    expect(readRetryConfig({ DB_READ_RETRY_AFTER_MS: "900" }).afterMs).toBe(900);
    expect(readRetryConfig({ DB_READ_RETRY_AFTER_MS: "99999" }).afterMs).toBe(3000);
  });
});

// ---------------------------------------------------------------- السلوك ---

type FakeQuery = Promise<unknown> & {
  text: string;
  cancelled: number;
  started: boolean;
  ok: (v: unknown) => void;
  fail: (code: string) => void;
  cancel: () => void;
};
type FakeClient = { queries: FakeQuery[]; begins: number; ended: number; options: Record<string, unknown> };
const clients: FakeClient[] = [];

vi.mock("postgres", () => ({
  default: (_url: string, options: Record<string, unknown>) => {
    const state: FakeClient = { queries: [], begins: 0, ended: 0, options };
    clients.push(state);
    const client = (strings: TemplateStringsArray) => {
      let ok!: (v: unknown) => void;
      let no!: (e: unknown) => void;
      const q = new Promise((a, b) => ((ok = a), (no = b))) as FakeQuery;
      const originalThen = q.then.bind(q);
      Object.assign(q, {
        text: strings.join("?"),
        cancelled: 0,
        started: false,
        ok,
        fail: (code: string) => no(Object.assign(new Error(code), { code })),
        cancel: () => (q.cancelled += 1),
      });
      q.then = ((...a: Parameters<typeof originalThen>) => {
        q.started = true;
        return originalThen(...a);
      }) as typeof q.then;
      state.queries.push(q);
      return q;
    };
    return Object.assign(client, {
      begin: async (fn: (trx: unknown) => Promise<unknown>) => {
        state.begins += 1;
        return fn(client);
      },
      end: async () => {
        state.ended += 1;
        for (const q of state.queries) q.fail("CONNECTION_DESTROYED");
      },
    });
  },
}));

const ENV = { ...process.env };
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  clients.length = 0;
  vi.resetModules();
  process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
  delete process.env.DB_READ_RETRY;
  delete process.env.DB_MAX_PIPELINE;
  delete globalThis.__tayssirDbGuard;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete globalThis.__tayssirDbGuard;
  process.env = { ...ENV };
});

const settle = (q: unknown) =>
  (q as Promise<unknown>).then(
    (v) => ({ ok: v }),
    (e: { code?: string }) => ({ code: e.code })
  );

describe("القراءة المتأخرة تُعاد مرة واحدة على اتصال جديد", () => {
  test("لا جواب خلال 3 ثوانٍ: الثانية تنجح والأولى تُلغى", async () => {
    const { sql } = await import("@/lib/db");
    const outcome = settle(sql`select id from public.products`);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(clients).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(2);
    clients[1].queries[0].ok([{ id: 1 }]);
    await expect(outcome).resolves.toEqual({ ok: [{ id: 1 }] });
    expect(clients[0].queries[0].cancelled).toBe(1);

    // لا محاولة ثالثة أبداً.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clients[0].queries).toHaveLength(1);
    expect(clients[1].queries).toHaveLength(1);
  });

  test("قراءة بطيئة لكن سليمة: جوابها يُقبل ولا تفشل بسبب المهلة", async () => {
    const { sql } = await import("@/lib/db");
    const outcome = settle(sql`select id from public.products`);
    await vi.advanceTimersByTimeAsync(4_000);
    clients[0].queries[0].ok([{ id: 7 }]);
    await expect(outcome).resolves.toEqual({ ok: [{ id: 7 }] });
  });

  test("انقطاع الاتصال يُعاد فوراً، وفشل الاثنين يُرجع الخطأ الأول مرة واحدة", async () => {
    const { sql } = await import("@/lib/db");
    const outcome = settle(sql`select id from public.products`);
    clients[0].queries[0].fail("CONNECTION_CLOSED");
    await vi.advanceTimersByTimeAsync(0);
    expect(clients).toHaveLength(2);
    clients[1].queries[0].fail("CONNECT_TIMEOUT");
    await expect(outcome).resolves.toEqual({ code: "CONNECTION_CLOSED" });
    expect(clients[1].queries).toHaveLength(1);
  });

  test("خطأ في الاستعلام نفسه أو مهلة الخادم لا يُعاد", async () => {
    const { sql } = await import("@/lib/db");
    for (const code of ["42703", "57014"]) {
      const outcome = settle(sql`select id from public.products`);
      clients[0].queries.at(-1)!.fail(code);
      await expect(outcome).resolves.toEqual({ code });
    }
    expect(clients).toHaveLength(1);
  });

  test("عطل شامل: تنتهي القراءة بخطأ قبل 12 ثانية ولا تبقى مؤقّتات", async () => {
    const { sql } = await import("@/lib/db");
    const outcome = settle(sql`select id from public.products`);
    await vi.advanceTimersByTimeAsync(10_000);
    clients[0].queries[0].fail("57014");
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(outcome).resolves.toEqual({ code: "57014" });
    expect(vi.getTimerCount()).toBe(0);
  });

  test("then متعدد على نفس القراءة لا يطلق محاولات إضافية", async () => {
    const { sql } = await import("@/lib/db");
    const q = sql`select id from public.products`;
    const a = settle(q);
    const b = settle(q);
    await vi.advanceTimersByTimeAsync(3_000);
    clients[1].queries[0].ok([1]);
    await expect(Promise.all([a, b])).resolves.toEqual([{ ok: [1] }, { ok: [1] }]);
    expect(clients[1].queries).toHaveLength(1);
  });

  test("DB_READ_RETRY=off يُعيد السلوك السابق", async () => {
    process.env.DB_READ_RETRY = "off";
    const { sql } = await import("@/lib/db");
    void settle(sql`select id from public.products`);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(clients).toHaveLength(1);
  });
});

describe("الكتابة لا تُعاد أبداً", () => {
  test.each(["CONNECTION_CLOSED", "CONNECTION_DESTROYED", "CONNECT_TIMEOUT"])(
    "عبارة كتابة انقطعت (%s): محاولة واحدة والخطأ يصل كما هو",
    async (code) => {
      const { sql } = await import("@/lib/db");
      const outcome = settle(sql`update public.products set stock_quantity = stock_quantity - ${1}`);
      await vi.advanceTimersByTimeAsync(9_000);
      clients[0].queries[0].fail(code);
      await expect(outcome).resolves.toEqual({ code });
      expect(clients.flatMap((c) => c.queries)).toHaveLength(1);
    }
  );

  test("معاملة انقطعت: جسمها يُنفَّذ مرة واحدة ولا تُعاد، حتى قراءاتها", async () => {
    const { sql } = await import("@/lib/db");
    let bodyRuns = 0;
    const outcome = settle(
      sql.begin(async (trx) => {
        bodyRuns += 1;
        await trx`select id from public.products`;
      })
    );
    await vi.advanceTimersByTimeAsync(9_000);
    const queries = clients.flatMap((c) => c.queries);
    expect(queries).toHaveLength(1);
    queries[0].fail("CONNECTION_CLOSED");
    await expect(outcome).resolves.toEqual({ code: "CONNECTION_CLOSED" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(bodyRuns).toBe(1);
    expect(clients.reduce((n, c) => n + c.begins, 0)).toBe(1);
    expect(clients.flatMap((c) => c.queries)).toHaveLength(1);
  });
});

describe("عميلان: القراءات بلا تكديس، والمعاملات على عميلها", () => {
  test("الافتراضي 0 للعبارات و100 لعميل المعاملات، وينتهيان معاً", async () => {
    const { sql, dbGuard } = await import("@/lib/db");
    void settle(sql`select 1`);
    expect(clients.map((c) => c.options.max_pipeline)).toEqual([0]);
    await sql.begin(async () => "x");
    expect(clients.map((c) => c.options.max_pipeline)).toEqual([0, 100]);
    expect(clients.map((c) => c.begins)).toEqual([0, 1]);

    dbGuard.requestRecycle("forced");
    await vi.advanceTimersByTimeAsync(0);
    expect(clients.slice(0, 2).map((c) => c.ended)).toEqual([1, 1]);
  });

  test("DB_MAX_PIPELINE=100 يُعيد العميل الواحد السابق", async () => {
    process.env.DB_MAX_PIPELINE = "100";
    const { sql } = await import("@/lib/db");
    await sql.begin(async () => "x");
    expect(clients.map((c) => [c.options.max_pipeline, c.begins])).toEqual([[100, 1]]);
  });
});
