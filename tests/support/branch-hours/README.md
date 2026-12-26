# branch-hours

Opening hours of the city's library branches. The website and the screens at the doors ask this package.

```sh
npm ci
node bin/hours.js central 2027-03-03T10:15
```

- `data/branches.yaml` holds the hours. The librarians edit it.
- `src/load.js` reads the file and refuses hours that cannot be right.
- `src/hours.js` says whether a branch is open, and when that changes next.
- `src/sentence.js` turns the answer into the sentence on the screens.
- `docs/hours.md` has the rules.

Run the tests with `npm test`.
