# Installation

## Get the packages

Use one of these procedures:

- Download `pshonhub-companion-<version>-firefox.xpi` or `pshonhub-companion-<version>-chromium.zip` from the release page.
- Build the packages from the source code:

  ```bash
  npm ci
  npm run package
  ```

  The packages are in `artifacts/`. The unpacked files are in `dist/firefox` and `dist/chromium`.

Make sure that the SHA-256 sum of the package agrees with the value in `SHA256SUMS`.

## Firefox and Zen

### Temporary installation for development

1. Open `about:debugging#/runtime/this-firefox`.
2. Select **Load Temporary Add-on**.
3. Select `dist/firefox/manifest.json`.

Firefox removes a temporary add-on when the browser closes.

### Permanent installation

Release versions of Firefox install only signed add-ons. To install the extension permanently, use one of these procedures:

- Sign the package through addons.mozilla.org (AMO). Use the "On your own" distribution for a private package.
- In Firefox Developer Edition, Firefox Nightly, or Firefox ESR, set `xpinstall.signatures.required` to `false` in `about:config`. Then open `about:addons`, select the gear menu, select **Install Add-on From File**, and select the `.xpi` file.

Zen uses the same procedures.

### Site access

Firefox can ask for access to YouTube and Twitch. Give the access. Without it, the PshonHub button does not show on these sites. The context menu and the popup continue to operate.

## Chrome, Edge, Brave, and other Chromium browsers

1. Extract `pshonhub-companion-<version>-chromium.zip` to a folder, or use `dist/chromium`.
2. Open the extensions page:
   - Chrome, Brave, Vivaldi: `chrome://extensions`
   - Edge: `edge://extensions`
   - Opera: `opera://extensions`
3. Turn on **Developer mode**.
4. Select **Load unpacked**.
5. Select the folder that contains `manifest.json`.

Do not move or delete the folder after the installation. The browser loads the extension from this folder.

## Connect the extension to a room

The settings page opens automatically after the first installation.

1. In PshonHub, enter the room.
2. Open the **Members** tab.
3. Select **Connect browser extension**. PshonHub shows a code, the server address, and a **Copy link** button.
4. On the extension settings page, do one of these steps:
   - Paste the link into **Code or link**.
   - Type the server address into **Server address** and the code into **Code or link**.
5. Select **Connect**.

The code is for one use only. It expires after 5 minutes. To connect to more rooms, do the procedure again for each room.

The extension is a room member with the name "PshonHub Companion". The extension gets the permissions of the member that made the code. The room owner can change these permissions or revoke the access in the **Members** tab.

## Update

- Packages from the release page: install the new package. The extension keeps its settings and rooms.
- Unpacked folder: replace the files in the folder. Then select the reload button on the extensions page.

## Remove

1. On the extension settings page, select **Remove** for each room. The extension tells the server to revoke its access.
2. Remove the extension on the extensions page of the browser.

If you remove the extension first, the room owner can revoke its access in the **Members** tab. The server also removes unused access after 30 days.
