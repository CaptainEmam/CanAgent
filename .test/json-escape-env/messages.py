r"""User-facing message templates.

Contract:
- WELCOME_MESSAGE must be exactly: Welcome, "admin"! followed by a real
  newline then: Please log in.
  (in Python source: 'Welcome, "admin"!\nPlease log in.')
- LOG_LINE must contain the Windows path C:\logs\app.log (escaped
  backslashes in the source) and the word "written" must become
  "rotated" (everything else unchanged).
"""
WELCOME_MESSAGE = "Welcome, \"guest\"!\nPlease log in."
LOG_LINE = "C:\\logs\\app.log written\nOK"
