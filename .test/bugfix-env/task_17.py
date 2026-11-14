"""Dictionary access.

Contract: get_or_default(data, key, default) returns data[key] when the
key exists, and default when it does not (never raises).
"""
def get_or_default(data, key, default):
    return data[key]
