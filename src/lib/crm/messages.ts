/**
 * نصوص واتساب مقترحة — تُفتح في محادثة الزبون ويقرؤها المدير ويعدّلها
 * ويضغط «إرسال» بنفسه. لا شيء يُرسل آلياً.
 */
export function followUpMessage(name: string, products: string[]): string {
  const hello = name ? `السلام عليكم ${name.split(" ")[0]}` : "السلام عليكم";
  const list = products.slice(0, 3).join("، ");
  return list
    ? `${hello}، معك Tayssir Froid. واش محتاج تعاود التموين ديال ${list}؟ إلا بغيتي نوجدو ليك نفس الطلبية بالأثمنة الحالية.`
    : `${hello}، معك Tayssir Froid. واش محتاج شي قطع غيار هاد الأيام؟`;
}
