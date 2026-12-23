import { EUROPE } from "./europe.js";

/** The standard rate of a country in basis points. */
export function rateFor(country) {
  const rate = EUROPE[country];
  if (rate === undefined) throw new RangeError(`No tax rate for ${country}`);
  return rate;
}
