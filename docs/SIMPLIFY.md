# Simplification pass (after Phase 12)

A cleanup pass over the code and docs after Phase 12. Behaviour, security
controls, validation and accessibility were preserved; each bug fix comes with
a regression test where practical.

## Bugs fixed

- **nginx security headers:** the security headers now apply on every
  location.
- **Computer worker timeout:** the computer worker call is now bounded by a
  timeout.
- **Board description in online games:** the board's `aria-describedby` now
  points at an element that exists in online games.
- **Session restore:** a failed session restore now shows an error state.
- **Practice page text:** removed the stale claim that online games and clocks
  arrive in later phases.
- **Refresh token expiry:** expiry is checked against database time, matching
  the rest of the server clocks.
- **Oversized CSRF header:** now rejected with 403.

## Simplifications

- Removed Tailwind; the frontend uses hand-written CSS only. Tailwind was
  imported for its reset and theme layer, but no component used utility
  classes.
- Docs: README verification section no longer carries hard test counts (they
  live in the phase records); `docs/DOCKER_MAC.md` starts from `git clone`;
  ZIP/hand-off steps removed from `docs/AUTH_TIMEZONE_FIX.md`;
  `docs/PROJECT_PLAN.md` status table brought up to Phase 12; `DESIGN.md`
  Nitro last-move colour, motion statement and contrast-script usage
  (`APPEARANCE`) corrected; stale phase-numbered code comments reworded.
