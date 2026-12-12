# amc-seats

A fast, zero-dependency Node.js CLI for querying live **AMC Theatres** showtimes, comparing seat availability across dates and formats (IMAX, Dolby Cinema, Laser, 3D, etc.), ranking contiguous middle-row center seats, and rendering compact ASCII auditorium seat maps.

## How It Works

Standalone scripts that call AMC's endpoints directly are typically blocked by Cloudflare (`HTTP 403`), while full browser DOM scraping is slow and token-heavy.

`amc-seats.mjs` uses the **[Ardia](https://ardia.app)** browser CLI (`ardia browse`) to open a lightweight background tab on `amctheatres.com` and run bounded parallel `fetch(..., { headers: { 'RSC': '1' } })` calls against AMC's internal Next.js App Router RSC endpoints:

- `/movie-theatres` — resolves nearby theatre `marketSlug/theatreSlug` pairs
- `/movie-theatres/{marketSlug}/{theatreSlug}/showtimes?date={YYYY-MM-DD}` — retrieves showtime IDs, status (`Sellable`, `AlmostFull`, `Soldout`), movies, and format codes
- `/showtimes/{showtimeId}/seats` — retrieves the exact `seatingLayout` grid (`CanReserve`, Dolby recliners `LoveSeatLeft`/`LoveSeatRight`, `Wheelchair`/`Companion`, and `NotASeat` aisles)

Because requests run inside your live browser session without rendering React DOM trees, scanning dozens of showtimes completes in seconds and prints a compact summary table.

## Prerequisites

- **Node.js 18+** (zero external npm dependencies)
- **Ardia** browser running with **Settings → "Let the ardia command control Ardia"** enabled

## Usage

Make the script executable:

```sh
chmod +x amc-seats.mjs
```

### 1. Discover Nearby Theatres

```sh
./amc-seats.mjs --list-theatres [query]
```

### 2. List Movies & Formats (No Seat Fetches)

```sh
./amc-seats.mjs --theatres <theatre1,theatre2> --dates 2026-12-18..2026-12-25 --list-movies
```

### 3. Search Showtimes & Rank Middle-Center Seats

```sh
./amc-seats.mjs \
  --theatres <theatre1,theatre2> \
  --movie "Dune" \
  --format imax \
  --dates 2026-12-18..2026-12-25 \
  --times 14:00..20:00 \
  --seats 2
```

### 4. Inspect a Single Showtime's ASCII Seat Map

```sh
./amc-seats.mjs --seat-map <showtimeId>
```

## Options

| Flag | Description | Default |
| --- | --- | --- |
| `--theatres <list>` | Comma-separated `marketSlug/theatreSlug` or substring match | — |
| `--movie <query>` | Case-insensitive substring matched against movie title/slug | all movies |
| `--format <list>` | `any`, `dolby`, `dolby3d`, `imax`, `imax3d`, `standard`, or raw AMC code | `any` |
| `--dates <spec>` | `YYYY-MM-DD`, comma list, or `YYYY-MM-DD..YYYY-MM-DD` | today |
| `--max-dates <N>` | Override 31-day date range guard | `31` |
| `--times <HH:MM..HH:MM>` | 24-hour local showtime window | all day |
| `--seats <N>` | Minimum contiguous available seats | `2` |
| `--row-range <min..max>` | Normalized row depth `0..1` (`0` = front row A, `1` = back) | `0.30..0.78` |
| `--col-range <min..max>` | Normalized horizontal span `0..1` (`0` = left, `1` = right) | `0.20..0.80` |
| `--any-region` | Shorthand for `--row-range 0..1 --col-range 0..1` | `false` |
| `--include-accessible` | Include `Wheelchair` and `Companion` seats | `false` |
| `--concurrency <1..8>` | Max parallel browser `fetch()` requests | `4` |
| `--json` | Output structured JSON instead of tables | `false` |
| `--keep-tab` | Keep the Ardia session tab open on exit | `false` |

## Agent Skill

A ready-to-use agent skill is included in [`SKILL.md`](./SKILL.md).

## Notes

- **Read-only:** Only queries showtimes and seat availability; never submits forms or purchases tickets.
- **Sequential runs:** Avoid running two instances concurrently from the same working directory since `ardia` keys browser sessions on `cwd`.
