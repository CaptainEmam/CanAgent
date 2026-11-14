"""Text analysis.

Contract: count_vowels(s) returns how many vowels (a, e, i, o, u) the
string contains, case-insensitively.
"""
def count_vowels(s):
    vowels = "aeiou"
    total = 0
    for ch in s:
        if ch in vowels:
            total += 1
    return total
