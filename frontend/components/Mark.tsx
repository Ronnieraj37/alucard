/** Alucard's mark: two fangs are the edges of a range, and the price sits between them. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <rect x="8" y="10" width="48" height="9" rx="2" fill="#9277f5" />
      <polygon points="10,17 23,17 16.5,50" fill="#9277f5" />
      <polygon points="41,17 54,17 47.5,50" fill="#9277f5" />
      <circle cx="32" cy="34" r="6" fill="#ef7bb4" />
    </svg>
  );
}
