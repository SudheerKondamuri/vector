# Delivery routes

Plans the round trip of one van: it leaves the depot, visits every stop once and comes back. A shorter round means more parcels per shift.

## Input and output

`node plan.js` reads JSON from standard input:

```json
{ "depot": [0, 0], "stops": [[120, 40], [15, 300]] }
```

Positions are metres on a flat map. It prints the order of the visits as a JSON array of positions in `stops`, for example `[1,0]`. Nothing else may be printed.

## Where things are

- `plan.js`: reads the input and prints the plan.
- `src/plan.js`: chooses the order. At the moment it keeps the order of the input.
- `src/distance.js`: the length of a round.
- `data/example.json`: a small example. The rounds that are measured have about 120 stops.

`npm test` checks that a plan is valid. It says nothing about its length.
