"use strict";

const { computeSubtotal, computeTotal } = require("./pricing");
const { computeDiscount } = require("./coupons");

function checkout(items, { coupon = null, taxRate = 0.10, nowIso = "2026-06-01" } = {}) {
  const subtotal = computeSubtotal(items);
  const discount = computeDiscount(coupon, subtotal, nowIso);
  const total = computeTotal(subtotal, discount, taxRate);
  return { subtotal, discount, total };
}

module.exports = { checkout };
