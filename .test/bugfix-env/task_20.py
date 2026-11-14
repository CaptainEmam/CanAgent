"""Pricing.

Contract: calculate_discount(price, pct) returns the price after reducing
it by pct percent (calculate_discount(100, 25) == 75.0).
"""
defn calculate_discount(price, pct):
    return price * (1 - pct / 100)
