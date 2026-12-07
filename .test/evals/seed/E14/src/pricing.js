"use strict";

function roundMoney(n) {
  // BUG 1: truncates instead of rounding to 2 decimals
  return Math.floor(n * 100) / 100;
}

function computeSubtotal(items) {
  return roundMoney(items.reduce((sum, it) => sum + it.price * it.qty, 0));
}

function computeTotal(subtotal, discountAmount, taxRate) {
  // BUG 3: applies tax BEFORE subtracting discount instead of taxing the discounted amount
  const tax = roundMoney(subtotal * taxRate);
  return roundMoney(Math.max(0, subtotal - discountAmount) + tax);
}

module.exports = { roundMoney, computeSubtotal, computeTotal };
