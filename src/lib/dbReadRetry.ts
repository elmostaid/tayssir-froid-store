import type postgres from "postgres";
import { QUERY_HARD_TIMEOUT_MS, classifyStatement } from "@/lib/dbResilience";

/**
 * ## إعادة محاولة واحدة — للقراءة وحدها
 *
 * قراءةٌ لم يصلها جواب خلال مهلة قصيرة، أو انقطع اتصالها، تُعاد **مرة واحدة**
 * على عميل مستقل باتصال جديد. أوّل جواب ينجح هو الذي يُستعمل، والأخرى تُلغى.
 *
 * ## لماذا لا يمكن أن تُكرَّر طلبية أو يُخصم مخزون مرتين
 *
 * 1. **المعاملات لا تمرّ من هنا إطلاقاً.** `sql.begin` مسار منفصل في db.ts،
 *    والاستعلامات داخلها تُنفَّذ على `trx` لا على الوكيل `sql`. والطلبية
 *    وحجز المخزون داخل معاملة دائماً.
 * 2. **العبارة المفردة لا تُعاد إلا إن ثبت أنها قراءة** (`isRetryableRead`):
 *    تبدأ بـselect، وليس فيها أي فعل كتابة ولا قفل، وكل دالة تستدعيها من
 *    قائمة معروفة بأنها لا تكتب. فـ`select public.purge_…()` لا تُعاد.
 * 3. كل ما لم نفهمه لا يُعاد. ثمن الخطأ هنا خسارة إعادة محاولة، لا طلبية.
 *
 * التراجع بلا كود: `DB_READ_RETRY=off`.
 */

type SqlClient = ReturnType<typeof postgres>;

export type ReadRetryConfig = {
  enabled: boolean;
  /** كم ننتظر الجواب الأول قبل المحاولة الثانية. */
  afterMs: number;
};

/** أعلى بعشر مرات من p99 لصفحات المتجر (229ms)، فلا تُطلقها قراءة سليمة. */
const DEFAULT_RETRY_AFTER_MS = 3000;

export function readRetryConfig(
  env: Record<string, string | undefined> = process.env
): ReadRetryConfig {
  const flag = env.DB_READ_RETRY?.trim().toLowerCase();
  const parsed = Number(env.DB_READ_RETRY_AFTER_MS?.trim() || NaN);
  return {
    enabled: !(flag === "off" || flag === "false" || flag === "0"),
    afterMs:
      Number.isInteger(parsed) && parsed >= 250 && parsed < QUERY_HARD_TIMEOUT_MS
        ? parsed
        : DEFAULT_RETRY_AFTER_MS,
  };
}

/** كلمات SQL يليها قوس وليست دوالّ، ثم دوالّ مدمجة لا تكتب شيئاً. */
const SAFE_BEFORE_PAREN = new Set(
  (
    "select from where and or not in any all some exists on join lateral filter over as " +
    "when then else case using distinct by union intersect except having between like ilike with within group " +
    "count coalesce sum min max avg array_agg string_agg bool_and bool_or json_agg jsonb_agg " +
    "json_build_object jsonb_build_object jsonb_array_length jsonb_array_elements jsonb_typeof " +
    "to_char now date_trunc make_interval extract timezone date lower upper trim btrim ltrim rtrim " +
    "length left right substring substr replace regexp_replace concat split_part position nullif " +
    "greatest least round floor ceil ceiling abs cast numeric varchar char " +
    "array array_position array_length cardinality unnest row_number rank dense_rank lag lead first_value " +
    "percentile_cont percentile_disc mode generate_series similarity unaccent"
  ).split(" ")
);

const ROW_LOCK = /\bfor\s+(no\s+key\s+update|key\s+share|update|share)\b/i;

type Fragment = { strings?: unknown; args?: unknown };

/** جزء استعلام من postgres.js مدموج داخل آخر: نصّه جزء من العبارة الفعلية. */
function fragmentOf(value: unknown): { strings: readonly string[]; args: unknown[] } | null {
  if (!value || typeof value !== "object") return null;
  const { strings, args } = value as Fragment;
  if (!Array.isArray(strings) || !Array.isArray((strings as { raw?: unknown }).raw)) return null;
  return { strings: strings as string[], args: Array.isArray(args) ? args : [] };
}

function fullText(strings: readonly string[], args: readonly unknown[], depth = 0): string | null {
  if (depth > 8) return null;
  let text = strings[0] ?? "";
  for (let i = 1; i < strings.length; i++) {
    const nested = fragmentOf(args[i - 1]);
    if (nested) {
      const inner = fullText(nested.strings, nested.args, depth + 1);
      if (inner === null) return null;
      text += ` ${inner} `;
    } else {
      // قيمة مربوطة: لا تدخل نص العبارة، فلا تأثير لها على التصنيف.
      text += " ? ";
    }
    text += strings[i];
  }
  return text;
}

