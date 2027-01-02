import postgres from "postgres";
import {
  ConnectionGuard,
  QUERY_HARD_TIMEOUT_MS,
  classifyStatement,
  readDbResilienceConfig,
  type StatementKind,
} from "@/lib/dbResilience";
import {
  RescuePool,
  isRetryableRead,
  readRetryConfig,
  withReadRetry,
} from "@/lib/dbReadRetry";

type SqlClient = ReturnType<typeof postgres>;

// حد زمني حقيقي لكل استعلام على مستوى العميل (QUERY_HARD_TIMEOUT_MS = 10s،
// معرَّف في dbResilience.ts لأن مهلة تصريف العميل المُقاعَد تُحسب منه) —
// أقصر من مهلة safeQuery (15 ثانية) حتى يعمل هذا أولاً دائماً.

/**
 * مدّة عقد الكتابة لعبارة مفردة خارج أي معاملة (38 عبارة في المشروع:
 * تعديلات لوحة الإدارة، علامات إرسال بيعة Meta، أحداث القياس...).
 *
 * العبارة المفردة معاملةٌ ضمنية بنفسها، فمصيرها على مقبس ميت مجهول **قبل**
 * أي إتلاف من جانبنا، لا بسببه. لذلك يكفي أن تُحمى ما دامت لها أملٌ في
 * الحسم: إلغاؤها يُطلَب عند 10 ثوان، ويردّ خادم حيّ بعدها بجزء من ثانية.
 * وبعد ذلك يتوقّف العقد عن منع الاستعادة — وإلا لأقفلت كتابةٌ واحدة
 * معلَّقة كل قراءات تلك النسخة إلى الأبد، وهو العطل نفسه الذي نحاول
 * إنهاءه.
 *
 * ولماذا 20 ثانية لا 13: لأن القراءة تُصعِّد عند 13 ثانية بالضبط
 * (10 + مهلة السماح). فلو كان عقد الكتابة 13 ثانية أيضاً، لانتهت حمايةُ
 * كتابةٍ بدأت في نفس اللحظة **عند** لحظة التصعيد نفسها — فتُقطَع. هذه
 * ليست حالة نظرية: كتابة وقراءة في نفس الطلب تبدآن في نفس المللي ثانية.
 * فالعقد أطول من نقطة التصعيد بسبع ثوان، فلا تتزامن النهايتان أبداً.
 */
const WRITE_STATEMENT_LEASE_MS = 20000;

/**
 * مدّة عقد الكتابة لمعاملة `sql.begin` — وهي مسار الطلبيات والمخزون
 * وتأكيد البيعة. أطول بكثير، ومبنيّة على قياس لا على تقدير:
 * `transaction_timeout = 45s` على دور `postgres` في الإنتاج، أي أن
 * الخادم نفسه يرفض إبقاء أي معاملة بعد 45 ثانية. فعند 75 ثانية يكون قد
 * وقع أحدُ أمرين لا ثالث: الخادم أنهى المعاملة وأرجعها (النتيجة معروفة:
 * فشل)، أو المقبس ميت والنتيجة مجهولة أصلاً. فالإتلاف بعدها لا يمكن أن
 * يُحوِّل نجاحاً إلى مجهول.
 *
 * و`DB_TRANSACTION_LEASE_MS=off` يُعيد المنع المطلق بلا موعد نهاية.
 */
const DEFAULT_TRANSACTION_LEASE_MS = 75000;

function readTransactionLeaseMs(
  raw: string | undefined = process.env.DB_TRANSACTION_LEASE_MS
): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_TRANSACTION_LEASE_MS;
  if (raw.trim().toLowerCase() === "off") return Number.POSITIVE_INFINITY;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 600000)
    return DEFAULT_TRANSACTION_LEASE_MS;
  return parsed;
}

type CancellableQuery = {
  then?: unknown;
  cancel?: () => void;
};

