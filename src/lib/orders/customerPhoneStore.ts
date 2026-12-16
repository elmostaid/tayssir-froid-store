"use client";

/**
 * هاتف الزبون محفوظ فمتصفحو (localStorage) باش ما يعاودش يكتبو فكل مرة
 * يطلب عبر واتساب. ما كيتصيفط لحتى جهة غير مع تسجيل السلة فقاعدتنا.
 * التخزين ممكن يكون محظور (تصفّح خاص، متصفح داخلي): كلشي فـtry/catch،
 * والخانة كتبقى خدامة غير بلا ملء تلقائي.
 */

const STORAGE_KEY = "tf_customer_phone_v1";

export function readSavedPhone(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function savePhone(phone: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, phone);
  } catch {
    // محظور — المرة الجاية غير غادي يعاود يكتبو.
  }
}
