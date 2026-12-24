# Releasing layout-scan

Releases go through `.github/workflows/publish.yml` (manual `workflow_dispatch`, dry run by default). Publishing from a laptop is discouraged: it produces no provenance.

## One-time setup (repository owner)

1. npmjs.com → `layout-scan` → Settings → **Trusted publishing** → GitHub Actions:
   organization/user `ytahirkose`, repository `layout-scan`, workflow `publish.yml`, environment `npm-publish`.
2. Run a real publish once through the workflow and confirm the version shows a provenance badge on npmjs.com.
3. Then, on npmjs.com, choose **Require two-factor authentication and disallow tokens**, delete the `NPM_TOKEN` repository secret and revoke that token. Until then the workflow passes `NPM_TOKEN` as a fallback; npm tries OIDC first.
4. GitHub → Settings → Environments → `npm-publish`: add yourself as a required reviewer. Protect `main` and `v*` tags with rulesets.

## Each release

1. Bump the version everywhere: `package.json` / `package-lock.json` (`npm version <x.y.z> --no-git-tag-version`), `server.json` (twice), `src/core/version.ts` fallback, the first line of `llms.txt` / `llms-full.txt`, `docs/GUIDE.md`, and `demo/index.html` (title, version pill, esm.sh import).
2. Add the `CHANGELOG.md` section, merge to `main`, wait for CI (unit tests on Node 22/24/26, Node 18/20 smoke, real-browser e2e, publint, attw).
3. Tag `v<x.y.z>` and push the tag (optional; the workflow also runs from `main`).
4. Actions → **Publish to npm** → run with `version = <x.y.z>` and `dry-run = true`; check the file list.
5. Run again with `dry-run = false` and approve the `npm-publish` environment. `verify` builds and packs the tarball without any credentials, and checks the commit is on `main`. `publish` only downloads that tarball, checks its sha512 and runs `npm publish <tarball> --provenance --ignore-scripts` (npm >= 11.5.1 is checked). If the version is already on npm, the run ends with a notice and publishes nothing.
6. Verify: `npm view layout-scan@<x.y.z> dist.attestations` and, in a fresh project, `npm audit signatures`.
