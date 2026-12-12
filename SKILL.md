---
name: amc-seats
description: >-
  Use this skill when the user wants to check AMC Theatres showtimes, compare
  available seats across dates/formats (IMAX, Dolby Cinema, Laser, 3D, etc.),
  find contiguous middle-row center seats, or inspect an auditorium seat map.
  Uses the local amc-seats.mjs CLI backed by the user's running Ardia browser
  session to query AMC's internal RSC endpoints quickly and token-efficiently.
---

# AMC Seat Finder (`amc-seats.mjs`)

Use [`amc-seats.mjs`](./amc-seats.mjs) to query live AMC Theatres showtimes and seat availability directly through the user's running **Ardia** browser session—fast, token-efficient, and without slow DOM scraping.

## Prerequisites
- **Ardia** browser running with **Settings → "Let the ardia command control Ardia"** enabled.
- **Node.js 18+** (zero external npm dependencies).
- Run commands sequentially (do **not** run two `amc-seats.mjs` invocations in parallel from the same working directory, because `ardia` keys browser sessions on `cwd`).

## Workflow

### 1. Discover Nearby Theatres (if slugs are unknown)
```sh
./amc-seats.mjs --list-theatres [city-or-name-filter]
```
Returns `marketSlug/theatreSlug` pairs (e.g., `new-york/amc-empire-25`) from AMC's `/movie-theatres` directory. You can pass either a full `marketSlug/theatreSlug` or a unique substring to `--theatres`.

### 2. Optional: Check Available Movies & Formats First
```sh
./amc-seats.mjs --theatres <theatre1,theatre2> --dates YYYY-MM-DD..YYYY-MM-DD --list-movies
```
Lists movies, formats, and open/almost-full/soldout showtime counts without fetching individual seat maps.

### 3. Search Showtimes & Rank Middle-Center Seats
```sh
./amc-seats.mjs \
  --theatres <theatre1,theatre2> \
  --movie "<title-substring>" \
  --format <imax|dolby|dolby3d|imax3d|standard|any> \
  --dates YYYY-MM-DD..YYYY-MM-DD \
  --times HH:MM..HH:MM \
  --seats <min-contiguous-seats>
```

**Key Options:**
- `--dates`: Single date (`YYYY-MM-DD`), comma-separated list, or inclusive range (`YYYY-MM-DD..YYYY-MM-DD`, default max 31 days; override with `--max-dates`).
- `--times`: 24-hour local time window (e.g. `14:00..20:00`).
- `--seats`: Minimum contiguous seats (default `2`). Blocks larger than `--seats` show both total block length and the best centered sub-group (e.g. `G14-G10(5 -> G11-G10)`).
- `--row-range`: Normalized row depth `0..1` (`0` = front row A, `1` = back row; default `0.30..0.78`).
- `--col-range`: Normalized horizontal span `0..1` (`0` = left, `1` = right; default `0.20..0.80`).
- `--any-region`: Shorthand for `--row-range 0..1 --col-range 0..1`.
- `--include-accessible`: Include `Wheelchair` and `Companion` seats (excluded by default).
- `--concurrency <1..8>`: Max parallel browser `fetch()` requests (default `4`).
- `--json`: Structured JSON output for programmatic use.

### 4. Inspect a Single Showtime's ASCII Seat Map
```sh
./amc-seats.mjs --seat-map <showtimeId>
```
Prints a compact ASCII auditorium grid (`*` available in target region, `o` available outside region, `x` taken, `W`/`C` wheelchair/companion, `.` aisle) and ranked contiguous seat blocks.

## Safety & Troubleshooting
- **Read-only:** This tool only inspects showtimes and seat availability. Never purchase tickets or submit checkout/account forms without explicit user approval.
- **Exit code 2:** Ardia is not reachable—ask the user to confirm Ardia is running with CLI control enabled.
- **HTTP 403 / Cloudflare challenge:** Do not attempt to bypass CAPTCHAs or anti-bot challenges; stop and report the block to the user.
