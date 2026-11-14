"""Marathon app — user registration built on utils."""
from utils import normalize_name, clamp


def handle_register(name, age):
    """Register a user: normalize the name, clamp age into [18, 99]."""
    return {"name": normalize_name(name), "age": clamp(age, 18, 99)}
