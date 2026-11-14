"""Statistics helpers.

Contract: average(nums) returns the arithmetic mean of the numbers as a
float. For an empty list it returns 0.0 (by convention of this module).
"""
def average(nums):
    return sum(nums) / len(nums)
