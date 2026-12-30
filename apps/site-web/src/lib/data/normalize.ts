// CMS markup is rendered as React text, never trusted HTML.
export function plainText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/<[^>]*>/g, "")
    .replace(
      /&(?:amp|lt|gt|quot|apos|nbsp);|&#(?:x[0-9a-f]+|[0-9]+);/gi,
      (entity) => {
        const named: Record<string, string> = {
          "&amp;": "&",
          "&lt;": "<",
          "&gt;": ">",
          "&quot;": '"',
          "&apos;": "'",
          "&nbsp;": " ",
        };
        if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
        const hex = entity[2]?.toLowerCase() === "x";
        const point = parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
        return Number.isInteger(point) && point > 0 && point <= 0x10ffff
          ? String.fromCodePoint(point)
          : "";
      },
    )
    .replace(/\s+/g, " ")
    .trim();
}
export function publicUrl(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : fallback;
  } catch {
    return fallback;
  }
}
