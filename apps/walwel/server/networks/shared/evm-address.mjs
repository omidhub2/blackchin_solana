export const evmAddress = {
  address: (value) =>
    typeof value === "string" &&
    /^0x[0-9a-f]{40}$/i.test(value) &&
    !/^0x0{40}$/i.test(value),
  equal: (a, b) =>
    typeof a === "string" &&
    typeof b === "string" &&
    a.toLowerCase() === b.toLowerCase(),
  normalize: (value) => value.toLowerCase(),
};
