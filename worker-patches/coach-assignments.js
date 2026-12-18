/*
 * Biruk Taekwondo Academy — Cloudflare Worker coach-assignment route patch
 * Apply inside the Worker fetch handler after path and method are defined,
 * before the existing /admin/user-roles route.
 * Uses existing helpers: requireAuthorized, firestoreListAll, firestoreGet,
 * firestoreCreate, firestoreBase, firestoreFields, parseFields,
 * studentFromDocument, and json.
 * Security: ADMIN only; validates active COACH accounts; applies Firestore
 * update-time preconditions; records changes in studentAssignmentAudit.
 */
      // Admin-only coach and training-group assignments with audit history.
      if (path === '/admin/student-assignments' && method === 'GET') {
        const auth = await requireAuthorized(request, env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can view student assignments'},403);
        const [roleDocs, studentDocs] = await Promise.all([
          firestoreListAll(env, auth.accessToken, 'userRoles'),
          firestoreListAll(env, auth.accessToken, 'students')
        ]);
        const coaches = roleDocs.map(doc => {
          const uid = doc.name.split('/').pop();
          const x = parseFields(doc.fields || {});
          return {uid,email:String(x.email || ''),displayName:String(x.displayName || x.name || ''),role:String(x.role || ''),status:String(x.status || 'ACTIVE')};
        }).filter(x => x.role === 'COACH' && x.status.toUpperCase() === 'ACTIVE')
          .sort((a,b) => a.displayName.localeCompare(b.displayName));
        const students = studentDocs.map(doc => {
          const x = studentFromDocument(doc);
          return {studentId:String(x.studentId || ''),name:String(x.name || ''),currentBelt:String(x.currentBelt || ''),status:String(x.status || ''),coachUid:String(x.coachUid || ''),coachName:String(x.coachName || ''),coachEmail:String(x.coachEmail || ''),trainingGroup:String(x.trainingGroup || '')};
        }).sort((a,b) => a.studentId.localeCompare(b.studentId));
        return json({success:true,coaches,students});
      }
      // Admin-only assignment audit history; newest changes first.
      if (path === '/admin/student-assignment-audit' && method === 'GET') {
        const auth = await requireAuthorized(request, env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can view assignment history'},403);
        const docs = await firestoreListAll(env, auth.accessToken, 'studentAssignmentAudit');
        const entries = docs.map(doc => ({id:doc.name.split('/').pop(),...parseFields(doc.fields || {})}))
          .sort((a,b) => String(b.changedAt || '').localeCompare(String(a.changedAt || '')))
          .slice(0,200);
        return json({success:true,entries});
      }
      const assignmentMatch = path.match(/^\/admin\/student-assignments\/([^/]+)$/);
      if (assignmentMatch && method === 'PUT') {
        const auth = await requireAuthorized(request, env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can assign coaches'},403);
        const studentId = decodeURIComponent(assignmentMatch[1]);
        if (!/^\d{5}$/.test(studentId)) return json({success:false,error:'Student ID must contain exactly five digits'},400);
        let body;
        try { body = await request.json(); } catch { return json({success:false,error:'Invalid JSON request body'},400); }
        if (!body || typeof body !== 'object' || Array.isArray(body) ||
            Object.keys(body).some(k => !['coachUid','trainingGroup'].includes(k)) ||
            !Object.keys(body).length) return json({success:false,error:'Provide only coachUid and/or trainingGroup'},400);
        const hasCoach = Object.prototype.hasOwnProperty.call(body,'coachUid');
        const hasGroup = Object.prototype.hasOwnProperty.call(body,'trainingGroup');
        const coachUid = String(body.coachUid ?? '').trim();
        const trainingGroup = String(body.trainingGroup ?? '').trim();
        if (coachUid.length > 128 || trainingGroup.length > 80) return json({success:false,error:'Coach or group value is too long'},400);
        const studentDoc = await firestoreGet(env,auth.accessToken,'students/'+encodeURIComponent(studentId));
        if (!studentDoc) return json({success:false,error:'Student not found'},404);
        const previous = studentFromDocument(studentDoc);
        let coach = null;
        if (hasCoach && coachUid) {
          const coachDoc = await firestoreGet(env,auth.accessToken,'userRoles/'+encodeURIComponent(coachUid));
          if (!coachDoc) return json({success:false,error:'Selected coach account was not found'},404);
          const c = parseFields(coachDoc.fields || {});
          if (String(c.role || '') !== 'COACH' || String(c.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') return json({success:false,error:'Selected account is not an active coach'},400);
          coach = {email:String(c.email || ''),displayName:String(c.displayName || c.name || '')};
        }
        const next = {
          coachUid: hasCoach ? coachUid : String(previous.coachUid || ''),
          coachName: hasCoach ? (coach ? coach.displayName : '') : String(previous.coachName || ''),
          coachEmail: hasCoach ? (coach ? coach.email : '') : String(previous.coachEmail || ''),
          trainingGroup: hasGroup ? trainingGroup : String(previous.trainingGroup || ''),
          assignmentUpdatedAt: new Date().toISOString(),
          assignmentUpdatedBy: auth.user.uid
        };
        const url = new URL(firestoreBase(env)+'/students/'+encodeURIComponent(studentId));
        for (const key of Object.keys(next)) url.searchParams.append('updateMask.fieldPaths',key);
        if (studentDoc.updateTime) url.searchParams.set('currentDocument.updateTime',studentDoc.updateTime);
        else url.searchParams.set('currentDocument.exists','true');
        const saved = await fetch(url.toString(),{method:'PATCH',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(next)})});
        if (saved.status === 409 || saved.status === 412) return json({success:false,error:'This student record changed while you were editing. Refresh and try again.'},409);
        if (!saved.ok) return json({success:false,error:'Could not save student assignment'},502);
        try {
          await firestoreCreate(env,auth.accessToken,'studentAssignmentAudit',crypto.randomUUID(),{
            studentId,studentName:String(previous.name || ''),
            previousCoachUid:String(previous.coachUid || ''),previousCoachName:String(previous.coachName || ''),
            newCoachUid:next.coachUid,newCoachName:next.coachName,
            previousTrainingGroup:String(previous.trainingGroup || ''),newTrainingGroup:next.trainingGroup,
            changedBy:auth.user.uid,changedAt:next.assignmentUpdatedAt
          });
        } catch (e) {
          console.error('Student assignment audit write failed',e);
          return json({success:false,error:'Assignment saved but audit confirmation failed. Contact support before making further changes.'},502);
        }
        return json({success:true,message:'Student assignment saved and audit recorded.',studentId,...next});
      }

