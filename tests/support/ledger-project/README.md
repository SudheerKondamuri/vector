# ledger-tools

Invoice arithmetic for the billing service. Amounts are integers in the smallest currency unit (cents), never floating point.

- `src/money.js` parses, rounds and formats amounts.
- `src/invoice.js` adds up lines, discounts and tax.
- `src/rates/` holds the tax rate of each country.

Run the tests with `npm test`. There are no dependencies to install.
