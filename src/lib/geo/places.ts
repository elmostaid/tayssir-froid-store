/**
 * قاموس الأماكن المغربية — للتحليل فقط.
 *
 * **لا يُكتب شيء من هنا في الطلبية أبداً.** `orders.customer_city` يبقى كما
 * كتبه الزبون أو المدير؛ هذا الملف يقول فقط كيف تُقرأ تلك الكتابة: أي
 * جهة، وأي مدينة/إقليم، وأي قرية أو جماعة إن عُرفت.
 *
 * ## المستويات
 *
 * جهة (12 جهة رسمية) ← مدينة/إقليم ← مكان (قرية، جماعة، حي معروف). المكان
 * اختياري: كتابة «تطوان» وحدها تُقرأ «تطوان (المركز)».
 *
 * ## الثقة
 *
 * - `exact`   الكتابة كلها اسمٌ معروف (بعد التطبيع وحذف كلمات مثل «مدينة»).
 * - `partial` الاسم المعروف موجود داخل كتابة أطول («فاس بنسودا»، «تازارين
 *             زاكورة»). يُحتسَب في التحليل، ويظهر في المراجعة للتأكيد.
 * - `ambiguous` الكتابة تطابق مدينتين مختلفتين: لا تُنسب لأي منهما حتى تقرّر.
 * - `placeholder` قيمة بلا معنى («المغرب»، «352»، «.....»).
 * - `unknown` لا تطابق شيئاً.
 *
 * الغامض والمجهول والقيم الفارغة تذهب لطابور المراجعة اليدوية ولا تُدمج
 * تلقائياً مع أي مكان. قرار المراجعة يُحفظ في `place_aliases` ويغلب القاموس.
 *
 * الأنماط تُكتب بنفس التطبيع الذي تمرّ به الكتابة الخام (normLetters):
 * حروف صغيرة، إ/أ/آ ← ا، ى ← ي، ة ← ه، بلا تشكيل.
 */

export type RegionCode =
  | "tth" | "ori" | "fme" | "rsk" | "bmk" | "cas" | "msa" | "dta" | "sms" | "gon" | "lsh" | "ddo";

export const REGIONS: Record<RegionCode, string> = {
  tth: "طنجة–تطوان–الحسيمة",
  ori: "الشرق",
  fme: "فاس–مكناس",
  rsk: "الرباط–سلا–القنيطرة",
  bmk: "بني ملال–خنيفرة",
  cas: "الدار البيضاء–سطات",
  msa: "مراكش–آسفي",
  dta: "درعة–تافيلالت",
  sms: "سوس–ماسة",
  gon: "كلميم–واد نون",
  lsh: "العيون–الساقية الحمراء",
  ddo: "الداخلة–وادي الذهب",
};

export const REGION_ORDER = Object.keys(REGIONS) as RegionCode[];

type LocalityDef = { code: string; name: string; patterns: string[] };
type CityDef = {
  code: string;
  name: string;
  region: RegionCode;
  /** أسماء وكتابات المدينة نفسها (عربية وفرنسية وأخطاء شائعة). */
  patterns: string[];
  localities?: LocalityDef[];
};

const L = (code: string, name: string, ...patterns: string[]): LocalityDef => ({ code, name, patterns });

