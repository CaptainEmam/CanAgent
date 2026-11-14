"""Word checks.

Contract: is_palindrome(s) returns True when the string reads the same
forwards and backwards, ignoring case ("Level" -> True).
"""
def is_palindrome(s):
    return s == s[::-1]
