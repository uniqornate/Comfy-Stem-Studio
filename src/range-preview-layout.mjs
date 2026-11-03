const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// Keep IN left of OUT with a fixed gap, even when both range handles meet.
export function placePreviewCards(startFraction, endFraction, width, preferredWidth = 96, gap = 12) {
  if (!Number.isFinite(width) || width <= 0) return { start: 0, end: 0, cardWidth: preferredWidth };
  const cardWidth = Math.min(preferredWidth, Math.max(1, (width - gap) / 2));
  const edge = cardWidth / 2;
  const farEdge = width - edge;
  const separation = cardWidth + gap;
  let start = clamp(startFraction * width, edge, farEdge);
  let end = clamp(endFraction * width, edge, farEdge);
  if (end - start < separation) {
    const center = (start + end) / 2;
    start = center - separation / 2;
    end = center + separation / 2;
    if (start < edge) { end += edge - start; start = edge; }
    if (end > farEdge) { start -= end - farEdge; end = farEdge; }
  }
  return { start, end, cardWidth };
}
