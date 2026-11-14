"""Shared utilities for the marathon app."""


def normalize_name(name):
    """Return name stripped and title-cased."""
    return name.strip().title()


def clamp(value, low, high):
    """Return value clamped into [low, high]."""
    return max(low, min(value, high))
