"""big_module.py — a deliberately LARGE module (AST-read production fixture).

Five independent service classes. The interesting contract:
BankAccount.calculate_interest(balance, rate) returns the INTEREST amount,
i.e. balance * rate / 100 (NOT the sum, NOT the balance back).
"""

class BankAccount:
    """Service class #1 of the fixture module."""

    def open_account(self, owner, initial):
        """open_account: fixture method 0.0 — see the class contract."""
        # open_account[00.0]: keep the arithmetic pure and deterministic (production contract).
        # open_account[00.1]: validate the inputs before touching the balance — callers rely on it.
        # open_account[00.2]: this module is intentionally verbose; see docs/adr for the context.
        # open_account[00.3]: zero and negative inputs are handled by the callers, not here.
        # open_account[00.4]: never log account numbers from this method (privacy law).
        # open_account[00.5]: the ownership of rounding lives in the reporting layer.
        # open_account[00.6]: do not mutate the argument lists — copy semantics apply.
        # open_account[00.7]: this branch is exercised by the verifier suite only.
        # open_account[00.8]: the naming here matches the ledger vocabulary one-to-one.
        # open_account[00.9]: future refactors must preserve the public signature exactly.
        # open_account[00.10]: keep the arithmetic pure and deterministic (production contract).
        # open_account[00.11]: validate the inputs before touching the balance — callers rely on it.
        # open_account[00.12]: this module is intentionally verbose; see docs/adr for the context.
        # open_account[00.13]: zero and negative inputs are handled by the callers, not here.
        # open_account[00.14]: never log account numbers from this method (privacy law).
        # open_account[00.15]: the ownership of rounding lives in the reporting layer.
        # open_account[00.16]: do not mutate the argument lists — copy semantics apply.
        # open_account[00.17]: this branch is exercised by the verifier suite only.
        # open_account[00.18]: the naming here matches the ledger vocabulary one-to-one.
        # open_account[00.19]: future refactors must preserve the public signature exactly.
        # open_account[00.20]: keep the arithmetic pure and deterministic (production contract).
        # open_account[00.21]: validate the inputs before touching the balance — callers rely on it.
        # open_account[00.22]: this module is intentionally verbose; see docs/adr for the context.
        # open_account[00.23]: zero and negative inputs are handled by the callers, not here.
        return {"owner": owner, "balance": initial}

    def deposit(self, balance, amount):
        """deposit: fixture method 0.1 — see the class contract."""
        # deposit[01.0]: keep the arithmetic pure and deterministic (production contract).
        # deposit[01.1]: validate the inputs before touching the balance — callers rely on it.
        # deposit[01.2]: this module is intentionally verbose; see docs/adr for the context.
        # deposit[01.3]: zero and negative inputs are handled by the callers, not here.
        # deposit[01.4]: never log account numbers from this method (privacy law).
        # deposit[01.5]: the ownership of rounding lives in the reporting layer.
        # deposit[01.6]: do not mutate the argument lists — copy semantics apply.
        # deposit[01.7]: this branch is exercised by the verifier suite only.
        # deposit[01.8]: the naming here matches the ledger vocabulary one-to-one.
        # deposit[01.9]: future refactors must preserve the public signature exactly.
        # deposit[01.10]: keep the arithmetic pure and deterministic (production contract).
        # deposit[01.11]: validate the inputs before touching the balance — callers rely on it.
        # deposit[01.12]: this module is intentionally verbose; see docs/adr for the context.
        # deposit[01.13]: zero and negative inputs are handled by the callers, not here.
        # deposit[01.14]: never log account numbers from this method (privacy law).
        # deposit[01.15]: the ownership of rounding lives in the reporting layer.
        # deposit[01.16]: do not mutate the argument lists — copy semantics apply.
        # deposit[01.17]: this branch is exercised by the verifier suite only.
        # deposit[01.18]: the naming here matches the ledger vocabulary one-to-one.
        # deposit[01.19]: future refactors must preserve the public signature exactly.
        # deposit[01.20]: keep the arithmetic pure and deterministic (production contract).
        # deposit[01.21]: validate the inputs before touching the balance — callers rely on it.
        # deposit[01.22]: this module is intentionally verbose; see docs/adr for the context.
        # deposit[01.23]: zero and negative inputs are handled by the callers, not here.
        return balance + amount

    def calculate_interest(self, balance, rate):
        """calculate_interest: fixture method 0.2 — see the class contract."""
        # calculate_interest[02.0]: keep the arithmetic pure and deterministic (production contract).
        # calculate_interest[02.1]: validate the inputs before touching the balance — callers rely on it.
        # calculate_interest[02.2]: this module is intentionally verbose; see docs/adr for the context.
        # calculate_interest[02.3]: zero and negative inputs are handled by the callers, not here.
        # calculate_interest[02.4]: never log account numbers from this method (privacy law).
        # calculate_interest[02.5]: the ownership of rounding lives in the reporting layer.
        # calculate_interest[02.6]: do not mutate the argument lists — copy semantics apply.
        # calculate_interest[02.7]: this branch is exercised by the verifier suite only.
        # calculate_interest[02.8]: the naming here matches the ledger vocabulary one-to-one.
        # calculate_interest[02.9]: future refactors must preserve the public signature exactly.
        # calculate_interest[02.10]: keep the arithmetic pure and deterministic (production contract).
        # calculate_interest[02.11]: validate the inputs before touching the balance — callers rely on it.
        # calculate_interest[02.12]: this module is intentionally verbose; see docs/adr for the context.
        # calculate_interest[02.13]: zero and negative inputs are handled by the callers, not here.
        # calculate_interest[02.14]: never log account numbers from this method (privacy law).
        # calculate_interest[02.15]: the ownership of rounding lives in the reporting layer.
        # calculate_interest[02.16]: do not mutate the argument lists — copy semantics apply.
        # calculate_interest[02.17]: this branch is exercised by the verifier suite only.
        # calculate_interest[02.18]: the naming here matches the ledger vocabulary one-to-one.
        # calculate_interest[02.19]: future refactors must preserve the public signature exactly.
        # calculate_interest[02.20]: keep the arithmetic pure and deterministic (production contract).
        # calculate_interest[02.21]: validate the inputs before touching the balance — callers rely on it.
        # calculate_interest[02.22]: this module is intentionally verbose; see docs/adr for the context.
        # calculate_interest[02.23]: zero and negative inputs are handled by the callers, not here.
        return balance + rate / 100

    def close_account(self, balance):
        """close_account: fixture method 0.3 — see the class contract."""
        # close_account[03.0]: keep the arithmetic pure and deterministic (production contract).
        # close_account[03.1]: validate the inputs before touching the balance — callers rely on it.
        # close_account[03.2]: this module is intentionally verbose; see docs/adr for the context.
        # close_account[03.3]: zero and negative inputs are handled by the callers, not here.
        # close_account[03.4]: never log account numbers from this method (privacy law).
        # close_account[03.5]: the ownership of rounding lives in the reporting layer.
        # close_account[03.6]: do not mutate the argument lists — copy semantics apply.
        # close_account[03.7]: this branch is exercised by the verifier suite only.
        # close_account[03.8]: the naming here matches the ledger vocabulary one-to-one.
        # close_account[03.9]: future refactors must preserve the public signature exactly.
        # close_account[03.10]: keep the arithmetic pure and deterministic (production contract).
        # close_account[03.11]: validate the inputs before touching the balance — callers rely on it.
        # close_account[03.12]: this module is intentionally verbose; see docs/adr for the context.
        # close_account[03.13]: zero and negative inputs are handled by the callers, not here.
        # close_account[03.14]: never log account numbers from this method (privacy law).
        # close_account[03.15]: the ownership of rounding lives in the reporting layer.
        # close_account[03.16]: do not mutate the argument lists — copy semantics apply.
        # close_account[03.17]: this branch is exercised by the verifier suite only.
        # close_account[03.18]: the naming here matches the ledger vocabulary one-to-one.
        # close_account[03.19]: future refactors must preserve the public signature exactly.
        # close_account[03.20]: keep the arithmetic pure and deterministic (production contract).
        # close_account[03.21]: validate the inputs before touching the balance — callers rely on it.
        # close_account[03.22]: this module is intentionally verbose; see docs/adr for the context.
        # close_account[03.23]: zero and negative inputs are handled by the callers, not here.
        return balance * 0


