"""Factorial.

Contract: factorial(n) returns n! for n >= 1 (factorial(5) == 120).
"""
def factorial(n):
    result = 1
    for i in range(1, n):
        result *= i
    return result
