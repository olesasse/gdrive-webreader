/**
 * Google Apps Script Web Reader - Backend (Code.gs)
 *
 * Paste this file into the Apps Script project as Code.gs.
 * The HTML files (index, styles, client-storage, client-drive,
 * client-sync, client-app) are included by doGet. Paste each one
 * under that file name, without the .html suffix in the editor
 * if the editor adds it automatically.
 *
 * Serves the page, mints the user's Drive token, lists and creates
 * library folders, and creates _reader_state.json under a script lock
 * so two browsers cannot each create their own copy.
 */

const STATE_FILE_NAME = '_reader_state.json';

/**
 * Inserts another HTML file into the index template.
 * getContent() parses the file as HTML and turns `<` into `&lt;` outside
 * script and style tags. These files are raw JS and CSS, so that makes
 * `i < n` a syntax error when the page is written. getRawContent() does not.
 * @param {string} filename Apps Script HTML file name, without extension.
 * @return {string}
 */
function include(filename) {
  return HtmlService.createTemplateFromFile(filename).getRawContent();
}

/**
 * Serves the main web application.
 */
function doGet() {
  return HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle('Drive Web Reader')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag(
      'viewport',
      'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no',
    );
}

/**
 * Returns a fresh OAuth2 access token for the current user session.
 * Calling DriveApp first ensures the script requests full Google Drive scope
 * during the one-time authorization prompt.
 */
function getOAuthToken() {
  DriveApp.getRootFolder();
  return ScriptApp.getOAuthToken();
}

/**
 * Lists folders inside a given parent folder (or 'root' by default)
 * to support the in-app Folder Picker UI.
 *
 * @param {string} parentId Optional Drive Folder ID (defaults to root)
 * @return {Object} { currentFolder: {id, name}, folders: Array<{id, name, modifiedTime}> }
 */
function listFolders(parentId) {
  const targetFolder = parentId ? DriveApp.getFolderById(parentId) : DriveApp.getRootFolder();
  const subFolders = targetFolder.getFolders();
  const folders = [];

  while (subFolders.hasNext()) {
    const folder = subFolders.next();
    if (!folder.isTrashed()) {
      folders.push({
        id: folder.getId(),
        name: folder.getName(),
        modifiedTime: folder.getLastUpdated().getTime(),
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name));

  return {
    currentFolder: {
      id: targetFolder.getId(),
      name: targetFolder.getName(),
    },
    folders: folders,
  };
}

/**
 * Creates a new Google Drive folder inside the specified parent folder
 * and initializes an empty _reader_state.json inside it if none exists.
 *
 * @param {string} parentId Optional parent folder ID (defaults to root)
 * @param {string} name Name for the new folder
 * @return {Object} { id, name, stateFileId }
 */
function createLibraryFolder(parentId, name) {
  if (!name || !name.trim()) {
    throw new Error('Folder name cannot be empty.');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const parent = parentId ? DriveApp.getFolderById(parentId) : DriveApp.getRootFolder();
    const newFolder = parent.createFolder(name.trim());
    const stateFile = createStateFileIfMissing_(newFolder.getId());
    return {
      id: newFolder.getId(),
      name: newFolder.getName(),
      stateFileId: stateFile.id,
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Returns the newest _reader_state.json in the folder, creating one
 * when the folder has none. Serialized so two readers share one file.
 *
 * @param {string} folderId Library folder id
 * @return {Object} { id, name, created }
 */
function ensureStateFile(folderId) {
  if (!folderId) {
    throw new Error('Missing library folder id.');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const existing = findNewestStateFile_(folderId);
    if (existing) {
      return { id: existing.getId(), name: existing.getName(), created: false };
    }
    const created = createStateFileIfMissing_(folderId);
    return { id: created.id, name: created.name, created: true };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Reads the Drive file ETag server-side. Browsers often cannot see the
 * ETag header on a cross-origin Drive response, and the client needs it
 * for If-Match so two writers do not overwrite each other.
 *
 * @param {string} fileId
 * @return {Object} { etag }
 */
function readStateEtag(fileId) {
  if (!fileId) {
    throw new Error('Missing state file id.');
  }
  const response = UrlFetchApp.fetch(
    'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?fields=id',
    {
      method: 'get',
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      muteHttpExceptions: true,
    },
  );
  const code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('State file lookup failed: ' + code);
  }
  const headers = response.getHeaders() || {};
  let etag = '';
  Object.keys(headers).forEach((key) => {
    if (String(key).toLowerCase() === 'etag') etag = headers[key];
  });
  return { etag: etag };
}

/**
 * @param {string} folderId
 * @return {GoogleAppsScript.Drive.File|null}
 */
function findNewestStateFile_(folderId) {
  const folder = DriveApp.getFolderById(folderId);
  const files = folder.getFilesByName(STATE_FILE_NAME);
  let newest = null;
  let newestTime = -1;
  while (files.hasNext()) {
    const file = files.next();
    if (file.isTrashed()) continue;
    const updated = file.getLastUpdated().getTime();
    if (!newest || updated >= newestTime) {
      newest = file;
      newestTime = updated;
    }
  }
  return newest;
}

/**
 * Caller must already hold the script lock.
 * @param {string} folderId
 * @return {Object} { id, name }
 */
function createStateFileIfMissing_(folderId) {
  const existing = findNewestStateFile_(folderId);
  if (existing) {
    return { id: existing.getId(), name: existing.getName() };
  }
  const folder = DriveApp.getFolderById(folderId);
  const initialState = JSON.stringify({
    schemaVersion: 1,
    contentRevision: 0,
    updatedAt: Date.now(),
    lastOpenedBookHash: null,
    lastOpenedAt: null,
    books: {},
  });
  const stateFile = folder.createFile(STATE_FILE_NAME, initialState, 'application/json');
  return { id: stateFile.getId(), name: stateFile.getName() };
}
