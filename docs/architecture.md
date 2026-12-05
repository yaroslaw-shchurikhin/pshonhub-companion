# Architecture

## Overview

The extension is a WebExtensions Manifest V3 extension. One TypeScript code base makes two packages:

- `firefox`: the background runs as an event page (`background.scripts`).
- `chromium`: the background runs as a service worker (`background.service_worker`).

The code is the same in the two packages. `src/manifest.ts` makes the manifest for each target. The code uses `browser` when it is available and `chrome` in other cases (`src/browser/api.ts`).

```
 provider page                     extension origin                        PshonHub server
┌──────────────┐  runtime        ┌───────────────────────────┐  WebSocket  ┌──────────────┐
│ content.js   │  messages       │ background.js             │  /ws        │ room service │
│ button       ├────────────────►│ Hub, Operations, menus    ├────────────►│              │
│ (shadow DOM) │  page:* only    │ credentials (IndexedDB)   │  protocol 1 │              │
└──────────────┘                 └───────────▲───────────────┘             └──────────────┘
                                             │ runtime messages and a port
                                 ┌───────────┴───────────────┐
                                 │ popup.html, options.html  │
                                 └───────────────────────────┘
```

## Modules

| Path | Function |
|---|---|
| `src/core/protocol.ts` | Protocol types, limits, parsers, and playback position calculation. |
| `src/core/connection.ts` | One WebSocket connection: `hello`, feature check, pairing, authentication, commands with acknowledgements, state updates. |
| `src/core/address.ts` | Server address normalization and pairing input parsing. |
| `src/core/errors.ts` | Error codes and the message key for each code. |
| `src/auth/credentials.ts` | Room access data in the IndexedDB database of the extension. |
| `src/settings/settings.ts` | Settings in `storage.local`, with validation. |
| `src/background/hub.ts` | Rooms, connections on demand, reconnection, live views for the popup, access loss. |
| `src/background/operations.ts` | The "add media" operation: permission check, metadata, playlists, batches, duplicates. |
| `src/background/menus.ts` | Context menus. |
| `src/background/index.ts` | Message routing, sender checks, notifications. |
| `src/content/` | The page button and the mount logic. |
| `src/popup/`, `src/options/` | Popup and settings page. |
| `src/providers/` | Site adapters (YouTube, Twitch, other sites) and the registry. |
| `src/ui/` | Theme, icons, formatting, localization of pages. |

## Room membership and authentication

PshonHub has no user accounts. A person is a member of a room. The extension uses the same model:

1. A member of the room asks the server for a pairing code (`companion_code`).
2. The extension sends the code to the server (`companion_pair`).
3. The server adds a companion member to the room and sends an access token (`companion_token`).
4. For each connection, the extension authenticates with the room id, the member id, and the token (`companion_auth`).

The companion member is not a viewer. It does not take part in synchronization, readiness, or the presence count. It cannot become the owner. It gets the permissions of the member that made the code. The owner can change these permissions or remove the member.

The server keeps only a SHA-256 hash of the token. The token expires after 30 days without use. Each use extends the time.

## Security

- Only the background reads the credential store. Content scripts and web pages cannot open the IndexedDB database of the extension.
- The background accepts only `page:context`, `page:add`, `page:setRoom`, and `page:openOptions` from content scripts. Other requests must come from extension pages. The background compares the sender URL with the extension origin.
- Content scripts send only the page address and page hints (title, author, duration). They never get tokens, server addresses, or member ids.
- The page button uses a closed shadow root. Page scripts cannot read or change it.
- Extension pages use a strict content security policy: `script-src 'self'; object-src 'none'; base-uri 'none'`.
- The extension sends only media addresses to the server. It does not send cookies or stream URLs.
- The extension does not extract media. The server and the native clients resolve the media through yt-dlp.

## Connections and the Manifest V3 lifecycle

The background can stop at any time. The design does not need a permanent background:

- The extension opens a connection only when it is necessary: for a command, or while the popup shows a room.
- An operation keeps the connection until the operation completes. After the last use, the connection closes after 15 seconds.
- While the popup shows a room, the background reconnects after a connection loss with delays of 1, 2, 5, 10, and 30 seconds.
- All state that must stay is in `storage.local` and IndexedDB. After a restart, the background reads it again.
- The extension does not poll the server and does not scan the page DOM periodically.

## Duplicate requests

- Each queue command has a `request_id`. When the extension sends a command again after a connection loss, the server sends the first result again and does not apply the command two times.
- The extension sends `unique: true` with `queue_add`. The server does not add an item that is already in the queue. For "play now", the server starts the item that is already in the queue.
- The background combines identical add requests that arrive in 3 seconds.

## Page button

The content script runs on the sites of the providers that have a page integration (YouTube and Twitch).

- The content script finds the mount point with the `findMount` function of the provider. It uses only visible elements, because YouTube keeps hidden copies of pages in the DOM.
- When the mount point is not available, a `MutationObserver` waits for it. The wait stops after 15 seconds. Then the button shows in the lower right corner of the page.
- After the button is in the page, an observer watches the mount point and its ancestors. If the site removes the button, the content script puts it back. The limit is 30 times for one address.
- The content script finds SPA navigation through site events (`yt-navigate-finish`), `popstate`, and changes of the `<title>` element.
- The content script removes all other PshonHub buttons before it adds its button. There is never more than one button.

## Add a provider

A provider is an object that agrees with `ProviderAdapter` in `src/providers/types.ts`. To add a provider:

1. Make `src/providers/<name>/index.ts` with:
   - `id`, `label`, and `hosts`.
   - `parse(url)`: returns a `MediaItem` with the canonical locator, or `null`.
   - Optional `describe(item, context)`: reads the metadata.
   - Optional `expandPlaylist(ref, context, limit)`: reads the playlist items.
   - Optional `page`: `findMount(document, location)`, `readHints(document, location)`, and `navigationEvents`.
   - Optional `linkPatterns`: more link patterns for the context menu.
2. Add the provider to `PROVIDERS` in `src/providers/registry.ts`.
3. Add the `provider_<id>` message to `scripts/locales.mjs`.
4. If the provider has a page integration or reads metadata from a site, add the site to `FETCH_HOSTS` or to the provider `hosts` list. `src/manifest.ts` makes the permissions and the content script matches from the registry.
5. Add unit tests for `parse` and the metadata parsers.

The core, the background, the popup, and the settings page do not change.

## Localization

The messages are in `scripts/locales.mjs`. The build makes `_locales/en/messages.json` and `_locales/ru/messages.json`. `npm run check:compat` makes sure that all keys used in the code are in the two locales.
