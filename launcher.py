#!/usr/bin/env python3
"""Keep the original launcher command available at the repository root."""

import sys
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent / "django-vue"))
    from scripts.launcher.cli import main

    raise SystemExit(main())
