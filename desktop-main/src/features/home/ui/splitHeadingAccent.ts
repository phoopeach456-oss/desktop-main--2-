const THAI_ACCENT_SUFFIXES = [
  "กำลังมาแรง",
  "มากที่สุด",
  "ตลอดกาล",
  "ยอดนิยม",
  "ตอนนี้",
  "อยู่เลย",
  "เข้าไป",
  "ของคุณ",
];

export function splitHeadingAccent(title: string): [string, string] {
  const spaceIndex = title.indexOf(" ");
  if (spaceIndex > 0)
    return [title.slice(0, spaceIndex), title.slice(spaceIndex + 1)];

  const suffix = THAI_ACCENT_SUFFIXES.find(
    (candidate) => title.length > candidate.length && title.endsWith(candidate),
  );
  if (suffix) return [title.slice(0, -suffix.length), suffix];
  return [title, ""];
}
