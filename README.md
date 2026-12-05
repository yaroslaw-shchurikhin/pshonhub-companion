# PshonHub Companion

PshonHub Companion is a browser extension for PshonHub. It adds videos and streams from the browser to a PshonHub room.

The extension connects directly to the PshonHub server. You do not need the native client after pairing.

## Features

- A PshonHub button on YouTube (videos, Shorts, playlists) and Twitch (live channels, videos, clips).
- Context menu items for links and pages: add to the end of the queue, play next, play now, add a playlist.
- A popup that shows the room, the connection status, the number of viewers, the current media, the progress, the media in the active tab, and the queue.
- Queue control from the popup: play, remove, move, drag and drop.
- Playback control from the popup: play, pause, seek 10 seconds, next item.
- Secure pairing with a single-use code. The server issues a separate access token. The room owner can change the permissions of the extension or revoke its access.
- Settings: server address, default room, enabled sites, default action, notifications, theme.
- Dark and light themes that use the PshonHub palette.
- English and Russian user interface.

## Supported browsers

| Browser | Package | Minimum version |
|---|---|---|
| Firefox, Firefox ESR | `firefox` | 128 |
| Zen and other Firefox-based browsers | `firefox` | Firefox 128 base |
| Chrome, Chromium | `chromium` | 116 |
| Microsoft Edge, Brave, Vivaldi, Opera, and other Chromium-based browsers | `chromium` | Chromium 116 base |

## Server requirement

The extension needs a PshonHub server that sends the `companion` and `request_id` features in `welcome`. Older servers do not support the extension. The extension shows the message "The server version is not compatible" for these servers.

## Quick start

1. Install Node.js 22 or later.
2. Install the dependencies:

   ```bash
   npm ci
   ```

3. Build the packages:

   ```bash
   npm run build
   ```

4. Load the extension from `dist/firefox` or `dist/chromium`. See [docs/installation.md](docs/installation.md).
5. In PshonHub, open **Members** and select **Connect browser extension**.
6. Paste the code or the link on the extension settings page.

## Commands

| Command | Result |
|---|---|
| `npm run build` | Builds production files in `dist/firefox` and `dist/chromium`. |
| `npm run build:dev` | Builds development files with source maps and test hooks. |
| `npm run dev` | Builds development files and builds again when a source file changes. |
| `npm run package` | Builds production packages and `SHA256SUMS` in `artifacts/`. |
| `npm run typecheck` | Checks the TypeScript types. |
| `npm test` | Runs the unit tests. |
| `npm run test:integration` | Runs the tests with a real PshonHub server. |
| `npm run test:e2e` | Runs the browser tests in Chromium, Firefox, and Zen. |
| `npm run test:live` | Runs the browser tests on the real YouTube and Twitch sites. |
| `npm run check:compat` | Checks the manifests, permissions, locales, and package contents. |

## Documentation

- [Installation](docs/installation.md)
- [Configuration](docs/configuration.md)
- [Architecture](docs/architecture.md)
- [Server protocol](docs/protocol.md)
- [Testing](docs/testing.md)
- [Release](docs/release.md)
- [Change log](CHANGELOG.md)

## Privacy

The extension does not collect browsing history, telemetry, or analytics. It sends data only to the PshonHub server that you set. It sends only the addresses that you add. The access token stays in extension storage. Web pages and content scripts cannot read it.

The extension reads public metadata (title, author, duration) from YouTube when you add a YouTube video or playlist. It sends these requests directly from your browser to YouTube.

## License

See [LICENSES.md](LICENSES.md).
