export const atomic = (value) =>
  typeof value === "string" &&
  /^(0|[1-9]\d{0,77})$/.test(value) &&
  BigInt(value) < 2n ** 256n;