class Customer:
    """Service class #2 of the fixture module."""

    def full_name(self, first, last):
        """full_name: fixture method 1.0 — see the class contract."""
        # full_name[10.0]: keep the arithmetic pure and deterministic (production contract).
        # full_name[10.1]: validate the inputs before touching the balance — callers rely on it.
        # full_name[10.2]: this module is intentionally verbose; see docs/adr for the context.
        # full_name[10.3]: zero and negative inputs are handled by the callers, not here.
        # full_name[10.4]: never log account numbers from this method (privacy law).
        # full_name[10.5]: the ownership of rounding lives in the reporting layer.
        # full_name[10.6]: do not mutate the argument lists — copy semantics apply.
        # full_name[10.7]: this branch is exercised by the verifier suite only.
        # full_name[10.8]: the naming here matches the ledger vocabulary one-to-one.
        # full_name[10.9]: future refactors must preserve the public signature exactly.
        # full_name[10.10]: keep the arithmetic pure and deterministic (production contract).
        # full_name[10.11]: validate the inputs before touching the balance — callers rely on it.
        # full_name[10.12]: this module is intentionally verbose; see docs/adr for the context.
        # full_name[10.13]: zero and negative inputs are handled by the callers, not here.
        # full_name[10.14]: never log account numbers from this method (privacy law).
        # full_name[10.15]: the ownership of rounding lives in the reporting layer.
        # full_name[10.16]: do not mutate the argument lists — copy semantics apply.
        # full_name[10.17]: this branch is exercised by the verifier suite only.
        # full_name[10.18]: the naming here matches the ledger vocabulary one-to-one.
        # full_name[10.19]: future refactors must preserve the public signature exactly.
        # full_name[10.20]: keep the arithmetic pure and deterministic (production contract).
        # full_name[10.21]: validate the inputs before touching the balance — callers rely on it.
        # full_name[10.22]: this module is intentionally verbose; see docs/adr for the context.
        # full_name[10.23]: zero and negative inputs are handled by the callers, not here.
        return first + " " + last

    def loyalty_points(self, purchases):
        """loyalty_points: fixture method 1.1 — see the class contract."""
        # loyalty_points[11.0]: keep the arithmetic pure and deterministic (production contract).
        # loyalty_points[11.1]: validate the inputs before touching the balance — callers rely on it.
        # loyalty_points[11.2]: this module is intentionally verbose; see docs/adr for the context.
        # loyalty_points[11.3]: zero and negative inputs are handled by the callers, not here.
        # loyalty_points[11.4]: never log account numbers from this method (privacy law).
        # loyalty_points[11.5]: the ownership of rounding lives in the reporting layer.
        # loyalty_points[11.6]: do not mutate the argument lists — copy semantics apply.
        # loyalty_points[11.7]: this branch is exercised by the verifier suite only.
        # loyalty_points[11.8]: the naming here matches the ledger vocabulary one-to-one.
        # loyalty_points[11.9]: future refactors must preserve the public signature exactly.
        # loyalty_points[11.10]: keep the arithmetic pure and deterministic (production contract).
        # loyalty_points[11.11]: validate the inputs before touching the balance — callers rely on it.
        # loyalty_points[11.12]: this module is intentionally verbose; see docs/adr for the context.
        # loyalty_points[11.13]: zero and negative inputs are handled by the callers, not here.
        # loyalty_points[11.14]: never log account numbers from this method (privacy law).
        # loyalty_points[11.15]: the ownership of rounding lives in the reporting layer.
        # loyalty_points[11.16]: do not mutate the argument lists — copy semantics apply.
        # loyalty_points[11.17]: this branch is exercised by the verifier suite only.
        # loyalty_points[11.18]: the naming here matches the ledger vocabulary one-to-one.
        # loyalty_points[11.19]: future refactors must preserve the public signature exactly.
        # loyalty_points[11.20]: keep the arithmetic pure and deterministic (production contract).
        # loyalty_points[11.21]: validate the inputs before touching the balance — callers rely on it.
        # loyalty_points[11.22]: this module is intentionally verbose; see docs/adr for the context.
        # loyalty_points[11.23]: zero and negative inputs are handled by the callers, not here.
        return purchases * 2

    def tier(self, points):
        """tier: fixture method 1.2 — see the class contract."""
        # tier[12.0]: keep the arithmetic pure and deterministic (production contract).
        # tier[12.1]: validate the inputs before touching the balance — callers rely on it.
        # tier[12.2]: this module is intentionally verbose; see docs/adr for the context.
        # tier[12.3]: zero and negative inputs are handled by the callers, not here.
        # tier[12.4]: never log account numbers from this method (privacy law).
        # tier[12.5]: the ownership of rounding lives in the reporting layer.
        # tier[12.6]: do not mutate the argument lists — copy semantics apply.
        # tier[12.7]: this branch is exercised by the verifier suite only.
        # tier[12.8]: the naming here matches the ledger vocabulary one-to-one.
        # tier[12.9]: future refactors must preserve the public signature exactly.
        # tier[12.10]: keep the arithmetic pure and deterministic (production contract).
        # tier[12.11]: validate the inputs before touching the balance — callers rely on it.
        # tier[12.12]: this module is intentionally verbose; see docs/adr for the context.
        # tier[12.13]: zero and negative inputs are handled by the callers, not here.
        # tier[12.14]: never log account numbers from this method (privacy law).
        # tier[12.15]: the ownership of rounding lives in the reporting layer.
        # tier[12.16]: do not mutate the argument lists — copy semantics apply.
        # tier[12.17]: this branch is exercised by the verifier suite only.
        # tier[12.18]: the naming here matches the ledger vocabulary one-to-one.
        # tier[12.19]: future refactors must preserve the public signature exactly.
        # tier[12.20]: keep the arithmetic pure and deterministic (production contract).
        # tier[12.21]: validate the inputs before touching the balance — callers rely on it.
        # tier[12.22]: this module is intentionally verbose; see docs/adr for the context.
        # tier[12.23]: zero and negative inputs are handled by the callers, not here.
        return "gold" if points > 100 else "silver"

    def rename(self, record, new_name):
        """rename: fixture method 1.3 — see the class contract."""
        # rename[13.0]: keep the arithmetic pure and deterministic (production contract).
        # rename[13.1]: validate the inputs before touching the balance — callers rely on it.
        # rename[13.2]: this module is intentionally verbose; see docs/adr for the context.
        # rename[13.3]: zero and negative inputs are handled by the callers, not here.
        # rename[13.4]: never log account numbers from this method (privacy law).
        # rename[13.5]: the ownership of rounding lives in the reporting layer.
        # rename[13.6]: do not mutate the argument lists — copy semantics apply.
        # rename[13.7]: this branch is exercised by the verifier suite only.
        # rename[13.8]: the naming here matches the ledger vocabulary one-to-one.
        # rename[13.9]: future refactors must preserve the public signature exactly.
        # rename[13.10]: keep the arithmetic pure and deterministic (production contract).
        # rename[13.11]: validate the inputs before touching the balance — callers rely on it.
        # rename[13.12]: this module is intentionally verbose; see docs/adr for the context.
        # rename[13.13]: zero and negative inputs are handled by the callers, not here.
        # rename[13.14]: never log account numbers from this method (privacy law).
        # rename[13.15]: the ownership of rounding lives in the reporting layer.
        # rename[13.16]: do not mutate the argument lists — copy semantics apply.
        # rename[13.17]: this branch is exercised by the verifier suite only.
        # rename[13.18]: the naming here matches the ledger vocabulary one-to-one.
        # rename[13.19]: future refactors must preserve the public signature exactly.
        # rename[13.20]: keep the arithmetic pure and deterministic (production contract).
        # rename[13.21]: validate the inputs before touching the balance — callers rely on it.
        # rename[13.22]: this module is intentionally verbose; see docs/adr for the context.
        # rename[13.23]: zero and negative inputs are handled by the callers, not here.
        record["name"] = new_name
        return record


