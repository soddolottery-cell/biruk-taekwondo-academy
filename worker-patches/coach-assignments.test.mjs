import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { randomUUID } from 'node:crypto';

const patch = await readFile(new URL('./coach-assignments.js', import.meta.url), 'utf8');

function makeHarness(options = {}) {
  const state = {
    role: options.role || 'ADMIN',
    studentDoc: options.studentDoc || {
      name: 'projects/test/databases/(default)/documents/students/12345',
      updateTime: '2026-12-18T05:00:00.000000Z',
      fields: { studentId: '12345', name: 'Sample Student', currentBelt: 'WHITE', status: 'ACTIVE', coachUid: 'old-coach', coachName: 'Old Coach', trainingGroup: 'Morning' }
    },
    coachDoc: options.coachDoc || {
      name: 'projects/test/databases/(default)/documents/userRoles/coach-1',
      fields: { role: 'COACH', status: 'ACTIVE', email: 'coach@example.test', displayName: 'Test Coach' }
    },
    roleDocs: options.roleDocs || [
      { name: 'projects/test/documents/userRoles/coach-1', fields: { role: 'COACH', status: 'ACTIVE', email: 'coach@example.test', displayName: 'Test Coach' } },
      { name: 'projects/test/documents/userRoles/coach-2', fields: { role: 'COACH', status: 'INACTIVE', email: 'inactive@example.test', displayName: 'Inactive Coach' } },
      { name: 'projects/test/documents/userRoles/staff-1', fields: { role: 'REGISTRATION_OFFICER', status: 'ACTIVE', email: 'staff@example.test' } }
    ],
    studentDocs: options.studentDocs || [
      { name: 'projects/test/documents/students/12345', fields: { studentId: '12345', name: 'Sample Student', currentBelt: 'WHITE', status: 'ACTIVE', coachUid: 'old-coach', trainingGroup: 'Morning', privatePhone: '+251900000000' } }
    ],
    auditDocs: options.auditDocs || [],
    auditWrites: [],
    patchRequest: null,
    fetchStatus: options.fetchStatus ?? 200,
    failAudit: options.failAudit ?? false,
    getCalls: []
  };

  const helpers = {
    requireAuthorized: async () => ({ role: state.role, user: { uid: 'admin-uid' }, accessToken: 'test-access-token' }),
    firestoreListAll: async (_env, _token, collection) => {
      if (collection === 'userRoles') return state.roleDocs;
      if (collection === 'students') return state.studentDocs;
      if (collection === 'studentAssignmentAudit' || collection === 'studentBeltPromotionAudit') return state.auditDocs;
      return [];
    },
    firestoreGet: async (_env, _token, path) => {
      state.getCalls.push(path);
      if (path === 'students/12345') return state.studentDoc;
      if (path === 'userRoles/coach-1') return state.coachDoc;
      return null;
    },
    firestoreCreate: async (_env, _token, collection, id, fields) => {
      if (state.failAudit) throw new Error('Simulated audit write failure');
      state.auditWrites.push({ collection, id, fields });
      return { name: collection + '/' + id };
    },
    firestoreBase: () => 'https://firestore.example/v1',
    firestoreFields: value => value,
    parseFields: value => value || {},
    studentFromDocument: document => ({ ...(document.fields || {}), studentId: document.fields?.studentId || document.name.split('/').pop() }),
    json: (body, status = 200) => ({ status, body }),
    fetch: async (url, init) => {
      state.patchRequest = { url: String(url), init };
      let requestBody = {};
      try { requestBody = JSON.parse(init.body || '{}'); } catch {}
      if (!state.failAudit && state.fetchStatus >= 200 && state.fetchStatus < 300) {
        for (const write of requestBody.writes || []) {
          const name = write.update?.name || '';
          const collection = name.split('/').slice(-2,-1)[0];
          if (collection === 'studentAssignmentAudit' || collection === 'studentBeltPromotionAudit') state.auditWrites.push({collection,id:name.split('/').pop(),fields:write.update.fields||{}});
        }
      }
      const status = state.failAudit ? 500 : state.fetchStatus;
      return {ok:status>=200&&status<300,status,text:async()=>'simulated Firestore commit error'};
    },
    URL,
    crypto: { randomUUID },
    console: { error: () => {} }
  };

  const routeFactory = new Function(...Object.keys(helpers), 'return async function(request, env, path, method) {\n' + patch + '\n};');
  const route = routeFactory(...Object.values(helpers));
  return {
    state,
    call: (path, method, body = {}) => route(
      { json: async () => body },
      { FIREBASE_PROJECT_ID: 'test-project' },
      path,
      method
    )
  };
}

