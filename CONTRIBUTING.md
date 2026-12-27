# Contributing

Issues and ideas are welcome. For a security problem use [SECURITY.md](SECURITY.md) instead.

The extension is developed in Floatline's own repository and copied here with each version. A pull request
is therefore read here, taken over there by hand, and arrives here with the next copy.

Before you send one:

```sh
pnpm typecheck
pnpm check
pnpm test
```

- `pnpm check` fails on anything that looks like a real SteamID, trade link, email address or key. Use the
  made-up ones the tests have (`scripts/forbidden-content.ts`).
- What you send is under this repository's license.
