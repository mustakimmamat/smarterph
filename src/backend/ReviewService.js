/**
 * ReviewService.js – review & digital approval workflow.
 *
 * SUBMITTED → UNDER_REVIEW (reviewer opens / starts) → APPROVED | REVISION_REQUIRED
 * Every action appends a row to RPH_REVIEWS (append-only; history is never overwritten).
 * Authorisation: route permission + Scope (teacher must be within reviewer's scope) + no self-review.
 */
var Review = (function () {
  function loadForReview(rphId, ctx) {
    var rec = DB.get('RPH_RECORDS', rphId);
    if (!rec) throw new AppError('RPH tidak dijumpai.', 'NOT_FOUND');
    if (ctx.teacher && rec.teacherId === ctx.teacher.teacherId) throw new AppError('Anda tidak boleh menyemak RPH sendiri.', 'FORBIDDEN');
    if (ctx.perms.indexOf('*') === -1) Scope.assertTeacher(ctx, rec.teacherId);
    return rec;
  }

  function teacherUserId(teacherId) {
    var t = DB.get('TEACHERS', teacherId);
    return t ? t.userId : null;
  }

  function label(rec) {
    var s = DB.get('SUBJECTS', rec.subjectId), c = DB.get('CLASSES', rec.classId);
    return (s ? s.name : '') + ' (' + (c ? c.name : '') + ') ' + Utils.displayDate(rec.date);
  }

  function appendReview(rec, ctx, action, toStatus, comments, signature) {
    return DB.insert('RPH_REVIEWS', { rphId: rec.rphId, teacherId: rec.teacherId, reviewerId: ctx.user.userId, reviewerName: ctx.user.name,
      action: action, fromStatus: rec.status, toStatus: toStatus, comments: comments, signatureFileId: signature || '',
      rphVersionNo: rec.versionNo, createdAt: Utils.now() });
  }

  var api = {
    /** Review queue within scope with filters. */
    queue: function (p, ctx) {
      var scope = Scope.teacherIds(ctx, { includeSelf: true });
      var self = ctx.teacher ? ctx.teacher.teacherId : null;
      var set = Utils.indexBy(scope.map(function (id) { return { id: id }; }), 'id');
      var statuses = p.status ? [p.status] : ['SUBMITTED', 'UNDER_REVIEW'];
      var dir = Utils.indexBy(Users.directory().filter(function (u) { return u.teacherId; }), 'teacherId');
      var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
      var classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
      var rows = DB.all('RPH_RECORDS', function (r) {
        if (!set[r.teacherId] || statuses.indexOf(r.status) === -1) return false;
        if (p.teacherId && r.teacherId !== p.teacherId) return false;
        if (p.subjectId && r.subjectId !== p.subjectId) return false;
        if (p.classId && r.classId !== p.classId) return false;
        var sd = String(r.submittedAt).slice(0, 10);
        if (p.from && sd < p.from) return false;
        if (p.to && sd > p.to) return false;
        if (p.departmentId && (!dir[r.teacherId] || dir[r.teacherId].departmentId !== p.departmentId)) return false;
        return true;
      }).map(function (r) {
        var u = dir[r.teacherId] || {};
        return { rphId: r.rphId, teacherId: r.teacherId, teacherName: u.name || '', departmentName: u.departmentName || '', date: r.date, day: r.day,
          startTime: r.startTime, endTime: r.endTime, subjectName: subjects[r.subjectId] ? subjects[r.subjectId].name : '',
          className: classes[r.classId] ? classes[r.classId].name : '', topic: r.topic, status: r.status, submittedAt: r.submittedAt,
          reviewerName: r.reviewerName, reviewedAt: r.reviewedAt, versionNo: r.versionNo, aiAssisted: r.aiAssisted,
          waitingDays: r.submittedAt ? Utils.diffDays(String(r.submittedAt).slice(0, 10), Utils.today()) : 0, isOwn: r.teacherId === self };
      });
      rows.sort(function (a, b) { return a.submittedAt < b.submittedAt ? -1 : 1; }); // oldest first
      return { rows: rows.slice(0, 1000), total: rows.length, canApprove: Auth.can(ctx, 'review.approve') };
    },

    /** Marks as UNDER_REVIEW (claimed by the reviewer). Idempotent. */
    start: function (p, ctx) {
      var out;
      DB.withLock(function () {
        var rec = loadForReview(p.rphId, ctx);
        if (rec.status === 'UNDER_REVIEW') { out = rec; return; }
        if (rec.status !== 'SUBMITTED') throw new AppError('RPH tidak dalam status untuk disemak.', 'INVALID_STATE');
        appendReview(rec, ctx, 'UNDER_REVIEW', 'UNDER_REVIEW', '', '');
        out = DB.update('RPH_RECORDS', rec.rphId, { status: 'UNDER_REVIEW', reviewerId: ctx.user.userId, reviewerName: ctx.user.name });
      });
      Audit.log(ctx, 'RPH_REVIEW_START', 'RPH_RECORDS', out.rphId, null);
      return { rphId: out.rphId, status: out.status };
    },

    approve: function (p, ctx) {
      var out;
      var useSig = p.useSignature !== false && !!ctx.user.signatureFileId;
      DB.withLock(function () {
        var rec = loadForReview(p.rphId, ctx);
        if (['SUBMITTED', 'UNDER_REVIEW'].indexOf(rec.status) === -1) throw new AppError(rec.status === 'APPROVED' ? 'RPH ini telah diluluskan.' : 'RPH tidak dalam status untuk diluluskan.', 'INVALID_STATE');
        if (p.expectedVersion && Number(p.expectedVersion) !== Number(rec.versionNo)) throw new AppError('RPH telah dikemas kini oleh guru. Sila muat semula sebelum melulus.', 'STALE');
        var comments = Utils.clean(p.comments, 2000);
        appendReview(rec, ctx, 'APPROVED', 'APPROVED', comments, useSig ? ctx.user.signatureFileId : '');
        out = DB.update('RPH_RECORDS', rec.rphId, { status: 'APPROVED', reviewerId: ctx.user.userId, reviewerName: ctx.user.name,
          reviewedAt: Utils.now(), reviewComments: comments, signatureFileId: useSig ? ctx.user.signatureFileId : '' });
      });
      Audit.log(ctx, 'RPH_APPROVE', 'RPH_RECORDS', out.rphId, { versionNo: out.versionNo, signed: useSig });
      Notify.send(teacherUserId(out.teacherId), 'RPH_APPROVED', 'RPH diluluskan', 'RPH ' + label(out) + ' telah diluluskan oleh ' + ctx.user.name + '.' + (out.reviewComments ? ' Ulasan: ' + out.reviewComments.slice(0, 150) : ''), '#/rph/' + out.rphId);
      return { rphId: out.rphId, status: out.status };
    },

    returnForRevision: function (p, ctx) {
      var comments = Utils.clean(p.comments, 2000);
      if (comments.length < 5) throw new AppError('Sila nyatakan ulasan pembetulan (sekurang-kurangnya 5 aksara).', 'VALIDATION');
      var out;
      DB.withLock(function () {
        var rec = loadForReview(p.rphId, ctx);
        if (['SUBMITTED', 'UNDER_REVIEW'].indexOf(rec.status) === -1) throw new AppError('RPH tidak dalam status untuk dipulangkan.', 'INVALID_STATE');
        appendReview(rec, ctx, 'REVISION_REQUIRED', 'REVISION_REQUIRED', comments, '');
        out = DB.update('RPH_RECORDS', rec.rphId, { status: 'REVISION_REQUIRED', reviewerId: ctx.user.userId, reviewerName: ctx.user.name, reviewedAt: Utils.now(), reviewComments: comments });
      });
      Audit.log(ctx, 'RPH_RETURN', 'RPH_RECORDS', out.rphId, { comments: comments });
      Notify.send(teacherUserId(out.teacherId), 'RPH_REVISION', 'RPH perlu pembetulan', 'RPH ' + label(out) + ' dipulangkan oleh ' + ctx.user.name + ': ' + comments.slice(0, 200), '#/rph/' + out.rphId);
      return { rphId: out.rphId, status: out.status };
    },

    /** Comment without changing status. */
    comment: function (p, ctx) {
      var comments = Utils.clean(p.comments, 2000);
      if (!comments) throw new AppError('Ulasan kosong.', 'VALIDATION');
      var rec;
      DB.withLock(function () {
        rec = loadForReview(p.rphId, ctx);
        appendReview(rec, ctx, 'COMMENT', rec.status, comments, '');
      });
      Audit.log(ctx, 'RPH_COMMENT', 'RPH_RECORDS', rec.rphId, null);
      Notify.send(teacherUserId(rec.teacherId), 'RPH_COMMENT', 'Ulasan baharu pada RPH', ctx.user.name + ': ' + comments.slice(0, 200), '#/rph/' + rec.rphId);
      return true;
    },

    /** Approves many RPH (only those within scope and in a reviewable state). */
    bulkApprove: function (p, ctx) {
      var ids = (p.rphIds || []).slice(0, 100);
      var res = { approved: 0, failed: [] };
      ids.forEach(function (id) {
        try { api.approve({ rphId: id, comments: p.comments, useSignature: p.useSignature }, ctx); res.approved++; }
        catch (e) { res.failed.push({ rphId: id, reason: e.message }); }
      });
      return res;
    },

    /**
     * Review history. Reviewers see actions within scope (or their own actions);
     * teachers (rph.own only) see history of their own RPH.
     */
    history: function (p, ctx) {
      var isReviewer = Auth.can(ctx, 'review.history');
      var scope = isReviewer ? Utils.indexBy(Scope.teacherIds(ctx, { includeSelf: true }).map(function (id) { return { id: id }; }), 'id') : {};
      var own = ctx.teacher ? ctx.teacher.teacherId : null;
      var mineOnly = !isReviewer || p.mine;
      var dir = Utils.indexBy(Users.directory().filter(function (u) { return u.teacherId; }), 'teacherId');
      var recs = Utils.indexBy(DB.all('RPH_RECORDS'), 'rphId');
      var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
      var classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
      var rows = DB.all('RPH_REVIEWS', function (v) {
        if (p.rphId && v.rphId !== p.rphId) return false;
        if (mineOnly && v.teacherId !== own) return false;
        if (!mineOnly && !(scope[v.teacherId] || v.reviewerId === ctx.user.userId || ctx.perms.indexOf('*') > -1)) return false;
        if (p.action && v.action !== p.action) return false;
        var d = String(v.createdAt).slice(0, 10);
        if (p.from && d < p.from) return false;
        if (p.to && d > p.to) return false;
        if (p.teacherId && v.teacherId !== p.teacherId) return false;
        return true;
      }).map(function (v) {
        var r = recs[v.rphId] || {};
        v.teacherName = dir[v.teacherId] ? dir[v.teacherId].name : '';
        v.rphDate = r.date; v.topic = r.topic;
        v.subjectName = subjects[r.subjectId] ? subjects[r.subjectId].name : '';
        v.className = classes[r.classId] ? classes[r.classId].name : '';
        delete v.signatureFileId;
        return v;
      });
      rows.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
      return { rows: rows.slice(0, Math.min(Utils.int(p.limit) || 500, 2000)), total: rows.length };
    }
  };
  return api;
})();
