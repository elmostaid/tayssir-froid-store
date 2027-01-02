import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const after = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ after }));

import { keepAliveWhileRefreshing } from "@/lib/queries/catalogCache";

beforeEach(() => {
  after.mockReset();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const settledWithin = async (ms: number, promise: Promise<unknown>) => {
  let done = false;
  void promise.then(() => (done = true));
  await vi.advanceTimersByTimeAsync(ms);
  return done;
};

describe("تجديد الكاش لا يُجمَّد في منتصفه", () => {
  test("النسخة محجوزة حتى ينتهي الاستعلام وتُكتب نتيجته", async () => {
    let finish!: (value: string) => void;
    const work = new Promise<string>((resolve) => (finish = resolve));
    expect(keepAliveWhileRefreshing(work)).toBe(work);

    const held = after.mock.calls[0][0] as Promise<unknown>;
    expect(await settledWithin(5000, held)).toBe(false);
    finish("بيانات");
    expect(await settledWithin(400, held)).toBe(false); // مازالت الكتابة في المخزن
    expect(await settledWithin(200, held)).toBe(true);
  });

  test("فشل الاستعلام يصل لصاحبه كما هو، ولا يُرفض الحجز", async () => {
    const work = keepAliveWhileRefreshing(Promise.reject(new Error("57014")));
    await expect(work).rejects.toThrow("57014");
    expect(await settledWithin(600, after.mock.calls[0][0])).toBe(true);
  });

  test("خارج سياق طلب: لا يرمي", async () => {
    after.mockImplementation(() => {
      throw new Error("outside request scope");
    });
    await expect(keepAliveWhileRefreshing(Promise.resolve(1))).resolves.toBe(1);
  });
});
