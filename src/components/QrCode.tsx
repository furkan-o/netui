import { useMemo } from 'preact/hooks';
import { encode } from 'uqr';

/**
 * QR code as a crisp SVG (one path, scales to any size). Black on white with
 * the standard quiet zone regardless of theme: phone cameras need the contrast.
 */
export function QrCode({ value, size = 192, label }: { value: string; size?: number; label: string }) {
  const result = useMemo(() => {
    for (const ecc of ['M', 'L'] as const) {
      try {
        const { data, size: n } = encode(value, { ecc, border: 2 });
        let d = '';
        data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x} ${y}h1v1h-1z`)));
        return { path: d, n };
      } catch {
        // Retry with lower error correction; fall back to notice if still too large.
      }
    }
    return null;
  }, [value]);
  if (!result) {
    return (
      <p role="status" class="rounded-md border border-line bg-subtle p-3 text-center text-xs text-muted">
        Too large for a QR code. Copy or download the text instead.
      </p>
    );
  }
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${result.n} ${result.n}`} shape-rendering="crispEdges" class="rounded-md">
      <rect width={result.n} height={result.n} fill="#fff" />
      <path d={result.path} fill="#000" />
    </svg>
  );
}
