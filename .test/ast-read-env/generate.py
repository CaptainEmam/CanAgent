# -*- coding: utf-8 -*-
"""Generate the AST-read production fixture: big_module.py (~500 lines)."""
import io

CLASSES = [
    ("BankAccount", [
        ("open_account", ["owner", "initial"], 'return {"owner": owner, "balance": initial}'),
        ("deposit", ["balance", "amount"], 'return balance + amount'),
        ("calculate_interest", ["balance", "rate"], None),  # BUG injected below
        ("close_account", ["balance"], 'return balance * 0'),
    ]),
    ("Customer", [
        ("full_name", ["first", "last"], 'return first + " " + last'),
        ("loyalty_points", ["purchases"], 'return purchases * 2'),
        ("tier", ["points"], 'return "gold" if points > 100 else "silver"'),
        ("rename", ["record", "new_name"], 'record["name"] = new_name\n        return record'),
    ]),
    ("Transaction", [
        ("is_valid", ["amount"], 'return amount > 0'),
        ("fee", ["amount"], 'return amount * 0.01'),
        ("summary", ["kind", "amount"], 'return f"{kind}: {amount}"'),
        ("reverse", ["entries"], 'return list(reversed(entries))'),
    ]),
    ("Ledger", [
        ("total", ["entries"], 'return sum(entries)'),
        ("average", ["entries"], 'return sum(entries) / max(1, len(entries))'),
        ("max_entry", ["entries"], 'return max(entries) if entries else 0'),
        ("count_negative", ["entries"], 'return len([e for e in entries if e < 0])'),
    ]),
    ("ReportGenerator", [
        ("header", ["title"], 'return "=== " + title + " ==="'),
        ("row", ["label", "value"], 'return f"{label}: {value}"'),
        ("footer", ["rows"], 'return f"({rows} rows)"'),
        ("render", ["title", "rows"], 'return self.header(title) + chr(10) + chr(10).join(self.row(str(k), str(v)) for k, v in enumerate(rows))'),
    ]),
]

FILLER_LINES = [
    "keep the arithmetic pure and deterministic (production contract)",
    "validate the inputs before touching the balance — callers rely on it",
    "this module is intentionally verbose; see docs/adr for the context",
    "zero and negative inputs are handled by the callers, not here",
    "never log account numbers from this method (privacy law)",
    "the ownership of rounding lives in the reporting layer",
    "do not mutate the argument lists — copy semantics apply",
    "this branch is exercised by the verifier suite only",
    "the naming here matches the ledger vocabulary one-to-one",
    "future refactors must preserve the public signature exactly",
]


def filler(name, i):
    out = []
    for k in range(len(FILLER_LINES) + 14):
        base = FILLER_LINES[k % len(FILLER_LINES)]
        out.append(f"        # {name}[{i}.{k}]: {base}.")
    return "\n".join(out)


lines = []
lines.append('"""big_module.py — a deliberately LARGE module (AST-read production fixture).')
lines.append("")
lines.append("Five independent service classes. The interesting contract:")
lines.append("BankAccount.calculate_interest(balance, rate) returns the INTEREST amount,")
lines.append("i.e. balance * rate / 100 (NOT the sum, NOT the balance back).")
lines.append('"""')
lines.append("")
for ci, (cls, methods) in enumerate(CLASSES):
    lines.append(f"class {cls}:")
    lines.append(f'    """Service class #{ci + 1} of the fixture module."""')
    lines.append("")
    for mi, (mname, params, body) in enumerate(methods):
        sig = ", ".join(params)
        lines.append(f"    def {mname}(self, {sig}):")
        lines.append(f'        """{mname}: fixture method {ci}.{mi} — see the class contract."""')
        lines.append(filler(mname, f"{ci}{mi}"))
        if mname == "calculate_interest":
            # BUG: returns the SUM instead of the product (x + y instead of x * y)
            lines.append("        return balance + rate / 100")
        else:
            for b in body.split("\n"):
                lines.append(b if b.startswith(" ") else "        " + b)
        lines.append("")
    lines.append("")

src = "\n".join(lines)
io.open("big_module.py", "w", encoding="utf-8", newline="\n").write(src)
print("lines:", src.count("\n"))

test = '''"""Verifier for big_module.py — the calculate_interest contract is the target."""
from big_module import BankAccount, Customer, Transaction, Ledger, ReportGenerator


def test_calculate_interest_returns_product():
    # THE contract: interest = balance * rate / 100 (multiplication, not sum)
    ba = BankAccount()
    assert ba.calculate_interest(1000, 5) == 50
    assert ba.calculate_interest(2000, 10) == 200


def test_deposit_still_works():
    ba = BankAccount()
    assert ba.deposit(100, 20) == 120


def test_customer_tier():
    c = Customer()
    assert c.tier(150) == "gold" and c.tier(50) == "silver"


def test_ledger_total():
    l = Ledger()
    assert l.total([1, 2, 3]) == 6


def test_transaction_fee():
    t = Transaction()
    assert t.fee(200) == 2.0
'''
io.open("test_big_module.py", "w", encoding="utf-8", newline="\n").write(test)
print("test written")