export const CITIES: CityDef[] = [
  // طنجة–تطوان–الحسيمة
  { code: "tetouan", name: "تطوان", region: "tth", patterns: ["تطوان", "tetouan", "tetuan"] },
  { code: "martil", name: "مرتيل", region: "tth", patterns: ["مرتيل", "martil"] },
  { code: "mdiq", name: "المضيق", region: "tth", patterns: ["المضيق", "mdiq"] },
  { code: "fnideq", name: "الفنيدق", region: "tth", patterns: ["فنيدق", "fnideq"] },
  { code: "ouedlaou", name: "واد لاو", region: "tth", patterns: ["واد لاو", "وادي لاو", "oued laou"] },
  {
    code: "chefchaouen", name: "شفشاون", region: "tth", patterns: ["شفشاون", "الشاون", "شاون", "chefchaouen", "chaouen"],
    localities: [
      L("chefchaouen.babberred", "باب برد", "باب برد", "bab berred", "bab bered", "bab berret"),
      L("chefchaouen.bnirzine", "بني رزين", "بني رزين"),
      L("chefchaouen.jebha", "الجبهة", "الجبهه"),
      L("chefchaouen.tanndit", "تانديت", "تانديت"),
      L("chefchaouen.assazag", "اسازاك", "اسازاك"),
      L("chefchaouen.stehat", "سطيحات", "سطيحات"),
      L("chefchaouen.bouahmed", "بوأحمد", "بو احمد", "بواحمد اقليم الشاون", "bo ahmed", "bou ahmed"),
      L("chefchaouen.bniahmed", "بني أحمد", "بني احمد اقليم الشاون", "بني احمد اقليم شفشاون"),
    ],
  },
  { code: "tanger", name: "طنجة", region: "tth", patterns: ["طنجه", "طنجة", "tanger", "tangier"] },
  { code: "asilah", name: "أصيلة", region: "tth", patterns: ["اصيله", "اصيلا", "asilah", "asila"] },
  { code: "larache", name: "العرائش", region: "tth", patterns: ["العرائش", "larache"] },
  { code: "ksarkebir", name: "القصر الكبير", region: "tth", patterns: ["القصر الكبير", "ksar el kebir", "ksar kebir"] },
  { code: "ksarsghir", name: "القصر الصغير", region: "tth", patterns: ["قصر الصغير", "ksar sghir"] },
  {
    code: "hoceima", name: "الحسيمة", region: "tth", patterns: ["الحسيمه", "حسيمه", "hoceima"],
    localities: [L("hoceima.imzouren", "إمزورن", "امزورن", "امزرون", "imzouren")],
  },
  { code: "ouazzane", name: "وزان", region: "tth", patterns: ["وزان", "ouazzane", "ouezzane"] },
  // الشرق
  {
    code: "nador", name: "الناظور", region: "ori", patterns: ["الناظور", "ناظور", "الناضور", "ناضور", "nador"],
    localities: [
      L("nador.bnienssar", "بني أنصار", "بني انصار"),
      L("nador.laaroui", "العروي", "العروي"),
      L("nador.zaio", "زايو", "زايو", "zaio"),
    ],
  },
  { code: "driouch", name: "الدريوش", region: "ori", patterns: ["الدريوش", "driouch", "ميضار", "midar"] },
  { code: "berkane", name: "بركان", region: "ori", patterns: ["بركان", "berkane"] },
  { code: "ahfir", name: "أحفير", region: "ori", patterns: ["احفير", "ahfir"] },
  { code: "oujda", name: "وجدة", region: "ori", patterns: ["وجده", "oujda"] },
  {
    code: "jerada", name: "جرادة", region: "ori", patterns: ["جراده", "jerada"],
    localities: [
      L("jerada.ainbnimathar", "عين بني مطهر", "عين بني مطهر"),
      L("jerada.hassiblal", "حاسي بلال", "حاسي بلال"),
    ],
  },
  {
    code: "figuig", name: "فكيك / بوعرفة", region: "ori", patterns: ["بوعرفه", "bouarfa", "فكيك", "figuig"],
    localities: [
      L("figuig.tendrara", "تندرارة", "تندراره", "تندرارا", "tendrara"),
      L("figuig.bnitadjit", "بني تجيت", "بني تجيت"),
      L("figuig.bouanane", "بوعنان", "بوعنان"),
    ],
  },
  { code: "taourirt", name: "تاوريرت", region: "ori", patterns: ["تاوريرت", "taourirt"] },
  { code: "guercif", name: "جرسيف", region: "ori", patterns: ["جرسيف", "كرسيف", "guercif"] },
  // فاس–مكناس
  { code: "fes", name: "فاس", region: "fme", patterns: ["فاس", "fes", "fez"] },
  { code: "meknes", name: "مكناس", region: "fme", patterns: ["مكناس", "meknes"], localities: [L("meknes.boufakrane", "بوفكران", "بوفكران", "boufakrane")] },
  { code: "zerhoun", name: "مولاي إدريس زرهون", region: "fme", patterns: ["زرهون", "zerhoun", "zarhoun", "zarhone", "moulay idriss"] },
  {
    code: "taza", name: "تازة", region: "fme", patterns: ["تازه", "taza"],
    localities: [L("taza.aknoul", "أكنول", "اكنول", "aknoul"), L("taza.tahla", "تاهلة", "تاهله", "تاهلا", "tahla")],
  },
  {
    code: "taounate", name: "تاونات", region: "fme", patterns: ["تاونات", "تونات", "taounate"],
    localities: [L("taounate.ghafsai", "غفساي", "غفساي", "غفشاي", "ghafsai")],
  },
  { code: "boulemane", name: "بولمان / ميسور", region: "fme", patterns: ["ميسور", "missour", "بولمان", "boulemane"] },
  { code: "ifrane", name: "إفران", region: "fme", patterns: ["افران", "ifrane"] },
  { code: "sefrou", name: "صفرو", region: "fme", patterns: ["صفرو", "sefrou"], localities: [L("sefrou.ribatelkheir", "رباط الخير", "رباط الخير")] },
  { code: "hajeb", name: "الحاجب", region: "fme", patterns: ["الحاجب", "el hajeb"] },
  // درعة–تافيلالت
  {
    code: "errachidia", name: "الرشيدية", region: "dta", patterns: ["الراشيديه", "الرشيديه", "راشيديه", "رشيديه", "errachidia"],
    localities: [
      L("errachidia.erfoud", "أرفود", "ارفود", "erfoud"),
      L("errachidia.rissani", "الريصاني", "الريصاني", "rissani"),
      L("errachidia.tinejdad", "تنجداد", "تنجداد", "tinejdad"),
      L("errachidia.goulmima", "كلميمة", "كلميمه", "goulmima"),
      L("errachidia.jorf", "الجرف", "الجرف"),
    ],
  },
  { code: "midelt", name: "ميدلت", region: "dta", patterns: ["ميدلت", "midelt"], localities: [L("midelt.rich", "الريش", "الريش", "er rich")] },
  { code: "ouarzazate", name: "ورزازات", region: "dta", patterns: ["ورزازات", "ورزازاه", "ouarzazate"] },
  {
    code: "zagora", name: "زاكورة", region: "dta", patterns: ["زاكوره", "زكوره", "زكوراه", "زاكوراه", "zagora"],
    localities: [
      L("zagora.tazarine", "تازارين", "تازارين", "tazarine"),
      L("zagora.mhamid", "امحاميد الغزلان", "محاميد الغزلان"),
    ],
  },
  {
    code: "tinghir", name: "تنغير", region: "dta", patterns: ["تنغير", "tinghir", "tinerhir"],
    localities: [
      L("tinghir.kelaa", "قلعة مكونة", "قلعه مكونه", "kelaat mgouna"),
      L("tinghir.boumalne", "بومالن دادس", "بومالن", "boumalne"),
      L("tinghir.assoul", "أسول", "اسول"),
    ],
  },
  // الرباط–سلا–القنيطرة
  { code: "rabat", name: "الرباط", region: "rsk", patterns: ["الرباط", "rabat"] },
  { code: "temara", name: "تمارة", region: "rsk", patterns: ["تماره", "temara", "تامسنا", "تمسنا"] },
  { code: "sale", name: "سلا", region: "rsk", patterns: ["^سلا$", "^sale$", "^sala$"] },
  { code: "kenitra", name: "القنيطرة", region: "rsk", patterns: ["القنيطره", "قنيطره", "kenitra"] },
  { code: "sidislimane", name: "سيدي سليمان", region: "rsk", patterns: ["سيدي سليمان", "sidi slimane"] },
  {
    code: "sidikacem", name: "سيدي قاسم", region: "rsk", patterns: ["سيدي قاسم", "sidi kacem"],
    localities: [
      L("sidikacem.mechraa", "مشرع بلقصيري", "مشرع بلقصيري", "mechraa"),
      L("sidikacem.jorfmelha", "جرف الملحة", "جرف الملحه"),
      L("sidikacem.hadkourt", "حد كورت", "احدكورت", "حد كورت"),
    ],
  },
  {
    code: "souklarbaa", name: "سوق الأربعاء الغرب", region: "rsk", patterns: ["سوق الاربعاء", "سوق الغرب"],
    localities: [
      L("souklarbaa.bouselham", "مولاي بوسلهام", "بوسلهام", "bouselham"),
      L("souklarbaa.laouamra", "العوامرة", "العوامره"),
      L("souklarbaa.lallamimouna", "للا ميمونة", "للا ميمونه"),
      L("souklarbaa.khnichet", "الخنيشات", "الخنيشات"),
      L("souklarbaa.souktlata", "سوق الثلاثاء الغرب", "سوق الثلاثاء"),
    ],
  },
  {
    code: "khemisset", name: "الخميسات", region: "rsk", patterns: ["الخميسات", "خميسات", "khemisset"],
    localities: [
      L("khemisset.tiflet", "تيفلت", "تيفلت", "tiflet"),
      L("khemisset.oulmes", "أولماس", "اولماس"),
      L("khemisset.sidiallal", "سيدي علال البحراوي", "سيدي علال البحراوي"),
      L("khemisset.rommani", "الرماني", "رماني"),
      L("khemisset.ghiyoun", "الغيون", "الغيون"),
    ],
  },
  // الدار البيضاء–سطات
  { code: "casablanca", name: "الدار البيضاء", region: "cas", patterns: ["الدار البيضاء", "البيضاء", "casablanca", "casa", "عين الشق", "عين السبع", "سيدي مومن"] },
  { code: "mohammedia", name: "المحمدية", region: "cas", patterns: ["المحمديه", "محمديه", "mohammedia"] },
  { code: "berrechid", name: "برشيد", region: "cas", patterns: ["برشيد", "berrechid"], localities: [L("berrechid.hadsoualem", "حد السوالم", "حد السوالم", "حد سوالم")] },
  { code: "bouznika", name: "بوزنيقة", region: "cas", patterns: ["بوزنيقه", "bouznika"] },
  {
    code: "settat", name: "سطات", region: "cas", patterns: ["سطات", "settat"],
    localities: [
      L("settat.benahmed", "بن أحمد", "بن احمد", "بنحمد", "ben ahmed", "بني احمد اقليم سطات"),
      L("settat.sidiaidi", "سيدي العايدي", "سيدي العايدي"),
      L("settat.sidihajjaj", "سيدي حجاج واد حصار", "سيدي حجاج"),
    ],
  },
  { code: "eljadida", name: "الجديدة", region: "cas", patterns: ["الجديده", "جديده", "jadida", "eljadida"], localities: [L("eljadida.azemmour", "أزمور", "ازمور", "azemmour"), L("eljadida.moulayabdallah", "مولاي عبد الله", "مولاي عبد الله")] },
  { code: "sidibennour", name: "سيدي بنور", region: "cas", patterns: ["سيدي بنور", "sidi bennour"] },
  // مراكش–آسفي
  {
    code: "marrakech", name: "مراكش", region: "msa", patterns: ["مراكش", "marrakech", "marrakesh"],
    localities: [L("marrakech.tamansourt", "تامنصورت", "تامنصوره", "تامنصورت", "tamansourt")],
  },
  { code: "safi", name: "آسفي", region: "msa", patterns: ["اسفي", "safi", "asfi"] },
  { code: "youssoufia", name: "اليوسفية", region: "msa", patterns: ["اليوسفيه", "يوسفيه", "youssoufia"] },
  { code: "essaouira", name: "الصويرة", region: "msa", patterns: ["الصويره", "صويره", "essaouira"] },
  { code: "chichaoua", name: "شيشاوة", region: "msa", patterns: ["شيشاوه", "chichaoua"] },
  { code: "benguerir", name: "ابن جرير", region: "msa", patterns: ["ابن جرير", "بن جرير", "بنجرير", "benguerir"] },
  {
    code: "kelaasraghna", name: "قلعة السراغنة", region: "msa", patterns: ["السراغنه", "قلعه السراغنه", "kelaa des sraghna"],
    localities: [L("kelaasraghna.tamellalt", "تملالت", "تملالت"), L("kelaasraghna.zaouiacheikh", "العطاوية", "العطاويه")],
  },
  // بني ملال–خنيفرة
  {
    code: "benimellal", name: "بني ملال", region: "bmk", patterns: ["بني ملال", "beni mellal"],
    localities: [L("benimellal.ighrem", "أغرم العلام", "اغرم", "ighrem"), L("benimellal.afourar", "أفورار", "افورار", "afourar"), L("benimellal.ouladmbarek", "أولاد امبارك", "اولاد مبارك"), L("benimellal.zaouiacheikh", "زاوية الشيخ", "زاويه الشيخ")],
  },
  { code: "kasbatadla", name: "قصبة تادلة", region: "bmk", patterns: ["تادله", "تادلا", "tadla"] },
  {
    code: "fquihbensalah", name: "الفقيه بن صالح", region: "bmk", patterns: ["الفقيه بن صالح", "الفقيه", "fkih ben salah", "fquih ben salah"],
    localities: [L("fquihbensalah.ouladamrane", "أولاد عمران", "اولاد عمران"), L("fquihbensalah.souksebt", "سوق السبت أولاد النمة", "سوق السبت", "اولاد النمه")],
  },
  {
    code: "azilal", name: "أزيلال", region: "bmk", patterns: ["ازيلال", "azilal"],
    localities: [L("azilal.demnate", "دمنات", "دمنات", "demnate"), L("azilal.aitattab", "أيت عتاب", "ايت عتاب", "ait attab"), L("azilal.tanant", "تنانت", "تنانت")],
  },
  {
    code: "khenifra", name: "خنيفرة", region: "bmk", patterns: ["خنيفره", "khenifra"],
    localities: [
      L("khenifra.mrirt", "مريرت", "مريرت", "mrirt"),
      L("khenifra.kbab", "القباب", "القباب"),
      L("khenifra.moulaybouazza", "مولاي بوعزة", "مولاي بوعزه"),
      L("khenifra.aguelmous", "أكلموس", "agulmous", "aguelmous", "اكلموس"),
      L("khenifra.ksiba", "القصيبة", "القصيبه"),
    ],
  },
  { code: "khouribga", name: "خريبكة", region: "bmk", patterns: ["خريبكه", "khouribga"] },
  // سوس–ماسة
  { code: "agadir", name: "أكادير", region: "sms", patterns: ["اكادير", "agadir"] },
  {
    code: "chtouka", name: "اشتوكة آيت باها", region: "sms", patterns: ["اشتوكه", "chtouka", "بيوكرى", "بيوكري", "biougra"],
    localities: [L("chtouka.massa", "ماسة", "ماسه", "massa"), L("chtouka.aitamira", "آيت عميرة", "ايت عميره", "ait amira")],
  },
  { code: "taroudant", name: "تارودانت", region: "sms", patterns: ["تارودانت", "ترودانت", "taroudant"], localities: [L("taroudant.aitiaaza", "أيت إيعزة", "ايت ايعزه")] },
  { code: "tiznit", name: "تزنيت", region: "sms", patterns: ["تزنيت", "tiznit"] },
  { code: "tata", name: "طاطا", region: "sms", patterns: ["طاطا", "tata"] },
  // كلميم–واد نون
  { code: "guelmim", name: "كلميم", region: "gon", patterns: ["كلميم", "guelmim"], localities: [L("guelmim.bouizakarne", "بويزكارن", "بويزكارن", "bouizakarne")] },
  { code: "tantan", name: "طانطان", region: "gon", patterns: ["طانطان", "tan tan", "tantan"], localities: [L("tantan.elouatia", "الوطية", "الوطيه")] },
  // العيون–الساقية الحمراء
  { code: "laayoune", name: "العيون", region: "lsh", patterns: ["العيون", "laayoune"], localities: [L("laayoune.tarfaya", "طرفاية", "طرفايه", "tarfaya")] },
  { code: "boujdour", name: "بوجدور", region: "lsh", patterns: ["بوجدور", "boujdour"] },
  { code: "smara", name: "السمارة", region: "lsh", patterns: ["السماره", "smara"] },
  // الداخلة–وادي الذهب
  { code: "dakhla", name: "الداخلة", region: "ddo", patterns: ["الداخله", "dakhla", "da5la", "الدخله", "دخله"] },
];

