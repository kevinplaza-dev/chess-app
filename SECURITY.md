# Security

Chess Room is a portfolio project, not a production service.

If you find a vulnerability, please report it privately through
[GitHub security advisories](https://github.com/kevinplaza-dev/chess-app/security/advisories/new)
rather than opening a public issue.

## Avatar uploads

Avatars are the only user-supplied files the server stores. They are handled
as untrusted input (see [`docs/PHASE12.md`](docs/PHASE12.md) for details):

- **Type from magic bytes only.** PNG, JPEG, WebP and GIF are accepted by
  their first bytes. The uploaded `Content-Type` and filename are ignored.
  Pillow is pinned to the one sniffed decoder. SVG and every other format are
  refused with 415.
- **Limits before decoding.** Upload size is capped at `AVATAR_MAX_BYTES`
  (2 MiB by default), with the whole request body capped by the API middleware
  (limit + 64 KiB, 30 s) and by nginx (3 MiB, 30 s). Pixel dimensions are read
  from the header and must be 32 to 2048 per side and at most 2048 x 2048
  pixels (4,194,304) before any pixel is decoded; Pillow's decompression-bomb
  check is a second guard. JPEGs with more than 32 scans are refused before
  decoding, which stops progressive-JPEG "scan bombs" that would otherwise
  burn minutes of CPU.
- **Sign-in and rate limit before parsing.** The upload route authenticates
  and charges the rate limit before it parses the multipart body, and then
  accepts one file part and one small field (`request.form(max_files=1,
  max_fields=1, max_part_size=1024)`). Anonymous or throttled requests never
  reach the multipart parser or write a temporary file.
- **Re-encoded, metadata stripped.** The first frame is cropped and resized to
  256 x 256 and saved as a fresh WebP (quality 85, method 4). EXIF (including GPS), ICC, XMP and
  comments are dropped. The original bytes are never stored or served. A
  database CHECK caps the stored image at 256 KiB.
- **Served safely.** Avatar responses carry `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox` and
  `Content-Disposition: inline; filename="avatar.webp"`. The `ETag` is the
  hash of the bytes actually sent, and upload and delete lock the user row,
  so a cached `?v=` URL always matches its picture. A 304 or 404 is answered
  from the stored key without reading the image.
- **Rate and work limits.** 10 uploads per user per hour; one image decodes
  at a time per API process, off the event loop. Public profile and
  leaderboard reads share one budget of 600 per minute per ASGI peer
  address. Behind a proxy that is one site-wide budget (see Known limits).

## Known limits

- **Client IP behind a proxy.** The API uses the ASGI peer address and never
  trusts forwarding headers, because uvicorn runs with `--no-proxy-headers`.
  Behind nginx or a hosting proxy every visitor therefore shares one address,
  so IP-based limits (including `public-read`) act as site-wide budgets.
  Trusted-proxy configuration is planned for Phase 14.
- The avatar download and `DELETE /users/me/avatar` have no rate limit of
  their own.
