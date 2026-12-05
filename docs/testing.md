# Testing

## Test levels

| Level | Command | Needs | Scope |
|---|---|---|---|
| Unit | `npm test` | Node.js | Address and code parsing, providers, YouTube page parsers, connection with a mock socket, batch plan, menus, settings, credentials, errors. |
| Integration | `npm run test:integration` | PshonHub server binary | Hub and operations with a real server: pairing, add, playlists, duplicates, permissions, restart, revocation, stale commands. |
| E2E | `npm run test:e2e` | Server binary and browsers | The built extension in real browsers. See the scenarios below. |
| Live sites | `npm run test:live` | Server binary, browsers, Internet | The button and metadata on the real YouTube and Twitch sites. |
| Package check | `npm run check:compat` | Built files in `dist/` | Manifest keys for each target, permissions, locales, forbidden files and text, source maps, development hooks. |

## Server binary

The integration and browser tests start a PshonHub server on a free local port. They use the binary from the `PSHONHUB_SERVER` environment variable. The default is `../PshonHub/build/src/pshonhub-server`.

Build a server-only binary in the PshonHub repository:

```bash
meson setup build-server -Dclient=false -Dtests=false
ninja -C build-server src/pshonhub-server
```

If the binary is not available, the integration and browser tests are skipped.

## Browsers

| Browser | Driver | Binary |
|---|---|---|
| Chromium | `playwright-core` with the installed browser. The tests load the extension through the DevTools protocol (`Extensions.loadUnpacked`). | `CHROME_PATH`, or Chrome, Chromium, Edge, or Brave in the default location. |
| Firefox | WebDriver BiDi, built into Firefox. The tests install the extension with `webExtension.install`. | `FIREFOX_PATH`, or Firefox in the default location. |
| Zen | Same as Firefox. | `ZEN_PATH`, or Zen in the default location. |

Set `E2E_BROWSERS` to select the browsers, for example `E2E_BROWSERS=chromium,firefox`. The tests skip a browser that is not installed. Set `E2E_HEADED=1` to show the browser windows.

The tests do not download browsers. Release versions of Chrome 137 and later ignore `--load-extension`, so the tests use the DevTools protocol.

## Site fixtures

The E2E tests do not use the Internet. The test proxy (`e2e/fixtures.ts`) serves pages for `www.youtube.com`, `www.twitch.tv`, and `*.test` hosts over HTTP and HTTPS. The pages copy the structure of the real sites:

- YouTube watch pages with `ytInitialPlayerResponse`, SPA navigation with `yt-navigate-finish`, delayed rendering, and full re-rendering.
- YouTube Shorts with the action bar.
- YouTube playlist pages with `lockupViewModel` items, a hidden copy of the header, and a continuation request to `youtubei/v1/browse`.
- Twitch channel and video pages.

The proxy refuses all other hosts.

## E2E scenarios

Each scenario runs in each browser:

1. The extension opens the settings page after installation. The popup shows the "not connected" state.
2. The server address check shows the correct messages for an address that is not valid, a server that is not available, an incompatible server, and a compatible server.
3. Pairing fails with a wrong code and with a used code. Pairing succeeds with a correct code. The room list does not show the token.
4. The button on a watch page adds the video with the title, author, and duration.
5. SPA navigation, re-rendering, the home page, and the browser back button keep exactly one button. The button shows after a delayed render.
6. The button menu adds an item after the current item ("Play next") and starts an item ("Play now").
7. A second click does not add a duplicate.
8. The compact button on a Short adds the Short.
9. The button on a playlist page adds all playlist items, including the continuation.
10. The button on Twitch adds a live channel and a video with the stream title.
11. The context menu items exist. Link and page actions add media with page hints. An unsupported link gives an error.
12. The popup shows the room, the viewers, the current media, the active tab, and the queue. It adds an item again after a duplicate warning, sends play and pause, goes to the next item, moves and removes queue items, and changes the theme.
13. The permissions that the owner sets apply to the button and to the operations.
14. A second room is paired with a link. The button menu and the context menu show the two rooms. The selected room gets the media. Removal of a room revokes the access on the server.
15. The extension operates after the background stops (service worker stop in Chromium, idle unload in Firefox and Zen).
16. The extension reports an unavailable server and operates again after a server restart.
17. The extension reports access loss after the owner removes it, in the operations, the popup, and the settings page.
18. A disabled site hides the button. Page scripts cannot see the shadow root, the content script state, or the credential database.

`e2e/production.e2e.ts` loads the production packages. It makes sure that the development hooks are not in the package, and that pairing and the button operate.

## Test hooks

Development builds (`npm run build:dev`) define `__DEV__`. Only these builds contain:

- `globalThis.__pshonhub` in the background, for context menu clicks and state checks.
- The `tab` query parameter of the popup, to select the tab that the popup shows.

Production builds do not contain these hooks. `npm run check:compat` makes sure of this.

## Context menus

Browser automation cannot open native context menus. The tests make sure that the extension creates the correct menu items. Then they call the click handler of the background with the same data that the browser sends.
