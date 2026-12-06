export interface ByteRange {
  start: number;
  end: number; // inclusive
}

/**
 * Parse a single-range `Range: bytes=...` header against a file size.
 * Returns null when there is no header, 'invalid' when it cannot be satisfied.
 * shortcut: multi-range requests are treated as a full read, browsers never send them for media.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return header.includes(',') ? null : 'invalid';

  let start: number;
  let end: number;
  if (m[1] === '') {
    // suffix form: the last N bytes
    const n = parseInt(m[2], 10);
    if (n === 0) return 'invalid';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}
