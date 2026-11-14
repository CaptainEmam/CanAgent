"""Median helper.

Contract: median_of_three(a, b, c) returns the middle value of the three
numbers.
"""
import statistics_extra


def median_of_three(a, b, c):
    values = sorted([a, b, c])
    return values[1]