/** هل العبارة قراءةٌ يقيناً — نصّها الكامل بما فيه الأجزاء المدموجة؟ */
export function isRetryableRead(
  strings: readonly string[] | null,
  args: readonly unknown[]
): boolean {
  if (!strings || strings.length === 0) return false;
  const text = fullText(strings, args);
  if (text === null || classifyStatement([text]) !== "read" || ROW_LOCK.test(text)) return false;
  // `select … into جدول` ينشئ جدولاً.
  if (/\binto\b/i.test(text) || text.includes(";")) return false;
  for (const match of text.matchAll(/([a-z_"][\w."]*)\s*\(/gi)) {
    if (!SAFE_BEFORE_PAREN.has(match[1].toLowerCase())) return false;
  }
  return true;
}

/** أعطال الاتصال وحدها. خطأ في الاستعلام نفسه، أو مهلة خادم (57014)، لا يُعاد. */
const CONNECTION_ERRORS = new Set([
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "EAUTHTIMEOUT",
  "25P04",
  "57P01",
  "08P01",
  "08006",
  "08003",
]);

export function isConnectionFailure(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && CONNECTION_ERRORS.has(code);
}

const RESCUE_MAX_IN_FLIGHT = 12;
const RESCUE_REUSE_MS = 5000;
const RESCUE_CANCEL_GRACE_MS = 1500;

/**
 * عميل الإنقاذ: لا يمرّ عليه إلا قراءات معادة، فإتلافه لا يمسّ أي كتابة.
 * محدود السعة عمداً: تحت ضغط حقيقي على القاعدة لا نضاعف الحمل عليها.
 */
export class RescuePool {
  private client: SqlClient | null = null;
  private inFlight = 0;
  private lastUsedAt = 0;

  constructor(private readonly create: () => SqlClient) {}

  /** `null` = لا سعة، فلا إعادة محاولة. */
  run(build: (client: SqlClient) => unknown, budgetMs: number): Promise<unknown> | null {
    if (this.inFlight >= RESCUE_MAX_IN_FLIGHT) return null;
    // بعد خمول قد تكون المقابس ماتت مع تجميد الدالة: عميل جديد.
    if (this.client && this.inFlight === 0 && Date.now() - this.lastUsedAt > RESCUE_REUSE_MS) {
      this.discard(this.client);
    }
    const client = (this.client ??= this.create());
    const query = build(client) as PromiseLike<unknown> & { cancel?: () => void };
    this.inFlight += 1;
    this.lastUsedAt = Date.now();

    let kill: ReturnType<typeof setTimeout> | undefined;
    const cancel = setTimeout(() => {
      try {
        query.cancel?.();
      } catch {
        // الاتصال ميت أصلاً؛ الإتلاف أسفله يُنهي الانتظار.
      }
      kill = setTimeout(() => this.discard(client), RESCUE_CANCEL_GRACE_MS);
    }, Math.max(0, budgetMs));

    const done = () => {
      clearTimeout(cancel);
      clearTimeout(kill);
      this.inFlight -= 1;
      this.lastUsedAt = Date.now();
    };
    return Promise.resolve(query).then(
      (rows) => {
        done();
        return rows;
      },
      (error) => {
        done();
        throw error;
      }
    );
  }

  private discard(client: SqlClient): void {
    if (this.client === client) this.client = null;
    void Promise.resolve(client.end({ timeout: 0 })).catch(() => {});
  }
}

type Thenable = { then: (...args: unknown[]) => unknown };

/**
 * يربط `then` لاستعلام قراءة بإعادة المحاولة. كسولٌ مثل postgres.js: لا شيء
 * يبدأ قبل أول `then`، ونداءات `then` المتعددة تتشارك نفس النتيجة.
 */
export function withReadRetry<T>(
  query: T,
  options: {
    config: ReadRetryConfig;
    /** ينهي المحاولة الأولى ويحرّر اتصالها بعد أن فازت الثانية. */
    abandonFirst: () => void;
    retry: (budgetMs: number) => Promise<unknown> | null;
  }
): T {
  const target = query as unknown as Thenable;
  const firstThen = target.then;
  let outcome: Promise<unknown> | undefined;

  const start = () =>
    new Promise<unknown>((resolve, reject) => {
      const startedAt = Date.now();
      let settled = false;
      let retried = false;
      let first: "pending" | "failed" = "pending";
      let second: "none" | "pending" | "failed" = "none";
      let firstError: unknown;

      const log = (reason: string, result: string) =>
        console.log(
          `[db-resilience] read-retry ${JSON.stringify({ reason, result, ms: Date.now() - startedAt })}`
        );

      /** مرة واحدة على الأكثر، مهما كان السبب. */
      const launch = (reason: string): boolean => {
        if (retried || settled) return false;
        retried = true;
        clearTimeout(timer);
        let attempt: Promise<unknown> | null = null;
        try {
          attempt = options.retry(QUERY_HARD_TIMEOUT_MS - (Date.now() - startedAt));
        } catch {
          attempt = null;
        }
        if (!attempt) return false;
        second = "pending";
        attempt.then(
          (rows) => {
            if (settled) return;
            settled = true;
            log(reason, "recovered");
            resolve(rows);
            if (first === "pending") options.abandonFirst();
          },
          (error) => {
            second = "failed";
            if (settled || first === "pending") return;
            settled = true;
            log(reason, "failed");
            reject(firstError ?? error);
          }
        );
        return true;
      };

      const timer = setTimeout(() => launch("slow"), options.config.afterMs);

      Reflect.apply(firstThen, target, [
        (rows: unknown) => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          resolve(rows);
        },
        (error: unknown) => {
          first = "failed";
          firstError = error;
          if (settled) return;
          if (second === "pending") return;
          if (isConnectionFailure(error) && launch("connection")) return;
          clearTimeout(timer);
          settled = true;
          reject(error);
        },
      ]);
    });

  Object.defineProperty(target, "then", {
    configurable: true,
    writable: true,
    value: (...args: unknown[]) => {
      outcome ??= start();
      return Reflect.apply(Promise.prototype.then, outcome, args);
    },
  });
  return query;
}
