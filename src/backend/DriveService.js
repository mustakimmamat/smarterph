/**
 * DriveService.js – Google Drive storage. Files stay private to the script owner and are only
 * served through authorised API calls (as base64), never via public links.
 *
 * Folder layout:  <ROOT>/Timetables, Materials, Signatures, Reports, Backups, Logos
 */
var Files = (function () {
  var FOLDERS = ['Timetables', 'Materials', 'Signatures', 'Reports', 'Backups', 'Logos', 'RPT', 'DSKP'];
  var ALLOWED = {
    image: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    timetable: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/csv', 'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    rpt: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/csv', 'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    material: null // any type except executables (checked by extension)
  };
  var BLOCKED_EXT = /\.(exe|bat|cmd|sh|js|vbs|msi|scr|jar|com|ps1|apk)$/i;

  function props() { return PropertiesService.getScriptProperties(); }

  function rootFolder() {
    var id = props().getProperty(PROP.ROOT_FOLDER_ID);
    if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* recreate */ } }
    var f = DriveApp.createFolder(APP.ROOT_FOLDER_NAME);
    props().setProperty(PROP.ROOT_FOLDER_ID, f.getId());
    return f;
  }

  function folder(name) {
    var key = PROP.FOLDER_PREFIX + name.toUpperCase();
    var id = props().getProperty(key);
    if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* recreate */ } }
    var f = rootFolder().createFolder(name);
    props().setProperty(key, f.getId());
    return f;
  }

  function decode(p, kind) {
    if (!p || !p.base64 || !p.name) throw new AppError('Fail tidak sah.', 'VALIDATION');
    var mime = String(p.mimeType || 'application/octet-stream');
    var name = Utils.clean(p.name, 150).replace(/[\\/:*?"<>|]/g, '_');
    if (BLOCKED_EXT.test(name)) throw new AppError('Jenis fail tidak dibenarkan.', 'VALIDATION');
    if (ALLOWED[kind] && ALLOWED[kind].indexOf(mime) === -1 && !(kind === 'timetable' && /\.(csv|xlsx|xls)$/i.test(name)) && !(kind === 'rpt' && /\.(csv|xlsx|xls|docx)$/i.test(name))) {
      throw new AppError('Jenis fail tidak disokong: ' + mime, 'VALIDATION');
    }
    var bytes = Utilities.base64Decode(String(p.base64).replace(/^data:[^,]+,/, ''));
    if (bytes.length > APP.MAX_UPLOAD_BYTES) throw new AppError('Saiz fail melebihi 10 MB.', 'VALIDATION');
    return Utilities.newBlob(bytes, mime, name);
  }

  var api = {
    ensureFolders: function () { FOLDERS.forEach(folder); return true; },

    /** Saves a base64 upload to a folder. Returns {fileId, name, mimeType, size}. */
    save: function (p, folderName, kind) {
      var blob = decode(p, kind);
      var file = folder(folderName).createFile(blob);
      return { fileId: file.getId(), name: file.getName(), mimeType: blob.getContentType(), size: blob.getBytes().length, blob: blob };
    },

    blob: function (fileId) { return DriveApp.getFileById(fileId).getBlob(); },

    base64: function (fileId) {
      var f = DriveApp.getFileById(fileId);
      var b = f.getBlob();
      return { name: f.getName(), mimeType: b.getContentType(), base64: Utilities.base64Encode(b.getBytes()) };
    },

    dataUri: function (fileId) {
      if (!fileId) return '';
      try {
        var b = DriveApp.getFileById(fileId).getBlob();
        return 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes());
      } catch (e) { return ''; }
    },

    trash: function (fileId) {
      try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) { /* already gone */ }
    },

    folder: folder,

    /** Reviewer signature image (PNG/JPEG, ≤ 1 MB). Stored in Signatures folder. */
    uploadSignature: function (p, ctx) {
      var res = api.save(p, 'Signatures', 'image');
      if (res.size > 1024 * 1024) { api.trash(res.fileId); throw new AppError('Saiz tandatangan maksimum 1 MB.', 'VALIDATION'); }
      var old = ctx.user.signatureFileId;
      DB.withLock(function () { DB.update('USERS', ctx.user.userId, { signatureFileId: res.fileId }); });
      if (old) api.trash(old);
      Audit.log(ctx, 'SIGNATURE_UPLOAD', 'USERS', ctx.user.userId, { fileId: res.fileId });
      return { ok: true, dataUri: api.dataUri(res.fileId) };
    },

    signatureDataUri: function (userId) {
      var u = DB.get('USERS', userId);
      return { dataUri: u && u.signatureFileId ? api.dataUri(u.signatureFileId) : '' };
    },

    uploadLogo: function (p, ctx) {
      var res = api.save(p, 'Logos', 'image');
      if (res.size > 2 * 1024 * 1024) { api.trash(res.fileId); throw new AppError('Saiz logo maksimum 2 MB.', 'VALIDATION'); }
      Admin.saveSettings({ values: { 'school.logoFileId': res.fileId } }, ctx);
      CacheService.getScriptCache().remove('logo_uri');
      return { ok: true, dataUri: api.dataUri(res.fileId) };
    },

    /** School logo as data URI (cached ≤ 90 KB). */
    logoDataUri: function () {
      var cache = CacheService.getScriptCache();
      var c = cache.get('logo_uri');
      if (c) return { dataUri: c };
      var id = Settings.get('school.logoFileId');
      var uri = id ? api.dataUri(id) : '';
      if (uri && uri.length < 90000) cache.put('logo_uri', uri, 3600);
      return { dataUri: uri };
    }
  };
  return api;
})();
