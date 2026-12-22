// sdocs-feedback-diff.js - extract and diff Cloud document comments and form blocks.
// Shared UMD module used by the CLI (sdoc feedback / sdoc cloud wait / sdoc cloud feedback)
// and the server/MCP layer (get_feedback). Zero runtime dependencies.
(function (exports) {
  'use strict';

  var SDocYaml = typeof module !== 'undefined' && module.exports
    ? require('./sdocs-yaml.js')
    : (typeof window !== 'undefined' ? window.SDocYaml : null);
  var SDocFormBlock = typeof module !== 'undefined' && module.exports
    ? require('./sdocs-form-block.js')
    : (typeof window !== 'undefined' ? window.SDocFormBlock : null);
  var SDocsCommentData = typeof module !== 'undefined' && module.exports
    ? require('./sdocs-comment-data.js')
    : (typeof window !== 'undefined' ? window.SDocsCommentData : null);

  function cloneJson(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }

  function deepEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function normalizeComment(comment) {
    if (!comment || typeof comment.id !== 'string') return null;
    var resolved = comment.resolved === true || comment.resolved === 'true';
    var replyList = SDocsCommentData && SDocsCommentData.replies
      ? SDocsCommentData.replies(comment.replies)
      : (Array.isArray(comment.replies) ? comment.replies : []);
    var out = {
      id: comment.id,
      text: typeof comment.text === 'string' ? comment.text : '',
      author: typeof comment.author === 'string' ? comment.author : 'user',
      resolved: resolved,
      replies: replyList,
    };
    if (typeof comment.quote === 'string' && comment.quote) out.quote = comment.quote;
    if (typeof comment.kind === 'string' && comment.kind) out.kind = comment.kind;
    if (typeof comment.updated_at === 'string' && comment.updated_at) out.updated_at = comment.updated_at;
    if (typeof comment.at === 'string' && comment.at) out.at = comment.at;
    return out;
  }

  function extractFeedback(markdown) {
    var source = String(markdown == null ? '' : markdown);
    var parsedMeta = SDocYaml && SDocYaml.parseFrontMatter
      ? SDocYaml.parseFrontMatter(source)
      : { meta: null, body: source };
    var meta = parsedMeta && parsedMeta.meta && typeof parsedMeta.meta === 'object'
      ? parsedMeta.meta
      : {};
    var body = typeof parsedMeta.body === 'string' ? parsedMeta.body : source;

    var rawComments = Array.isArray(meta.comments) ? meta.comments : [];
    var comments = [];
    for (var i = 0; i < rawComments.length; i++) {
      var item = normalizeComment(rawComments[i]);
      if (item) comments.push(item);
    }

    var blocks = SDocFormBlock && SDocFormBlock.findFormBlocks
      ? SDocFormBlock.findFormBlocks(body)
      : [];
    var forms = [];
    for (var j = 0; j < blocks.length; j++) {
      var block = blocks[j];
      if (!block || block.error || !block.parsed) continue;
      var value = block.parsed;
      var answers = value.answers && typeof value.answers === 'object'
        ? cloneJson(value.answers)
        : {};
      var submissions = Array.isArray(value.submissions)
        ? cloneJson(value.submissions)
        : [];
      var fields = Array.isArray(value.fields)
        ? value.fields.map(function (f) {
          return {
            name: f.name,
            type: f.type,
            label: f.label || f.name,
          };
        })
        : [];
      forms.push({
        id: value.id,
        answers: answers,
        submissions: submissions,
        fields: fields,
      });
    }

    return {
      comments: comments,
      forms: forms,
      body: body,
    };
  }

  function hasNonEmptyAnswers(answers) {
    if (!answers || typeof answers !== 'object') return false;
    var keys = Object.keys(answers);
    for (var i = 0; i < keys.length; i++) {
      var val = answers[keys[i]];
      if (Array.isArray(val) ? val.length > 0 : (val !== '' && val !== null && val !== undefined && val !== false)) {
        return true;
      }
    }
    return false;
  }

  function diffFeedback(baseMarkdown, currentMarkdown) {
    var current = extractFeedback(currentMarkdown);
    var openCount = 0;
    for (var i = 0; i < current.comments.length; i++) {
      if (!current.comments[i].resolved) openCount++;
    }

    if (baseMarkdown == null) {
      var openComments = current.comments.filter(function (c) { return !c.resolved; });
      var formStates = current.forms.map(function (form) {
        return {
          id: form.id,
          answers: form.answers,
          changed_fields: Object.keys(form.answers),
          new_submissions: form.submissions,
          submission_count: form.submissions.length,
        };
      });
      var anyFormState = formStates.some(function (f) {
        return f.new_submissions.length > 0 || hasNonEmptyAnswers(f.answers);
      });
      return {
        has_changes: openComments.length > 0 || anyFormState,
        body_changed: false,
        forms: formStates,
        new_comments: openComments,
        updated_comments: [],
        open_comment_count: openCount,
        total_comment_count: current.comments.length,
      };
    }

    var base = extractFeedback(baseMarkdown);
    var baseForms = Object.create(null);
    for (var bf = 0; bf < base.forms.length; bf++) {
      baseForms[base.forms[bf].id] = base.forms[bf];
    }

    var formsOut = current.forms.map(function (form) {
      var prev = baseForms[form.id] || { answers: {}, submissions: [] };
      var changedFields = [];
      var allKeys = Object.create(null);
      Object.keys(prev.answers || {}).forEach(function (k) { allKeys[k] = 1; });
      Object.keys(form.answers || {}).forEach(function (k) { allKeys[k] = 1; });
      Object.keys(allKeys).forEach(function (k) {
        if (!deepEqual(prev.answers ? prev.answers[k] : undefined, form.answers ? form.answers[k] : undefined)) {
          changedFields.push(k);
        }
      });

      var prevSubs = Array.isArray(prev.submissions) ? prev.submissions : [];
      var currSubs = Array.isArray(form.submissions) ? form.submissions : [];
      var newSubs = [];
      if (currSubs.length >= prevSubs.length && deepEqual(currSubs.slice(0, prevSubs.length), prevSubs)) {
        newSubs = currSubs.slice(prevSubs.length);
      } else {
        var seen = Object.create(null);
        prevSubs.forEach(function (s) { seen[JSON.stringify(s)] = true; });
        currSubs.forEach(function (s) {
          if (!seen[JSON.stringify(s)]) newSubs.push(s);
        });
      }

      return {
        id: form.id,
        answers: form.answers,
        changed_fields: changedFields,
        new_submissions: newSubs,
        submission_count: currSubs.length,
      };
    });

    var baseComments = Object.create(null);
    for (var bc = 0; bc < base.comments.length; bc++) {
      baseComments[base.comments[bc].id] = base.comments[bc];
    }
    var newComments = [];
    var updatedComments = [];
    for (var cc = 0; cc < current.comments.length; cc++) {
      var curr = current.comments[cc];
      var old = baseComments[curr.id];
      if (!old) {
        newComments.push(curr);
        continue;
      }
      if (!deepEqual(old, curr)) {
        var oldReplyIds = Object.create(null);
        (old.replies || []).forEach(function (r) { oldReplyIds[r.id] = true; });
        var newReplies = (curr.replies || []).filter(function (r) { return !oldReplyIds[r.id]; });
        var entry = cloneJson(curr);
        if (newReplies.length) entry.new_replies = newReplies;
        updatedComments.push(entry);
      }
    }

    var formsChanged = formsOut.some(function (f) {
      return f.changed_fields.length > 0 || f.new_submissions.length > 0;
    });
    var bodyChanged = base.body !== current.body;

    return {
      has_changes: formsChanged || newComments.length > 0 || updatedComments.length > 0 || bodyChanged,
      body_changed: bodyChanged,
      forms: formsOut,
      new_comments: newComments,
      updated_comments: updatedComments,
      open_comment_count: openCount,
      total_comment_count: current.comments.length,
    };
  }

  exports.extractFeedback = extractFeedback;
  exports.diffFeedback = diffFeedback;
})(typeof module !== 'undefined' && module.exports
  ? module.exports
  : (window.SDocsFeedbackDiff = window.SDocsFeedbackDiff || {}));
