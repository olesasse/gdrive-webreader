# Drive Web Reader — agent notes

A Google Apps Script web app. Everything that runs in Apps Script lives in [`src/`](src). `doGet` renders `index.html` and includes the other HTML files into that page. There is no build step.

## Position tracking

Each book is keyed by its Drive `md5Checksum` (or file id when no checksum is available). Cached files, thumbnails, and positions are also keyed by the library folder, so two folders do not share progress.

| Format | What is saved                                                                             |
| ------ | ----------------------------------------------------------------------------------------- |
| PDF    | Page number, scroll offset within the page, column (for two-column layout), and view mode |
| EPUB   | EPUB CFI, chapter index, and percentage through the book                                  |

`updatedAt` changes only when the page, column, layout, or CFI actually changes. Restoring a book does not make that position look newly written, and a tiny scroll inside the same page does not either.

Progress is written in four steps:

1. **While you read**, the current location is kept in memory and written to IndexedDB about a second after it changes.
2. **About once a minute**, and when you press **Sync Now**, hide the tab, or come back to it, this browser merges with `_reader_state.json` and uploads this device's positions. Those merges do not replace the positions saved on this device, and they do not move an open book. For each book the newer `updatedAt` wins in the file. The same timestamp on the same page keeps this device's offset. A different page at that timestamp keeps the copy already in Drive. A higher percentage at the same place is written from this browser. Books only another device has read stay in the file. A write sends the file's `ETag` as `If-Match` and, on a conflict, reads and merges again.
3. **On startup**, before a book is opened, that merge also copies Drive positions into the local database. A newer `updatedAt` from Drive replaces the local position. The same page at the same timestamp keeps this device's offset. Coming back **online** lists the folder and uploads again, and does not copy positions back down. `offline` stops Drive writes and leaves the local positions dirty.
4. **When the page is unloading**, a compact keepalive PATCH is sent only if this tab already has the file `ETag` and a merged copy in memory. It updates the open book and leaves every other book in place. If there is no `ETag` yet, the unload write is skipped.

An open book stays where this session left it. Another device's newer position is applied the next time the app starts.

`_reader_state.json` looks like this:

```json
{
  "schemaVersion": 1,
  "contentRevision": 0,
  "updatedAt": 0,
  "lastOpenedBookHash": null,
  "lastOpenedAt": null,
  "books": {
    "<bookHash>": {
      "fileId": "",
      "fileName": "",
      "title": null,
      "format": "pdf",
      "locator": {},
      "displayPosition": "",
      "percentage": 0,
      "updatedAt": 0,
      "deviceId": ""
    }
  }
}
```

`contentRevision` goes up on each successful write so a lost update can be detected and merged again. Creating a library folder, or the first sync of a folder that has no state file, writes that file from Apps Script under a script lock. If several `_reader_state.json` files already exist, the newest one is used.

A cold start while offline cannot load an Apps Script URL. Offline reading applies to a reader that is already open, or to a later visit that still has the page, using books already in IndexedDB. Clocks are each device's `Date.now()`.

## How it talks to Drive

The page runs inside Apps Script (`HtmlService`), so `google.script.run` can call `code.gs`:

- `getOAuthToken()` returns the signed-in user's OAuth token (after touching `DriveApp` so the script requests Drive scope).
- `listFolders()` lists child folders for the folder picker.
- `createLibraryFolder()` creates a folder and an initial `_reader_state.json`.
- `ensureStateFile()` returns the folder's state file, creating one if needed, under `LockService`.
- `readStateEtag()` reads the file `ETag` when the browser cannot see that response header.

The browser then calls the Drive REST API directly with that token: list files, download bytes, and patch the state file. Tokens are cached for about 45 minutes and refreshed on a 401.

## Deployment

[`src/`](src) is the Apps Script project. Those files are the ones to publish. The rest of this repo (tests, lint, `deploy.sh`) stays on your machine.

| File in `src/`        | Apps Script name | Role                                                                            |
| --------------------- | ---------------- | ------------------------------------------------------------------------------- |
| `code.gs`             | `Code.gs`        | Web app entry, includes, OAuth token, folder list, locked state file, ETag read |
| `index.html`          | `index`          | Page shell and `include()` calls                                                |
| `styles.html`         | `styles`         | CSS                                                                             |
| `client-storage.html` | `client-storage` | IndexedDB, folder-scoped keys                                                   |
| `client-drive.html`   | `client-drive`   | Drive REST client and conditional patch                                         |
| `client-sync.html`    | `client-sync`    | Per-book merge, online and offline, checkpoint, unload flush                    |
| `client-app.html`     | `client-app`     | Library UI, PDF and EPUB viewers, startup                                       |
| `appsscript.json`     | manifest         | Runtime, timezone, and web app access. Uploaded by clasp, not pasted            |

`index.html` pulls in the other HTML files with `<?!= include('styles'); ?>` and the same for each `client-*` file. The names have to match the Apps Script file names exactly. The web app runs as the user who opens it and asks for Drive access on first use. `src/appsscript.json` records that: `executeAs` is `USER_ACCESSING` and `access` is `ANYONE`. Change `access` there if the URL should not be public. The timezone is `Europe/Oslo`.

Reader libraries are loaded from jsDelivr: PDF.js 3.11.174, JSZip 3.10.1, and epub.js 0.3.93.

### Push with clasp

[clasp](https://github.com/google/clasp) uploads `src/`. `npm install` installs it. `./deploy.sh --dev` updates the head deployment. `./deploy.sh` publishes a version.

One-time setup:

1. Turn on the Apps Script API at [script.google.com/home/usersettings](https://script.google.com/home/usersettings).
2. `npx clasp login`
3. Copy `.clasp.json.example` to `.clasp.json`. `.clasp.json` is gitignored.
4. Set `scriptId` to the project’s Script ID (Project settings in the Apps Script editor). `rootDir` stays `src`.
5. Set `deploymentId` to the versioned web app (`/exec`) if you want to keep its URL. Leave it empty the first time and `./deploy.sh` will create one and print the id.
6. Set `devDeploymentId` to the head deployment (`/dev`) if you already have one. Leave it empty and `./deploy.sh --dev` will look up the deployment `clasp list-deployments` marks `@HEAD`. Both ids are explained in `.clasp.json.example`.

Push the latest code to the head deployment. That URL ends in `/dev`, serves whatever was just pushed, and only people who can edit the script can open it. It does not publish a version and does not change the public `/exec` URL.

```bash
./deploy.sh --dev
```

Publish a version and point the versioned web app at it:

```bash
./deploy.sh
./deploy.sh "Describe this version"
```

`clasp push --force` replaces the remote project, including the manifest, with `src/`. `./deploy.sh` then creates a version and updates `deploymentId`. When that id is empty, clasp creates a new `/exec` URL; copy the printed deployment id into `.clasp.json` so the next run keeps it. Either command ends with a link you can open.

### Copy and paste

You can still paste into the editor. Create an HTML file for each `.html` file in `src/` except `appsscript.json`, using the Apps Script names in the table. Paste `code.gs` as `Code.gs`. Then use Deploy > New deployment > Web app, running as the user accessing the app. Set who has access to match `access` in `src/appsscript.json`. A later paste only updates the editor copy until you deploy a new version in that same dialog.
