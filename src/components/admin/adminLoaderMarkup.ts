/**
 * شكل شاشة التحميل — مصدر واحد لموضعين: طبقة التنقّل داخل اللوحة، والملف
 * الثابت public/admin-resume.html (يُولَّد من هنا بـ
 * `npx tsx scripts/gen-admin-resume-page.mts`).
 *
 * كل شيء مضمَّن (SVG وCSS، أقل من 2 كيلوبايت): لا صورة ولا خط ولا ملف يُنتظر،
 * لأن لحظة ظهورها هي بالضبط لحظة بطء الشبكة. الألوان من الشعار.
 */
const ARM =
  '<path d="M32 32V9M32 17l-6-5M32 17l6-5M32 24l-6-5M32 24l6-5"/>';

const SNOWFLAKE = [0, 60, 120, 180, 240, 300]
  .map((angle) => `<g transform="rotate(${angle} 32 32)">${ARM}</g>`)
  .join("");

export const ADMIN_LOADER_CSS = [
  ".tfl{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center}",
  ".tfl-m{position:relative;width:84px;height:84px}",
  ".tfl-m::before{content:'';position:absolute;inset:0;border-radius:50%;border:4px solid #e6f8f9;border-top-color:#fb5a01;animation:tfl-s .9s linear infinite}",
  ".tfl-m svg{position:absolute;inset:16px;width:52px;height:52px;animation:tfl-p 1.8s ease-in-out infinite}",
  ".tfl-n{margin:0;font-weight:800;font-size:18px;line-height:1.3;color:#fb5a01;direction:ltr}",
  ".tfl-t{margin:0;font-size:14px;line-height:1.5;color:#57534e}",
  "@keyframes tfl-s{to{transform:rotate(360deg)}}",
  "@keyframes tfl-p{50%{opacity:.55;transform:scale(.9) rotate(30deg)}}",
  "@media (prefers-reduced-motion:reduce){.tfl-m::before,.tfl-m svg{animation-duration:4s}}",
].join("");

export const ADMIN_LOADER_TEXT = "جاري التحميل…";

export const ADMIN_LOADER_HTML =
  '<div class="tfl-m" aria-hidden="true">' +
  '<svg viewBox="0 0 64 64" fill="none" stroke="#03afb9" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">' +
  SNOWFLAKE +
  "</svg></div>" +
  '<p class="tfl-n">Tayssir Froid</p>' +
  `<p class="tfl-t">${ADMIN_LOADER_TEXT}</p>`;
