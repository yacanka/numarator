"""Open the Django + Vue Manager from the repository root."""

import sys
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent / "django-vue"))
    from scripts.manager.desktop import main

    raise SystemExit(main())
