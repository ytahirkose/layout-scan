# Releasing layout-scan

`.github/workflows/release.yml` publishes a pushed `vX.Y.Z` tag with **npm trusted publishing** (OIDC): no npm token is stored anywhere, and npm attaches a provenance attestation.

## One-time setup (maintainer)

1. Tell npm which workflow may publish (npm >= 11.10, asks for 2FA), or do the same on npmjs.com under *Settings → Trusted publishing*:

   ```bash
   npm trust github layout-scan --repo ytahirkose/layout-scan --file release.yml --env npm --allow-publish
   ```
2. GitHub → Settings → Environments → `npm`: add yourself as required reviewer to approve every release.
3. After the first release with a provenance badge, set *Publishing access* on npmjs.com to "Require two-factor authentication and disallow tokens".

## Each release

1. Add the `CHANGELOG.md` section and bump the version (`npm version X.Y.Z --no-git-tag-version`). `npm run check-versions` lists every other file that still has the old one.
2. `npm run verify` runs every check except the end-to-end tests (`npm run test:e2e`). The browser tests need an installed Chrome.
3. Push to `main` and wait for CI.
4. `git tag vX.Y.Z && git push origin vX.Y.Z`. The `build` job checks that the tag matches `package.json` and is on `main`, runs all checks and the end-to-end tests without any publish permission and packs the tarball; the `publish` job only publishes that file. A version with a suffix (`X.Y.Z-rc.1`) goes to the `next` tag. The demo loads the new version from esm.sh, so it works once this job is done.
5. MCP Registry: publish `server.json` with `mcp-publisher publish` after the npm release.

`npm publish` from a laptop still works (same checks), but such a version has no provenance.