/**
 * السبب الجذري المُثبَت لانهيار الموقع تحت الضغط: safeQuery كان يستعمل
 * Promise.race، وهي صيغة **تتخلّى** عن الاستعلام عند انتهاء المهلة ولا
 * تُلغيه. postgres.js لا يعلم بذلك إطلاقاً — يبقى يعتبر الاتصال «مشغولاً
 * باستعلام جارٍ» ولا يُعيده إلى المجمّع أبداً. مع كل مهلة يُحجز اتصال من
 * أصل max حجزاً دائماً؛ وبعد max مهلات تكون نسخة الخادم قد فقدت مجمّعها
 * بالكامل وهي **لا تزال ساخنة وتستقبل الزبناء**، فتنتهي كل طلباتها اللاحقة
 * بالمهلة نفسها. هذا ما كان يجعل العطل «متقطّعاً»: نسخة مسمومة ترد بصفحة
 * عطل وأخرى سليمة ترد بالصفحة كاملة، في نفس اللحظة وعلى نفس الرابط.
 *
 * الإصلاح هنا يربط كل استعلام بحد زمني يستدعي query.cancel() الحقيقي من
 * postgres.js. هذه الدالة تُغطّي الحالتين معاً (راجع cancel() في
 * node_modules/postgres/src/index.js):
 *   - استعلام ما زال في طابور العميل ينتظر اتصالاً حراً (وهي حالتنا
 *     بالضبط عند إشباع المجمّع): يُحذَف من الطابور ويُرفَض فوراً بـ57014.
 *   - استعلام يُنفَّذ فعلاً على الخادم: يُفتح اتصال إلغاء حقيقي لإيقافه.
 * في الحالتين يُرفَض الوعد فعلياً، فيُحرِّر postgres.js الاتصال ويعيده
 * للمجمّع، ويلتقط catch الموجود أصلاً في safeQuery/catalog.ts الخطأ
 * فيُرجع البيانات الاحتياطية كما كان مصمَّماً — بدل تسميم المجمّع.
 *
 * لماذا نُرقِّع then() بدل استدعائه مباشرة: postgres.js يستعمل نفس نوع
 * Query لأجزاء الاستعلام (fragments) مثل sql`order by sale_price asc` في
 * catalog.ts. هذه الأجزاء تُدمَج داخل استعلام آخر عبر `instanceof Query`
 * وقراءة strings/args (types.js:110) ولا يُستدعى then() عليها أبداً.
 * التسليح عند أول then()/catch() فقط يضمن أن الأجزاء لا تُسلَّح ولا
 * تُنفَّذ كاستعلامات مستقلة — وهو ما كان سيحدث لو استدعينا then() مباشرة.
 */
