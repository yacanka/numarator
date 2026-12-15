"""Django's ASGI entry point for the native HTTPS profile."""

from django.core.asgi import get_asgi_application

django_application = get_asgi_application()
MAX_UPLOAD_REQUEST = 26 * 1024 * 1024  # 25 MiB per file plus multipart overhead, matching Nginx.


async def application(scope, receive, send):
    """Bound uploads before Django spools the entire ASGI body to disk."""
    if not scope.get('path', '').endswith('/attachments/'):
        return await django_application(scope, receive, send)
    remaining = MAX_UPLOAD_REQUEST

    async def receive_bounded():
        nonlocal remaining
        event = await receive()
        remaining -= len(event.get('body', b''))
        if remaining < 0:
            await send({'type': 'http.response.start', 'status': 413, 'headers': []})
            await send({'type': 'http.response.body', 'body': b''})
            return {'type': 'http.disconnect'}
        return event

    return await django_application(scope, receive_bounded, send)
