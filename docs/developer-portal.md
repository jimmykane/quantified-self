# Developer portal

`developers/` is the complete static site for `developers.quantified-self.io`. The app and its
[public MCP endpoint](mcp-server.md) stay on `quantified-self.io`. The portal uses hash links, so
`/#playground` and `/#docs` load the same HTML. There are no server rewrites, login or API calls.
Opening the contact link starts an email draft.

## Local verification

From the repository root with Node 22 and the [pinned Firebase CLI](firebase-tooling.md), run

```sh
npm run firebase -- emulators:start --project demo-test --config firebase.developers.json --only hosting
```

Open the URL printed by the emulator. Check that the workout averages stay fixed when the point
limit changes, a denied permission hides the result, and selecting a lap retains the selected
metrics. After `npm ci`, run `npm run lint:anti-slop` and `node --test tools/developers.test.mjs`.
Run `npm run test:workflows` to include the deployment checks and verify that the linter rejects
a known violation.

The [portal lint configuration](../oxlint.portal.json) checks scripts in `developers/` and
`tools/developers.test.mjs`. It excludes the bundled ECharts build. All 18 generic anti-slop
rules and Oxlint's accumulating spread rule are errors. The command reports errors only because
the page shares declarations across classic scripts, which can produce unused-variable warnings
when checked file by file. Use `npm run lint:anti-slop -- --debug=files` to inspect coverage.

## Updating the site

Only put public files in `developers/`. The directory ships as checked in. Keep test fixtures
synthetic. The playground renders charts locally from sample JSON and stores its history in memory.
When the server contract changes, check the read-only tool names and grants in `catalog.js`, the
six examples in `playground.js` and the guide in `index.html`. The catalog is a manual snapshot.

The local chart library comes from `echarts/dist/echarts.common.min.js`. Inter and Material Symbols
Rounded come from the corresponding `@fontsource` packages. Refresh `assets/licenses.txt` with
the ECharts, ZRender and font notices when replacing these assets. Provider logos come from
`src/assets/logos/`.

## Hosting

The separate `firebase.developers.json` publishes only `developers/` to the `developers` target.
The production and beta app workflows continue to use `firebase.json`.

Before the first approved release, confirm the Hosting site `quantified-self-io-developers` exists
in `quantified-self-io` and the production Hosting identity can deploy to it. Create the site only
with separate approval. Connect `developers.quantified-self.io` to that site in Firebase Hosting,
apply the DNS records Firebase provides and verify HTTPS. The mapping in `.firebaserc` alone
does not provision the site or domain.

[Deploy developer portal](../.github/workflows/deployDevelopers.yml) runs for changes to
`developers/**` or `firebase.developers.json` pushed to `main`. A manual run also requires
`main`. The workflow runs the shared test suite before deploying from the tested revision.
The publish job uses the production Hosting environment and requires no app build artifacts.

For a separately approved manual deployment from a verified `main` checkout, run

```sh
npm run firebase -- deploy --project quantified-self-io --config firebase.developers.json --only hosting:developers
```

Verify the portal and sample query on the custom domain. For an approved rollback, use the
release history of the developer Hosting site only.