function boundQueryLifetime<T>(
  query: T,
  kind: StatementKind,
  client: SqlClient,
  control: { expire?: () => void } = {}
): T {
  const pending = query as CancellableQuery | null;
  if (
    !pending ||
    typeof pending.cancel !== "function" ||
    typeof pending.then !== "function"
  ) {
    return query;
  }

  const originalThen = pending.then as (...args: unknown[]) => unknown;
  const cancel = pending.cancel.bind(pending);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let escalationTimer: ReturnType<typeof setTimeout> | undefined;
  let armed = false;
  let resolved = false;
  let expired = false;
  let releaseWriteLease: () => void = () => {};
  let untrack: () => void = () => {};

  const disarm = () => {
    resolved = true;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (escalationTimer) {
      clearTimeout(escalationTimer);
      escalationTimer = undefined;
    }
  };

  // بدء الاستعلام وانتهاؤه هما «النشاط» الذي يقيس به الحارس الخمول، ومنهما
  // تُحسب مهلة تصريف هذا العميل إن قوعِد والاستعلام جارٍ عليه.
  const onSettled = () => {
    disarm();
    releaseWriteLease();
    untrack();
  };

  const arm = () => {
    if (armed) return;
    armed = true;
    untrack = dbGuard.trackQuery(client);

    // عبارة كتابة تأخذ عقداً على **نفس العميل** الذي بُنيت عليه: فلا
    // يمكن لإتلافٍ سببه تعليق قراءةٍ أخرى أن يقطعها. وهذا هو ما كان
    // ناقصاً: العقد كان على `sql.begin` وحدها، فبقيت 38 عبارة كتابة
    // مفردة بلا أي حماية من إتلاف يأتي من مسار القراءة.
    if (kind === "write") {
      const lease = dbGuard.leaseForClient(client, WRITE_STATEMENT_LEASE_MS);
      releaseWriteLease = lease.release;
    }

    const expire = () => {
      if (resolved || expired) return;
      expired = true;
      clearTimeout(timer);
      timer = undefined;
      try {
        cancel();
      } catch {
        // cancel() نفسه قد يفشل لو كان الاتصال قد مات أصلاً — لا يهم،
        // المقصود ألا يبقى الاتصال محجوزاً، وهذا يتحقق في الحالتين.
      }

      // ⚠️ الفجوة التي كشفها عطل 20 أكتوبر: cancel() لا يرفض الوعد محلياً
      // إلا إذا كان الاستعلام ما زال في طابور العميل. أما استعلام أُرسل
      // فعلاً على مقبس ميت، فـcancel() يفتح اتصالاً جديداً ثم ينتظر رداً
      // لن يأتي — فيبقى الوعد معلَّقاً إلى سقف 300 ثانية، وتبقى عملية
      // تجديد الكاش في الخلفية (waitUntil) تُمسك النسخة كلها معه.
      // فنمنح cancel() مهلة قصيرة ليعمل كما ينبغي، ثم إن كان الوعد ما
      // زال معلَّقاً نُقرّ بأن الاتصال ميت فيُقاعَد **هذا** العميل: لا
      // يستقبل استعلاماً جديداً، وما يجري عليه سليماً يكتمل، والمعلَّق
      // يُرفَض عند انتهاء التصريف — راجع dbResilience.ts. ولا يُقاعَد شيء
      // وهناك معاملة كتابة جارية.
      // ⚠️ القراءة وحدها تُصعِّد. عبارة الكتابة لا تُتلف العميل بنفسها
      // أبداً: إلغاؤها عند 10 ثوان يُنهيها على خادم حيّ بإرجاع مؤكَّد
      // (57014)، وعلى مقبس ميت لا نضيف إليها شيئاً بالإتلاف. فلا يجوز
      // أن تكون الكتابة هي من يُطلق إتلافاً قد يمسّ كتابةً أخرى.
      if (kind === "read") {
        escalationTimer = setTimeout(() => {
          escalationTimer = undefined;
          if (resolved) return;
          dbGuard.noteHangEscalation("query-hang-after-cancel", client);
        }, readDbResilienceConfig().escalateGraceMs);
      }
    };
    timer = setTimeout(expire, QUERY_HARD_TIMEOUT_MS);
    // إعادة المحاولة (القراءة وحدها) تُنهي الأولى مبكراً إن فازت الثانية.
    control.expire = expire;

    // تنظيف المؤقّت عند انتهاء الاستعلام نجاحاً أو فشلاً. نستعمل then
    // الأصلي (قبل الترقيع) لتفادي أي تسلسل لا نهائي، وكلا المُعالِجَين
    // يُعيد undefined فلا ينشأ رفض غير مُلتقَط من هذا الفرع.
    Reflect.apply(originalThen, pending, [onSettled, onSettled]);
  };

  Object.defineProperty(pending, "then", {
    configurable: true,
    writable: true,
    value: function patchedThen(...args: unknown[]) {
      arm();
      return Reflect.apply(originalThen, pending, args);
    },
  });

  return query;
}

