"use strict";

const { roundMoney } = require("./pricing");

const COUPONS = {
  SAVE20: { pct: 0.20, expiresAt: "2099-12-31" },
  EXPIRED10: { pct: 0.10, expiresAt: "2020-01-01" },
};

function computeDiscount(code, subtotal, nowIso) {
  if (!code) return 0;
  const c = COUPONS[String(code).toUpperCase()];
  if (!c) return 0;
  // BUG 2: ignores expiresAt comparison against nowIso!
  return roundMoney(subtotal * c.pct);
}

module.exports = { computeDiscount };
