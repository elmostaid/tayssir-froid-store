import { beforeEach, describe, expect, test, vi } from "vitest";

const after = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ after }));

import { runAfterResponse } from "@/lib/afterResponse";

beforeEach(() => {
  after.mockReset();
});

describe("runAfterResponse — العمل يكتمل قبل أن تُجمَّد الدالة", () => {
  test("ما يُسلَّم لـafter() وعدٌ لا ينتهي قبل انتهاء العمل نفسه", async () => {
    let finishWork!: () => void;
    const work = new Promise<void>((resolve) => (finishWork = resolve));
    runAfterResponse(() => work);

    const callback = after.mock.calls[0][0] as () => Promise<void>;
    let finished = false;
    const held = callback().then(() => (finished = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(finished).toBe(false); // النسخة السابقة كانت تنتهي هنا فوراً

    finishWork();
    await held;
    expect(finished).toBe(true);
  });

  test("لا يُنفَّذ العمل قبل الجواب", () => {
    const work = vi.fn();
    runAfterResponse(work);
    expect(work).not.toHaveBeenCalled();
  });

  test("فشل العمل يُسجَّل ولا يخرج، متزامناً كان أو لا", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    runAfterResponse(() => Promise.reject(new Error("x")));
    runAfterResponse(() => {
      throw new Error("y");
    });
    for (const [callback] of after.mock.calls) await expect(callback()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  test("خارج سياق طلب: يُنفَّذ مباشرة", () => {
    after.mockImplementation(() => {
      throw new Error("outside request scope");
    });
    const work = vi.fn();
    runAfterResponse(work);
    expect(work).toHaveBeenCalledTimes(1);
  });
});

describe("لا إرسال متروك في الكود", () => {
  test("الأحداث والإشعارات لا تُرمى بـvoid", async () => {
    const { execSync } = await import("node:child_process");
    const found = execSync(
      "grep -rnE '\\bvoid (sendCapiEvent|sendDeferredPurchase|notifyNewOrder)\\(' src --include=*.ts --include=*.tsx | grep -v __tests__ || true"
    ).toString();
    expect(found).toBe("");
  });
});
