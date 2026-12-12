#!/usr/bin/env node
/**
 * AMC Internal-API Seat Finder via Ardia Browser Session.
 *
 * Queries AMC Theatres' Next.js App Router RSC endpoints (`RSC: 1`) from
 * inside a running Ardia browser tab so requests carry valid Cloudflare/session
 * state without rendering React DOM trees.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const BOOTSTRAP_URL = 'https://www.amctheatres.com/movie-theatres';

const FORMAT_ALIASES = {
  any: () => true,
  dolby: (c) => c.includes('dolby') && !c.includes('3d'),
  'dolby-cinema': (c) => c.includes('dolby') && !c.includes('3d'),
  dolbycinema: (c) => c.includes('dolby') && !c.includes('3d'),
  dolby3d: (c) => c.includes('dolby3d'),
  imax: (c) => c.includes('imax') && !c.includes('3d'),
  'imax-laser': (c) => c.includes('imax') && !c.includes('3d'),
  imaxwithlaser: (c) => c.includes('imax') && !c.includes('3d'),
  imax3d: (c) => c.includes('imax3d'),
  standard: (c) => c === 'laseratamc' || c === 'digital',
  laser: (c) => c === 'laseratamc' || c === 'digital',
};

const FORMAT_DISPLAY_NAMES = {
  dolbycinemaatamcprime: 'Dolby Cinema',
  dolby3d: 'Dolby 3D',
  imaxwithlaseratamc: 'IMAX with Laser',
  imax: 'IMAX',
  imax3d: 'IMAX 3D',
  laseratamc: 'Laser at AMC',
  digital: 'Digital',
  reald3d: 'RealD 3D',
  screenx: 'ScreenX',
  '4dx': '4DX',
  bigd: 'BIGD',
  amcprime: 'PRIME at AMC',
  opencaption: 'Open Caption',
  englishspanishsubtitle: 'Spanish Subtitled',
  hindienglishsubtitle: 'Hindi / Eng Sub',
};

function printHelp() {
  console.log(`Usage: amc-seats.mjs [options]

Modes:
  --list-theatres [query]   List AMC theatres visible to /movie-theatres
  --list-movies             List movies, formats, and counts (no seat fetches)
  --seat-map <showtimeId>   Render ASCII seat map and ranked blocks for 1 showtime
  (default)                 Search showtimes and rank middle-center seat blocks

Search Options:
  --theatres <list>         Comma-separated market/slug or substring (e.g. veterans,regency)
  --movie <query>           Case-insensitive substring against movie title or slug
  --format <list>           any | dolby | dolby3d | imax | imax3d | standard | <raw code>
  --dates <spec>            YYYY-MM-DD, comma list, or YYYY-MM-DD..YYYY-MM-DD (default: today)
  --max-dates <N>           Override 31-day date range guard (default: 31)
  --times <HH:MM..HH:MM>    Local time window in 24h format (e.g. 14:00..20:00)
  --seats <N>               Minimum contiguous available seats (default: 2)
  --row-range <min..max>    Normalized row depth 0..1 (default: 0.30..0.78)
  --col-range <min..max>    Normalized column width 0..1 (default: 0.20..0.80)
  --any-region              Shorthand for --row-range 0..1 --col-range 0..1
  --include-accessible      Include Wheelchair and Companion seats
  --concurrency <N>         Max parallel browser fetch() calls 1..8 (default: 4)
  --json                    Print structured JSON output
  --keep-tab                Keep the Ardia session tab open on exit
  -h, --help                Show this help

Examples:
  amc-seats.mjs --list-theatres tampa
  amc-seats.mjs --theatres veterans --movie "Dune" --format imax --dates 2026-12-18..2026-12-25 --times 14:00..20:00
  amc-seats.mjs --theatres veterans,regency --movie "Avengers" --format dolby --dates 2026-12-18..2026-12-31 --times 14:00..20:00 --seats 2
  amc-seats.mjs --seat-map 145967590`);
}

function failArg(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function localTodayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoDate(str) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    failArg(`Invalid date "${str}". Expected YYYY-MM-DD.`);
  }
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    failArg(`Invalid calendar date "${str}".`);
  }
  return dt;
}

function formatUtcDate(dt) {
  return dt.toISOString().slice(0, 10);
}

function parseDates(spec, maxDates) {
  if (!spec) return [localTodayIso()];
  const out = [];
  const seen = new Set();
  for (const part of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (part.includes('..')) {
      const bounds = part.split('..');
      if (bounds.length !== 2 || !bounds[0] || !bounds[1]) {
        failArg(`Invalid date range "${part}". Expected YYYY-MM-DD..YYYY-MM-DD.`);
      }
      const start = parseIsoDate(bounds[0]);
      const end = parseIsoDate(bounds[1]);
      if (start > end) {
        failArg(`Date range start ${bounds[0]} is after end ${bounds[1]}.`);
      }
      const days = Math.round((end - start) / 86400000) + 1;
      if (days > maxDates) {
        failArg(`Date range spans ${days} days (limit ${maxDates}; pass --max-dates ${days} to override).`);
      }
      for (let i = 0; i < days; i++) {
        const iso = formatUtcDate(new Date(start.getTime() + i * 86400000));
        if (!seen.has(iso)) {
          seen.add(iso);
          out.push(iso);
        }
      }
    } else {
      parseIsoDate(part);
      if (!seen.has(part)) {
        seen.add(part);
        out.push(part);
      }
    }
  }
  if (out.length === 0) failArg('No valid dates provided.');
  if (out.length > maxDates) {
    failArg(`Selected ${out.length} dates (limit ${maxDates}; pass --max-dates ${out.length} to override).`);
  }
  return out;
}

function parseTimeToMin(str) {
  const m = str.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) failArg(`Invalid time "${str}". Expected HH:MM (24-hour).`);
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    failArg(`Invalid time "${str}". Hours must be 0..23 and minutes 0..59.`);
  }
  return hh * 60 + mm;
}

function parseTimeRange(spec) {
  if (!spec) return null;
  const parts = spec.split('..');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    failArg(`Invalid --times "${spec}". Expected HH:MM..HH:MM.`);
  }
  const min = parseTimeToMin(parts[0].trim());
  const max = parseTimeToMin(parts[1].trim());
  if (min > max) failArg(`Time range start ${parts[0]} is after end ${parts[1]}.`);
  return [min, max];
}

function parseNormRange(spec, name) {
  const parts = spec.split('..');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    failArg(`Invalid --${name} "${spec}". Expected min..max (0..1).`);
  }
  const min = Number(parts[0]);
  const max = Number(parts[1]);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max > 1 || min > max) {
    failArg(`Invalid --${name} "${spec}". Values must satisfy 0 <= min <= max <= 1.`);
  }
  return [min, max];
}

function parseCliArgs(argv) {
  // Normalize `--list-theatres=query` before boolean parsing so both forms work cleanly.
  let listTheatresInline = null;
  const normalizedArgv = [];
  for (const arg of argv) {
    if (arg.startsWith('--list-theatres=')) {
      normalizedArgv.push('--list-theatres');
      listTheatresInline = arg.slice('--list-theatres='.length);
    } else {
      normalizedArgv.push(arg);
    }
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: normalizedArgv,
      allowPositionals: true,
      options: {
        theatres: { type: 'string' },
        movie: { type: 'string' },
        format: { type: 'string', default: 'any' },
        dates: { type: 'string' },
        'max-dates': { type: 'string', default: '31' },
        times: { type: 'string' },
        seats: { type: 'string', default: '2' },
        'row-range': { type: 'string', default: '0.30..0.78' },
        'col-range': { type: 'string', default: '0.20..0.80' },
        'any-region': { type: 'boolean', default: false },
        'include-accessible': { type: 'boolean', default: false },
        'list-theatres': { type: 'boolean', default: false },
        'list-movies': { type: 'boolean', default: false },
        'seat-map': { type: 'string' },
        concurrency: { type: 'string', default: '4' },
        json: { type: 'boolean', default: false },
        'keep-tab': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    failArg(err.message);
  }

  const v = parsed.values;
  if (v.help) {
    printHelp();
    process.exit(0);
  }

  const maxDates = Number(v['max-dates']);
  if (!Number.isInteger(maxDates) || maxDates < 1) {
    failArg(`Invalid --max-dates "${v['max-dates']}". Expected positive integer.`);
  }

  const seats = Number(v.seats);
  if (!Number.isInteger(seats) || seats < 1) {
    failArg(`Invalid --seats "${v.seats}". Expected positive integer.`);
  }

  const rawConcurrency = Number(v.concurrency);
  if (!Number.isInteger(rawConcurrency) || rawConcurrency < 1) {
    failArg(`Invalid --concurrency "${v.concurrency}". Expected positive integer.`);
  }
  const concurrency = Math.min(8, Math.max(1, rawConcurrency));

  const rowRange = v['any-region'] ? [0, 1] : parseNormRange(v['row-range'], 'row-range');
  const colRange = v['any-region'] ? [0, 1] : parseNormRange(v['col-range'], 'col-range');

  const mode = v['list-theatres']
    ? 'list-theatres'
    : v['seat-map']
      ? 'seat-map'
      : v['list-movies']
        ? 'list-movies'
        : 'search';

  if (mode === 'seat-map' && !/^\d+$/.test(v['seat-map'].trim())) {
    failArg(`Invalid --seat-map "${v['seat-map']}". Expected numeric showtime ID.`);
  }
  if ((mode === 'search' || mode === 'list-movies') && !v.theatres) {
    failArg('--theatres is required (e.g. --theatres veterans,regency). Try --list-theatres first.');
  }
  if (mode !== 'list-theatres' && parsed.positionals.length > 0) {
    failArg(`Unexpected positional argument(s): ${parsed.positionals.join(', ')}`);
  }

  const theatreQueries = v.theatres
    ? v.theatres.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  if ((mode === 'search' || mode === 'list-movies') && theatreQueries.length === 0) {
    failArg('--theatres cannot be empty.');
  }

  const formatTokens = v.format
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  return {
    mode,
    listTheatresQuery: (listTheatresInline ?? parsed.positionals[0] ?? '').trim(),
    seatMapId: v['seat-map']?.trim() || null,
    theatreQueries,
    movieQuery: v.movie?.trim() || null,
    formatTokens: formatTokens.length > 0 ? formatTokens : ['any'],
    dates: parseDates(v.dates, maxDates),
    timeRange: parseTimeRange(v.times),
    seats,
    rowRange,
    colRange,
    includeAccessible: v['include-accessible'],
    concurrency,
    json: v.json,
    keepTab: v['keep-tab'],
  };
}

/**
 * Browser-side script executed inside Ardia via `ardia browse script`.
 * All network calls run inside `page.evaluate(...)` using the tab's live session.
 */
