"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { roundMoney } = require("../src/pricing");
const { checkout } = require("../src/cart");

test("roundMoney rounds half-up to nearest cent", () => {
  assert.equal(roundMoney(10.006), 10.01);
  assert.equal(roundMoney(19.999), 20.0);
  assert.equal(roundMoney(2.344), 2.34);
});

test("expired coupon yields zero discount", () => {
  const res = checkout([{ price: 100, qty: 1 }], { coupon: "EXPIRED10", taxRate: 0, nowIso: "2026-06-01" });
  assert.equal(res.discount, 0);
  assert.equal(res.total, 100);
});

test("valid coupon discount is applied BEFORE tax", () => {
  // subtotal = 100, SAVE20 discount = 20 -> taxable = 80 -> 10% tax = 8 -> total = 88
  const res = checkout([{ price: 50, qty: 2 }], { coupon: "SAVE20", taxRate: 0.10, nowIso: "2026-06-01" });
  assert.equal(res.subtotal, 100);
  assert.equal(res.discount, 20);
  assert.equal(res.total, 88);
});
