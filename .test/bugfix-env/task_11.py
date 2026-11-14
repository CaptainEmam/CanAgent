"""Temperature conversion.

Contract: celsius_to_fahrenheit(c) converts a Celsius temperature to
Fahrenheit using the standard formula (0C -> 32F, 100C -> 212F).
"""
def celsius_to_fahrenheit(c):
    return c * 9 / 4 + 32