test('assignment directory exposes only active coaches and a limited student projection', async () => {
  const h = makeHarness();
  const result = await h.call('/admin/student-assignments', 'GET');
  assert.equal(result.status, 200);
  assert.equal(result.body.coaches.length, 1);
  assert.equal(result.body.coaches[0].uid, 'coach-1');
  assert.equal(result.body.students.length, 1);
  assert.equal(result.body.students[0].studentId, '12345');
  assert.equal(result.body.students[0].privatePhone, undefined);
});

test('non-admin users cannot read the assignment directory', async () => {
  const h = makeHarness({ role: 'COACH' });
  const result = await h.call('/admin/student-assignments', 'GET');
  assert.equal(result.status, 403);
});

test('admin assignment updates use a Firestore precondition and write an audit record', async () => {
  const h = makeHarness();
  const result = await h.call('/admin/student-assignments/12345', 'PUT', {
    coachUid: 'coach-1',
    trainingGroup: 'Evening'
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(h.state.auditWrites.length, 1);
  assert.equal(h.state.auditWrites[0].collection, 'studentAssignmentAudit');
  assert.equal(h.state.auditWrites[0].fields.previousCoachName, 'Old Coach');
  assert.equal(h.state.auditWrites[0].fields.newCoachName, 'Test Coach');
  assert.equal(h.state.auditWrites[0].fields.newTrainingGroup, 'Evening');

  const savedUrl = new URL(h.state.patchRequest.url);
  assert.ok(savedUrl.pathname.endsWith(':commit'));
  const commitWrites = JSON.parse(h.state.patchRequest.init.body).writes;
  assert.equal(commitWrites.length, 2);
  assert.equal(commitWrites[0].currentDocument.updateTime, h.state.studentDoc.updateTime);
  assert.deepEqual(commitWrites[0].updateMask.fieldPaths.sort(), ['assignmentUpdatedAt','assignmentUpdatedBy','coachEmail','coachName','coachUid','trainingGroup']);
  assert.equal(commitWrites[1].currentDocument.exists, false);
});

test('assignment update rejects malformed student IDs before database access', async () => {
  const h = makeHarness();
  const result = await h.call('/admin/student-assignments/123', 'PUT', { coachUid: 'coach-1' });
  assert.equal(result.status, 400);
  assert.equal(h.state.getCalls.length, 0);
});

test('assignment update rejects inactive coach accounts', async () => {
  const h = makeHarness({
    coachDoc: { name: 'userRoles/coach-1', fields: { role: 'COACH', status: 'INACTIVE' } }
  });
  const result = await h.call('/admin/student-assignments/12345', 'PUT', { coachUid: 'coach-1' });
  assert.equal(result.status, 400);
  assert.equal(h.state.auditWrites.length, 0);
});

test('concurrent student edits return 409 and do not write an audit entry', async () => {
  const h = makeHarness({ fetchStatus: 412 });
  const result = await h.call('/admin/student-assignments/12345', 'PUT', { coachUid: 'coach-1' });
  assert.equal(result.status, 409);
  assert.equal(h.state.auditWrites.length, 0);
});

test('atomic Firestore commit failure prevents assignment and audit from being saved', async () => {
  const h = makeHarness({ failAudit: true });
  const result = await h.call('/admin/student-assignments/12345', 'PUT', { trainingGroup: 'Evening' });
  assert.equal(result.status, 502);
  assert.match(result.body.error, /atomically save student assignment and audit history/);
  assert.equal(h.state.auditWrites.length, 0);
});

test('assignment audit endpoint is admin-only and returns newest 200 records', async () => {
  const auditDocs = Array.from({ length: 205 }, (_, i) => ({
    name: 'studentAssignmentAudit/audit-' + i,
    fields: { changedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), studentId: String(10000 + i) }
  }));
  const h = makeHarness({ auditDocs });
  const result = await h.call('/admin/student-assignment-audit', 'GET');
  assert.equal(result.status, 200);
  assert.equal(result.body.entries.length, 200);
  assert.ok(result.body.entries[0].changedAt > result.body.entries[199].changedAt);

  const denied = makeHarness({ role: 'REGISTRATION_OFFICER', auditDocs });
  assert.equal((await denied.call('/admin/student-assignment-audit', 'GET')).status, 403);
});

test('admin dashboard inline JavaScript parses and assignment audit UI is present', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  try { new Script(scripts[0][1], { filename: 'index.html inline script' }); } catch (error) { console.error('INLINE_JS_PARSE_DIAGNOSTIC', JSON.stringify({ message: error.message, stack: error.stack, properties: Object.getOwnPropertyNames(error).map(key => [key, error[key]]) })); throw error; }
  assert.match(html, /async function saveStudentAssignment\(studentId\)/);
  assert.match(html, /Recent assignment history/);
});