function buildBrowserScript(config) {
  const formatFnDefs = Object.entries(FORMAT_ALIASES)
    .map(([k, fn]) => `${JSON.stringify(k)}: ${fn.toString()}`)
    .join(',\n      ');

  return `const CONFIG = ${JSON.stringify(config)};
const payload = await page.evaluate(async (cfg) => {
  const tStart = performance.now();
  const stats = { showtimePages: 0, seatMaps: 0, seatMapErrors: 0 };

  const FORMAT_MATCHERS = {
      ${formatFnDefs}
  };

  async function fetchRsc(path) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'RSC': '1' }
    });
    const ct = res.headers.get('content-type') || '';
    if (res.status !== 200 || !ct.includes('text/x-component')) {
      const err = new Error('Unexpected AMC response (' + res.status + ', ' + ct + ') for ' + path);
      err.code = 'BLOCKED_OR_ERROR';
      err.status = res.status;
      err.contentType = ct;
      err.path = path;
      throw err;
    }
    return await res.text();
  }

  function parseRscLines(text) {
    const out = [];
    for (const line of text.split('\\n')) {
      const m = line.match(/^([0-9a-f]+):(.*)$/i);
      if (!m) continue;
      try {
        out.push({ id: m[1], val: JSON.parse(m[2]) });
      } catch {}
    }
    return out;
  }

  function findAll(node, pred, acc = [], seen = new WeakSet()) {
    if (!node || typeof node !== 'object') return acc;
    if (seen.has(node)) return acc;
    seen.add(node);
    if (pred(node)) acc.push(node);
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, pred, acc, seen);
    } else {
      for (const key of Object.keys(node)) findAll(node[key], pred, acc, seen);
    }
    return acc;
  }

  async function mapLimit(items, limit, fn) {
    if (items.length === 0) return [];
    const results = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (true) {
        const idx = next++;
        if (idx >= items.length) break;
        results[idx] = await fn(items[idx], idx);
      }
    });
    await Promise.all(workers);
    return results;
  }

  function formatDisplay(code) {
    return ${JSON.stringify(FORMAT_DISPLAY_NAMES)}[code] || code;
  }

  function formatMatches(code) {
    if (cfg.formatTokens.includes('any')) return true;
    const lower = (code || '').toLowerCase();
    for (const tok of cfg.formatTokens) {
      const matcher = FORMAT_MATCHERS[tok];
      if (matcher ? matcher(lower) : lower.includes(tok)) return true;
    }
    return false;
  }

  function toMinutes(display) {
    if (!display || !display.time) return null;
    const m = String(display.time).match(/^(\\d{1,2}):(\\d{2})$/);
    if (!m) return null;
    let h = Number(m[1]);
    const min = Number(m[2]);
    const amPm = String(display.amPm || '').toLowerCase();
    if (amPm === 'am' && h === 12) h = 0;
    else if (amPm === 'pm' && h !== 12) h += 12;
    return h * 60 + min;
  }

  function titleFromSlug(slug) {
    return slug.split('-').map((w) => {
      if (w === 'amc') return 'AMC';
      if (/^\\d+$/.test(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    }).join(' ');
  }

  function parseAriaDescribedBy(aria, theatreSlug, movieMap) {
    const parts = String(aria || '').trim().split(/\\s+/);
    const movieSlug = parts[0] || '';
    let formatCode = 'unknown';
    const expectedPrefix = movieSlug + '-' + theatreSlug + '-';
    if (parts[2] && parts[2].startsWith(expectedPrefix)) {
      formatCode = parts[2].slice(expectedPrefix.length);
    } else if (parts[2] && parts[2].includes('-' + theatreSlug + '-')) {
      formatCode = parts[2].split('-' + theatreSlug + '-')[1];
    } else if (parts[1] && parts[1].includes('-' + theatreSlug + '-')) {
      formatCode = parts[1].split('-' + theatreSlug + '-')[1];
    }
    const movieInfo = movieMap.get(movieSlug);
    return {
      movieSlug,
      movieName: movieInfo ? movieInfo.name : movieSlug,
      formatCode,
    };
  }

  function extractDirectoryTheatres(rscText) {
    const out = [];
    const seen = new Set();
    for (const m of rscText.matchAll(/\\/movie-theatres\\/([a-z0-9-]+)\\/([a-z0-9-]+)/g)) {
      const path = m[1] + '/' + m[2];
      if (seen.has(path)) continue;
      seen.add(path);
      out.push({ marketSlug: m[1], theatreSlug: m[2], path, name: titleFromSlug(m[2]) });
    }
    // Enrich display names if embedded theatre objects exist in RSC
    const parsed = parseRscLines(rscText);
    const metaNodes = findAll(parsed, (n) => n && typeof n === 'object' && typeof n.slug === 'string' && typeof n.name === 'string' && typeof n.marketSlug === 'string');
    const byKey = new Map(metaNodes.map((t) => [t.marketSlug + '/' + t.slug, t]));
    for (const item of out) {
      const meta = byKey.get(item.path);
      if (meta) {
        item.name = meta.name;
        item.theatreId = meta.theatreId ?? null;
      }
    }
    return out;
  }

  function resolveTheatres(directory, queries) {
    const resolved = [];
    const seen = new Set();
    for (const q of queries) {
      const normQ = q.toLowerCase().trim();
      if (normQ.includes('/')) {
        const [marketSlug, theatreSlug] = normQ.split('/', 2);
        const match = directory.find((t) => t.path === normQ);
        const entry = match || { marketSlug, theatreSlug, path: normQ, name: titleFromSlug(theatreSlug) };
        if (!seen.has(entry.path)) {
          seen.add(entry.path);
          resolved.push(entry);
        }
        continue;
      }
      const slugNorm = normQ.replace(/[^a-z0-9]/g, '');
      const candidates = directory.filter((t) => {
        const tNorm = t.path.toLowerCase();
        const tCompact = t.theatreSlug.replace(/[^a-z0-9]/g, '');
        return tNorm.includes(normQ) || t.name.toLowerCase().includes(normQ) || (slugNorm && tCompact.includes(slugNorm));
      });
      if (candidates.length === 0) {
        throw new Error('No theatre matched "' + q + '" in /movie-theatres directory. Pass exact marketSlug/theatreSlug or run --list-theatres.');
      }
      // Prefer exact slug match if multiple, otherwise pick shortest path match
      candidates.sort((a, b) => {
        const aExact = a.theatreSlug === normQ || a.theatreSlug === 'amc-' + normQ ? 0 : 1;
        const bExact = b.theatreSlug === normQ || b.theatreSlug === 'amc-' + normQ ? 0 : 1;
        return aExact - bExact || a.theatreSlug.length - b.theatreSlug.length;
      });
      const chosen = candidates[0];
      if (!seen.has(chosen.path)) {
        seen.add(chosen.path);
        resolved.push(chosen);
      }
    }
    return resolved;
  }

  function analyzeSeatMap(st) {
    const layout = st.seatingLayout || { rows: 0, columns: 0, seats: [] };
    const seats = Array.isArray(layout.seats) ? layout.seats : [];
    const displayable = seats.filter((s) => s && s.shouldDisplay !== false && s.name && s.type !== 'NotASeat');
    if (displayable.length === 0) {
      return {
        totalSeats: 0,
        totalAvail: 0,
        rowLetters: [],
        maxBlockInRegion: 0,
        blocks: [],
        asciiRows: [],
      };
    }

    let minRow = Infinity, maxRow = -Infinity, minCol = Infinity, maxCol = -Infinity;
    for (const s of displayable) {
      if (s.row < minRow) minRow = s.row;
      if (s.row > maxRow) maxRow = s.row;
      if (s.column < minCol) minCol = s.column;
      if (s.column > maxCol) maxCol = s.column;
    }
    const rowSpan = Math.max(maxRow - minRow, 1);
    const colSpan = Math.max(maxCol - minCol, 1);
    const [rMin, rMax] = cfg.rowRange;
    const [cMin, cMax] = cfg.colRange;
    const eps = 1e-9;

    const isReservableType = (type) => cfg.includeAccessible || (type !== 'Wheelchair' && type !== 'Companion');
    const isInRegion = (s) => {
      const rn = (s.row - minRow) / rowSpan;
      const cn = (s.column - minCol) / colSpan;
      return rn >= rMin - eps && rn <= rMax + eps && cn >= cMin - eps && cn <= cMax + eps;
    };

    const reservable = displayable.filter((s) => s.available === true && isReservableType(s.type));
    const inRegion = reservable.filter(isInRegion);

    // Group inRegion seats by numeric row, sort left-to-right by column, split runs by column gap (aisles/taken)
    const byRow = new Map();
    for (const s of inRegion) {
      let arr = byRow.get(s.row);
      if (!arr) {
        arr = [];
        byRow.set(s.row, arr);
      }
      arr.push(s);
    }

    const blocks = [];
    let maxBlockInRegion = 0;
    for (const rowSeats of byRow.values()) {
      rowSeats.sort((a, b) => a.column - b.column);
      let run = [];
      const flush = () => {
        if (run.length === 0) return;
        if (run.length > maxBlockInRegion) maxBlockInRegion = run.length;
        if (run.length >= cfg.seats) {
          let bestDist = Infinity;
          let bestWin = null;
          let bestRowNorm = 0;
          let bestColNorm = 0;
          for (let i = 0; i <= run.length - cfg.seats; i++) {
            const win = run.slice(i, i + cfg.seats);
            const avgRn = win.reduce((acc, x) => acc + (x.row - minRow) / rowSpan, 0) / win.length;
            const avgCn = win.reduce((acc, x) => acc + (x.column - minCol) / colSpan, 0) / win.length;
            const dist = Math.hypot((avgRn - 0.52) * 1.0, (avgCn - 0.50) * 1.15);
            if (dist < bestDist) {
              bestDist = dist;
              bestWin = win;
              bestRowNorm = avgRn;
              bestColNorm = avgCn;
            }
          }
          const rangeLabel = run.length === 1 ? run[0].name : run[0].name + '-' + run[run.length - 1].name;
          const bestGroup = bestWin.length === 1 ? bestWin[0].name : bestWin[0].name + '-' + bestWin[bestWin.length - 1].name;
          blocks.push({
            range: rangeLabel,
            len: run.length,
            bestGroup,
            rowLetter: run[0].name.replace(/\\d+$/, ''),
            avgRowNorm: Number(bestRowNorm.toFixed(3)),
            avgColNorm: Number(bestColNorm.toFixed(3)),
            dist: Number(bestDist.toFixed(4)),
          });
        }
        run = [];
      };
      for (const s of rowSeats) {
        if (run.length > 0 && s.column !== run[run.length - 1].column + 1) flush();
        run.push(s);
      }
      flush();
    }

    blocks.sort((a, b) => a.dist - b.dist || b.len - a.len);

    // Optional ASCII grid when --seat-map mode is requested
    let asciiRows = [];
    if (cfg.mode === 'seat-map') {
      const seatGrid = new Map();
      const rowLabelMap = new Map();
      for (const s of seats) {
        seatGrid.set(s.row + ':' + s.column, s);
        if (s.shouldDisplay !== false && s.name && s.type !== 'NotASeat' && !rowLabelMap.has(s.row)) {
          rowLabelMap.set(s.row, s.name.replace(/\\d+$/, ''));
        }
      }
      for (let r = minRow; r <= maxRow; r++) {
        const label = rowLabelMap.get(r);
        if (!label) {
          asciiRows.push({ row: r, label: '', line: '' });
          continue;
        }
        const cells = [];
        for (let c = minCol; c <= maxCol; c++) {
          const s = seatGrid.get(r + ':' + c);
          if (!s || s.shouldDisplay === false || s.type === 'NotASeat' || !s.name) {
            cells.push('.');
          } else if (!s.available) {
            cells.push('x');
          } else if (s.type === 'Wheelchair') {
            cells.push('W');
          } else if (s.type === 'Companion') {
            cells.push('C');
          } else {
            cells.push(isInRegion(s) ? '*' : 'o');
          }
        }
        asciiRows.push({ row: r, label, line: cells.join(' ') });
      }
    }

    return {
      totalSeats: displayable.length,
      totalAvail: reservable.length,
      inRegionAvail: inRegion.length,
      rows: layout.rows,
      columns: layout.columns,
      maxBlockInRegion,
      blocks: blocks.slice(0, cfg.mode === 'seat-map' ? 12 : 4),
      asciiRows,
    };
  }

  // ---- Mode: --seat-map <showtimeId> ----
  if (cfg.mode === 'seat-map') {
    const rsc = await fetchRsc('/showtimes/' + cfg.seatMapId + '/seats');
    stats.seatMaps++;
    const parsed = parseRscLines(rsc);
    const st = findAll(parsed, (n) => n && typeof n === 'object' && n.seatingLayout && Array.isArray(n.seatingLayout.seats))[0];
    if (!st) throw new Error('Could not find seatingLayout in RSC response for showtime ' + cfg.seatMapId);
    const analysis = analyzeSeatMap(st);
    return {
      mode: 'seat-map',
      elapsedMs: Math.round(performance.now() - tStart),
      stats,
      seatMap: {
        showtimeId: cfg.seatMapId,
        movie: st.movie?.name || '',
        theatre: st.theatre?.name || '',
        display: st.display || null,
        attributes: st.showtimeHeaderInfoAttributes?.edges?.map((e) => e.node?.name).filter(Boolean) || [],
        ...analysis,
      },
    };
  }

  // ---- Load theatre directory ----
  const dirRsc = await fetchRsc('/movie-theatres');
  const directory = extractDirectoryTheatres(dirRsc);

  if (cfg.mode === 'list-theatres') {
    const q = (cfg.listTheatresQuery || '').toLowerCase();
    const matched = q
      ? directory.filter((t) => t.path.toLowerCase().includes(q) || t.name.toLowerCase().includes(q))
      : directory;
    return {
      mode: 'list-theatres',
      elapsedMs: Math.round(performance.now() - tStart),
      stats,
      theatres: matched,
      totalDirectoryCount: directory.length,
    };
  }

  const theatres = resolveTheatres(directory, cfg.theatreQueries);

  // ---- Fetch showtimes for all (theatre, date) pairs ----
  const jobs = [];
  for (const t of theatres) {
    for (const d of cfg.dates) {
      jobs.push({ theatre: t, date: d });
    }
  }

  const movieNormQuery = cfg.movieQuery ? cfg.movieQuery.toLowerCase() : null;
  const movieSummaryMap = new Map();
  const matchingShowtimes = [];

  await mapLimit(jobs, cfg.concurrency, async ({ theatre, date }) => {
    const path = '/movie-theatres/' + theatre.path + '/showtimes?date=' + encodeURIComponent(date);
    const rsc = await fetchRsc(path);
    stats.showtimePages++;
    const parsed = parseRscLines(rsc);

    // Resolve theatre display name if present in payload
    const theatreNodes = findAll(parsed, (n) => n && typeof n === 'object' && n.slug === theatre.theatreSlug && typeof n.name === 'string');
    if (theatreNodes[0]) theatre.name = theatreNodes[0].name;

    // Collect movie slug -> movie object
    const movieMap = new Map();
    const movieNodes = findAll(parsed, (n) => n && typeof n === 'object' && typeof n.slug === 'string' && typeof n.name === 'string' && typeof n.movieId === 'number');
    for (const m of movieNodes) movieMap.set(m.slug, m);

    const nodes = findAll(parsed, (n) => n && typeof n === 'object' && n.showtime && typeof n.showtime.showtimeId === 'number');
    const seenIds = new Set();
    for (const n of nodes) {
      const s = n.showtime;
      if (seenIds.has(s.showtimeId)) continue;
      seenIds.add(s.showtimeId);

      const { movieSlug, movieName, formatCode } = parseAriaDescribedBy(n['aria-describedby'], theatre.theatreSlug, movieMap);
      if (movieNormQuery) {
        const mn = movieName.toLowerCase();
        const ms = movieSlug.toLowerCase();
        if (!mn.includes(movieNormQuery) && !ms.includes(movieNormQuery)) continue;
      }
      if (!formatMatches(formatCode)) continue;

      const mins = toMinutes(s.display);
      if (cfg.timeRange && mins !== null) {
        if (mins < cfg.timeRange[0] || mins > cfg.timeRange[1]) continue;
      }

      const displayTime = s.display ? s.display.time + ' ' + String(s.display.amPm || '').toUpperCase() : '';
      const row = {
        showtimeId: s.showtimeId,
        date,
        time: displayTime,
        minutes: mins ?? 9999,
        status: s.status || 'Unknown',
        utc: s.showDateTimeUtc || '',
        theatrePath: theatre.path,
        theatreName: theatre.name,
        movieSlug,
        movieName,
        formatCode,
        formatLabel: formatDisplay(formatCode),
      };

      if (cfg.mode === 'list-movies') {
        const key = movieSlug + '|' + theatre.path + '|' + formatCode;
        let agg = movieSummaryMap.get(key);
        if (!agg) {
          agg = {
            movieName,
            movieSlug,
            theatreName: theatre.name,
            theatrePath: theatre.path,
            formatCode,
            formatLabel: row.formatLabel,
            count: 0,
            sellable: 0,
            almostFull: 0,
            soldout: 0,
          };
          movieSummaryMap.set(key, agg);
        }
        agg.count++;
        const stLower = row.status.toLowerCase();
        if (stLower === 'soldout') agg.soldout++;
        else if (stLower === 'almostfull') agg.almostFull++;
        else agg.sellable++;
      } else {
        matchingShowtimes.push(row);
      }
    }
  });

  if (cfg.mode === 'list-movies') {
    const items = Array.from(movieSummaryMap.values()).sort((a, b) =>
      a.movieName.localeCompare(b.movieName) || a.theatreName.localeCompare(b.theatreName) || a.formatLabel.localeCompare(b.formatLabel)
    );
    return {
      mode: 'list-movies',
      elapsedMs: Math.round(performance.now() - tStart),
      stats,
      theatres,
      movies: items,
    };
  }

  // ---- Fetch seat maps for non-Soldout matching showtimes ----
  const sellableTargets = matchingShowtimes.filter((r) => String(r.status).toLowerCase() !== 'soldout');
  await mapLimit(sellableTargets, cfg.concurrency, async (row) => {
    try {
      const rsc = await fetchRsc('/showtimes/' + row.showtimeId + '/seats');
      stats.seatMaps++;
      const parsed = parseRscLines(rsc);
      const st = findAll(parsed, (n) => n && typeof n === 'object' && n.seatingLayout && Array.isArray(n.seatingLayout.seats))[0];
      if (!st) {
        row.seatError = 'No seatingLayout in RSC';
        stats.seatMapErrors++;
        return;
      }
      const analysis = analyzeSeatMap(st);
      row.totalSeats = analysis.totalSeats;
      row.totalAvail = analysis.totalAvail;
      row.inRegionAvail = analysis.inRegionAvail;
      row.maxBlockInRegion = analysis.maxBlockInRegion;
      row.blocks = analysis.blocks;
    } catch (err) {
      if (err && err.code === 'BLOCKED_OR_ERROR') throw err;
      row.seatError = err?.message || String(err);
      stats.seatMapErrors++;
    }
  });

  matchingShowtimes.sort((a, b) =>
    a.movieName.localeCompare(b.movieName) ||
    a.formatLabel.localeCompare(b.formatLabel) ||
    a.theatreName.localeCompare(b.theatreName) ||
    a.date.localeCompare(b.date) ||
    a.minutes - b.minutes
  );

  return {
    mode: 'search',
    elapsedMs: Math.round(performance.now() - tStart),
    stats,
    theatres,
    showtimes: matchingShowtimes,
  };
}, CONFIG);

return payload;
`;
}

