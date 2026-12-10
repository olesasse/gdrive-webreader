import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'src/client-sync.html'), 'utf8');
const marker = source.indexOf('ReaderApp.prototype');
if (marker < 0) throw new Error('src/client-sync.html has no ReaderApp.prototype');

const api = new Function(`${source.slice(0, marker)}
  return { mergeReadingState, positionMeaningfullyChanged, writesLanded };
`)();

const library = [
  { bookHash: 'a', fileId: 'fa', fileName: 'a.pdf', title: 'A', format: 'pdf' },
  { bookHash: 'b', fileId: 'fb', fileName: 'b.epub', title: 'B', format: 'epub' },
];

function pdfLocator(page, offsetY = 0) {
  return { type: 'pdf-scroll', page, column: 0, viewMode: 'single', offsetY };
}

test('a newer remote position replaces the local one and other books stay', () => {
  const merged = api.mergeReadingState({
    remoteState: {
      books: {
        a: {
          format: 'pdf',
          locator: pdfLocator(80, 0.1),
          percentage: 0.8,
          updatedAt: 200,
          displayPosition: 'p80',
        },
        other: {
          format: 'pdf',
          locator: pdfLocator(3),
          percentage: 0.1,
          updatedAt: 50,
          displayPosition: 'keep',
        },
      },
    },
    localPositions: [
      {
        bookHash: 'a',
        format: 'pdf',
        locator: pdfLocator(10),
        percentage: 0.1,
        updatedAt: 100,
        displayPosition: 'p10',
      },
    ],
    libraryBooks: library,
    deviceId: 'me',
    activeBookHash: 'a',
    lastOpenedLocalAt: 0,
  });

  assert.equal(merged.needsWrite, false);
  assert.equal(merged.stagedBooks.a, undefined);
  assert.equal(merged.adopted.find((record) => record.bookHash === 'a').locator.page, 80);
  assert.equal(merged.books.other.displayPosition, 'keep');
});

test('a newer local position is staged without dropping remote-only books', () => {
  const merged = api.mergeReadingState({
    remoteState: {
      books: {
        a: { format: 'pdf', locator: pdfLocator(10), percentage: 0.1, updatedAt: 100 },
        other: { displayPosition: 'keep', updatedAt: 40, percentage: 0.2 },
      },
    },
    localPositions: [
      {
        bookHash: 'a',
        format: 'pdf',
        locator: pdfLocator(50, 0.2),
        percentage: 0.5,
        updatedAt: 300,
        displayPosition: 'p50',
        deviceId: 'me',
      },
    ],
    libraryBooks: library,
    deviceId: 'me',
    activeBookHash: 'a',
    lastOpenedLocalAt: 0,
  });

  assert.equal(merged.needsWrite, true);
  assert.equal(merged.stagedBooks.a.locator.page, 50);
  assert.equal(merged.books.other.displayPosition, 'keep');
  assert.equal(merged.adopted.length, 0);
});

test('the same timestamp keeps the remote locator', () => {
  const merged = api.mergeReadingState({
    remoteState: {
      books: {
        a: {
          format: 'pdf',
          locator: pdfLocator(9),
          percentage: 0.2,
          updatedAt: 100,
          displayPosition: 'remote',
        },
      },
    },
    localPositions: [
      { bookHash: 'a', format: 'pdf', locator: pdfLocator(4), percentage: 0.9, updatedAt: 100 },
    ],
    libraryBooks: library,
    deviceId: 'me',
    activeBookHash: null,
    lastOpenedLocalAt: 0,
  });

  assert.equal(merged.adopted[0].locator.page, 9);
  assert.equal(merged.stagedBooks.a, undefined);
});

test('the same page and timestamp keep the local offset', () => {
  const merged = api.mergeReadingState({
    remoteState: {
      books: {
        a: {
          format: 'pdf',
          locator: pdfLocator(3, 0.1),
          percentage: 0.5,
          updatedAt: 100,
          displayPosition: 'remote',
        },
      },
    },
    localPositions: [
      {
        bookHash: 'a',
        format: 'pdf',
        locator: pdfLocator(3, 0.12),
        percentage: 0.4,
        updatedAt: 100,
        displayPosition: 'local',
      },
    ],
    libraryBooks: library,
    deviceId: 'me',
    activeBookHash: null,
    lastOpenedLocalAt: 0,
  });

  assert.equal(merged.adopted[0].locator.page, 3);
  assert.equal(merged.adopted[0].locator.offsetY, 0.12);
  assert.equal(merged.stagedBooks.a, undefined);
  assert.equal(merged.needsWrite, false);
});

test('a position from another folder is not pushed', () => {
  const merged = api.mergeReadingState({
    remoteState: { books: {} },
    localPositions: [
      {
        bookHash: 'foreign',
        format: 'pdf',
        locator: pdfLocator(2),
        percentage: 0.2,
        updatedAt: 500,
      },
    ],
    libraryBooks: library,
    deviceId: 'me',
    activeBookHash: null,
    lastOpenedLocalAt: 0,
  });

  assert.equal(merged.books.foreign, undefined);
  assert.equal(merged.needsWrite, false);
});

test('a small scroll is not a new position, and a CFI change is', () => {
  const page = { format: 'pdf', locator: pdfLocator(3, 0.1) };
  assert.equal(
    api.positionMeaningfullyChanged(page, { format: 'pdf', locator: pdfLocator(3, 0.11) }),
    false,
  );
  assert.equal(
    api.positionMeaningfullyChanged(page, { format: 'pdf', locator: pdfLocator(4, 0.11) }),
    true,
  );

  const cfi = { format: 'epub', locator: { type: 'cfi', cfi: 'epubcfi(/6/2)' } };
  assert.equal(
    api.positionMeaningfullyChanged(cfi, {
      format: 'epub',
      locator: { type: 'cfi', cfi: 'epubcfi(/6/2)' },
      percentage: 0.9,
    }),
    false,
  );
  assert.equal(
    api.positionMeaningfullyChanged(cfi, {
      format: 'epub',
      locator: { type: 'cfi', cfi: 'epubcfi(/6/4)' },
    }),
    true,
  );
});

test('a verified write must match the staged locator and time', () => {
  const staged = { a: { updatedAt: 5, locator: { page: 2 } } };
  assert.equal(api.writesLanded({ a: { updatedAt: 5, locator: { page: 2 } } }, staged), true);
  assert.equal(api.writesLanded({ a: { updatedAt: 4, locator: { page: 2 } } }, staged), false);
});