// نتفادى فتح اتصال جديد بقاعدة البيانات مع كل إعادة تحميل ساخنة (hot reload)
// أثناء التطوير عبر تخزين **الحارس** في global. كان المحفوظ سابقاً هو
// العميل نفسه؛ وبعد أن صار العميل قابلاً لإعادة الإنشاء، حفظُه في مكان
// ثانٍ يعني مرجعاً قديماً ينجو من الإتلاف — فنحفظ مالكه بدلاً منه.
declare global {
  var __tayssirDbGuard: ConnectionGuard | undefined;
}

/**
 * الحارس هو المالك الوحيد لعميل postgres.js: هو من يُنشئه، وهو وحده من
 * يُتلفه ويُعيد إنشاءه. لا نسخة ثانية محفوظة إلى جانبه — فمرجع قديم
 * محفوظ في مكان آخر هو بالضبط ما يُفرِغ إعادة الإنشاء من معناها.
 */
export const dbGuard: ConnectionGuard =
  globalThis.__tayssirDbGuard ?? new ConnectionGuard({ create: createClient });

if (process.env.NODE_ENV !== "production") {
  globalThis.__tayssirDbGuard = dbGuard;
}

// إنشاء العميل الحقيقي مؤجَّل حتى أول استعلام فعلي، بدل وقت استيراد هذا
// الملف. هذا يسمح بنجاح `next build` (الذي يُحمِّل كل الصفحات لجمع بياناتها
// حتى الصفحات التي لن تُستدعى فيها أي دالة sql فعلياً) حتى بدون DATABASE_URL،
// بينما تبقى أي محاولة استعلام حقيقي بدونه تفشل بنفس الرسالة كما كانت.
function getClient(): SqlClient {
  return dbGuard.current();
}

function createClient(): SqlClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL غير معرَّف. أضفه في ملف .env.local (انظر .env.example للتفاصيل)."
    );
  }

  let client: SqlClient;
  try {
    client = buildClient(connectionString);
  } catch (err) {
    // postgres() يتحقق من صيغة connectionString فوراً عند الإنشاء ويرمي
    // TypeError خام (ERR_INVALID_URL) لو كانت القيمة موجودة لكن مشوَّهة
    // (مثلاً مقتطف ناقص من رابط اتصال Supabase pooler، بلا "postgres://").
    // هذا الاستثناء الخام هو ما كان يُسقط build/"Collecting page data"
    // بأكمله لأي صفحة تُنفِّذ استعلاماً حقيقياً وقت البناء (/admin/reports
    // كانت أول صفحة تصله فترتيب الفحص) — بدل رسالة عربية واضحة قابلة
    // للالتقاط بنفس أسلوب حالة "غير معرَّف" أعلاه. لا نُغيّر هنا أي سلوك
    // حقيقي وقت التشغيل (استعلام حقيقي بـconnectionString صحيح لم يتأثر
    // إطلاقاً)، فقط نُترجم فشل الصياغة إلى نفس نوع الخطأ الآمن.
    throw new Error(
      `DATABASE_URL موجود لكن صيغته غير صالحة كرابط اتصال Postgres. تحقّق من القيمة فمتغيّرات البيئة (السبب الأصلي: ${
        err instanceof Error ? err.message : String(err)
      }).`
    );
  }

  return client;
}

/**
 * ## السبب الجذري للصفحات التي تعلق 10 ثوانٍ وأكثر — ولماذا عميلان
 *
 * postgres.js يرسل استعلاماً ثانياً على اتصال ينتظر جواب الأول (pipelining)
 * كلما زادت الاستعلامات المتزامنة عن عدد الاتصالات. ومُجمِّع Supabase بنمط
 * المعاملة يُحرّر اتصال الخادم عند **أول** ReadyForQuery، فيضيع جواب الثاني
 * ويبقى معلَّقاً إلى أن نُلغيه. أُعيد إنتاجه على مُجمِّع المعاينة الحقيقي:
 * 10 دفعات من 10 علقت بالقيمة الافتراضية (100) و9 من 10 بالقيمة 1، وصفر
 * بالقيمة 0 (docs/db-connection-resilience.md).
 *
 * ⚠️ لكن `max_pipeline: 0` على عميل واحد **يُوقف كل الطلبيات**: postgres.js
 * يحجز اتصال `sql.begin` خلف نفس الشرط، فتفشل كل معاملة بـ
 * UNSAFE_TRANSACTION. لذلك تجري المعاملات على عميل مرافق بالإعداد المعتاد.
 * وهو آمن هناك: اتصال المعاملة محجوز لها وحدها، والمُجمِّع لا يُحرّره قبل
 * COMMIT. ولا يُفتح إلا عند أول معاملة.
 *
 * `DB_MAX_PIPELINE=100` يُعيد السلوك السابق حرفياً (عميل واحد) بلا كود.
 */
