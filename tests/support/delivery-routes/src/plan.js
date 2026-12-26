/** The order in which the van visits the stops, as positions in `stops`. */
export function plan(depot, stops) {
  return stops.map((_, index) => index);
}
