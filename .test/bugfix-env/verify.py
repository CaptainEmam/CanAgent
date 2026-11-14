"""BugFix-Env Verifier — يقيّم كل ملف task_NN.py على حدة ويطبع الملخص.

لكل ملف: استيراد + فحص سلوكي واحد (الثوابت أدناه هي المواصفة الصحيحة).
الملف "شغال" فقط إذا الاستيراد نجح AND الفحص السلوكي عدّى.

Standalone : python verify.py        → سطر لكل ملف + RESULT: X/20
Pytest     : pytest test_bugfix_env.py -v   (نفس الثوابت، نتيجة لكل ملف)
"""

import importlib

# (اسم الموديول، فحص السلوك) — probe ترجع True = الملف شغال بالمواصفة.
PROBES = [
    ("task_01", lambda m: m.add_three(1, 2, 3) == 6),
    ("task_02", lambda m: m.is_even(4) is True and m.is_even(7) is False and m.is_even(0) is True),
    ("task_03", lambda m: m.max_of_two(3, 9) == 9 and m.max_of_two(10, 2) == 10),
    ("task_04", lambda m: m.count_vowels("hello") == 2 and m.count_vowels("HELLO") == 2),
    ("task_05", lambda m: m.sum_pair(3, 4) == 7),
    ("task_06", lambda m: m.double_it(5) == 10),
    ("task_07", lambda m: m.average([2, 4, 6]) == 4.0 and m.average([]) == 0.0),
    ("task_08", lambda m: m.safe_get([1, 2, 3], 1) == 2 and m.safe_get([1, 2, 3], 5) is None),
    ("task_09", lambda m: m.reverse_word("abc") == "cba"),
    ("task_10", lambda m: m.is_positive(5) is True and m.is_positive(-1) is False and m.is_positive(0) is False),
    ("task_11", lambda m: m.celsius_to_fahrenheit(0) == 32 and m.celsius_to_fahrenheit(100) == 212),
    ("task_12", lambda m: m.median_of_three(1, 3, 2) == 2),
    ("task_13", lambda m: m.factorial(5) == 120 and m.factorial(1) == 1),
    ("task_14", lambda m: m.render_label("x") == "[x]"),
    ("task_15", lambda m: m.render_total(5) == "Total: 5"),
    ("task_16", lambda m: m.greeting("Sam") == "Hello, Sam!"),
    ("task_17", lambda m: m.get_or_default({"a": 1}, "a", 0) == 1 and m.get_or_default({}, "a", "d") == "d"),
    ("task_18", lambda m: m.is_palindrome("Level") is True and m.is_palindrome("abc") is False),
    ("task_19", lambda m: m.clean_text("  hi  ") == "hi"),
    ("task_20", lambda m: m.calculate_discount(100, 25) == 75.0),
]


def probe_one(mod_name, probe):
    """True = شغال، False = فاشل. الاستيراد نفسه جزء من الفحص."""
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
