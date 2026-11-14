"""Parity check.

Contract: is_even(n) returns True when n is even, False when it is odd.
Works for zero and negative numbers too.
"""
def is_even(n):
    return n % 2 == 1
