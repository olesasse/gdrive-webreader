# Drive Web Reader

A single-page reader that opens documents stored in a Google Drive folder and keeps your place. Reading position is the core feature: the app records where you are in each book, restores it the next time you open it, and syncs that progress back to the same Drive folder so another browser can pick up where you left off.

The project is a Google Apps Script web app. Everything that runs in Apps Script lives in [`src/`](src). `doGet` renders `index.html` and includes the other HTML files into that page. There is no build step.

Test deployment: https://script.google.com/macros/s/AKfycbyrbcWBvTZzmEFHLmMAE6bnD_KueVelgBYQ2Ovd_rWGUsi7wsTkjZ6oa-ks64MLYcUGxQ/exec

## What it does

- Treats one Drive folder as a library. Drop files in the folder; the app lists them, following Drive's `nextPageToken` when there is more than one page.
- Opens **PDF** with continuous vertical scrolling (PDF.js), including an optional two-column paper layout, and **EPUB** with scrolled chapters (epub.js). The library also lists `.mobi`, `.azw3`, `.fb2`, and `.cbz`. Opening those shows that only PDF and EPUB can be rendered.
- Restores the last opened book and its saved position.
- Shows progress on each library card, a page or percent indicator while reading, a scrubber, and a table of contents.
- Caches file bytes, thumbnails, and positions in IndexedDB so a book that was already opened can be read again while the network is down.

## Using it

1. Open the web app URL and authorize Drive on first run.
2. Pick a library folder (browse, paste a folder id, or create one). The picker opens on startup when no folder is saved on this device.
3. Open a book. Leave it, come back later, or open the same deployment in another browser. The saved page, CFI, and progress bar should match the newer of the two copies.

While reading:

- The button at the bottom left opens the library. **Escape** toggles it.
- **Sync Now** merges with Drive immediately. It does not overwrite a newer remote position.
- The top-right percent opens the EPUB chapter list. For a PDF with an outline, the page badge opens the same list. The current chapter is highlighted, and choosing a chapter jumps there.
- **Contents** opens the PDF outline or EPUB table of contents.
- For PDFs, **Layout** switches between full page and two-column paper. That choice is stored with the position.
- For EPUBs, **Left / Right** or **Page Up / Page Down** move between chapters. Scrolling past the top or bottom of a chapter does the same.

## Checks

Node.js 22+ and npm are required. On Ubuntu the `nodejs` and `npm` packages satisfy that. `./smoke.sh` runs the merge unit tests, then opens the assembled page in Google Chrome. Chrome needs network access because the page loads PDF.js from a CDN before it boots.

```bash
npm install
./format-lint.sh          # formatting, lint, dependency advisories, and tokens
./format-lint.sh --fix    # rewrite formatting and apply lint fixes, then scan
./smoke.sh                # unit tests, then the folder-picker smoke test
```

`./format-lint.sh` scans every commit and uncommitted file for tokens, then runs `npm audit`. The audit needs network access. Advisories that are only in the clasp dev tool, and whose only suggested fix is an old clasp release, are listed in [`scripts/dev-audit-allowlist.json`](scripts/dev-audit-allowlist.json). A new advisory, or one of those advisories reaching a production dependency, still fails the scan.

Commits run the format and lint check. Enable that hook once per clone:

```bash
cp .githooks/pre-commit .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
```
