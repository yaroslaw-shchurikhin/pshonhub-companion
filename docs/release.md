# Release

## Versions

The extension uses Semantic Versioning. The version is in `package.json`. The build writes it into `manifest.json`. The version of the extension is independent from the version of PshonHub.

A new extension version must work with all PshonHub server versions that have the `companion` and `request_id` features. If a release needs a new server feature, add the feature to `REQUIRED_FEATURES` in `src/core/protocol.ts` and write the minimum server version in `CHANGELOG.md`.

## Reproducible packages

`npm run package` makes the same files from the same source code and the same `package-lock.json`:

- Zip entries are in a fixed order and have a fixed date (1980-01-01).
- The bundles are not minified, and production bundles have no source maps.
- `artifacts/SHA256SUMS` contains the SHA-256 sums of the packages.

The CI workflow builds the packages two times and compares the sums.

## Procedure

1. Update `version` in `package.json` and `package-lock.json`:

   ```bash
   npm version <major|minor|patch> --no-git-tag-version
   ```

2. Add a section for the version to `CHANGELOG.md`.
3. Run the checks:

   ```bash
   npm run typecheck
   npm test
   npm run package
   npm run check:compat
   PSHONHUB_SERVER=<path> npm run test:integration
   PSHONHUB_SERVER=<path> npm run test:e2e
   ```

4. Commit the changes.
5. Make a tag `v<version>` and push it. The release workflow builds the packages, adds a source archive, and publishes a GitHub release with `SHA256SUMS`.

## Store submission

- addons.mozilla.org: upload the `.xpi` file. The bundles are not minified, but AMO can ask for the source code. Upload the source archive from the release. The reviewer builds it with `npm ci && npm run package`.
- Chrome Web Store and Microsoft Edge Add-ons: upload the `chromium` zip file.

## Secrets

The packages must not contain credentials, private keys, server secrets, or development credentials. `npm run check:compat` refuses packages that contain key files, `.env` files, source maps, GitHub tokens, private keys, or local user paths.

The CI workflow needs the `PSHONHUB_REPO_TOKEN` secret to build the private PshonHub server for the integration and E2E tests. Use a fine-grained token with read access to the PshonHub repository only. Without the secret, the workflow skips these tests. The token is used only in CI. It is never in a package.

Optional repository variables:

| Variable | Default | Function |
|---|---|---|
| `PSHONHUB_REPOSITORY` | `yaroslaw-shchurikhin/PshonHub` | The server repository. |
| `PSHONHUB_REF` | `main` | The server branch or tag. |
