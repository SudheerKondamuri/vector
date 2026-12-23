import { share } from "./money.js";
import { rateFor } from "./rates/index.js";

/** Net, tax and gross of an invoice. A discount is in basis points and applies before tax. */
export function total({ country, lines, discount = 0 }) {
  let net = 0;
  let tax = 0;
  for (const { quantity, price } of lines) {
    const line = quantity * price;
    const reduced = line - share(line, discount);
    net += reduced;
    tax += share(reduced, rateFor(country));
  }
  return { net, tax, gross: net + tax };
}
