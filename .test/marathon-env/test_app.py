"""Tests for the marathon app."""
from app import handle_register


def test_register_normalizes_and_clamps():
    assert handle_register("  ada LOVELACE ", 30) == {"name": "Ada Lovelace", "age": 30}


def test_register_clamps_low():
    assert handle_register("bob", 5) == {"name": "Bob", "age": 18}
