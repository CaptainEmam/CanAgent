"""Verifier for big_module.py — the calculate_interest contract is the target."""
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