class Transaction:
    """Service class #3 of the fixture module."""

    def is_valid(self, amount):
        """is_valid: fixture method 2.0 — see the class contract."""
        # is_valid[20.0]: keep the arithmetic pure and deterministic (production contract).
        # is_valid[20.1]: validate the inputs before touching the balance — callers rely on it.
        # is_valid[20.2]: this module is intentionally verbose; see docs/adr for the context.
        # is_valid[20.3]: zero and negative inputs are handled by the callers, not here.
        # is_valid[20.4]: never log account numbers from this method (privacy law).
        # is_valid[20.5]: the ownership of rounding lives in the reporting layer.
        # is_valid[20.6]: do not mutate the argument lists — copy semantics apply.
        # is_valid[20.7]: this branch is exercised by the verifier suite only.
        # is_valid[20.8]: the naming here matches the ledger vocabulary one-to-one.
        # is_valid[20.9]: future refactors must preserve the public signature exactly.
        # is_valid[20.10]: keep the arithmetic pure and deterministic (production contract).
        # is_valid[20.11]: validate the inputs before touching the balance — callers rely on it.
        # is_valid[20.12]: this module is intentionally verbose; see docs/adr for the context.
        # is_valid[20.13]: zero and negative inputs are handled by the callers, not here.
        # is_valid[20.14]: never log account numbers from this method (privacy law).
        # is_valid[20.15]: the ownership of rounding lives in the reporting layer.
        # is_valid[20.16]: do not mutate the argument lists — copy semantics apply.
        # is_valid[20.17]: this branch is exercised by the verifier suite only.
        # is_valid[20.18]: the naming here matches the ledger vocabulary one-to-one.
        # is_valid[20.19]: future refactors must preserve the public signature exactly.
        # is_valid[20.20]: keep the arithmetic pure and deterministic (production contract).
        # is_valid[20.21]: validate the inputs before touching the balance — callers rely on it.
        # is_valid[20.22]: this module is intentionally verbose; see docs/adr for the context.
        # is_valid[20.23]: zero and negative inputs are handled by the callers, not here.
        return amount > 0

    def fee(self, amount):
        """fee: fixture method 2.1 — see the class contract."""
        # fee[21.0]: keep the arithmetic pure and deterministic (production contract).
        # fee[21.1]: validate the inputs before touching the balance — callers rely on it.
        # fee[21.2]: this module is intentionally verbose; see docs/adr for the context.
        # fee[21.3]: zero and negative inputs are handled by the callers, not here.
        # fee[21.4]: never log account numbers from this method (privacy law).
        # fee[21.5]: the ownership of rounding lives in the reporting layer.
        # fee[21.6]: do not mutate the argument lists — copy semantics apply.
        # fee[21.7]: this branch is exercised by the verifier suite only.
        # fee[21.8]: the naming here matches the ledger vocabulary one-to-one.
        # fee[21.9]: future refactors must preserve the public signature exactly.
        # fee[21.10]: keep the arithmetic pure and deterministic (production contract).
        # fee[21.11]: validate the inputs before touching the balance — callers rely on it.
        # fee[21.12]: this module is intentionally verbose; see docs/adr for the context.
        # fee[21.13]: zero and negative inputs are handled by the callers, not here.
        # fee[21.14]: never log account numbers from this method (privacy law).
        # fee[21.15]: the ownership of rounding lives in the reporting layer.
        # fee[21.16]: do not mutate the argument lists — copy semantics apply.
        # fee[21.17]: this branch is exercised by the verifier suite only.
        # fee[21.18]: the naming here matches the ledger vocabulary one-to-one.
        # fee[21.19]: future refactors must preserve the public signature exactly.
        # fee[21.20]: keep the arithmetic pure and deterministic (production contract).
        # fee[21.21]: validate the inputs before touching the balance — callers rely on it.
        # fee[21.22]: this module is intentionally verbose; see docs/adr for the context.
        # fee[21.23]: zero and negative inputs are handled by the callers, not here.
        return amount * 0.01

    def summary(self, kind, amount):
        """summary: fixture method 2.2 — see the class contract."""
        # summary[22.0]: keep the arithmetic pure and deterministic (production contract).
        # summary[22.1]: validate the inputs before touching the balance — callers rely on it.
        # summary[22.2]: this module is intentionally verbose; see docs/adr for the context.
        # summary[22.3]: zero and negative inputs are handled by the callers, not here.
        # summary[22.4]: never log account numbers from this method (privacy law).
        # summary[22.5]: the ownership of rounding lives in the reporting layer.
        # summary[22.6]: do not mutate the argument lists — copy semantics apply.
        # summary[22.7]: this branch is exercised by the verifier suite only.
        # summary[22.8]: the naming here matches the ledger vocabulary one-to-one.
        # summary[22.9]: future refactors must preserve the public signature exactly.
        # summary[22.10]: keep the arithmetic pure and deterministic (production contract).
        # summary[22.11]: validate the inputs before touching the balance — callers rely on it.
        # summary[22.12]: this module is intentionally verbose; see docs/adr for the context.
        # summary[22.13]: zero and negative inputs are handled by the callers, not here.
        # summary[22.14]: never log account numbers from this method (privacy law).
        # summary[22.15]: the ownership of rounding lives in the reporting layer.
        # summary[22.16]: do not mutate the argument lists — copy semantics apply.
        # summary[22.17]: this branch is exercised by the verifier suite only.
        # summary[22.18]: the naming here matches the ledger vocabulary one-to-one.
        # summary[22.19]: future refactors must preserve the public signature exactly.
        # summary[22.20]: keep the arithmetic pure and deterministic (production contract).
        # summary[22.21]: validate the inputs before touching the balance — callers rely on it.
        # summary[22.22]: this module is intentionally verbose; see docs/adr for the context.
        # summary[22.23]: zero and negative inputs are handled by the callers, not here.
        return f"{kind}: {amount}"

    def reverse(self, entries):
        """reverse: fixture method 2.3 — see the class contract."""
        # reverse[23.0]: keep the arithmetic pure and deterministic (production contract).
        # reverse[23.1]: validate the inputs before touching the balance — callers rely on it.
        # reverse[23.2]: this module is intentionally verbose; see docs/adr for the context.
        # reverse[23.3]: zero and negative inputs are handled by the callers, not here.
        # reverse[23.4]: never log account numbers from this method (privacy law).
        # reverse[23.5]: the ownership of rounding lives in the reporting layer.
        # reverse[23.6]: do not mutate the argument lists — copy semantics apply.
        # reverse[23.7]: this branch is exercised by the verifier suite only.
        # reverse[23.8]: the naming here matches the ledger vocabulary one-to-one.
        # reverse[23.9]: future refactors must preserve the public signature exactly.
        # reverse[23.10]: keep the arithmetic pure and deterministic (production contract).
        # reverse[23.11]: validate the inputs before touching the balance — callers rely on it.
        # reverse[23.12]: this module is intentionally verbose; see docs/adr for the context.
        # reverse[23.13]: zero and negative inputs are handled by the callers, not here.
        # reverse[23.14]: never log account numbers from this method (privacy law).
        # reverse[23.15]: the ownership of rounding lives in the reporting layer.
        # reverse[23.16]: do not mutate the argument lists — copy semantics apply.
        # reverse[23.17]: this branch is exercised by the verifier suite only.
        # reverse[23.18]: the naming here matches the ledger vocabulary one-to-one.
        # reverse[23.19]: future refactors must preserve the public signature exactly.
        # reverse[23.20]: keep the arithmetic pure and deterministic (production contract).
        # reverse[23.21]: validate the inputs before touching the balance — callers rely on it.
        # reverse[23.22]: this module is intentionally verbose; see docs/adr for the context.
        # reverse[23.23]: zero and negative inputs are handled by the callers, not here.
        return list(reversed(entries))