test('staff login inline JavaScript parses and handles unreadable API responses safely', async () => {
  const html = await readFile(new URL('../login.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  new Script(scripts[0][1], { filename: 'login.html inline script' });
  assert.match(scripts[0][1], /async function requestJson\(/);
  assert.match(scripts[0][1], /await response\.text\(\)/);
  assert.match(scripts[0][1], /The sign-in service returned an unreadable response/);
  assert.doesNotMatch(scripts[0][1], /response\.json\(\)/);
  const roleCheck = scripts[0][1].indexOf("API+'/students?limit=1'");
  const tokenSave = scripts[0][1].indexOf("sessionStorage.setItem('bt_admin_token'");
  assert.ok(roleCheck >= 0 && tokenSave > roleCheck, 'the session token must only be stored after the access check succeeds');
});

test('belt promotion accepts only the immediate next belt and records audit history', async () => {
  const h = makeHarness();
  h.state.studentDoc.fields.currentBelt = 'WHITE';
  const result = await h.call('/admin/student-belt-promotions/12345', 'POST', {
    expectedCurrentBelt: 'WHITE',
    nextBelt: 'YELLOW',
    masterCoachApprovalConfirmed: true
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.newBelt, 'YELLOW');
  assert.equal(h.state.auditWrites.length, 1);
  assert.equal(h.state.auditWrites[0].collection, 'studentBeltPromotionAudit');
  assert.equal(h.state.auditWrites[0].fields.previousBelt, 'WHITE');
  assert.equal(h.state.auditWrites[0].fields.newBelt, 'YELLOW');
  assert.equal(h.state.auditWrites[0].fields.masterCoachApprovalConfirmed, true);
  const savedUrl = new URL(h.state.patchRequest.url);
  assert.ok(savedUrl.pathname.endsWith(':commit'));
  const commitWrites = JSON.parse(h.state.patchRequest.init.body).writes;
  assert.equal(commitWrites.length, 2);
  assert.equal(commitWrites[0].currentDocument.updateTime, h.state.studentDoc.updateTime);
  assert.equal(commitWrites[1].currentDocument.exists, false);
});

test('belt promotion is ADMIN-only and requires explicit Master Coach approval', async () => {
  const denied = makeHarness({ role: 'COACH' });
  assert.equal((await denied.call('/admin/student-belt-promotions/12345', 'POST', {
    expectedCurrentBelt: 'WHITE', nextBelt: 'YELLOW', masterCoachApprovalConfirmed: true
  })).status, 403);
  const noApproval = makeHarness();
  const result = await noApproval.call('/admin/student-belt-promotions/12345', 'POST', {
    expectedCurrentBelt: 'WHITE', nextBelt: 'YELLOW', masterCoachApprovalConfirmed: false
  });
  assert.equal(result.status, 400);
  assert.equal(noApproval.state.getCalls.length, 0);
});

test('belt promotion rejects skipped ranks and non-active students', async () => {
  const skipped = makeHarness();
  assert.equal((await skipped.call('/admin/student-belt-promotions/12345', 'POST', {
    expectedCurrentBelt: 'WHITE', nextBelt: 'GREEN', masterCoachApprovalConfirmed: true
  })).status, 400);
  const inactive = makeHarness();
  inactive.state.studentDoc.fields.status = 'INACTIVE';
  assert.equal((await inactive.call('/admin/student-belt-promotions/12345', 'POST', {
    expectedCurrentBelt: 'WHITE', nextBelt: 'YELLOW', masterCoachApprovalConfirmed: true
  })).status, 400);
});

test('belt promotion rejects stale expected rank and concurrent writes without audit entries', async () => {
  const stale = makeHarness();
  stale.state.studentDoc.fields.currentBelt = 'YELLOW';
  assert.equal((await stale.call('/admin/student-belt-promotions/12345', 'POST', {
    expectedCurrentBelt: 'WHITE', nextBelt: 'YELLOW', masterCoachApprovalConfirmed: true
  })).status, 409);
  assert.equal(stale.state.auditWrites.length, 0);

  const conflict = makeHarness({ fetchStatus: 412 });
  assert.equal((await conflict.call('/admin/student-belt-promotions/12345', 'POST', {
    expectedCurrentBelt: 'WHITE', nextBelt: 'YELLOW', masterCoachApprovalConfirmed: true
  })).status, 409);
  assert.equal(conflict.state.auditWrites.length, 0);
});

test('atomic Firestore commit failure prevents belt promotion and audit from being saved', async () => {
  const h = makeHarness({ failAudit: true });
  const result = await h.call('/admin/student-belt-promotions/12345', 'POST', {
    expectedCurrentBelt: 'WHITE', nextBelt: 'YELLOW', masterCoachApprovalConfirmed: true
  });
  assert.equal(result.status, 502);
  assert.match(result.body.error, /atomically save belt promotion and audit history/);
  assert.equal(h.state.auditWrites.length, 0);
});

test('belt promotion audit endpoint is admin-only and returns newest 200 entries', async () => {
  const auditDocs = Array.from({ length: 205 }, (_, i) => ({
    name: 'studentBeltPromotionAudit/promotion-' + i,
    fields: { promotedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), studentId: String(10000 + i) }
  }));
  const h = makeHarness({ auditDocs });
  const result = await h.call('/admin/student-belt-promotion-audit', 'GET');
  assert.equal(result.status, 200);
  assert.equal(result.body.entries.length, 200);
  assert.ok(result.body.entries[0].promotedAt > result.body.entries[199].promotedAt);
  const denied = makeHarness({ role: 'COACH', auditDocs });
  assert.equal((await denied.call('/admin/student-belt-promotion-audit', 'GET')).status, 403);
});


test('Canva-aligned Student Mini App v211 HTML and inline JavaScript are valid', async () => {
  const html = await readFile(new URL('../student-portal-v211.html', import.meta.url), 'utf8');
  const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1]).filter(script => script.trim());
  const appScript = inlineScripts.find(script => script.includes('async function telegramAutoLogin()'));
  assert.ok(appScript, 'student portal inline script must be present');
  new Script(appScript, { filename: 'student-portal-v211.html inline script' });

  for (const marker of [
    'id="telegramContinueBtn"',
    'id="studentCodeAccess"',
    'id="studentCodeToggleBtn"',
    'id="beltTimeline"',
    'id="nextSessionCard"',
    'id="homeShortcutsCard"',
    'data-view="belts"',
    'id="fees"',
    'id="exams"',
    'themeChanged'
  ]) assert.ok(html.includes(marker), 'missing Canva implementation marker: ' + marker);

  for (const route of [
    '/student/auth/telegram',
    '/student/auth/login',
    '/student/auth/register',
    '/student/me',
    '/student/payment-evidence',
    '/student/exams'
  ]) assert.ok(appScript.includes(route), 'existing student workflow must remain: ' + route);

  assert.doesNotMatch(html, /Check in|sample student|ETB 38 400/i);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  assert.deepEqual(duplicates, [], 'student portal must not contain duplicate IDs');
});


test('Student Mini App v212 loads released exam results and available exams whenever Exams opens', async () => {
  const html = await readFile(new URL('../student-portal-v212.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
  const appScript = scripts.find(script => script.includes('async function telegramAutoLogin()'));
  assert.ok(appScript, 'student portal script must be present');
  new Script(appScript, { filename: 'student-portal-v212.html inline script' });

  const tabStart = appScript.indexOf('function tab(show)');
  const tabEnd = appScript.indexOf('function closeDrawer()', tabStart);
  assert.ok(tabStart >= 0 && tabEnd > tabStart, 'tab controller must exist');
  const tabBody = appScript.slice(tabStart, tabEnd);
  assert.match(tabBody, /if\s*\(show\s*===\s*['"]exams['"]\)\s*\{\s*loadStudentExamResults\(\);\s*loadStudentExams\(\)\s*\}/);
  assert.match(appScript, /function renderBeltTimeline[\s\S]*levels\.findIndex\(level\s*=>\s*current\.includes\(level\)\)/);
  assert.ok(html.includes('name="bt-exam-results-load-v212"'));
  assert.ok(html.includes('id="telegramContinueBtn"'));
  assert.ok(html.includes('id="beltTimeline"'));
});


test('Student Mini App v213 applies Telegram theme colors and dark-mode styles', async () => {
  const html = await readFile(new URL('../student-portal-v213.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
  const appScript = scripts.find(script => script.includes('async function telegramAutoLogin()'));
  assert.ok(appScript, 'student portal script must be present');
  new Script(appScript, { filename: 'student-portal-v213.html inline script' });

  for (const token of [
    'p.bg_color', 'p.secondary_bg_color', 'p.section_bg_color',
    'p.text_color', 'p.hint_color', 'p.section_separator_color',
    "wa.colorScheme==='dark'", "root.style.colorScheme",
    "wa.onEvent('themeChanged',syncTelegramChrome)"
  ]) assert.ok(appScript.includes(token), 'Telegram theme integration missing: ' + token);

  assert.ok(html.includes('id="bt-telegram-dark-v213"'));
  assert.match(html, /body\.tg-dark\s*\{[^}]*--bt-page:var\(--tg-theme-bg-color/);
  assert.match(html, /body\.tg-dark input,body\.tg-dark textarea,body\.tg-dark select/);
  assert.ok(html.includes('var(--tg-safe-area-inset-bottom'));
  assert.ok(html.includes('data-view="home"'));
});


test('Student Mini App v214 mobile UX safeguards and navigation accessibility remain valid', async () => {
  const html = await readFile(new URL('../student-portal-v213.html', import.meta.url), 'utf8');
  const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1]).filter(script => script.trim());
  const appScript = inlineScripts.find(script => script.includes('async function telegramAutoLogin()'));
  assert.ok(appScript, 'student portal inline script must be present');
  new Script(appScript, { filename: 'student-portal-v213.html inline script' });

  const styleOpen = [...html.matchAll(/<style\b/gi)].length;
  const styleClose = [...html.matchAll(/<\/style>/gi)].length;
  assert.equal(styleOpen, styleClose, 'every style block must be closed before the next block');

  const uxStyle = html.match(/<style id="bt-student-ux-fix-v214">([\s\S]*?)<\/style>/);
  assert.ok(uxStyle, 'v214 mobile UX stylesheet must be present');
  for (const token of [
    'overflow-x:hidden',
    'env(safe-area-inset-bottom)',
    'focus-visible',
    'min-height:48px',
    '@media(max-width:360px)',
    '@media(prefers-reduced-motion:reduce)'
  ]) assert.ok(uxStyle[1].includes(token), 'missing mobile UX safeguard: ' + token);

  const tabStart = appScript.indexOf('function tab(show)');
  const tabEnd = appScript.indexOf('function closeDrawer()', tabStart);
  assert.ok(tabStart >= 0 && tabEnd > tabStart, 'tab controller must exist');
  const tabBody = appScript.slice(tabStart, tabEnd);
  assert.match(tabBody, /setAttribute\('aria-current','page'\)/);
  assert.match(tabBody, /removeAttribute\('aria-current'\)/);
});


test('Admin workspace shows authenticated staff identity and accessible active navigation', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
  new Script(script, { filename: 'index.html inline script' });
  assert.ok(html.includes('id="staffIdentity"'), 'header must show the signed-in staff identity');
  assert.ok(script.includes("sessionStorage.getItem('bt_admin_email')"), 'identity must come from the authenticated session');
  assert.match(script, /setAttribute\('aria-current','page'\)/);
  assert.match(script, /removeAttribute\('aria-current'\)/);
  assert.ok(html.includes('prefers-reduced-motion:reduce'), 'admin UI must respect reduced-motion preferences');
  assert.ok(html.includes('min-height:48px'), 'mobile navigation must have comfortable touch targets');
  assert.ok(html.includes('focus-visible'), 'keyboard focus must be visible');
});
