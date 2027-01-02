import { ADMIN_LOADER_CSS, ADMIN_LOADER_HTML } from "../../components/admin/adminLoaderMarkup";
import { ADMIN_FRESH_COOKIE } from "./sessionFreshness";

/**
 * منطق الملف الثابت. ES5 بلا أي مكتبة، ويعمل قبل أي حزمة من حزم الموقع.
 *
 * - الجلسة تجدّدت: نُعيد فتح **نفس الرابط**، والمتصفح يُبقي شاشة التحميل
 *   معروضة حتى تصل الصفحة، فلا لحظة بيضاء بينهما.
 * - في نفس لحظة التجديد نوقظ خادم الصفحة المطلوبة بطلب **بلا كوكيز**: لا يرى
 *   أي جلسة فيجيبه حارس الصفحة بالتحويل إلى الدخول كأي زائر مجهول، ونتجاهل
 *   الجواب. فائدته الوحيدة أن إقلاع الخادمين يقع معاً لا الواحد بعد الآخر.
 * - لا جلسة: صفحة الدخول.
 * - عطل شبكة، أو كوكي لا تُحفظ، أو رجوع متكرّر إلى هنا: رسالة وزر «عاود» بدل
 *   دوران لا ينتهي.
 */
const SCRIPT = `
(function(){
var KEY="tf-admin-resume",MAX=3,done=false;
var text=document.querySelector(".tfl-t"),again=document.getElementById("again");
function help(m){if(done)return;text.textContent=m;again.hidden=false}
function tries(){try{var v=JSON.parse(sessionStorage.getItem(KEY)||"[]"),n=Date.now();
v=v.filter(function(t){return n-t<20000});v.push(n);sessionStorage.setItem(KEY,JSON.stringify(v));return v.length}catch(e){return 1}}
function fresh(){return document.cookie.indexOf("${ADMIN_FRESH_COOKIE}=1")!==-1}
function open(){done=true;location.reload()}
document.getElementById("retry").onclick=function(){try{sessionStorage.removeItem(KEY)}catch(e){}location.reload()};
if(tries()>MAX){help("الصفحة ما بغاتش تفتح. عاود جرّب، ولا دخل من جديد.");return}
if(fresh()){open();return}
var slow=setTimeout(function(){help("الاتصال ثقيل شوية. مازال كنحاولو…")},10000);
try{fetch(location.href,{credentials:"omit",redirect:"manual",cache:"no-store",headers:{accept:"text/html"}}).catch(function(){})}catch(e){}
fetch("/api/admin-session",{method:"POST",credentials:"same-origin",cache:"no-store"})
.then(function(r){if(!r.ok)throw 0;return r.json()})
.then(function(d){clearTimeout(slow);
if(d.state==="signed-out"){done=true;location.replace("/admin/login");return}
if(d.state==="ready"&&fresh()){open();return}
help("ما قدرناش نوصلو للخادم دابا. عاود جرّب.")})
.catch(function(){clearTimeout(slow);help("ما كاينش اتصال بالإنترنت ولا الخادم. عاود جرّب.")});
})();
`.trim();

export function renderAdminResumePage(): string {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>لوحة الإدارة</title>
<style>html,body{margin:0;background:#fafafa;font-family:"Segoe UI",Tahoma,Geneva,Arial,sans-serif}
body{min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center}
#again{margin-top:18px;display:flex;gap:10px;justify-content:center}#again[hidden]{display:none}
#again>*{min-height:44px;padding:0 20px;border-radius:999px;font:600 14px/44px inherit;font-family:inherit;text-decoration:none;box-sizing:border-box}
#retry{border:0;background:#fb5a01;color:#fff}#again a{border:1px solid #d6d3d1;color:#44403c;line-height:42px}
${ADMIN_LOADER_CSS}</style>
</head>
<body>
<div class="tfl" role="status" aria-live="polite">${ADMIN_LOADER_HTML}</div>
<div id="again" hidden><button id="retry" type="button">عاود</button><a href="/admin/login">صفحة الدخول</a></div>
<noscript><p>لوحة الإدارة كتحتاج JavaScript.</p></noscript>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
