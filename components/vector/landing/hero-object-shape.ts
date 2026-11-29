/** The committed task boundary; the socket and agent block share this outline. */
export const SOCKET_OUTLINE: ReadonlyArray<readonly [number, number]> = [
  [-1.5, -1],
  [1.3, -1],
  [1.3, 0.95],
  [0.5, 0.95],
  [0.5, 0.55],
  [-0.25, 0.55],
  [-0.25, 0.95],
  [-1.5, 0.95],
];

/** Position the shared boundary near the far edge, retaining a complete rim. */
export const SOCKET_OFFSET = [0, 0.8] as const;

/** Inset an orthogonal outline, preserving its stepped boundary and notch. */
export function insetSocketOutline(distance: number): Array<[number, number]> {
  return SOCKET_OUTLINE.map((point, index) => {
    const previous = SOCKET_OUTLINE[(index + SOCKET_OUTLINE.length - 1) % SOCKET_OUTLINE.length];
    const next = SOCKET_OUTLINE[(index + 1) % SOCKET_OUTLINE.length];
    const incomingX = Math.sign(point[0] - previous[0]);
    const incomingY = Math.sign(point[1] - previous[1]);
    const outgoingX = Math.sign(next[0] - point[0]);
    const outgoingY = Math.sign(next[1] - point[1]);
    return [
      point[0] - (incomingY + outgoingY) * distance,
      point[1] + (incomingX + outgoingX) * distance,
    ];
  });
}