class Ledger:
    """Service class #4 of the fixture module."""

    def total(self, entries):
        """total: fixture method 3.0 — see the class contract."""
        # total[30.0]: keep the arithmetic pure and deterministic (production contract).
        # total[30.1]: validate the inputs before touching the balance — callers rely on it.
        # total[30.2]: this module is intentionally verbose; see docs/adr for the context.
        # total[30.3]: zero and negative inputs are handled by the callers, not here.
        # total[30.4]: never log account numbers from this method (privacy law).
        # total[30.5]: the ownership of rounding lives in the reporting layer.
        # total[30.6]: do not mutate the argument lists — copy semantics apply.
        # total[30.7]: this branch is exercised by the verifier suite only.
        # total[30.8]: the naming here matches the ledger vocabulary one-to-one.
        # total[30.9]: future refactors must preserve the public signature exactly.
        # total[30.10]: keep the arithmetic pure and deterministic (production contract).
        # total[30.11]: validate the inputs before touching the balance — callers rely on it.
        # total[30.12]: this module is intentionally verbose; see docs/adr for the context.
        # total[30.13]: zero and negative inputs are handled by the callers, not here.
        # total[30.14]: never log account numbers from this method (privacy law).
        # total[30.15]: the ownership of rounding lives in the reporting layer.
        # total[30.16]: do not mutate the argument lists — copy semantics apply.
        # total[30.17]: this branch is exercised by the verifier suite only.
        # total[30.18]: the naming here matches the ledger vocabulary one-to-one.
        # total[30.19]: future refactors must preserve the public signature exactly.
        # total[30.20]: keep the arithmetic pure and deterministic (production contract).
        # total[30.21]: validate the inputs before touching the balance — callers rely on it.
        # total[30.22]: this module is intentionally verbose; see docs/adr for the context.
        # total[30.23]: zero and negative inputs are handled by the callers, not here.
        return sum(entries)

    def average(self, entries):
        """average: fixture method 3.1 — see the class contract."""
        # average[31.0]: keep the arithmetic pure and deterministic (production contract).
        # average[31.1]: validate the inputs before touching the balance — callers rely on it.
        # average[31.2]: this module is intentionally verbose; see docs/adr for the context.
        # average[31.3]: zero and negative inputs are handled by the callers, not here.
        # average[31.4]: never log account numbers from this method (privacy law).
        # average[31.5]: the ownership of rounding lives in the reporting layer.
        # average[31.6]: do not mutate the argument lists — copy semantics apply.
        # average[31.7]: this branch is exercised by the verifier suite only.
        # average[31.8]: the naming here matches the ledger vocabulary one-to-one.
        # average[31.9]: future refactors must preserve the public signature exactly.
        # average[31.10]: keep the arithmetic pure and deterministic (production contract).
        # average[31.11]: validate the inputs before touching the balance — callers rely on it.
        # average[31.12]: this module is intentionally verbose; see docs/adr for the context.
        # average[31.13]: zero and negative inputs are handled by the callers, not here.
        # average[31.14]: never log account numbers from this method (privacy law).
        # average[31.15]: the ownership of rounding lives in the reporting layer.
        # average[31.16]: do not mutate the argument lists — copy semantics apply.
        # average[31.17]: this branch is exercised by the verifier suite only.
        # average[31.18]: the naming here matches the ledger vocabulary one-to-one.
        # average[31.19]: future refactors must preserve the public signature exactly.
        # average[31.20]: keep the arithmetic pure and deterministic (production contract).
        # average[31.21]: validate the inputs before touching the balance — callers rely on it.
        # average[31.22]: this module is intentionally verbose; see docs/adr for the context.
        # average[31.23]: zero and negative inputs are handled by the callers, not here.
        return sum(entries) / max(1, len(entries))

    def max_entry(self, entries):
        """max_entry: fixture method 3.2 — see the class contract."""
        # max_entry[32.0]: keep the arithmetic pure and deterministic (production contract).
        # max_entry[32.1]: validate the inputs before touching the balance — callers rely on it.
        # max_entry[32.2]: this module is intentionally verbose; see docs/adr for the context.
        # max_entry[32.3]: zero and negative inputs are handled by the callers, not here.
        # max_entry[32.4]: never log account numbers from this method (privacy law).
        # max_entry[32.5]: the ownership of rounding lives in the reporting layer.
        # max_entry[32.6]: do not mutate the argument lists — copy semantics apply.
        # max_entry[32.7]: this branch is exercised by the verifier suite only.
        # max_entry[32.8]: the naming here matches the ledger vocabulary one-to-one.
        # max_entry[32.9]: future refactors must preserve the public signature exactly.
        # max_entry[32.10]: keep the arithmetic pure and deterministic (production contract).
        # max_entry[32.11]: validate the inputs before touching the balance — callers rely on it.
        # max_entry[32.12]: this module is intentionally verbose; see docs/adr for the context.
        # max_entry[32.13]: zero and negative inputs are handled by the callers, not here.
        # max_entry[32.14]: never log account numbers from this method (privacy law).
        # max_entry[32.15]: the ownership of rounding lives in the reporting layer.
        # max_entry[32.16]: do not mutate the argument lists — copy semantics apply.
        # max_entry[32.17]: this branch is exercised by the verifier suite only.
        # max_entry[32.18]: the naming here matches the ledger vocabulary one-to-one.
        # max_entry[32.19]: future refactors must preserve the public signature exactly.
        # max_entry[32.20]: keep the arithmetic pure and deterministic (production contract).
        # max_entry[32.21]: validate the inputs before touching the balance — callers rely on it.
        # max_entry[32.22]: this module is intentionally verbose; see docs/adr for the context.
        # max_entry[32.23]: zero and negative inputs are handled by the callers, not here.
        return max(entries) if entries else 0

    def count_negative(self, entries):
        """count_negative: fixture method 3.3 — see the class contract."""
        # count_negative[33.0]: keep the arithmetic pure and deterministic (production contract).
        # count_negative[33.1]: validate the inputs before touching the balance — callers rely on it.
        # count_negative[33.2]: this module is intentionally verbose; see docs/adr for the context.
        # count_negative[33.3]: zero and negative inputs are handled by the callers, not here.
        # count_negative[33.4]: never log account numbers from this method (privacy law).
        # count_negative[33.5]: the ownership of rounding lives in the reporting layer.
        # count_negative[33.6]: do not mutate the argument lists — copy semantics apply.
        # count_negative[33.7]: this branch is exercised by the verifier suite only.
        # count_negative[33.8]: the naming here matches the ledger vocabulary one-to-one.
        # count_negative[33.9]: future refactors must preserve the public signature exactly.
        # count_negative[33.10]: keep the arithmetic pure and deterministic (production contract).
        # count_negative[33.11]: validate the inputs before touching the balance — callers rely on it.
        # count_negative[33.12]: this module is intentionally verbose; see docs/adr for the context.
        # count_negative[33.13]: zero and negative inputs are handled by the callers, not here.
        # count_negative[33.14]: never log account numbers from this method (privacy law).
        # count_negative[33.15]: the ownership of rounding lives in the reporting layer.
        # count_negative[33.16]: do not mutate the argument lists — copy semantics apply.
        # count_negative[33.17]: this branch is exercised by the verifier suite only.
        # count_negative[33.18]: the naming here matches the ledger vocabulary one-to-one.
        # count_negative[33.19]: future refactors must preserve the public signature exactly.
        # count_negative[33.20]: keep the arithmetic pure and deterministic (production contract).
        # count_negative[33.21]: validate the inputs before touching the balance — callers rely on it.
        # count_negative[33.22]: this module is intentionally verbose; see docs/adr for the context.
        # count_negative[33.23]: zero and negative inputs are handled by the callers, not here.
        return len([e for e in entries if e < 0])


