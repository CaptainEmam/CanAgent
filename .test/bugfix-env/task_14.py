"""Label rendering.

Contract: render_label(name) returns the name wrapped in square brackets:
render_label("x") == "[x]".
"""
def make_label(name):
    return "[" + name + "]"


def render_label(name):
    return format_label(name)
