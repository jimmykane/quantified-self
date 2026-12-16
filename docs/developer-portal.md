# Developer portal

`developers/` contains the source for `developers.quantified-self.io`. The app and its
[public MCP endpoint](mcp-server.md) stay on `quantified-self.io`. The portal serves static HTML at
`/`, `/playground`, `/a2a`, `/partners`, `/catalog`, `/docs` and `/security`. Old links such as `/#docs` still work through
client-side navigation. There are no server rewrites, login or API calls.
The playground, catalog and sample code are public. Production partner access is by invitation.
Share connection details and setup instructions with approved teams during onboarding. Keep the
consumer endpoint and setup links out of the portal, including its client scripts and search metadata.
**Request access** opens an email draft to `partners@quantified-self.io` with the subject **MCP production access request**.
The header contact link uses the same mailbox. The Partners page also shows the address for webmail users.
The footer keeps `contact@quantified-self.io` for general questions and `privacy@quantified-self.io`
for privacy requests. Mail aliases are managed outside Firebase Hosting. This invitation flow does
not enforce access on the MCP server or change the permissions each athlete grants.

The footer uses the **Quantified Self** brand. **Business details** shows the public address and links
to the operator disclosure on `/privacy#policy-gdpr` on the main site. Keep the static contact information
aligned with [the public operator record](../src/app/shared/company-contact.ts). When the MCP permission model
or infrastructure changes, review `/security` against the [MCP contract](mcp-server.md) and
[published policy content](../src/app/shared/policies.content.ts).

## Agent-to-agent preview

`/a2a` simulates a partner delegating a task. [agents.js](../developers/agents.js) uses the playground’s
synthetic activity and lap samples to find a peak lap or compare the last two workouts in one sport.
The preview runs locally without a model, account, agent endpoint or public Agent Card.
Invitation requests use `partners@quantified-self.io` with a separate A2A subject.

The downloadable example pairs an illustrative [A2A](https://a2a-protocol.org/latest/specification/)
request with a task response. The report and structured data come from the same calculation. The chart
uses the existing preformatted Sports Lib sample values. Keep these examples independent of live athlete data.
Check that disabling `activity-details:read` in either demo removes the report and download and returns
`TASK_STATE_AUTH_REQUIRED` without artifacts. Re-enable access to inspect the underlying samples in the MCP playground.

## Local verification

From the repository root with Node 22, `npm ci` and the [pinned Firebase CLI](firebase-tooling.md), run

```sh
npm run build:developers
npm run firebase -- emulators:start --project demo-test --config firebase.developers.json --only hosting
```

Rebuild after editing the portal or running the Angular build, which replaces `dist/`.
The build includes a separate `developer-menus` Angular target. The playground, A2A preview
and catalog load its files from `/menus/` on first use. [The menu adapter](../developers/menus.ts)
mounts the app’s `CompactSelectComponent` on each `qs-choice`. Static HTML shows the
selected value until the component loads. The target uses [a portal-only environment](../developers/environment.ts)
to keep the consumer app’s configuration out of the bundle.

Check that Escape returns focus to the trigger, keyboard users can reach the last workout
on a narrow screen, and Back closes an open menu. Verify that changing the workout resets
the sample window and clearing the catalog filters restores all categories.
Open the URL printed by the emulator. Check that the workout averages stay fixed when the point
limit changes, a denied permission hides the result, and selecting a lap retains the selected
metrics. Run `npm run lint:anti-slop` and `node --test tools/developers.test.mjs`.
Run `npm run test:workflows` to include the deployment checks and verify that the linter rejects
a known violation.

The [repository anti-slop check](ci-testing.md#anti-slop-checks) always covers the full portal
and `tools/developers.test.mjs`, excluding the bundled ECharts build. It reports errors only.
Classic scripts share declarations across files, which can produce unused-variable warnings
when checked individually.

## Search and link previews

The [static build](../tools/build-developers.mjs) renders each navigation link using the same
scripts as the browser. Edit titles and descriptions in [pages.js](../developers/pages.js).
Check direct requests with JavaScript disabled. Each page should have one visible heading, its
own canonical URL, Open Graph metadata and JSON-LD. The catalog includes every listed tool.
The playground initially serves a sample table and loads ECharts when a chart is needed.
The shared preview image is `developers/assets/social.png` (1200 × 630).

The main site's public footer links to the portal. The portal build creates its own `robots.txt`
and `sitemap.xml` from the developer URLs. Keep the app's crawl files scoped to its own host.
After releasing, check those files and the seven URLs over HTTPS. Submit
`https://developers.quantified-self.io/sitemap.xml` in the matching Search Console property
and inspect the homepage and catalog to confirm what Google sees.

## Updating the site

Only put public files in `developers/`. Keep test fixtures
synthetic. The playground renders charts locally from sample JSON and stores its history in memory.
When the server contract changes, check the read-only tool names and grants in `catalog.js`, the
six examples in `playground.js` and the guide in `index.html`. The build exports the same manual
catalog snapshot to `/catalog.json` with scopes and conditional requirements. A partner’s authenticated
`tools/list` response determines which tools it can use.

The local chart library comes from `echarts/dist/echarts.common.min.js`. Inter and Material Symbols
Rounded come from the corresponding `@fontsource` packages. Refresh `assets/licenses.txt` with
the ECharts, ZRender and font notices when replacing these assets. Provider logos come from
`src/assets/logos/`.

## Hosting

The separate `firebase.developers.json` publishes only `dist/developers/` to the `developers` target.
Firebase serves extensionless URLs and redirects trailing slashes. The production and beta app
workflows continue to use `firebase.json`.

Before the first approved release, confirm the Hosting site `quantified-self-io-developers` exists
in `quantified-self-io` and the production Hosting identity can deploy to it. Create the site only
with separate approval. Connect `developers.quantified-self.io` to that site in Firebase Hosting,
apply the DNS records Firebase provides and verify HTTPS. The mapping in `.firebaserc` alone
does not provision the site or domain.

[Deploy developer portal](../.github/workflows/deployDevelopers.yml) runs for changes to
`developers/**`, `tools/build-developers.mjs` or `firebase.developers.json` pushed to `main`.
A manual run also requires `main`. The workflow runs the shared test suite before building
and deploying from the tested revision.
The publish job uses the production Hosting environment and requires no app build artifacts.

For a separately approved manual deployment from a verified `main` checkout, run

```sh
npm run build:developers
npm run firebase -- deploy --project quantified-self-io --config firebase.developers.json --only hosting:developers
```

Verify the portal and sample query on the custom domain. For an approved rollback, use the
release history of the developer Hosting site only.
