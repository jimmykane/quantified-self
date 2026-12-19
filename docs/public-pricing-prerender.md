# Public pricing and release-note prerendering

`/pricing` and `/releases` are static public routes. Crawlers and social scrapers
receive rendered content, route metadata, canonical URLs, JSON-LD and the public
footer without needing JavaScript or browser App Check. Both routes are listed
in the sitemap and excluded from Hosting and service-worker CSR fallbacks.
Production does not attach a `noindex` header to either page; beta remains
non-indexable under its existing site-wide policy.

## Build contract

`npm run build`, `npm run build-beta` and `npm run build-production` first run
`npm run generate:public-snapshots`. Both snapshots must load and validate before
Angular builds. The individual generators remain available as
`npm run generate:public-pricing-snapshot` and
`npm run generate:public-releases-snapshot`.

The shared read-only Firestore REST client uses `google-auth-library` and
Application Default Credentials (ADC). It obtains fresh authorization headers
for each request, permits only the fixed project's catalog paths and query
endpoint, rejects redirects, bounds each HTTP request to 30 seconds, and reports
safe errors without credential-provider details. It never falls back to an
anonymous request or disables App Check.

Production Firestore App Check enforcement rejects unverified anonymous REST
requests even when Security Rules permit a public read. The browser obtains
App Check tokens through its existing Firebase initialization. Trusted build
reads instead use OAuth and IAM authorization. See
[Firestore REST authentication](https://firebase.google.com/docs/firestore/use-rest-api#authentication_and_authorization).

### Snapshot contents

- **Pricing:** active `products` and their active `prices` subcollections,
  allowlisted public display fields and role/trial metadata. The snapshot keeps
  active, renderable Pro recurring offers. An empty Pro catalog fails generation.
  Build-time trials are stripped from the catalog before it is written.
  Release verification requires the current monthly and yearly Pro offers in
  the hydration state and Offer JSON-LD.
  The ignored output is `tmp/public-pricing-snapshot.json`.
- **Releases:** a projected `changelogs` query with `published == true`, ordered
  by date and document name descending. Pagination preserves the original
  timestamp precision and uses the document name to break ties. Drafts, malformed
  responses, invalid public fields and repeated pages fail generation. Only
  ID, title, Markdown description, date, publication flag, type, optional image
  and version enter `tmp/public-releases-snapshot.json`. A successfully loaded
  collection with no published posts is a valid empty feed.

Snapshot generation performs no Firestore writes. Tokens, credential files,
raw responses and unpublished release notes must never be committed or copied
into browser assets. Only the validated public content enters rendered HTML,
Angular TransferState and the two public JSON assets under
`assets/public-snapshots/`. The source snapshots remain ignored build inputs.

## GitHub Actions and local authentication

Both Hosting workflows use the Node version from `.nvmrc` so their snapshot
generator can load the shared TypeScript subscription-offer helper. Use the same
Node version for local release builds.

The existing protected Hosting jobs already authenticate through
`google-github-actions/auth@v3`, using the shared GitHub Workload Identity
Provider and these service accounts:

- production: `qs-github-production-hosting@quantified-self-io.iam.gserviceaccount.com`
- beta: `qs-github-beta-hosting@quantified-self-io.iam.gserviceaccount.com`

Their exported ADC credential file is consumed by the snapshot client. No new
service-account key or GitHub secret is required. Keep these reads in trusted,
protected builds; PR and fork tests use synthetic fixtures without cloud access.
Generated `gha-creds-*.json` files are ignored and must not enter build artifacts.

For local release builds, configure ADC outside the checkout with
`gcloud auth application-default login`, then run `npm run build-production`.
A normal `gcloud auth login` session alone is not the ADC setup. Do not copy or
symlink a credential profile into a checkout or set a global anonymous fallback.

### IAM prerequisite and approved scope

The production and beta Hosting identities have database-conditioned
`roles/datastore.viewer` grants in addition to their existing Hosting and
service-usage roles. These two grants were applied on 2026-11-04 after explicit
approval, and their exact conditions were verified by reading back the project
policy. Builds do not modify IAM. The following commands document the approved
configuration:

```bash
gcloud projects add-iam-policy-binding quantified-self-io \
  --member='serviceAccount:qs-github-production-hosting@quantified-self-io.iam.gserviceaccount.com' \
  --role='roles/datastore.viewer' \
  --condition='expression=resource.name=="projects/quantified-self-io/databases/(default)",title=public_prerender_read'

gcloud projects add-iam-policy-binding quantified-self-io \
  --member='serviceAccount:qs-github-beta-hosting@quantified-self-io.iam.gserviceaccount.com' \
  --role='roles/datastore.viewer' \
  --condition='expression=resource.name=="projects/quantified-self-io/databases/(default)",title=public_prerender_read'
```

This grants read access across the default database, including private documents;
IAM does not enforce the generator's published-only filter or field allowlist.
Those filters limit this build's output, not the credential's authority. The
condition excludes other databases and the role grants no data writes. Review
that trust boundary before changing or extending these grants. See
[Firestore IAM](https://cloud.google.com/firestore/native/docs/security/iam) and
[per-database conditions](https://cloud.google.com/firestore/native/docs/manage-databases#configure_per-database_access_permissions).
Allow IAM propagation before verifying a protected build. An HTTP 403 after
ADC is configured indicates an authorization prerequisite, not permission to
weaken App Check or Security Rules. Do not invoke a Hosting deployment workflow
merely to test this access without separate deployment approval.

## Server rendering and browser behavior

The pricing server provider transforms the snapshot with the same catalog
helper used by the browser. Its visible amounts and Offer JSON-LD use the same
catalog. It strips introductory trial offers from prerendered HTML and TransferState:
build-time offers must not outlive an admin trial-policy change. The browser first
uses that matching neutral catalog for hydration, then reads the current public
policy and live catalog once after rendering. Client navigation without transferred
data first reads the same-origin public snapshot, then attempts the protected live
read. The snapshot is labelled as published pricing and includes no trial offer.
If live pricing is denied or unavailable, the last published catalog remains on
screen. A successful live response replaces the snapshot, including an empty
catalog. The page's structured offers follow the rendered catalog after each
refresh. If neither source is usable, Starter remains available and Pro shows its
unavailable state. Checkout still requires the live catalog and validates the
displayed policy revision; the published data is for browsing. Existing App Check
protection is retained. A later pricing navigation retries a failed live refresh.
There is no polling.
See [admin trial policy](stripe-billing.md#admin-introductory-trial-policy).

The release-note server provider reads its snapshot only when the release route
requests it. The browser seeds the resolver and feed from TransferState on direct
entry or the public JSON asset on signed-out client navigation, then continues
the protected published Firestore subscription. Only server-confirmed results
replace the published snapshot. If that subscription fails, the feed retains
its last available published result. If both sources fail, the route renders
a temporary-unavailability status. A slow first result leaves the listener
active so it can recover when connectivity returns. A later request retries a
listener that ended with an error. Signed-in background subscribers
continue to prefer live data. Admin draft reads never use the public fallback.
Both the public page and the Updates dialog mark notes as read only after a
server-confirmed result while the view is open.

Public price amounts or release-note changes require a normal rebuild and an explicitly
authorized Hosting deployment to update static HTML. No server runtime is added.
`QS_REQUIRE_PUBLIC_PRICING_SNAPSHOT=true` and
`QS_REQUIRE_PUBLIC_RELEASES_SNAPSHOT=true` prevent release builds from silently
prerendering missing or invalid files. Local development without these release
flags may use the existing empty server placeholders.

## Verification

### Release sitemap dates

Before changing `/releases` in `src/sitemap.xml`, verify when the published
content actually changed. Check the published source documents' Firestore
creation/update timestamps and the page's Git history, then verify that the
freshly built HTML includes that content. The editor's release date alone,
snapshot generation time and Hosting's HTTP `Last-Modified` header are not
evidence of a content update. Update the exact date assertion in
`src/firebase-hosting.config.spec.ts` alongside the sitemap.

The 2026-11-11 check found that November 4 was the prerendering implementation
date. Published version 10.21.9 was created on November 6 at 08:09:17 UTC and
updated at 08:54:12 UTC. A newer published version, 10.23.0, was created on
November 11 at 12:20:51 UTC and updated at 12:22:53 UTC. The sitemap therefore
uses `2026-11-11` for a build containing that release. These are verified source
document timestamps, not inferred publication times for each revision.

### Automated checks

`npm run test:public-snapshots` covers ADC headers, read-only request boundaries,
redaction, protected WIF workflow wiring, build prerequisites, pagination and
negative leakage fixtures. Frontend tests cover snapshot validation, resolver
hydration, live refresh, required server files, routing, SEO and Hosting policy.

`npm run build-production` generates real snapshots and checks service-worker
assets plus public startup dependencies. The production verifier checks actual
pricing cards and hydration data, the two copied public snapshot assets and
neutral trial policy, every published release title and rendered Markdown body,
exact release metadata, canonical URLs, JSON-LD and the public footer. Builds and verification do not deploy.
