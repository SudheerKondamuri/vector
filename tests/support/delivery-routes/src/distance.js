export const distance = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);

/** The length of the round: from the depot to every stop in this order, and back. */
export function length(depot, stops, order) {
  let at = depot;
  let total = 0;
  for (const index of order) {
    total += distance(at, stops[index]);
    at = stops[index];
  }
  return total + distance(at, depot);
}