const DEFAULT_MAX_PIPELINE = 100;

function readMaxPipeline(raw: string | undefined = process.env.DB_MAX_PIPELINE): number {
  if (raw === undefined || raw.trim() === "") return 0;
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= DEFAULT_MAX_PIPELINE ? parsed : 0;
}

function buildClient(connectionString: string): SqlClient {
  const maxPipeline = readMaxPipeline();
  const client = openClient(connectionString, maxPipeline);
  if (maxPipeline > 0) return client;

  let transactions: SqlClient | undefined;
  const endStatements = client.end;
  // نُبدّل على نفس الكائن: الحارس يبقى يملك عميلاً واحداً يُقاعَد ويُغلَق
  // كوحدة، وعقود الكتابة فيه تبقى كما هي.
  return Object.assign(client, {
    begin: (...args: unknown[]) => {
      transactions ??= openClient(connectionString, DEFAULT_MAX_PIPELINE);
      return (transactions as unknown as Record<string, BeginFn>).begin(...args);
    },
    end: async (options?: { timeout?: number }) => {
      await Promise.all([endStatements.call(client, options), transactions?.end(options)]);
    },
  }) as SqlClient;
}

function openClient(connectionString: string, maxPipeline: number, max = 5): SqlClient {
  return postgres(connectionString, {
    max,
    // موجود في postgres.js وغائب عن تعريف أنواعه.
    ...({ max_pipeline: maxPipeline } as object),
    idle_timeout: 20,
    // القيمة الافتراضية فـpostgres.js هي 30 ثانية — أطول من مهلة تنفيذ أي
    // Vercel Serverless Function عادةً (10 ثوان فـHobby). إذا كانت قاعدة
    // البيانات الحقيقية غير قابلة للوصول أو بطيئة (شبكة، Supabase متوقف
    // مؤقتاً، إعداد pooler خاطئ)، الاتصال يبقى معلَّقاً بصمت لحد 30 ثانية
    // بدل أن يفشل بسرعة — فتُقتَل الصفحة كاملة بـtimeout من Vercel نفسه قبل
    // ما يوصل الخطأ حتى إلى try/catch فـsafeQuery()، فلا تشتغل أبداً آلية
    // التراجع للبيانات المحلية الاحتياطية (preview) المصمَّمة أصلاً لهذه
    // الحالة بالضبط. مهلة قصيرة هنا تضمن فشلاً سريعاً يُفعِّل ذلك التراجع
    // فعلياً بدل صفحة معلَّقة بلا أي رد.
    connect_timeout: 5,
    // اتصال طويل العمر خلف pooler بنمط transaction قد يُصبح «قديماً» بصمت
    // (الـpooler أعاد تدوير الاتصال الحقيقي خلفه، أو أُغلق من الطرف الآخر
    // بلا إشعار). بلا سقف لعمر الاتصال، تبقى نسخة الخادم الساخنة تحاول
    // استعمال اتصال ميت إلى الأبد. نصف ساعة سقف آمن: أطول بكثير من عمر أي
    // طلب فعلي، وأقصر بكثير من عمر نسخة lambda ساخنة.
    max_lifetime: 60 * 30,
    // ⚠️ connect_timeout يحدّ فقط من مدة الوصول إلى ReadyForQuery (فتح
    // اتصال TCP + مصافحة بروتوكول Postgres/المصادقة) — بمجرد اكتمال
    // الاتصال، لا يحدّ من مدة تنفيذ أي استعلام لاحق على الخادم إطلاقاً.
    // بدون statement_timeout، استعلام "عالق" بعد اتصال ناجح (تحميل زائد
    // على Supabase، pooler متأخر، قفل صف...) يبقى معلَّقاً بلا أي حد زمني
    // — لا يُرفَض ولا يُنفَّذ أبداً، فلا catch فـsafeQuery() ولا try/catch
    // الداخلي فـcatalog.ts يُفعَّلان أبداً، وتتعلَّق الصفحة كاملة حتى يقتلها
    // Vercel نفسه (أو لا يقتلها، فيبقى الزائر أمام صفحة معلَّقة بلا أي رد).
    // هذا اكتشاف حقيقي وسبب جذري مؤكَّد لعطل شبه-توقف الموقع فـProduction —
    // وليس افتراضاً: أُعيد إنتاجه محلياً (قفل ACCESS EXCLUSIVE يدوي على
    // جدول حقيقي أثناء طلب صفحة فعلي) قبل هذا الإصلاح، وتأكَّد أن الصفحة
    // تتعلَّق فعلاً بلا حد زمني، ثم تأكَّد أن هذا السطر وحده يحلّه.
    connection: {
      statement_timeout: 8000,
    },
    // postgres.js يُعِدّ (PREPARE) كل استعلام افتراضياً ويُخزِّن اسمه على
    // اتصال TCP الحالي ليعيد استعماله لاحقاً. هذا يفشل بشكل متقطّع خلف أي
    // pooler على مستوى المعاملة (transaction pooling، كما في Supabase
    // Transaction Pooler / PgBouncer pool_mode=transaction): الـpooler قد
    // يُبدِّل اتصال Postgres الحقيقي خلف نفس مقبس postgres.js بين معاملة
    // وأخرى، فيحاول العميل إعادة استعمال اسم prepared statement غير موجود
    // فعلاً على الاتصال الجديد → "prepared statement ... does not exist".
    // عطّلناه هنا نهائياً (غير مشروط بنوع الاتصال) لأنه لا ضرر منه على
    // اتصال مباشر أيضاً، وهذا هو الإعداد الموصى به رسمياً من توثيق
    // postgres.js وSupabase عند استعمال أي pooler بنمط transaction.
    prepare: false,
    types: {
      // postgres.js يُعيد bigint (المستعمل لكل الأعمدة id في هذا المشروع)
      // كنص افتراضياً تفادياً لفقدان الدقة مع أرقام ضخمة جداً. حجم بياناتنا
      // صغير (لن يقترب أبداً من حدود Number.MAX_SAFE_INTEGER)، لذا نحوّله
      // إلى رقم JS مباشرة ليطابق فعلياً أنواع TypeScript المُعلَنة (number)
      // بدل أن تكذب هذه الأنواع على القيمة الحقيقية وقت التنفيذ.
      bigint: {
        to: 20,
        from: [20],
        serialize: (x: number) => String(x),
        parse: (x: string) => Number(x),
      },
    },
  });
}

