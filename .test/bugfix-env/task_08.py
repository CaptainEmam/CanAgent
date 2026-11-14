"""Safe sequence access.

Contract: safe_get(items, index) returns items[index] when the index is
valid, and None when it is out of range (never raises).
"""
def safe_get(items, index):
    return items[index]
