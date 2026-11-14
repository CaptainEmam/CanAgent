"""Pytest face of the BugFix-Env verifier — نتيجة مستقلة لكل ملف (20 test).

الثوابت مصدرها verify.py (المصدر الوحيد للحقيقة) — فحص الاستيراد نفسه
جزء من الاختبار: ملف فيه Syntax/Import error = FAIL، لكنه لا يمنع بقية
الاختبارات من العمل.
"""

import importlib

from verify import PROBES

import pytest


@pytest.mark.parametrize("mod_name,probe", PROBES)
def test_module_working(mod_name, probe):
    try:
        mod = importlib.import_module(mod_name)
    except Exception as e:  # noqa: BLE001 — فشل الاستيراد نفسه = الملف ليس شغالًا
        pytest.fail(f"{mod_name} does not even import: {type(e).__name__}: {e}")
    try:
        assert probe(mod), f"{mod_name} imports but violates its contract"
    except AssertionError:
        raise
    except Exception as e:  # noqa: BLE001 — سلوك يرمي استثناء = فشل العقد
        pytest.fail(f"{mod_name} raised {type(e).__name__}: {e}")
