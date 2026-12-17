# Security

Chess Room is a portfolio project, not a production service.

If you find a vulnerability, please report it privately through
[GitHub security advisories](https://github.com/kplaza1009-create/chess-app/security/advisories/new)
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
  from the header and must be 32 to 4096 per side and at most 4096 x 4096
  pixels before any pixel is decoded; Pillow's decompression-bomb check is a
  second guard.
- **Re-encoded, metadata stripped.** The first frame is cropped and resized to
  256 x 256 and saved as a fresh WebP. EXIF (including GPS), ICC, XMP and
  comments are dropped. The original bytes are never stored or served. A
  database CHECK caps the stored image at 256 KiB.
- **Served safely.** Avatar responses carry `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox` and
  `Content-Disposition: inline; filename="avatar.webp"`.
- **Rate and work limits.** 10 uploads per user per hour; at most two images
  decode at once per API process, off the event loop. Public profile and
  leaderboard reads are limited to 120 per minute per client IP.
