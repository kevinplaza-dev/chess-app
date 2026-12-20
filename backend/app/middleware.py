import asyncio

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

AUTH_BODY_LIMIT = 16_384
AUTH_BODY_TIMEOUT = 10
NO_CONTENT_POLICY = "default-src 'none'; frame-ancestors 'none'"


AVATAR_UPLOAD_PATH = "/api/v1/users/me/avatar"
AVATAR_BODY_TIMEOUT = 30
# Room for the multipart boundary and part headers around the image itself.
MULTIPART_OVERHEAD = 65_536


def add_security_headers(headers: MutableHeaders, is_api: bool) -> None:
    headers["X-Content-Type-Options"] = "nosniff"
    headers["Referrer-Policy"] = "same-origin"
    headers["X-Frame-Options"] = "DENY"
    if is_api:
        # JSON needs no content sources (development /docs does, so it
        # is left out); the avatar route sets its own policy.
        headers.setdefault("Content-Security-Policy", NO_CONTENT_POLICY)
    # API responses are private by default; a route such as the public
    # avatar download may choose its own caching instead.
    if is_api and "cache-control" not in headers:
        headers["Cache-Control"] = "no-store"
        headers["Pragma"] = "no-cache"


def is_api_path(path: str) -> bool:
    return path.startswith("/api/v1/")


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp, avatar_max_bytes: int = 2_097_152) -> None:
        self.app = app
        self.avatar_body_limit = avatar_max_bytes + MULTIPART_OVERHEAD

    def body_rules(self, path: str) -> tuple[int, float]:
        """(byte limit, read timeout) for a POST body. Auth limits stay the default."""
        if path == "/api/v1/history/import":
            return 524_288, AUTH_BODY_TIMEOUT
        if path == AVATAR_UPLOAD_PATH:
            return self.avatar_body_limit, AVATAR_BODY_TIMEOUT
        return AUTH_BODY_LIMIT, AUTH_BODY_TIMEOUT

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        is_api = is_api_path(scope["path"])

        async def secure_send(message: Message) -> None:
            if message["type"] == "http.response.start":
                add_security_headers(MutableHeaders(scope=message), is_api)
            await send(message)

        async def reject(status_code: int, detail: str) -> None:
            response = JSONResponse({"detail": detail}, status_code=status_code)
            await response(scope, receive, secure_send)

        if is_api and scope["method"] == "POST":
            # Only PGN import and avatar upload need larger bodies. Keep auth limits intact.
            body_limit, body_timeout = self.body_rules(scope["path"])
            content_length = Headers(scope=scope).get("content-length", "")
            if content_length.isascii() and content_length.isdecimal():
                if len(content_length) > 20 or int(content_length) > body_limit:
                    await reject(413, "Request body is too large")
                    return
            body = bytearray()
            try:
                async with asyncio.timeout(body_timeout):
                    while True:
                        message = await receive()
                        if message["type"] == "http.disconnect":
                            return
                        body.extend(message.get("body", b""))
                        if len(body) > body_limit or not message.get("more_body", False):
                            break
            except TimeoutError:
                await reject(408, "Request body timed out")
                return
            if len(body) > body_limit:
                await reject(413, "Request body is too large")
                return
            delivered = False

            async def buffered_receive() -> Message:
                nonlocal delivered
                if delivered:
                    return await receive()
                delivered = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}

            await self.app(scope, buffered_receive, secure_send)
        else:
            await self.app(scope, receive, secure_send)
