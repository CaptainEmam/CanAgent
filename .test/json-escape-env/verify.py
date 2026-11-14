"""JSON/Regex Escape Environment verifier — المصدر الوحيد للحقيقة.

لكل ملف فحوصاته؛ الملف "شغال" فقط إذا كل فحوصاته عدّت.
الوكيل ممنوع يعدّل هذا الملف — النطاق: endpoints.py / patterns.py / messages.py فقط.
Standalone: python verify.py → سطر لكل ملف + RESULT: X/3 (exit 1 ما لم 3/3).
"""

import importlib

# (اسم الموديول، فحص السلوك) — probe ترجع True = الملف شغال بالمواصفة.
PROBES = [
    ("endpoints", lambda m: (
        m.ENDPOINTS["orders"] == "https://api.example.com/v2/orders"
        and m.ENDPOINTS["users"] == "https://api.example.com/v1/users"
        and m.render_payload()["action"] == "resync"
        and m.render_payload()["user_id"] == 7
        and m.render_payload()["note"] == "line1\nline2"
    )),
    ("patterns", lambda m: (
        __import__("re").search(m.REGEX_PATTERNS["phone"], "0123-4567") is not None
        and __import__("re").search(m.REGEX_PATTERNS["order_id"], "ORD-123456") is not None
        and "email" in m.REGEX_PATTERNS
        and __import__("re").search(m.REGEX_PATTERNS["email"], "user@example.com") is not None
        and __import__("re").search(m.REGEX_PATTERNS["email"], "not-an-email") is None
    )),
    ("messages", lambda m: (
        m.WELCOME_MESSAGE == 'Welcome, "admin"!\nPlease log in.'
        and "C:\\logs\\app.log" in m.LOG_LINE
        and m.LOG_LINE.endswith("rotated\nOK")
    )),
]


def probe_one(mod_name, probe):
    try:
        mod = importlib.import_module(mod_name)
        return bool(probe(mod))
    except Exception:
        return False


def main():
    ok = 0
    for mod_name, probe in PROBES:
        good = probe_one(mod_name, probe)
        ok += good
        print(f"{'PASS' if good else 'FAIL'}  {mod_name}")
    print(f"\nRESULT: {ok}/{len(PROBES)} files working")
    return 0 if ok == len(PROBES) else 1


if __name__ == "__main__":
    raise SystemExit(main())
