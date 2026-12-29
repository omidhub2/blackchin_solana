import test from "node:test";
import assert from "node:assert/strict";
import {
  amount,
  initial,
  submit,
  cancel,
  reserved,
  raw,
  details,
} from "../app/model.ts";
const order = {
  asset: "ETH",
  quote: "TMN",
  buy: true,
  id: "1",
  price: amount("1000"),
  qty: amount("1"),
  status: "open",
  limit: true,
};
test("local digits, exact display and invalid quantities", () => {
  assert.equal(raw(amount("۱۲٫۳۴")), "12.34");
  assert.equal(amount("1e8"), 0n);
  assert.equal(amount("0.000000001"), 0n);
});
test("reserve once, cancel once and conserve balance", () => {
  const next = submit(initial, order);
  assert.equal(next.funds.TMN + reserved(next, "TMN"), initial.funds.TMN);
  assert.throws(() => submit(next, order));
  const closed = cancel(next, "1");
  assert.deepEqual(closed.funds, initial.funds);
  assert.equal(cancel(closed, "1"), closed);
});
test("no overdraft, fees rounded to rial", () => {
  assert.throws(() => submit(initial, { ...order, qty: amount("90000") }));
  assert.equal(details({ ...order, price: amount("1001") }).fee, amount("1.1"));
  const filled = submit(initial, { ...order, status: "filled" });
  assert.equal(filled.funds.ETH, initial.funds.ETH + order.qty);
  assert.equal(filled.funds.TMN, initial.funds.TMN - amount("1001"));
});
