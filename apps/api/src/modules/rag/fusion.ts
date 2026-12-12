/**
 * Reciprocal Rank Fusion: score(d) = Σ 1 / (k + rank_i(d)) over the ranked lists containing d
 * (rank 1-based). Robust to the incomparable score scales of cosine distance and ts_rank, and
 * deterministic: ties break by first appearance, then id.
 */
export function reciprocalRankFusion(
  lists: readonly (readonly string[])[],
  k = 60,
): { id: string; score: number }[] {
  const scores = new Map<string, { score: number; first: number }>();
  let position = 0;
  for (const list of lists) {
    list.forEach((id, index) => {
      const entry = scores.get(id) ?? { score: 0, first: position++ };
      entry.score += 1 / (k + index + 1);
      scores.set(id, entry);
    });
  }
  return [...scores.entries()]
    .sort(([a, x], [b, y]) => y.score - x.score || x.first - y.first || a.localeCompare(b))
    .map(([id, { score }]) => ({ id, score }));
}