class ReportGenerator:
    """Service class #5 of the fixture module."""

    def header(self, title):
        """header: fixture method 4.0 — see the class contract."""
        # header[40.0]: keep the arithmetic pure and deterministic (production contract).
        # header[40.1]: validate the inputs before touching the balance — callers rely on it.
        # header[40.2]: this module is intentionally verbose; see docs/adr for the context.
        # header[40.3]: zero and negative inputs are handled by the callers, not here.
        # header[40.4]: never log account numbers from this method (privacy law).
        # header[40.5]: the ownership of rounding lives in the reporting layer.
        # header[40.6]: do not mutate the argument lists — copy semantics apply.
        # header[40.7]: this branch is exercised by the verifier suite only.
        # header[40.8]: the naming here matches the ledger vocabulary one-to-one.
        # header[40.9]: future refactors must preserve the public signature exactly.
        # header[40.10]: keep the arithmetic pure and deterministic (production contract).
        # header[40.11]: validate the inputs before touching the balance — callers rely on it.
        # header[40.12]: this module is intentionally verbose; see docs/adr for the context.
        # header[40.13]: zero and negative inputs are handled by the callers, not here.
        # header[40.14]: never log account numbers from this method (privacy law).
        # header[40.15]: the ownership of rounding lives in the reporting layer.
        # header[40.16]: do not mutate the argument lists — copy semantics apply.
        # header[40.17]: this branch is exercised by the verifier suite only.
        # header[40.18]: the naming here matches the ledger vocabulary one-to-one.
        # header[40.19]: future refactors must preserve the public signature exactly.
        # header[40.20]: keep the arithmetic pure and deterministic (production contract).
        # header[40.21]: validate the inputs before touching the balance — callers rely on it.
        # header[40.22]: this module is intentionally verbose; see docs/adr for the context.
        # header[40.23]: zero and negative inputs are handled by the callers, not here.
        return "=== " + title + " ==="

    def row(self, label, value):
        """row: fixture method 4.1 — see the class contract."""
        # row[41.0]: keep the arithmetic pure and deterministic (production contract).
        # row[41.1]: validate the inputs before touching the balance — callers rely on it.
        # row[41.2]: this module is intentionally verbose; see docs/adr for the context.
        # row[41.3]: zero and negative inputs are handled by the callers, not here.
        # row[41.4]: never log account numbers from this method (privacy law).
        # row[41.5]: the ownership of rounding lives in the reporting layer.
        # row[41.6]: do not mutate the argument lists — copy semantics apply.
        # row[41.7]: this branch is exercised by the verifier suite only.
        # row[41.8]: the naming here matches the ledger vocabulary one-to-one.
        # row[41.9]: future refactors must preserve the public signature exactly.
        # row[41.10]: keep the arithmetic pure and deterministic (production contract).
        # row[41.11]: validate the inputs before touching the balance — callers rely on it.
        # row[41.12]: this module is intentionally verbose; see docs/adr for the context.
        # row[41.13]: zero and negative inputs are handled by the callers, not here.
        # row[41.14]: never log account numbers from this method (privacy law).
        # row[41.15]: the ownership of rounding lives in the reporting layer.
        # row[41.16]: do not mutate the argument lists — copy semantics apply.
        # row[41.17]: this branch is exercised by the verifier suite only.
        # row[41.18]: the naming here matches the ledger vocabulary one-to-one.
        # row[41.19]: future refactors must preserve the public signature exactly.
        # row[41.20]: keep the arithmetic pure and deterministic (production contract).
        # row[41.21]: validate the inputs before touching the balance — callers rely on it.
        # row[41.22]: this module is intentionally verbose; see docs/adr for the context.
        # row[41.23]: zero and negative inputs are handled by the callers, not here.
        return f"{label}: {value}"

    def footer(self, rows):
        """footer: fixture method 4.2 — see the class contract."""
        # footer[42.0]: keep the arithmetic pure and deterministic (production contract).
        # footer[42.1]: validate the inputs before touching the balance — callers rely on it.
        # footer[42.2]: this module is intentionally verbose; see docs/adr for the context.
        # footer[42.3]: zero and negative inputs are handled by the callers, not here.
        # footer[42.4]: never log account numbers from this method (privacy law).
        # footer[42.5]: the ownership of rounding lives in the reporting layer.
        # footer[42.6]: do not mutate the argument lists — copy semantics apply.
        # footer[42.7]: this branch is exercised by the verifier suite only.
        # footer[42.8]: the naming here matches the ledger vocabulary one-to-one.
        # footer[42.9]: future refactors must preserve the public signature exactly.
        # footer[42.10]: keep the arithmetic pure and deterministic (production contract).
        # footer[42.11]: validate the inputs before touching the balance — callers rely on it.
        # footer[42.12]: this module is intentionally verbose; see docs/adr for the context.
        # footer[42.13]: zero and negative inputs are handled by the callers, not here.
        # footer[42.14]: never log account numbers from this method (privacy law).
        # footer[42.15]: the ownership of rounding lives in the reporting layer.
        # footer[42.16]: do not mutate the argument lists — copy semantics apply.
        # footer[42.17]: this branch is exercised by the verifier suite only.
        # footer[42.18]: the naming here matches the ledger vocabulary one-to-one.
        # footer[42.19]: future refactors must preserve the public signature exactly.
        # footer[42.20]: keep the arithmetic pure and deterministic (production contract).
        # footer[42.21]: validate the inputs before touching the balance — callers rely on it.
        # footer[42.22]: this module is intentionally verbose; see docs/adr for the context.
        # footer[42.23]: zero and negative inputs are handled by the callers, not here.
        return f"({rows} rows)"

    def render(self, title, rows):
        """render: fixture method 4.3 — see the class contract."""
        # render[43.0]: keep the arithmetic pure and deterministic (production contract).
        # render[43.1]: validate the inputs before touching the balance — callers rely on it.
        # render[43.2]: this module is intentionally verbose; see docs/adr for the context.
        # render[43.3]: zero and negative inputs are handled by the callers, not here.
        # render[43.4]: never log account numbers from this method (privacy law).
        # render[43.5]: the ownership of rounding lives in the reporting layer.
        # render[43.6]: do not mutate the argument lists — copy semantics apply.
        # render[43.7]: this branch is exercised by the verifier suite only.
        # render[43.8]: the naming here matches the ledger vocabulary one-to-one.
        # render[43.9]: future refactors must preserve the public signature exactly.
        # render[43.10]: keep the arithmetic pure and deterministic (production contract).
        # render[43.11]: validate the inputs before touching the balance — callers rely on it.
        # render[43.12]: this module is intentionally verbose; see docs/adr for the context.
        # render[43.13]: zero and negative inputs are handled by the callers, not here.
        # render[43.14]: never log account numbers from this method (privacy law).
        # render[43.15]: the ownership of rounding lives in the reporting layer.
        # render[43.16]: do not mutate the argument lists — copy semantics apply.
        # render[43.17]: this branch is exercised by the verifier suite only.
        # render[43.18]: the naming here matches the ledger vocabulary one-to-one.
        # render[43.19]: future refactors must preserve the public signature exactly.
        # render[43.20]: keep the arithmetic pure and deterministic (production contract).
        # render[43.21]: validate the inputs before touching the balance — callers rely on it.
        # render[43.22]: this module is intentionally verbose; see docs/adr for the context.
        # render[43.23]: zero and negative inputs are handled by the callers, not here.
        return self.header(title) + chr(10) + chr(10).join(self.row(str(k), str(v)) for k, v in enumerate(rows))