const PLACEHOLDER = /^(المغرب|maroc|morocco|\.+|\d+|bv|zac|-+|x+|na|n\/a)$/;
const NOISE_WORDS = /(^|\s)(مدينه|اقليم|جماعه|دوار|حي|ville|province|commune|centre|center)(?=\s|$)/g;

/** حروف فقط: صغيرة، إ/أ/آ ← ا، ى ← ي، ة ← ه، بلا تشكيل ولا تطويل. */
export function normLetters(value: string): string {
  return value
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}

/** المفتاح الخام: نفس التطبيع + الترقيم مسافة + مسافات موحّدة. مفتاح place_aliases. */
export function rawPlaceKey(raw: string | null | undefined): string {
  return normLetters(raw ?? "")
    .replace(/[.,;:!?،؛_/\\|()[\]{}"'«»+*-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export type Place = {
  code: string; // رمز المكان: مدينة أو مدينة.مكان
  regionCode: RegionCode;
  regionName: string;
  cityCode: string;
  cityName: string;
  localityCode: string | null;
  localityName: string | null;
};

export type MatchStatus = "exact" | "partial" | "ambiguous" | "placeholder" | "unknown";
export type PlaceMatch = { status: MatchStatus; place: Place | null; candidates: Place[] };

type Compiled = { place: Place; patterns: { re: RegExp; plain: string }[] };

function toPlace(city: CityDef, loc?: LocalityDef): Place {
  return {
    code: loc ? loc.code : city.code,
    regionCode: city.region,
    regionName: REGIONS[city.region],
    cityCode: city.code,
    cityName: city.name,
    localityCode: loc?.code ?? null,
    localityName: loc?.name ?? null,
  };
}

function compile(name: string, patterns: string[]) {
  return [name, ...patterns].map((p) => {
    const anchored = p.startsWith("^") || p.endsWith("$");
    const plain = stripNoise(rawPlaceKey(p.replace(/[\^$]/g, "")));
    if (anchored) return { re: new RegExp(normLetters(p)), plain };
    // كلمة كاملة: لا تطابق «fes» داخل «professeur» ولا «سلا» داخل «سلام».
    // وأداة التعريف ملتصقة بالعربية: «الفنيدق» و«لفنيدق» = «فنيدق».
    const bare = plain.replace(/^(ال|ل)(?=\p{L}{3})/u, "");
    const escaped = bare.replace(/[.*+?()[\]{}|\\]/g, "\\$&");
    const prefix = /^\p{Script=Arabic}/u.test(bare) ? "(?:ال|ل)?" : "";
    return { re: new RegExp(`(^|[^\\p{L}])${prefix}${escaped}(?=$|[^\\p{L}])`, "u"), plain };
  });
}

const LOCALITIES: Compiled[] = CITIES.flatMap((city) =>
  (city.localities ?? []).map((loc) => ({ place: toPlace(city, loc), patterns: compile(loc.name, loc.patterns) }))
);
const CITY_LIST: Compiled[] = CITIES.map((city) => ({ place: toPlace(city), patterns: compile(city.name, city.patterns) }));

const PLACES_BY_CODE = new Map<string, Place>(
  [...CITY_LIST, ...LOCALITIES].map((c) => [c.place.code, c.place])
);

export function placeByCode(code: string | null | undefined): Place | null {
  return code ? PLACES_BY_CODE.get(code) ?? null : null;
}

/** كل الأماكن المعروفة — لقائمة الاختيار في المراجعة اليدوية. */
export function allPlaces(): Place[] {
  return [...PLACES_BY_CODE.values()].sort(
    (a, b) =>
      REGION_ORDER.indexOf(a.regionCode) - REGION_ORDER.indexOf(b.regionCode) ||
      a.cityName.localeCompare(b.cityName, "ar") ||
      (a.localityName ?? "").localeCompare(b.localityName ?? "", "ar")
  );
}

function stripNoise(key: string): string {
  return key.replace(NOISE_WORDS, " ").replace(/\s+/g, " ").trim();
}

/**
 * يقرأ كتابة مدينة خام. نقي: لا قاعدة بيانات (القرارات اليدوية تُطبَّق فوقه
 * في geoReport). الأمكنة الأدق (القرى) تُفحص قبل المدن.
 */
export function matchPlace(raw: string | null | undefined): PlaceMatch {
  const key = rawPlaceKey(raw);
  if (key === "" || PLACEHOLDER.test(key)) return { status: "placeholder", place: null, candidates: [] };
  const core = stripNoise(key);

  type Hit = { c: Compiled; text: string };
  const hits = (list: Compiled[]): Hit[] =>
    list.flatMap((c) => {
      const matched = c.patterns.filter((p) => p.re.test(core)).map((p) => p.plain);
      if (matched.length === 0) return [];
      return [{ c, text: matched.sort((a, b) => b.length - a.length)[0] }];
    });
  const locHits = hits(LOCALITIES);
  const cityHits = hits(CITY_LIST);

  // القرية تحدّد مدينتها؛ مدينة أخرى مذكورة معها («تازارين زاكورة») لا تناقضها
  // إلا إن كانت مدينة مختلفة فعلاً. لكل مدينة نحفظ أطول نص طابقها.
  const byCity = new Map<string, { place: Place; text: string }>();
  for (const h of [...locHits, ...cityHits]) {
    const prev = byCity.get(h.c.place.cityCode);
    if (!prev) byCity.set(h.c.place.cityCode, { place: h.c.place, text: h.text });
    else if (h.text.length > prev.text.length) prev.text = h.text; // القرية (الأولى) تبقى هي المكان
  }
  let entries = [...byCity.values()];
  // تطابق أطول يحتوي كل التطابقات الأخرى يغلبها: «جرف الملحة» ليست «الجرف»،
  // و«رباط الخير» ليست «الرباط». أما «الرباط تمارة» فتبقى غامضة.
  if (entries.length > 1) {
    const longest = [...entries].sort((a, b) => b.text.length - a.text.length)[0];
    const strip = (v: string) => v.replace(/^(ال|ل)(?=\p{L}{3})/u, "");
    if (entries.every((e) => e === longest || longest.text.includes(strip(e.text)))) entries = [longest];
  }
  const candidates = entries.map((e) => e.place);

  if (candidates.length === 0) return { status: "unknown", place: null, candidates: [] };
  if (candidates.length > 1) {
    // «طنجة تطوان» أو «تطوان طنجة»: لا ننسبها لأي منهما.
    return { status: "ambiguous", place: null, candidates };
  }
  const place = candidates[0];
  const exactNames = [...locHits, ...cityHits]
    .filter((h) => h.c.place.cityCode === place.cityCode)
    .flatMap((h) => h.c.patterns.map((p) => p.plain));
  const dropArticle = (v: string) => v.replace(/^(ال|ل)(?=\p{L}{3})/u, "");
  const status: MatchStatus = exactNames.some((n) => n === core || dropArticle(n) === dropArticle(core))
    ? "exact"
    : "partial";
  return { status, place, candidates };
}

export const UNKNOWN_REGION_LABEL = "غير محدّد";