/** اتصالات إعادة المحاولة: للقراءة وحدها، ولا تُفتح إلا عند الحاجة. */
const rescuePool = new RescuePool(() => openClient(process.env.DATABASE_URL!, 0, 3));

/**
 * الأجزاء الثابتة من قالَب الوسم، إن كان النداء قالَباً أصلاً. نداءات
 * `sql(rows, ...cols)` و`sql("identifier")` ليست قوالب ولا تُنتج Query،
 * فتُرجِع null وتُصنَّف كتابةً تحفُّظاً — بلا أي أثر، لأنها لا تُسلَّح.
 */
function templateStringsOf(first: unknown): readonly string[] | null {
  if (!Array.isArray(first)) return null;
  const raw = (first as { raw?: unknown }).raw;
  if (!Array.isArray(raw)) return null;
  return first.filter((part): part is string => typeof part === "string");
}

export const sql: SqlClient = new Proxy(function () {} as unknown as SqlClient, {
  apply(_target, _thisArg, args) {
    const client = getClient();
    // كل استعلام يمرّ من هنا (sql`...` في 47 ملفاً) يخرج مربوطاً بحد زمني
    // يُلغيه فعلياً بدل تركه يحجز اتصالاً إلى الأبد. أجزاء الاستعلام
    // (fragments) تمرّ من هنا أيضاً لكنها لا تُسلَّح لأنها لا تُنتظَر أبداً.
    const strings = templateStringsOf(args[0]);
    const control: { expire?: () => void } = {};
    const build = (on: SqlClient) => (on as unknown as (...a: unknown[]) => unknown)(...args);
    const query = boundQueryLifetime(build(client), classifyStatement(strings), client, control);

    // إعادة محاولة واحدة للقراءة المؤكَّدة وحدها — راجع dbReadRetry.ts.
    // أجزاء الاستعلام لا تبدأ بـselect غالباً، وإن بدأت فلا أثر: لا `then` لها.
    const config = readRetryConfig();
    if (!config.enabled || !isRetryableRead(strings, args.slice(1))) return query;
    return withReadRetry(query, {
      config,
      abandonFirst: () => control.expire?.(),
      retry: (budgetMs) => rescuePool.run(build, budgetMs),
    });
  },
  get(_target, prop, receiver) {
    if (prop === "begin") return guardedBegin;
    const client = getClient();
    const value = Reflect.get(client as object, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

type BeginFn = (...args: unknown[]) => Promise<unknown>;

/**
 * كل معاملة تمرّ من `sql.begin` تُعلِن نفسها للحارس من بدايتها إلى
 * نهايتها. هذا هو ما يجعل إعادة إنشاء العميل آمنة على الطلبيات: ما دامت
 * معاملة كتابة واحدة جارية، لا يُتلَف العميل إطلاقاً — فلا يمكن لأي
 * آلية في هذا الملف أن تُحوِّل COMMIT مُرسَلاً إلى نتيجة مجهولة.
 *
 * ونعدّ كل معاملة كتابةً بلا استثناء (ولا نحاول تمييز معاملات القراءة):
 * الخطأ في جانب الحَذَر هنا ثمنه تأجيل إتلاف ثوانٍ، وفي الجانب الآخر
 * ثمنه طلبية.
 *
 * ملاحظة مقصودة: الاستعلامات **داخل** المعاملة تُنفَّذ على كائن `trx`
 * الذي يُمرِّره postgres.js، لا على هذا الوكيل — فلا تمرّ من
 * boundQueryLifetime ولا تُلغى من جانبنا. حدّها هو مهلة الخادم
 * (statement_timeout) وانهيار الاتصال، وهذا بنفسه قرار سلامة: إلغاء
 * استعلام داخل معاملة كتابة من جانب العميل كان سيترك المعاملة في حالة
 * نصفية.
 */
const guardedBegin: BeginFn = function guardedBegin(...args: unknown[]) {
  // العميل وقفله في عملية واحدة: المعاملة تجري على نفس العميل الذي
  // رُفع عدّاده بعينه، لا على «العميل الحالي» أيّاً كان وقت الإنهاء.
  const lease = dbGuard.leaseForWrite(readTransactionLeaseMs());
  const begin = (lease.client as unknown as Record<string, BeginFn>).begin.bind(
    lease.client
  );
  try {
    return Promise.resolve(begin(...args)).then(
      (value) => {
        lease.release();
        return value;
      },
      (error) => {
        lease.release();
        throw error;
      }
    );
  } catch (error) {
    // begin() قد يرمي تزامنياً (مثلاً عميل أُتلف) — بلا هذا لبقي القفل
    // مرفوعاً إلى الأبد ولمُنع كل إتلاف لاحق.
    lease.release();
    throw error;
  }
};
