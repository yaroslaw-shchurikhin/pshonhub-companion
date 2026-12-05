# Server protocol

The extension uses PshonHub protocol version 1 over WebSocket at `/ws`. The full protocol is in the PshonHub repository, in `docs/protocol.md`. This document gives only the parts that the extension uses.

## Compatibility check

The extension sends `hello` with `client: "pshonhub-companion/<version>"`. The server answers with `welcome`. The extension continues only when:

- `protocol` is `1`.
- `features` contains `companion` and `request_id`.

In other cases, the extension closes the connection and shows "The server version is not compatible".

## Pairing

| Direction | Message | Fields |
|---|---|---|
| Native client → server | `companion_code` | — |
| Server → native client | `companion_code` | `code` (`XXXX-XXXX`), `expires_in` (seconds) |
| Extension → server | `companion_pair` | `code` |
| Server → extension | `companion_token` | `room`, `room_name`, `member_id`, `name`, `token`, `expires_in` |

The code uses the Crockford Base32 alphabet. The server ignores the case, `-`, and spaces. It reads `O` as `0` and `I`, `L` as `1`. A code is for one use only and expires after 5 minutes. The server limits the pairing attempts for each IP address and each connection.

The pairing link has this format:

```
pshonhub://pair?server=<URL-encoded server address>&code=<code>
```

## Authentication

| Direction | Message | Fields |
|---|---|---|
| Extension → server | `companion_auth` | `room`, `member_id`, `token` |
| Server → extension | `joined` | `member_id`, `snapshot`, `server_time` |
| Extension → server | `companion_revoke` | — |
| Server → extension | `left` | — |

Errors:

| Code | Meaning |
|---|---|
| `unauthorized` | The token is not correct, or the server removed the companion member. |
| `token_expired` | The token was not used for 30 days. |
| `room_not_found` | The room does not exist. |
| `rate_limited` | Too many attempts. |

## Commands

The extension sends room commands with `request_id`. The server answers with `ack`:

```json
{ "type": "ack", "seq": 7, "request_id": "4f…", "items": ["i12"], "existing": [] }
```

When the server gets a `request_id` again, it sends the first `ack` again with `duplicate: true`.

The extension uses these commands: `queue_add` (with `mode` `end`, `next`, or `play`, and `unique: true`), `queue_remove`, `queue_move`, `queue_play`, `queue_next`, `play`, `pause`, `seek`.

In a room, a companion member can send only the `queue_*` commands, `play`, `pause`, `seek`, `set_rate`, `set_repeat`, `leave_room`, and `companion_revoke`. The server checks the permissions of the member for each command.

## State

After `joined`, the server sends `playback`, `queue`, `members`, and `settings` updates. The extension applies an update only when its revision is not older than the current revision.

The companion member has `"companion": true` in the member list. It always has `connected: false`.