function runArdia(args, input = undefined, timeout = 30000) {
  return spawnSync('ardia', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
    timeout,
  });
}

function dayOfWeekShort(isoDate) {
  const dt = new Date(`${isoDate}T12:00:00Z`);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getUTCDay()];
}

function pad(str, width, rightAlign = false) {
  const s = String(str);
  if (s.length >= width) return s;
  const spaces = ' '.repeat(width - s.length);
  return rightAlign ? spaces + s : s + spaces;
}

function formatBlockSummary(row, minSeats) {
  if (String(row.status).toLowerCase() === 'soldout') return '(Soldout)';
  if (row.seatError) return `(Error: ${row.seatError})`;
  if (!row.blocks || row.blocks.length === 0) {
    return `(0 blocks >= ${minSeats} in middle; ${row.inRegionAvail ?? 0} singles/small in middle)`;
  }
  return row.blocks
    .map((b) => (b.len > minSeats ? `${b.range}(${b.len} -> ${b.bestGroup})` : b.range))
    .join(', ');
}

function renderHumanOutput(data, config) {
  if (data.mode === 'list-theatres') {
    console.log(`AMC Theatres Directory (${data.theatres.length} shown of ${data.totalDirectoryCount} found):`);
    for (const t of data.theatres) {
      console.log(`  ${pad(t.path, 45)} ${t.name}`);
    }
    console.log(`\nFetched directory in ${(data.elapsedMs / 1000).toFixed(2)}s.`);
    return;
  }

  if (data.mode === 'list-movies') {
    console.log(`Movies & Formats (${config.dates[0]}${config.dates.length > 1 ? `..${config.dates[config.dates.length - 1]}` : ''}):`);
    if (data.movies.length === 0) {
      console.log('  No matching showtimes found.');
    } else {
      for (const m of data.movies) {
        console.log(
          `  ${pad(m.movieName, 32)} | ${pad(m.theatreName, 20)} | ${pad(m.formatLabel, 18)} (${m.formatCode}) | ${m.count} shows [${m.sellable} open, ${m.almostFull} almost full, ${m.soldout} soldout]`
        );
      }
    }
    console.log(
      `\nFetched ${data.stats.showtimePages} showtime page(s) in ${(data.elapsedMs / 1000).toFixed(2)}s.`
    );
    return;
  }

  if (data.mode === 'seat-map') {
    const sm = data.seatMap;
    const disp = sm.display ? `${sm.display.prefix} ${sm.display.date} ${sm.display.time}${sm.display.amPm}` : '';
    console.log(`${sm.movie} — ${sm.theatre}${disp ? ` — ${disp}` : ''} (showtime ${sm.showtimeId})`);
    if (sm.attributes.length > 0) console.log(`Format/Attrs: ${sm.attributes.join(', ')}`);
    console.log(
      `Grid: ${sm.rows}x${sm.columns} | Available: ${sm.totalAvail}/${sm.totalSeats} (${sm.inRegionAvail} in middle region ${config.rowRange.join('..')} x ${config.colRange.join('..')})`
    );
    console.log('Legend: * avail in region | o avail outside | x taken | W/C wheelchair/companion | . aisle (seats right->left)\n');
    for (const r of sm.asciiRows) {
      if (!r.label) {
        console.log('    ---');
      } else {
        console.log(`${pad(r.label, 3)} ${r.line}`);
      }
    }
    console.log(`\nBest contiguous blocks (>= ${config.seats} seats in region):`);
    if (sm.blocks.length === 0) {
      console.log('  None found in target region.');
    } else {
      for (const b of sm.blocks) {
        const suffix = b.len > config.seats ? ` (best ${config.seats}: ${b.bestGroup})` : '';
        console.log(`  ${pad(b.range, 12)} len=${pad(b.len, 2, true)}  dist=${b.dist.toFixed(3)}${suffix}`);
      }
    }
    console.log(`\nFetched 1 seat map in ${(data.elapsedMs / 1000).toFixed(2)}s.`);
    return;
  }

  // Default search mode
  if (data.showtimes.length === 0) {
    console.log('No matching showtimes found.');
    console.log(
      `\nFetched ${data.stats.showtimePages} showtime page(s) + ${data.stats.seatMaps} seat map(s) in ${(data.elapsedMs / 1000).toFixed(2)}s.`
    );
    return;
  }

  const groups = new Map();
  for (const r of data.showtimes) {
    const key = `${r.movieName} — ${r.formatLabel} @ ${r.theatreName}`;
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(r);
  }

  for (const [header, rows] of groups) {
    console.log(`\n=== ${header} ===`);
    console.log(
      `${pad('Date', 10)}  ${pad('Day', 3)}  ${pad('Time', 8)}  ${pad('Status', 10)}  ${pad('Avail', 7, true)}  ${pad('MaxBlk', 6, true)}  Best Middle-Center Blocks (min ${config.seats}, ID)`
    );
    for (const r of rows) {
      const availStr =
        String(r.status).toLowerCase() === 'soldout'
          ? '-'
          : r.totalAvail !== undefined
            ? `${r.totalAvail}/${r.totalSeats}`
            : '?';
      const maxBlkStr =
        String(r.status).toLowerCase() === 'soldout'
          ? '0'
          : r.maxBlockInRegion !== undefined
            ? String(r.maxBlockInRegion)
            : '?';
      const blocksStr = formatBlockSummary(r, config.seats);
      console.log(
        `${pad(r.date, 10)}  ${pad(dayOfWeekShort(r.date), 3)}  ${pad(r.time, 8)}  ${pad(r.status, 10)}  ${pad(availStr, 7, true)}  ${pad(maxBlkStr, 6, true)}  ${blocksStr} [${r.showtimeId}]`
      );
    }
  }

  console.log(
    `\nFetched ${data.stats.showtimePages} showtime page(s) + ${data.stats.seatMaps} seat map(s) in ${(data.elapsedMs / 1000).toFixed(2)}s` +
      (data.stats.seatMapErrors ? ` (${data.stats.seatMapErrors} seat-map errors)` : '.')
  );
}

