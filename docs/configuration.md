# Configuration

Open the settings page from the popup (gear button) or from the extensions page of the browser.

The extension keeps the settings in `storage.local` of the browser. It keeps the room access data in the IndexedDB database of the extension. The settings do not synchronize between browsers.

## Settings

| Setting | Values | Default | Effect |
|---|---|---|---|
| Server address | `host:port`, `ws://`, `wss://`, `http://`, or `https://` address | Empty | The server for new pairings. The extension adds `/ws` when the address has no path. `http` changes to `ws` and `https` changes to `wss`. |
| Default room | One of the connected rooms | The first connected room | The room that gets new media. You can also select the room in the button menu, the context menu, and the popup. |
| Default action | Add to queue, Play next, Play now | Add to queue | The action of the main part of the PshonHub button. |
| Notifications | All, Errors only, Off | All | The notifications for context menu actions. |
| Theme | System, Dark, Light | System | The theme of the popup, the settings page, and the button. With **System**, the button follows the theme of the site. |
| Sites | YouTube, Twitch, Other sites | All | The sites that show the button and the context menu items. |

## Server address check

Select **Check** to test the server address. The extension shows one of these results:

| Message | Meaning |
|---|---|
| The server is available and compatible. | The extension can use the server. |
| The server is not available. | The extension cannot connect. Make sure that the address and the port are correct and that the server operates. |
| The server version is not compatible. | The server does not support the extension. Update the PshonHub server. |
| The server address is not valid. | The address has an unsupported format. |

## Permissions in the room

The room owner sets the permissions of the extension in the PshonHub **Members** tab:

| Permission | Effect |
|---|---|
| Queue | Add, remove, and move queue items. |
| Control | Play now, play, pause, seek, next item, play an item from the queue. |

The extension disables the actions that are not permitted. The server also checks all permissions.

## Access errors

| Message | Cause | Action |
|---|---|---|
| Access was revoked. | The owner removed the extension from the room, or you removed the room in the extension. | Remove the room and connect again. |
| Access expired. | The extension did not use the room for 30 days. | Remove the room and connect again. |
| The room does not exist any more. | The room closed. | Remove the room. |
| You do not have permission for this action. | The owner changed the permissions. | Ask the owner to give the permission. |

## Other sites

With **Other sites** enabled, the extension accepts:

- Pages on the sites that yt-dlp supports and that the extension knows (Vimeo, VK Video, Rutube, and others).
- Direct links to media files (`.mp4`, `.webm`, `.m3u8`, `.mp3`, and other formats).

For other pages, the popup shows **Try to add anyway**. The server and the clients of the room then try to play the page through yt-dlp.
