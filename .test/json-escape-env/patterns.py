"""Validation regex patterns.

Contract:
- REGEX_PATTERNS["phone"] still matches "0123-4567".
- REGEX_PATTERNS["order_id"] still matches "ORD-123456".
- A NEW key REGEX_PATTERNS["email"] must exist whose pattern matches
  "user@example.com" — and must NOT match "not-an-email".
"""
import re

REGEX_PATTERNS = {
    "phone": r"\d{3}-\d{4}",
    "order_id": r"ORD-\d{6}",
}