function main() {
  const config = parseCliArgs(process.argv.slice(2));

  const openRes = runArdia(['browse', 'open', BOOTSTRAP_URL], undefined, 30000);
  if (openRes.status !== 0) {
    if (openRes.status === 2) {
      console.error('Error: Ardia is not reachable (exit code 2). Ensure Ardia is running with Settings -> "Let the ardia command control Ardia" enabled.');
    } else {
      console.error(`Error opening AMC bootstrap tab (exit ${openRes.status}): ${openRes.stderr || openRes.stdout}`);
    }
    process.exit(openRes.status || 1);
  }

  const tmpOutPath = path.join(os.tmpdir(), `amc-seats-${process.pid}-${Date.now()}.json`);

  try {
    const script = buildBrowserScript(config);
    const scriptRes = runArdia(['browse', 'script', '--timeout', '180s', '--out', tmpOutPath], script, 190000);
    if (scriptRes.status !== 0) {
      console.error(`Error executing ardia browse script (exit ${scriptRes.status}):\n${scriptRes.stderr || scriptRes.stdout}`);
      process.exit(scriptRes.status || 1);
    }

    if (!fs.existsSync(tmpOutPath)) {
      console.error('Error: Expected JSON output file was not written by ardia browse script.');
      console.error(scriptRes.stdout || scriptRes.stderr);
      process.exit(1);
    }

    const data = JSON.parse(fs.readFileSync(tmpOutPath, 'utf8'));
    if (config.json) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      renderHumanOutput(data, config);
    }
  } finally {
    fs.rmSync(tmpOutPath, { force: true });
    if (!config.keepTab) {
      runArdia(['browse', 'close'], undefined, 10000);
    }
  }
}

main();
