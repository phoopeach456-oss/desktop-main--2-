import { describe, expect, it } from "vitest";
import { splitHeadingAccent } from "./splitHeadingAccent";

describe("splitHeadingAccent", () => {
  it.each([
    ["Listening right now", "Listening", "right now"],
    ["อัลบั้มยอดนิยม", "อัลบั้ม", "ยอดนิยม"],
    ["กำลังฟังอยู่เลย", "กำลังฟัง", "อยู่เลย"],
    ["กระโดดกลับเข้าไป", "กระโดดกลับ", "เข้าไป"],
    ["มิกซ์ของคุณ", "มิกซ์", "ของคุณ"],
    ["ข้อความทั่วไป", "ข้อความทั่วไป", ""],
  ])("splits %s", (title, lead, accent) => {
    expect(splitHeadingAccent(title)).toEqual([lead, accent]);
  });
});
