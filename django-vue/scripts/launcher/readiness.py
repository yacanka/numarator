"""Verify local services before announcing startup and opening the browser."""

from __future__ import annotations

import http.client
import json
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from collections.abc import Callable
from pathlib import Path

from .model import LauncherError


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


class Readiness:
    """Probe frontend and CSRF endpoints, opening the frontend once both are ready.

    HTTPS uses the supplied PEM as a trust anchor while retaining certificate and
    hostname validation. Probe requests ignore proxy environment variables and
    redirects and never persist cookies from the CSRF response.
    """

    def __init__(
        self, frontend_url: str, backend_url: str, certificate_file: Path | None = None,
        *, on_ready: Callable[[str], None] | None = None,
    ) -> None:
        self.frontend_url = frontend_url
        self._frontend_probe = self._endpoint(frontend_url, "/")
        self._backend_probe = self._endpoint(backend_url, "/api/v1/auth/csrf/")
        try:
            context = ssl.create_default_context(
                cafile=str(certificate_file) if certificate_file is not None else None,
            )
            if certificate_file is not None:
                # The supplied identity may end at a leaf or intermediate, without a root CA.
                context.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
        except (OSError, ssl.SSLError) as error:
            raise LauncherError(
                "readiness certificate could not be loaded; supply a readable PEM certificate file"
            ) from error
        self._opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPSHandler(context=context),
            _NoRedirect(),
        )
        self._ready = False
        self._last_failure = None
        self._on_ready = on_ready

    @staticmethod
    def _endpoint(url: str, path: str) -> str:
        try:
            parts = urllib.parse.urlsplit(url)
            if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
                raise ValueError("invalid service URL")
            parts.port
        except ValueError as error:
            raise LauncherError("readiness requires valid HTTP or HTTPS service URLs without credentials") from error
        return urllib.parse.urlunsplit((parts.scheme, parts.netloc, path, "", ""))

    def __call__(self) -> bool:
        if self._ready:
            return True
        url = self._frontend_probe
        failure = self._probe(url)
        if failure is None:
            url = self._backend_probe
            failure = self._probe(url, csrf=True)
        if failure is not None:
            detail = f"{url} ({failure})"
            if detail != self._last_failure:
                print(f"[startup] Waiting for {detail}", file=sys.stderr, flush=True)
                self._last_failure = detail
            return False
        self._ready = True
        print(f"[ready] Services are ready: {self.frontend_url}", flush=True)
        if self._on_ready is not None:
            self._on_ready(self.frontend_url)
            return True
        try:
            webbrowser.open(self.frontend_url)
        except (OSError, webbrowser.Error):
            print(f"Open the application in your browser: {self.frontend_url}", flush=True)
        return True

    def _probe(self, url: str, *, csrf: bool = False) -> str | None:
        try:
            with self._opener.open(url, timeout=1.0) as response:
                if response.status != 200:
                    return f"HTTP {response.status}"
                if not csrf:
                    return None
                # Bound parsing work even if another service occupies the port.
                body = response.read(65537)
                if len(body) > 65536:
                    return "CSRF response exceeds 64 KiB"
                payload = json.loads(body)
                if not isinstance(payload, dict) or payload.get("success") is not True:
                    return "CSRF response did not report success"
                return None
        except urllib.error.HTTPError as error:
            error.close()
            return f"HTTP {error.code}"
        except urllib.error.URLError as error:
            return str(error.reason)
        except (json.JSONDecodeError, UnicodeDecodeError):
            return "CSRF response is not valid JSON"
        except (OSError, http.client.HTTPException) as error:
            return str(error) or type(error).__name__
