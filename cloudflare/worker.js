const VERSION = "1.10.0"
const STUDENT_START = 10000;
const ALLOWED_ROLES = ["ADMIN", "COACH", "REGISTRATION_OFFICER", "STUDENT_ADMIN"];

// CORS-enabled JSON response
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept"
    }
  });
}

function base64url(bytes) {
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function encodeJson(value) {
  return base64url(
    new TextEncoder().encode(JSON.stringify(value))
  );
}

function decodeFirestoreValue(value) {
  if (!value) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.booleanValue !== undefined) return value.booleanValue;
  if (value.timestampValue !== undefined) return value.timestampValue;
  if (value.mapValue !== undefined) return value.mapValue.fields || {};
  return null;
}

function firestoreFields(data) {
  const fields = {};

  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "string") {
      fields[key] = { stringValue: value };
    } else if (typeof value === "number") {
      fields[key] = { integerValue: String(value) };
    } else if (typeof value === "boolean") {
      fields[key] = { booleanValue: value };
    } else if (value === null) {
      fields[key] = { nullValue: null };
    }
  }

  return fields;
}

function parseFields(fields = {}) {
  const result = {};

  for (const [key, value] of Object.entries(fields)) {
    result[key] = decodeFirestoreValue(value);
  }

  return result;
}

function firestoreBase(env) {
  return `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
}
function firestoreDocumentName(env, path) {
  return `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`;
}
async function getGoogleAccessToken(env) {
  const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const header = encodeJson({alg:"RS256",typ:"JWT",kid:serviceAccount.private_key_id});
  const claims = encodeJson({iss:serviceAccount.client_email,scope:"https://www.googleapis.com/auth/datastore",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600});
  const unsignedToken = header+"."+claims;
  const pem = serviceAccount.private_key.replace(/-----BEGIN PRIVATE KEY-----/g,"").replace(/-----END PRIVATE KEY-----/g,"").replace(/\s/g,"");
  const keyBytes = Uint8Array.from(atob(pem),c=>c.charCodeAt(0));
  const privateKey = await crypto.subtle.importKey("pkcs8",keyBytes.buffer,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",privateKey,new TextEncoder().encode(unsignedToken));
  const assertion = unsignedToken+"."+base64url(new Uint8Array(signature));
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(),12000);
  try {
    const response = await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion}),signal:controller.signal});
    const result = await response.json();
    if(!response.ok||!result.access_token) throw new Error("Google service authentication failed");
    return result.access_token;
  } catch(error) {
    if(error?.name==="AbortError") throw new Error("Google service authentication timed out. Please retry.");
    throw error;
  } finally { clearTimeout(timeout); }
}
// Firestore student listing
async function firestoreListStudents(
  env,
  accessToken,
  pageSize = 20,
  pageToken = ""
) {
  let url =
    `${firestoreBase(env)}/students?pageSize=${pageSize}`;

  if (pageToken) {
    url += `&pageToken=${encodeURIComponent(pageToken)}`;
  }

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`
    }
  });

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(
      "Failed to retrieve students: " +
      errorText.slice(0, 300)
    );
  }

  return response.json();
}

function studentFromDocument(document) {
  const student = parseFields(document.fields || {});
  const documentId = document.name.split("/").pop();

  return {
    ...student,
    studentId: student.studentId || documentId
  };
}

// GET student directory
async function handleGetStudents(request, env, auth) {
  const url = new URL(request.url);

  let limit = Number(url.searchParams.get("limit") || 20);

  if (!Number.isInteger(limit) || limit < 1) {
    limit = 20;
  }

  if (limit > 100) {
    limit = 100;
  }

  const search = (
    url.searchParams.get("search") || ""
  ).trim().toLowerCase();

  const status = (
    url.searchParams.get("status") || ""
  ).trim().toUpperCase();

  if (
    status &&
    !["ACTIVE", "INACTIVE"].includes(status)
  ) {
    return json({
      success: false,
      error: "Status must be ACTIVE or INACTIVE"
    }, 400);
  }

  const pageToken =
    url.searchParams.get("pageToken") || "";

  const result = await firestoreListStudents(
    env,
    auth.accessToken,
    limit,
    pageToken
  );

  const documents = result.documents || [];

  let students = documents.map(document => {
    const student = studentFromDocument(document);
    return {...student, status:String(student.status || "ACTIVE").trim().toUpperCase()};
  });

  if (status) {
    students = students.filter(
      student => student.status === status
    );
  }

  if (search) {
    students = students.filter(student => {
      const name = String(student.name || "").toLowerCase();
      const id = String(student.studentId || "").toLowerCase();

      return name.includes(search) || id.includes(search);
    });
  }

  return json({
    success: true,
    count: students.length,
    students,
    nextPageToken: result.nextPageToken || null
  });
}

// GET individual student
async function handleGetStudent(env, auth, studentId) {
  const document = await firestoreGet(
    env,
    auth.accessToken,
    `students/${encodeURIComponent(studentId)}`
  );

  if (!document) {
    return json({
      success: false,
      error: "Student not found"
    }, 404);
  }

  return json({
    success: true,
    student: studentFromDocument(document)
  });
}

// PATCH student information
async function handleUpdateStudent(
  request,
  env,
  auth,
  studentId
) {
  if (!/^\d{5}$/.test(studentId)) {
    return json({
      success: false,
      error: "Student ID must contain exactly five digits"
    }, 400);
  }

  const existingDocument = await firestoreGet(
    env,
    auth.accessToken,
    `students/${encodeURIComponent(studentId)}`
  );

  if (!existingDocument) {
    return json({
      success: false,
      error: "Student not found"
    }, 404);
  }

  let body;

  try {
    body = await request.json();
  } catch {
    return json({
      success: false,
      error: "Invalid JSON request body"
    }, 400);
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return json({
      success: false,
      error: "Invalid request body"
    }, 400);
  }

  const editableFields = [
    "name",
    "phone",
    "dateOfBirth",
    "gender",
    "emergencyContact",
    "emergencyPhone",
    "notes",
    "currentBelt",
    "status"
  ];

  const requestedFields = Object.keys(body);

  if (requestedFields.length === 0) {
    return json({
      success: false,
      error: "Provide at least one field to update"
    }, 400);
  }

  const invalidFields = requestedFields.filter(
    field => !editableFields.includes(field)
  );

  if (invalidFields.length > 0) {
    return json({
      success: false,
      error: "Fields cannot be updated: " +
        invalidFields.join(", ")
    }, 400);
  }

  if (auth.role === "STUDENT_ADMIN" && requestedFields.some(field => ["currentBelt", "status"].includes(field))) {
    return json({success:false,error:"Student Admin cannot change belt rank or student status"},403);
  }

  if (
    auth.role === "REGISTRATION_OFFICER" &&
    requestedFields.some(
      field => ["currentBelt", "status"].includes(field)
    )
  ) {
    return json({
      success: false,
      error: "Registration officers cannot change belt or student status"
    }, 403);
  }

  const updates = {};

  for (const field of requestedFields) {
    if (typeof body[field] !== "string") {
      return json({
        success: false,
        error: `${field} must be text`
      }, 400);
    }

    updates[field] = body[field].trim();
  }

  if (
    updates.name !== undefined &&
    (updates.name.length < 2 || updates.name.length > 100)
  ) {
    return json({
      success: false,
      error: "Student name must be 2-100 characters"
    }, 400);
  }

  if (
    updates.phone !== undefined &&
    (updates.phone.length < 7 || updates.phone.length > 20)
  ) {
    return json({
      success: false,
      error: "Please enter a valid phone number"
    }, 400);
  }

  if (
    updates.dateOfBirth !== undefined &&
    updates.dateOfBirth !== "" &&
    !/^\d{4}-\d{2}-\d{2}$/.test(updates.dateOfBirth)
  ) {
    return json({
      success: false,
      error: "Date of birth must be YYYY-MM-DD"
    }, 400);
  }

  if (updates.gender !== undefined) updates.gender = normalizeGender(updates.gender);

  if (
    updates.gender !== undefined &&
    updates.gender !== "" &&
    !["MALE", "FEMALE", "OTHER"].includes(updates.gender)
  ) {
    return json({
      success: false,
      error: "Invalid gender value"
    }, 400);
  }

  if (
    updates.status !== undefined &&
    !["ACTIVE", "INACTIVE"].includes(updates.status)
  ) {
    return json({
      success: false,
      error: "Status must be ACTIVE or INACTIVE"
    }, 400);
  }

  if (
    updates.currentBelt !== undefined &&
    ![
      "WHITE",
      "YELLOW",
      "GREEN",
      "BLUE",
      "RED",
      "BLACK"
    ].includes(updates.currentBelt.toUpperCase())
  ) {
    return json({
      success: false,
      error: "Invalid belt value"
    }, 400);
  }

  if (updates.currentBelt !== undefined) {
    updates.currentBelt = updates.currentBelt.toUpperCase();
  }
  if (updates.currentBelt !== undefined) {
    const oldStudent = studentFromDocument(existingDocument);
    const oldBelt = String(oldStudent.currentBelt || 'WHITE').toUpperCase();
    const beltOrder = ['WHITE','YELLOW','GREEN','BLUE','RED','BLACK'];
    const newBelt = updates.currentBelt;
    if (oldBelt !== newBelt) {
      updates.beltRank = newBelt;
      const nextIndex = beltOrder.indexOf(newBelt) + 1;
      updates.nextBelt = nextIndex > 0 && nextIndex < beltOrder.length ? beltOrder[nextIndex] : 'DAN / BLACK BELT';
      updates.beltPromotedAt = new Date().toISOString();
      updates.beltPromotedBy = auth.user.uid;
      updates.beltPromotionCount = Number(oldStudent.beltPromotionCount || 0) + 1;
    }
  }

  for (const field of [
    "emergencyContact",
    "emergencyPhone",
    "notes"
  ]) {
    if (
      updates[field] !== undefined &&
      updates[field].length > 500
    ) {
      return json({
        success: false,
        error: `${field} cannot exceed 500 characters`
      }, 400);
    }
  }

  const now = new Date().toISOString();

  updates.updatedAt = now;
  updates.updatedBy = auth.user.uid;

  const updateFields = Object.keys(updates);

  const updateUrl = new URL(
    `${firestoreBase(env)}/students/${encodeURIComponent(studentId)}`
  );

  for (const field of updateFields) {
    updateUrl.searchParams.append(
      "updateMask.fieldPaths",
      field
    );
  }

  const response = await fetch(updateUrl.toString(), {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      fields: firestoreFields(updates)
    })
  });

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(
      "Student update failed: " + errorText.slice(0, 300)
    );
  }

  const updatedDocument = await response.json();
  if (updates.currentBelt && updates.beltPromotedAt) {
    try {
      const updatedStudent = studentFromDocument(updatedDocument);
      const previousStudent = studentFromDocument(existingDocument);
      await firestoreCreate(env, auth.accessToken, "beltPromotions", studentId + "_" + Date.now(), {studentId,studentName:String(updatedStudent.name||""),previousBelt:String(previousStudent.currentBelt||"WHITE").toUpperCase(),newBelt:updates.currentBelt,promotedAt:updates.beltPromotedAt,promotedBy:auth.user.uid});
    } catch (auditError) { console.error("Belt promotion audit record could not be saved", auditError); }
  }
  return json({success:true,message:"Student updated successfully",student:studentFromDocument(updatedDocument)});
}

// Firebase authentication
async function verifyFirebaseToken(idToken, env) {
  if (!idToken) {
    throw new Error("Authentication token required");
  }

  const response = await fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" +
      encodeURIComponent(env.FIREBASE_WEB_API_KEY),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ idToken })
    }
  );

  const result = await response.json();

  if (
    !response.ok ||
    !result.users ||
    result.users.length === 0
  ) {
    throw new Error("Invalid or expired login token");
  }

  const user = result.users[0];

  if (user.disabled) {
    throw new Error("Account disabled");
  }

  return {
    uid: user.localId,
    email: user.email || "",
    displayName: user.displayName || ""
  };
}

function getBearerToken(request) {
  const authorization =
    request.headers.get("Authorization") || "";

  if (!authorization.startsWith("Bearer ")) {
    return null;
  }

  return authorization.substring(7).trim();
}

// Firestore read
// Firestore read with a bounded network timeout
async function firestoreGet(env, accessToken, path) {
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(),12000);
  try {
    const response = await fetch(firestoreBase(env)+"/"+path,{headers:{Authorization:"Bearer "+accessToken},signal:controller.signal});
    if(response.status===404) return null;
    if(!response.ok) throw new Error("Firestore read failed");
    return await response.json();
  } catch(error) {
    if(error?.name==="AbortError") throw new Error("Academy database request timed out. Please retry.");
    throw error;
  } finally { clearTimeout(timeout); }
}
// Role authorization
async function requireAuthorized(request, env) {
  const idToken = getBearerToken(request);

  const user = await verifyFirebaseToken(idToken, env);

  const accessToken = await getGoogleAccessToken(env);

  const roleDocument = await firestoreGet(
    env,
    accessToken,
    `userRoles/${encodeURIComponent(user.uid)}`
  );

  if (!roleDocument) {
    throw new Error("User has no assigned academy role");
  }

  const roleData = parseFields(roleDocument.fields);

  if (roleData.status !== "ACTIVE") {
    throw new Error("Account is not active");
  }

  if (!ALLOWED_ROLES.includes(roleData.role)) {
    throw new Error("Insufficient permissions");
  }

  // Student Admin is intentionally restricted to student-directory and student-profile operations.
  if (roleData.role === "STUDENT_ADMIN") {
    const path = new URL(request.url).pathname;
    const allowed = path === "/students" ||
      (path.startsWith("/students/") && ["GET", "PATCH"].includes(request.method));
    if (!allowed) throw new Error("Student Admin access is limited to student management");
  }

  return {
    user,
    role: roleData.role,
    accessToken
  };
}

function normalizeGender(value) {
  const raw = String(value || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw === 'M' || raw === 'MALE') return 'MALE';
  if (raw === 'F' || raw === 'FEMALE') return 'FEMALE';
  if (['OTHER','NON-BINARY','NON_BINARY'].includes(raw)) return 'OTHER';
  return raw;
}

// Student input validation
function validateStudentInput(body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    throw new Error("Invalid student information");
  }

  const name = String(body.name || "").trim();
  const phone = String(body.phone || "").trim();
  const dateOfBirth = String(body.dateOfBirth || "").trim();
  const gender = normalizeGender(body.gender);

  if (name.length < 2 || name.length > 100) {
    throw new Error("Student name must be 2-100 characters");
  }

  if (phone.length < 7 || phone.length > 20) {
    throw new Error("Please enter a valid phone number");
  }

  if (
    dateOfBirth &&
    !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)
  ) {
    throw new Error("Date of birth must be YYYY-MM-DD");
  }

  if (
    gender &&
    !["MALE", "FEMALE", "OTHER"].includes(gender)
  ) {
    throw new Error("Invalid gender value");
  }

  return {
    name,
    phone,
    dateOfBirth,
    gender,
    emergencyContact: String(body.emergencyContact || "").trim(),
    emergencyPhone: String(body.emergencyPhone || "").trim(),
    notes: String(body.notes || "").trim()
  };
}


// Find the highest existing numeric student ID to prevent collisions if the counter is missing or behind.
async function firestoreHighestStudentId(env, accessToken) {
  let token = "";
  let highest = STUDENT_START - 1;
  for (let page = 0; page < 100; page++) {
    const result = await firestoreListStudents(env, accessToken, 100, token);
    for (const doc of (result.documents || [])) {
      const fields = parseFields(doc.fields || {});
      const id = Number(fields.studentId || doc.name.split("/").pop());
      if (Number.isInteger(id) && id > highest && id <= 99999) highest = id;
    }
    token = result.nextPageToken || "";
    if (!token) return highest;
  }
  throw new Error("Student directory is too large to safely allocate an ID");
}

// Register student and allocate unique ID
async function registerStudent(env, accessToken, user, student, options = {}) {
 const counterPath = "counters/studentId";

const counterDocumentName =
    firestoreDocumentName(env, counterPath);

  for (let attempt = 0; attempt < 5; attempt++) {
    const counterDocument = await firestoreGet(
      env,
      accessToken,
      counterPath
    );

    let currentValue = await firestoreHighestStudentId(env, accessToken);
    let precondition;

    if (counterDocument) {
      const fields = parseFields(counterDocument.fields);

      const storedCounter = Number(fields.value);

      if (!Number.isInteger(storedCounter) || storedCounter < 0) {
        throw new Error("Student ID counter is corrupted");
      }

      currentValue = Math.max(currentValue, storedCounter);

      precondition = {
        updateTime: counterDocument.updateTime
      };
    } else {
      precondition = {
        exists: false
      };
    }

    const nextValue = currentValue + 1;

    if (nextValue > 99999) {
      throw new Error("Five-digit student IDs exhausted");
    }

    const studentId = String(nextValue).padStart(5, "0");
    const now = new Date().toISOString();

    const studentDocument = {
      name: student.name,
      phone: student.phone,
      dateOfBirth: student.dateOfBirth,
      gender: student.gender,
      emergencyContact: student.emergencyContact,
      emergencyPhone: student.emergencyPhone,
      notes: student.notes,
      studentId,
      status: options.status || "ACTIVE",
      currentBelt: options.currentBelt || "WHITE",
      registrationDate: now,
      createdAt: now,
      createdBy: user.uid,
      createdByEmail: user.email,
      telegramLinked: false
    };

   const writes = [
  {
    update: {
      name: counterDocumentName,
      fields: firestoreFields({
        value: nextValue,
        updatedAt: now
      })
    },
    currentDocument: precondition
  },
  {
    update: {
      name: firestoreDocumentName(
        env,
        `students/${studentId}`
      ),
      fields: firestoreFields(studentDocument)
    },
    currentDocument: {
      exists: false
    }
  }
];
    const commitResponse = await fetch(
      `${firestoreBase(env)}:commit`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ writes })
      }
    );

    if (commitResponse.ok) {
      return {
        studentId,
        student: studentDocument
      };
    }

    if (
      commitResponse.status === 409 ||
      commitResponse.status === 412
    ) {
      continue;
    }

    const errorText = await commitResponse.text();

    throw new Error(
      "Student registration database error: " +
      errorText.slice(0, 300)
    );
  }

  throw new Error(
    "Could not allocate student ID. Please try again."
  );
}
// ========================================
// MEMBERSHIP FEE SETTINGS
// ========================================

function getNextEthiopianMonth() {
  const current = getEthiopianDate();

  let year = current.year;
  let month = current.month + 1;

  if (month > 13) {
    month = 1;
    year++;
  }

  return { year, month };
}

// View current fee settings
async function handleGetFeeSettings(env, auth) {
  const document = await firestoreGet(
    env,
    auth.accessToken,
    "feeSettings/current"
  );

  const settings = document
    ? parseFields(document.fields)
    : {};

  return json({
    success: true,
    settings: {
      monthlyFeeETB: Number(
        settings.currentMonthlyFeeETB ?? 200
      ),
      currency: "ETB",
      calendar: "ETHIOPIAN",
      billingDay: 25,
      pendingMonthlyFeeETB:
        settings.pendingMonthlyFeeETB ?? null,
      pendingEffectiveYear:
        settings.pendingEffectiveYear ?? null,
      pendingEffectiveMonth:
        settings.pendingEffectiveMonth ?? null
    }
  });
}

// Administrator schedules a fee change
async function handleScheduleFeeChange(
  request,
  env,
  auth
) {
  if (auth.role !== "ADMIN") {
    return json({
      success: false,
      error: "Only administrators can change the monthly fee"
    }, 403);
  }

  let body;

  try {
    body = await request.json();
  } catch {
    return json({
      success: false,
      error: "Invalid JSON request body"
    }, 400);
  }
// Cancel a pending fee change
if (body.cancelPendingChange === true) {
  const settingsPath = "feeSettings/current";

  const existingDocument = await firestoreGet(
    env,
    auth.accessToken,
    settingsPath
  );

  if (!existingDocument) {
    return json({
      success: false,
      error: "Fee settings not found"
    }, 404);
  }

  const existingSettings = parseFields(
    existingDocument.fields
  );

  if (existingSettings.pendingMonthlyFeeETB == null) {
    return json({
      success: false,
      error: "No pending fee change to cancel"
    }, 400);
  }

  const now = new Date().toISOString();
  const historyId = crypto.randomUUID();

  const updates = {
    pendingMonthlyFeeETB: null,
    pendingEffectiveYear: null,
    pendingEffectiveMonth: null,
    updatedAt: now,
    updatedBy: auth.user.uid
  };

  const writes = [
    {
      update: {
        name: firestoreDocumentName(env, settingsPath),
        fields: firestoreFields(updates)
      },
      updateMask: {
        fieldPaths: Object.keys(updates)
      },
      currentDocument: {
        updateTime: existingDocument.updateTime
      }
    },
    {
      update: {
        name: firestoreDocumentName(
          env,
          `feeRateHistory/${historyId}`
        ),
        fields: firestoreFields({
          action: "CANCELLED",
          cancelledFeeETB:
            existingSettings.pendingMonthlyFeeETB,
          cancelledAt: now,
          cancelledBy: auth.user.uid,
          cancelledByEmail: auth.user.email
        })
      },
      currentDocument: { exists: false }
    }
  ];

  const response = await fetch(
    `${firestoreBase(env)}:commit`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ writes })
    }
  );

  if (!response.ok) {
    throw new Error("Could not cancel pending fee change");
  }

  return json({
    success: true,
    message: "Pending fee change cancelled",
    currentMonthlyFeeETB:
      existingSettings.currentMonthlyFeeETB ?? 200,
    pendingMonthlyFeeETB: null
  });
}
  const newFee = Number(body.monthlyFeeETB);

  if (
    !Number.isInteger(newFee) ||
    newFee < 1 ||
    newFee > 100000
  ) {
    return json({
      success: false,
      error: "Monthly fee must be a whole number between 1 and 100000 ETB"
    }, 400);
  }

  const nextMonth = getNextEthiopianMonth();
  const now = new Date().toISOString();

  const settingsPath = "feeSettings/current";

  const existingDocument = await firestoreGet(
    env,
    auth.accessToken,
    settingsPath
  );

  const existingSettings = existingDocument
    ? parseFields(existingDocument.fields)
    : {};

  const currentFee = Number(
    existingSettings.currentMonthlyFeeETB ?? 200
  );

  const settingsData = {
    currentMonthlyFeeETB: currentFee,
    currency: "ETB",
    calendar: "ETHIOPIAN",
    billingDay: 25,
    pendingMonthlyFeeETB: newFee,
    pendingEffectiveYear: nextMonth.year,
    pendingEffectiveMonth: nextMonth.month,
    updatedAt: now,
    updatedBy: auth.user.uid
  };

  const historyId = crypto.randomUUID();

  const historyData = {
    previousMonthlyFeeETB:
      existingSettings.pendingMonthlyFeeETB ??
      currentFee,
    newMonthlyFeeETB: newFee,
    effectiveYear: nextMonth.year,
    effectiveMonth: nextMonth.month,
    changedAt: now,
    changedBy: auth.user.uid,
    changedByEmail: auth.user.email
  };

  const settingsWrite = {
    update: {
      name: firestoreDocumentName(
        env,
        settingsPath
      ),
      fields: firestoreFields(settingsData)
    },
    updateMask: {
      fieldPaths: Object.keys(settingsData)
    },
    currentDocument: existingDocument
      ? { updateTime: existingDocument.updateTime }
      : { exists: false }
  };

  const historyWrite = {
    update: {
      name: firestoreDocumentName(
        env,
        `feeRateHistory/${historyId}`
      ),
      fields: firestoreFields(historyData)
    },
    currentDocument: {
      exists: false
    }
  };

  const response = await fetch(
    `${firestoreBase(env)}:commit`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        writes: [settingsWrite, historyWrite]
      })
    }
  );

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(
      "Fee settings update failed: " +
      errorText.slice(0, 300)
    );
  }

  return json({
    success: true,
    message: "New monthly fee scheduled successfully",
    currentMonthlyFeeETB: currentFee,
    pendingMonthlyFeeETB: newFee,
    effectiveYear: nextMonth.year,
    effectiveMonth: nextMonth.month,
    calendar: "ETHIOPIAN"
  });
}

function decodeBase64url(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}
async function studentPasswordHash(password, saltText) {
  const salt = saltText ? decodeBase64url(saltText) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name:'PBKDF2', salt, iterations:100000, hash:'SHA-256'}, key, 256);
  return {salt:base64url(salt), hash:base64url(new Uint8Array(bits))};
}
function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function issueStudentToken(env, studentId) {
  if (!env.STUDENT_AUTH_SECRET || env.STUDENT_AUTH_SECRET.length < 32) throw new Error('Student authentication secret is not configured securely');
  const payload = base64url(new TextEncoder().encode(JSON.stringify({sub:studentId, role:'STUDENT', exp:Math.floor(Date.now()/1000)+604800})));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STUDENT_AUTH_SECRET), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return payload + '.' + base64url(new Uint8Array(sig));
}
async function verifyStudentToken(request, env) {
  const token = getBearerToken(request);
  if (!token || !token.includes('.') || !env.STUDENT_AUTH_SECRET) throw new Error('Student authentication required');
  const parts = token.split('.');
  if (parts.length !== 2) throw new Error('Student authentication required');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STUDENT_AUTH_SECRET), {name:'HMAC',hash:'SHA-256'}, false, ['verify']);
  const valid = await crypto.subtle.verify('HMAC', key, decodeBase64url(parts[1]), new TextEncoder().encode(parts[0]));
  if (!valid) throw new Error('Invalid student session');
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(decodeBase64url(parts[0]))); } catch { throw new Error('Invalid student session'); }
  if (payload.role !== 'STUDENT' || !/^\d{5}$/.test(String(payload.sub)) || payload.exp < Math.floor(Date.now()/1000)) throw new Error('Student session expired');
  return {studentId:String(payload.sub)};
}
async function firestoreCreate(env, accessToken, collection, id, data) {
  const url = firestoreBase(env) + '/' + collection + '?documentId=' + encodeURIComponent(id);
  const response = await fetch(url, {method:'POST', headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'}, body:JSON.stringify({fields:firestoreFields(data)})});
  if (!response.ok) throw new Error('Could not save record: ' + (await response.text()).slice(0,200));
  return response.json();
}
async function handleStudentApplication(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({success:false,error:'Invalid JSON request body'},400); }
  let student;
  try { student = validateStudentInput(body); } catch (e) { return json({success:false,error:e.message},400); }
  const password = String(body.password || '');
  if (password.length < 5 || password.length > 8) return json({success:false,error:'Password must be 5-8 characters'},400);
  if (student.notes.length > 500 || student.emergencyContact.length > 100 || student.emergencyPhone.length > 20) return json({success:false,error:'One or more fields are too long'},400);
  const accessToken = await getGoogleAccessToken(env);
  const applications = await fetch(firestoreBase(env)+'/studentApplications?pageSize=100', {headers:{Authorization:'Bearer '+accessToken}});
  if (!applications.ok) throw new Error('Could not check existing applications');
  const existing = await applications.json();
  const duplicate = (existing.documents || []).some(d => {
    const x = parseFields(d.fields || {});
    return x.phone === student.phone && ['PENDING','APPROVED'].includes(x.status);
  });
  if (duplicate) return json({success:false,error:'An application with this phone number already exists'},409);
  const credentials = await studentPasswordHash(password);
  const applicationId = crypto.randomUUID();
  const now = new Date().toISOString();
  await firestoreCreate(env, accessToken, 'studentApplications', applicationId, {...student,passwordHash:credentials.hash,passwordSalt:credentials.salt,status:'PENDING',submittedAt:now,createdAt:now});
  return json({success:true,message:'Application submitted. Your student ID will be assigned after administrator approval.',applicationId,status:'PENDING'},201);
}
async function handleAdminApplications(env, auth) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can review student applications'},403);
  const response = await fetch(firestoreBase(env)+'/studentApplications?pageSize=100', {headers:{Authorization:'Bearer '+auth.accessToken}});
  if (!response.ok) throw new Error('Could not retrieve student applications');
  const result = await response.json();
  const applications = (result.documents || []).map(d => {
    const x = parseFields(d.fields || {});
    return {applicationId:d.name.split('/').pop(),name:x.name,phone:x.phone,dateOfBirth:x.dateOfBirth,gender:x.gender,emergencyContact:x.emergencyContact,emergencyPhone:x.emergencyPhone,notes:x.notes,status:x.status,submittedAt:x.submittedAt,studentId:x.studentId || null};
  });
  return json({success:true,count:applications.length,applications});
}
async function approveStudentApplication(env, auth, applicationId) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can approve applications'},403);
  const appPath = 'studentApplications/' + applicationId;
  for (let attempt=0; attempt<5; attempt++) {
    const appDoc = await firestoreGet(env, auth.accessToken, appPath);
    if (!appDoc) return json({success:false,error:'Application not found'},404);
    const app = parseFields(appDoc.fields || {});
    if (app.status !== 'PENDING') return json({success:false,error:'Application is not pending'},409);
    const counterPath = 'counters/studentId';
    const counterDoc = await firestoreGet(env, auth.accessToken, counterPath);
    let current = await firestoreHighestStudentId(env, auth.accessToken);
    const counterPrecondition = counterDoc ? {updateTime:counterDoc.updateTime} : {exists:false};
    if (counterDoc) {
      const value = Number(parseFields(counterDoc.fields).value);
      if (!Number.isInteger(value) || value < 0) throw new Error('Student ID counter is corrupted');
      current = Math.max(current,value);
    }
    const next = current + 1;
    if (next > 99999) throw new Error('Five-digit student IDs exhausted');
    const studentId = String(next).padStart(5,'0');
    const now = new Date().toISOString();
    const student = {name:app.name,phone:app.phone,dateOfBirth:app.dateOfBirth || '',gender:normalizeGender(app.gender),emergencyContact:app.emergencyContact || '',emergencyPhone:app.emergencyPhone || '',notes:app.notes || '',studentId,status:'ACTIVE',currentBelt:'WHITE',registrationDate:now,createdAt:now,createdBy:auth.user.uid,createdByEmail:auth.user.email,telegramLinked:!!app.telegramChatId};
    const appUpdates = {status:'APPROVED',studentId,approvedAt:now,approvedBy:auth.user.uid};
    const writes = [
      {update:{name:firestoreDocumentName(env,counterPath),fields:firestoreFields({value:next,updatedAt:now})},currentDocument:counterPrecondition},
      {update:{name:firestoreDocumentName(env,'students/'+studentId),fields:firestoreFields(student)},currentDocument:{exists:false}},
      {update:{name:firestoreDocumentName(env,appPath),fields:firestoreFields(appUpdates)},updateMask:{fieldPaths:Object.keys(appUpdates)},currentDocument:{updateTime:appDoc.updateTime}}
    ];
    if(app.passwordHash&&app.passwordSalt)writes.push({update:{name:firestoreDocumentName(env,'studentCredentials/'+studentId),fields:firestoreFields({passwordHash:app.passwordHash,passwordSalt:app.passwordSalt,createdAt:now})},currentDocument:{exists:false}});
    if(app.telegramChatId)writes.push({update:{name:firestoreDocumentName(env,'telegramLinks/'+String(app.telegramChatId)),fields:firestoreFields({studentId,linkedAt:now,telegramUsername:String(app.telegramUsername||''),telegramUserId:String(app.telegramUserId||''),linkMethod:'REGISTRATION_APPROVAL'})},currentDocument:{exists:false}});
    const response = await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({writes})});
    if (response.ok) return json({success:true,message:'Application approved',studentId,student});
    if (response.status===409 || response.status===412) continue;
    throw new Error('Approval database error: '+(await response.text()).slice(0,250));
  }
  return json({success:false,error:'Could not safely allocate a student ID. Please retry.'},409);
}
async function rejectStudentApplication(request, env, auth, applicationId) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can reject applications'},403);
  const doc = await firestoreGet(env,auth.accessToken,'studentApplications/'+applicationId);
  if (!doc) return json({success:false,error:'Application not found'},404);
  const app = parseFields(doc.fields || {});
  if (app.status !== 'PENDING') return json({success:false,error:'Application is not pending'},409);
  let body = {};
  try { body = await request.json(); } catch {}
  const now = new Date().toISOString();
  const updates = {status:'REJECTED',rejectedAt:now,rejectedBy:auth.user.uid,rejectionReason:String(body.reason || '').slice(0,300)};
  const url = new URL(firestoreBase(env)+'/studentApplications/'+encodeURIComponent(applicationId));
  for (const field of Object.keys(updates)) url.searchParams.append('updateMask.fieldPaths',field);
  const response = await fetch(url.toString(),{method:'PATCH',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(updates),currentDocument:{updateTime:doc.updateTime}})});
  if (!response.ok) throw new Error('Could not reject application');
  return json({success:true,message:'Application rejected'});
}
async function createStudentActivationCode(env,auth,studentId){if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can issue activation codes'},403);if(!/^\d{5}$/.test(studentId))return json({success:false,error:'Invalid student ID'},400);const studentDoc=await firestoreGet(env,auth.accessToken,'students/'+studentId);if(!studentDoc)return json({success:false,error:'Student not found'},404);const student=studentFromDocument(studentDoc);if(student.status!=='ACTIVE')return json({success:false,error:'Only active students can be activated'},409);const credential=await firestoreGet(env,auth.accessToken,'studentCredentials/'+studentId);if(credential)return json({success:false,error:'This student already has login credentials. Use the password reset process instead.'},409);const bytes=crypto.getRandomValues(new Uint8Array(18));const code=base64url(bytes).toUpperCase();const codeHash=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))));const now=new Date().toISOString(),expiresAt=Date.now()+15*60*1000;const existing=await firestoreGet(env,auth.accessToken,'studentActivations/'+studentId);const fields=firestoreFields({codeHash,expiresAt,used:false,createdAt:now,createdBy:auth.user.uid,attempts:0});let response;if(existing){const u=new URL(firestoreBase(env)+'/studentActivations/'+encodeURIComponent(studentId));for(const f of Object.keys(parseFields(existing.fields||{})))u.searchParams.append('updateMask.fieldPaths',f);for(const f of ['codeHash','expiresAt','used','createdAt','createdBy','attempts'])u.searchParams.append('updateMask.fieldPaths',f);response=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({fields,currentDocument:{updateTime:existing.updateTime}})});}else{response=await fetch(firestoreBase(env)+'/studentActivations?documentId='+encodeURIComponent(studentId),{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({fields})});}if(!response.ok)throw new Error('Could not issue activation code');return json({success:true,studentId,studentName:student.name,activationCode:code,expiresInMinutes:15,message:'Give this code directly to the student. It is shown only once.'},201)}
async function handleStudentLogin(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({success:false,error:'Invalid JSON request body'},400); }
  const studentId = String(body.studentId || '').trim();
  const usesPin = body.pin !== undefined && body.pin !== null;
  const password = String(usesPin ? body.pin : (body.password || ''));
  if (!/^\d{5}$/.test(studentId) || (usesPin ? !/^\d{4,8}$/.test(password) : !password)) return json({success:false,error:usesPin ? 'Enter a five-digit Student ID and 4–8 digit PIN' : 'Invalid student ID or password'},401);
  const accessToken = await getGoogleAccessToken(env);
  const [credentialDoc, studentDoc] = await Promise.all([firestoreGet(env,accessToken,'studentCredentials/'+studentId),firestoreGet(env,accessToken,'students/'+studentId)]);
  if (!credentialDoc || !studentDoc) return json({success:false,error:'Invalid student ID or password'},401);
  const credential = parseFields(credentialDoc.fields || {});
  const student = studentFromDocument(studentDoc);
  if (student.status !== 'ACTIVE') return json({success:false,error:'Student account is not active'},403);
  const calculated = await studentPasswordHash(password,credential.passwordSalt);
  if (!constantTimeEqual(calculated.hash,credential.passwordHash)) return json({success:false,error:'Invalid student ID or password'},401);
  const token = await issueStudentToken(env,studentId);
  return json({success:true,token,tokenType:'Bearer',expiresIn:604800,student:{studentId,name:student.name,phone:student.phone,currentBelt:student.currentBelt,status:student.status}});
}

function normalizeStudentPhone(value) {
  let digits=String(value||'').replace(/\D/g,'');
  if(digits.startsWith('251') && digits.length===12) digits='0'+digits.slice(3);
  if(digits.length===9 && digits.startsWith('9')) digits='0'+digits;
  return digits;
}
async function handleStudentPinRegister(request, env) {
  let body;
  try { body=await request.json(); } catch { return json({success:false,error:'Invalid request'},400); }
  const studentId=String(body.studentId||'').trim();
  const phone=normalizeStudentPhone(body.phone);
  const pin=String(body.pin||'');
  const confirmPin=String(body.confirmPin||'');
  if(!/^\d{5}$/.test(studentId)||phone.length<10||phone.length>13||!/^\d{4,8}$/.test(pin)||pin!==confirmPin) {
    return json({success:false,error:'Enter your five-digit Student ID, registered phone number, and matching 4–8 digit PINs.'},400);
  }
  const accessToken=await getGoogleAccessToken(env);
  const [studentDoc,credentialDoc]=await Promise.all([
    firestoreGet(env,accessToken,'students/'+studentId),
    firestoreGet(env,accessToken,'studentCredentials/'+studentId)
  ]);
  if(!studentDoc) return json({success:false,error:'Student ID or registered phone number does not match academy records.'},401);
  const student=studentFromDocument(studentDoc);
  if(String(student.status||'ACTIVE').toUpperCase()!=='ACTIVE') return json({success:false,error:'Only active students can create a portal PIN. Contact academy staff.'},403);
  if(normalizeStudentPhone(student.phone)!==phone) return json({success:false,error:'Student ID or registered phone number does not match academy records.'},401);
  if(credentialDoc) return json({success:false,error:'A login PIN is already registered. Please log in or contact academy staff to reset it.'},409);
  const hashed=await studentPasswordHash(pin);
  const now=new Date().toISOString();
  const response=await fetch(firestoreBase(env)+':commit',{
    method:'POST',
    headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
    body:JSON.stringify({writes:[{
      update:{name:firestoreDocumentName(env,'studentCredentials/'+studentId),fields:firestoreFields({passwordHash:hashed.hash,passwordSalt:hashed.salt,createdAt:now,createdVia:'SELF_SERVICE_NO_OTP'})},
      currentDocument:{exists:false}
    }]})
  });
  if(!response.ok) {
    if(response.status===409||response.status===412) return json({success:false,error:'A PIN may already have been created. Try logging in.'},409);
    throw new Error('Could not securely save your PIN');
  }
  const token=await issueStudentToken(env,studentId);
  return json({success:true,message:'PIN created successfully',token,tokenType:'Bearer',expiresIn:604800,student:{studentId,name:student.name,currentBelt:student.currentBelt,status:student.status}});
}

async function handleStudentActivate(request, env) {
 let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid JSON request body'},400)}
 const studentId=String(body.studentId||'').trim(),code=String(body.activationCode||'').trim().toUpperCase(),pin=String(body.pin||'');
 if(!/^\d{5}$/.test(studentId)||code.length<16||code.length>80||!/^\d{4,8}$/.test(pin))return json({success:false,error:'Enter Student ID, one-time activation code, and a 4–8 digit PIN'},400);
 const token=await getGoogleAccessToken(env);
 const [ad,sd,cd]=await Promise.all([firestoreGet(env,token,'studentActivations/'+studentId),firestoreGet(env,token,'students/'+studentId),firestoreGet(env,token,'studentCredentials/'+studentId)]);
 if(!ad||!sd||cd)return json({success:false,error:'Activation code is invalid, expired, or already used. Contact academy staff.'},409);
 const a=parseFields(ad.fields||{}),student=studentFromDocument(sd),digest=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))));
 if(student.status!=='ACTIVE'||a.used===true||Number(a.expiresAt||0)<=Date.now()||!constantTimeEqual(digest,String(a.codeHash||'')))return json({success:false,error:'Activation code is invalid, expired, or already used.'},401);
 const ph=await studentPasswordHash(pin),now=new Date().toISOString();
 const writes=[{update:{name:firestoreDocumentName(env,'studentActivations/'+studentId),fields:firestoreFields({used:true,usedAt:now,usedVia:'STUDENT_PORTAL'})},updateMask:{fieldPaths:['used','usedAt','usedVia']},currentDocument:{updateTime:ad.updateTime}},{update:{name:firestoreDocumentName(env,'studentCredentials/'+studentId),fields:firestoreFields({passwordHash:ph.hash,passwordSalt:ph.salt,createdAt:now,createdVia:'STUDENT_PORTAL'})},currentDocument:{exists:false}}];
 const cr=await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({writes})});if(!cr.ok)return json({success:false,error:'Could not activate account. Ask staff for a new code.'},409);
 const session=await issueStudentToken(env,studentId);return json({success:true,token:session,tokenType:'Bearer',expiresIn:604800,student:{studentId,name:student.name,currentBelt:student.currentBelt,status:student.status}});
}
async function handleStudentExamResults(env,session){
 const token=await getGoogleAccessToken(env),docs=await firestoreListAll(env,token,'examResults');
 const results=docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(x=>String(x.studentId||'')===session.studentId&&x.published===true).map(x=>({examName:x.examName||x.title||'Taekwondo examination',examDate:x.examDate||x.date||'',score:x.score??null,maxScore:x.maxScore??null,grade:x.grade||'',result:x.result||'',belt:x.belt||'',comments:x.comments||''}));
 results.sort((a,b)=>String(b.examDate).localeCompare(String(a.examDate)));return json({success:true,results});
}
const STUDENT_PORTAL_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\"><meta name=\"theme-color\" content=\"#101b35\"><title>Biruk Taekwondo Academy Student Portal</title><style>:root{color-scheme:light;--navy:#142b46;--gold:#c49a42;--ink:#1d2939;--muted:#667085;--line:#e5e9ef;--surface:#fff}*{box-sizing:border-box}body{margin:0;background:#f6f7f9;color:var(--ink);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}header{padding:16px max(16px,calc((100% - 960px)/2));background:#fff;border-bottom:1px solid var(--line)}header small{color:var(--gold);font-weight:750;letter-spacing:1px;font-size:11px}h1{font-size:21px;line-height:1.25;margin:5px 0;color:var(--navy)}header p,.muted{color:var(--muted);font-size:13px;margin:4px 0}.wrap{max-width:960px;margin:0 auto;padding:14px 14px 36px}.tabs{display:flex;gap:5px;overflow-x:auto;padding:8px 0 12px;background:#f6f7f9;position:sticky;top:0;z-index:3}.tabs button{white-space:nowrap;flex:0 0 auto;border:1px solid var(--line);border-radius:7px;padding:9px 12px;background:#fff;color:#475467;font-size:13px;font-weight:600}.tabs button.active,.primary{background:var(--navy)!important;color:#fff!important;border-color:var(--navy)!important;box-shadow:none!important}.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:14px;margin:9px 0;box-shadow:none}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.stat{font-size:25px;color:var(--navy);font-weight:750;letter-spacing:-.5px}.item{border-top:1px solid var(--line);padding:12px 0}.item:first-child{border-top:0}.actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:8px}button{cursor:pointer;border:1px solid #d7dde5;border-radius:7px;padding:9px 12px;font:600 13px system-ui;background:#f8f9fb;color:#344054}.danger{background:#fff1f0;color:#a52822;border-color:#f4c7c3}input,textarea,select{display:block;width:100%;min-height:40px;padding:9px 11px;border-radius:7px;border:1px solid #d0d5dd;background:#fff;color:#1d2939;margin:5px 0 10px;font:14px system-ui}input:focus,textarea:focus,select:focus{outline:2px solid #c49a4230;border-color:var(--gold)}textarea{resize:vertical}label{display:block;font-size:12px;font-weight:650;color:#475467;margin-top:5px}.hidden{display:none!important}.notice{background:#fff;border:1px solid var(--line);border-left:3px solid var(--gold);border-radius:7px;padding:11px 12px;margin:9px 0}.error{color:#b42318}.ok{color:#067647}.panel{min-width:0}.panel h2{font-size:16px;color:var(--navy);margin:12px 0}.panel>button{margin:3px 5px 8px 0}@media(min-width:650px){.grid{grid-template-columns:repeat(4,minmax(0,1fr))}.wrap{padding-top:18px}.card{padding:16px}}.nav{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.nav button{min-height:46px;margin:0}.back-button{width:auto;min-width:88px;min-height:42px;margin:0 0 12px;background:#fff;color:var(--navy);border:1px solid var(--line);text-align:left;padding:9px 14px}:root{color-scheme:light;--navy:#173454;--navy2:#24496f;--gold:#c49a45;--ink:#243449;--muted:#718096;--line:#e3eaf2;--page:#f2f6fb;--surface:#fff;--soft:#f7f9fc}html{background:var(--page)}body{background:linear-gradient(180deg,#edf3fa 0,#f6f8fb 230px,var(--page) 100%);color:var(--ink);font-family:system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;-webkit-font-smoothing:antialiased}.brand,header{background:linear-gradient(135deg,#173454,#24496f);color:#fff;border-color:#c49a45}.brand{border-radius:16px;padding:21px 19px;box-shadow:0 8px 24px #17345418}.brand h1,header h1{color:#fff}.brand p,header p{color:#d7e2ed}.logo{border-color:#d9b86f;color:#f1d28d;background:#ffffff12;border-radius:12px}.card{background:#fff;border:1px solid var(--line);border-radius:13px;box-shadow:0 3px 12px #1d35570a;padding:16px}.card h2,.panel h2{color:var(--navy);font-weight:800}.muted,.small{color:var(--muted)}button{min-height:45px;border-radius:9px;font-weight:700;box-shadow:0 2px 8px #17345410}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #c49a4566;outline-offset:2px}button:disabled{opacity:.55}.secondary,.back-button{background:#fff;color:var(--navy);border:1px solid #d6e0eb;box-shadow:none}.back-button{min-width:104px;text-align:left}.nav button{background:#fff;color:var(--navy);border:1px solid var(--line);text-align:left;min-height:52px}.nav button:active,.nav button:focus-visible{border-color:var(--gold)}.tabs button.active,.primary{background:var(--navy)!important;color:#fff!important;border-color:var(--navy)!important;box-shadow:0 3px 9px #17345418!important}.stat{color:var(--navy);font-size:26px;font-weight:800;letter-spacing:-.5px}.grid{gap:9px}.actions{gap:9px}.row,.item{border-color:#edf1f6;padding-top:12px;padding-bottom:12px}input,textarea,select{min-height:45px;border:1px solid #d5deea;border-radius:9px;padding:11px 12px;background:#fff;color:var(--ink)}input:focus,textarea:focus,select:focus{outline:3px solid #c49a4526;border-color:var(--gold)}.field,label{color:#42556c;font-weight:700}.notice{border-radius:10px;padding:12px 14px;background:#fff;border-color:var(--line)}.notice.ok{background:#f0fbf5;border-color:#b7e1ce;color:#176b4b}.notice.error{background:#fff5f4;border-color:#f3c9c5;color:#a52e2e}.danger{background:#fff5f4;color:#a52e2e;border-color:#f1c9c6}.card .card{background:var(--soft);border-color:#e9eef5;box-shadow:none}@media(max-width:480px){.wrap{padding-left:13px;padding-right:13px}.brand{padding:18px}.card{padding:14px}.nav,.grid,.actions{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;overflow:visible}.tabs button{white-space:normal;min-width:0;min-height:46px}}@media(min-width:650px){.wrap{padding-top:22px}.grid{grid-template-columns:repeat(4,minmax(0,1fr))}}</style><style>.home-fee{border-top:3px solid var(--gold)}.home-fee-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.home-fee h2{margin:3px 0 8px}.eyebrow{font-size:10px;letter-spacing:1.2px;font-weight:800;color:var(--gold)}.status-pill{display:inline-flex;align-items:center;border-radius:999px;padding:6px 11px;background:#eef2f6;color:var(--navy);font-size:12px;font-weight:800;white-space:nowrap}.status-pill.paid{background:#e8f5ed;color:#167044}.status-pill.pending{background:#fff4dc;color:#8a5a00}.status-pill.due{background:#fff0ef;color:#b42318}.home-fee-period{font-weight:750;color:var(--navy);margin-top:6px}.home-fee-due{font-size:13px;color:var(--muted);margin:5px 0 12px}.home-fee button{width:100%}.home-refresh{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:9px}.home-refresh button{width:auto;min-width:94px;min-height:38px;margin:0}.nav button{min-height:50px}.item{overflow-wrap:anywhere}.row strong{text-align:right;overflow-wrap:anywhere}button:disabled{opacity:.55;cursor:not-allowed}@media(min-width:650px){.home-fee{padding:20px}.home-refresh{margin-top:12px}}.profile-photo-panel{display:flex;align-items:center;gap:15px;padding:14px;background:var(--soft);border:1px solid var(--line);border-radius:14px;margin:8px 0 18px}.profile-avatar{width:100px;height:100px;border-radius:50%;object-fit:cover;border:3px solid #fff;box-shadow:0 0 0 2px var(--gold)}.profile-avatar-fallback{display:grid;place-items:center;background:linear-gradient(135deg,var(--navy),var(--navy2));color:#f2d58e;font-weight:850}.profile-photo-copy{min-width:0;flex:1}.profile-photo-copy input{font-size:12px;min-height:38px}.profile-photo-copy button{width:100%;margin:0}.profile-section-title{font-size:14px;color:var(--navy);margin:16px 0 5px}.home-fee-days{font-size:12px;font-weight:750;color:var(--navy);margin:0 0 12px}@media(max-width:380px){.profile-photo-panel{align-items:flex-start;gap:10px}.profile-avatar{width:76px;height:76px}}.portal-shell{display:grid;grid-template-columns:245px minmax(0,1fr);gap:16px;margin-top:14px}.side-nav{position:sticky;top:12px;background:#fff;border:1px solid var(--line);border-radius:14px;padding:12px}.side-nav button{display:block;width:100%;text-align:left;background:transparent;border:0;box-shadow:none;color:#42556c;margin:3px 0;padding:12px}.side-nav button.active{background:#edf3fa;color:var(--navy);border-left:3px solid var(--gold)}.portal-main{min-width:0}.mobile-topbar{display:none}.drawer-backdrop{display:none}@media(max-width:760px){.portal-shell{display:block}.mobile-topbar{display:flex;align-items:center;justify-content:space-between;margin:12px 0;background:#fff;padding:9px;border:1px solid var(--line);border-radius:10px}.side-nav{position:fixed;z-index:30;top:0;bottom:0;left:0;width:min(280px,84vw);border-radius:0 15px 15px 0;transform:translateX(-110%);transition:transform .2s;overflow:auto;box-shadow:10px 0 30px #142b4630}.side-nav.open{transform:translateX(0)}.drawer-backdrop.show{display:block;position:fixed;inset:0;background:#142b4670;z-index:29}}</style><style>:root{--navy:#142b46;--gold:#c49a42;--ink:#1d2939;--muted:#667085;--line:#e5e9ef;--surface:#fff;--page:#f5f7fa;--radius:14px;--shadow:0 3px 14px rgba(20,43,70,.055)}\nbody{background:var(--page);color:var(--ink);font-size:14px;line-height:1.48;-webkit-font-smoothing:antialiased}\n.wrap{max-width:1000px;padding:16px 16px 36px}\n.brand{display:flex;align-items:center;gap:12px;text-align:left;padding:13px 16px;border:1px solid var(--line);border-left:3px solid var(--gold);border-radius:var(--radius);box-shadow:var(--shadow)}\n.logo{flex:0 0 40px;width:40px;height:40px;margin:0;border-radius:12px;background:#f5f0e4;color:var(--navy);font-size:14px}\n.brand h1{font-size:15px;letter-spacing:.35px;margin:0}.brand p{font-size:12px;margin:2px 0 0}\n.card{border:1px solid var(--line);border-radius:var(--radius);padding:15px;margin-top:12px;box-shadow:var(--shadow)}\n.card h2{font-size:15px;letter-spacing:-.15px;margin:0 0 10px}.field{font-size:12px;color:#475467;margin:12px 0 5px}\ninput,textarea,select{min-height:42px;border-radius:9px;border-color:#d7dee8;font-size:14px}\nbutton{min-height:42px;border-radius:9px;font-size:13px;font-weight:650;transition:background .16s,border-color .16s,transform .16s}\nbutton:active{transform:scale(.985)}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid rgba(196,154,66,.3);outline-offset:2px}\n.secondary{background:#fff;color:var(--navy);border-color:#d7dee8}\n.side-nav{border-radius:15px;padding:10px;box-shadow:var(--shadow)}\n.side-nav button{min-height:42px;border-radius:9px;padding:10px 12px;font-size:13px}\n.side-nav button.active{background:#f1f4f8;border-left:3px solid var(--gold)}\n.portal-main .card{margin-top:10px}.profile-avatar{box-shadow:0 0 0 2px var(--gold),0 4px 12px rgba(20,43,70,.12)}\n@media(max-width:760px){.wrap{padding:10px 12px 26px}.brand{padding:11px 13px}.mobile-topbar{border-radius:12px;box-shadow:var(--shadow)}.side-nav{padding:12px}.card{padding:13px;margin-top:10px}.portal-shell{margin-top:10px}}\n@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}</style><style id=\"biruk-premium-login\">:root{--navy:#142b46;--navy2:#24496f;--gold:#c49a42;--ink:#243449;--muted:#718096;--line:#e3eaf2}body{background:radial-gradient(ellipse at 50% -18%,#dfeaf6 0,transparent 55%),#f4f6fa!important}.wrap{max-width:760px!important;padding:22px 16px 42px!important}.brand{position:relative;display:flex!important;align-items:center!important;gap:13px!important;padding:15px 17px!important;background:linear-gradient(120deg,#112b45,#244b70)!important;border:1px solid #284c70!important;border-top:3px solid var(--gold)!important;border-radius:17px!important;box-shadow:0 12px 28px rgba(20,43,70,.14)!important}.brand .logo{flex:0 0 48px!important;width:48px!important;height:48px!important;display:grid!important;place-items:center!important;background:#ffffff12!important;border:1px solid #d8b76d!important;border-radius:14px!important;color:#f4d58f!important;font-size:16px!important;font-weight:900!important;letter-spacing:-1px!important}.brand-copy{min-width:0;flex:1}.brand-copy small{display:block;color:#e5c77e!important;font-size:9px!important;letter-spacing:1.3px!important;font-weight:850!important}.brand-copy h1{margin:3px 0!important;color:#fff!important;font-size:16px!important;letter-spacing:.25px!important}.brand-copy p{margin:2px 0 0!important;color:#d4e0eb!important;font-size:11px!important}.brand-seal{flex:0 0 42px;width:42px;height:42px;display:grid;place-items:center;border:1px solid #ffffff28;border-radius:13px;background:#ffffff0c;font-size:20px}.portal-welcome{margin:15px 0 12px;padding:19px 20px 17px;border:1px solid #d9e3ed;border-left:3px solid var(--gold);border-radius:15px;background:linear-gradient(135deg,#fff 0%,#f9fbfd 100%);box-shadow:0 5px 18px rgba(20,43,70,.045)}.portal-welcome-kicker,.auth-kicker{font-size:9px;font-weight:850;letter-spacing:1.35px;color:#a17a32}.portal-welcome h2{margin:6px 0!important;color:var(--navy)!important;font-size:21px!important;line-height:1.2;letter-spacing:-.45px}.portal-welcome p{max-width:560px;margin:0;color:#68798c;font-size:12px;line-height:1.65}.portal-features{display:flex;flex-wrap:wrap;gap:7px;margin-top:13px}.portal-features span{padding:6px 9px;border:1px solid #e5ebf2;border-radius:999px;background:#fff;color:#43566c;font-size:10px;font-weight:700}.portal-auth-card{margin-top:12px!important;padding:21px!important;border:1px solid #e1e8f0!important;border-radius:16px!important;background:#fff!important;box-shadow:0 8px 26px rgba(20,43,70,.07)!important}.portal-auth-card h2{margin:5px 0!important;color:var(--navy)!important;font-size:19px!important;letter-spacing:-.35px}.auth-subtitle{margin:0 0 15px;color:#728196;font-size:12px}.portal-auth-card .field{margin:13px 0 5px;font-size:11px;color:#41556b}.portal-auth-card input{min-height:48px!important;background:#fbfcfe!important;border:1px solid #d8e1eb!important;border-radius:10px!important;font-size:14px!important}.portal-auth-card input:focus{background:#fff!important;border-color:var(--gold)!important;box-shadow:0 0 0 3px rgba(196,154,66,.12)!important;outline:none!important}#loginBtn,#activateBtn{width:100%;min-height:48px!important;margin-top:9px;border:1px solid var(--navy)!important;border-radius:10px!important;background:linear-gradient(120deg,#142b46,#24496f)!important;color:#fff!important;font-size:13px!important;font-weight:800!important;box-shadow:0 5px 12px rgba(20,43,70,.15)!important}#loginError,#activateError{min-height:18px;margin:8px 0 0;font-size:11px}.auth-divider{display:flex;align-items:center;gap:10px;margin:17px 0 11px;color:#9aa6b5;font-size:9px;font-weight:800;letter-spacing:1px}.auth-divider:before,.auth-divider:after{content:\"\";height:1px;flex:1;background:#edf0f4}#activateShow,#backBtn{width:100%;min-height:44px!important;background:#fff!important;border:1px solid #d6e0eb!important;border-radius:10px!important;color:var(--navy)!important;font-weight:750!important;box-shadow:none!important}.auth-help{margin:11px 0 0!important;color:#758397!important;font-size:11px!important;line-height:1.6}.auth-help a{color:#8b672b;font-weight:800;text-decoration:underline;text-underline-offset:2px}#activate .muted{font-size:11px;line-height:1.6}.portal-auth-card .secondary{margin-top:7px}@media(max-width:480px){.wrap{padding:12px 12px 30px!important}.brand{padding:12px 13px!important;gap:10px!important;border-radius:14px!important}.brand .logo{width:42px!important;height:42px!important;flex-basis:42px!important}.brand-copy h1{font-size:13px!important}.brand-copy small{font-size:8px!important}.brand-copy p{font-size:10px!important}.brand-seal{width:34px;height:34px;flex-basis:34px;font-size:17px}.portal-welcome{padding:16px 15px!important;margin:12px 0 10px}.portal-welcome h2{font-size:19px!important}.portal-features{gap:5px}.portal-features span{font-size:9px;padding:5px 7px}.portal-auth-card{padding:17px!important}.portal-auth-card h2{font-size:18px!important}}@media(prefers-reduced-motion:reduce){.portal-auth-card,.portal-welcome{transition:none!important}}</style><style id=\"biruk-student-premium-v3\">:root{--bt-navy:#142b46;--bt-gold:#c49a42;--bt-ink:#243449;--bt-muted:#788596;--bt-line:#e7ebf0;--bt-bg:#f5f7fa}html,body{background:var(--bt-bg)!important;color:var(--bt-ink)!important;font-family:Inter,system-ui,-apple-system,\"Segoe UI\",sans-serif!important;-webkit-font-smoothing:antialiased}.wrap{max-width:760px!important;padding:12px 14px 28px!important;margin:0 auto!important}body.in-dashboard{background:#f5f7fa!important}body.in-dashboard .wrap{width:100%!important;max-width:none!important;margin:0!important;padding:0!important}body.in-dashboard .wrap>header.brand,body.in-dashboard .wrap>.portal-welcome,body.in-dashboard .wrap>#login,body.in-dashboard .wrap>#activate,body.in-dashboard .wrap>p.small{display:none!important}body.in-dashboard #dash{display:block!important;min-height:100dvh!important;background:#f5f7fa!important}.portal-shell{display:block!important;max-width:720px!important;margin:0 auto!important;padding:0 0 92px!important}.portal-main{min-width:0!important;width:100%!important;padding:10px 14px 28px!important;margin:0 auto!important}.student-topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 2px 12px!important;border-bottom:1px solid #e8edf2;margin-bottom:13px}.student-brand{display:flex;align-items:center;gap:9px;min-width:0}.student-brand-mark,.student-nav-mark{width:36px;height:36px;flex:0 0 36px;display:grid;place-items:center;border:1px solid #d6b96f;border-radius:11px;background:var(--bt-navy);color:#f1d58f;font-size:13px;font-weight:900;letter-spacing:-1px}.student-brand strong{display:block;color:var(--bt-navy);font-size:11px;letter-spacing:.35px;line-height:1.2}.student-brand small{display:block;color:#9a7a3b;font-size:8px;letter-spacing:1.2px;font-weight:800;margin-top:3px}.student-top-actions{display:flex;align-items:center;gap:7px}.top-action,.top-logout{min-height:36px!important;height:36px!important;padding:0 11px!important;border:1px solid #dfe5ec!important;border-radius:9px!important;background:#fff!important;color:var(--bt-navy)!important;font-size:12px!important;font-weight:750!important;box-shadow:none!important}.top-action{width:36px;padding:0!important;font-size:20px!important}.top-logout{color:#6a7481!important}.student-page-title{margin:14px 0 10px}.student-page-title span{display:block;color:#a17c3c;font-size:9px;font-weight:850;letter-spacing:1.4px}.student-page-title h1{margin:3px 0 0!important;color:var(--bt-navy)!important;font-size:21px!important;line-height:1.2;letter-spacing:-.4px}.student-overview{padding:18px 17px 15px!important;margin:0 0 12px!important;border:0!important;border-top:3px solid var(--bt-gold)!important;border-radius:14px!important;background:var(--bt-navy)!important;color:#fff!important;box-shadow:0 6px 18px rgba(20,43,70,.09)!important}.overview-kicker{color:#e3c57e;font-size:9px;letter-spacing:1.45px;font-weight:850}.overview-main{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:8px}.overview-student{min-width:0;flex:1}.overview-student h2{margin:0!important;color:#fff!important;font-size:20px!important;line-height:1.2;letter-spacing:-.45px;overflow-wrap:anywhere}.overview-student h2 strong{font-weight:800}.overview-student p{margin:5px 0 0;color:#d7e2ec;font-size:11px}.belt-card{min-width:76px;padding:9px 10px;border:1px solid #ffffff30;border-radius:10px;background:#ffffff0b;text-align:center}.belt-card span{display:block;color:#d7c08d;font-size:7px;font-weight:850;letter-spacing:.85px}.belt-card strong{display:block;color:#fff;font-size:13px;margin-top:4px}.overview-divider{height:1px;background:#ffffff20;margin:14px 0 11px}.overview-facts{display:grid;grid-template-columns:1fr 1fr;gap:10px}.overview-facts>div{min-width:0}.overview-facts span{display:block;color:#d0dbe6;font-size:8px;font-weight:800;letter-spacing:1px}.overview-facts strong{display:block;color:#fff;font-size:12px;margin-top:4px;overflow-wrap:anywhere}.home-fee{margin:0 0 13px!important;padding:15px!important;border:1px solid var(--bt-line)!important;border-radius:14px!important;border-top:2px solid var(--bt-gold)!important;background:#fff!important;box-shadow:0 3px 13px rgba(20,43,70,.035)!important}.fee-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.fee-card-head h2{margin:3px 0 0!important;color:var(--bt-navy)!important;font-size:16px!important;font-weight:800}.eyebrow{color:#a17a32!important;font-size:8px!important;letter-spacing:1.2px!important;font-weight:850!important}.status-pill{padding:6px 10px!important;border-radius:999px!important;font-size:10px!important;font-weight:800!important}.home-fee-period{margin-top:12px;color:var(--bt-navy);font-size:13px;font-weight:750}.home-fee-due{margin:4px 0 0;color:var(--bt-muted);font-size:11px;line-height:1.5}.home-fee-days{margin:9px 0 12px;color:#41566d;font-size:11px;font-weight:750}.fee-action{display:flex!important;align-items:center!important;justify-content:space-between!important;width:100%!important;min-height:43px!important;padding:0 13px!important;border:0!important;border-radius:9px!important;background:var(--bt-navy)!important;color:#fff!important;font-size:12px!important;font-weight:750!important;box-shadow:none!important}.fee-action span{color:#e5c77e;font-size:18px}.student-nav{display:flex!important;align-items:center!important;justify-content:space-around!important;gap:3px!important;position:fixed!important;z-index:100!important;left:0!important;right:0!important;bottom:0!important;top:auto!important;width:100%!important;height:auto!important;max-height:78px!important;padding:7px 6px calc(7px + env(safe-area-inset-bottom))!important;margin:0!important;border:0!important;border-top:1px solid #e5eaf0!important;border-radius:14px 14px 0 0!important;background:rgba(255,255,255,.97)!important;box-shadow:0 -5px 18px rgba(20,43,70,.06)!important;transform:none!important;overflow-x:auto!important;overflow-y:hidden!important}.student-nav-brand{display:none!important}.student-nav .side-link{flex:1 0 0!important;width:auto!important;min-width:0!important;min-height:54px!important;margin:0!important;padding:4px 2px!important;display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;gap:3px!important;border:0!important;border-radius:9px!important;background:transparent!important;color:#68788a!important;font-size:9px!important;line-height:1.1!important;font-weight:700!important;white-space:nowrap!important;box-shadow:none!important}.student-nav .nav-icon{display:block;color:#a8894d;font-size:17px!important;line-height:19px!important}.student-nav .side-link.active{background:#f3f5f8!important;color:var(--bt-navy)!important;border-bottom:2px solid var(--bt-gold)!important}.student-nav .side-link.active .nav-icon{color:var(--bt-navy)!important}.drawer-backdrop{display:none!important}.mobile-topbar{display:none!important}.back-button{min-height:36px!important;margin:0 0 10px!important;border-radius:9px!important;font-size:11px!important}.portal-main>.card,.portal-main section.card{margin:10px 0!important;padding:15px!important;border:1px solid var(--bt-line)!important;border-radius:13px!important;background:#fff!important;box-shadow:0 2px 10px rgba(20,43,70,.025)!important}.portal-main section.card h2,.portal-main .card h2{margin:0 0 10px!important;color:var(--bt-navy)!important;font-size:15px!important;font-weight:800!important;letter-spacing:-.2px}.profile-actions{display:flex;gap:8px;margin:10px 0 14px}.profile-actions button{flex:1;min-height:39px!important;border:1px solid #dce4ed!important;border-radius:9px!important;background:#fff!important;color:var(--bt-navy)!important;font-size:11px!important;font-weight:750!important;box-shadow:none!important}.profile-photo-panel{padding:12px!important;border:1px solid #edf0f4!important;border-radius:12px!important;background:#fafbfd!important}.profile-avatar{width:76px!important;height:76px!important}.profile-photo-copy strong{font-size:12px}.profile-photo-copy p{font-size:10px!important}.profile-section-title{margin:15px 0 6px!important;color:var(--bt-navy)!important;font-size:12px!important}.row,.item{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 0!important;border-top:1px solid #eef1f4!important;font-size:12px!important}.row span{color:#788596}.row strong{max-width:62%;color:#25384c;font-size:12px;text-align:right;overflow-wrap:anywhere}.portal-main input,.portal-main select,.portal-main textarea{min-height:43px!important;border:1px solid #dce3eb!important;border-radius:9px!important;background:#fff!important;font-size:13px!important}.portal-main label{color:#4b5e72!important;font-size:11px!important;font-weight:750!important}.portal-main button{min-height:40px!important;border-radius:9px!important;font-size:11px!important;font-weight:750!important;box-shadow:none!important}.portal-main button.primary{background:var(--bt-navy)!important;color:#fff!important;border-color:var(--bt-navy)!important}.portal-main .secondary{background:#fff!important;border:1px solid #dce3eb!important;color:var(--bt-navy)!important}.notice{border-radius:10px!important;padding:11px 12px!important;font-size:11px!important}@media(min-width:760px){.portal-shell{display:grid!important;grid-template-columns:182px minmax(0,1fr)!important;gap:20px!important;max-width:1120px!important;padding:18px 22px 32px!important}.portal-main{max-width:700px!important;padding:0 8px 30px!important}.student-nav{position:sticky!important;top:14px!important;left:auto!important;right:auto!important;bottom:auto!important;width:182px!important;height:max-content!important;max-height:none!important;display:flex!important;flex-direction:column!important;align-items:stretch!important;justify-content:flex-start!important;padding:10px!important;border:1px solid var(--bt-line)!important;border-radius:13px!important;box-shadow:0 2px 10px rgba(20,43,70,.035)!important}.student-nav-brand{display:flex!important;align-items:center;gap:8px;padding:5px 5px 14px;color:var(--bt-navy);font-size:10px;font-weight:850;letter-spacing:1px}.student-nav-mark{width:30px;height:30px;flex-basis:30px;border-radius:9px}.student-nav .side-link{flex:none!important;min-height:42px!important;flex-direction:row!important;justify-content:flex-start!important;gap:10px!important;padding:8px 10px!important;font-size:12px!important}.student-nav .nav-icon{font-size:16px!important}.student-nav .side-link.active{border-bottom:0!important;border-left:3px solid var(--bt-gold)!important;text-align:left}.portal-main>.card,.portal-main section.card{padding:17px!important}}@media(max-width:380px){.portal-main{padding-left:11px!important;padding-right:11px!important}.student-topbar{gap:7px}.student-brand strong{font-size:10px}.student-brand-mark{width:32px;height:32px;flex-basis:32px}.top-logout{padding:0 8px!important}.overview-student h2{font-size:17px!important}.overview-facts{gap:6px}}@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important;animation:none!important}}</style><style id=\"bt-fullscreen-redesign\">html,body{width:100%;min-height:100%;margin:0;background:#f4f7fb}body.in-dashboard{background:#f4f7fb!important}.in-dashboard .wrap{width:100%!important;max-width:none!important;margin:0!important;padding:0 0 calc(84px + env(safe-area-inset-bottom))!important}.in-dashboard .portal-shell{width:100%!important;max-width:none!important;min-height:100dvh!important;margin:0!important;border-radius:0!important;box-shadow:none!important}.in-dashboard .portal-main{width:100%!important;max-width:none!important;padding:0 16px 22px!important}.in-dashboard .student-topbar{position:sticky!important;top:0!important;z-index:20!important;width:calc(100% + 32px)!important;margin:0 -16px 16px!important;padding:16px 18px!important;min-height:76px!important;border-radius:0!important;border:0!important;box-shadow:0 5px 18px #142b4618!important}.in-dashboard .student-brand strong{color:#fff!important;font-size:14px!important}.in-dashboard .student-brand small{color:#e6c87f!important}.in-dashboard #sideLogout,.in-dashboard #logoutBtn,.in-dashboard #openPinChange,.in-dashboard #changePin,.in-dashboard #academyNav{display:none!important}.in-dashboard .student-overview{border-radius:20px!important;padding:22px!important}.in-dashboard .card{border-radius:18px!important;padding:18px!important;box-shadow:0 6px 22px #142b4609!important}.in-dashboard .student-nav{display:none!important}.in-dashboard .profile-avatar{width:84px!important;height:84px!important;border-radius:50%!important;object-fit:cover!important}.in-dashboard .top-action{display:none!important}@media(min-width:700px){.in-dashboard .portal-main{max-width:980px!important;margin:0 auto!important;padding:0 24px 30px!important}.in-dashboard .student-topbar{width:calc(100% + 48px)!important;margin:0 -24px 22px!important;padding:18px 24px!important}}</style> <style id=\"bt-portal-finish\">.in-dashboard #sideLogout,.in-dashboard #logoutBtn,.in-dashboard #openPinChange,.in-dashboard #changePin,.in-dashboard [data-view=\"pin\"]{display:none!important}.in-dashboard .student-topbar{width:calc(100% + 32px)!important;margin:0 -16px 16px!important;border-radius:0!important;position:sticky!important;top:0!important;z-index:20!important}.in-dashboard .portal-shell{width:100%!important;max-width:none!important;margin:0!important;grid-template-columns:minmax(0,1fr)!important}.in-dashboard .portal-main{width:100%!important;max-width:none!important}.in-dashboard .student-nav{display:none!important}.in-dashboard .profile-photo-panel{align-items:center!important}.in-dashboard .profile-avatar{width:92px!important;height:92px!important;border-radius:50%!important;object-fit:cover!important}.in-dashboard #profileData .row{padding:12px 0!important;border-bottom:1px solid #e9eef4!important}.in-dashboard #exams:before{content:\"YOUR ACADEMY RECORD\";display:block;color:#a8894d;font-size:11px;font-weight:800;letter-spacing:1.3px;margin:4px 0 10px}.in-dashboard #exams h2{margin-top:0}.in-dashboard .student-topbar .student-brand strong{color:#fff!important}.in-dashboard .student-topbar .student-brand small{color:#e6c87f!important}@media(min-width:700px){.in-dashboard .portal-main{max-width:980px!important;margin:0 auto!important}.in-dashboard .student-topbar{width:calc(100% + 48px)!important;margin:0 -24px 20px!important}}</style>\n<style id=\"bt-premium-refresh-v210\">\n:root{--bt-navy:#142b46;--bt-gold:#c49a42;--bt-page:var(--tg-theme-bg-color,#f4f6fa);--bt-card:var(--tg-theme-section-bg-color,var(--tg-theme-secondary-bg-color,#fff));--bt-text:var(--tg-theme-text-color,#243449);--bt-muted:var(--tg-theme-hint-color,#718096);--bt-line:var(--tg-theme-section-separator-color,#e4eaf1);--bt-secondary:var(--tg-theme-secondary-bg-color,#f8fafc)}\nhtml,body{min-height:100%;background:var(--bt-page)!important;color:var(--bt-text)!important}body{font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif!important;-webkit-font-smoothing:antialiased}\n.wrap{width:100%;max-width:520px!important;margin:0 auto!important;padding:14px 16px calc(26px + var(--tg-safe-area-inset-bottom,0px) + var(--tg-content-safe-area-inset-bottom,0px))!important}\nbody:not(.in-dashboard) .brand{display:flex!important;align-items:center!important;gap:13px!important;padding:15px 16px!important;border:1px solid #284968!important;border-top:3px solid var(--bt-gold)!important;border-radius:18px!important;background:linear-gradient(125deg,#10263d 0%,#1d4266 100%)!important;box-shadow:0 12px 28px rgba(20,43,70,.13)!important;text-align:left!important}\nbody:not(.in-dashboard) .brand .logo{width:46px!important;height:46px!important;flex:0 0 46px!important;display:grid!important;place-items:center!important;border:1px solid #d8b76d!important;border-radius:14px!important;background:#ffffff12!important;color:#f4d58f!important;font-size:15px!important}\nbody:not(.in-dashboard) .brand-copy{flex:1;min-width:0}body:not(.in-dashboard) .brand-copy small{font-size:8px!important;letter-spacing:1.5px!important;color:#e5c77e!important;font-weight:850!important}body:not(.in-dashboard) .brand-copy h1{font-size:15px!important;line-height:1.2!important;letter-spacing:.35px!important;margin:3px 0!important;color:#fff!important}body:not(.in-dashboard) .brand-copy p{font-size:11px!important;line-height:1.4!important;margin:2px 0 0!important;color:#d8e3ed!important}\nbody:not(.in-dashboard) .brand-seal{width:38px;height:38px;flex:0 0 38px;display:grid;place-items:center;border:1px solid #ffffff2b;border-radius:12px;background:#ffffff10;font-size:18px}body:not(.in-dashboard) .portal-welcome{display:none!important}\nbody:not(.in-dashboard) .portal-auth-card{position:relative;overflow:hidden;width:100%!important;margin:14px auto 0!important;padding:23px 21px 20px!important;border:1px solid var(--bt-line)!important;border-radius:20px!important;background:var(--bt-card)!important;box-shadow:0 12px 30px rgba(20,43,70,.07)!important;color:var(--bt-text)!important}\nbody:not(.in-dashboard) .portal-auth-card:before{content:\"\";position:absolute;left:0;right:0;top:0;height:3px;background:linear-gradient(90deg,var(--bt-gold),#ead7a7,var(--bt-gold))}\nbody:not(.in-dashboard) .auth-kicker{font-size:9px!important;letter-spacing:1.45px!important;font-weight:850!important;color:#a17a32!important}body:not(.in-dashboard) .portal-auth-card h2{font-size:23px!important;line-height:1.2!important;letter-spacing:-.6px!important;margin:6px 0 5px!important;color:var(--bt-text)!important}body:not(.in-dashboard) .auth-subtitle{font-size:12px!important;line-height:1.55!important;margin:0!important;color:var(--bt-muted)!important}\n.login-trustline{margin:12px 0 17px!important;color:var(--bt-muted)!important;font-size:8px!important;letter-spacing:.8px!important;font-weight:850!important;line-height:1.7!important}.login-trustline span{color:var(--bt-gold)!important;padding:0 3px}\nbody:not(.in-dashboard) .portal-auth-card .field{display:block!important;margin:14px 0 6px!important;color:var(--bt-text)!important;font-size:11px!important;font-weight:750!important}\nbody:not(.in-dashboard) .portal-auth-card input{width:100%!important;min-height:52px!important;margin:0!important;padding:0 14px!important;border:1px solid var(--bt-line)!important;border-radius:12px!important;background:var(--bt-secondary)!important;color:var(--bt-text)!important;font-size:14px!important;box-shadow:none!important}\nbody:not(.in-dashboard) .portal-auth-card input::placeholder{color:var(--bt-muted)!important;opacity:.8}body:not(.in-dashboard) .portal-auth-card input:focus{background:var(--bt-card)!important;border-color:var(--bt-gold)!important;outline:3px solid rgba(196,154,66,.13)!important}\n.pin-input-wrap{position:relative}.pin-input-wrap #pin{padding-right:76px!important}#pinToggle{position:absolute;right:7px;top:50%;transform:translateY(-50%);min-height:34px!important;height:34px!important;padding:0 10px!important;border:0!important;border-radius:8px!important;background:transparent!important;color:#94702f!important;font-size:11px!important;font-weight:800!important;box-shadow:none!important}\nbody:not(.in-dashboard) #loginBtn,body:not(.in-dashboard) #activateBtn{width:100%!important;min-height:54px!important;margin:18px 0 0!important;border:1px solid #10263d!important;border-radius:12px!important;background:linear-gradient(120deg,#142b46,#24496f)!important;color:#fff!important;font-size:13px!important;font-weight:850!important;box-shadow:0 7px 15px rgba(20,43,70,.16)!important;letter-spacing:.1px!important}body:not(.in-dashboard) #loginBtn:active,body:not(.in-dashboard) #activateBtn:active{transform:scale(.99)}\nbody:not(.in-dashboard) #loginError,body:not(.in-dashboard) #activateError{min-height:0!important;margin:9px 0 0!important;padding:0!important;font-size:11px!important;line-height:1.5!important}body:not(.in-dashboard) .login-guidance{margin:13px 0 0!important;font-size:11px!important;line-height:1.6!important;color:var(--bt-muted)!important}\nbody:not(.in-dashboard) .auth-divider{gap:12px!important;margin:17px 0 10px!important;font-size:8px!important;color:var(--bt-muted)!important}body:not(.in-dashboard) .auth-divider:before,body:not(.in-dashboard) .auth-divider:after{background:var(--bt-line)!important}\nbody:not(.in-dashboard) #activateShow,body:not(.in-dashboard) #backBtn{width:100%!important;min-height:47px!important;margin:0!important;border:1px solid var(--bt-line)!important;border-radius:11px!important;background:var(--bt-card)!important;color:var(--bt-navy)!important;font-size:12px!important;font-weight:800!important;box-shadow:none!important}\nbody:not(.in-dashboard) .auth-help{margin:13px 0 0!important;color:var(--bt-muted)!important;font-size:10px!important;line-height:1.55!important}body:not(.in-dashboard) .auth-help a{color:#99722f!important;font-weight:800!important;text-decoration:none!important}body:not(.in-dashboard) #activate .muted{font-size:11px!important;line-height:1.6!important;color:var(--bt-muted)!important}body:not(.in-dashboard) #activate .field{margin-top:13px!important}\nbody.in-dashboard #dash{min-height:100dvh!important;background:var(--bt-page)!important}body.in-dashboard .wrap{max-width:none!important;padding:0 0 calc(92px + var(--tg-safe-area-inset-bottom,0px) + var(--tg-content-safe-area-inset-bottom,0px))!important}body.in-dashboard .portal-shell{display:block!important;width:100%!important;max-width:760px!important;margin:0 auto!important;padding:0 0 10px!important}body.in-dashboard .portal-main{width:100%!important;max-width:760px!important;margin:0 auto!important;padding:0 14px 18px!important}\nbody.in-dashboard .student-topbar{background:var(--bt-card)!important;border-bottom:1px solid var(--bt-line)!important;padding:12px 2px!important;margin:0 0 14px!important}body.in-dashboard .student-page-title{margin:14px 0 10px!important}body.in-dashboard .student-page-title h1{font-size:22px!important;letter-spacing:-.5px!important}\nbody.in-dashboard .portal-main>.card,body.in-dashboard .portal-main section.card{background:var(--bt-card)!important;border:1px solid var(--bt-line)!important;border-radius:16px!important;box-shadow:0 5px 18px rgba(20,43,70,.045)!important}body.in-dashboard .student-overview{border:0!important;border-top:3px solid var(--bt-gold)!important;border-radius:17px!important;background:linear-gradient(135deg,#112941,#244a70)!important;box-shadow:0 9px 22px rgba(20,43,70,.12)!important}\nbody.in-dashboard .student-nav{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;align-items:center!important;justify-content:stretch!important;position:fixed!important;z-index:120!important;left:0!important;right:0!important;top:auto!important;bottom:0!important;width:100%!important;height:auto!important;max-height:none!important;overflow:visible!important;transform:none!important;padding:8px 8px calc(8px + var(--tg-safe-area-inset-bottom,0px) + var(--tg-content-safe-area-inset-bottom,0px))!important;margin:0!important;border:0!important;border-top:1px solid var(--bt-line)!important;border-radius:17px 17px 0 0!important;background:var(--bt-card)!important;box-shadow:0 -8px 24px rgba(20,43,70,.08)!important}\nbody.in-dashboard .student-nav-brand{display:none!important}body.in-dashboard .student-nav .side-link{display:flex!important;flex:1 1 0!important;min-width:0!important;width:auto!important;min-height:54px!important;margin:0!important;padding:5px 2px!important;align-items:center!important;justify-content:center!important;flex-direction:column!important;gap:4px!important;border:0!important;border-radius:11px!important;background:transparent!important;color:var(--bt-muted)!important;font-size:9px!important;font-weight:750!important;line-height:1.1!important;white-space:nowrap!important;box-shadow:none!important}\nbody.in-dashboard .student-nav .nav-icon{display:block!important;color:#a18140!important;font-size:18px!important;line-height:19px!important}body.in-dashboard .student-nav .side-link.active{background:rgba(196,154,66,.11)!important;color:var(--bt-navy)!important;border-bottom:2px solid var(--bt-gold)!important}body.in-dashboard .student-nav .side-link.active .nav-icon{color:var(--bt-navy)!important}body.in-dashboard .portal-main .card{margin:10px 0!important}\n@media(min-width:800px){body.in-dashboard .portal-shell{display:grid!important;grid-template-columns:190px minmax(0,1fr)!important;gap:18px!important;max-width:1120px!important;padding:18px 20px 28px!important}body.in-dashboard .student-nav{position:sticky!important;top:16px!important;bottom:auto!important;align-self:start!important;display:flex!important;flex-direction:column!important;gap:5px!important;width:190px!important;height:auto!important;padding:12px!important;border:1px solid var(--bt-line)!important;border-radius:16px!important}body.in-dashboard .student-nav-brand{display:flex!important;align-items:center!important;gap:8px!important;padding:8px 6px 14px!important;color:var(--bt-navy)!important;font-size:11px!important;font-weight:850!important}body.in-dashboard .student-nav .side-link{display:flex!important;flex-direction:row!important;justify-content:flex-start!important;gap:10px!important;padding:10px 12px!important;font-size:12px!important;min-height:44px!important}body.in-dashboard .portal-main{max-width:none!important;padding:0 4px 22px!important}body.in-dashboard .student-nav{left:auto!important;right:auto!important}}\n@media(max-width:380px){.wrap{padding-left:11px!important;padding-right:11px!important}body:not(.in-dashboard) .portal-auth-card{padding:20px 17px 18px!important}body:not(.in-dashboard) .brand{gap:9px!important;padding:12px!important}body:not(.in-dashboard) .brand-seal{width:32px;height:32px;flex-basis:32px;font-size:16px}body:not(.in-dashboard) .brand-copy h1{font-size:13px!important}}\n@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}\n</style>\n<style id=\"bt-canva-applied-v211\">\n:root{--bt-ink:#182b40;--bt-navy:#142b46;--bt-blue:#24496f;--bt-gold:#c6a15a;--bt-ivory:#faf9f6;--bt-paper:#fff;--bt-muted:#778497;--bt-line:#e8eaf0;--bt-soft:#f4f6f9;--bt-green:#17764f;--bt-amber:#94651b;--bt-red:#ad3c3c;--bt-shadow:0 8px 28px rgba(18,42,68,.055)}\nbody{background:var(--tg-theme-bg-color,#f5f6f8)!important;color:var(--tg-theme-text-color,var(--bt-ink))!important;font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif!important}\nbody.in-dashboard .wrap{padding-bottom:calc(94px + var(--tg-safe-area-inset-bottom,0px) + var(--tg-content-safe-area-inset-bottom,0px))!important}\nbody:not(.in-dashboard) .wrap{max-width:480px!important;padding:14px 16px calc(28px + var(--tg-safe-area-inset-bottom,0px) + var(--tg-content-safe-area-inset-bottom,0px))!important}\nbody:not(.in-dashboard) .brand{display:flex!important;align-items:center!important;gap:13px!important;padding:15px 16px!important;border:1px solid #294765!important;border-top:3px solid var(--bt-gold)!important;border-radius:18px!important;background:linear-gradient(130deg,#102840,#204569)!important;box-shadow:0 12px 28px rgba(20,43,70,.12)!important;text-align:left!important}\nbody:not(.in-dashboard) .brand .logo{width:46px!important;height:46px!important;flex:0 0 46px!important;display:grid!important;place-items:center!important;border:1px solid #d8bd7f!important;border-radius:14px!important;background:#ffffff12!important;color:#f5dfa7!important}\nbody:not(.in-dashboard) .brand-copy{flex:1;min-width:0}\nbody:not(.in-dashboard) .brand-copy small{display:block;color:#e7ca88!important;font-size:8px!important;letter-spacing:1.5px!important;font-weight:850!important}\nbody:not(.in-dashboard) .brand-copy h1{color:#fff!important;font-size:15px!important;line-height:1.2!important;margin:3px 0!important}\nbody:not(.in-dashboard) .brand-copy p{color:#d8e3ed!important;font-size:11px!important;margin:3px 0 0!important}\nbody:not(.in-dashboard) .brand-seal{width:38px;height:38px;flex:0 0 38px;display:grid;place-items:center;border:1px solid #ffffff2b;border-radius:12px;background:#ffffff10;font-size:18px}\nbody:not(.in-dashboard) .portal-welcome{display:none!important}\nbody:not(.in-dashboard) #login.portal-auth-card{margin:14px 0 0!important;padding:22px 20px 20px!important;border:1px solid var(--bt-line)!important;border-radius:19px!important;background:var(--tg-theme-section-bg-color,var(--tg-theme-secondary-bg-color,#fff))!important;box-shadow:var(--bt-shadow)!important}\nbody:not(.in-dashboard) .portal-auth-card:before{height:3px!important;background:linear-gradient(90deg,var(--bt-gold),#e6d6b3,var(--bt-gold))!important}\nbody:not(.in-dashboard) .portal-auth-card h2{font-size:23px!important;line-height:1.2!important;letter-spacing:-.6px!important;margin:7px 0 5px!important}\nbody:not(.in-dashboard) .auth-subtitle{font-size:12px!important;line-height:1.6!important;margin:0!important;color:var(--bt-muted)!important}\n.telegram-primary{width:100%!important;min-height:54px!important;display:flex!important;align-items:center!important;justify-content:center!important;gap:10px!important;margin:18px 0 0!important;border:1px solid #102b47!important;border-radius:12px!important;background:linear-gradient(120deg,#142b46,#285078)!important;color:#fff!important;font-size:13px!important;font-weight:850!important;box-shadow:0 7px 16px rgba(20,43,70,.15)!important}\n.telegram-primary .tg-mark{width:23px;height:23px;display:grid;place-items:center;border-radius:50%;background:#ffffff18;font-size:14px}\n.telegram-primary:disabled{opacity:.65!important}\n.telegram-bot-link{display:block;margin:11px auto 0;text-align:center;color:#94723a!important;font-size:11px!important;font-weight:800!important;text-decoration:none!important}\n.login-trustline{margin:10px 0 0!important;color:var(--bt-muted)!important;font-size:10px!important;text-align:center!important;line-height:1.6!important}\nbody:not(.in-dashboard) .auth-divider{display:flex!important;align-items:center!important;gap:10px!important;margin:18px 0 11px!important;color:#9aa4b1!important;font-size:8px!important;letter-spacing:1px!important;font-weight:850!important}\nbody:not(.in-dashboard) .auth-divider:before,body:not(.in-dashboard) .auth-divider:after{content:\"\";height:1px;flex:1;background:var(--bt-line)!important}\n.student-code-toggle{width:100%!important;min-height:46px!important;border:1px solid #dbe1e9!important;border-radius:11px!important;background:transparent!important;color:var(--bt-navy)!important;font-size:12px!important;font-weight:800!important;box-shadow:none!important}\n.student-code-access{margin-top:12px;padding:14px;border:1px solid var(--bt-line);border-radius:13px;background:var(--bt-soft)}\n.student-code-access.hidden{display:none!important}\nbody:not(.in-dashboard) .portal-auth-card .field{display:block!important;margin:12px 0 6px!important;color:#354a60!important;font-size:11px!important;font-weight:750!important}\nbody:not(.in-dashboard) .portal-auth-card input{width:100%!important;min-height:48px!important;margin:0!important;padding:0 13px!important;border:1px solid #d8e0e9!important;border-radius:10px!important;background:#fff!important;color:var(--bt-ink)!important;font-size:14px!important;box-shadow:none!important}\n.pin-input-wrap{position:relative}.pin-input-wrap #pin{padding-right:72px!important}\n#pinToggle{position:absolute;right:6px;top:50%;transform:translateY(-50%);min-height:32px!important;height:32px!important;padding:0 9px!important;border:0!important;background:transparent!important;color:#927039!important;font-size:11px!important;font-weight:800!important;box-shadow:none!important}\nbody:not(.in-dashboard) #loginBtn,body:not(.in-dashboard) #activateBtn{width:100%!important;min-height:49px!important;margin:14px 0 0!important;border:1px solid var(--bt-navy)!important;border-radius:10px!important;background:var(--bt-navy)!important;color:#fff!important;font-size:12px!important;font-weight:850!important;box-shadow:0 5px 12px rgba(20,43,70,.12)!important}\nbody:not(.in-dashboard) .login-guidance{margin:10px 0 0!important;color:var(--bt-muted)!important;font-size:10px!important;line-height:1.6!important}\nbody:not(.in-dashboard) #activateShow,body:not(.in-dashboard) #backBtn{width:100%!important;min-height:44px!important;margin:8px 0 0!important;border:1px solid #d8e0e9!important;border-radius:10px!important;background:#fff!important;color:var(--bt-navy)!important;font-size:11px!important;font-weight:800!important;box-shadow:none!important}\nbody:not(.in-dashboard) .auth-help{margin:11px 0 0!important;color:var(--bt-muted)!important;font-size:10px!important;text-align:center!important}\nbody:not(.in-dashboard) #loginError,body:not(.in-dashboard) #activateError{min-height:0!important;margin:10px 0 0!important;font-size:11px!important;line-height:1.5!important}\nbody.in-dashboard .portal-shell{display:block!important;max-width:760px!important;margin:0 auto!important;padding:0!important}\nbody.in-dashboard .portal-main{width:100%!important;max-width:760px!important;margin:0 auto!important;padding:0 14px 20px!important}\nbody.in-dashboard .student-topbar{position:sticky!important;top:0!important;z-index:24!important;display:flex!important;align-items:center!important;justify-content:space-between!important;padding:12px 2px!important;margin:0 0 13px!important;background:var(--tg-theme-bg-color,#f5f6f8)!important;border-bottom:1px solid var(--bt-line)!important}\nbody.in-dashboard .student-brand strong{font-size:11px!important;letter-spacing:.4px!important}\nbody.in-dashboard .student-page-title{margin:13px 0 10px!important}\nbody.in-dashboard .student-page-title span{font-size:8px!important;letter-spacing:1.35px!important;color:#9a783e!important}\nbody.in-dashboard .student-page-title h1{font-size:22px!important;letter-spacing:-.5px!important}\nbody.in-dashboard .student-overview{margin:0 0 12px!important;padding:17px!important;border:1px solid #274967!important;border-top:3px solid var(--bt-gold)!important;border-radius:17px!important;background:linear-gradient(130deg,#102840,#23496c)!important;color:#fff!important;box-shadow:0 9px 24px rgba(20,43,70,.11)!important}\n.home-intro{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}\n.home-greeting{min-width:0;flex:1}.home-greeting .eyebrow{color:#e7ca88!important}.home-greeting h2{margin:5px 0 4px!important;color:#fff!important;font-size:20px!important;line-height:1.25!important;letter-spacing:-.5px!important;overflow-wrap:anywhere}.home-greeting p{margin:0!important;color:#d2dfeb!important;font-size:10px!important}\n.belt-card{min-width:82px!important;padding:10px 11px!important;border:1px solid #ffffff35!important;border-radius:12px!important;background:#ffffff10!important;text-align:center!important}\n.belt-card span{display:block;color:#e6ca90!important;font-size:7px!important;letter-spacing:1px!important;font-weight:850!important}\n.belt-card strong{display:block;color:#fff!important;font-size:12px!important;margin-top:5px!important}\n.home-facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:15px;padding-top:13px;border-top:1px solid #ffffff24}\n.home-facts>div{min-width:0}.home-facts span{display:block;color:#d4dfeb;font-size:7px;font-weight:850;letter-spacing:.75px}.home-facts strong{display:block;margin-top:5px;color:#fff;font-size:10px;line-height:1.35;overflow-wrap:anywhere}\nbody.in-dashboard .portal-main>.card,body.in-dashboard .portal-main section.card{margin:10px 0!important;padding:16px!important;border:1px solid var(--bt-line)!important;border-radius:15px!important;background:var(--tg-theme-section-bg-color,var(--tg-theme-secondary-bg-color,#fff))!important;box-shadow:var(--bt-shadow)!important}\nbody.in-dashboard .portal-main section.card h2,body.in-dashboard .portal-main .card h2{margin:3px 0 10px!important;color:var(--bt-navy)!important;font-size:16px!important;font-weight:850!important;letter-spacing:-.25px!important}\n.canva-kicker{display:block;margin:0 0 5px;color:#98743a;font-size:8px;font-weight:850;letter-spacing:1.3px}\n.next-session-card{display:flex;align-items:flex-start;gap:12px}\n.session-icon{width:39px;height:39px;flex:0 0 39px;display:grid;place-items:center;border:1px solid #e9dfca;border-radius:12px;background:#faf7ef;color:#88692f;font-size:17px}\n.session-copy{min-width:0;flex:1}.session-copy h2{margin:0 0 4px!important}.session-copy p{margin:0;color:var(--bt-muted);font-size:11px;line-height:1.55}.session-detail{margin-top:7px!important;color:#354b61!important;font-size:11px!important;font-weight:750!important}\nbody.in-dashboard .home-fee{border-top:2px solid var(--bt-gold)!important}\nbody.in-dashboard .home-fee .fee-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px}\nbody.in-dashboard .home-fee .fee-card-head h2{margin:2px 0 0!important}\nbody.in-dashboard .home-fee .eyebrow{font-size:8px!important;letter-spacing:1.2px!important}\nbody.in-dashboard .home-fee .home-fee-period{margin-top:10px;color:var(--bt-navy);font-size:12px;font-weight:800}\nbody.in-dashboard .home-fee .home-fee-due{margin:4px 0;color:var(--bt-muted);font-size:11px;line-height:1.5}\nbody.in-dashboard .home-fee .home-fee-days{font-size:10px!important;color:#56687a!important}\nbody.in-dashboard .home-fee .fee-action{width:100%!important;min-height:43px!important;margin-top:9px!important;border:0!important;border-radius:10px!important;background:var(--bt-navy)!important;color:#fff!important;font-size:11px!important;font-weight:800!important}\n.home-shortcuts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}\n.home-shortcuts button{display:flex!important;min-width:0!important;min-height:65px!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;gap:5px!important;padding:7px 3px!important;border:1px solid var(--bt-line)!important;border-radius:11px!important;background:#fff!important;color:var(--bt-navy)!important;font-size:9px!important;font-weight:800!important;box-shadow:none!important}\n.home-shortcuts .shortcut-icon{font-size:17px;color:#9b7a3c}\nbody.in-dashboard .student-nav{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;align-items:center!important;position:fixed!important;z-index:120!important;left:0!important;right:0!important;top:auto!important;bottom:0!important;width:100%!important;height:auto!important;max-height:none!important;overflow:visible!important;transform:none!important;padding:7px 8px calc(7px + var(--tg-safe-area-inset-bottom,0px) + var(--tg-content-safe-area-inset-bottom,0px))!important;margin:0!important;border:0!important;border-top:1px solid var(--bt-line)!important;border-radius:16px 16px 0 0!important;background:var(--tg-theme-section-bg-color,var(--tg-theme-secondary-bg-color,#fff))!important;box-shadow:0 -7px 22px rgba(20,43,70,.075)!important}\nbody.in-dashboard .student-nav-brand{display:none!important}\nbody.in-dashboard .student-nav .side-link{display:flex!important;min-width:0!important;min-height:53px!important;margin:0!important;padding:4px 2px!important;align-items:center!important;justify-content:center!important;flex-direction:column!important;gap:4px!important;border:0!important;border-radius:10px!important;background:transparent!important;color:var(--bt-muted)!important;font-size:9px!important;font-weight:800!important;line-height:1.1!important;white-space:nowrap!important;box-shadow:none!important}\nbody.in-dashboard .student-nav .nav-icon{display:block!important;color:#a18249!important;font-size:17px!important;line-height:19px!important}\nbody.in-dashboard .student-nav .side-link.active{background:rgba(198,161,90,.13)!important;color:var(--bt-navy)!important;border-bottom:2px solid var(--bt-gold)!important}\nbody.in-dashboard .student-nav .side-link.active .nav-icon{color:var(--bt-navy)!important}\n.belt-path-head{padding:14px;border-radius:13px;background:linear-gradient(130deg,#122b45,#24496c);color:#fff;margin-bottom:14px}\n.belt-path-head .canva-kicker{color:#e5c987}.belt-path-head strong{display:block;font-size:18px;margin-top:4px}.belt-path-head p{margin:4px 0 0;color:#d2dfeb;font-size:10px}\n.belt-path{display:flex;flex-direction:column;gap:0}.belt-step{position:relative;display:grid;grid-template-columns:25px minmax(0,1fr) auto;align-items:center;gap:10px;min-height:56px;padding:7px 2px}.belt-step:not(:last-child):after{content:\"\";position:absolute;left:11px;top:32px;bottom:-8px;width:2px;background:#e7ebf0}.belt-step.completed:not(:last-child):after{background:#c5d5c8}\n.belt-step-dot{position:relative;z-index:1;width:23px;height:23px;display:grid;place-items:center;border:2px solid #dce2e9;border-radius:50%;background:#fff;color:#9aa5b3;font-size:10px;font-weight:850}\n.belt-step.completed .belt-step-dot{border-color:#b8d5c2;background:#eff8f2;color:#20734d}.belt-step.current .belt-step-dot{border-color:var(--bt-gold);background:#fff7e7;color:#886326;box-shadow:0 0 0 4px rgba(198,161,90,.13)}\n.belt-step-label{min-width:0}.belt-step-label strong{display:block;color:var(--bt-ink);font-size:12px}.belt-step-label small{display:block;margin-top:2px;color:var(--bt-muted);font-size:9px}\n.belt-step-state{padding:5px 8px;border-radius:999px;background:#f1f3f6;color:#8190a1;font-size:8px;font-weight:850;letter-spacing:.45px}\n.belt-step.completed .belt-step-state{background:#edf7f0;color:#28744f}.belt-step.current .belt-step-state{background:#fbf3e4;color:#8a672b}\n.fee-status-banner{padding:13px;border:1px solid #e5eaf0;border-radius:12px;background:#f8fafc;margin:10px 0}\n.fee-status-banner .status-pill{display:inline-flex}.fee-status-banner p{margin:7px 0 0;font-size:11px;color:var(--bt-muted);line-height:1.5}\nbody.in-dashboard #fees>h2,body.in-dashboard #exams>h2{font-size:19px!important}\nbody.in-dashboard #fees>h2:before{content:\"MEMBERSHIP\";display:block;margin:0 0 4px;color:#98743a;font-size:8px;letter-spacing:1.3px}\nbody.in-dashboard #exams>h2:before{content:\"ACADEMY ASSESSMENT\";display:block;margin:0 0 4px;color:#98743a;font-size:8px;letter-spacing:1.3px}\nbody.in-dashboard #fees .card,body.in-dashboard #exams .card{box-shadow:none!important;background:#fafbfd!important;border:1px solid #edf0f3!important}\nbody.in-dashboard #examData .item,body.in-dashboard #examList .item{padding:13px 0!important;border-bottom:1px solid #edf0f3!important}\nbody.in-dashboard #examData .item strong,body.in-dashboard #examList .item strong{color:var(--bt-navy)!important;font-size:12px}\nbody.in-dashboard .notice{border-radius:11px!important}\n@media(min-width:800px){\n body.in-dashboard .portal-shell{display:grid!important;grid-template-columns:190px minmax(0,1fr)!important;gap:18px!important;max-width:1120px!important;padding:18px 20px 30px!important}\n body.in-dashboard .student-nav{position:sticky!important;top:16px!important;bottom:auto!important;align-self:start!important;display:flex!important;flex-direction:column!important;gap:5px!important;width:190px!important;height:auto!important;padding:12px!important;border:1px solid var(--bt-line)!important;border-radius:15px!important}\n body.in-dashboard .student-nav-brand{display:flex!important;align-items:center!important;gap:8px!important;padding:8px 6px 14px!important;color:var(--bt-navy)!important;font-size:11px!important;font-weight:850!important}\n body.in-dashboard .student-nav .side-link{display:flex!important;flex-direction:row!important;justify-content:flex-start!important;gap:10px!important;padding:10px 12px!important;font-size:12px!important;min-height:44px!important}\n body.in-dashboard .portal-main{max-width:none!important;padding:0 4px 22px!important}\n}\n@media(max-width:390px){.wrap{padding-left:12px!important;padding-right:12px!important}.home-facts{gap:5px}.home-facts span{font-size:6.5px}.home-facts strong{font-size:9px}.home-shortcuts{gap:5px}.home-shortcuts button{font-size:8px}}\n@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}\n</style><meta name=\"bt-exam-results-load-v212\" content=\"released-results-load-on-open\">\n<style id=\"bt-telegram-dark-v213\">\n:root{color-scheme:light dark}\nbody.tg-dark{--bt-ink:var(--tg-theme-text-color,#e7edf5);--bt-navy:var(--tg-theme-text-color,#e7edf5);--bt-muted:var(--tg-theme-hint-color,#a8b2c0);--bt-line:var(--tg-theme-section-separator-color,#344254);--bt-page:var(--tg-theme-bg-color,#111923);--bt-card:var(--tg-theme-section-bg-color,var(--tg-theme-secondary-bg-color,#1b2735));--bt-soft:var(--tg-theme-secondary-bg-color,#202d3c);--bt-shadow:0 8px 24px rgba(0,0,0,.18)}\nbody.tg-dark,body.tg-dark html{background:var(--bt-page)!important;color:var(--bt-ink)!important}\nbody.tg-dark .student-topbar,body.tg-dark .student-nav,body.tg-dark .portal-main>.card,body.tg-dark .portal-main section.card,body.tg-dark .portal-auth-card,body.tg-dark .student-code-access,body.tg-dark .fee-status-banner{background:var(--bt-card)!important;color:var(--bt-ink)!important;border-color:var(--bt-line)!important}\nbody.tg-dark .student-nav .side-link,body.tg-dark .student-brand,body.tg-dark .student-page-title h1,body.tg-dark .portal-main h2,body.tg-dark .portal-main h3,body.tg-dark .row strong,body.tg-dark .belt-step-label strong{color:var(--bt-ink)!important}\nbody.tg-dark .home-shortcuts button,body.tg-dark .portal-main button.secondary,body.tg-dark .back-button,body.tg-dark .student-code-toggle{background:var(--bt-soft)!important;color:var(--bt-ink)!important;border-color:var(--bt-line)!important}\nbody.tg-dark input,body.tg-dark textarea,body.tg-dark select{background:var(--bt-soft)!important;color:var(--bt-ink)!important;border-color:var(--bt-line)!important;color-scheme:dark}\nbody.tg-dark input::placeholder,body.tg-dark textarea::placeholder{color:var(--bt-muted)!important}\nbody.tg-dark .belt-step-dot{background:var(--bt-card)!important;border-color:var(--bt-line)!important;color:var(--bt-ink)!important}\nbody.tg-dark .belt-step-state,body.tg-dark .notice,body.tg-dark .fee-status-banner{background:var(--bt-soft)!important;color:var(--bt-ink)!important;border-color:var(--bt-line)!important}\nbody.tg-dark .home-shortcuts .shortcut-icon,body.tg-dark .canva-kicker{color:#dfc17f!important}\nbody.tg-dark .student-nav .side-link.active{background:rgba(198,161,90,.2)!important;color:var(--bt-ink)!important}\nbody.tg-dark .student-nav .side-link.active .nav-icon{color:#dfc17f!important}\nbody.tg-dark .home-facts strong,body.tg-dark .home-greeting h2,body.tg-dark .belt-card strong{color:#fff!important}\nbody.tg-dark .portal-main .card .card{background:var(--bt-soft)!important;border-color:var(--bt-line)!important}\nbody.tg-dark .portal-main .item,body.tg-dark .portal-main .row{border-color:var(--bt-line)!important}\n</style>\n<style id=\"bt-student-ux-fix-v214\">\nhtml{min-height:100%;overflow-x:hidden;scroll-padding-top:16px;scroll-padding-bottom:calc(96px + env(safe-area-inset-bottom))}\nbody{min-width:320px;overflow-x:hidden}\nbutton,a,input,select,textarea{-webkit-tap-highlight-color:transparent}\nbutton,a{touch-action:manipulation}\nbutton:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid rgba(196,154,66,.55)!important;outline-offset:3px!important}\n.portal-main{min-width:0}\n.portal-main>*{min-width:0;max-width:100%}\n.portal-main .card,.portal-main section{overflow-wrap:anywhere}\n.portal-main p,.portal-main small,.portal-main .item,.portal-main .row{overflow-wrap:anywhere}\n.student-nav .side-link[aria-current=\"page\"]{font-weight:850!important}\n.student-nav .side-link{min-height:48px!important}\n@media(max-width:759px){\n body.in-dashboard #dash{padding-bottom:calc(82px + env(safe-area-inset-bottom))!important}\n body.in-dashboard .portal-shell{padding-bottom:calc(90px + env(safe-area-inset-bottom))!important}\n body.in-dashboard .student-nav{padding-bottom:calc(8px + env(safe-area-inset-bottom))!important;min-height:66px!important}\n body.in-dashboard .student-nav .side-link{min-height:48px!important;padding-top:5px!important;padding-bottom:5px!important}\n body.in-dashboard .portal-main{padding-left:max(12px,env(safe-area-inset-left))!important;padding-right:max(12px,env(safe-area-inset-right))!important}\n body.in-dashboard .student-page-title h1{overflow-wrap:anywhere}\n body.in-dashboard .overview-main{align-items:flex-start}\n body.in-dashboard .home-facts,body.in-dashboard .overview-facts{grid-template-columns:repeat(2,minmax(0,1fr))}\n body.in-dashboard .home-shortcuts{grid-template-columns:repeat(2,minmax(0,1fr))}\n body.in-dashboard .student-nav .side-link span:last-child{max-width:100%;overflow:hidden;text-overflow:ellipsis}\n}\n@media(max-width:360px){\n body.in-dashboard .student-nav .side-link{font-size:8px!important}\n body.in-dashboard .student-nav .nav-icon{font-size:16px!important}\n body.in-dashboard .student-top-actions{gap:4px}\n body.in-dashboard .top-logout{font-size:10px!important}\n}\n@media(min-width:760px){\n body.in-dashboard #dash{min-height:100vh}\n body.in-dashboard .portal-shell{align-items:start}\n body.in-dashboard .student-nav{z-index:5}\n}\n@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto!important}*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}\n</style></head><body><main class=\"wrap\"><header class=\"brand\"><div class=\"logo\">BT</div><div class=\"brand-copy\"><small>OFFICIAL STUDENT PORTAL</small><h1>BIRUK TAEKWONDO ACADEMY</h1><p>Train with purpose. Progress with confidence.</p></div><span class=\"brand-seal\" aria-hidden=\"true\">🥋</span></header><section class=\"portal-welcome\"><div class=\"portal-welcome-kicker\">WELCOME TO YOUR ACADEMY</div><h2>Your training journey, all in one place.</h2><p>Securely access your student profile, membership fees, belt progress and examination results.</p><div class=\"portal-features\"><span>🏅 Belt progress</span><span>💳 Fee status</span><span>📋 Exam results</span></div></section><section id=\"login\" class=\"card portal-auth-card\">\n  <div class=\"auth-kicker\">STUDENT ACCESS</div>\n  <h2>Welcome back</h2>\n  <p class=\"auth-subtitle\">Continue with the Telegram account your academy has linked to your student profile.</p>\n  <button id=\"telegramContinueBtn\" class=\"telegram-primary\" type=\"button\"><span class=\"tg-mark\">➤</span><span>Continue with Telegram</span></button>\n  <p id=\"loginError\" class=\"error\" role=\"status\" aria-live=\"polite\"></p>\n  <a class=\"telegram-bot-link\" href=\"https://t.me/BirukTaekwondoAcademyBot\" target=\"_blank\" rel=\"noopener\">Open Biruk Taekwondo Academy bot</a>\n  <p class=\"login-trustline\">One-tap access inside Telegram · Your student record stays private</p>\n  <div class=\"auth-divider\"><span>OTHER SIGN-IN OPTIONS</span></div>\n  <button id=\"studentCodeToggleBtn\" class=\"student-code-toggle\" type=\"button\" aria-expanded=\"false\">Use Student ID &amp; PIN</button>\n  <div id=\"studentCodeAccess\" class=\"student-code-access hidden\">\n    <label class=\"field\" for=\"sid\">Student ID</label>\n    <input id=\"sid\" inputmode=\"numeric\" maxlength=\"5\" autocomplete=\"username\" autocapitalize=\"off\" spellcheck=\"false\" aria-label=\"Five-digit Student ID\" placeholder=\"Five-digit Student ID\" required>\n    <label class=\"field\" for=\"pin\">PIN</label>\n    <div class=\"pin-input-wrap\">\n      <input id=\"pin\" inputmode=\"numeric\" type=\"password\" maxlength=\"8\" autocomplete=\"current-password\" enterkeyhint=\"done\" aria-label=\"4 to 8 digit PIN\" placeholder=\"4–8 digit PIN\" required>\n      <button id=\"pinToggle\" type=\"button\" aria-label=\"Show PIN\" aria-pressed=\"false\">Show</button>\n    </div>\n    <button id=\"loginBtn\" type=\"button\">Login securely</button>\n    <p class=\"muted login-guidance\">For students who have already activated a PIN or have not linked their Telegram account yet.</p>\n    <div class=\"auth-divider\"><span>FIRST TIME HERE?</span></div>\n    <button class=\"secondary\" id=\"activateShow\" type=\"button\">Create your student PIN</button>\n    <p class=\"auth-help\">Your Student ID is provided after academy approval. Need to register? <a href=\"https://t.me/BirukTaekwondoAcademyBot\" target=\"_blank\" rel=\"noopener\">Start in the academy bot</a>.</p>\n  </div>\n</section><section id=\"activate\" class=\"card hidden portal-auth-card\"><div class=\"auth-kicker\">SECURE ACCOUNT SETUP</div><h2>Create your student PIN</h2><p class=\"muted\">Use the Student ID assigned by the academy and the phone number registered with your application. You do not need an SMS code.</p><label class=\"field\">Student ID</label><input id=\"asid\" inputmode=\"numeric\" maxlength=\"5\" placeholder=\"Five-digit Student ID\"><label class=\"field\">Registered phone number</label><input id=\"aphone\" type=\"tel\" inputmode=\"tel\" placeholder=\"Phone number registered with academy\"><label class=\"field\">Create 4–8 digit PIN</label><input id=\"apin\" type=\"password\" inputmode=\"numeric\" maxlength=\"8\" placeholder=\"New PIN\"><label class=\"field\">Confirm PIN</label><input id=\"aconfirm\" type=\"password\" inputmode=\"numeric\" maxlength=\"8\" placeholder=\"Enter PIN again\"><button id=\"activateBtn\">Create PIN</button><p id=\"activateError\" class=\"error\"></p><div class=\"auth-help\">Your Student ID is provided after your application is approved by academy staff.</div><button class=\"secondary\" id=\"backBtn\">← Back to student login</button></section><section id=\"dash\" class=\"hidden\"><div class=\"portal-shell\"><aside id=\"studentSideNav\" class=\"student-nav\"><div class=\"student-nav-brand\"><span class=\"student-nav-mark\">BT</span><span>ACADEMY</span></div><button type=\"button\" data-view=\"home\" class=\"side-link active\"><span class=\"nav-icon\">⌂</span><span>Home</span></button><button type=\"button\" data-view=\"belts\" class=\"side-link\"><span class=\"nav-icon\">◈</span><span>Belts</span></button><button type=\"button\" data-view=\"fees\" class=\"side-link\"><span class=\"nav-icon\">◈</span><span>Fees</span></button><button type=\"button\" data-view=\"exams\" class=\"side-link\"><span class=\"nav-icon\">▤</span><span>Exams</span></button></aside><div id=\"drawerBackdrop\" class=\"drawer-backdrop\"></div><main class=\"portal-main\"><header class=\"student-topbar\"><div class=\"student-brand\"><span class=\"student-brand-mark\">BT</span><span><strong>BIRUK TAEKWONDO</strong><small>STUDENT PORTAL</small></span></div><div class=\"student-top-actions\"><button id=\"refreshPortalBtn\" type=\"button\" class=\"top-action\" aria-label=\"Refresh student information\">↻</button><button id=\"sideLogout\" type=\"button\" class=\"top-logout\">Log out</button></div></header><button id=\"menuToggle\" type=\"button\" class=\"hidden\">Menu</button><div class=\"student-page-title\"><span>STUDENT AREA</span><h1 id=\"mobilePageTitle\">Home</h1></div><button id=\"backButton\" class=\"back-button hidden\" type=\"button\">← Back</button><section id=\"studentOverview\" class=\"student-overview\">\n  <div class=\"home-intro\">\n    <div class=\"home-greeting\"><span class=\"eyebrow\">YOUR ACADEMY</span><h2>Good to see you, <strong id=\"name\">Student</strong></h2><p id=\"id\">Student ID</p></div>\n    <div class=\"belt-card\"><span>CURRENT BELT</span><strong id=\"belt\">Not recorded</strong></div>\n  </div>\n  <div class=\"home-facts\">\n    <div><span>MEMBER SINCE</span><strong id=\"memberSince\">Not recorded</strong></div>\n    <div><span>COACH</span><strong id=\"coachName\">Not assigned</strong></div>\n    <div><span>NEXT GRADING</span><strong id=\"nextGrading\">Not scheduled</strong></div>\n  </div>\n</section><section id=\"homeFeeCard\" class=\"card home-fee\"><div class=\"fee-card-head\"><div><span class=\"eyebrow\">MEMBERSHIP</span><h2>My monthly fee</h2></div><span class=\"status-pill\" id=\"homeFeeStatus\">Loading</span></div><div class=\"home-fee-period\" id=\"homeFeePeriod\">Current billing period</div><div class=\"home-fee-due\" id=\"homeFeeDue\">Payment information will appear here.</div><div id=\"homeFeeDays\" class=\"home-fee-days\">Payment schedule</div><button id=\"homeFeeBtn\" class=\"primary fee-action\" type=\"button\">View payment details <span>→</span></button></section><section id=\"nextSessionCard\" class=\"card\">\n  <div class=\"next-session-card\">\n    <div class=\"session-icon\">◷</div>\n    <div class=\"session-copy\">\n      <span class=\"canva-kicker\">YOUR TRAINING</span>\n      <h2>Training schedule</h2>\n      <p id=\"sessionGroup\">Your training group has not been assigned yet.</p>\n      <p id=\"sessionDetails\" class=\"session-detail\">Your schedule will appear here when academy staff publishes it.</p>\n      <p id=\"sessionCoach\" class=\"muted\">Coach details will appear when assigned.</p>\n    </div>\n  </div>\n</section><section id=\"homeShortcutsCard\" class=\"card\">\n  <span class=\"canva-kicker\">QUICK ACCESS</span>\n  <div class=\"home-shortcuts\">\n    <button id=\"homeBeltBtn\" type=\"button\"><span class=\"shortcut-icon\">◈</span><span>Belt path</span></button>\n    <button id=\"homeProfileBtn\" type=\"button\"><span class=\"shortcut-icon\">◎</span><span>Profile</span></button>\n    <button id=\"homeFeesBtn\" type=\"button\"><span class=\"shortcut-icon\">▣</span><span>Fees</span></button>\n    <button id=\"homeExamsBtn\" type=\"button\"><span class=\"shortcut-icon\">▤</span><span>Exams</span></button>\n  </div>\n</section><section class=\"card hidden\" id=\"academyNav\"><h2>My academy</h2><div class=\"nav\"><button id=\"profileBtn\">Profile</button><button id=\"feeBtn\">Monthly fee</button><button id=\"examBtn\">Exam results</button><button id=\"logoutBtn\" class=\"secondary\">Log out</button></div></section><section id='changePin' class='card hidden'><h2>Change my PIN</h2><p class='muted'>Verify your current PIN and choose a new 4–8 digit PIN.</p><form id='pinChangeForm'><label>Current PIN</label><input id='currentPin' type='password' inputmode='numeric' maxlength='8' required><label>New PIN</label><input id='newPin' type='password' inputmode='numeric' maxlength='8' required><label>Confirm new PIN</label><input id='confirmPin' type='password' inputmode='numeric' maxlength='8' required><button class='primary' type='submit'>Update PIN securely</button><p id='pinChangeMsg' class='small' aria-live='polite'></p></form></section><section id='editProfile' class='card hidden'><h2>Edit my profile</h2><p class='muted'>Update your personal and contact details. Belt rank, branch and membership status are managed by academy staff.</p><form id='profileEditForm'><label>Full name</label><input id='editName' maxlength='100' required><label>Phone number</label><input id='editPhone' type='tel' maxlength='20' required><label>Email</label><input id='editEmail' type='email' maxlength='120'><label>Date of birth</label><input id='editDob' type='date'><label>Gender</label><select id='editGender'><option value=''>Select gender</option><option value='MALE'>Male</option><option value='FEMALE'>Female</option><option value='OTHER'>Other</option></select><label>Emergency contact</label><input id='editEmergencyContact' maxlength='100'><label>Emergency phone</label><input id='editEmergencyPhone' maxlength='100'><button class='primary' type='submit'>Save profile changes</button><p id='profileEditMsg' class='small' aria-live='polite'></p></form></section><section id='profile' class='card hidden'><div class='section-heading'><div><span class='eyebrow'>YOUR INFORMATION</span><h2>My profile</h2></div></div><div class='profile-actions'><button type='button' id='openEditProfile' class='secondary'>Edit details</button></div><div class='profile-photo-panel'><div><img id='profilePhoto' class='profile-avatar hidden' alt='Student profile photo'><div id='profilePhotoFallback' class='profile-avatar profile-avatar-fallback'>BT</div></div><div class='profile-photo-copy'><strong>Profile photo</strong><p class='small'>Upload a clear photo for your academy identity.</p><input id='profilePhotoInput' type='file' accept='image/jpeg,image/png,image/webp'><button type='button' id='uploadProfilePhoto' class='primary'>Upload profile photo</button><p id='profilePhotoMsg' class='small' aria-live='polite'></p></div></div><h3 class='profile-section-title'>Personal information</h3><div id='profileData'></div></section><section id=\"emergencyCard\" class=\"card hidden\"><h2>Emergency contact</h2><div id=\"emergencyData\"></div></section><section id=\"belts\" class=\"card hidden\">\n  <span class=\"canva-kicker\">YOUR PROGRESSION</span>\n  <h2>Belt path</h2>\n  <p class=\"muted\">Your current rank and the academy's belt sequence, based on the belt recorded in your student profile.</p>\n  <div class=\"belt-path-head\"><span class=\"canva-kicker\">CURRENT RANK</span><strong id=\"beltCurrentLabel\">Not recorded</strong><p>Next level: <span id=\"beltNextLabel\">Not set by academy</span></p></div>\n  <div id=\"beltTimeline\" class=\"belt-path\" aria-live=\"polite\"><p class=\"muted\">Belt progress will appear here after your rank is recorded.</p></div>\n</section><section id=\"fees\" class=\"card hidden\"><h2>Monthly fee</h2><div id=\"feeData\" class=\"muted\"></div><div id=\"dueData\" class=\"small\" style=\"margin-top:10px\"></div><div id=\"paidNotice\" class=\"card hidden\" style=\"margin-top:12px\"></div><div id=\"paymentActionArea\"><section class=\"card\"><h2>Academy bank accounts</h2><div id=\"bankData\" class=\"muted\">No active bank accounts listed.</div></section><label class=\"field\">Amount paid (ETB)</label><input id=\"amount\" inputmode=\"numeric\" placeholder=\"Amount\"><label class=\"field\">Bank reference (optional)</label><input id=\"ref\" placeholder=\"Transaction reference\"><label class=\"field\">Receipt image or PDF</label><input id=\"file\" type=\"file\" accept=\"image/jpeg,image/png,image/webp,application/pdf\"><button id=\"uploadBtn\">Submit receipt for verification</button><p id=\"uploadMsg\" class=\"muted\"></p><p class=\"small\">A receipt is not confirmation of payment. Academy staff must verify it.</p></div><section class=\"card\"><h2>Payment history</h2><div id=\"paymentHistory\" class=\"muted\">Loading payment history…</div></section></section><section id=\"exams\" class=\"card hidden\">\n  <span class=\"canva-kicker\">ACADEMY ASSESSMENT</span>\n  <h2>Exam results</h2>\n  <div class=\"fee-status-banner\"><strong>Published results</strong><p>Your latest released examination result and coach feedback appear here.</p></div>\n  <button id=\"refreshExamResults\" class=\"secondary\" type=\"button\">Refresh results</button>\n  <div id=\"examData\" class=\"muted\">Results appear here after the academy releases them.</div>\n  <div class=\"auth-divider\"><span>AVAILABLE EXAMINATIONS</span></div>\n  <p class=\"muted\">Assigned examinations remain available below. Your score stays private until results are released.</p>\n  <button id=\"refreshExams\" class=\"secondary\" type=\"button\">Refresh available exams</button>\n  <div id=\"examList\" class=\"muted\">Loading available exams…</div>\n  <div id=\"examTake\" class=\"hidden\"></div>\n</section></main></div></section><p class=\"small\" style=\"text-align:center;margin-top:18px\">Secure access • Biruk Taekwondo Academy</p></main><script src=\"https://telegram.org/js/telegram-web-app.js\"></script><script>let token='';const $=x=>document.getElementById(x);function page(x){['login','activate','dash'].forEach(y=>$(y).classList.add('hidden'));$(x).classList.remove('hidden');document.body.classList.toggle('in-dashboard',x==='dash')}function headers(){return token?{'Authorization':'Bearer '+token}:{}}async function call(url,opt={}){const r=await fetch(url,{...opt,headers:{...(opt.headers||{}),...headers()}});let d={};try{d=await r.json()}catch{}if(!r.ok||d.success===false)throw Error(d.error||'Request failed');return d}function renderRows(target,items){const root=$(target);root.replaceChildren();items.forEach(v=>{if(v[1]===undefined||v[1]===null||String(v[1])==='')return;const row=document.createElement('div');row.className='row';const a=document.createElement('span'),b=document.createElement('strong');a.textContent=v[0];b.textContent=String(v[1]);row.append(a,b);root.append(row)})}\nfunction formatStudentDate(value){\n if(!value)return '';\n const date=new Date(String(value));\n if(Number.isNaN(date.getTime()))return String(value);\n return new Intl.DateTimeFormat(undefined,{day:'numeric',month:'short',year:'numeric'}).format(date);\n}\nfunction populateCanvaHome(student,data){\n const fee=(data&&data.feeStatus)||{};\n const set=(id,value,fallback)=>{const el=$(id);if(el)el.textContent=value?String(value):fallback};\n set('memberSince',formatStudentDate(student.joinedAt),'Not recorded');\n set('coachName',student.coach,'Not assigned');\n set('nextGrading',formatStudentDate(student.nextGradingDate),'Not scheduled');\n set('sessionGroup',student.trainingGroup,'Your training group has not been assigned yet.');\n const schedule=[student.trainingDays,student.classTime].filter(Boolean).join(' · ');\n set('sessionDetails',schedule,'Your schedule will appear here when academy staff publishes it.');\n set('sessionCoach',student.coach?'Coach: '+student.coach:'Coach details will appear when assigned.','Coach details will appear when assigned.');\n const feeStatus=String(fee.status||'').toUpperCase();\n set('status',feeStatus==='PAID'?'Paid':feeStatus==='PENDING'?'Under review':feeStatus==='UNPAID'?'Due':fee.status,'Not available');\n}\nfunction renderBeltTimeline(currentBelt,nextBelt){\n const root=$('beltTimeline');if(!root)return;\n root.replaceChildren();\n const levels=['WHITE','YELLOW','GREEN','BLUE','RED','BLACK'];\n const labels=['White belt','Yellow belt','Green belt','Blue belt','Red belt','Black belt'];\n const current=String(currentBelt||'').toUpperCase().replace(/BELT/g,'').trim();\n const index=levels.findIndex(level=>current.includes(level));\n const currentLabel=$('beltCurrentLabel'),nextLabel=$('beltNextLabel');\n if(currentLabel)currentLabel.textContent=currentBelt||'Not recorded';\n if(nextLabel)nextLabel.textContent=nextBelt||(index>=0&&index<levels.length-1?labels[index+1]:(index===levels.length-1?'Highest listed rank':'Not set by academy'));\n if(index<0){\n  const note=document.createElement('p');note.className='muted';note.textContent='Your belt progress will appear here after academy staff records your current rank.';root.append(note);return;\n }\n levels.forEach((level,i)=>{\n  const state=i<index?'completed':i===index?'current':'upcoming';\n  const item=document.createElement('div');item.className='belt-step '+state;\n  const dot=document.createElement('span');dot.className='belt-step-dot';dot.textContent=state==='completed'?'✓':state==='current'?'●':'';\n  const label=document.createElement('div');label.className='belt-step-label';\n  const title=document.createElement('strong');title.textContent=labels[i];\n  const sub=document.createElement('small');sub.textContent=state==='current'?'Your recorded rank':state==='completed'?'Previous level in the academy sequence':'Upcoming level';\n  label.append(title,sub);\n  const status=document.createElement('span');status.className='belt-step-state';status.textContent=state==='completed'?'COMPLETED':state==='current'?'CURRENT':'UPCOMING';\n  item.append(dot,label,status);root.append(item);\n });\n}\nasync function enter(){const d=await call('/student/me');const s=d.student;$('editName').value=s.name||'';$('editPhone').value=s.phone||'';$('editEmail').value=s.email||'';$('editDob').value=s.dateOfBirth||'';$('editGender').value=s.gender||'';$('editEmergencyContact').value=s.emergencyContact||s.guardianName||'';$('editEmergencyPhone').value=s.emergencyPhone||s.guardianPhone||'';const initials=String(s.name||'BT').trim().split(/\\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase();$('profilePhotoFallback').textContent=initials;loadProfilePhoto();$('name').textContent=s.name||'Student';$('id').textContent='Student ID: '+s.studentId;$('belt').textContent=s.currentBelt||'Belt not set';$('status').textContent=s.status||'—';$('phone').textContent=s.phone||'—';populateCanvaHome(s,d);renderBeltTimeline(s.currentBelt,s.nextBelt);renderRows('profileData',[['Full name',s.name],['Student ID',s.studentId],['Age',s.dateOfBirth?(()=>{const d=new Date(s.dateOfBirth+'T00:00:00'),n=new Date();let v=n.getFullYear()-d.getFullYear();if(n.getMonth()<d.getMonth()||(n.getMonth()===d.getMonth()&&n.getDate()<d.getDate()))v--;return v>=0?v+' years':'Not available'})():'Not provided'],['Phone',s.phone],['Date of birth',s.dateOfBirth],['Gender',s.gender],['Current belt',s.currentBelt||'Not recorded'],['Belt rank',s.beltRank||s.rank||'Not recorded'],['Next belt',s.nextBelt||'Not set by academy'],['Branch',s.branch||'Not recorded'],['Joined',s.joinedAt||'Not recorded'],['Email',s.email||'Not recorded'],['Coach / instructor',s.coach||'Not recorded'],['Training days',s.trainingDays||'Not recorded'],['Class time',s.classTime||'Not recorded'],['Additional notes',s.notes||'—']]);renderRows('emergencyData',[['Emergency contact',s.emergencyContact||s.guardianName],['Emergency phone',s.emergencyPhone||s.guardianPhone]]);$('feeData').textContent=d.feeStatus.details||d.feeStatus.status;const feeState=String(d.feeStatus.status||'').toUpperCase();updateFeeCountdown(d,feeState);$('homeFeeStatus').textContent=feeState==='PAID'?'Paid':feeState==='PENDING'?'Under review':feeState==='UNPAID'?'Payment due':(feeState||'Unavailable');$('homeFeeStatus').className='status-pill '+(feeState==='PAID'?'paid':feeState==='PENDING'?'pending':feeState==='UNPAID'?'due':'');$('homeFeePeriod').textContent=d.feeStatus.currentPeriod?'Billing period: '+d.feeStatus.currentPeriod:'Your current billing period';$('homeFeeDue').textContent=d.feeStatus.nextPaymentDate?'Next payment due: 1 '+d.feeStatus.nextPaymentDate.monthName+' '+d.feeStatus.nextPaymentDate.year:d.feeStatus.currentDueDate?'Due date: 1 '+(d.feeStatus.currentDueDate.monthName||'')+' '+(d.feeStatus.currentDueDate.year||''):'Check your monthly fee details below.';$('paymentActionArea').classList.toggle('hidden',feeState!=='UNPAID');$('paidNotice').classList.toggle('hidden',feeState==='UNPAID');$('paidNotice').textContent=feeState==='PAID'?'✓ You have paid for this month. Thank you!':feeState==='PENDING'?'Your payment receipt has been received and is awaiting staff verification. Please do not submit another payment.':'Payment is unavailable until your fee status is confirmed. Please contact academy staff.';$('dueData').textContent=d.feeStatus.nextPaymentDate?'Next payment due: 1 '+d.feeStatus.nextPaymentDate.monthName+' '+d.feeStatus.nextPaymentDate.year:'Current period: '+d.feeStatus.currentPeriod+' • Due date: 1 '+(d.feeStatus.currentDueDate?.monthName||'')+' '+(d.feeStatus.currentDueDate?.year||'');if(d.paymentAccounts&&d.paymentAccounts.length){renderRows('bankData',d.paymentAccounts.flatMap((a,i)=>[['Bank '+(i+1),a.bankName],['Account name',a.accountName],['Account number',a.accountNumber],[' ', '']]))}else{$('bankData').textContent='No active academy bank account is currently available. Please contact staff.'}const history=$('paymentHistory');history.replaceChildren();if(!d.paymentHistory||!d.paymentHistory.length){history.textContent='No payment submissions found.'}else d.paymentHistory.forEach(p=>{const el=document.createElement('div');el.className='item';const h=document.createElement('strong');h.textContent=p.billingPeriod||'Fee payment';const detail=document.createElement('div');detail.className='small';detail.textContent=[p.amount!==null?'Amount: '+p.amount+' '+(p.currency||'ETB'):'Amount not recorded',p.submittedAt?'Submitted: '+p.submittedAt:'',p.bankReference?'Reference: '+p.bankReference:''].filter(Boolean).join(' • ');const status=document.createElement('div');status.textContent='Status: '+p.status;el.append(h,detail,status);if(p.reviewedAt){const reviewed=document.createElement('div');reviewed.className='small';reviewed.textContent='Reviewed: '+p.reviewedAt;el.append(reviewed)}if(p.reviewNote){const note=document.createElement('div');note.className='small';note.textContent='Staff note: '+p.reviewNote;el.append(note)}history.append(el)});page('dash');tab('home')}async function login(id,pin){const d=await call('/student/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({studentId:id,pin})});token=d.token;await enter()}$('pinToggle').onclick=()=>{const visible=$('pin').type==='text';$('pin').type=visible?'password':'text';$('pinToggle').textContent=visible?'Show':'Hide';$('pinToggle').setAttribute('aria-pressed',String(!visible));$('pinToggle').setAttribute('aria-label',visible?'Show PIN':'Hide PIN');$('pin').focus()};$('loginBtn').onclick=async()=>{try{$('loginError').textContent='';await login($('sid').value.trim(),$('pin').value.trim())}catch(e){$('loginError').textContent=e.message}};$('activateShow').onclick=()=>page('activate');$('backBtn').onclick=()=>page('login');$('activateBtn').onclick=async()=>{try{$('activateError').textContent='';const d=await call('/student/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({studentId:$('asid').value.trim(),phone:$('aphone').value.trim(),pin:$('apin').value.trim(),confirmPin:$('aconfirm').value.trim()})});token=d.token;await enter()}catch(e){$('activateError').textContent=e.message}};function updateFeeCountdown(d,feeState){const day=Number(d.ethiopianDate?.day||0),month=Number(d.ethiopianDate?.month||0),year=Number(d.ethiopianDate?.year||0),length=month===13?(year%4===3?6:5):30;const days=feeState==='PAID'?Math.max(0,length-day+1):Math.max(0,day-1);$('homeFeeDays').textContent=feeState==='PAID'?'Next payment in '+days+' day(s)':feeState==='UNPAID'?(days?'Overdue by '+days+' day(s)':'Due today'):'Payment schedule updates after staff review.';}async function loadProfilePhoto(){try{const r=await fetch('/student/profile-image',{headers:headers()});if(!r.ok)return;const blob=await r.blob(),next=URL.createObjectURL(blob);$('profilePhoto').src=next;$('profilePhoto').classList.remove('hidden');$('profilePhotoFallback').classList.add('hidden');if(window.__studentPhotoUrl)URL.revokeObjectURL(window.__studentPhotoUrl);window.__studentPhotoUrl=next;}catch(e){}}$('uploadProfilePhoto').onclick=async function(){const file=$('profilePhotoInput').files[0];if(!file){$('profilePhotoMsg').textContent='Choose a photo first.';return}const btn=this;btn.disabled=true;btn.textContent='Uploading…';$('profilePhotoMsg').textContent='';try{const form=new FormData();form.append('file',file);const d=await call('/student/profile-image',{method:'POST',body:form});$('profilePhotoMsg').textContent=d.message||'Photo updated.';await loadProfilePhoto();$('profilePhotoInput').value='';}catch(e){$('profilePhotoMsg').textContent=e.message;}finally{btn.disabled=false;btn.textContent='Upload profile photo';}};$('profileEditForm').onsubmit=async function(e){e.preventDefault();const b=this.querySelector('button[type=submit]');b.disabled=true;b.textContent='Saving…';$('profileEditMsg').textContent='';try{await call('/student/profile',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:$('editName').value,phone:$('editPhone').value,email:$('editEmail').value,dateOfBirth:$('editDob').value,gender:$('editGender').value,emergencyContact:$('editEmergencyContact').value,emergencyPhone:$('editEmergencyPhone').value})});$('profileEditMsg').textContent='Your profile was updated.';$('profileEditMsg').className='small ok';await enter();tab('profile')}catch(x){$('profileEditMsg').textContent=x.message;$('profileEditMsg').className='small error'}finally{b.disabled=false;b.textContent='Save profile changes'}};$('pinChangeForm').onsubmit=async function(e){e.preventDefault();const b=this.querySelector('button[type=submit]');b.disabled=true;b.textContent='Updating…';$('pinChangeMsg').textContent='';try{const d=await call('/student/settings/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({currentPin:$('currentPin').value,newPin:$('newPin').value,confirmPin:$('confirmPin').value})});$('pinChangeMsg').textContent=d.message;$('pinChangeMsg').className='small ok';this.reset()}catch(x){$('pinChangeMsg').textContent=x.message;$('pinChangeMsg').className='small error'}finally{b.disabled=false;b.textContent='Update PIN securely'}};function tab(show){\n $('academyNav').classList.add('hidden');\n $('backButton').classList.toggle('hidden',show!=='edit'&&show!=='pin');\n $('studentOverview').classList.toggle('hidden',show!=='home');\n $('homeFeeCard').classList.toggle('hidden',show!=='home');\n $('nextSessionCard').classList.toggle('hidden',show!=='home');\n $('homeShortcutsCard').classList.toggle('hidden',show!=='home');\n ['profile','emergencyCard','fees','exams','belts','editProfile','changePin'].forEach(id=>$(id).classList.add('hidden'));\n if(show==='profile'){$('profile').classList.remove('hidden');$('emergencyCard').classList.remove('hidden')}\n else if(show==='belts')$('belts').classList.remove('hidden');\n else if(show==='fees')$('fees').classList.remove('hidden');\n else if(show==='exams')$('exams').classList.remove('hidden');\n else if(show==='edit')$('editProfile').classList.remove('hidden');\n else if(show==='pin')$('changePin').classList.remove('hidden');\n document.querySelectorAll('.side-link').forEach(b=>{const active=b.dataset.view===(show==='edit'||show==='pin'?'profile':show);b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')});\n $('mobilePageTitle').textContent=show==='fees'?'Membership':show==='exams'?'Exam results':show==='belts'?'Belt path':show==='profile'?'My profile':show==='edit'?'Edit details':show==='pin'?'Security PIN':'Home';\n if(show==='exams'){loadStudentExamResults();loadStudentExams()}\n closeDrawer()\n}function closeDrawer(){$('studentSideNav').classList.remove('open');$('drawerBackdrop').classList.remove('show')}$('backButton').onclick=()=>tab('profile');$('profileBtn').onclick=()=>tab('profile');$('feeBtn').onclick=()=>tab('fees');$('menuToggle').onclick=()=>{$('studentSideNav').classList.toggle('open');$('drawerBackdrop').classList.toggle('show')};$('drawerBackdrop').onclick=closeDrawer;document.querySelectorAll('.side-link').forEach(b=>b.onclick=()=>tab(b.dataset.view));$('sideLogout').onclick=()=>$('logoutBtn').click();$('openEditProfile').onclick=()=>tab('edit');$('openPinChange').onclick=()=>tab('pin');\nasync function loadStudentExams(){const root=$('examList');root.replaceChildren();$('examTake').classList.add('hidden');root.textContent='Loading available exams…';try{const d=await call('/student/exams');root.replaceChildren();if(!d.exams.length){root.textContent='There are no available exams assigned to your belt at this time.';return}d.exams.forEach(function(x){const box=document.createElement('div');box.className='item';const h=document.createElement('strong');h.textContent=x.title;const p=document.createElement('div');p.className='small';p.textContent=x.status+' · Due '+new Date(x.closesAt).toLocaleString();const desc=document.createElement('p');desc.textContent=x.description||'';box.append(h,p,desc);if(x.status==='OPEN'){const b=document.createElement('button');b.textContent='Start exam';b.onclick=function(){beginStudentExam(x)};box.append(b)}else{const t=document.createElement('p');t.className='small';t.textContent='Opens '+new Date(x.opensAt).toLocaleString();box.append(t)}root.append(box)})}catch(e){root.textContent=e.message}}\nfunction beginStudentExam(exam){if(!exam.questions||!exam.questions.length){$('examList').textContent='Exam questions are not available yet.';return}const root=$('examTake');root.replaceChildren();root.classList.remove('hidden');const h=document.createElement('h3');h.textContent=exam.title;const due=document.createElement('p');due.className='small';due.textContent='Due: '+new Date(exam.closesAt).toLocaleString()+' · Total points: '+exam.totalPoints;root.append(h,due);exam.questions.forEach(function(q,index){const box=document.createElement('div');box.className='card';const title=document.createElement('strong');title.textContent=(index+1)+'. '+q.text+' ('+q.points+' points)';box.append(title);q.choices.forEach(function(choice,choiceIndex){const label=document.createElement('label');label.className='field';const radio=document.createElement('input');radio.type='radio';radio.name='answer_'+q.questionId;radio.value=String(choiceIndex);radio.style.width='auto';radio.style.marginRight='8px';label.append(radio,document.createTextNode(choice));box.append(label)});root.append(box)});const submit=document.createElement('button');submit.textContent='Submit exam';submit.onclick=async function(){if(!confirm('Submit your answers? You cannot submit this exam again.'))return;const answers=[];for(const q of exam.questions){const chosen=root.querySelector('input[name=\"answer_'+q.questionId+'\"]:checked');if(!chosen){alert('Please answer every question before submitting.');return}answers.push({questionId:q.questionId,choiceIndex:Number(chosen.value)})}submit.disabled=true;submit.textContent='Submitting…';try{const d=await call('/student/exams/'+encodeURIComponent(exam.examId),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({answers:answers})});root.replaceChildren();const msg=document.createElement('p');msg.className='ok';msg.textContent=d.message;root.append(msg);loadStudentExams()}catch(e){submit.disabled=false;submit.textContent='Submit exam';alert(e.message)}};root.append(submit);root.scrollIntoView({behavior:'smooth',block:'start'})}\nasync function loadStudentExamResults(){const root=$('examData');root.replaceChildren();root.textContent='Loading results…';try{const d=await call('/student/exam-results');root.replaceChildren();if(!d.results.length){root.textContent='No examination results have been published yet.';return}d.results.forEach(function(x){const el=document.createElement('div');el.className='item';const h=document.createElement('strong');h.textContent=x.examName;const p=document.createElement('div');p.className='small';p.textContent=[x.examDate,x.score!==null?'Score '+x.score+(x.maxScore!==null?'/'+x.maxScore:''):'',x.grade,x.result,x.belt].filter(Boolean).join(' • ');const c=document.createElement('div');c.textContent=x.comments||'';el.append(h,p,c);root.append(el)})}catch(e){root.textContent=e.message}}\n$('examBtn').onclick=()=>tab('exams');$('refreshExams').onclick=loadStudentExams;$('refreshExamResults').onclick=loadStudentExamResults;\n$('uploadBtn').onclick=async()=>{try{$('uploadMsg').textContent='';const f=$('file').files[0];if(!f)throw Error('Choose a payment receipt first');const form=new FormData();form.append('file',f);form.append('amount',$('amount').value);form.append('bankReference',$('ref').value);const d=await call('/student/payment-evidence',{method:'POST',body:form});$('uploadMsg').textContent=d.message||'Receipt submitted. Await staff verification.';const me=await call('/student/me');$('feeData').textContent=me.feeStatus.details||me.feeStatus.status}catch(e){$('uploadMsg').textContent=e.message}};$('logoutBtn').onclick=()=>{token='';$('pin').value='';page('login')};async function telegramAutoLogin(){\n const wa=window.Telegram&&window.Telegram.WebApp;\n if(!wa||!wa.initData){\n  $('loginError').textContent='For one-tap access, open this portal from the Biruk Taekwondo Academy bot in Telegram. You can also use your Student ID and PIN below.';\n  return false;\n }\n wa.ready();wa.expand();\n const syncTelegramChrome=()=>{\n  const p=wa.themeParams||{};\n  const root=document.documentElement;\n  const vars={ '--tg-theme-bg-color':p.bg_color,'--tg-theme-secondary-bg-color':p.secondary_bg_color,'--tg-theme-section-bg-color':p.section_bg_color||p.secondary_bg_color,'--tg-theme-text-color':p.text_color,'--tg-theme-hint-color':p.hint_color,'--tg-theme-link-color':p.link_color,'--tg-theme-button-color':p.button_color,'--tg-theme-button-text-color':p.button_text_color,'--tg-theme-section-separator-color':p.section_separator_color };\n  Object.entries(vars).forEach(([key,value])=>{if(value)root.style.setProperty(key,value)});\n  document.body.classList.toggle('tg-dark',wa.colorScheme==='dark');\n  root.style.colorScheme=wa.colorScheme==='dark'?'dark':'light';\n  try{\n   if(wa.setHeaderColor)wa.setHeaderColor(p.header_bg_color||p.bg_color||'#142b46');\n   if(wa.setBackgroundColor)wa.setBackgroundColor(p.bg_color||'#f5f7fa');\n   if(wa.setBottomBarColor)wa.setBottomBarColor(p.bottom_bar_bg_color||p.secondary_bg_color||p.bg_color||'#ffffff');\n  }catch(e){}\n };\n syncTelegramChrome();if(wa.onEvent)wa.onEvent('themeChanged',syncTelegramChrome);\n const btn=$('telegramContinueBtn');\n if(btn){btn.disabled=true;btn.textContent='Verifying Telegram account…'}\n $('loginError').textContent='Verifying your Telegram account…';\n try{\n  const d=await call('/student/auth/telegram',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({initData:wa.initData})});\n  token=d.token;await enter();$('loginError').textContent='';return true;\n }catch(e){\n  $('loginError').textContent='This Telegram account could not be linked to a student profile. Use Student ID & PIN below, or ask academy staff to link it. '+(e.message||'');\n  return false;\n }finally{\n  if(btn){btn.disabled=false;btn.innerHTML='<span class=\"tg-mark\">➤</span><span>Continue with Telegram</span>'}\n }\n}$('telegramContinueBtn').onclick=()=>telegramAutoLogin();$('studentCodeToggleBtn').onclick=()=>{const open=$('studentCodeAccess').classList.toggle('hidden')===false;$('studentCodeToggleBtn').setAttribute('aria-expanded',String(open));$('studentCodeToggleBtn').textContent=open?'Hide Student ID & PIN':'Use Student ID & PIN';if(open)$('sid').focus()};$('homeBeltBtn').onclick=()=>tab('belts');$('homeProfileBtn').onclick=()=>tab('profile');$('homeFeesBtn').onclick=()=>tab('fees');$('homeExamsBtn').onclick=()=>tab('exams');$('homeFeeBtn').onclick=()=>tab('fees');$('refreshPortalBtn').onclick=async function(){const b=this;b.disabled=true;b.textContent='Refreshing…';try{await enter()}catch(e){alert(e.message)}finally{b.disabled=false;b.textContent='Refresh'}};telegramAutoLogin();</script></body></html>";
const ADMIN_PORTAL_HTML = "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><script src=\"https://telegram.org/js/telegram-web-app.js\"></script><title>Biruk Academy Admin</title><style>:root{--navy:#142b46;--gold:#c49a42;--ink:#1d2939;--muted:#667085;--line:#e5e9ef}*{box-sizing:border-box}body{margin:0;background:#f6f7f9;color:var(--ink);font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}.wrap{max-width:640px;margin:0 auto;padding:14px 13px 35px}.brand{background:#fff;color:var(--navy);padding:17px;border:1px solid var(--line);border-top:3px solid var(--gold);border-radius:9px;text-align:left;box-shadow:none}.logo{width:38px;height:38px;border:1px solid var(--gold);border-radius:8px;display:grid;place-items:center;margin:0 0 9px;color:var(--navy);font-weight:800;font-size:14px}.brand h1{font-size:17px;line-height:1.3;margin:0;color:var(--navy)}.brand p{color:var(--muted);margin:4px 0 0;font-size:13px}.card{background:#fff;border:1px solid var(--line);border-radius:9px;padding:15px;margin-top:10px;box-shadow:none}.card h2{font-size:16px;margin:0 0 11px;color:var(--navy)}.field{display:block;font-size:12px;font-weight:650;color:#475467;margin:12px 0 5px}input,textarea,select{display:block;width:100%;min-height:42px;padding:10px 11px;border:1px solid #d0d5dd;border-radius:7px;background:#fff;color:var(--ink);font:14px system-ui}input:focus,textarea:focus,select:focus{outline:2px solid #c49a4230;border-color:var(--gold)}button{cursor:pointer;width:100%;min-height:42px;padding:10px 12px;border:1px solid var(--navy);border-radius:7px;background:var(--navy);color:#fff;font-size:13px;font-weight:650;margin-top:9px;box-shadow:none}.secondary{background:#fff;color:var(--navy);border-color:#d0d5dd;box-shadow:none}.muted{color:var(--muted);font-size:13px}.error{color:#b42318;margin-top:9px}.hidden{display:none!important}.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid #eef0f3}.row:last-child{border:0}.nav{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.nav button{margin:0}.small{font-size:12px;color:var(--muted)}.item{padding:11px 0;border-bottom:1px solid #eef0f3}.item:last-child{border:0}.card .card{background:#fafbfc;border-color:#edf0f3;border-radius:7px;box-shadow:none}#dash{min-width:0}@media(min-width:560px){.wrap{padding-top:20px}.card{padding:17px}.brand{padding:20px}}.tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:12px 0}.tabs button{margin:0}.tabs button.active{background:#fff;color:var(--navy);border-color:var(--gold)}.panel{margin-top:8px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.stat{font-size:24px;font-weight:750;color:var(--navy);margin-top:4px}.notice{padding:11px 13px;background:#fff;border:1px solid var(--line);border-radius:8px;color:var(--muted)}.notice.ok{border-color:#b7dfc5;color:#166534}.notice.error{border-color:#fecdca;color:#b42318}.actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:10px}.actions button{margin:0}.primary{background:var(--navy);color:#fff}.danger{background:#fff;color:#b42318;border-color:#fecdca}.back-button{width:auto;min-width:88px;min-height:42px;margin:0 0 12px;background:#fff;color:var(--navy);border:1px solid var(--line);text-align:left;padding:9px 14px}.item{padding:12px 0;border-bottom:1px solid #eef0f3}.item:last-child{border-bottom:0}@media(min-width:560px){.tabs{grid-template-columns:repeat(3,minmax(0,1fr))}.grid{grid-template-columns:repeat(4,minmax(0,1fr))}}:root{color-scheme:light;--navy:#173454;--navy2:#24496f;--gold:#c49a45;--ink:#243449;--muted:#718096;--line:#e3eaf2;--page:#f2f6fb;--surface:#fff;--soft:#f7f9fc}html{background:var(--page)}body{background:linear-gradient(180deg,#edf3fa 0,#f6f8fb 230px,var(--page) 100%);color:var(--ink);font-family:system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;-webkit-font-smoothing:antialiased}.brand,header{background:linear-gradient(135deg,#173454,#24496f);color:#fff;border-color:#c49a45}.brand{border-radius:16px;padding:21px 19px;box-shadow:0 8px 24px #17345418}.brand h1,header h1{color:#fff}.brand p,header p{color:#d7e2ed}.logo{border-color:#d9b86f;color:#f1d28d;background:#ffffff12;border-radius:12px}.card{background:#fff;border:1px solid var(--line);border-radius:13px;box-shadow:0 3px 12px #1d35570a;padding:16px}.card h2,.panel h2{color:var(--navy);font-weight:800}.muted,.small{color:var(--muted)}button{min-height:45px;border-radius:9px;font-weight:700;box-shadow:0 2px 8px #17345410}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #c49a4566;outline-offset:2px}button:disabled{opacity:.55}.secondary,.back-button{background:#fff;color:var(--navy);border:1px solid #d6e0eb;box-shadow:none}.back-button{min-width:104px;text-align:left}.nav button{background:#fff;color:var(--navy);border:1px solid var(--line);text-align:left;min-height:52px}.nav button:active,.nav button:focus-visible{border-color:var(--gold)}.tabs button.active,.primary{background:var(--navy)!important;color:#fff!important;border-color:var(--navy)!important;box-shadow:0 3px 9px #17345418!important}.stat{color:var(--navy);font-size:26px;font-weight:800;letter-spacing:-.5px}.grid{gap:9px}.actions{gap:9px}.row,.item{border-color:#edf1f6;padding-top:12px;padding-bottom:12px}input,textarea,select{min-height:45px;border:1px solid #d5deea;border-radius:9px;padding:11px 12px;background:#fff;color:var(--ink)}input:focus,textarea:focus,select:focus{outline:3px solid #c49a4526;border-color:var(--gold)}.field,label{color:#42556c;font-weight:700}.notice{border-radius:10px;padding:12px 14px;background:#fff;border-color:var(--line)}.notice.ok{background:#f0fbf5;border-color:#b7e1ce;color:#176b4b}.notice.error{background:#fff5f4;border-color:#f3c9c5;color:#a52e2e}.danger{background:#fff5f4;color:#a52e2e;border-color:#f1c9c6}.card .card{background:var(--soft);border-color:#e9eef5;box-shadow:none}@media(max-width:480px){.wrap{padding-left:13px;padding-right:13px}.brand{padding:18px}.card{padding:14px}.nav,.grid,.actions{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;overflow:visible}.tabs button{white-space:normal;min-width:0;min-height:46px}}@media(min-width:650px){.wrap{padding-top:22px}.grid{grid-template-columns:repeat(4,minmax(0,1fr))}}\n:root{--portal-navy:#173454;--portal-gold:#c49a45;--portal-page:#f4f6fa;--portal-line:#e6ebf1;--portal-ink:#253449;--portal-muted:#718096;--sidebar-width:252px}\nhtml,body{min-height:100%;background:var(--portal-page)}\nbody{padding-top:72px;background:var(--portal-page);color:var(--portal-ink);font-size:14px}\n.portal-header{position:fixed;z-index:50;inset:0 0 auto 0;height:72px;display:flex;align-items:center;gap:16px;padding:0 26px;background:#fff;color:var(--portal-ink);border:0;border-bottom:1px solid var(--portal-line);box-shadow:0 2px 10px #172b4508}\n.header-title{display:flex;flex-direction:column;gap:1px}.header-title small{font-size:10px;letter-spacing:1.25px;font-weight:800;color:var(--portal-muted)}.header-title h1{margin:0;color:var(--portal-navy);font-size:19px;line-height:1.25;font-weight:750}\n.header-meta{margin-left:auto;display:flex;align-items:center;gap:8px;color:var(--portal-muted);font-size:12px;font-weight:650}\n.online-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#20a36b;box-shadow:0 0 0 3px #20a36b18}\n.menu-toggle{display:none;width:40px;min-width:40px;height:40px;min-height:40px;margin:0;padding:0;border:1px solid var(--portal-line);border-radius:9px;background:#fff;color:var(--portal-navy);font-size:19px;box-shadow:none}\n.wrap{width:auto;max-width:none;margin:0 0 0 var(--sidebar-width);padding:26px 30px 48px}\n#state{max-width:100%;margin-bottom:18px}\n.tabs{position:fixed;z-index:45;top:72px;bottom:0;left:0;width:var(--sidebar-width);display:flex;flex-direction:column;align-items:stretch;gap:5px;padding:22px 14px 16px;background:#fff;border:0;border-right:1px solid var(--portal-line);border-radius:0;box-shadow:3px 0 18px #1b355008;overflow-y:auto}\n.nav-section-label{padding:4px 12px 8px;color:#98a4b5;font-size:10px;font-weight:800;letter-spacing:1.15px}\n.nav-section-spaced{margin-top:18px}\n#tabs button{width:100%;display:flex;align-items:center;justify-content:flex-start;gap:12px;min-height:44px;margin:0;padding:10px 12px;border:1px solid transparent;border-radius:9px;background:transparent;color:#526176;text-align:left;font-size:13px;font-weight:650;box-shadow:none}\n#tabs button:hover{background:#f5f7fa;color:var(--portal-navy)}\n#tabs button.active{background:#edf2f8!important;color:var(--portal-navy)!important;border-color:#e1e9f2!important;box-shadow:inset 3px 0 0 var(--portal-gold)!important}\n.nav-icon{display:inline-flex;width:22px;height:22px;align-items:center;justify-content:center;border-radius:6px;background:#f0f3f7;color:var(--portal-navy);font-size:15px;flex:0 0 22px}\n#tabs button.active .nav-icon{background:#fff1d2;color:#8c641c}\n.sidebar-footer{margin-top:auto;padding:15px 10px 5px;border-top:1px solid var(--portal-line);color:var(--portal-muted);font-size:11px;display:flex;align-items:center;gap:9px}\n.nav-overlay{display:none}\n.topline{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}\n.topline>b{font-size:16px;color:var(--portal-navy)}\n.panel{max-width:1200px;margin:0 auto}\n.panel>.card,.panel>.notice{margin-top:14px}\n.panel>.card:first-child{margin-top:0}\n.card{border-radius:12px;border-color:var(--portal-line);box-shadow:0 2px 8px #1b355006}\n.grid{gap:14px}\n.stat{font-size:25px}\n.item{padding:15px 0}\n.actions{display:flex;flex-wrap:wrap;gap:8px}\n.actions button{width:auto;min-width:112px;flex:0 1 auto}\nbutton{transition:background .15s ease,border-color .15s ease}\n.back-button{margin:0 0 14px}\n@media(max-width:760px){\n .portal-header{padding:0 15px;gap:12px}.menu-toggle{display:block}.header-title h1{font-size:17px}.header-meta{font-size:11px}\n .wrap{margin-left:0;padding:18px 15px 36px}\n .tabs{top:72px;bottom:0;transform:translateX(-105%);transition:transform .22s ease;box-shadow:10px 0 30px #152b4520}\n .tabs.open{transform:translateX(0)}\n .nav-overlay{position:fixed;z-index:40;inset:72px 0 0;background:#13243b66;display:block;opacity:0;visibility:hidden;transition:opacity .2s ease,visibility .2s ease}\n .nav-overlay.open{opacity:1;visibility:visible}\n .grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}\n .card{padding:14px}\n}\n@media(min-width:761px){.tabs{transform:none!important}.nav-overlay{display:none!important}.back-button{display:inline-flex}}\n@media(max-width:390px){.header-meta{display:none}.wrap{padding-left:12px;padding-right:12px}.grid{gap:7px}}\n.bank-top,.question-heading{display:flex;justify-content:space-between;align-items:center;gap:10px}.bank-title{color:var(--portal-navy)}.bank-detail{color:var(--portal-muted);font-size:13px;margin:7px 0}.bank-edit{width:auto;min-height:36px;padding:6px 10px;background:#f5f7fa;color:var(--portal-navy);border:1px solid var(--portal-line);box-shadow:none}.bank-field{margin:8px 0}.exam-question{padding:15px 0}.choice-list{display:grid;grid-template-columns:1fr 1fr;gap:7px}.choice-list input{margin:3px 0}.question-heading{margin-bottom:8px}#state.notice.hidden{display:none!important}@media(max-width:480px){.choice-list{grid-template-columns:1fr}}:root{--sidebar-width:238px;--portal-navy:#173454;--portal-gold:#c49a45}\nhtml,body{font-size:13px;-webkit-text-size-adjust:100%}body{padding-top:64px;background:#f4f6fa}\n.portal-header{height:64px;padding:0 22px;gap:12px}.header-title{gap:0}.header-title small{font-size:9px;letter-spacing:1.1px}.header-title h1{font-size:16px}\n.menu-toggle{width:36px;min-width:36px;height:36px;min-height:36px;border-radius:8px;font-size:17px}.header-meta{font-size:11px}\n.tabs{top:64px;padding:18px 12px 14px;gap:3px}.nav-section-label{font-size:9px;padding:3px 11px 6px}.nav-section-spaced{margin-top:13px}\n#tabs button{min-height:40px;padding:8px 10px;font-size:12px;border-radius:8px}.nav-icon{width:20px;height:20px;flex-basis:20px;font-size:13px}.sidebar-footer{font-size:10px;padding:12px 9px 4px}\n.wrap{padding:22px 26px 38px}#state{font-size:12px;padding:9px 12px;margin-bottom:14px}.panel{max-width:1120px}\n.topline{gap:10px;margin-bottom:12px;min-width:0}.topline>b{font-size:15px;line-height:1.3}.topline button{width:auto;min-width:0;min-height:36px;margin:0;padding:8px 12px;flex:0 0 auto;font-size:12px;border-radius:8px}\n.panel>.card,.panel>.notice{margin-top:12px}.card{padding:14px;border-radius:11px;box-shadow:0 2px 8px #1b355006}.card h2,.panel h2{font-size:15px}\n.grid{gap:10px}#stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}#stats>.card{margin:0;min-height:94px;padding:12px 14px;display:flex;flex-direction:column;justify-content:space-between}\n#stats>.card>.muted{font-size:11px;line-height:1.35}#stats .stat{font-size:24px;line-height:1.15;letter-spacing:-.45px;margin-top:7px}\n#overviewQueue{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:12px}#overviewQueue>.card{margin:0;padding:13px}#overviewQueue .muted{font-size:11px}#overviewQueue .stat{font-size:21px}\n#overviewQueue button{width:auto;min-height:34px;margin-top:8px;padding:7px 10px;font-size:11px}\n#students>.card{padding:15px}#studentCount{font-size:11px;margin:12px 0}\n#studentList .item{margin:9px 0 0;padding:13px;background:#fff;border:1px solid var(--portal-line);border-radius:10px}\n#studentList .item>b{display:block;color:var(--portal-navy);font-size:13px;line-height:1.4}#studentList .item>p{font-size:11px;line-height:1.5;margin:7px 0}\n#studentList .item>.small{display:block;font-size:10px;line-height:1.6;color:#7a8798;margin:7px 0 10px}\n#studentList .actions{display:flex;align-items:center;gap:8px;margin-top:8px}#studentList .actions select{flex:1 1 155px;width:auto;min-width:0;min-height:38px;padding:8px 10px;font-size:12px}\n#studentList .actions button{flex:0 0 auto;width:auto;min-width:100px;min-height:38px;padding:8px 10px;font-size:11px;margin:0}\nlabel{font-size:12px;font-weight:650;margin:10px 0 5px}input,textarea,select{min-height:40px;padding:9px 11px;font-size:13px;border-radius:8px}\nbutton{width:auto;min-height:39px;padding:9px 12px;margin-top:8px;border-radius:8px;font-size:12px;box-shadow:none}.back-button{min-height:36px;margin:0 0 12px;padding:7px 12px}\n.actions{gap:7px}.actions button{min-width:100px;min-height:36px}.item{padding:12px 0}\n@media(max-width:760px){.portal-header{height:64px;padding:0 13px;gap:10px}.menu-toggle{display:block}.header-title h1{font-size:16px}.header-title small{font-size:8px;letter-spacing:1px}.header-meta{font-size:10px}.wrap{margin-left:0;padding:15px 13px 28px}.tabs{top:64px;width:min(286px,86vw);padding:16px 12px 13px}.nav-overlay{inset:64px 0 0}.grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}#stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}#stats>.card{min-height:88px;padding:11px 12px}#stats .stat{font-size:22px}#overviewQueue{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.card{padding:13px}.topline{align-items:center}.topline>b{font-size:14px}.topline button{min-height:34px;padding:7px 10px;font-size:11px}#students>.card{padding:13px}}\n@media(max-width:360px){.wrap{padding-left:10px;padding-right:10px}#stats>.card{padding:10px;min-height:82px}#stats .stat{font-size:20px}#overviewQueue{grid-template-columns:1fr}#studentList .actions{flex-wrap:wrap}#studentList .actions select{flex-basis:100%}#studentList .actions button{width:100%}}\n@media(min-width:761px){.portal-header{height:64px}.tabs{top:64px}.wrap{padding-top:20px}}.release-tag{display:inline-flex;align-items:center;border:1px solid #c49a45;background:#fff8e7;color:#684d19;border-radius:999px;padding:5px 9px;font-size:10px;font-weight:850;letter-spacing:.35px;white-space:nowrap}@media(max-width:420px){.release-tag{font-size:9px;padding:4px 6px}}\n</style><style>:root{--portal-navy:#142b46;--portal-gold:#c49a42;--portal-ink:#1d2939;--portal-muted:#667085;--portal-line:#e5e9ef;--portal-page:#f5f7fa}\nbody{background:var(--portal-page);color:var(--portal-ink);font-size:13px;-webkit-font-smoothing:antialiased}\n.portal-header{background:#fff;border-bottom:1px solid var(--portal-line);box-shadow:0 2px 10px rgba(20,43,70,.035)}\n.header-title h1{font-size:17px;letter-spacing:-.25px}.header-title small{font-size:9px;letter-spacing:1.15px}\n.wrap{max-width:1120px;padding:16px 18px 32px}\n.card{border:1px solid var(--portal-line);border-radius:13px;box-shadow:0 3px 14px rgba(20,43,70,.045);padding:14px}\n.topline{gap:10px}.topline>b{font-size:14px;color:var(--portal-navy);letter-spacing:-.15px}\n#stats>.card{border-radius:12px;min-height:84px}#stats .stat{font-size:23px;letter-spacing:-.6px}#overviewQueue>.card{border-radius:12px}\n.tabs button{border-radius:9px;min-height:40px;font-size:12px;transition:background .15s,border-color .15s}\n.tabs button.active{background:#edf2f7!important;color:var(--portal-navy)!important;border-color:#dce4ee!important;box-shadow:inset 3px 0 var(--portal-gold)!important}\n.nav-icon{color:var(--portal-gold)}\nbutton{border-radius:9px;box-shadow:none;min-height:40px;font-size:12px}button:active{transform:scale(.985)}\nbutton:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid rgba(196,154,66,.3);outline-offset:2px}\ninput,textarea,select{border-radius:9px;border-color:#d7dee8}label{color:#475467;font-size:12px}\n.notice{border-radius:10px}.item{border-color:#edf0f4}\n#studentList .item{border-radius:12px;box-shadow:0 2px 8px rgba(20,43,70,.035)}#studentList .item>b{font-size:13px}\n#studentList .actions select,#studentList .actions button{border-radius:9px}\n.back-button{border-radius:9px}.nav-overlay{background:rgba(20,43,70,.38)}\n@media(max-width:760px){.portal-header{height:60px;padding:0 12px}.header-title h1{font-size:15px}.wrap{padding:12px 12px 28px}.tabs{top:60px}.nav-overlay{inset:60px 0 0}.card{padding:12px}#stats>.card{min-height:82px}#stats .stat{font-size:21px}.topline button{min-height:36px}.menu-toggle{border-radius:9px}}\n@media(max-width:360px){.wrap{padding-left:9px;padding-right:9px}#stats .stat{font-size:19px}}\n@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}</style><style>\n.student-tools{display:flex;gap:8px;align-items:center}.student-tools button{width:auto;margin:0;min-height:36px;padding:7px 11px}\n#studentList .item{background:#fff;border:1px solid var(--portal-line);border-radius:13px;padding:14px;margin:9px 0;box-shadow:0 3px 12px rgba(20,43,70,.04)}\n#studentList .item .actions{display:flex;flex-wrap:wrap;align-items:center}\n#studentList .item .actions button{min-width:100px;min-height:36px;padding:7px 10px}\n.profile-modal{position:fixed;z-index:100;inset:0;display:grid;place-items:center;padding:16px}\n.profile-modal.hidden{display:none!important}.profile-modal-backdrop{position:absolute;inset:0;background:rgba(10,25,43,.62);backdrop-filter:blur(3px)}\n.profile-modal-card{position:relative;width:min(680px,100%);max-height:90dvh;overflow:auto;background:#f7f9fc;border:1px solid #dce4ee;border-radius:18px;box-shadow:0 22px 70px rgba(9,25,45,.28);padding:20px}\n.profile-modal-head{display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid var(--portal-line);padding-bottom:14px;margin-bottom:14px}\n.profile-modal-head h2{margin:3px 0 0;color:var(--portal-navy);font-size:20px}\n.profile-close{width:38px;min-width:38px;height:38px;min-height:38px;margin:0;padding:0}\n.profile-hero{display:flex;align-items:center;gap:15px;background:#fff;border:1px solid var(--portal-line);border-radius:14px;padding:15px;margin-bottom:13px}\n.profile-initials{width:68px;height:68px;flex:0 0 68px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#173454,#31577e);color:#f2d58e;font-size:22px;font-weight:850;border:3px solid #fff;box-shadow:0 0 0 2px var(--portal-gold)}\n.profile-photo{width:68px;height:68px;flex:0 0 68px;border-radius:50%;object-fit:cover;border:3px solid #fff;box-shadow:0 0 0 2px var(--portal-gold)}\n.profile-hero h3{margin:0;color:var(--portal-navy);font-size:17px}.profile-hero p{margin:3px 0;color:var(--portal-muted);font-size:12px}\n.profile-badges{display:flex;gap:7px;flex-wrap:wrap;margin-top:7px}.profile-badge{border-radius:999px;background:#edf2f7;color:#24415f;padding:5px 9px;font-size:11px;font-weight:750}\n.profile-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}\n.profile-field{background:#fff;border:1px solid var(--portal-line);border-radius:10px;padding:11px;min-width:0}\n.profile-field span{display:block;color:var(--portal-muted);font-size:10px;font-weight:750;text-transform:uppercase;letter-spacing:.6px}\n.profile-field strong{display:block;color:var(--portal-ink);font-size:13px;margin-top:4px;overflow-wrap:anywhere}\n.profile-subhead{margin:17px 0 8px;color:var(--portal-navy);font-size:13px;font-weight:850}\n.profile-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}\n.profile-actions button{width:auto;min-width:130px}\n@media(max-width:480px){.profile-modal{padding:8px}.profile-modal-card{padding:14px;border-radius:15px;max-height:94dvh}.profile-grid{gap:7px}.profile-field{padding:9px}.student-tools button{font-size:11px;padding:6px 8px}.profile-actions button{flex:1}}\n</style></head><body><header class=\"portal-header\"><button id=\"navToggle\" class=\"menu-toggle\" type=\"button\" aria-label=\"Open navigation\" aria-expanded=\"false\">☰</button><div class=\"header-title\"><small>BIRUK TAEKWONDO ACADEMY</small><h1>Administration</h1></div><div class=\"header-meta\"><span class=\"online-dot\"></span><span class=\"release-tag\">ADMIN PORTAL · REDESIGNED</span></div></header><main class=\"wrap\"><div id=\"state\" class=\"notice\">Verifying administrator…</div><div id=\"navOverlay\" class=\"nav-overlay\"></div><nav id=\"tabs\" class=\"tabs hidden\" aria-label=\"Main navigation\"><div class=\"nav-section-label\">WORKSPACE</div><button class=\"active\" data-tab=\"home\"><span class=\"nav-icon\">▦</span><span>Overview</span></button><button data-tab=\"applications\"><span class=\"nav-icon\">♙</span><span>Applications</span></button><button data-tab=\"students\"><span class=\"nav-icon\">♧</span><span>Students</span></button><button data-tab=\"payments\"><span class=\"nav-icon\">◈</span><span>Payments</span></button><div class=\"nav-section-label nav-section-spaced\">ACADEMY</div><button data-tab=\"banks\"><span class=\"nav-icon\">▤</span><span>Bank accounts</span></button><button data-tab=\"notify\"><span class=\"nav-icon\">◉</span><span>Notifications</span></button><button data-tab=\"exams\"><span class=\"nav-icon\">▣</span><span>Examinations</span></button><button data-tab=\"fees\"><span class=\"nav-icon\">ETB</span><span>Fee settings</span></button><div class=\"sidebar-footer\"><span class=\"online-dot\"></span> Connected securely</div></nav><button id=\"backButton\" class=\"back-button hidden\" type=\"button\">← Back</button><section id=\"home\" class=\"panel hidden\"><div class=\"dashboard-hero\"><div class=\"hero-copy\"><span class=\"hero-kicker\">BIRUK TAEKWONDO ACADEMY · ADMIN WORKSPACE</span><h2>Welcome back, Administrator</h2><p>Manage students, payments, examinations and academy operations from one secure place.</p><div class=\"hero-actions\"><button type=\"button\" class=\"hero-action\" onclick=\"tab('students')\">Manage students <span>→</span></button><button type=\"button\" class=\"hero-action hero-action-light\" onclick=\"tab('applications')\">Review applications <span>→</span></button></div></div><div class=\"hero-mark\"><span>BT</span><small>DISCIPLINE · RESPECT · EXCELLENCE</small></div></div><div class=\"dashboard-section-head\"><div><span class=\"section-eyebrow\">LIVE ACADEMY DATA</span><h2>Academy overview</h2><p>Current student and belt distribution</p></div><button type=\"button\" class=\"refresh-button\" onclick=\"loadStats()\">↻ Refresh</button></div><button type=\"button\" onclick=\"loadStats()\">Refresh dashboard</button></div><div id=\"stats\" class=\"grid\"></div><div class=\"dashboard-section-head queue-heading\"><div><span class=\"section-eyebrow\">ACTION REQUIRED</span><h2>Pending reviews</h2><p>Applications and payments awaiting administrator action</p></div></div><div id=\"overviewQueue\" class=\"grid\"><div class=\"card muted\">Loading pending work…</div></div><div class=\"card\"><b>Administrator</b><p id=\"who\" class=\"muted\">Verified Telegram account</p><p class=\"muted\">Your existing Android administrator login and academy records remain unchanged.</p><button type='button' id='repairTelegramWebhook' class='secondary'>Reconnect Telegram Bot</button><p id='telegramRepairStatus' class='muted'></p></div></section><section id=\"applications\" class=\"panel hidden\"><button onclick=\"loadApps()\">Refresh applications</button><div id=\"apps\" class=\"card\">Loading…</div></section><section id=\"payments\" class=\"panel hidden\"><button onclick=\"loadPays()\">Refresh payments</button><div id=\"pays\" class=\"card\">Loading…</div></section><section id=\"banks\" class=\"panel hidden\"><button onclick=\"loadBanks()\">Refresh accounts</button><datalist id=\"ethiopianBankOptions\"><option value=\"Commercial Bank of Ethiopia\"></option><option value=\"Development Bank of Ethiopia\"></option><option value=\"Awash Bank S.C.\"></option><option value=\"Dashen Bank S.C.\"></option><option value=\"Wegagen Bank S.C.\"></option><option value=\"Hibret Bank S.C.\"></option><option value=\"Nib International Bank S.C.\"></option><option value=\"Bank of Abyssinia S.C.\"></option><option value=\"Zemen Bank S.C.\"></option><option value=\"Anbesa Bank S.C.\"></option><option value=\"Cooperative Bank of Oromia S.C.\"></option><option value=\"Oromia Bank S.C.\"></option><option value=\"Berhan Bank S.C.\"></option><option value=\"Abay Bank S.C.\"></option><option value=\"Bunna International Bank S.C.\"></option><option value=\"Addis International Bank S.C.\"></option><option value=\"Enat Bank S.C.\"></option><option value=\"Debub Global Bank S.C.\"></option><option value=\"Zamzam Bank S.C.\"></option><option value=\"Hijra Bank S.C.\"></option><option value=\"Goh Betoch Bank S.C.\"></option><option value=\"Amhara Bank S.C.\"></option><option value=\"Ahadu Bank S.C.\"></option><option value=\"Sinqee Bank S.C.\"></option><option value=\"Tsehay Bank S.C.\"></option><option value=\"Tsedey Bank S.C.\"></option><option value=\"Shabelle Bank S.C.\"></option><option value=\"Sidama Bank S.C.\"></option><option value=\"Gadaa Bank S.C.\"></option><option value=\"Omo Bank S.C.\"></option><option value=\"Siket Bank S.C.\"></option><option value=\"Rammis Bank S.C.\"></option></datalist><div id=\"bankList\" class=\"card\"></div><button class=\"primary\" onclick=\"addBank()\">Add bank</button> <button class=\"primary\" onclick=\"saveBanks()\">Save bank accounts</button></section><section id=\"notify\" class=\"panel hidden\"><div class=\"card\"><b>Send notification</b><label>Recipients</label><select id=\"target\"><option value=\"ALL\">All active linked students</option></select><label>Message</label><textarea id=\"message\" rows=\"5\" maxlength=\"3500\"></textarea><button class=\"primary\" onclick=\"sendNotice()\">Queue notification</button><p id=\"noticeResult\" class=\"muted\"></p></div></section><section id=\"students\" class=\"panel hidden\"><div class=\"card\"><div class=\"topline\"><b>Student directory</b><div class=\"student-tools\"><button type=\"button\" class=\"secondary\" onclick=\"exportStudentsExcel()\">↓ Export Excel</button><button type=\"button\" onclick=\"loadStudents(true)\">Refresh</button></div></div><label>Search by student name or ID</label><input id=\"studentSearch\" type=\"search\" placeholder=\"Enter name or 5-digit ID\"><label>Student status</label><select id=\"studentStatus\"><option value=\"\">All statuses</option><option value=\"ACTIVE\">Active</option><option value=\"INACTIVE\">Inactive</option></select><button class=\"primary\" type=\"button\" onclick=\"loadStudents(true)\">Search students</button><p id=\"studentCount\" class=\"muted\">Load the live student directory.</p><div id=\"studentList\" class=\"muted\">No students loaded yet.</div><button id=\"studentMore\" class=\"secondary hidden\" type=\"button\" onclick=\"loadStudents(false)\">Load more students</button></div></section><section id=\"fees\" class=\"panel hidden\"><div class=\"card\"><div class=\"topline\"><b>Monthly academy fee</b><button type=\"button\" onclick=\"loadFeeSettings()\">Refresh</button></div><div id=\"feeCurrent\" class=\"notice\">Loading current fee settings…</div><label>Schedule new monthly fee (ETB)</label><input id=\"feeAmount\" type=\"number\" inputmode=\"numeric\" min=\"1\" max=\"100000\" step=\"1\" placeholder=\"Enter whole amount in ETB\"><p class=\"muted\">A new fee is scheduled for the next Ethiopian calendar month. The current fee remains in effect until then.</p><button class=\"primary\" type=\"button\" onclick=\"saveFeeSettings()\">Schedule fee change</button><button id=\"cancelFeeChange\" class=\"danger hidden\" type=\"button\" onclick=\"cancelFeeSettings()\">Cancel pending fee change</button><p id=\"feeMessage\" class=\"muted\"></p></div></section><section id=\"exams\" class=\"panel hidden\"><div class=\"card\"><b>Create online exam</b><label>Exam title</label><input id=\"examTitle\" maxlength=\"120\" placeholder=\"Example: White Belt Theory Test\"><label>Description / instructions</label><textarea id=\"examDescription\" rows=\"2\"></textarea><label>Assign exam to</label><select id=\"examAudience\"><option value=\"ALL\">All active students</option><option value=\"BELT_RANKS\">Selected belt ranks</option></select><div id=\"beltChoices\" class=\"muted\"><label><input type=\"checkbox\" value=\"WHITE\"> White</label> <label><input type=\"checkbox\" value=\"YELLOW\"> Yellow</label> <label><input type=\"checkbox\" value=\"GREEN\"> Green</label> <label><input type=\"checkbox\" value=\"BLUE\"> Blue</label> <label><input type=\"checkbox\" value=\"RED\"> Red</label> <label><input type=\"checkbox\" value=\"BLACK\"> Black</label></div><label>Opens at (device local time)</label><input id=\"examOpens\" type=\"datetime-local\"><label>Due date and time</label><input id=\"examCloses\" type=\"datetime-local\"><div id=\"questionEditor\"></div><button onclick=\"addExamQuestion()\">+ Add question</button> <button class=\"primary\" onclick=\"createExam()\">Create and schedule exam</button><p id=\"examMessage\" class=\"muted\"></p></div><div class=\"card\"><div class=\"topline\"><b>Existing exams</b><button onclick=\"loadExams()\">Refresh</button></div><div id=\"examList\" class=\"muted\">Loading…</div></div></section><div id=\"studentProfileModal\" class=\"profile-modal hidden\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"studentProfileTitle\"><div class=\"profile-modal-backdrop\" onclick=\"closeStudentProfile()\"></div><section class=\"profile-modal-card\"><div class=\"profile-modal-head\"><div><span class=\"eyebrow\">ACADEMY RECORD</span><h2 id=\"studentProfileTitle\">Student profile</h2></div><button type=\"button\" class=\"secondary profile-close\" onclick=\"closeStudentProfile()\" aria-label=\"Close profile\">✕</button></div><div id=\"studentProfileContent\"><div class=\"notice\">Loading student record…</div></div></section></div></main><script>\n(function(){var tg=window.Telegram&&Telegram.WebApp,initData=tg?tg.initData:\"\";if(tg){tg.ready();tg.expand();}var state=document.getElementById(\"state\"),tabs=document.getElementById(\"tabs\");function api(path,method,body){var controller=new AbortController(),timer=setTimeout(function(){controller.abort()},12000);var o={method:method||'GET',headers:{'X-Telegram-Init-Data':(tg&&tg.initData)||initData},signal:controller.signal};if(body!==undefined){o.headers['Content-Type']='application/json';o.body=JSON.stringify(body);}return fetch(path,o).then(async function(r){var d;try{d=await r.json()}catch(e){throw Error('Unexpected response')}if(!r.ok||d.success===false)throw Error(d.error||'Request failed');return d}).catch(function(e){if(e&&e.name==='AbortError')throw Error('Admin server did not respond within 12 seconds. Please reopen the Admin Portal and try again.');throw e}).finally(function(){clearTimeout(timer)})}function fail(e){state.textContent=e.message;state.className=\"notice error\"}function node(tag,cls,txt){var n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n}function action(txt,cls,fn){var b=node(\"button\",cls,txt);b.onclick=fn;return b}function closeNav(){tabs.classList.remove(\"open\");document.getElementById(\"navOverlay\").classList.remove(\"open\");document.getElementById(\"navToggle\").setAttribute(\"aria-expanded\",\"false\")}function tab(name){if(name===\"exams\")loadExams();if(name===\"students\")loadStudents(true);if(name===\"fees\")loadFeeSettings();document.getElementById(\"backButton\").classList.toggle(\"hidden\",name===\"home\");document.querySelectorAll(\".tabs button[data-tab]\").forEach(function(b){b.classList.toggle(\"active\",b.dataset.tab===name)});document.querySelectorAll(\".panel\").forEach(function(p){p.classList.toggle(\"hidden\",p.id!==name)});if(name===\"applications\")loadApps();if(name===\"payments\")loadPays();if(name===\"banks\")loadBanks();closeNav()}document.getElementById(\"backButton\").onclick=function(){tab(\"home\")};tabs.onclick=function(e){var b=e.target.closest(\"button[data-tab]\");if(b)tab(b.dataset.tab)};document.getElementById(\"navToggle\").onclick=function(){var open=!tabs.classList.contains(\"open\");tabs.classList.toggle(\"open\",open);document.getElementById(\"navOverlay\").classList.toggle(\"open\",open);document.getElementById(\"navToggle\").setAttribute(\"aria-expanded\",String(open))};document.getElementById(\"navOverlay\").onclick=closeNav;document.addEventListener(\"keydown\",function(e){if(e.key===\"Escape\")closeNav()});api(\"/telegram-admin/session\").then(function(d){state.textContent=\"\";state.className=\"notice hidden\";document.getElementById(\"who\").textContent=(d.admin.email||\"Academy administrator\")+\" · Telegram verified\";tabs.classList.remove(\"hidden\");tab(\"home\");loadStats();var repairBtn=document.getElementById('repairTelegramWebhook');if(repairBtn){repairBtn.onclick=function(){if(!confirm('Reconnect the academy Telegram webhook now? Pending updates will be preserved.'))return;repairBtn.disabled=true;repairBtn.textContent='Reconnecting…';var note=document.getElementById('telegramRepairStatus');note.textContent='Updating Telegram webhook…';api('/telegram-admin/repair-webhook','POST',{}).then(function(d){note.textContent=d.message+' Telegram reports '+(d.webhook.pendingUpdateCount||0)+' pending update(s).';repairBtn.textContent='Webhook Reconnected';}).catch(function(e){note.textContent=e.message;repairBtn.disabled=false;repairBtn.textContent='Reconnect Telegram Bot';})}};document.getElementById(\"examOpens\").value=localInputDate(Date.now()+300000);document.getElementById(\"examCloses\").value=localInputDate(Date.now()+86400000);addExamQuestion()}).catch(fail);\nvar studentPageToken='';function loadStudents(reset){var root=document.getElementById('studentList'),more=document.getElementById('studentMore'),count=document.getElementById('studentCount');if(reset){studentPageToken='';root.innerHTML='';}else if(!studentPageToken)return;root.textContent=reset?'Loading live student records…':'Loading more students…';more.classList.add('hidden');var q=new URLSearchParams({limit:'30'}),search=document.getElementById('studentSearch').value.trim(),status=document.getElementById('studentStatus').value;if(search)q.set('search',search);if(status)q.set('status',status);if(!reset&&studentPageToken)q.set('pageToken',studentPageToken);api('/telegram-admin/students?'+q.toString()).then(function(d){if(reset)root.innerHTML='';var rows=d.students||[];count.textContent='Loaded '+(root.children.length+rows.length)+' student records in this view.';if(!rows.length&&reset){root.textContent='No matching student records found.';return}rows.forEach(function(s){var item=node('div','item'),title=node('b','',String(s.name||'Student')+' · '+String(s.studentId||'—')),meta=node('p','muted','Phone: '+(s.phone||'—')+' · '+(s.status||'—')+' · '+(s.currentBelt||'WHITE')+' belt'),details=node('div','small',['Gender: '+(s.gender||'—'),'Date of birth: '+(s.dateOfBirth||'—'),'Branch: '+(s.branch||'—'),'Joined: '+(s.joinedAt||'—'),'Emergency contact: '+(s.emergencyContact||s.guardianName||'—'),'Emergency phone: '+(s.emergencyPhone||s.guardianPhone||'—')].join(' · '));var beltBox=node('div','actions'),beltSelect=node('select',''),beltSave=node('button','secondary','Update belt');['WHITE','YELLOW','GREEN','BLUE','RED','BLACK'].forEach(function(rank){var op=node('option','',rank+' belt');op.value=rank;if(rank===String(s.currentBelt||'WHITE').toUpperCase())op.selected=true;beltSelect.append(op)});beltSave.onclick=function(){var old=String(s.currentBelt||'WHITE').toUpperCase(),next=beltSelect.value;if(next===old){alert('This student already has this belt rank.');return}if(!confirm('Confirm belt promotion for '+s.name+' from '+old+' to '+next+'?'))return;beltSave.disabled=true;beltSave.textContent='Saving…';api('/telegram-admin/students/'+encodeURIComponent(s.studentId),'PATCH',{currentBelt:next}).then(function(){meta.textContent='Phone: '+(s.phone||'—')+' · '+(s.status||'—')+' · '+next+' belt';beltSave.textContent='Belt updated';beltSave.disabled=false;s.currentBelt=next;beltSelect.value=next}).catch(function(e){alert(e.message);beltSave.disabled=false;beltSave.textContent='Update belt'})};var profileButton=node('button','secondary','View profile');profileButton.onclick=function(){openStudentProfile(s.studentId)};beltBox.append(beltSelect,beltSave,profileButton);item.append(title,meta,details,beltBox);root.append(item)});studentPageToken=d.nextPageToken||'';if(studentPageToken)more.classList.remove('hidden')}).catch(function(e){root.textContent=e.message})}function loadFeeSettings(){var box=document.getElementById('feeCurrent'),msg=document.getElementById('feeMessage');box.textContent='Loading live fee settings…';msg.textContent='';api('/telegram-admin/fees/settings').then(function(d){var x=d.settings||{};box.textContent='Current monthly fee: '+Number(x.monthlyFeeETB||0).toLocaleString()+' ETB · Billing day: '+(x.billingDay||1)+' · Ethiopian calendar';document.getElementById('feeAmount').value=x.pendingMonthlyFeeETB||'';if(x.pendingMonthlyFeeETB!==null&&x.pendingMonthlyFeeETB!==undefined){box.textContent+=' · Pending: '+Number(x.pendingMonthlyFeeETB).toLocaleString()+' ETB effective '+(x.pendingEffectiveMonth||'')+'/'+(x.pendingEffectiveYear||'');document.getElementById('cancelFeeChange').classList.remove('hidden')}else document.getElementById('cancelFeeChange').classList.add('hidden')}).catch(function(e){box.textContent=e.message})}function saveFeeSettings(){var amount=Number(document.getElementById('feeAmount').value),msg=document.getElementById('feeMessage');if(!Number.isInteger(amount)||amount<1||amount>100000){msg.textContent='Enter a whole amount between 1 and 100,000 ETB.';return}if(!confirm('Schedule the new monthly fee of '+amount+' ETB from the next Ethiopian month?'))return;msg.textContent='Saving fee schedule…';api('/telegram-admin/fees/settings','PATCH',{monthlyFeeETB:amount}).then(function(d){msg.textContent=d.message||'Fee change scheduled.';loadFeeSettings()}).catch(function(e){msg.textContent=e.message})}function cancelFeeSettings(){if(!confirm('Cancel the pending monthly fee change?'))return;var msg=document.getElementById('feeMessage');msg.textContent='Cancelling…';api('/telegram-admin/fees/settings','PATCH',{cancelPendingChange:true}).then(function(d){msg.textContent=d.message||'Pending fee change cancelled.';loadFeeSettings()}).catch(function(e){msg.textContent=e.message})}function loadStats(){\n  var r=document.getElementById(\"stats\"),q=document.getElementById(\"overviewQueue\");\n  r.textContent=\"Loading dashboard…\";q.textContent=\"Checking pending work…\";\n  Promise.all([api(\"/telegram-admin/stats\"),api(\"/telegram-admin/applications\"),api(\"/telegram-admin/payments\")]).then(function(all){\n    var d=all[0],apps=(all[1].applications||[]).filter(function(x){return x.status===\"PENDING\"}),pays=(all[2].submissions||[]).filter(function(x){return x.status===\"PENDING\"});\n    var belts=d.beltCounts||{},sex=d.sexCounts||d.genderCounts||{},statuses=d.statusCounts||{};\n    var cards=[\n      [\"Total students\",d.totalStudents],\n      [\"Active students\",statuses.ACTIVE],\n      [\"Inactive students\",statuses.INACTIVE],\n      [\"Male students\",sex.MALE],\n      [\"Female students\",sex.FEMALE],\n      [\"Other / unspecified\",Number(sex.OTHER||0)+Number(sex.UNSPECIFIED||0)]\n    ];\n    [[\"White\",\"WHITE\"],[\"Yellow\",\"YELLOW\"],[\"Green\",\"GREEN\"],[\"Blue\",\"BLUE\"],[\"Red\",\"RED\"],[\"Black\",\"BLACK\"],[\"Other belt\",\"OTHER\"]].forEach(function(item){cards.push([item[0]+\" belt\",belts[item[1]]])});\n    r.innerHTML=\"\";\n    cards.forEach(function(item){var c=node(\"div\",\"card\");c.append(node(\"div\",\"muted\",item[0]),node(\"div\",\"stat\",String(Number(item[1]||0))));r.append(c)});\n    q.innerHTML=\"\";\n    [[\"Pending applications\",apps.length,\"Review applications\",\"applications\"],[\"Payments to review\",pays.length,\"Review payments\",\"payments\"]].forEach(function(item){var c=node(\"div\",\"card\");c.append(node(\"div\",\"muted\",item[0]),node(\"div\",\"stat\",String(item[1])),action(item[2],\"primary\",function(){tab(item[3])}));q.append(c)});\n  }).catch(function(e){r.textContent=\"Dashboard could not load. Use Refresh to try again.\";q.textContent=e.message});\n}window.loadApps=function(){var r=document.getElementById(\"apps\");r.textContent=\"Loading…\";api(\"/telegram-admin/applications\").then(function(d){r.innerHTML=\"\";var a=(d.applications||[]).filter(function(x){return x.status===\"PENDING\"});if(!a.length){r.textContent=\"No pending applications\";return}a.forEach(function(x){var it=node(\"div\",\"item\");it.append(node(\"b\",\"\",x.name||\"Applicant\"),node(\"p\",\"muted\",\"Phone: \"+(x.phone||\"—\")+\" · \"+(x.submittedAt||\"\")));var ac=node(\"div\",\"actions\");ac.append(action(\"Approve\",\"primary\",function(){if(confirm(\"Approve this student?\"))api(\"/telegram-admin/applications/\"+encodeURIComponent(x.applicationId)+\"/approve\",\"POST\",{}).then(loadApps).catch(fail)}),action(\"Reject\",\"danger\",function(){var reason=prompt(\"Rejection reason (optional)\")||\"\";api(\"/telegram-admin/applications/\"+encodeURIComponent(x.applicationId)+\"/reject\",\"POST\",{reason:reason}).then(loadApps).catch(fail)}));it.append(ac);r.append(it)})}).catch(function(e){r.textContent=e.message})};\nwindow.loadPays=function(){var r=document.getElementById(\"pays\");r.textContent=\"Loading…\";api(\"/telegram-admin/payments\").then(function(d){r.innerHTML=\"\";var a=(d.submissions||[]).filter(function(x){return x.status===\"PENDING\"});if(!a.length){r.textContent=\"No pending payments\";return}a.forEach(function(x){var it=node(\"div\",\"item\");it.append(node(\"b\",\"\",String(x.studentName||\"Student\")+\" · \"+String(x.amountETB||x.amount||\"—\")+\" ETB\"),node(\"p\",\"muted\",\"ID \"+(x.studentId||\"—\")+\" · Ref \"+(x.bankReference||\"—\")+\" · \"+(x.billingPeriod||\"\")));var ac=node(\"div\",\"actions\");ac.append(action(\"View evidence\",\"\",function(){fetch(\"/telegram-admin/payments/\"+encodeURIComponent(x.id)+\"/evidence\",{headers:{\"X-Telegram-Init-Data\":initData}}).then(function(res){if(!res.ok)throw Error(\"Could not retrieve receipt\");return res.blob()}).then(function(blob){var u=URL.createObjectURL(blob);window.open(u,\"_blank\")}).catch(fail)}),action(\"Approve\",\"primary\",function(){if(confirm(\"Confirm you independently verified the bank payment?\"))api(\"/telegram-admin/payments/\"+encodeURIComponent(x.id)+\"/decision\",\"POST\",{decision:\"APPROVE\"}).then(loadPays).catch(fail)}),action(\"Reject\",\"danger\",function(){var note=prompt(\"Reason for rejection\")||\"\";api(\"/telegram-admin/payments/\"+encodeURIComponent(x.id)+\"/decision\",\"POST\",{decision:\"REJECT\",note:note}).then(loadPays).catch(fail)}));it.append(ac);r.append(it)})}).catch(function(e){r.textContent=e.message})};\nvar ETHIOPIAN_BANKS=[\"Commercial Bank of Ethiopia\",\"Development Bank of Ethiopia\",\"Awash Bank S.C.\",\"Dashen Bank S.C.\",\"Wegagen Bank S.C.\",\"Hibret Bank S.C.\",\"Nib International Bank S.C.\",\"Bank of Abyssinia S.C.\",\"Zemen Bank S.C.\",\"Anbesa Bank S.C.\",\"Cooperative Bank of Oromia S.C.\",\"Oromia Bank S.C.\",\"Berhan Bank S.C.\",\"Abay Bank S.C.\",\"Bunna International Bank S.C.\",\"Addis International Bank S.C.\",\"Enat Bank S.C.\",\"Debub Global Bank S.C.\",\"Zamzam Bank S.C.\",\"Hijra Bank S.C.\",\"Goh Betoch Bank S.C.\",\"Amhara Bank S.C.\",\"Ahadu Bank S.C.\",\"Sinqee Bank S.C.\",\"Tsehay Bank S.C.\",\"Tsedey Bank S.C.\",\"Shabelle Bank S.C.\",\"Sidama Bank S.C.\",\"Gadaa Bank S.C.\",\"Omo Bank S.C.\",\"Siket Bank S.C.\",\"Rammis Bank S.C.\"];window.addBank=function(a){var r=document.getElementById(\"bankList\"),it=node(\"div\",\"item bank-account\"),v={bankName:a&&a.bankName||\"\",accountName:a&&a.accountName||\"\",accountNumber:a&&a.accountNumber||\"\"};it.dataset.id=a&&a.id||\"\";it.dataset.bank=v.bankName;it.dataset.owner=v.accountName;it.dataset.number=v.accountNumber;var view=node(\"div\",\"bank-view\"),head=node(\"div\",\"bank-top\"),form=node(\"div\",\"bank-form hidden\");head.append(node(\"b\",\"bank-title\",v.bankName||\"Bank account\"),action(\"✎ Edit\",\"bank-edit\",function(){view.classList.add(\"hidden\");form.classList.remove(\"hidden\")}));view.append(head,node(\"p\",\"bank-detail\",\"Account name: \"+(v.accountName||\"—\")),node(\"p\",\"bank-detail\",\"Account number: \"+(v.accountNumber||\"—\")));function field(label,key){var w=node(\"div\",\"bank-field\"),l=node(\"label\",\"\",label),x=node(\"input\");x.dataset.field=key;x.value=v[key];if(key===\"bankName\"){x.setAttribute(\"list\",\"ethiopianBankOptions\");x.placeholder=\"Search or select a bank\"}w.append(l,x);form.append(w)}field(\"Bank name\",\"bankName\");field(\"Account name\",\"accountName\");field(\"Account number\",\"accountNumber\");form.append(action(\"Save changes\",\"primary\",function(){var x={id:it.dataset.id||undefined};form.querySelectorAll(\"input\").forEach(function(z){x[z.dataset.field]=z.value.trim()});if(!x.bankName||!x.accountName||!x.accountNumber){alert(\"Complete all bank details.\");return}var all=[];document.querySelectorAll(\"#bankList .bank-account\").forEach(function(row){var y=row===it?x:{id:row.dataset.id||undefined,bankName:row.dataset.bank,accountName:row.dataset.owner,accountNumber:row.dataset.number};if(y.bankName&&y.accountName&&y.accountNumber)all.push(y)});api(\"/telegram-admin/payment-accounts\",\"PUT\",{accounts:all}).then(loadBanks).catch(fail)}),action(\"Cancel\",\"\",function(){form.classList.add(\"hidden\");view.classList.remove(\"hidden\")}));it.append(view,form);r.append(it)};window.loadBanks=function(){api(\"/telegram-admin/payment-accounts\").then(function(d){var r=document.getElementById(\"bankList\");r.innerHTML=\"\";(d.accounts||[]).forEach(addBank);if(!r.children.length)r.textContent=\"No payment accounts yet.\"}).catch(fail)};window.addBank=function(){var r=document.getElementById(\"bankList\");addBank({});var it=r.lastElementChild;it.querySelector(\".bank-view\").classList.add(\"hidden\");it.querySelector(\".bank-form\").classList.remove(\"hidden\")};window.saveBanks=function(){var all=[];document.querySelectorAll(\"#bankList .bank-account\").forEach(function(row){var x={id:row.dataset.id||undefined,bankName:row.dataset.bank,accountName:row.dataset.owner,accountNumber:row.dataset.number};if(x.bankName&&x.accountName&&x.accountNumber)all.push(x)});api(\"/telegram-admin/payment-accounts\",\"PUT\",{accounts:all}).then(loadBanks).catch(fail)};window.sendNotice=function(){var m=document.getElementById(\"message\").value.trim();if(!m){alert(\"Enter a message\");return}api(\"/telegram-admin/notifications\",\"POST\",{target:{type:document.getElementById(\"target\").value},message:m}).then(function(d){document.getElementById(\"noticeResult\").textContent=\"Queued · Job \"+d.jobId;document.getElementById(\"message\").value=\"\"}).catch(function(e){document.getElementById(\"noticeResult\").textContent=e.message})};\n\n\nwindow.closeStudentProfile=function(){var m=document.getElementById('studentProfileModal');if(m)m.classList.add('hidden')};\nwindow.openStudentProfile=function(id){\n var modal=document.getElementById('studentProfileModal'),root=document.getElementById('studentProfileContent');\n modal.classList.remove('hidden');root.innerHTML='<div class=\"notice\">Loading secure student record…</div>';\n api('/telegram-admin/students/'+encodeURIComponent(id)).then(function(d){\n  var s=d.student||{},safe=function(v){return v===undefined||v===null||String(v).trim()===''?'—':String(v)};\n  root.replaceChildren();\n  var hero=node('div','profile-hero'),photo=s.profilePhotoUrl||s.photoUrl||s.photoURL||s.profilePhoto||'',avatar;\n  if(photo){avatar=document.createElement('img');avatar.className='profile-photo';avatar.src=photo;avatar.alt='Student profile photo';avatar.referrerPolicy='no-referrer';avatar.onerror=function(){this.replaceWith(node('div','profile-initials',String(s.name||'BT').split(/\\s+/).slice(0,2).map(function(x){return x[0]||''}).join('').toUpperCase()))}}\n  else avatar=node('div','profile-initials',String(s.name||'BT').trim().split(/\\s+/).slice(0,2).map(function(x){return x[0]||''}).join('').toUpperCase());\n  var copy=node('div',''),h=node('h3','',safe(s.name)),p=node('p','', 'Student ID · '+safe(s.studentId||id)),badges=node('div','profile-badges');\n  badges.append(node('span','profile-badge',safe(s.currentBelt||'WHITE')+' belt'),node('span','profile-badge',safe(s.status||'UNKNOWN')));\n  copy.append(h,p,badges);hero.append(avatar,copy);root.append(hero);\n  function section(title,fields){root.append(node('div','profile-subhead',title));var grid=node('div','profile-grid');fields.forEach(function(pair){var cell=node('div','profile-field'),label=node('span','',pair[0]),value=node('strong','',safe(pair[1]));cell.append(label,value);grid.append(cell)});root.append(grid)}\n  section('Personal information',[['Full name',s.name],['Student ID',s.studentId||id],['Phone',s.phone],['Email',s.email],['Date of birth',s.dateOfBirth],['Gender',s.gender]]);\n  section('Academy information',[['Membership status',s.status],['Current belt',s.currentBelt],['Belt rank',s.beltRank||s.rank],['Next belt',s.nextBelt],['Branch',s.branch],['Coach / instructor',s.coach||s.instructor],['Training days',s.trainingDays],['Class time',s.classTime],['Joined date',s.joinedAt]]);\n  section('Emergency contact',[['Contact person',s.emergencyContact||s.guardianName],['Emergency phone',s.emergencyPhone||s.guardianPhone]]);\n  section('Additional information',[['Notes',s.notes]]);\n  root.append(node('div','notice','Payment verification is managed in the Payments section. Uploaded receipts are not treated as paid until an administrator verifies them.'));\n  var actions=node('div','profile-actions');actions.append(action('Close profile','secondary',window.closeStudentProfile));root.append(actions);\n }).catch(function(e){root.replaceChildren(node('div','notice error',e.message),action('Close','secondary',window.closeStudentProfile))})\n};\nwindow.exportStudentsExcel=async function(){\n var button=document.querySelector('.student-tools button[onclick=\"exportStudentsExcel()\"]'),old=button?button.textContent:'Export Excel';\n if(button){button.disabled=true;button.textContent='Preparing…'}\n try{\n  var all=[],pageToken='',guard=0;\n  do{var q=new URLSearchParams({limit:'100'});if(pageToken)q.set('pageToken',pageToken);var d=await api('/telegram-admin/students?'+q.toString());all=all.concat(d.students||[]);pageToken=d.nextPageToken||'';guard++}while(pageToken&&guard<100);\n  if(!all.length)throw Error('There are no student records to export yet.');\n  var columns=[['Student ID','studentId'],['Full name','name'],['Phone','phone'],['Email','email'],['Status','status'],['Current belt','currentBelt'],['Belt rank','beltRank'],['Gender','gender'],['Date of birth','dateOfBirth'],['Branch','branch'],['Joined date','joinedAt'],['Emergency contact','emergencyContact'],['Emergency phone','emergencyPhone'],['Coach','coach'],['Training days','trainingDays'],['Class time','classTime'],['Notes','notes']];\n  var quote=function(v){return '\"'+String(v===undefined||v===null?'':v).replace(/\"/g,'\"\"')+'\"'};\n  var csv='\\uFEFF'+columns.map(function(c){return quote(c[0])}).join(',')+'\\r\\n'+all.map(function(s){return columns.map(function(c){return quote(s[c[1]])}).join(',')}).join('\\r\\n');\n  var blob=new Blob([csv],{type:'text/csv;charset=utf-8;'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='Biruk_Academy_Students_'+new Date().toISOString().slice(0,10)+'.csv';document.body.append(a);a.click();a.remove();URL.revokeObjectURL(url);\n  alert('Export ready: '+all.length+' student records. Open the CSV file in Microsoft Excel.');\n }catch(e){alert(e.message)}finally{if(button){button.disabled=false;button.textContent=old}}\n};\ndocument.addEventListener('keydown',function(e){if(e.key==='Escape')window.closeStudentProfile()});\nfunction localInputDate(ms){var d=new Date(ms),p=function(n){return String(n).padStart(2,'0')};return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T'+p(d.getHours())+':'+p(d.getMinutes())}\nwindow.addExamQuestion=function(){var root=document.getElementById(\"questionEditor\"),box=document.createElement(\"div\");box.className=\"item exam-question\";var n=root.children.length+1;box.innerHTML=\"<div class=\\\"question-heading\\\"><b>Question \"+n+\"</b><button class=\\\"danger remove-question\\\" type=\\\"button\\\">Remove</button></div><label>Question</label><textarea class=\\\"qtext\\\" rows=\\\"2\\\" placeholder=\\\"Write your question…\\\"></textarea><label>Answer choices</label><div class=\\\"choice-list\\\"><input class=\\\"qchoice\\\" placeholder=\\\"Choice 1\\\"><input class=\\\"qchoice\\\" placeholder=\\\"Choice 2\\\"><input class=\\\"qchoice\\\" placeholder=\\\"Choice 3\\\"><input class=\\\"qchoice\\\" placeholder=\\\"Choice 4\\\"></div><label>Correct answer</label><select class=\\\"qcorrect\\\"><option value=\\\"0\\\">Choice 1</option><option value=\\\"1\\\">Choice 2</option><option value=\\\"2\\\">Choice 3</option><option value=\\\"3\\\">Choice 4</option></select><label>Points</label><input class=\\\"qpoints\\\" type=\\\"number\\\" min=\\\"1\\\" max=\\\"100\\\" value=\\\"1\\\">\";box.querySelector(\".remove-question\").onclick=function(){box.remove();Array.from(root.children).forEach(function(el,i){el.querySelector(\".question-heading b\").textContent=\"Question \"+(i+1)})};root.append(box)};\nwindow.createExam=function(){var msg=document.getElementById('examMessage'),aud=document.getElementById('examAudience').value,questions=[];document.querySelectorAll('#questionEditor .item').forEach(function(box){var choices=Array.from(box.querySelectorAll('.qchoice')).map(function(x){return x.value.trim()}).filter(Boolean);questions.push({text:box.querySelector('.qtext').value.trim(),choices:choices,correctIndex:Number(box.querySelector('.qcorrect').value),points:Number(box.querySelector('.qpoints').value)});});var belts=Array.from(document.querySelectorAll('#beltChoices input:checked')).map(function(x){return x.value}),op=document.getElementById('examOpens').value,cl=document.getElementById('examCloses').value;if(!op||!cl){msg.textContent='Please set opening and due date/time.';return}var body={title:document.getElementById('examTitle').value,description:document.getElementById('examDescription').value,targetType:aud,targetBeltRanks:belts,opensAt:new Date(op).toISOString(),closesAt:new Date(cl).toISOString(),questions:questions};msg.textContent='Saving exam…';api('/telegram-admin/exams','POST',body).then(function(d){msg.textContent='Created: '+d.title+' · '+d.status+' · '+d.totalQuestions+' questions';document.getElementById('examTitle').value='';document.getElementById('examDescription').value='';document.getElementById('questionEditor').innerHTML='';addExamQuestion();loadExams()}).catch(function(e){msg.textContent=e.message})};\nwindow.loadExams=function(){var root=document.getElementById('examList');root.textContent='Loading…';api('/telegram-admin/exams').then(function(d){root.innerHTML='';var exams=d.exams||[];if(!exams.length){root.textContent='No exams created yet.';return}exams.forEach(function(x){var it=document.createElement('div');it.className='item';var audience=x.targetType==='ALL'?'All active students':(x.targetBeltRanks||[]).join(', ');it.append(node('b','',x.title+' · '+x.status),node('p','muted',audience+' · '+x.totalQuestions+' questions · '+x.totalPoints+' points'),node('p','muted','Opens: '+x.opensAt+' · Due: '+x.closesAt+' · Submissions: '+x.submittedCount));var ac=node('div','actions');if(x.resultsReleased){ac.append(node('span','ok','Results released'))}else if(Date.parse(x.closesAt)<=Date.now()){ac.append(action('Release results','primary',function(){if(confirm('Release results to students now? This cannot be undone.'))api('/telegram-admin/exams/'+encodeURIComponent(x.id)+'/release','POST',{}).then(function(){loadExams();alert('Results released')}).catch(fail)}))}else{ac.append(node('span','muted','Results locked until due time passes'))}it.append(ac);root.append(it)})}).catch(function(e){root.textContent=e.message})};\n})();</script></body></html>";
function handleAdminPortal(){return new Response(academyPortalTheme(ADMIN_PORTAL_HTML,'admin'),{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}})}
async function requireTelegramAdmin(request,env){const initData=request.headers.get('X-Telegram-Init-Data')||'';const verified=await verifyTelegramWebAppInitData(initData,env);const token=await getGoogleAccessToken(env);const auth=await telegramAdminAuth(env,token,verified.userId);if(!auth)throw new Error('This Telegram account is not connected to an active academy administrator.');return auth;}


function androidExamCompatId(){return crypto.randomUUID()}
function academyExamStudentEligible(exam,student,studentId){
 let ranks=[];try{ranks=JSON.parse(exam.targetBeltRanksJson||'[]')}catch{}
 if(String(exam.targetType||'ALL').toUpperCase()==='BELT_RANKS'&&ranks.length&&!ranks.includes(String(student.currentBelt||'WHITE').toUpperCase()))return false;
 const split=v=>(Array.isArray(v)?v:String(v||'').split(/[,;|]+/)).map(x=>String(x||'').trim().toLowerCase()).filter(Boolean);
 const ids=split(exam.eligibleStudentIds||exam.eligibleStudentIdsJson);if(ids.length&&!ids.includes(String(studentId||'').trim().toLowerCase()))return false;
 const groups=split(exam.eligibleGroups||exam.eligibleGroupsJson);if(groups.length){const group=String(student.trainingGroup||student.groupName||student.group||'').trim().toLowerCase();if(!group||!groups.includes(group))return false;}
 return true;
}
async function androidExamPatch(env,token,path,updates,doc){const u=new URL(firestoreBase(env)+'/'+path.split('/').map(encodeURIComponent).join('/'));for(const k of Object.keys(updates))u.searchParams.append('updateMask.fieldPaths',k);if(doc?.updateTime)u.searchParams.set('currentDocument.updateTime',doc.updateTime);const r=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(updates)})});if(!r.ok){const detail=await r.text().catch(()=> '');console.error('Exam Firestore PATCH failed',r.status,detail.slice(0,500));throw new Error('Firestore update failed (HTTP '+r.status+'): '+detail.replace(/\s+/g,' ').slice(0,220))};return r.status===204?null:await r.json().catch(()=>null)}
async function androidExamAdmin(request,env,auth,path,method){if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can manage examinations'},403);const p=path.split('/').filter(Boolean),examId=decodeURIComponent(p[2]||'');if(!examId)return json({success:false,error:'Exam ID required'},400);const token=auth.accessToken,doc=await firestoreGet(env,token,'exams/'+examId);if(!doc)return json({success:false,error:'Exam not found'},404);const exam=parseFields(doc.fields||{}),now=new Date().toISOString();
if(p.length===3&&method==='PATCH'){let b;try{b=await request.json()}catch{return json({success:false,error:'Invalid JSON'},400)}if(['targetBelt','eligibleGroups','eligibleStudentIds','startAt','closeAt','durationMinutes','totalMarks'].some(k=>b[k]!==undefined)){const attemptDocs=await firestoreListAll(env,token,'examAttempts');if(attemptDocs.some(d=>parseFields(d.fields||{}).examId===examId))return json({success:false,error:'Exam eligibility, timing and marks cannot be changed after a student has started. Create a new exam instead.'},409)}const up={};if(b.title!==undefined)up.title=String(b.title).trim();if(b.category!==undefined)up.category=String(b.category);if(b.instructions!==undefined)up.description=String(b.instructions);if(b.description!==undefined)up.description=String(b.description);if(b.targetBelt!==undefined){const belts=String(b.targetBelt||'').split(/[,;|]+/).map(x=>x.trim().toUpperCase()).filter(x=>x&&x!=='ALL');up.targetType=belts.length?'BELT_RANKS':'ALL';up.targetBeltRanksJson=JSON.stringify(belts)}if(b.eligibleGroups!==undefined)up.eligibleGroups=String(b.eligibleGroups||'').trim().slice(0,500);if(b.eligibleStudentIds!==undefined)up.eligibleStudentIds=String(b.eligibleStudentIds||'').trim().slice(0,3000);if(b.startAt!==undefined)up.opensAt=String(b.startAt);if(b.closeAt!==undefined)up.closesAt=String(b.closeAt);if(b.durationMinutes!==undefined)up.durationMinutes=Math.max(1,Math.min(600,Number(b.durationMinutes)||30));if(b.totalMarks!==undefined)up.totalPoints=Math.max(1,Number(b.totalMarks)||100);if(b.passingMarks!==undefined)up.passingMarks=Math.max(0,Number(b.passingMarks)||0);if(b.isClosed!==undefined)up.status=b.isClosed?'CLOSED':(Date.parse(exam.opensAt)>Date.now()?'SCHEDULED':'OPEN');if(b.isPublished!==undefined)up.isPublished=!!b.isPublished;await androidExamPatch(env,token,'exams/'+examId,up,doc);return json({success:true,exam:{id:examId,...exam,...up}})}
if(p.length===3&&method==='DELETE'){const attempts=(await firestoreListAll(env,token,'examAttempts')).map(x=>parseFields(x.fields||{})).filter(x=>x.examId===examId);if(attempts.length)return json({success:false,error:'This exam has attempts and cannot be deleted. Archive it instead.'},409);const qs=(await firestoreListAll(env,token,'examQuestions')).filter(x=>parseFields(x.fields||{}).examId===examId);for(const q of qs){const id=q.name.split('/').pop();await fetch(new URL(firestoreBase(env)+'/examQuestions/'+encodeURIComponent(id)),{method:'DELETE',headers:{Authorization:'Bearer '+token}})}await fetch(new URL(firestoreBase(env)+'/exams/'+encodeURIComponent(examId)),{method:'DELETE',headers:{Authorization:'Bearer '+token}});return json({success:true,message:'Exam deleted'})}
if(p.length===4&&p[3]==='archive'&&method==='POST'){await androidExamPatch(env,token,'exams/'+examId,{status:'ARCHIVED',archived:true,archivedAt:now},doc);return json({success:true,message:'Exam archived'})}
if(p.length===4&&(p[3]==='open'||p[3]==='close')&&method==='POST'){const status=p[3]==='open'?'OPEN':'CLOSED';await androidExamPatch(env,token,'exams/'+examId,{status},doc);return json({success:true,exam:{id:examId,...exam,status}})}
if(p.length===4&&p[3]==='publish'&&method==='POST'){let b={};try{b=await request.json()}catch{}const published=b.published!==false;await androidExamPatch(env,token,'exams/'+examId,{isPublished:published,status:published?(Date.parse(exam.opensAt)>Date.now()?'SCHEDULED':'OPEN'):'DRAFT'},doc);return json({success:true,published})}
if(p.length===4&&p[3]==='questions'&&method==='GET'){const qs=(await firestoreListAll(env,token,'examQuestions')).map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(q=>q.examId===examId).sort((x,y)=>Number(x.order)-Number(y.order)).map(q=>({id:q.questionId||q.id,questionId:q.questionId||q.id,orderIndex:Number(q.order||0),questionText:q.text||'',type:'MCQ',options:(()=>{try{return JSON.parse(q.choicesJson||'[]')}catch{return []}})(),marks:Number(q.points||1),selectedAnswer:(()=>{try{return JSON.parse(q.choicesJson||'[]')[Number(q.correctIndex)]||''}catch{return ''}})()}));return json({success:true,questions:qs})}
if(p.length===4&&p[3]==='questions'&&method==='POST'){const existingAttempts=await firestoreListAll(env,token,'examAttempts');if(existingAttempts.some(d=>parseFields(d.fields||{}).examId===examId))return json({success:false,error:'Questions cannot be changed after a student has started this exam.'},409);let b;try{b=await request.json()}catch{return json({success:false,error:'Invalid JSON'},400)}const options=Array.isArray(b.options)?b.options.map(x=>String(x)):[],correct=String(b.correctAnswer||''),correctIndex=options.findIndex(x=>x===correct);if(String(b.questionText||'').trim().length<3||options.length<2||correctIndex<0)return json({success:false,error:'Question text, answer options and a valid correct answer are required'},400);const id=androidExamCompatId(),q={questionId:id,examId,text:String(b.questionText).trim(),choicesJson:JSON.stringify(options),correctIndex,points:Math.max(1,Number(b.marks)||1),order:Math.max(1,Number(b.orderIndex)||1),createdAt:now};await firestoreCreate(env,token,'examQuestions',id,q);const qdocs=await firestoreListAll(env,token,'examQuestions'),count=qdocs.filter(x=>parseFields(x.fields||{}).examId===examId).length;await androidExamPatch(env,token,'exams/'+examId,{totalQuestions:count,totalPoints:qdocs.map(x=>parseFields(x.fields||{})).filter(x=>x.examId===examId).reduce((n,x)=>n+Number(x.points||0),0)},doc);return json({success:true,question:{id,questionId:id,questionText:q.text,options,marks:q.points,orderIndex:q.order}})}
if(p.length===5&&p[3]==='questions'&&method==='PATCH'){const existingAttempts=await firestoreListAll(env,token,'examAttempts');if(existingAttempts.some(d=>parseFields(d.fields||{}).examId===examId))return json({success:false,error:'Questions cannot be changed after a student has started this exam.'},409);let b;try{b=await request.json()}catch{return json({success:false,error:'Invalid JSON'},400)}const qid=decodeURIComponent(p[4]),qdoc=await firestoreGet(env,token,'examQuestions/'+qid);if(!qdoc)return json({success:false,error:'Question not found'},404);const q=parseFields(qdoc.fields||{});if(q.examId!==examId)return json({success:false,error:'Question not found'},404);const options=Array.isArray(b.options)?b.options.map(String):JSON.parse(q.choicesJson||'[]'),correct=String(b.correctAnswer??options[Number(q.correctIndex)]??''),ci=options.findIndex(x=>x===correct);const up={};if(b.questionText!==undefined)up.text=String(b.questionText).trim();if(b.options!==undefined)up.choicesJson=JSON.stringify(options);if(b.correctAnswer!==undefined||b.options!==undefined){if(ci<0)return json({success:false,error:'Correct answer must match an option'},400);up.correctIndex=ci}if(b.marks!==undefined)up.points=Math.max(1,Number(b.marks)||1);if(b.orderIndex!==undefined)up.order=Math.max(1,Number(b.orderIndex)||1);await androidExamPatch(env,token,'examQuestions/'+qid,up,qdoc);const latestQuestions=(await firestoreListAll(env,token,'examQuestions')).map(d=>parseFields(d.fields||{})).filter(x=>x.examId===examId);await androidExamPatch(env,token,'exams/'+examId,{totalQuestions:latestQuestions.length,totalPoints:latestQuestions.reduce((sum,x)=>sum+Number(x.points||0),0)},doc);return json({success:true,question:{id:qid,questionId:qid,questionText:up.text||q.text,options,marks:up.points||q.points,orderIndex:up.order||q.order}})}
if(p.length===5&&p[3]==='questions'&&method==='DELETE'){const existingAttempts=await firestoreListAll(env,token,'examAttempts');if(existingAttempts.some(d=>parseFields(d.fields||{}).examId===examId))return json({success:false,error:'Questions cannot be changed after a student has started this exam.'},409);const qid=decodeURIComponent(p[4]),qdoc=await firestoreGet(env,token,'examQuestions/'+qid);if(!qdoc||parseFields(qdoc.fields||{}).examId!==examId)return json({success:false,error:'Question not found'},404);await fetch(new URL(firestoreBase(env)+'/examQuestions/'+encodeURIComponent(qid)),{method:'DELETE',headers:{Authorization:'Bearer '+token}});const latestQuestions=(await firestoreListAll(env,token,'examQuestions')).map(d=>parseFields(d.fields||{})).filter(x=>x.examId===examId);await androidExamPatch(env,token,'exams/'+examId,{totalQuestions:latestQuestions.length,totalPoints:latestQuestions.reduce((sum,x)=>sum+Number(x.points||0),0)},doc);return json({success:true,message:'Question deleted'})}
if(p.length===4&&p[3]==='attempts'&&method==='GET'){const docs=await firestoreListAll(env,token,'examAttempts'),attempts=docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(x=>x.examId===examId).map(x=>({attemptId:x.id,examId,studentId:x.studentId||'',studentName:x.studentName||'Student',status:x.status||'SUBMITTED',startedAt:x.startedAt||'',expiresAt:x.expiresAt||'',submittedAt:x.submittedAt||'',autoScore:Number(x.score||0),finalScore:x.finalScore==null?null:Number(x.finalScore),totalMarks:Number(x.totalPoints||exam.totalPoints||100),passingMarks:Number(x.passingMarks||exam.passingMarks||60),published:x.published===true||x.resultsReleased===true,examinerComments:x.examinerComments||''}));return json({success:true,attempts})}
return json({success:false,error:'Examination operation not found'},404)}
async function androidStudentExam(request,env,examId,attemptId,action){const session=await verifyStudentToken(request,env),token=await getGoogleAccessToken(env),studentDoc=await firestoreGet(env,token,'students/'+session.studentId);if(!studentDoc)return json({success:false,error:'Student not found'},404);const student=studentFromDocument(studentDoc);if(String(student.status||'').toUpperCase()!=='ACTIVE')return json({success:false,error:'Student account is not active'},403);const examDoc=await firestoreGet(env,token,'exams/'+examId);if(!examDoc)return json({success:false,error:'Exam not found'},404);const exam=parseFields(examDoc.fields||{}),now=Date.now(),open=Date.parse(exam.opensAt),close=Date.parse(exam.closesAt);if(action==='start'){if(exam.isPublished===false||!Number.isFinite(open)||!Number.isFinite(close)||now<open||now>close||['DRAFT','CANCELLED','CLOSED','ARCHIVED'].includes(String(exam.status||'').toUpperCase()))return json({success:false,error:'This examination is not open'},409);if(!academyExamStudentEligible(exam,student,session.studentId))return json({success:false,error:'You are not eligible for this examination'},403);const qdocs=await firestoreListAll(env,token,'examQuestions'),examQuestions=qdocs.map(d=>parseFields(d.fields||{})).filter(q=>q.examId===examId).sort((x,y)=>Number(x.order)-Number(y.order));if(!examQuestions.length)return json({success:false,error:'This examination has no questions yet'},409);const attempts=await firestoreListAll(env,token,'examAttempts'),mine=attempts.filter(d=>{const x=parseFields(d.fields||{});return x.examId===examId&&x.studentId===session.studentId});const completed=mine.find(d=>String(parseFields(d.fields||{}).status||'').toUpperCase()!=='IN_PROGRESS');if(completed)return json({success:false,error:'You have already attempted this examination',alreadyAttempted:true},409);const existing=mine.find(d=>String(parseFields(d.fields||{}).status||'').toUpperCase()==='IN_PROGRESS');let attemptId=existing?.name.split('/').pop(),attempt=existing?parseFields(existing.fields||{}):null;if(attempt&&Date.parse(attempt.expiresAt)<=now){await androidExamPatch(env,token,'examAttempts/'+attemptId,{status:'EXPIRED',expiredAt:new Date().toISOString()},existing);return json({success:false,error:'Your examination time has expired. A second attempt is not allowed.'},410)}if(!attempt){attemptId=examId+'_'+session.studentId;const startedAt=new Date().toISOString(),duration=Math.max(1,Math.min(600,Number(exam.durationMinutes)||30)),expiresAt=new Date(Math.min(now+duration*60000,close)).toISOString();attempt={examId,studentId:session.studentId,studentName:String(student.name||''),attemptId,startedAt,expiresAt,status:'IN_PROGRESS',answersJson:'{}',score:0,totalPoints:Number(exam.totalPoints||0),resultsReleased:false};try{await firestoreCreate(env,token,'examAttempts',attemptId,attempt)}catch(e){const raced=await firestoreGet(env,token,'examAttempts/'+attemptId);if(!raced)throw e;attempt=parseFields(raced.fields||{});if(String(attempt.status||'').toUpperCase()!=='IN_PROGRESS')return json({success:false,error:'You have already attempted this examination',alreadyAttempted:true},409)}}const questions=examQuestions.map(q=>({id:q.questionId,questionId:q.questionId,questionText:q.text,type:'MCQ',options:JSON.parse(q.choicesJson||'[]'),marks:Number(q.points||1),orderIndex:Number(q.order||0)}));let saved={};try{saved=JSON.parse(attempt.answersJson||'{}')}catch{}const expires=Date.parse(attempt.expiresAt);return json({success:true,attempt:{attemptId,startedAt:attempt.startedAt,expiresAt:attempt.expiresAt,expiresAtEpochMs:expires,remainingSeconds:Math.max(0,Math.floor((expires-now)/1000)),serverEpochMs:now,savedAnswers:saved,exam:{id:examId,title:exam.title,category:exam.category||'Examination',description:exam.description||'',instructions:exam.description||'',startAt:exam.opensAt,closeAt:exam.closesAt,durationMinutes:Number(exam.durationMinutes)||30,totalQuestions:questions.length,totalMarks:Number(exam.totalPoints||0),passingMarks:Number(exam.passingMarks||60),status:'IN_PROGRESS'},questions}})}
const aid=attemptId,adoc=await firestoreGet(env,token,'examAttempts/'+aid);if(!adoc)return json({success:false,error:'Examination attempt not found'},404);const at=parseFields(adoc.fields||{});if(at.examId!==examId||at.studentId!==session.studentId)return json({success:false,error:'Examination attempt not found'},404);if(at.status!=='IN_PROGRESS')return json({success:false,error:'This examination attempt is no longer active'},409);if(Date.now()>Date.parse(at.expiresAt))return json({success:false,error:'The examination time has expired'},410);let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid answer data'},400)}const answers=body.answers&&typeof body.answers==='object'&&!Array.isArray(body.answers)?body.answers:{};const qdocs=await firestoreListAll(env,token,'examQuestions'),qs=qdocs.map(d=>parseFields(d.fields||{})).filter(q=>q.examId===examId).sort((x,y)=>Number(x.order)-Number(y.order));if(!qs.length)return json({success:false,error:'Examination questions are unavailable'},409);const questionMap=new Map(qs.map(q=>[String(q.questionId),q]));for(const [qid,value] of Object.entries(answers)){const q=questionMap.get(qid);if(!q)return json({success:false,error:'Answer contains an unknown question'},400);let choices=[];try{choices=JSON.parse(q.choicesJson||'[]')}catch{}if(!choices.includes(String(value)))return json({success:false,error:'An answer choice is invalid'},400)}if(action==='save'){const savedAt=new Date().toISOString();await androidExamPatch(env,token,'examAttempts/'+aid,{answersJson:JSON.stringify(answers),lastSavedAt:savedAt},adoc);return json({success:true,savedAt})}if(action==='submit'){if(qs.some(q=>!Object.prototype.hasOwnProperty.call(answers,String(q.questionId))))return json({success:false,error:'Please answer every question before submitting'},400);let score=0;for(const q of qs){let choices=[];try{choices=JSON.parse(q.choicesJson||'[]')}catch{}const answer=String(answers[q.questionId]??''),idx=choices.indexOf(answer);if(idx===Number(q.correctIndex))score+=Number(q.points||0)}const submittedAt=new Date().toISOString(),updates={answersJson:JSON.stringify(answers),score,totalPoints:Number(exam.totalPoints||0),submittedAt,status:'SUBMITTED',resultsReleased:false};await androidExamPatch(env,token,'examAttempts/'+aid,updates,adoc);return json({success:true,receipt:{attemptId:aid,examId,submittedAt,status:'submitted',published:false,scoreObtained:score,totalMarks:Number(exam.totalPoints||0),passingMarks:Number(exam.passingMarks||60),message:'Examination submitted. Official results will appear once published.'}})}return json({success:false,error:'Unknown attempt operation'},404)}
async function androidGradeExamAttempt(request,env,auth,attemptId){
 if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can grade examinations'},403);
 const doc=await firestoreGet(env,auth.accessToken,'examAttempts/'+attemptId);if(!doc)return json({success:false,error:'Attempt not found'},404);
 const at=parseFields(doc.fields||{}),examDoc=await firestoreGet(env,auth.accessToken,'exams/'+at.examId);if(!examDoc)return json({success:false,error:'Exam not found'},404);
 const exam=parseFields(examDoc.fields||{});if(Date.parse(exam.closesAt)>Date.now())return json({success:false,error:'The exam must close before results can be published'},409);
 let b;try{b=await request.json()}catch{return json({success:false,error:'Invalid JSON'},400)}
 const totalMarks=Number(at.totalPoints||exam.totalPoints||0),passingMarks=Number(at.passingMarks??exam.passingMarks??60),score=b.scoreObtained===undefined?Number(at.score||0):Number(b.scoreObtained);
 if(!Number.isFinite(score)||!Number.isFinite(totalMarks)||totalMarks<=0||score<0||score>totalMarks)return json({success:false,error:'Score is outside the allowed range'},400);
 const comments=String(b.examinerComments||'').slice(0,1000),publish=b.publish===true,now=new Date().toISOString(),percentage=Math.round((score/totalMarks)*10000)/100,passed=percentage>=passingMarks;
 const updates={finalScore:score,totalPoints:totalMarks,passingMarks,percentage,passed,result:publish?(passed?'PASS':'FAIL'):'PENDING',examinerComments:comments,gradedAt:now,gradedBy:auth.user.uid,examiner:String(auth.user.email||auth.user.uid),published:publish,resultsReleased:publish};
 if(publish)updates.publishedAt=now;
 const wasPublished=at.published===true||at.resultsReleased===true,changed=wasPublished&&(Number(at.finalScore??at.score??0)!==score||String(at.examinerComments||'')!==comments);
 const writes=[{update:{name:firestoreDocumentName(env,'examAttempts/'+attemptId),fields:firestoreFields(updates)},updateMask:{fieldPaths:Object.keys(updates)},currentDocument:{updateTime:doc.updateTime}}];
 let auditId=null;
 if(changed){auditId=crypto.randomUUID();const audit={attemptId,examId:String(at.examId||''),studentId:String(at.studentId||''),studentName:String(at.studentName||''),changedAt:now,changedBy:auth.user.uid,changedByEmail:String(auth.user.email||''),previousScore:Number(at.finalScore??at.score??0),newScore:score,previousComments:String(at.examinerComments||''),newComments:comments,reason:String(b.correctionReason||'Administrator correction').slice(0,300)};writes.push({update:{name:firestoreDocumentName(env,'examGradeAudit/'+auditId),fields:firestoreFields(audit)},currentDocument:{exists:false}})}
 const response=await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({writes})});
 if(!response.ok){const detail=await response.text().catch(()=> '');console.error('Exam grade commit failed',response.status,detail.slice(0,500));throw new Error('Could not save official grade (HTTP '+response.status+'): '+detail.replace(/\s+/g,' ').slice(0,200))}
 return json({success:true,attemptId,finalScore:score,totalMarks,passingMarks,percentage,passed,result:passed?'PASS':'FAIL',published:publish,publishedAt:updates.publishedAt||at.publishedAt||'',correctionRecorded:!!auditId,auditId});
}

async function createAcademyExam(request,env,auth){
 if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can create exams'},403);
 let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid JSON'},400)}
 const title=String(body.title||'').trim().slice(0,120),description=String(body.description||'').trim().slice(0,1000);
 const targetType=String(body.targetType||'ALL').toUpperCase();
 const belts=Array.isArray(body.targetBeltRanks)?[...new Set(body.targetBeltRanks.map(x=>String(x).toUpperCase()))]:[];
 const allowedBelts=['WHITE','YELLOW','GREEN','BLUE','RED','BLACK'];
 const opensAt=String(body.opensAt||''),closesAt=String(body.closesAt||'');
 const openMs=Date.parse(opensAt),closeMs=Date.parse(closesAt);
 if(title.length<3)return json({success:false,error:'Exam title must be at least 3 characters'},400);
 if(!['ALL','BELT_RANKS'].includes(targetType))return json({success:false,error:'Invalid exam audience'},400);
 if(targetType==='BELT_RANKS'&&(!belts.length||belts.some(x=>!allowedBelts.includes(x))))return json({success:false,error:'Choose at least one valid belt rank'},400);
 if(!Number.isFinite(openMs)||!Number.isFinite(closeMs)||openMs>=closeMs)return json({success:false,error:'Set a valid opening time and a later due date/time'},400);
 if(closeMs<=Date.now())return json({success:false,error:'Exam due date must be in the future'},400);
 if(!Array.isArray(body.questions)||body.questions.length<1||body.questions.length>100)return json({success:false,error:'An exam must contain 1-100 questions'},400);
 const questions=[];let totalPoints=0;
 for(let i=0;i<body.questions.length;i++){
  const q=body.questions[i]||{},text=String(q.text||'').trim(),choices=Array.isArray(q.choices)?q.choices.map(x=>String(x||'').trim()):[],correctIndex=Number(q.correctIndex),points=Number(q.points);
  if(text.length<3||text.length>1000)return json({success:false,error:'Question '+(i+1)+' must contain 3-1000 characters'},400);
  if(choices.length<4||choices.length>6||choices.some(x=>!x||x.length>250))return json({success:false,error:'Question '+(i+1)+' must have 4-6 non-empty answer choices'},400);
  if(!Number.isInteger(correctIndex)||correctIndex<0||correctIndex>=choices.length)return json({success:false,error:'Choose the correct answer for question '+(i+1)},400);
  if(!Number.isInteger(points)||points<1||points>100)return json({success:false,error:'Question '+(i+1)+' points must be 1-100'},400);
  totalPoints+=points;questions.push({questionId:crypto.randomUUID(),examId:'',order:i+1,text,choicesJson:JSON.stringify(choices),correctIndex,points});
 }
 if(totalPoints>10000)return json({success:false,error:'Total exam points cannot exceed 10000'},400);
 const examId=crypto.randomUUID(),now=new Date().toISOString(),status=openMs>Date.now()?'SCHEDULED':'OPEN';
 const exam={title,description,targetType,targetBeltRanksJson:JSON.stringify(belts),opensAt,closesAt,status,totalQuestions:questions.length,totalPoints,resultsReleased:false,createdAt:now,createdBy:auth.user.uid};
 const writes=[{update:{name:firestoreDocumentName(env,'exams/'+examId),fields:firestoreFields(exam)},updateMask:{fieldPaths:Object.keys(exam)},currentDocument:{exists:false}}];
 for(const q of questions){q.examId=examId;writes.push({update:{name:firestoreDocumentName(env,'examQuestions/'+q.questionId),fields:firestoreFields(q)},updateMask:{fieldPaths:Object.keys(q)},currentDocument:{exists:false}})}
 const response=await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({writes})});
 if(!response.ok)throw new Error('Could not save exam: '+(await response.text()).slice(0,240));
 return json({success:true,examId,title,status,totalQuestions:questions.length,totalPoints});
}
async function listAcademyExams(env,auth){
 if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can view exams'},403);
 const [docs,questionDocs,attemptDocs]=await Promise.all([firestoreListAll(env,auth.accessToken,'exams'),firestoreListAll(env,auth.accessToken,'examQuestions'),firestoreListAll(env,auth.accessToken,'examAttempts')]);
 const questions=questionDocs.map(d=>parseFields(d.fields||{})),attempts=attemptDocs.map(d=>parseFields(d.fields||{}));
 const exams=docs.map(d=>{const id=d.name.split('/').pop(),e=parseFields(d.fields||{});let ranks=[];try{ranks=JSON.parse(e.targetBeltRanksJson||'[]')}catch{}return {id,...e,targetBeltRanks:ranks,targetBelt:ranks[0]||'ALL',category:e.category||'Examination',instructions:e.description||'',startAt:e.opensAt,closeAt:e.closesAt,durationMinutes:Number(e.durationMinutes||30),totalMarks:Number(e.totalPoints||100),isPublished:e.isPublished!==false&&e.status!=='DRAFT',isClosed:e.status==='CLOSED'||e.status==='ARCHIVED',isArchived:e.status==='ARCHIVED',questions:questions.filter(q=>q.examId===id).sort((a,b)=>Number(a.order)-Number(b.order)).map(q=>({id:q.questionId,questionId:q.questionId,questionText:q.text,type:'MCQ',options:JSON.parse(q.choicesJson||'[]'),correctAnswer:(JSON.parse(q.choicesJson||'[]')[Number(q.correctIndex)]||''),marks:Number(q.points||1),orderIndex:Number(q.order||0)})),submittedCount:attempts.filter(a=>a.examId===id&&a.status!=='IN_PROGRESS').length,attemptCount:attempts.filter(a=>a.examId===id).length,inProgressCount:attempts.filter(a=>a.examId===id&&a.status==='IN_PROGRESS').length}}).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
 return json({success:true,exams});
}
async function releaseAcademyExamResults(env,auth,examId){
 if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can release results'},403);
 if(!/^[0-9a-f-]{36}$/i.test(examId))return json({success:false,error:'Invalid exam ID'},400);
 const doc=await firestoreGet(env,auth.accessToken,'exams/'+examId);if(!doc)return json({success:false,error:'Exam not found'},404);
 const exam=parseFields(doc.fields||{});if(exam.resultsReleased===true)return json({success:true,message:'Results were already released'});
 if(!Number.isFinite(Date.parse(exam.closesAt))||Date.parse(exam.closesAt)>Date.now())return json({success:false,error:'Results can be released only after the exam due date has passed'},409);
 const now=new Date().toISOString(),updates={resultsReleased:true,resultsReleasedAt:now,status:'RESULTS_RELEASED',releasedBy:auth.user.uid};
 const u=new URL(firestoreBase(env)+'/exams/'+encodeURIComponent(examId));for(const k of Object.keys(updates))u.searchParams.append('updateMask.fieldPaths',k);
 u.searchParams.set('currentDocument.updateTime',doc.updateTime);
 const r=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(updates)})});
 if(!r.ok){const detail=await r.text().catch(()=> '');console.error('Exam results release failed',r.status,detail.slice(0,500));throw new Error('Firestore result release failed (HTTP '+r.status+'): '+detail.replace(/\s+/g,' ').slice(0,220))};
 const announcement='Exam results are now available for '+String(exam.title||'your online examination')+'. Open the student portal to view your score.';
 try{if(exam.targetType==='BELT_RANKS'){let ranks=[];try{ranks=JSON.parse(exam.targetBeltRanksJson||'[]')}catch{}for(const belt of ranks)await createNotificationJob(env,auth,{type:'GROUP',belt},announcement,'EXAM_RESULTS_RELEASED')}else await createNotificationJob(env,auth,{type:'ALL'},announcement,'EXAM_RESULTS_RELEASED')}catch(e){console.error('Exam result notification queue failed',e?.message||String(e))}
 return json({success:true,message:'Exam results are now visible to eligible students',examId,resultsReleasedAt:now,notificationQueued:true});
}
async function getStudentAvailableExams(request,env){
 const session=await verifyStudentToken(request,env),token=await getGoogleAccessToken(env),studentDoc=await firestoreGet(env,token,'students/'+session.studentId);
 if(!studentDoc)return json({success:false,error:'Student not found'},404);
 const student=studentFromDocument(studentDoc);if(String(student.status||'').toUpperCase()!=='ACTIVE')return json({success:false,error:'Student account is not active'},403);
 const [examDocs,questionDocs,attemptDocs]=await Promise.all([firestoreListAll(env,token,'exams'),firestoreListAll(env,token,'examQuestions'),firestoreListAll(env,token,'examAttempts')]);
 const now=Date.now(),belt=String(student.currentBelt||'WHITE').toUpperCase(),questions=questionDocs.map(d=>parseFields(d.fields||{})),attempts=attemptDocs.map(d=>parseFields(d.fields||{})),exams=[];
 for(const d of examDocs){const e=parseFields(d.fields||{}),id=d.name.split('/').pop();if(e.status==='DRAFT'||e.status==='CANCELLED'||e.isPublished===false)continue;if(!academyExamStudentEligible(e,student,session.studentId))continue;const start=Date.parse(e.opensAt),end=Date.parse(e.closesAt);if(!Number.isFinite(start)||!Number.isFinite(end)||now>end)continue;const studentAttempt=attempts.find(a=>a.examId===id&&String(a.studentId)===session.studentId);if(studentAttempt&&String(studentAttempt.status||'').toUpperCase()!=='IN_PROGRESS')continue;const item={examId:id,id,title:e.title,description:e.description||'',opensAt:e.opensAt,closesAt:e.closesAt,startAt:e.opensAt,closeAt:e.closesAt,durationMinutes:Number(e.durationMinutes||30),totalQuestions:Number(e.totalQuestions||0),totalPoints:Number(e.totalPoints||0),totalMarks:Number(e.totalPoints||0),passingMarks:Number(e.passingMarks||60),targetBelt:(()=>{try{return JSON.parse(e.targetBeltRanksJson||'[]')[0]||'ALL'}catch{return 'ALL'}})(),hasSubmittedAttempt:false,attemptId:studentAttempt?.attemptId||'',status:studentAttempt?'IN_PROGRESS':(start>now?'SCHEDULED':'OPEN')};if(start<=now)item.questions=questions.filter(q=>q.examId===id).sort((a,b)=>Number(a.order)-Number(b.order)).map(q=>({id:q.questionId,questionId:q.questionId,questionText:q.text,type:'MCQ',options:JSON.parse(q.choicesJson||'[]'),marks:Number(q.points||1),orderIndex:Number(q.order||0)}));exams.push(item);}
 return json({success:true,exams});
}
async function submitStudentExam(request,env,examId){
 const session=await verifyStudentToken(request,env),token=await getGoogleAccessToken(env);
 if(!/^[0-9a-f-]{36}$/i.test(examId))return json({success:false,error:'Invalid exam ID'},400);
 const studentDoc=await firestoreGet(env,token,'students/'+session.studentId);if(!studentDoc)return json({success:false,error:'Student not found'},404);
 const student=studentFromDocument(studentDoc);if(String(student.status||'').toUpperCase()!=='ACTIVE')return json({success:false,error:'Student account is not active'},403);
 const examDoc=await firestoreGet(env,token,'exams/'+examId);if(!examDoc)return json({success:false,error:'Exam not found'},404);
 const exam=parseFields(examDoc.fields||{}),now=Date.now(),start=Date.parse(exam.opensAt),end=Date.parse(exam.closesAt);
 if(['DRAFT','CANCELLED'].includes(String(exam.status||'').toUpperCase())||exam.resultsReleased===true||!Number.isFinite(start)||!Number.isFinite(end)||now<start||now>end)return json({success:false,error:'This exam is not currently accepting submissions'},409);
 let ranks=[];try{ranks=JSON.parse(exam.targetBeltRanksJson||'[]')}catch{}if(exam.targetType==='BELT_RANKS'&&!ranks.includes(String(student.currentBelt||'WHITE').toUpperCase()))return json({success:false,error:'This exam is not assigned to your belt rank'},403);
 const attemptId=examId+'_'+session.studentId,old=await firestoreGet(env,token,'examAttempts/'+attemptId);if(old)return json({success:false,error:'You have already submitted this exam',alreadySubmitted:true},409);
 let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid submission'},400)}if(!Array.isArray(body.answers))return json({success:false,error:'Answers are required'},400);
 const qdocs=await firestoreListAll(env,token,'examQuestions'),qs=qdocs.map(d=>parseFields(d.fields||{})).filter(q=>q.examId===examId).sort((a,b)=>Number(a.order)-Number(b.order));if(!qs.length)return json({success:false,error:'Exam questions are unavailable'},409);
 const submitted=new Map();for(const a of body.answers){if(!a||typeof a.questionId!=='string'||!Number.isInteger(Number(a.choiceIndex)))return json({success:false,error:'Invalid answer format'},400);if(submitted.has(a.questionId))return json({success:false,error:'Duplicate answer detected'},400);submitted.set(a.questionId,Number(a.choiceIndex));}
 if(submitted.size!==qs.length||qs.some(q=>!submitted.has(q.questionId)))return json({success:false,error:'Please answer every question before submitting'},400);
 let score=0;const answerRecords=[];for(const q of qs){const choices=JSON.parse(q.choicesJson||'[]'),choice=submitted.get(q.questionId);if(choice<0||choice>=choices.length)return json({success:false,error:'An answer choice is invalid'},400);if(choice===Number(q.correctIndex))score+=Number(q.points);answerRecords.push({questionId:q.questionId,choiceIndex:choice});}
 const data={examId,studentId:session.studentId,studentName:String(student.name||''),answersJson:JSON.stringify(answerRecords),score,totalPoints:Number(exam.totalPoints||0),submittedAt:new Date().toISOString(),status:'SUBMITTED',resultsReleased:false};
 try{await firestoreCreate(env,token,'examAttempts',attemptId,data)}catch(e){const existing=await firestoreGet(env,token,'examAttempts/'+attemptId);if(existing)return json({success:false,error:'You have already submitted this exam',alreadySubmitted:true},409);throw e}
 return json({success:true,message:'Exam submitted successfully. Your score will be visible after the academy releases results.',submittedAt:data.submittedAt});
}
async function getStudentExamResultsWithReleases(env,session){
 const old=await handleStudentExamResults(env,session),base=await old.json(),token=await getGoogleAccessToken(env);
 const [attemptDocs,examDocs]=await Promise.all([firestoreListAll(env,token,'examAttempts'),firestoreListAll(env,token,'exams')]);
 const exams=new Map(examDocs.map(d=>[d.name.split('/').pop(),parseFields(d.fields||{})]));
 const results=attemptDocs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(a=>String(a.studentId)===session.studentId&&(exams.get(a.examId)?.resultsReleased===true||a.published===true||a.resultsReleased===true)).map(a=>{const exam=exams.get(a.examId)||{},score=Number(a.finalScore??a.score??0),total=Number(a.totalPoints||exam.totalPoints||0),passing=Number(a.passingMarks??exam.passingMarks??60),percentage=total>0?Math.round((score/total)*10000)/100:null,passed=percentage!==null?percentage>=passing:(typeof a.passed==='boolean'?a.passed:false);return {id:a.id,attemptId:a.id,examTitle:exam.title||'Online exam',examCategory:exam.category||'Online Examination',targetBelt:(()=>{try{return JSON.parse(exam.targetBeltRanksJson||'[]').join(', ')}catch{return ''}})(),studentName:a.studentName||'',studentId:a.studentId||'',date:a.submittedAt||a.publishedAt||'',scoreObtained:score,totalMarks:total,passingMarks:passing,percentage,passed,result:passed?'PASS':'FAIL',score:total>0?String(score)+'/'+String(total):String(score),examiner:a.examiner||a.gradedBy||'',examinerComments:String(a.examinerComments||''),published:true,publishedAt:a.publishedAt||exam.resultsReleasedAt||''}});
 return json({success:true,results:[...(base.results||[]),...results].sort((a,b)=>String(b.date||b.examDate||'').localeCompare(String(a.date||a.examDate||'')))});
}

function academyPortalTheme(html,kind){var css=":root{--navy:#142b46;--gold:#c49a42;--ink:#1d2939;--muted:#667085;--line:#e5e9ef;--page:#f4f6fa}*{box-sizing:border-box}html,body{background:var(--page);color:var(--ink);font:14px/1.45 system-ui,-apple-system,\"Segoe UI\",sans-serif;-webkit-font-smoothing:antialiased}button{border-radius:9px!important;font-weight:650!important}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #c49a4255!important;outline-offset:2px}button:disabled{opacity:.58}input,select,textarea{min-height:42px!important;border:1px solid #d5deea!important;border-radius:9px!important}.card{background:#fff!important;border:1px solid var(--line)!important;border-radius:13px!important;box-shadow:0 3px 14px #142b460d!important;padding:14px!important}.muted,.small{color:var(--muted)!important}.notice{border-radius:10px!important;padding:11px 13px!important}"+(kind==='admin'?".portal-header{height:62px!important;padding:0 16px!important;background:#142b46!important;color:#fff!important;border:0!important;border-bottom:2px solid #c49a42!important;box-shadow:0 3px 14px #142b4625!important}.portal-header .header-title small{color:#e6c77f!important;font-size:10px!important;letter-spacing:1px!important}.portal-header .header-title h1{color:#fff!important;font-size:17px!important;margin:1px 0!important}.portal-header .header-meta{color:#e2e9f0!important;font-size:11px!important}.wrap{max-width:1180px!important;padding:78px 16px 34px!important}.panel{max-width:1180px!important;margin:auto!important}.panel h2{font-size:16px!important;color:#142b46!important;margin:10px 0!important}.topline{gap:10px!important;margin-bottom:10px!important}.grid{gap:10px!important}.stat{font-size:23px!important;line-height:1.15!important;color:#142b46!important}.item{padding:11px 0!important;border-color:#edf1f6!important}.panel button,.topline button,.actions button{min-height:38px!important;padding:8px 11px!important;font-size:12px!important}#tabs.tabs:not(.hidden){position:fixed!important;z-index:45!important;top:62px!important;bottom:0!important;left:0!important;width:224px!important;display:flex!important;flex-direction:column!important;gap:3px!important;overflow-y:auto!important;padding:15px 11px!important;background:#fff!important;border:0!important;border-right:1px solid var(--line)!important;border-radius:0!important}#tabs .nav-section-label,#tabs .sidebar-footer{display:none!important}#tabs button{width:100%!important;min-height:42px!important;display:flex!important;flex-direction:row!important;align-items:center!important;gap:10px!important;margin:1px 0!important;padding:8px 10px!important;border:1px solid transparent!important;background:transparent!important;color:#475467!important;text-align:left!important;font-size:12px!important;box-shadow:none!important}#tabs button .nav-icon{width:22px!important;color:#c49a42!important;font-size:16px!important}#tabs button.active{background:#f4f6f9!important;color:#142b46!important;border-left:3px solid #c49a42!important}#navOverlay{display:none!important}@media(max-width:720px){body{padding-bottom:88px!important}.portal-header{height:58px!important;padding:0 12px!important}.portal-header .header-title h1{font-size:16px!important}.portal-header .menu-toggle{display:none!important}.wrap{padding:72px 12px 100px!important}#tabs.tabs:not(.hidden){top:auto!important;bottom:0!important;left:0!important;right:0!important;width:100%!important;height:auto!important;max-height:78px!important;display:flex!important;flex-direction:row!important;gap:3px!important;overflow-x:auto!important;overflow-y:hidden!important;padding:6px 6px calc(6px + env(safe-area-inset-bottom))!important;background:#fff!important;border:0!important;border-top:1px solid var(--line)!important;box-shadow:0 -4px 18px #142b4618!important}#tabs button{flex:0 0 70px!important;width:70px!important;min-width:70px!important;min-height:54px!important;display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;gap:2px!important;margin:0!important;padding:4px 2px!important;border:0!important;border-radius:9px!important;background:transparent!important;text-align:center!important;font-size:10px!important;white-space:normal!important}#tabs button .nav-icon{width:auto!important;font-size:16px!important}#tabs button.active{background:#f5f7fa!important;border:0!important;border-bottom:2px solid #c49a42!important}.grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}.card{padding:13px!important}}@media(min-width:721px){.wrap{margin-left:224px!important;padding-top:80px!important}.portal-header{padding-left:240px!important}}":".brand{background:#142b46!important;color:#fff!important;border:0!important;border-top:3px solid #c49a42!important;border-radius:13px!important;padding:16px!important;box-shadow:0 5px 18px #142b461f!important}.brand h1{color:#fff!important;font-size:17px!important}.brand p{color:#dce5ef!important;font-size:12px!important}.logo{width:36px!important;height:36px!important;border-radius:10px!important;background:#ffffff12!important;border-color:#d7b66d!important;color:#f2d58f!important}.wrap{max-width:1000px!important;padding:13px!important}.card h2{font-size:16px!important}.home-fee{border-top:3px solid #c49a42!important}.portal-shell{gap:14px!important}.side-nav{background:#fff!important;border:1px solid var(--line)!important;border-radius:13px!important;box-shadow:0 3px 14px #142b460d!important;padding:10px!important}.side-nav .side-link{border-radius:9px!important;min-height:42px!important;margin:2px 0!important;font-size:12px!important}.side-nav .side-link.active{background:#f4f6f9!important;color:#142b46!important;border-left:3px solid #c49a42!important}.mobile-topbar{border:1px solid var(--line)!important;border-radius:11px!important;background:#fff!important;padding:8px!important}@media(max-width:700px){body{padding-bottom:82px!important}.wrap{padding:10px 12px 92px!important}.portal-shell{display:block!important;margin-top:8px!important}#studentSideNav.side-nav{position:fixed!important;z-index:60!important;left:0!important;right:0!important;top:auto!important;bottom:0!important;width:100%!important;height:auto!important;max-height:76px!important;display:flex!important;flex-direction:row!important;align-items:stretch!important;justify-content:space-around!important;gap:2px!important;padding:6px 5px calc(6px + env(safe-area-inset-bottom))!important;margin:0!important;overflow-x:auto!important;overflow-y:hidden!important;border:0!important;border-top:1px solid var(--line)!important;border-radius:13px 13px 0 0!important;background:#fff!important;box-shadow:0 -4px 18px #142b4618!important;transform:none!important}#studentSideNav>strong{display:none!important}#studentSideNav button{flex:1 0 54px!important;width:auto!important;min-width:54px!important;min-height:52px!important;margin:0!important;padding:4px 2px!important;display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;gap:2px!important;border:0!important;border-radius:9px!important;background:transparent!important;color:#526174!important;font-size:9px!important;line-height:1.15!important;text-align:center!important;white-space:normal!important;box-shadow:none!important}#studentSideNav button:before{font-size:16px!important;line-height:18px!important;color:#c49a42!important}#studentSideNav button[data-view=\"profile\"]:before{content:\"⌂\"}#studentSideNav button[data-view=\"edit\"]:before{content:\"◉\"}#studentSideNav button[data-view=\"pin\"]:before{content:\"⚙\"}#studentSideNav button[data-view=\"fees\"]:before{content:\"◈\"}#studentSideNav button[data-view=\"exams\"]:before{content:\"▣\"}#studentSideNav #sideLogout:before{content:\"⋯\"}#studentSideNav button.active{background:#f5f7fa!important;color:#142b46!important;border-bottom:2px solid #c49a42!important}#drawerBackdrop{display:none!important}.mobile-topbar{display:flex!important;position:sticky!important;top:0!important;z-index:20!important}.grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}.card{padding:13px!important}}");if(kind==='admin')css += ".dashboard-hero{position:relative;isolation:isolate;overflow:hidden;display:flex;align-items:center;justify-content:space-between;gap:18px;min-height:190px;padding:25px 26px;margin:0 0 23px;border:1px solid #284c70;border-radius:20px;background:radial-gradient(circle at 86% 22%,rgba(196,154,69,.23),transparent 30%),linear-gradient(120deg,#102943 0%,#173b5e 58%,#244d70 100%);color:#fff;box-shadow:0 12px 28px rgba(18,47,75,.16)}.dashboard-hero:after{content:\"\";position:absolute;z-index:-1;width:250px;height:250px;right:6%;top:-135px;border:1px solid rgba(231,197,125,.25);border-radius:50%;box-shadow:0 0 0 22px rgba(255,255,255,.025),0 0 0 48px rgba(255,255,255,.02)}.hero-copy{max-width:650px}.hero-kicker,.section-eyebrow{display:block;color:#d8b76e;font-size:9px;font-weight:850;letter-spacing:1.45px}.hero-copy h2{margin:9px 0 6px!important;color:#fff!important;font-size:clamp(21px,3vw,29px)!important;letter-spacing:-.7px}.hero-copy p{max-width:560px;margin:0;color:#d2deea;font-size:12px;line-height:1.7}.hero-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:17px}.hero-actions button{width:auto!important;min-height:37px!important;margin:0!important;padding:8px 13px!important;border:1px solid #d3b36f!important;border-radius:9px!important;background:#c49a45!important;color:#172f49!important;font-size:11px!important;font-weight:800!important;box-shadow:none!important}.hero-actions button span{margin-left:8px}.hero-actions .hero-action-light{border-color:#ffffff5c!important;background:#ffffff12!important;color:#fff!important}.hero-mark{display:flex;flex-direction:column;align-items:center;gap:9px;flex:0 0 125px}.hero-mark span{width:88px;height:88px;display:grid;place-items:center;border:1px solid #d8b76e;border-radius:24px;transform:rotate(-5deg);background:#ffffff0d;color:#f1d28c;font-size:32px;font-weight:900;letter-spacing:-2px;box-shadow:inset 0 0 0 5px #ffffff08}.hero-mark small{color:#c9d6e3;font-size:7px;letter-spacing:1px;text-align:center;white-space:nowrap}.dashboard-section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:7px 0 12px}.dashboard-section-head h2{margin:3px 0 2px!important;color:#173454!important;font-size:17px!important;letter-spacing:-.35px}.dashboard-section-head p{margin:0;color:#7b899a;font-size:11px}.dashboard-section-head .section-eyebrow{color:#a17a32;font-size:8px}.refresh-button{width:auto!important;min-height:36px!important;margin:0!important;padding:7px 12px!important;border:1px solid #dce4ec!important;border-radius:9px!important;background:#fff!important;color:#173454!important;font-size:11px!important;box-shadow:none!important}.queue-heading{margin-top:23px}.queue-heading h2{font-size:15px!important}#stats{gap:11px!important;margin-bottom:4px}#stats>.card{position:relative;min-height:104px!important;padding:15px 15px 13px!important;border:1px solid #e5ebf2!important;border-radius:14px!important;background:linear-gradient(145deg,#fff,#fbfcfe)!important;box-shadow:0 4px 14px rgba(22,52,84,.045)!important}#stats>.card:before{content:\"\";position:absolute;left:0;top:14px;bottom:14px;width:3px;border-radius:0 4px 4px 0;background:#c49a45}#stats>.card:nth-child(2n):before{background:#7c9bb9}#stats>.card>div:first-child{font-size:10px!important;font-weight:650;color:#7a8797!important}#stats .stat{margin-top:9px!important;font-size:27px!important;font-weight:850!important;letter-spacing:-.8px!important;color:#173454!important}#overviewQueue{gap:11px!important;margin-top:0}#overviewQueue>.card{padding:16px!important;border-radius:14px!important;border:1px solid #e5ebf2!important;box-shadow:0 4px 14px rgba(22,52,84,.045)!important}#overviewQueue .stat{font-size:25px!important}#home>.card:last-child{margin-top:18px!important;border-radius:14px!important;background:#fff!important}#home>.card:last-child>b{color:#173454;font-size:12px}#home>.card:last-child p{font-size:11px;line-height:1.6}@media(max-width:720px){.dashboard-hero{min-height:0;padding:20px 17px;margin-bottom:20px;border-radius:16px}.hero-copy h2{font-size:21px!important}.hero-copy p{font-size:11px}.hero-mark{flex-basis:75px}.hero-mark span{width:62px;height:62px;border-radius:17px;font-size:23px}.hero-mark small{white-space:normal;font-size:6px}.hero-actions{margin-top:13px}.hero-actions button{font-size:10px!important;padding:7px 9px!important}.dashboard-section-head{margin-bottom:10px}.dashboard-section-head h2{font-size:15px!important}.dashboard-section-head p{font-size:10px}#stats>.card{min-height:91px!important;padding:12px!important}#stats .stat{font-size:24px!important}}@media(max-width:380px){.dashboard-hero{padding:16px 13px}.hero-mark{display:none}.hero-copy h2{font-size:19px!important}.hero-actions button{flex:1}.dashboard-section-head{align-items:flex-start}.refresh-button{font-size:10px!important;padding:6px 8px!important}}";return String(html).replace('</head>','<style id="biruk-premium-portal-theme">'+css+'</style></head>');}
function handleStudentPortal(){return new Response("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover\">\n<meta name=\"theme-color\" content=\"#101a29\">\n<title>Biruk Taekwondo Academy</title>\n<script src=\"https://telegram.org/js/telegram-web-app.js\"></script>\n<style>\n:root{color-scheme:dark;--bg:#0b1320;--surface:#111e2e;--surface2:#17263a;--surface3:#20334a;--ink:#f4f6fa;--muted:#9aaabd;--line:#26384d;--gold:#e4c16d;--gold2:#b78c3d;--green:#55c99a;--red:#f18b8b;--tg-bg:var(--bg);--tg-text:var(--ink);--tg-hint:var(--muted);--tg-button:var(--gold);--tg-button-text:#17202c}\n*{box-sizing:border-box}html{background:var(--bg)}body{margin:0;background:radial-gradient(ellipse at 85% -8%,#253b55 0,transparent 42%),var(--bg);color:var(--ink);font:15px/1.45 Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif;padding:0 0 calc(88px + env(safe-area-inset-bottom));-webkit-font-smoothing:antialiased}\nbutton{font:inherit;color:inherit}.app{max-width:720px;margin:auto;padding:14px 16px 28px}.topline{display:flex;align-items:center;justify-content:space-between;margin:4px 2px 15px}.brand{display:flex;align-items:center;gap:10px}.crest{width:40px;height:40px;border:1px solid #caa85e;border-radius:13px;background:linear-gradient(145deg,#f0d994,#bd913d);display:grid;place-items:center;color:#18263a;font-weight:950;letter-spacing:-1px;box-shadow:0 5px 18px #d3ad5430}.brand small{display:block;color:var(--gold);font-size:9px;letter-spacing:.17em;font-weight:850}.brand strong{display:block;font-size:12px;letter-spacing:.045em}.secure{font-size:9px;color:#a6b5c5;border:1px solid var(--line);border-radius:20px;padding:6px 9px;display:flex;align-items:center;gap:5px}.dot{width:6px;height:6px;border-radius:50%;background:var(--green);box-shadow:0 0 8px #55c99a80}\n.hero{position:relative;overflow:hidden;border:1px solid #d8b45c55;border-radius:23px;padding:20px;background:linear-gradient(130deg,#1a2c42 0%,#142236 58%,#263b50 100%);box-shadow:0 16px 38px #0005;margin-bottom:17px}.hero:before{content:\"\";position:absolute;width:210px;height:210px;border:1px solid #d9b75c25;border-radius:50%;right:-95px;top:-100px;box-shadow:0 0 0 20px #d9b75c08,0 0 0 42px #d9b75c06}.hero:after{content:\"🥋\";position:absolute;right:17px;bottom:4px;font-size:76px;opacity:.12;filter:grayscale(1);transform:rotate(-12deg)}.hero-content{position:relative;z-index:1}.eyebrow{font-size:9px;letter-spacing:.2em;color:var(--gold);font-weight:850}.greeting{margin-top:22px;color:#b9c6d4;font-size:12px}.hero h1{font-size:26px;letter-spacing:-.045em;line-height:1.12;margin:4px 0 7px;max-width:75%}.hero p{font-size:11px;color:#bdc9d7;margin:0}.hero-foot{display:flex;align-items:center;gap:7px;margin-top:17px;color:#e5d5ad;font-size:9px;letter-spacing:.06em}.hero-foot span{height:1px;width:26px;background:var(--gold)}\n.section-head{display:flex;justify-content:space-between;align-items:center;margin:22px 2px 11px}.section-head h2{font-size:14px;margin:0;letter-spacing:-.015em}.section-head small{font-size:9px;color:var(--muted)}\n.profile-card{display:flex;align-items:center;gap:12px;background:linear-gradient(110deg,#17283b,#132033);border:1px solid #2b4057;border-radius:18px;padding:13px}.avatar{width:46px;height:46px;border-radius:15px;display:grid;place-items:center;background:linear-gradient(145deg,#f0d994,#bd913d);color:#17263a;font-size:16px;font-weight:900}.profile-copy{min-width:0;flex:1}.profile-copy strong{display:block;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.profile-copy small{font-size:10px;color:var(--muted)}.member-tag{border:1px solid #d6b45b55;color:var(--gold);border-radius:20px;padding:5px 8px;font-size:9px;font-weight:800;white-space:nowrap}\n.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.tile{background:linear-gradient(145deg,var(--surface2),var(--surface));border:1px solid var(--line);border-radius:17px;padding:14px;min-width:0;box-shadow:0 5px 18px #0002}.tile-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}.tile-icon{width:32px;height:32px;border-radius:11px;display:grid;place-items:center;background:#d9b45b17;color:var(--gold);font-size:16px}.tile-kicker{font-size:9px;color:var(--muted)}.tile strong{display:block;font-size:16px;line-height:1.25;overflow-wrap:anywhere}.tile small{display:block;font-size:9px;color:var(--muted);margin-top:5px}.progress-card{background:linear-gradient(115deg,#192b40,#142236);border:1px solid #34475a;border-radius:18px;padding:15px}.progress-top{display:flex;justify-content:space-between;align-items:center;gap:10px}.progress-top strong{font-size:12px}.belt-label{font-size:9px;color:var(--gold);font-weight:800;border:1px solid #d6b45b55;padding:5px 8px;border-radius:20px}.belt-track{display:flex;align-items:center;gap:5px;margin:16px 0 9px}.belt-step{height:7px;border-radius:9px;flex:1;background:#35465a}.belt-step.done{background:linear-gradient(90deg,#b88b3a,#edcf82);box-shadow:0 0 10px #d9b45b40}.progress-note{display:flex;justify-content:space-between;color:var(--muted);font-size:9px}\n.panel{background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:14px}.list{display:grid}.list-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid var(--line)}.list-row:last-child{border:0}.list-row strong{font-size:11px}.list-row small{display:block;color:var(--muted);font-size:9px;margin-top:3px}.list-value{font-size:10px;color:#dce4ec;text-align:right;overflow-wrap:anywhere}.pill{font-size:9px;font-weight:800;padding:5px 9px;border-radius:20px;background:#153e36;color:#70d9b2;white-space:nowrap}.pill.pending{background:#49391e;color:#f0ce7e}.pill.neutral{background:#26364a;color:#b7c4d3}\n.notice{background:#1c2c40;border:1px solid #34485e;border-radius:14px;padding:13px;color:#c0ccda;font-size:10px}.notice b{color:var(--gold)}.empty-icon{font-size:20px;margin-bottom:5px}\n.page{display:none}.page.active{display:block}.nav{position:fixed;z-index:10;left:0;right:0;bottom:0;padding:8px 9px calc(8px + env(safe-area-inset-bottom));background:#101b2aee;backdrop-filter:blur(18px);border-top:1px solid #314156;display:flex;justify-content:center;gap:3px}.nav button{border:0;background:transparent;color:#8fa0b4;border-radius:13px;min-width:0;flex:1;padding:7px 3px 6px;font-size:9px;font-weight:750;display:grid;justify-items:center;gap:4px}.nav button .nav-icon{font-size:17px;line-height:1.1}.nav button.active{background:#d6b45b18;color:var(--gold)}\n.state{max-width:390px;margin:22vh auto 0;text-align:center;padding:26px}.state .crest{margin:0 auto 17px}.state h2{font-size:19px;margin:8px 0}.state p{font-size:12px;color:var(--muted);line-height:1.6}.retry{border:0;border-radius:12px;background:linear-gradient(120deg,#efd58d,#bd913e);color:#18263a;padding:12px 20px;font-weight:850;font-size:12px}.loading{width:27px;height:27px;border:2px solid #35465a;border-top-color:var(--gold);border-radius:50%;animation:spin .8s linear infinite;margin:18px auto}@keyframes spin{to{transform:rotate(360deg)}}.hidden{display:none!important}\n@media(min-width:560px){.app{padding:22px 22px 32px}.hero{padding:26px}.hero h1{font-size:30px}.grid{gap:13px}.tile{padding:17px}}\n@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}\n</style>\n</head>\n<body>\n<main id=\"loading\" class=\"state\"><div class=\"crest\">BT</div><div class=\"loading\"></div><h2>Preparing your academy</h2><p>Securely connecting your Telegram account…</p></main>\n<main id=\"outside\" class=\"state hidden\"><div class=\"crest\">BT</div><h2>Open inside Telegram</h2><p>This student portal is designed to open from the official academy bot. Return to your Telegram chat and tap <b>Open Student Portal</b>.</p></main>\n<main id=\"error\" class=\"state hidden\"><div class=\"crest\">BT</div><h2 id=\"errorTitle\">Student portal unavailable</h2><p id=\"errorText\">Please try again from the academy Telegram bot.</p><button class=\"retry\" id=\"retry\">Try again</button><a class='retry' href='/admin-portal' style='display:inline-block;margin-top:10px;text-decoration:none'>Administrator portal</a></main>\n<div id=\"app\" class=\"app hidden\">\n<div class=\"topline\"><div class=\"brand\"><div class=\"crest\">BT</div><div><small>OFFICIAL STUDENT PORTAL</small><strong>BIRUK TAEKWONDO ACADEMY</strong></div></div><div class=\"secure\"><i class=\"dot\"></i> SECURE · <a href='/admin-portal' style='color:inherit;text-decoration:underline'>Admin</a></div></div>\n<header class=\"hero\"><div class=\"hero-content\"><div class=\"eyebrow\">DISCIPLINE · RESPECT · EXCELLENCE</div><div class=\"greeting\">WELCOME BACK</div><h1 id=\"studentName\">Athlete</h1><p>Your journey. Your discipline. Your progress.</p><div class=\"hero-foot\"><span></span> TRAIN WITH PURPOSE</div></div></header>\n<section id=\"home\" class=\"page active\">\n<div class=\"profile-card\"><div class=\"avatar\" id=\"initials\">BT</div><div class=\"profile-copy\"><strong id=\"profileName\">Academy Student</strong><small id=\"studentMeta\">Student profile</small></div><div class=\"member-tag\" id=\"memberTag\">MEMBER</div></div>\n<div class=\"section-head\"><h2>Training overview</h2><small>YOUR ACADEMY</small></div>\n<div class=\"grid\">\n<div class=\"tile\"><div class=\"tile-top\"><div class=\"tile-icon\">🥋</div><span class=\"tile-kicker\">RANK</span></div><strong id=\"belt\">Not assigned</strong><small>Current belt level</small></div>\n<div class=\"tile\"><div class=\"tile-top\"><div class=\"tile-icon\">◈</div><span class=\"tile-kicker\">MEMBERSHIP</span></div><strong id=\"membership\">—</strong><small id=\"memberSub\">Account status</small></div>\n<div class=\"tile\"><div class=\"tile-top\"><div class=\"tile-icon\">₿</div><span class=\"tile-kicker\">FEES</span></div><strong id=\"feeStatus\">—</strong><small id=\"feePeriod\">Payment status</small></div>\n<div class=\"tile\"><div class=\"tile-top\"><div class=\"tile-icon\">🏅</div><span class=\"tile-kicker\">STUDENT</span></div><strong id=\"studentId\">—</strong><small>Academy record number</small></div>\n</div>\n<div class=\"section-head\"><h2>Belt journey</h2><small>PROGRESS</small></div>\n<div class=\"progress-card\"><div class=\"progress-top\"><strong id=\"beltCurrent\">Your current rank</strong><span class=\"belt-label\" id=\"beltNext\">NEXT LEVEL · TBD</span></div><div class=\"belt-track\" id=\"beltTrack\"><i class=\"belt-step done\"></i><i class=\"belt-step\"></i><i class=\"belt-step\"></i><i class=\"belt-step\"></i><i class=\"belt-step\"></i></div><div class=\"progress-note\"><span>Current belt</span><span id=\"beltNote\">Progress recorded by academy</span></div></div>\n<div class=\"section-head\"><h2>Academy updates</h2><small>ANNOUNCEMENTS</small></div>\n<div class=\"panel list\" id=\"updates\"><div class=\"notice\"><div class=\"empty-icon\">✦</div><b>Stay ready.</b><br>New academy announcements will appear here.</div></div>\n</section>\n<section id=\"profile\" class=\"page\"><div class=\"section-head\"><h2>My profile</h2><small>PERSONAL RECORD</small></div><div class=\"panel list\" id=\"profileDetails\"></div></section>\n<section id=\"fees\" class=\"page\"><div class=\"section-head\"><h2>Fees & payments</h2><small>MEMBERSHIP</small></div><div class=\"panel list\" id=\"feeDetails\"></div></section>\n<section id=\"beltProgress\" class=\"page\"><div class=\"section-head\"><h2>Belt progress</h2><small>RANK HISTORY</small></div><div class=\"panel list\" id=\"beltDetails\"></div></section>\n<section id=\"exams\" class=\"page\"><div class=\"section-head\"><h2>Examination results</h2><small>ASSESSMENTS</small></div><div class=\"panel list\" id=\"examDetails\"></div></section>\n</div>\n<nav id=\"nav\" class=\"nav hidden\" aria-label=\"Student navigation\"><button class=\"active\" data-page=\"home\"><span class=\"nav-icon\">⌂</span>Home</button><button data-page=\"profile\"><span class=\"nav-icon\">♙</span>Profile</button><button data-page=\"fees\"><span class=\"nav-icon\">◈</span>Fees</button><button data-page=\"beltProgress\"><span class=\"nav-icon\">🥋</span>Belt</button><button data-page=\"exams\"><span class=\"nav-icon\">▤</span>Exams</button></nav>\n<script>\n(() => {\n  const API = \"https://biruk-taekwondo-api.biruktesfa8181.workers.dev\";\n  const tg = window.Telegram && window.Telegram.WebApp;\n  const byId = id => document.getElementById(id);\n  const screens = [\"loading\",\"outside\",\"error\",\"app\",\"nav\"];\n  const show = id => { screens.forEach(x=>byId(x).classList.add(\"hidden\")); byId(id).classList.remove(\"hidden\"); };\n  const safe = v => v == null || v === \"\" ? \"Not available\" : String(v);\n  const esc = v => String(v).replace(/[&<>\"']/g,c=>({\"&\":\"&amp;\",\"<\":\"&lt;\",\">\":\"&gt;\",'\"':\"&quot;\",\"'\":\"&#39;\"}[c]));\n  const row = (label,value) => '<div class=\"list-row\"><div><strong>'+esc(label)+'</strong></div><span class=\"list-value\">'+esc(safe(value))+'</span></div>';\n  const setList = (id,items,message) => {byId(id).innerHTML=items&&items.length?items.join(\"\"):'<div class=\"notice\">'+esc(message)+'</div>';};\n  function applyTelegramTheme(){\n    if(!tg || !tg.themeParams)return;\n    const p=tg.themeParams,root=document.documentElement;\n    if(p.bg_color)root.style.setProperty(\"--tg-bg\",p.bg_color);\n    if(p.text_color)root.style.setProperty(\"--tg-text\",p.text_color);\n    if(p.hint_color)root.style.setProperty(\"--tg-hint\",p.hint_color);\n    // Keep academy's premium navy/gold identity; Telegram theme values are used for safe-area/status integration only.\n    if(tg.setHeaderColor)tg.setHeaderColor(\"#101a29\");\n    if(tg.setBackgroundColor)tg.setBackgroundColor(\"#0b1320\");\n  }\n  function setBeltProgress(s){\n    byId(\"beltCurrent\").textContent=s.currentBelt||s.beltRank||\"Current belt not recorded\";\n    byId(\"beltNext\").textContent=s.nextBelt?(\"NEXT · \"+String(s.nextBelt).toUpperCase()):\"NEXT LEVEL · TBD\";\n    byId(\"belt\").textContent=s.currentBelt||s.beltRank||\"Not assigned\";\n    byId(\"beltNote\").textContent=s.nextBelt?(\"Next: \"+s.nextBelt):\"Progress recorded by academy\";\n  }\n  async function openPortal(){\n    if(!tg || !tg.initData){show(\"outside\");return;}\n    tg.ready();tg.expand();applyTelegramTheme();\n    try{\n      // Use the academy's existing, production Telegram Web App authentication endpoint.\n      const login=await fetch(API+\"/student/auth/telegram\",{method:\"POST\",headers:{\"Content-Type\":\"application/json\",\"Accept\":\"application/json\"},body:JSON.stringify({initData:tg.initData})});\n      const auth=await login.json().catch(()=>({}));\n      if(!login.ok||!auth.success||!auth.token)throw new Error(auth.error||\"Telegram account is not linked to an active student record.\");\n      // The signed Telegram initData is exchanged for a short-lived student bearer token.\n      const response=await fetch(API+\"/student/me\",{headers:{\"Accept\":\"application/json\",\"Authorization\":\"Bearer \"+auth.token}});\n      const data=await response.json().catch(()=>({}));\n      if(!response.ok||!data.success)throw new Error(data.error||\"Could not load your academy student record.\");\n      const s=data.student||{},fee=data.feeStatus||{};\n      const name=s.name||auth.student?.name||\"Academy Student\";\n      byId(\"studentName\").textContent=name;byId(\"profileName\").textContent=name;\n      byId(\"initials\").textContent=name.split(/\\\\s+/).slice(0,2).map(x=>x[0]).join(\"\").toUpperCase();\n      byId(\"studentMeta\").textContent=\"Student ID · \"+safe(s.studentId||auth.student?.studentId);\n      byId(\"studentId\").textContent=s.studentId||auth.student?.studentId||\"—\";\n      byId(\"membership\").textContent=s.status||auth.student?.status||\"Not available\";\n      byId(\"memberTag\").textContent=String(s.status||auth.student?.status||\"MEMBER\").toUpperCase();\n      byId(\"memberSub\").textContent=s.branch||\"Academy member\";\n      byId(\"feeStatus\").textContent=fee.status||\"Not available\";\n      byId(\"feePeriod\").textContent=fee.currentPeriod||\"Current billing period\";\n      setBeltProgress(s);\n      setList(\"profileDetails\",[\n        row(\"Full name\",s.name),row(\"Student ID\",s.studentId),row(\"Phone\",s.phone),\n        row(\"Email\",s.email),row(\"Date of birth\",s.dateOfBirth),row(\"Gender\",s.gender),\n        row(\"Current belt\",s.currentBelt),row(\"Next belt\",s.nextBelt),row(\"Coach\",s.coach),\n        row(\"Training days\",s.trainingDays),row(\"Class time\",s.classTime),row(\"Branch\",s.branch),\n        row(\"Membership status\",s.status)\n      ],\"Your profile details are not available yet.\");\n      const feeRows=[\n        row(\"Payment status\",fee.status),row(\"Current period\",fee.currentPeriod),\n        row(\"Monthly fee\",fee.monthlyFeeETB==null?null:Number(fee.monthlyFeeETB).toLocaleString()+\" ETB\"),\n        row(\"Payment details\",fee.details),row(\"Billing calendar\",fee.calendar)\n      ];\n      (data.paymentHistory||[]).slice(0,12).forEach(p=>feeRows.push(row((p.billingPeriod||\"Payment\")+\" · \"+(p.status||\"RECORD\"),p.amount==null?p.bankReference:(Number(p.amount).toLocaleString()+\" \"+(p.currency||\"ETB\")))));\n      setList(\"feeDetails\",feeRows,\"No fee records have been published yet.\");\n      setList(\"beltDetails\",[\n        row(\"Current belt\",s.currentBelt),row(\"Next belt\",s.nextBelt),\n        row(\"Belt rank\",s.beltRank),row(\"Coach\",s.coach),row(\"Training days\",s.trainingDays),\n        row(\"Class time\",s.classTime),row(\"Joined academy\",s.joinedAt)\n      ],\"Your belt history has not been published yet.\");\n      const exams=(data.examResults||[]).map(e=>row(e.examTitle||\"Examination\",String(e.result||\"Published\")+(e.score?\" · \"+e.score:\"\")+(e.date?\" · \"+e.date.slice(0,10):\"\")));\n      setList(\"examDetails\",exams,\"No examination results have been published yet.\");\n      const updates=(data.notifications||[]).map(n=>'<div class=\"list-row\"><div><strong>'+esc(n.title||\"Academy update\")+'</strong><small>'+esc(n.message||\"\")+'</small></div><span class=\"pill '+(n.isRead?\"neutral\":\"\")+'\">'+(n.isRead?\"READ\":\"NEW\")+'</span></div>');\n      setList(\"updates\",updates,\"No new academy announcements.\");\n      show(\"app\");byId(\"nav\").classList.remove(\"hidden\");\n      if(tg.BackButton)tg.BackButton.hide();\n    }catch(error){\n      byId(\"errorTitle\").textContent=\"Your portal is not ready\";\n      byId(\"errorText\").textContent=error.message||\"Please open the academy bot and try again.\";\n      show(\"error\");\n    }\n  }\n  document.querySelectorAll(\".nav button\").forEach(btn=>btn.addEventListener(\"click\",()=>{\n    const page=btn.dataset.page;\n    document.querySelectorAll(\".page\").forEach(el=>el.classList.toggle(\"active\",el.id===page));\n    document.querySelectorAll(\".nav button\").forEach(el=>el.classList.toggle(\"active\",el===btn));\n    window.scrollTo({top:0,behavior:\"smooth\"});\n  }));\n  byId(\"retry\").addEventListener(\"click\",openPortal);\n  if(tg){tg.onEvent(\"themeChanged\",applyTelegramTheme);}\n  openPortal();\n})();\n</script>\n</body>\n</html>",{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}})}
async function verifyTelegramWebAppInitData(initData, env) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('Telegram bot token is not configured');
  if (typeof initData !== 'string' || initData.length < 20 || initData.length > 10000) throw new Error('Invalid Telegram session data');
  const params = new URLSearchParams(initData);
  const receivedHash = String(params.get('hash') || '').toLowerCase();
  const authDate = Number(params.get('auth_date'));
  const now = Math.floor(Date.now()/1000);
  if (!/^[a-f0-9]{64}$/.test(receivedHash) || !Number.isInteger(authDate) || authDate > now + 60 || now - authDate > 3600) throw new Error('Telegram session expired. Close and reopen the portal.');
  const checkString = [...params.entries()].filter(([key]) => key !== 'hash').sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([key,value]) => key+'='+value).join('\n');
  const encoder = new TextEncoder();
  // Telegram Web App validation: secret_key = HMAC_SHA256("WebAppData", bot_token).
  const webAppDataKey = await crypto.subtle.importKey('raw', encoder.encode('WebAppData'), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
  const secret = await crypto.subtle.sign('HMAC', webAppDataKey, encoder.encode(env.TELEGRAM_BOT_TOKEN));
  const dataKey = await crypto.subtle.importKey('raw', secret, {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', dataKey, encoder.encode(checkString)));
  const expectedHash = Array.from(digest, byte => byte.toString(16).padStart(2,'0')).join('');
  if (!constantTimeEqual(receivedHash, expectedHash)) throw new Error('Telegram account verification failed');
  let user;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { throw new Error('Invalid Telegram user data'); }
  if (!user || !/^\d{1,20}$/.test(String(user.id || ''))) throw new Error('Telegram user information is missing');
  return {userId:String(user.id), user};
}
async function handleStudentTelegramLogin(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({success:false,error:'Invalid request'},400); }
  let verified;
  try { verified = await verifyTelegramWebAppInitData(body.initData,env); }
  catch (e) { return json({success:false,error:e.message || 'Telegram verification failed'},401); }
  const accessToken = await getGoogleAccessToken(env);
  const linkDoc = await firestoreGet(env,accessToken,'telegramLinks/'+verified.userId);
  if (!linkDoc) return json({success:false,error:'This Telegram account is not linked to a student record. Please contact the academy.'},403);
  const link = parseFields(linkDoc.fields || {});
  const studentId = String(link.studentId || '');
  if (!/^\d{5}$/.test(studentId) || (link.telegramUserId && String(link.telegramUserId) !== verified.userId)) return json({success:false,error:'Telegram link is invalid. Please contact the academy.'},403);
  const studentDoc = await firestoreGet(env,accessToken,'students/'+studentId);
  if (!studentDoc) return json({success:false,error:'Linked student record was not found.'},404);
  const student = studentFromDocument(studentDoc);
  if (String(student.status || '').toUpperCase() !== 'ACTIVE') return json({success:false,error:'Student account is not active.'},403);
  const token = await issueStudentToken(env,studentId);
  return json({success:true,token,tokenType:'Bearer',expiresIn:604800,student:{studentId,name:student.name,phone:student.phone,currentBelt:student.currentBelt,status:student.status}});
}

async function handleStudentSelfUpdate(request,env){
 const session=await verifyStudentToken(request,env);let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid request'},400)}
 const allowed=['name','phone','email','dateOfBirth','gender','emergencyContact','emergencyPhone'];if(!body||typeof body!=='object'||Array.isArray(body)||!Object.keys(body).length||Object.keys(body).some(k=>!allowed.includes(k)))return json({success:false,error:'Only personal and contact details can be edited.'},400);
 const token=await getGoogleAccessToken(env),doc=await firestoreGet(env,token,'students/'+session.studentId);if(!doc)return json({success:false,error:'Student not found'},404);
 const old=parseFields(doc.fields||{}),u={};for(const k of Object.keys(body)){if(typeof body[k]!=='string')return json({success:false,error:'Invalid '+k},400);u[k]=body[k].trim();}
 if(u.name!==undefined&&(u.name.length<2||u.name.length>100))return json({success:false,error:'Name must be 2–100 characters'},400);
 if(u.phone!==undefined&&(u.phone.length<7||u.phone.length>20))return json({success:false,error:'Enter a valid phone number'},400);
 if(u.email!==undefined&&u.email!==''&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u.email))return json({success:false,error:'Enter a valid email address'},400);
 if(u.dateOfBirth!==undefined&&u.dateOfBirth!==''&&!/^\d{4}-\d{2}-\d{2}$/.test(u.dateOfBirth))return json({success:false,error:'Date must be YYYY-MM-DD'},400);
 if(u.gender!==undefined){u.gender=normalizeGender(u.gender);if(u.gender!==''&&!['MALE','FEMALE','OTHER'].includes(u.gender))return json({success:false,error:'Invalid gender'},400);}
 for(const k of ['emergencyContact','emergencyPhone'])if(u[k]!==undefined&&u[k].length>100)return json({success:false,error:'Contact field is too long'},400);
 if(u.phone!==undefined&&u.phone!==old.phone){const all=await firestoreListAll(env,token,'students');if(all.some(x=>x.name.split('/').pop()!==session.studentId&&String(parseFields(x.fields||{}).phone||'')===u.phone))return json({success:false,error:'Phone number already belongs to another student.'},409);}
 u.updatedAt=new Date().toISOString();u.profileUpdatedBy='STUDENT';const url=new URL(firestoreBase(env)+'/students/'+encodeURIComponent(session.studentId));Object.keys(u).forEach(k=>url.searchParams.append('updateMask.fieldPaths',k));
 const r=await fetch(url,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(u)})});if(!r.ok)throw new Error('Profile update failed: '+(await r.text()).slice(0,150));return json({success:true,message:'Profile updated successfully.'});
}
async function handleStudentPinChange(request,env){
 const session=await verifyStudentToken(request,env);let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid request'},400)}
 const oldPin=String(body.currentPin||''),newPin=String(body.newPin||''),confirm=String(body.confirmPin||'');
 if(!/^\d{4,8}$/.test(oldPin)||!/^\d{4,8}$/.test(newPin)||newPin!==confirm)return json({success:false,error:'Enter your current PIN and matching new 4–8 digit PINs.'},400);
 if(oldPin===newPin)return json({success:false,error:'Choose a different new PIN.'},400);
 const token=await getGoogleAccessToken(env),doc=await firestoreGet(env,token,'studentCredentials/'+session.studentId);if(!doc)return json({success:false,error:'Student credentials not found. Contact academy staff.'},404);
 const c=parseFields(doc.fields||{}),check=await studentPasswordHash(oldPin,c.passwordSalt);if(!constantTimeEqual(check.hash,c.passwordHash))return json({success:false,error:'Current PIN is incorrect.'},401);
 const next=await studentPasswordHash(newPin),u={passwordHash:next.hash,passwordSalt:next.salt,updatedAt:new Date().toISOString()},url=new URL(firestoreBase(env)+'/studentCredentials/'+encodeURIComponent(session.studentId));Object.keys(u).forEach(k=>url.searchParams.append('updateMask.fieldPaths',k));
 const r=await fetch(url,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(u)})});if(!r.ok)throw new Error('Could not update PIN');return json({success:true,message:'PIN changed successfully.'});
}

async function handleStudentNotifications(request,env){const session=await verifyStudentToken(request,env),token=await getGoogleAccessToken(env),docs=await firestoreListAll(env,token,'studentNotifications');const notifications=docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(n=>String(n.studentId||'')===session.studentId).sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).slice(0,50).map(n=>({id:n.id,title:n.title||'Academy Update',message:n.message||'',timestamp:n.createdAt||'',kind:n.kind||'info',isRead:n.isRead===true}));return json({success:true,notifications});}
async function handleStudentMe(request, env) {
  const session = await verifyStudentToken(request,env);
  const accessToken = await getGoogleAccessToken(env);
  const doc = await firestoreGet(env,accessToken,'students/'+session.studentId);
  if (!doc) return json({success:false,error:'Student not found'},404);
  const s = studentFromDocument(doc);
  const feeStatus = await getStudentMonthlyFeeStatus(env,accessToken,session.studentId);
  const et = getEthiopianDate();
  const monthNames = ['Meskerem','Tikimt','Hidar','Tahsas','Tir','Yekatit','Megabit','Miazia','Ginbot','Sene','Hamle','Nehase','Pagume'];
  const next = et.month === 13 ? {year:et.year+1,month:1} : {year:et.year,month:et.month+1};
  const currentDueDate = {year:et.year,month:et.month,day:1,monthName:monthNames[et.month-1] || ''};
  const nextPaymentDate = feeStatus.state === 'PAID' ? {year:next.year,month:next.month,day:1,monthName:monthNames[next.month-1] || ''} : null;
  const [paymentDocs, accountDocs, notificationDocs, examResponse] = await Promise.all([
    firestoreListAll(env,accessToken,'paymentSubmissions'),
    firestoreListAll(env,accessToken,'paymentAccounts'),
    firestoreListAll(env,accessToken,'studentNotifications'),
    getStudentExamResultsWithReleases(env,session)
  ]);
  const paymentHistory = paymentDocs.map(d => ({id:d.name.split('/').pop(),...parseFields(d.fields || {})}))
    .filter(p => String(p.studentId || '') === session.studentId || String(p.payerStudentId || '') === session.studentId)
    .sort((a,b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')))
    .slice(0,30)
    .map(p => ({id:p.id,billingPeriod:p.billingPeriod || ((p.billingMonth && p.billingYear) ? (monthNames[Number(p.billingMonth)-1] || 'Month')+' '+p.billingYear : ''),amount:p.amount ?? null,payerStudentId:p.payerStudentId || '',payerStudentName:p.payerStudentName || '',currency:p.currency || 'ETB',bankReference:p.bankReference || '',status:p.status || 'PENDING',submittedAt:p.submittedAt || '',reviewNote:p.reviewNote||p.rejectionReason||'',reviewedAt:p.reviewedAt||p.verifiedAt||p.approvedAt||''}));
  const paymentAccounts = accountDocs.map(d => parseFields(d.fields || {}))
    .filter(a => a.active === true)
    .map(a => ({bankName:a.bankName || 'Bank',accountName:a.accountName || '',accountNumber:a.accountNumber || ''}));
  const notifications=notificationDocs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(n=>String(n.studentId||'')===session.studentId).sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).slice(0,50).map(n=>({id:n.id,title:n.title||'Academy Update',message:n.message||'',timestamp:n.createdAt||'',kind:n.kind||'info',isRead:n.isRead===true}));
  let examPayload={};try{examPayload=await examResponse.json()}catch{}
  const examResults=(examPayload.results||[]).map((r,i)=>({id:String(r.id||('exam_'+i)),examTitle:r.examName||r.title||'Online Examination',targetBelt:r.belt||r.targetBelt||'',date:r.examDate||r.date||'',score:r.maxScore!==undefined?String(r.score||0)+'/'+String(r.maxScore):String(r.score??''),result:r.result||'Released',examiner:r.examiner||''}));
  return json({success:true,ethiopianDate:et,student:{
    studentId:s.studentId,name:s.name,phone:s.phone,email:s.email||'',dateOfBirth:s.dateOfBirth,gender:s.gender,
    currentBelt:s.currentBelt,beltRank:s.beltRank||s.rank||'',nextBelt:s.nextBelt||'',coach:s.coach||s.instructor||'',trainingDays:s.trainingDays||'',classTime:s.classTime||'',notes:s.notes||'',status:s.status,telegramLinked:!!s.telegramLinked,
    emergencyContact:s.emergencyContact || '',emergencyPhone:s.emergencyPhone || '',
    guardianName:s.guardianName || '',guardianPhone:s.guardianPhone || '',
    branch:s.branch || '',joinedAt:s.joinedAt || s.createdAt || ''
  },feeStatus:{
    monthlyFeeETB:feeStatus.fee,status:feeStatus.state,details:feeStatus.message,
    calendar:'ETHIOPIAN',billingDay: 25,currentPeriod:monthNames[et.month-1]+' '+et.year,
    currentDueDate,nextPaymentDate
  },paymentHistory,paymentAccounts,examResults,notifications});
}
async function telegramApi(env, method, body) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('Telegram bot token is not configured');
  let response;
  try {
    response = await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  } catch (error) {
    console.error('Telegram API network failure', {method, errorName:error?.name || 'Error', errorMessage:String(error?.message || error).slice(0,240)});
    throw new Error('Telegram API network failure during '+method);
  }
  let result;
  try { result = await response.json(); }
  catch (error) {
    console.error('Telegram API returned invalid JSON', {method, status:response.status});
    throw new Error('Telegram API returned invalid response during '+method);
  }
  if (!response.ok || !result.ok) {
    const description=String(result.description || 'Telegram API request failed').slice(0,240);
    console.error('Telegram API rejected request', {method, status:response.status, errorCode:result.error_code || null, description});
    throw new Error('Telegram API '+method+' failed ('+(result.error_code || response.status)+'): '+description);
  }
  return result.result;
}
async function telegramSend(env, chatId, text) {
  return telegramApi(env,'sendMessage',{chat_id:chatId,text,disable_web_page_preview:true});
}
const BELT_IMAGES = Object.freeze({white:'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',yellow:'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',green:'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',blue:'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',red:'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',black:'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'});
async function telegramSendBeltPhoto(env, chatId, rankKey, caption, replyMarkup) {
  const image=BELT_IMAGES[rankKey];
  if(!image) return telegramApi(env,'sendMessage',{chat_id:chatId,text:caption,reply_markup:replyMarkup});
  try {
    const binary=Uint8Array.from(atob(image),ch=>ch.charCodeAt(0));
    const form=new FormData();
    form.append('chat_id',String(chatId));
    form.append('photo',new Blob([binary],{type:'image/jpeg'}),rankKey+'-belt.jpg');
    form.append('caption',caption);
    form.append('reply_markup',JSON.stringify(replyMarkup));
    const response=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendPhoto',{method:'POST',body:form});
    const result=await response.json();
    if(!response.ok||!result.ok) throw new Error(result.description||'Telegram sendPhoto failed');
    return result;
  } catch(error) {
    console.error('Belt image delivery failed; using text fallback',String(error?.message||error).slice(0,160));
    return telegramApi(env,'sendMessage',{chat_id:chatId,text:caption,reply_markup:replyMarkup});
  }
}

function telegramHtmlEscape(value) { return String(value ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function telegramRichFallbackText(html) { const nl=String.fromCharCode(10); return String(html).replaceAll('<br/>',nl).replaceAll('<br>',nl).replaceAll('</p>',nl+nl).replaceAll('</h1>',nl).replaceAll('</h2>',nl).replaceAll('</h3>',nl).replaceAll('</li>',nl).replaceAll('</footer>',nl).replace(/<[^>]+>/g,'').replaceAll('&nbsp;',' ').replaceAll('&mdash;','—').replaceAll('&ndash;','–').replaceAll('&hellip;','…').replaceAll('&quot;','"').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&').trim(); }
async function telegramRichSend(env, chatId, html, replyMarkup) { try { return await telegramApi(env,'sendRichMessage',{chat_id:chatId,rich_message:{html},reply_markup:replyMarkup}); } catch(error) { console.warn('Telegram rich message unavailable; using text fallback',String(error?.message||error).slice(0,180)); return telegramApi(env,'sendMessage',{chat_id:chatId,text:telegramRichFallbackText(html),reply_markup:replyMarkup,disable_web_page_preview:true}); } }
async function telegramRichEdit(env, chatId, messageId, html, replyMarkup) { try { return await telegramApi(env,'editMessageText',{chat_id:chatId,message_id:messageId,rich_message:{html},reply_markup:replyMarkup}); } catch(error) { const message=String(error?.message||error); if(/message is not modified/i.test(message)) return null; console.warn('Telegram rich edit unavailable; sending replacement',message.slice(0,180)); return telegramRichSend(env,chatId,html,replyMarkup); } }
function telegramRichHtmlFromText(text) { const nl=String.fromCharCode(10),parts=String(text||'').split(nl+nl),title=parts.shift()||'Biruk Taekwondo Academy'; return '<h3>'+telegramHtmlEscape(title)+'</h3>'+parts.filter(Boolean).map(p=>'<p>'+telegramHtmlEscape(p).split(nl).join('<br/>')+'</p>').join('')+'<footer>Biruk Taekwondo Academy</footer>'; }
async function telegramRichSendText(env,chatId,text,replyMarkup) { return telegramRichSend(env,chatId,telegramRichHtmlFromText(text),replyMarkup); }
async function telegramRichEditText(env,chatId,messageId,text,replyMarkup) { return telegramRichEdit(env,chatId,messageId,telegramRichHtmlFromText(text),replyMarkup); }
async function telegramSendPremium(env,payload) { return telegramRichSendText(env,payload.chat_id,payload.text,payload.reply_markup); }
async function telegramStudentPayment(env, accessToken, studentId, fileId, chatId, expectedType, payerStudentId='', payerStudentName='', billingYear=null, billingMonth=null) {
  const file = await telegramApi(env,'getFile',{file_id:fileId});
  if (!file.file_path) throw new Error('Telegram file is unavailable');
  const response = await fetch('https://api.telegram.org/file/bot'+env.TELEGRAM_BOT_TOKEN+'/'+file.file_path);
  if (!response.ok) throw new Error('Could not download payment evidence');
  const responseType = (response.headers.get('content-type') || '').split(';')[0];
  const contentType = expectedType || (['image/jpeg','image/png','image/webp','application/pdf'].includes(responseType) ? responseType : '');
  const data = await response.arrayBuffer();
  if (data.byteLength < 1 || data.byteLength > 10*1024*1024) throw new Error('Payment evidence must be between 1 byte and 10 MB');
  if (!['image/jpeg','image/png','image/webp','application/pdf'].includes(contentType)) throw new Error('Upload a JPG, PNG, WEBP, or PDF payment receipt');
  const key = 'payment-evidence/'+studentId+'/'+crypto.randomUUID();
  await env.PAYMENT_EVIDENCE.put(key,data,{httpMetadata:{contentType}});
  const paymentId = crypto.randomUUID();
  const now = new Date().toISOString();
  const billing = getEthiopianDate(),period=(billingYear&&billingMonth)?{year:Number(billingYear),month:Number(billingMonth)}:getFeePaymentPeriod(billing);
  try {
    await firestoreCreate(env,accessToken,'paymentSubmissions',paymentId,{studentId,billingYear:period.year,billingMonth:period.month,payerStudentId:String(payerStudentId||studentId),payerStudentName:String(payerStudentName||''),storageKey:key,contentType,fileSize:data.byteLength,source:'TELEGRAM',status:'PENDING',submittedAt:now,telegramChatId:String(chatId)});
  } catch (e) { await env.PAYMENT_EVIDENCE.delete(key); throw e; }
  return paymentId;
}
async function telegramApplicationPayment(env,token,applicationId,fileId,chatId,expectedType){const f=await telegramApi(env,'getFile',{file_id:fileId});if(!f.file_path)throw new Error('Telegram file unavailable');const r=await fetch('https://api.telegram.org/file/bot'+env.TELEGRAM_BOT_TOKEN+'/'+f.file_path);if(!r.ok)throw new Error('Could not download receipt');const responseType=(r.headers.get('content-type')||'').split(';')[0],type=expectedType||(['image/jpeg','image/png','image/webp','application/pdf'].includes(responseType)?responseType:'');const data=await r.arrayBuffer();if(data.byteLength<1||data.byteLength>10*1024*1024)throw new Error('File must be between 1 byte and 10 MB');if(!['image/jpeg','image/png','image/webp','application/pdf'].includes(type))throw new Error('Upload JPG, PNG, WEBP, or PDF only');const key='payment-evidence/applications/'+applicationId+'/'+crypto.randomUUID();await env.PAYMENT_EVIDENCE.put(key,data,{httpMetadata:{contentType:type}});const id=crypto.randomUUID();try{await firestoreCreate(env,token,'paymentSubmissions',id,{applicationId,storageKey:key,contentType:type,fileSize:data.byteLength,source:'TELEGRAM_REGISTRATION',status:'PENDING',submittedAt:new Date().toISOString(),telegramChatId:String(chatId)});}catch(e){await env.PAYMENT_EVIDENCE.delete(key);throw e;}return id;}

async function createTelegramAdminPairCode(env, auth) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can link an admin Telegram account'},403);
  const now = new Date().toISOString();
  // Avoid reissuing a previously used 8-digit code if a rare random collision occurs.
  for (let attempt = 0; attempt < 12; attempt++) {
    const random = new Uint32Array(1);
    crypto.getRandomValues(random);
    const code = String(random[0] % 100000000).padStart(8,'0');
    const hash = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))));
    const existing = await firestoreGet(env,auth.accessToken,'telegramAdminPairCodes/'+hash);
    if (existing) continue;
    try {
      await firestoreCreate(env,auth.accessToken,'telegramAdminPairCodes',hash,{uid:auth.user.uid,email:auth.user.email,expiresAt:Date.now()+5*60*1000,used:false,createdAt:now});
      return json({success:true,code,expiresInMinutes:5,generatedAt:now,message:'Fresh one-time code generated. Send ADMIN followed by this code to the academy Telegram bot within five minutes.'});
    } catch (error) {
      // A concurrent request may have generated the same code; retry with a fresh random value.
      const collision = await firestoreGet(env,auth.accessToken,'telegramAdminPairCodes/'+hash);
      if (collision) continue;
      throw error;
    }
  }
  return json({success:false,error:'Could not generate a unique pairing code. Please try once more.'},503);
}

async function telegramAdminAuth(env, token, chatId) {
  const linkDoc = await firestoreGet(env,token,'telegramAdminLinks/'+String(chatId));
  if (!linkDoc) return null;
  const link = parseFields(linkDoc.fields || {});
  if (!link.uid) return null;
  const roleDoc = await firestoreGet(env,token,'userRoles/'+encodeURIComponent(String(link.uid)));
  if (!roleDoc) return null;
  const role = parseFields(roleDoc.fields || {});
  if (role.role !== 'ADMIN' || role.status !== 'ACTIVE') return null;
  return {user:{uid:String(link.uid),email:String(link.email || '')},role:'ADMIN',accessToken:token};
}

async function telegramAdminMenu(env, chatId) {
  return telegramApi(env,'sendMessage',{chat_id:chatId,text:'🥋 Biruk Academy Admin Panel\n\nAnalytics: /stats\nNotifications: /notify all | message\nPersonal: /notify student 10001 | message\nGroup: /notify group gender=FEMALE belt=WHITE age=10-15 | message\nBanks: /bank add CBE | ACCOUNT_NUMBER | ACCOUNT_NAME\nBank list: /bank list\n\nChoose an action:',reply_markup:{inline_keyboard:[
    [{text:'📊 Student Statistics',callback_data:'A_STATS'}],
    [{text:'💳 Pending Payments',callback_data:'A_PAYMENTS'}],
    [{text:'📝 Student Applications',callback_data:'A_APPLICATIONS'}],
    [{text:'🏦 Bank Accounts',callback_data:'A_BANKS'}],
    [{text:'🔐 Open Private Admin Portal',web_app:{url:'https://biruk-taekwondo-api.biruktesfa8181.workers.dev/admin-portal?v=20261123-2'}}],
    [{text:'🔓 Disconnect Admin',callback_data:'A_DISCONNECT'}]
  ]}});
}


async function telegramSendPaymentEvidence(env, chatId, item) {
  const key = String(item.storageKey || '');
  if (!key.startsWith('payment-evidence/')) throw new Error('Evidence storage reference is invalid');
  const allowed = ['image/jpeg','image/png','image/webp','application/pdf'];
  const type = String(item.contentType || 'application/octet-stream').split(';')[0];
  if (!allowed.includes(type)) throw new Error('Unsupported evidence type');
  const object = await env.PAYMENT_EVIDENCE.get(key);
  if (!object) throw new Error('Payment evidence file not found');
  const ext = type === 'application/pdf' ? 'pdf' : type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  const form = new FormData();
  form.append('chat_id',String(chatId));
  form.append('document',new Blob([await object.arrayBuffer()],{type}), 'payment-evidence-'+String(item.studentId || 'student')+'.'+ext);
  const response = await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendDocument',{method:'POST',body:form});
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error('Telegram could not deliver payment evidence');
  return result.result;
}

async function handleTelegramAdminUpdate(update, env, token) {
  const msg = update.message || update.callback_query?.message;
  if (!msg || msg.chat?.type !== 'private') return false;
  const chatId = msg.chat.id;
  const cb = update.callback_query;
  const textValue = String(update.message?.text || '').trim();
  const pairMatch = textValue.match(/^ADMIN\s+(\d{8})$/i);
  const isAdminCommand = /^\/admin(?:@\w+)?$/i.test(textValue);

  if (pairMatch) {
    const hash = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(pairMatch[1]))));
    const codePath = 'telegramAdminPairCodes/'+hash;
    const codeDoc = await firestoreGet(env,token,codePath);
    if (!codeDoc) { await telegramSend(env,chatId,'❌ Invalid or expired admin link code. Generate a fresh code in the Android admin app.'); return true; }
    const code = parseFields(codeDoc.fields || {});
    const existing = await firestoreGet(env,token,'telegramAdminLinks/'+String(chatId));
    // Telegram may redeliver an update if the previous webhook response was interrupted.
    // Treat a consumed code as successful only when this exact Telegram chat is already linked to the same admin.
    if (code.used === true) {
      if (existing && String(parseFields(existing.fields || {}).uid || '') === String(code.uid || '')) {
        await telegramSend(env,chatId,'✅ This Telegram account is already connected to your administrator account.');
        await telegramAdminMenu(env,chatId);
      } else {
        await telegramSend(env,chatId,'❌ This code has already been used. Generate a fresh code in the Android app.');
      }
      return true;
    }
    if (Number(code.expiresAt || 0) < Date.now()) { await telegramSend(env,chatId,'❌ This admin link code has expired. Generate a fresh code in the Android app.'); return true; }
    if (!codeDoc.updateTime) { await telegramSend(env,chatId,'⚠️ Pairing could not be verified safely. Generate a fresh code and try again.'); return true; }
    const roleDoc = await firestoreGet(env,token,'userRoles/'+encodeURIComponent(String(code.uid || '')));
    const role = roleDoc ? parseFields(roleDoc.fields || {}) : {};
    if (role.role !== 'ADMIN' || role.status !== 'ACTIVE') { await telegramSend(env,chatId,'❌ This account is not an active academy administrator.'); return true; }
    if (existing && String(parseFields(existing.fields || {}).uid || '') !== String(code.uid)) {
      await telegramSend(env,chatId,'❌ This Telegram account is already linked to another administrator. Disconnect it first.'); return true;
    }
    const now = new Date().toISOString();
    // Firestore REST expects the update-time precondition in the URL query, not in the JSON body.
    const codeUrl = new URL(firestoreBase(env)+'/telegramAdminPairCodes/'+encodeURIComponent(hash));
    codeUrl.searchParams.append('updateMask.fieldPaths','used');
    codeUrl.searchParams.append('updateMask.fieldPaths','usedAt');
    codeUrl.searchParams.set('currentDocument.updateTime',codeDoc.updateTime);
    const usedResponse = await fetch(codeUrl.toString(),{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields({used:true,usedAt:now})})});
    if (!usedResponse.ok) {
      const latest = await firestoreGet(env,token,codePath);
      const latestCode = latest ? parseFields(latest.fields || {}) : {};
      const latestLink = await firestoreGet(env,token,'telegramAdminLinks/'+String(chatId));
      if (latestCode.used === true && latestLink && String(parseFields(latestLink.fields || {}).uid || '') === String(code.uid)) {
        await telegramSend(env,chatId,'✅ This Telegram account is already connected to your administrator account.');
        await telegramAdminMenu(env,chatId);
      } else if (latestCode.used === true) {
        await telegramSend(env,chatId,'❌ This code has already been used. Generate a fresh code in the Android app.');
      } else {
        console.error('Admin pair-code claim failed',await usedResponse.text());
        await telegramSend(env,chatId,'⚠️ Could not securely claim this code. It has not been marked as used. Generate a fresh code and try again.');
      }
      return true;
    }
    if (existing) {
      const u = new URL(firestoreBase(env)+'/telegramAdminLinks/'+encodeURIComponent(String(chatId)));
      for (const k of ['uid','email','linkedAt']) u.searchParams.append('updateMask.fieldPaths',k);
      const rr = await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields({uid:String(code.uid),email:String(code.email || ''),linkedAt:now})})});
      if (!rr.ok) throw new Error('Could not refresh admin Telegram link');
    } else {
      await firestoreCreate(env,token,'telegramAdminLinks',String(chatId),{uid:String(code.uid),email:String(code.email || ''),linkedAt:now});
    }
    await telegramSend(env,chatId,'✅ Admin Telegram connected securely. Your administrator role will be checked for every admin action.');
    await telegramAdminMenu(env,chatId);
    return true;
  }

  if (isAdminCommand) {
    const auth = await telegramAdminAuth(env,token,chatId);
    if (!auth) await telegramSend(env,chatId,'🔐 Admin Telegram is not connected. Sign in to the Biruk Academy Android app, open Settings, generate a one-time Telegram link code, then send: ADMIN 12345678');
    else await telegramAdminMenu(env,chatId);
    return true;
  }


  if (!cb && (textValue.toLowerCase() === '/stats' || textValue.toLowerCase() === '/students')) {
    const auth = await telegramAdminAuth(env,token,chatId);
    if (!auth) { await telegramSend(env,chatId,'Admin access is not linked or has been disabled.'); return true; }
    await handleStudentStatsTelegram(env,token,chatId); return true;
  }
  if (!cb && textValue.toLowerCase().startsWith('/notify ')) {
    const auth = await telegramAdminAuth(env,token,chatId);
    if (!auth) { await telegramSend(env,chatId,'Admin access is not linked or has been disabled.'); return true; }
    const parts=textValue.substring(8).split('|');
    if(parts.length<2){await telegramSend(env,chatId,'Format: /notify all | Message\\nPersonal: /notify student 10001 | Message\\nGroup: /notify group gender=FEMALE belt=WHITE age=10-15 | Message');return true;}
    const spec=parts[0].trim(), message=parts.slice(1).join('|').trim();
    let target={type:'ALL'};
    if(/^student\\s+/i.test(spec)) target={type:'STUDENT',studentId:spec.replace(/^student\\s+/i,'').trim()};
    else if(/^group(?:\\s|$)/i.test(spec)){
      target={type:'GROUP'};
      const filters=spec.replace(/^group\\s*/i,'').trim().split(/\\s+/).filter(Boolean);
      for(const f of filters){const p=f.split('=');if(p.length!==2)continue;const k=p[0].toLowerCase(),v=p[1];if(k==='gender')target.gender=v;else if(k==='belt')target.belt=v;else if(k==='age'){const m=v.match(/^(\\d+)-(\\d+)$/);if(m){target.minAge=Number(m[1]);target.maxAge=Number(m[2]);}}}
    } else if(spec.toLowerCase()!=='all'){await telegramSend(env,chatId,'Target must be all, student 10001, or group with gender/belt/age filters.');return true;}
    const result=await createNotificationJob(env,auth,target,message,'TELEGRAM_ADMIN');
    const payload=await result.json();
    await telegramSend(env,chatId,payload.success?'✅ Notification queued. Job ID: '+payload.jobId+'\\nDelivery runs in secure batches to Telegram-linked active students.':'❌ '+payload.error);
    return true;
  }
  if (!cb && textValue.toLowerCase().startsWith('/bank ')) {
    const auth = await telegramAdminAuth(env,token,chatId);
    if (!auth) { await telegramSend(env,chatId,'Admin access is not linked or has been disabled.'); return true; }
    const cmd=textValue.substring(6).trim();
    if(cmd.toLowerCase()==='list'){
      const docs=await firestoreListAll(env,token,'paymentAccounts');
      const active=docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(a=>a.active===true);
      await telegramSend(env,chatId,active.length?'🏦 Active academy bank accounts\\n'+active.map(a=>a.bankName+'\\n'+a.accountName+'\\n'+a.accountNumber).join('\\n\\n'):'No active bank accounts configured.');
      return true;
    }
    if(/^add\\s+/i.test(cmd)){
      const first=cmd.split('|');
      const bankName=first[0].replace(/^add\\s+/i,'').trim(),accountNumber=String(first[1]||'').trim(),accountName=String(first[2]||'').trim();
      if(bankName.length<2||accountNumber.length<4||accountName.length<2){await telegramSend(env,chatId,'Format: /bank add CBE | ACCOUNT_NUMBER | ACCOUNT_NAME');return true;}
      const id=crypto.randomUUID();
      await firestoreCreate(env,token,'paymentAccounts',id,{bankName,accountNumber,accountName,active:true,createdAt:new Date().toISOString(),createdBy:auth.user.uid});
      await telegramSend(env,chatId,'✅ Bank account added. Students will see it in their Telegram Fee Status.');return true;
    }
    await telegramSend(env,chatId,'Commands: /bank list\\n/bank add CBE | ACCOUNT_NUMBER | ACCOUNT_NAME');return true;
  }

  if (cb && String(cb.data || '').startsWith('A_')) {
    try { await telegramApi(env,'answerCallbackQuery',{callback_query_id:cb.id}); } catch {}
    const auth = await telegramAdminAuth(env,token,chatId);
    if (!auth) { await telegramSend(env,chatId,'🔒 Admin access is not linked or has been disabled. Use the Android admin app to reconnect.'); return true; }
    const action = String(cb.data || '');
    if (action === 'A_DISCONNECT') {
      await fetch(firestoreBase(env)+'/telegramAdminLinks/'+encodeURIComponent(String(chatId)),{method:'DELETE',headers:{Authorization:'Bearer '+token}});
      await telegramSend(env,chatId,'Admin Telegram disconnected. Student Telegram linking is not affected.');
      return true;
    }
    if (action === 'A_HOME') { await telegramAdminMenu(env,chatId); return true; }
    if (action === 'A_STATS') { await handleStudentStatsTelegram(env,token,chatId); return true; }
    if (action === 'A_BANKS') {
      const docs=await firestoreListAll(env,token,'paymentAccounts');
      const active=docs.map(d=>parseFields(d.fields||{})).filter(a=>a.active===true);
      await telegramSend(env,chatId,active.length?'🏦 Active bank accounts\n'+active.map(a=>a.bankName+' · '+a.accountNumber+' · '+a.accountName).join('\n')+'\n\nUse /bank add CBE | ACCOUNT_NUMBER | ACCOUNT_NAME to add another.':'No bank accounts configured. Use /bank add CBE | ACCOUNT_NUMBER | ACCOUNT_NAME.');
      return true;
    }
    if (action === 'A_PAYMENTS') {
      const allPaymentDocs = await firestoreListAll(env,token,'paymentSubmissions');
      const pending = allPaymentDocs.map(d => ({id:d.name.split('/').pop(),...parseFields(d.fields || {})})).filter(x => x.status === 'PENDING').sort((a,b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))).slice(0,20);
      if (!pending.length) { await telegramSend(env,chatId,'✅ There are no pending payment receipts.'); return true; }
      const rows = pending.map(x => [{text:'Student '+String(x.studentId || '—')+' · '+String(x.contentType || 'receipt').slice(0,18),callback_data:'A_PAY_'+x.id}]);
      rows.push([{text:'⬅ Admin menu',callback_data:'A_HOME'}]);
      await telegramApi(env,'sendMessage',{chat_id:chatId,text:'💳 Pending payment evidence ('+pending.length+')\nSelect a submission to inspect:',reply_markup:{inline_keyboard:rows}});
      return true;
    }
    if (action.startsWith('A_PAY_APPROVE_') || action.startsWith('A_PAY_REJECT_')) {
      const approve = action.startsWith('A_PAY_APPROVE_');
      const id = action.substring(approve ? 'A_PAY_APPROVE_'.length : 'A_PAY_REJECT_'.length);
      const req = new Request('https://internal.invalid/admin/payment-submissions/'+id+'/decision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision:approve?'APPROVE':'REJECT',note:'Reviewed by admin via Telegram'})});
      const result = await decidePaymentSubmission(req,env,auth,id);
      const payload = await result.json();
      await telegramSend(env,chatId,(payload.success?'✅ ':'❌ ')+(payload.message || payload.error || 'Payment review result'));
      return true;
    }
    if (action.startsWith('A_PAY_')) {
      const id = action.substring('A_PAY_'.length);
      const doc = await firestoreGet(env,token,'paymentSubmissions/'+id);
      if (!doc) { await telegramSend(env,chatId,'Payment submission not found.'); return true; }
      const item = parseFields(doc.fields || {});
      if (item.status !== 'PENDING') { await telegramSend(env,chatId,'This payment has already been reviewed.'); return true; }
      if(item.storageKey)await telegramSendPaymentEvidence(env,chatId,item);
      await telegramApi(env,'sendMessage',{chat_id:chatId,text:'💳 Payment evidence\nStudent ID: '+String(item.studentId || '—')+'\nPayer: '+String(item.payerStudentName||item.payerStudentId||'Self')+'\nSubmission: '+id+'\nSource: '+String(item.source || '—')+'\nBank message: '+String(item.bankMessage||'Not provided')+'\nFile: '+String(item.contentType || (item.storageKey?'receipt stored':'Text only'))+' ('+String(item.fileSize || 0)+' bytes)\nSubmitted: '+String(item.submittedAt || '—')+'\n\nReview the evidence carefully before approving.',reply_markup:{inline_keyboard:[[{text:'Approve',callback_data:'A_PAY_APPROVE_'+id},{text:'Reject',callback_data:'A_PAY_REJECT_'+id}],[{text:'⬅ Payments',callback_data:'A_PAYMENTS'}]]}});
      return true;
    }
    if (action === 'A_APPLICATIONS') {
      const allApplicationDocs = await firestoreListAll(env,token,'studentApplications');
      const pending = allApplicationDocs.map(d => ({id:d.name.split('/').pop(),...parseFields(d.fields || {})})).filter(x => x.status === 'PENDING').sort((a,b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))).slice(0,20);
      if (!pending.length) { await telegramSend(env,chatId,'✅ There are no pending student applications.'); return true; }
      const rows = pending.map(x => [{text:String(x.name || 'Applicant').slice(0,30)+' · '+String(x.phone || ''),callback_data:'A_APP_'+x.id}]);
      rows.push([{text:'⬅ Admin menu',callback_data:'A_HOME'}]);
      await telegramApi(env,'sendMessage',{chat_id:chatId,text:'📝 Pending student applications ('+pending.length+')\nSelect an applicant:',reply_markup:{inline_keyboard:rows}});
      return true;
    }
    if (action.startsWith('A_APP_APPROVE_')) {
      const id = action.substring('A_APP_APPROVE_'.length);
      const result = await approveStudentApplication(env,auth,id);
      const payload = await result.json();
      await telegramSend(env,chatId,payload.success?'✅ Application approved. Student ID: '+payload.studentId:'❌ '+(payload.error || 'Approval failed'));
      return true;
    }
    if (action.startsWith('A_APP_REJECT_')) {
      const id = action.substring('A_APP_REJECT_'.length);
      const req = new Request('https://internal.invalid/admin/student-applications/'+id+'/reject',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason:'Rejected by admin via Telegram'})});
      const result = await rejectStudentApplication(req,env,auth,id);
      const payload = await result.json();
      await telegramSend(env,chatId,payload.success?'Application rejected.':'❌ '+(payload.error || 'Rejection failed'));
      return true;
    }
    if (action.startsWith('A_APP_')) {
      const id = action.substring('A_APP_'.length);
      const doc = await firestoreGet(env,token,'studentApplications/'+id);
      if (!doc) { await telegramSend(env,chatId,'Application not found.'); return true; }
      const a = parseFields(doc.fields || {});
      if (a.status !== 'PENDING') { await telegramSend(env,chatId,'This application has already been reviewed.'); return true; }
      await telegramApi(env,'sendMessage',{chat_id:chatId,text:'📝 Student application\nName: '+String(a.name || '—')+'\nPhone: '+String(a.phone || '—')+'\nGender: '+String(a.gender || '—')+'\nDate of birth: '+String(a.dateOfBirth || '—')+'\nEmergency contact: '+String(a.emergencyContact || '—')+'\nSubmitted: '+String(a.submittedAt || '—'),reply_markup:{inline_keyboard:[[{text:'Approve',callback_data:'A_APP_APPROVE_'+id},{text:'Reject',callback_data:'A_APP_REJECT_'+id}],[{text:'⬅ Applications',callback_data:'A_APPLICATIONS'}]]}});
      return true;
    }
    return true;
  }
  return false;
}

async function handleTelegramWebhook(request, env) {
const secret=request.headers.get('X-Telegram-Bot-Api-Secret-Token')||'';if(!env.TELEGRAM_WEBHOOK_SECRET||!constantTimeEqual(secret,env.TELEGRAM_WEBHOOK_SECRET))return json({success:false,error:'Unauthorized'},401);
let update;try{update=await request.json()}catch{return json({success:false},400)}const msg=update.message||update.callback_query?.message;if(!msg||msg.chat?.type!=='private')return json({success:true,ignored:true});const chat=msg.chat.id;let cb=update.callback_query;const text=String(update.message?.text||'').trim();if(!cb){const menuActions={'👤 My Profile':'M_PROFILE','💳 Fee & Payments':'M_FEES','🏅 Belt Progress':'M_BELT','🔔 Notifications':'M_NOTICES','📋 Exam Results':'M_EXAMS','↩ Log out':'M_LOGOUT','👤 የእኔ መገለጫ':'M_PROFILE','💳 ክፍያዎች':'M_FEES','🏅 የቀበቶ እድገት':'M_BELT','🔔 ማሳወቂያዎች':'M_NOTICES','📋 የፈተና ውጤቶች':'M_EXAMS','↩ ውጣ':'M_LOGOUT','👤 Odeeffannoo Koo':'M_PROFILE','💳 Kaffaltii':'M_FEES','🏅 Sadarkaa Keessaa':'M_BELT','🏅 Sadarkaa belt':'M_BELT','🔔 Beeksisa':'M_NOTICES','📋 Bu’aa Qormaataa':'M_EXAMS','↩ Ba’i':'M_LOGOUT'};if(menuActions[text])cb={id:update.update_id,message:msg,from:update.message?.from,data:menuActions[text]};}const token=await getGoogleAccessToken(env),base=firestoreBase(env);
const languageDoc=await firestoreGet(env,token,'telegramPreferences/'+String(chat));
const languageData=languageDoc?parseFields(languageDoc.fields||{}):{};
let language=String(languageData.language||'en').toLowerCase();if(!['en','am','om'].includes(language))language='en';
const languageNames={en:'English',am:'አማርኛ',om:'Afaan Oromoo'};
if(!cb&&(text==='/help'||text.startsWith('/help@'))){
 const help=language==='am'?'🥋 የቢሩክ ቴኳንዶ አካዳሚ እገዛ\\n/start — ይግቡ ወይም ይመዝገቡ\\n/portal — የተማሪ ፖርታል ይክፈቱ\\n/language — ቋንቋ ይቀይሩ\\n/cancel — የአሁኑን ሂደት ይሰርዙ\\n/restart — እንደገና ይጀምሩ':language==='om'?'🥋 Gargaarsa Biruk Taekwondo Academy\\n/start — Seeni ykn galmaa’i\\n/portal — Poortaala barataa bani\\n/language — Afaan jijjiiri\\n/cancel — Adeemsa amma jiru haqi\\n/restart — Irra deebi’i jalqabi':'🥋 Biruk Taekwondo Academy Help\\n/start — Login or register\\n/portal — Open Student Portal\\n/language — Change language\\n/cancel — Cancel the current process\\n/restart — Start again';
 await telegramSend(env,chat,help);return json({success:true});
}
if(!cb&&text.startsWith('/portal')){
 const title=language==='am'?'🥋 የተማሪ ፖርታል':language==='om'?'🥋 Poortaala Barataa':'🥋 Student Portal';
 const prompt=language==='am'?'ፖርታሉን ለመክፈት ከታች ያለውን ቁልፍ ይጫኑ።':language==='om'?'Poortaala banuuf button armaan gadii tuqaa.':'Tap the button below to open the Student Portal.';
 const button=language==='am'?'🚀 ፖርታሉን ክፈት':language==='om'?'🚀 Poortaala bani':'🚀 Open Student Portal';
 await telegramApi(env,'sendMessage',{chat_id:chat,text:title+'\\n\\n'+prompt,reply_markup:{inline_keyboard:[[{text:button,web_app:{url:'https://biruk-taekwondo-api.biruktesfa8181.workers.dev/portal'}}]]}});
 return json({success:true,portalLaunch:true});
}
const buildRegistrationReview=(data)=>{
 const am=language==='am',om=language==='om';
 const title=am?'📝 የምዝገባ ማመልከቻ ማረጋገጫ':om?'📝 GALMEE KEE MIRKANEESSI':'📝 REVIEW YOUR REGISTRATION';
 const labels=am?['ሙሉ ስም','ስልክ ቁጥር','የትውልድ ቀን','ጾታ','የአደጋ ጊዜ ተጠሪ','የተጠሪ ስልክ','ተጨማሪ ማስታወሻ']:om?['Maqaa guutuu','Lakkoofsa bilbilaa','Guyyaa dhalootaa','Saala','Nama qunnamtii yeroo balaa','Bilbila nama qunnamtii','Yaadannoo dabalataa']:['Full name','Phone number','Date of birth','Gender','Emergency contact','Emergency phone','Additional notes'];
 const optional=am?'አማራጭ — አልተሰጠም':om?'Dirqama miti — hin kennamne':'Optional — not provided';
 const genders=am?{MALE:'ወንድ',FEMALE:'ሴት',OTHER:'መግለጽ አልፈልግም'}:om?{MALE:'Dhiira',FEMALE:'Dubara',OTHER:'Ibsa kennuu hin barbaadu'}:{MALE:'Male',FEMALE:'Female',OTHER:'Prefer not to say'};
 const gender=genders[String(data.gender||'').toUpperCase()]||String(data.gender||optional);
 const values=[data.name,data.phone,data.dateOfBirth||optional,gender,data.emergencyContact||optional,data.emergencyPhone||optional,data.notes||optional];
 const icons=['👤','📱','🎂','⚧️','🆘','☎️','📝'];
 const rows=labels.map((label,i)=>icons[i]+' '+label+'\n'+String(values[i]||optional));
 const instruction=am?'እባክዎ ማመልከቻዎን ከመላክዎ በፊት መረጃውን ያረጋግጡ።':om?'Maaloo odeeffannoo keessan erguu dura mirkaneessaa.':'Please check that all details are correct before submitting.';
 const status=am?'📌 ማመልከቻዎ ለአካዳሚው ማረጋገጫ ይላካል። የተማሪ መለያ ቁጥር ከፈቀደ በኋላ ይመደባል።':om?'📌 Iyyannoon keessan mirkaneessa academyf ergama. ID barataa erga raggaasifamee booda kennama.':'📌 Your application will be sent for academy approval. Your Student ID will be assigned only after approval.';
 return title+'\n━━━━━━━━━━━━━━━━━━\n'+rows.join('\n\n')+'\n━━━━━━━━━━━━━━━━━━\n'+instruction+'\n\n'+status;
};
if(!cb&&(/^\/language(?:@\w+)?$/i.test(text)||text==='/start'&&languageData.language===undefined)){const prompt=language==='am'?'🌐 ቋንቋዎን ይምረጡ፦':language==='om'?'🌐 Afaan keessan filadhaa:':'🌐 Choose your language:';await telegramApi(env,'sendMessage',{chat_id:chat,text:prompt,reply_markup:{inline_keyboard:[[{text:'🇬🇧 English',callback_data:'LANG_en'}],[{text:'🇪🇹 አማርኛ',callback_data:'LANG_am'}],[{text:'🌿 Afaan Oromoo',callback_data:'LANG_om'}]]}});return json({success:true,languageSelection:true})}
if (await handleTelegramAdminUpdate(update,env,token)) return json({success:true,adminHandled:true});
const save=async(stage,data={})=>{const sessionId=String(chat),path='telegramSessions/'+sessionId,fields={stage,data:JSON.stringify(data)},existing=await firestoreGet(env,token,path);if(existing){const u=new URL(base+'/'+path);u.searchParams.append('updateMask.fieldPaths','stage');u.searchParams.append('updateMask.fieldPaths','data');if(existing.updateTime)u.searchParams.set('currentDocument.updateTime',existing.updateTime);const r=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(fields)})});if(r.ok)return;const detail=(await r.text()).slice(0,240);throw new Error('Telegram session update failed ('+r.status+'): '+detail)}try{await firestoreCreate(env,token,'telegramSessions',sessionId,fields)}catch(createError){const latest=await firestoreGet(env,token,path);if(!latest)throw createError;const u=new URL(base+'/'+path);u.searchParams.append('updateMask.fieldPaths','stage');u.searchParams.append('updateMask.fieldPaths','data');if(latest.updateTime)u.searchParams.set('currentDocument.updateTime',latest.updateTime);const r=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(fields)})});if(!r.ok)throw new Error('Telegram session create/update failed ('+r.status+'): '+(await r.text()).slice(0,240))}};
const load=async()=>{const d=await firestoreGet(env,token,'telegramSessions/'+String(chat));if(!d)return null;const v=parseFields(d.fields||{});let data={};try{data=JSON.parse(v.data||'{}')}catch{}return {stage:v.stage,data}};const clear=async()=>{const r=await fetch(base+'/telegramSessions/'+encodeURIComponent(String(chat)),{method:'DELETE',headers:{Authorization:'Bearer '+token}});if(!r.ok&&r.status!==404)console.error('Telegram session clear failed',{status:r.status})};
const menu=async()=>{
 const am=language==='am',om=language==='om';
 const labels=am?{profile:'👤 የእኔ መገለጫ',fees:'💳 ክፍያዎች',belt:'🏅 የቀበቶ እድገት',notices:'🔔 ማሳወቂያዎች',exams:'📋 የፈተና ውጤቶች',logout:'↩ ውጣ'}:om?{profile:'👤 Odeeffannoo Koo',fees:'💳 Kaffaltii',belt:'🏅 Sadarkaa Keessaa',notices:'🔔 Beeksisa',exams:'📋 Bu’aa Qormaataa',logout:'↩ Ba’i'}:{profile:'👤 My Profile',fees:'💳 Fee & Payments',belt:'🏅 Belt Progress',notices:'🔔 Notifications',exams:'📋 Exam Results',logout:'↩ Log out'};
 const html=am?'<h1>🥋 ቢሩክ ቴኳንዶ አካዳሚ</h1><p><b>የተማሪ ምናሌ</b></p><hr/><p>ከታች ያሉትን ቁልፎች በመጠቀም የአካዳሚውን አገልግሎቶች ይጠቀሙ።</p><footer>ቋንቋ ለመቀየር /language ይጠቀሙ።</footer>':om?'<h1>🥋 Biruk Taekwondo Academy</h1><p><b>Menyu Barataa</b></p><hr/><p>Tajaajila academy fayyadamuuf button armaan gadii cuqaasaa.</p><footer>Afaan jijjiiruuf /language fayyadamaa.</footer>':'<h1>🥋 BIRUK TAEKWONDO ACADEMY</h1><p><b>STUDENT DASHBOARD</b></p><hr/><p>Welcome back. Choose a service below to continue.</p><footer>Use /language to change your language.</footer>';
 await telegramRichSend(env,chat,html);
 const hint=am?'አገልግሎት ለመምረጥ ከታች ያሉትን ቁልፎች ይጠቀሙ።':om?'Tajaajila filachuuf button armaan gadii fayyadamaa.':'Choose a service below. Use /language to change language.';
 return telegramApi(env,'sendMessage',{chat_id:chat,text:hint,reply_markup:{keyboard:[[ {text:labels.profile},{text:labels.fees} ],[ {text:labels.belt},{text:labels.notices} ],[ {text:labels.exams},{text:labels.logout} ]],resize_keyboard:true,is_persistent:true,input_field_placeholder:am?'አገልግሎት ይምረጡ':om?'Tajaajila filadhaa':'Choose a service'}});
}
if(cb&&['LANG_en','LANG_am','LANG_om'].includes(String(cb.data||''))){
 const selected=String(cb.data).slice(5),path='telegramPreferences/'+String(chat),existing=await firestoreGet(env,token,path),fields={language:selected,updatedAt:new Date().toISOString()};
 if(existing){const u=new URL(base+'/'+path);u.searchParams.append('updateMask.fieldPaths','language');u.searchParams.append('updateMask.fieldPaths','updatedAt');if(existing.updateTime)u.searchParams.set('currentDocument.updateTime',existing.updateTime);const saved=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(fields)})});if(!saved.ok)throw new Error('Could not save Telegram language preference')}else await firestoreCreate(env,token,'telegramPreferences',String(chat),fields);
 language=selected;const notice=selected==='am'?'✅ ቋንቋው ወደ አማርኛ ተቀይሯል።':selected==='om'?'✅ Afaan Oromoo filatameera.':'✅ Language updated to English.';
 try{await telegramApi(env,'answerCallbackQuery',{callback_query_id:cb.id,text:notice,show_alert:true})}catch{}
 await telegramSend(env,chat,notice);
 try{await telegramApi(env,'setChatMenuButton',{chat_id:chat,menu_button:{type:'web_app',text:selected==='am'?'የተማሪ ፖርታል':selected==='om'?'Poortaala Barataa':'Student Portal',web_app:{url:'https://biruk-taekwondo-api.biruktesfa8181.workers.dev/portal'}}})}catch{}
 const linked=await firestoreGet(env,token,'telegramLinks/'+String(chat));if(linked)await menu();else await telegramSend(env,chat,selected==='am'?'መለያዎን ለማገናኘት /start ይላኩ።':selected==='om'?'Herrega keessan walqabsiisuuf /start ergaa.':'Send /start to link your student account.');
 return json({success:true,language:selected});
}
if(cb){try{await telegramApi(env,'answerCallbackQuery',{callback_query_id:cb.id})}catch{}const act=String(cb.data||'');if(act==='M_PAY_OTHER'){await save('PAY_OTHER_ID',{});await telegramSend(env,chat,language==='am'?'👥 ለሌላ ተማሪ ክፈል\n\nመክፈል የሚፈልጉትን ተማሪ ባለ አምስት አሃዝ መለያ ቁጥር ያስገቡ።':language==='om'?'👥 Barataa Biraaf Kaffali\n\nLakkoofsa ID barataa kaffaltii isaa kaffaluu barbaaddan galchaa.':'👥 Pay for Another Student\n\nEnter the five-digit Student ID of the student you want to pay for.');return json({success:true})}if(act==='FLOW_EXISTING'){await save('CONTACT_ENTRY');await telegramRichEditText(env,chat,cb.message?.message_id,'👤 EXISTING STUDENT ACCOUNT\n\nTo find your academy record, share your own Telegram phone number using the button below.');await telegramApi(env,'sendMessage',{chat_id:chat,text:language==='am'?'📱 የተማሪ መዝገብዎን ለማግኘት የራስዎን ስልክ ቁጥር ያጋሩ።':language==='om'?'📱 Galmee barataa keessan argachuuf lakkoofsa bilbilaa keessan qoodaa.':'📱 Share your own phone number to securely find your student record.',reply_markup:{keyboard:[[{text:language==='am'?'📱 የራሴን ስልክ ቁጥር አጋራ':language==='om'?'📱 Lakkoofsa bilbilaa koo qoodaa':'📱 Share my phone number',request_contact:true}]],resize_keyboard:true,one_time_keyboard:true}})}else if(act==='FLOW_REGISTER'){const old=await load(),d=old?.data||{};d.phoneCollectedBeforeRegistration=!!d.phone;await save('REG_NAME',d);await telegramRichEditText(env,chat,cb.message?.message_id,language==='am'?'📝 ምዝገባ ተጀምሯል\n\nየተማሪ መረጃዎን ደረጃ በደረጃ እንሰበስባለን።':language==='om'?'📝 GALMEEN JALQABEERA\n\nOdeeffannoo barataa kee tarkaanfii tarkaanfiin ni guunna.':'📝 REGISTRATION STARTED\n\nWe’ll collect your student details in a few quick steps. You can cancel at any time.');const prompt=language==='am'?'📝 ደረጃ 1/'+(d.phone?'6':'7')+' · ሙሉ ስምዎን ያስገቡ።':language==='om'?'📝 TARKAAN 1/'+(d.phone?'6':'7')+' · Maqaa kee guutuu galchi.':d.phone?'📝 STEP 1 OF 6 — FULL NAME\n\nEnter your first and last name as you want them recorded.\nExample: Biruk Tesfa':'📝 STEP 1 OF 7 — FULL NAME\n\nEnter your first and last name as you want them recorded.\nExample: Biruk Tesfa';await telegramSendPremium(env,{chat_id:chat,text:prompt,reply_markup:{force_reply:true,input_field_placeholder:language==='am'?'ሙሉ ስም':language==='om'?'Maqaa guutuu':'Enter full name'}})}else if(act==='REG_SKIP_DOB'){const old=await load(),d=old?.data||{};await save('REG_GENDER',{...d,dateOfBirth:''});await telegramRichEditText(env,chat,cb.message?.message_id,language==='am'?'📋 ደረጃ '+(d.phoneCollectedBeforeRegistration?'3 ከ6':'4 ከ7')+' · ጾታዎን ይምረጡ':language==='om'?'📋 TARKAAN '+(d.phoneCollectedBeforeRegistration?'3/6':'4/7')+' · SAALA FILADHU':'📋 STEP '+(d.phoneCollectedBeforeRegistration?'3 OF 6':'4 OF 7')+' — SELECT YOUR GENDER',{inline_keyboard:[[{text:language==='am'?'ወንድ':language==='om'?'Dhiira':'Male',callback_data:'REG_MALE'},{text:language==='am'?'ሴት':language==='om'?'Dubara':'Female',callback_data:'REG_FEMALE'}],[{text:language==='am'?'መግለጽ አልፈልግም':language==='om'?'Ibsa kennuu hin barbaadu':'Prefer not to say',callback_data:'REG_OTHER'}]]})}else if(act==='REG_SKIP_EMERGENCY'){const old=await load(),d=old?.data||{};d.emergencyContact='';await save('REG_EMERGENCY_PHONE',d);const step=d.phoneCollectedBeforeRegistration?'5 OF 6':'6 OF 7';const t=language==='am'?'📞 ደረጃ '+step+' · የአደጋ ጊዜ ስልክ\n\nየተጠሪውን ስልክ ቁጥር ያስገቡ።':language==='om'?'📞 TARKAAN '+step+' · LAKKOOFSA BILBILAA\n\nLakkoofsa nama qunnamtii galchi.':'📞 STEP '+step+' — EMERGENCY PHONE\n\nEnter the emergency contact person’s phone number.';await telegramRichEditText(env,chat,cb.message?.message_id,t,{inline_keyboard:[[{text:language==='am'?'⏭ መዝለል':language==='om'?'⏭ Darbi':'⏭ Skip',callback_data:'REG_SKIP_EMERGENCY_PHONE'}],[{text:language==='am'?'✖ ሰርዝ':language==='om'?'✖ Dhiisi':'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'}]]})}else if(act==='REG_SKIP_EMERGENCY_PHONE'){const old=await load(),d=old?.data||{};d.emergencyPhone='';await save('REG_NOTES',d);const step=d.phoneCollectedBeforeRegistration?'6 OF 6':'7 OF 7';const t=language==='am'?'📝 ደረጃ '+step+' · ተጨማሪ ማስታወሻ\n\nለአካዳሚው ማሳወቅ የሚፈልጉትን መረጃ ያስገቡ።':'om'===language?'📝 TARKAAN '+step+' · YAADANNO DABALATAA\n\nOdeeffannoo dabalataa galchi. Kun dirqama miti.':'📝 STEP '+step+' — ADDITIONAL NOTES\n\nAdd helpful information for the academy. Optional, maximum 500 characters.';await telegramRichEditText(env,chat,cb.message?.message_id,t,{inline_keyboard:[[{text:language==='am'?'⏭ መዝለል':language==='om'?'⏭ Darbi':'⏭ Skip',callback_data:'REG_SKIP_NOTES'}],[{text:language==='am'?'✖ ሰርዝ':language==='om'?'✖ Dhiisi':'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'}]]})}else if(act==='REG_SKIP_NOTES'){const old=await load(),d=old?.data||{};d.notes='';await save('REG_REVIEW',d);const review=buildRegistrationReview(d);await telegramRichEditText(env,chat,cb.message?.message_id,review,{inline_keyboard:[[{text:language==='am'?'✅ አረጋግጥ እና ላክ':language==='om'?'✅ Mirkaneessi':'✅ Confirm & Submit',callback_data:'REG_CONFIRM',style:'success'}],[{text:language==='am'?'✖ ሰርዝ':language==='om'?'✖ Dhiisi':'✖ Cancel',callback_data:'REG_CANCEL',style:'danger'}]]})}else if(act==='REG_CANCEL'){await clear();const t=language==='am'?'✖ ምዝገባው ተሰርዟል።\nምንም ማመልከቻ አልተላከም።':language==='om'?'✖ Galmeen haqameera. Iyyannoon hin ergamne.':'✖ Registration cancelled.\nNothing has been submitted. You can start again with /start.';await telegramRichEditText(env,chat,cb.message?.message_id,t)}else if(act==='REG_CONFIRM'){const pending=await load();if(pending?.stage!=='REG_REVIEW'){await telegramSend(env,chat,language==='am'?'የምዝገባ ጊዜዎ አልፏል። /start በመላክ እንደገና ይጀምሩ።':language==='om'?'Yeroon galmee darbeera. /start ergiitii irra deebi’i.':'Your registration review has expired. Please start again with /start.');return json({success:true})}const d=pending.data||{};if(!d.name||!d.phone||!d.gender){await clear();await telegramSend(env,chat,language==='am'?'አንዳንድ አስፈላጊ መረጃዎች ጎድለዋል። እባክዎ /start በመላክ እንደገና ይጀምሩ።':language==='om'?'Odeeffannoon barbaachisaan tokko tokko hin guutamne. /start ergiitii irra deebi’i.':'Some required details are missing. Please start registration again with /start.');return json({success:true})}const norm=v=>String(v||'').replace(/\D/g,'').replace(/^251/,'').replace(/^0/,'');const apps=await firestoreListAll(env,token,'studentApplications');const duplicate=apps.some(x=>{const a=parseFields(x.fields||{});return norm(a.phone)===norm(d.phone)&&String(a.status||'').toUpperCase()==='PENDING'});if(duplicate){await clear();await telegramSend(env,chat,language==='am'?'ማመልከቻዎ አስቀድሞ ለአካዳሚው ማረጋገጫ ተልኳል። እባክዎ እንደገና አይላኩ።':language==='om'?'Iyyannoon kee duraanuu mirkaneessa academy eeggachaa jira. Irra deebi’tee hin ergini.':'Your application is already waiting for academy approval. Please do not submit it again.');return json({success:true})}const applicationId='telegram_'+crypto.randomUUID(),now=new Date().toISOString();await firestoreCreate(env,token,'studentApplications',applicationId,{name:d.name,phone:d.phone,dateOfBirth:d.dateOfBirth||'',gender:d.gender||'',emergencyContact:d.emergencyContact||'',emergencyPhone:d.emergencyPhone||'',notes:d.notes||'',status:'PENDING',submittedAt:now,createdAt:now,source:'TELEGRAM',telegramChatId:String(chat),telegramUsername:String(msg.from?.username||''),telegramUserId:String(msg.from?.id||'')});await clear();const submitted=language==='am'?'✅ ምዝገባዎ ተልኳል!\n\nሁኔታ፦ የአካዳሚውን ማረጋገጫ በመጠባበቅ ላይ።\n\nከተፈቀደ በኋላ የተማሪ መለያ ቁጥርዎ ይመደባል፣ የTelegram መለያዎም በራስ-ሰር ይገናኛል።':'om'===language?'✅ GALMEEN KEE ERGAMEERA!\n\nHaala: Mirkaneessa academy eeggachaa jira.\n\nYoo raggaasifame, ID barataa ni kennama; Telegram kee ofumaan ni walqabsiifama.':'✅ REGISTRATION SUBMITTED\n\nStatus: PENDING ACADEMY APPROVAL\n\nThe academy will review your application. After approval, your Student ID will be assigned and your Telegram account will be linked automatically.';await telegramRichEditText(env,chat,cb.message?.message_id,submitted);return json({success:true})}else if(act==='REG_UPLOAD_RECEIPT'){await telegramSend(env,chat,'Attach your bank slip or transfer screenshot as JPG, PNG, WEBP, or PDF (maximum 10 MB). Staff must verify it.')}else if(act==='REG_SKIP_RECEIPT'){await clear();await telegramSend(env,chat,'Your application is pending admin approval. You can submit payment evidence later when instructed. Send /start to return.')}else if(['REG_MALE','REG_FEMALE','REG_OTHER'].includes(act)){const old=await load(),d=old?.data||{};d.gender=act==='REG_MALE'?'MALE':act==='REG_FEMALE'?'FEMALE':'OTHER';await save('REG_EMERGENCY',d);const step=d.phoneCollectedBeforeRegistration?'4 OF 6':'5 OF 7';const prompt=language==='am'?'☎️ ደረጃ '+step+' · የአደጋ ጊዜ ተጠሪ\n\nበአደጋ ጊዜ ልንገናኘው የምንችለውን ሰው ስም ያስገቡ።':language==='om'?'☎️ TARKAAN '+step+' · NAMOON YEROO MUDDAA\n\nMaqaa nama yeroo balaa qunnamuu dandeenyu galchi.':'☎️ STEP '+step+' — EMERGENCY CONTACT\n\nEnter the name of a person the academy can contact in an emergency.';await telegramSendPremium(env,{chat_id:chat,text:prompt,reply_markup:{inline_keyboard:[[ {text:language==='am'?'⏭ መዝለል':language==='om'?'⏭ Darbi':'⏭ Skip',callback_data:'REG_SKIP_EMERGENCY'} ],[ {text:language==='am'?'✖ ሰርዝ':language==='om'?'✖ Dhiisi':'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}})}else if(act.startsWith('M_')){const ld=await firestoreGet(env,token,'telegramLinks/'+String(chat)),link=ld?parseFields(ld.fields||{}):null;if(act==='M_HOME'){await clear();await menu()}else if(act==='M_LOGOUT'){if(link)await fetch(base+'/telegramLinks/'+encodeURIComponent(String(chat)),{method:'DELETE',headers:{Authorization:'Bearer '+token}});await clear();await telegramApi(env,'sendMessage',{chat_id:chat,text:language==='am'?'✅ ከመለያዎ ወጥተዋል። እንደገና ለመግባት /start ይላኩ።':language==='om'?'✅ Ba’ataniittu. Ammas seenuuf /start ergaa.':'✅ You are logged out. Send /start to sign in again.',reply_markup:{remove_keyboard:true}})}else if(!link)await telegramSend(env,chat,'Please log in first. Send /start.');else if(act==='M_LEGACY_PROFILE'){const d=await firestoreGet(env,token,'students/'+link.studentId);if(d){const s=studentFromDocument(d);await telegramSend(env,chat,act==='M_BELT'?'Current belt: '+(s.currentBelt||'Not recorded'):'Name: '+s.name+' | Student ID: '+s.studentId+' | Belt: '+(s.currentBelt||'Not recorded')+' | Status: '+s.status);}}else if(act==='M_PROFILE'){const sd=await firestoreGet(env,token,'students/'+encodeURIComponent(String(link.studentId)));if(!sd){await telegramSend(env,chat,'⚠️ Your student record could not be found. Please contact academy staff.')}else{const st=studentFromDocument(sd);await telegramApi(env,'sendMessage',{chat_id:chat,parse_mode:'HTML',text:'<b>🥋 BIRUK TAEKWONDO ACADEMY</b>\n<tg-spoiler>STUDENT PROFILE</tg-spoiler>\n━━━━━━━━━━━━━━━━━━\n<b>'+String(st.name||'Student')+'</b>\n<code>ID '+String(st.studentId||link.studentId)+'</code>\n\n🏅 <b>Current belt</b>  ·  '+String(st.currentBelt||st.beltRank||'Not assigned')+'\n🟢 <b>Membership</b>  ·  '+String(st.status||'ACTIVE')+'\n📱 <b>Phone</b>  ·  '+(st.phone?'••••'+String(st.phone).replace(/\D/g,'').slice(-4):'Not recorded')+'\n━━━━━━━━━━━━━━━━━━\n<i>Train with purpose. Progress with confidence.</i>',reply_markup:{inline_keyboard:[[{text:'⬅ Student menu',callback_data:'M_HOME'}]]}})}}else if(act==='M_BELT'){await clear();const sd=await firestoreGet(env,token,'students/'+encodeURIComponent(String(link.studentId)));if(!sd){await telegramApi(env,'sendMessage',{chat_id:chat,text:'⚠️ Student record not found. Please contact academy staff.',reply_markup:{remove_keyboard:true,inline_keyboard:[[{text:'⬅ Student menu',callback_data:'M_HOME'}]]}})}else{const st=studentFromDocument(sd);const current=String(st.currentBelt||st.beltRank||'Not assigned'),next=String(st.nextBelt||'To be confirmed by your coach'),rankKey=['white','yellow','green','blue','red','black'].find(k=>current.toLowerCase().includes(k))||null,rankIcon=rankKey==='white'?'⬜':rankKey==='yellow'?'🟨':rankKey==='green'?'🟩':rankKey==='blue'?'🟦':rankKey==='red'?'🟥':rankKey==='black'?'⬛':'🥋';let lastPromotion='Not recorded';if(st.beltPromotedAt){const date=new Date(st.beltPromotedAt);lastPromotion=isNaN(date.getTime())?String(st.beltPromotedAt):date.toLocaleDateString('en-GB',{timeZone:'Africa/Addis_Ababa',day:'2-digit',month:'short',year:'numeric'})}const beltCaption='🥋 BELT PROGRESS\n\n'+String(st.name||'Student')+' · ID '+String(st.studentId||link.studentId)+'\n\n'+rankIcon+' CURRENT BELT\n'+current.toUpperCase()+'\n\n⭐ NEXT LEVEL\n'+next+'\n\n🏆 Promotions: '+String(st.beltPromotionCount||0)+'\n🗓 Last promotion: '+lastPromotion+'\n\nYour coach will confirm your next grading.';await telegramSendBeltPhoto(env,chat,rankKey,beltCaption,{inline_keyboard:[[{text:'⬅ Student menu',callback_data:'M_HOME'}]]})}}else if(act==='M_FEES'){const status=await getStudentMonthlyFeeStatus(env,token,link.studentId,undefined,undefined,language);const rows=[];if(status.state==='UNPAID')rows.push([{text:language==='am'?'💳 አሁን ክፈል':language==='om'?'💳 Amma Kaffali':'💳 Pay Now',callback_data:'M_PAY_NOW'}]);rows.push([{text:language==='am'?'👥 ለሌላ ተማሪ ክፈል':language==='om'?'👥 Barataa Biraaf Kaffali':'👥 Pay for Another Student',callback_data:'M_PAY_OTHER'}]);await telegramApi(env,'sendMessage',{chat_id:chat,text:status.message,reply_markup:{inline_keyboard:rows}});}else if(act==='M_PAY_NOW'){const status=await getStudentMonthlyFeeStatus(env,token,link.studentId,undefined,undefined,language);if(status.state!=='UNPAID'){await telegramSend(env,chat,status.message);return json({success:true})}const accounts=await firestoreListAll(env,token,'paymentAccounts'),active=accounts.map(d=>parseFields(d.fields||{})).filter(x=>x.active===true);if(!active.length){await telegramSend(env,chat,'Academy payment accounts are not available. Please contact the academy office.');return json({success:true})}const lines=active.map((x,i)=>(i+1)+'. '+String(x.bankName||'Bank')+'\nAccount name: '+String(x.accountName||'—')+'\nAccount number: '+String(x.accountNumber||'—')).join('\n\n');await telegramApi(env,'sendMessage',{chat_id:chat,text:'💳 MAKE YOUR MONTHLY PAYMENT\n\n'+status.message+'\n\n🏦 BANK ACCOUNT\n'+lines+'\n\nAfter transferring, tap “I Have Paid” and send your receipt or transaction message. Staff will confirm your payment.',reply_markup:{inline_keyboard:[[{text:'✅ I Have Paid',callback_data:'M_PAY_CONFIRM'},{text:'✖ Cancel',callback_data:'M_PAY_CANCEL'}]]}});return json({success:true})}else if(act==='M_PAY_CONFIRM'){const status=await getStudentMonthlyFeeStatus(env,token,link.studentId,undefined,undefined,language);if(status.state!=='UNPAID'){await telegramSend(env,chat,status.message);return json({success:true})}await save('PAY_OWN_EVIDENCE',{studentId:String(link.studentId),billingYear:status.year,billingMonth:status.month});await telegramSend(env,chat,'📤 SEND YOUR PAYMENT PROOF\n\nPlease send a receipt photo/PDF or type your bank transaction reference.\n📎 JPG, PNG, WEBP or PDF · Max 10 MB\n\nYour payment will be confirmed after staff review.\n/cancel to stop.');return json({success:true})}else if(act==='M_PAY_CANCEL'){await clear();await telegramSend(env,chat,'Payment process cancelled. Your fee remains unpaid.');return json({success:true})}else if(act==='M_NOTICES'){const docs=await firestoreListAll(env,token,'studentNotifications');const items=docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(n=>String(n.studentId||'')===String(link.studentId)).sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).slice(0,8);if(!items.length){await telegramApi(env,'sendMessage',{chat_id:chat,parse_mode:'HTML',text:'<b>🔔 ACADEMY UPDATES</b>\n━━━━━━━━━━━━━━━━━━\nYou are all caught up.\n\n<i>New academy news will appear here.</i>',reply_markup:{inline_keyboard:[[{text:'⬅ Student menu',callback_data:'M_HOME'}]]}})}else{const lines=items.map((n,i)=>(i+1)+'. '+(n.isRead===true?'':'🆕 ')+(n.title||'Academy Update')+'\n'+String(n.message||'').slice(0,500)+'\n'+(n.createdAt?new Date(n.createdAt).toLocaleString('en-GB',{timeZone:'Africa/Addis_Ababa'}):''));await telegramSend(env,chat,'🔔 Your latest notifications\n\n'+lines.join('\n\n').slice(0,3600));const now=new Date().toISOString();for(const n of items){if(n.isRead===true)continue;const doc=await firestoreGet(env,token,'studentNotifications/'+encodeURIComponent(n.id));if(!doc?.updateTime)continue;const u=new URL(base+'/studentNotifications/'+encodeURIComponent(n.id));u.searchParams.append('updateMask.fieldPaths','isRead');u.searchParams.append('updateMask.fieldPaths','readAt');u.searchParams.set('currentDocument.updateTime',doc.updateTime);await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields({isRead:true,readAt:now})})})}}}else if(act==='M_EXAMS'){const response=await getStudentExamResultsWithReleases(env,{studentId:String(link.studentId)});const payload=await response.json();const results=Array.isArray(payload.results)?payload.results:[];if(!results.length){await telegramApi(env,'sendMessage',{chat_id:chat,parse_mode:'HTML',text:'<b>'+(language==='am'?'📘 የፈተና ውጤቶች':language==='om'?'📘 BU’AA QORMAATAA':'📘 EXAM RESULTS')+'</b>\n━━━━━━━━━━━━━━━━━━\n'+(language==='am'?'እስካሁን የታተመ ውጤት የለም።':language==='om'?'Bu’aan ammaaf hin maxxanfamne.':'No results have been published yet.')+'\n\n<i>'+(language==='am'?'ስልጠናዎን ይቀጥሉ። ቀጣዩ ስኬትዎ ወደፊት ነው።':language==='om'?'Leenjii keessan itti fufaa. Milkaa’inni itti aanu fuuldura jira.':'Keep training. Your next achievement is ahead.')+'</i>',reply_markup:{inline_keyboard:[[{text:'⬅ Student menu',callback_data:'M_HOME'}]]}})}else{const lines=results.slice(0,10).map((r,i)=>(i+1)+'. '+(r.examName||'Online examination')+'\n'+(language==='am'?'ውጤት':language==='om'?'Qabxii':'Score')+': '+(r.score===undefined?'—':r.score)+' / '+(r.maxScore===undefined?'—':r.maxScore)+'\n'+(language==='am'?'ውሳኔ':language==='om'?'Bu’aa':'Result')+': '+(r.result||'Published')+'\n'+(language==='am'?'ቀን':language==='om'?'Guyyaa':'Date')+': '+(r.examDate||'—')+(r.comments?'\n'+(language==='am'?'ማስታወሻ':language==='om'?'Yaadannoo':'Note')+': '+r.comments:''));await telegramSend(env,chat,(language==='am'?'🥋 የታተሙ የፈተና ውጤቶች':language==='om'?'🥋 Bu’aa qormaataa maxxanfame':'🥋 Your published examination results')+'\n\n'+lines.join('\n\n').slice(0,3500))}}}return json({success:true})}
if(text==='/cancel'||text==='/restart'){await clear();await telegramSend(env,chat,(language==='am'?'የአሁኑ ሂደት ተሰርዟል። ለመቀጠል /start ይላኩ።':language==='om'?'Adeemsi amma jiru haqameera. Itti fufuuf /start ergaa.':'Your current process has been cleared. Send /start whenever you are ready.'));return json({success:true})}if(text.startsWith('/start')){try{await telegramApi(env,'setChatMenuButton',{chat_id:chat,menu_button:{type:'web_app',text:language==='am'?'የተማሪ ፖርታል':language==='om'?'Poortaala Barataa':'Student Portal',web_app:{url:'https://biruk-taekwondo-api.biruktesfa8181.workers.dev/portal'}}})}catch(e){console.error('Telegram Mini App menu setup failed',e?.message||String(e))}try{const meta=await firestoreGet(env,token,'telegramBotProfileSetup/'+language);if(!meta){const profile=language==='am'?{description:'የቢሩክ ቴኳንዶ አካዳሚ የተማሪ አገልግሎት ቦት። አዲስ ተማሪ ይመዝገቡ፣ መለያዎን ያገናኙ፣ ክፍያዎችን እና የቀበቶ እድገትን ይከታተሉ፣ ማሳወቂያዎችንና የፈተና ውጤቶችን ይመልከቱ።',short:'የተማሪ ምዝገባ፣ ክፍያ፣ የቀበቶ እድገትና ማሳወቂያዎች።',commands:[{command:'start',description:'የተማሪ አገልግሎቶችን ክፈት'},{command:'help',description:'እገዛ እና መመሪያ'},{command:'language',description:'ቋንቋ ቀይር'},{command:'cancel',description:'የአሁኑን ሂደት ሰርዝ'},{command:'restart',description:'እንደገና ጀምር'}]}:language==='om'?{description:'Botii tajaajila barattootaa Biruk Taekwondo Academy. Barataa haaraa galmeessi, herrega kee walqabsiisi, kaffaltii fi guddina belt ilaali, beeksisa fi bu’aa qormaataa argadhu.',short:'Galmee barataa, kaffaltii, guddina belt fi beeksisa academy.',commands:[{command:'start',description:'Tajaajila barattootaa bani'},{command:'help',description:'Gargaarsa fi qajeelfama'},{command:'language',description:'Afaan jijjiiri'},{command:'cancel',description:'Hojii ammaa dhaabi'},{command:'restart',description:'Irra deebi’ii jalqabi'}]}:{description:'The official student assistant for Biruk Taekwondo Academy. Register as a new student, link your existing account, check fees, track belt progress, receive academy announcements and view published exam results.',short:'Student registration, payments, belt progress and academy updates.',commands:[{command:'start',description:'Open student services'},{command:'help',description:'Help and instructions'},{command:'language',description:'Change your language'},{command:'cancel',description:'Cancel the current process'},{command:'restart',description:'Restart the bot'}]};await Promise.all([telegramApi(env,'setMyDescription',{description:profile.description,language_code:language}),telegramApi(env,'setMyShortDescription',{short_description:profile.short,language_code:language}),telegramApi(env,'setMyCommands',{commands:profile.commands,language_code:language})]);await firestoreCreate(env,token,'telegramBotProfileSetup',language,{language,configuredAt:new Date().toISOString()})}}catch(e){console.error('Telegram profile metadata setup failed',e?.message||String(e))}const d=await firestoreGet(env,token,'telegramLinks/'+String(chat));if(d){await menu();return json({success:true})}const welcomeHtml=language==='am'?'<h1>🥋 ቢሩክ ቴኳንዶ አካዳሚ</h1><p><b>እንኳን ወደ አካዳሚያችን በደህና መጡ!</b></p><hr/><h3>የተማሪ አገልግሎቶች</h3><ul><li>አዲስ ተማሪ ምዝገባ</li><li>ነባር የተማሪ መለያ ማገናኘት</li><li>የክፍያ መረጃ ማየት</li><li>የቀበቶ እድገት መከታተል</li><li>ማሳወቂያዎችና የፈተና ውጤቶች</li></ul><footer>ለመቀጠል ከታች ይምረጡ።</footer>':language==='om'?'<h1>🥋 BIRUK TAEKWONDO ACADEMY</h1><p><b>Baga nagaan dhuftan!</b></p><hr/><h3>Tajaajila Barattootaa</h3><ul><li>Barataa haaraa galmeessuu</li><li>Herrega barataa duraanii walqabsiisuu</li><li>Odeeffannoo kaffaltii ilaalu</li><li>Guddina belt hordofuu</li><li>Beeksisa fi bu’aa qormaataa argachuu</li></ul><footer>Itti fufuuf filannoo armaan gadii filadhu.</footer>':'<h1>🥋 BIRUK TAEKWONDO ACADEMY</h1><p><b>Welcome to your student service assistant.</b></p><hr/><h3>WHAT YOU CAN DO</h3><ul><li>Register as a new student</li><li>Link an existing student account</li><li>View fees and payment information</li><li>Track your belt progress</li><li>Receive academy announcements</li><li>Check published exam results</li></ul><footer>Choose how you would like to continue.</footer>';const welcomeButtons=language==='am'?[[{text:'📝 አዲስ ተማሪ · ተመዝገብ',callback_data:'FLOW_REGISTER',style:'primary'}],[{text:'👤 ነባር ተማሪ · መለያ አገናኝ',callback_data:'FLOW_EXISTING'}]]:language==='om'?[[{text:'📝 Barataa haaraa · Galmaa’i',callback_data:'FLOW_REGISTER',style:'primary'}],[{text:'👤 Barataa duraanii · Walqabsiisi',callback_data:'FLOW_EXISTING'}]]:[[{text:'📝 Register as a new student',callback_data:'FLOW_REGISTER',style:'primary'}],[{text:'👤 I already have a student account',callback_data:'FLOW_EXISTING'}]];await telegramRichSend(env,chat,welcomeHtml,{inline_keyboard:welcomeButtons});return json({success:true,welcomeScreen:true})}if(text.startsWith('/help')){await telegramSend(env,chat,'🥋 Academy Bot Help\n/start — Login or register\n/cancel — Stop current process\n/restart — Clear and start again\n/help — Show help');return json({success:true})}
const ss=await load();
if(ss?.stage==='PAY_OTHER_ID'){
 const targetId=text.trim();if(!/^\d{5}$/.test(targetId)){await telegramSend(env,chat,(language==='am'?'ትክክለኛ ባለ 5 አሃዝ የተማሪ መለያ ያስገቡ።':language==='om'?'ID barataa lakkoofsa 5 sirrii galchaa.':'Please enter a valid five-digit Student ID.'));return json({success:true})}
 const targetDoc=await firestoreGet(env,token,'students/'+targetId);if(!targetDoc||String(parseFields(targetDoc.fields||{}).status||'').toUpperCase()!=='ACTIVE'){await telegramSend(env,chat,(language==='am'?'❌ የተማሪ መለያው አልተገኘም ወይም መለያው ንቁ አይደለም። እባክዎ ደግመው ያረጋግጡ።':language==='om'?'❌ ID barataa hin argamne ykn herregni hojii irra hin jiru. Maaloo irra deebi’ii ilaali.':'❌ Student ID not found or student is not active. Please check the ID and try again.'));return json({success:true})}
 const target=parseFields(targetDoc.fields||{}),payerLink=await firestoreGet(env,token,'telegramLinks/'+String(chat));if(!payerLink){await clear();await telegramSend(env,chat,(language==='am'?'እባክዎ መጀመሪያ /start በመላክ የራስዎን የተማሪ መለያ ያገናኙ።':language==='om'?'Maaloo jalqaba /start ergaa; herrega barataa keessan walqabsiisaa.':'Please /start and link your own student account first.'));return json({success:true})}
 const payer=parseFields(payerLink.fields||{}),period=getFeePaymentPeriod(getEthiopianDate()),fee=await getStudentMonthlyFeeStatus(env,token,targetId,period.year,period.month);
 if(fee.state==='PAID'||fee.state==='PENDING'){await clear();await telegramSend(env,chat,'Student: '+String(target.name||'Student')+'\nID: '+targetId+'\nFee status: '+fee.state+'\n\nNo new payment submission is needed for this billing period.');return json({success:true})}
 const accounts=await firestoreListAll(env,token,'paymentAccounts'),active=accounts.map(d=>parseFields(d.fields||{})).filter(x=>x.active===true);
 if(!active.length){await telegramSend(env,chat,(language==='am'?'የአካዳሚው የክፍያ ሂሳቦች አሁን አይገኙም። እባክዎ የአካዳሚውን ቢሮ ያነጋግሩ።':language==='om'?'Herregawwan kaffaltii academy yeroo ammaa hin argaman. Maaloo waajjira academy qunnamaa.':'Academy payment accounts are not available right now. Please contact the academy office.'));return json({success:true})}
 await save('PAY_OTHER_EVIDENCE',{targetStudentId:targetId,payerStudentId:String(payer.studentId||''),payerName:String(payer.name||''),billingYear:period.year,billingMonth:period.month});
 const accountLines=active.map((x,i)=>(i+1)+'. '+String(x.bankName||'Bank')+'\nAccount name: '+String(x.accountName||'—')+'\nAccount number: '+String(x.accountNumber||'—')).join('\n\n');
 await telegramSend(env,chat,'👤 STUDENT FOUND\n\n🥋 '+String(target.name||'Student')+'  ·  ID: '+targetId+'\n📅 Billing month: '+period.month+'/'+period.year+'\n💰 Amount due: '+String(fee.fee)+' ETB\n\n🏦 PAY TO\n'+accountLines+'\n\nAfter payment, send the receipt photo/PDF or bank transaction reference here.\n⏳ Staff approval is required to confirm payment.\n/cancel to stop.');
 return json({success:true})
}
if(ss?.stage==='PAY_OWN_EVIDENCE'&&text){const d=ss.data||{};if(text==='/cancel'){await clear();await telegramSend(env,chat,(language==='am'?'የክፍያ ማስገባት ተሰርዟል።':language==='om'?'Galmeen kaffaltii haqameera.':'Payment submission cancelled.'));return json({success:true})}if(text.length<5||text.length>2000){await telegramSend(env,chat,(language==='am'?'እባክዎ የባንክ ግብይት ማጣቀሻ ቁጥር ይላኩ ወይም የደረሰኝ ፎቶ/PDF ይጫኑ።':language==='om'?'Maaloo lakkoofsa ragaa baankii ergaa ykn suuraa/PDF ragaa kaffaltii olkaa’aa.':'Please send your bank transaction reference or upload a receipt photo/PDF.'));return json({success:true})}const paymentId=crypto.randomUUID(),now=new Date().toISOString();await firestoreCreate(env,token,'paymentSubmissions',paymentId,{studentId:String(d.studentId),payerStudentId:String(d.studentId),billingYear:Number(d.billingYear),billingMonth:Number(d.billingMonth),bankMessage:text,source:'TELEGRAM_BANK_MESSAGE',status:'PENDING',submittedAt:now,telegramChatId:String(chat)});await clear();await telegramSend(env,chat,'✅ PAYMENT RECEIVED\n\nYour payment details have been submitted.\n⏳ Status: PENDING REVIEW\n\nWe’ll notify you after the academy team checks your payment.');return json({success:true})}
if(ss?.stage==='PAY_OTHER_EVIDENCE'&&text){
 const d=ss.data||{};if(text.length<5||text.length>2000){await telegramSend(env,chat,(language==='am'?'እባክዎ የባንክ ግብይት ማጣቀሻ ቁጥር ይላኩ ወይም የደረሰኝ ፎቶ/PDF ይጫኑ።':language==='om'?'Maaloo lakkoofsa ragaa baankii ergaa ykn suuraa/PDF ragaa kaffaltii olkaa’aa.':'Please send your bank transaction reference or upload a receipt photo/PDF.'));return json({success:true})}
 const paymentId=crypto.randomUUID(),now=new Date().toISOString();
 await firestoreCreate(env,token,'paymentSubmissions',paymentId,{studentId:String(d.targetStudentId),payerStudentId:String(d.payerStudentId),payerStudentName:String(d.payerName||''),billingYear:Number(d.billingYear),billingMonth:Number(d.billingMonth),bankMessage:text,source:'TELEGRAM_BANK_MESSAGE',status:'PENDING',submittedAt:now,telegramChatId:String(chat)});
 await clear();await telegramSend(env,chat,'✅ PAYMENT RECEIVED\n\nYour payment details for Student ID '+String(d.targetStudentId)+' have been submitted.\n⏳ Status: PENDING REVIEW\n\nWe’ll notify you after staff verification.');
 return json({success:true})
}

if(ss?.stage==='CONTACT_ENTRY'&&msg.contact){
 const c=msg.contact;if(!c.user_id||String(c.user_id)!==String(msg.from?.id)){await telegramSend(env,chat,(language==='am'?'እባክዎ ከታች ያለውን ቁልፍ በመጠቀም የራስዎን ስልክ ቁጥር ያጋሩ።':language==='om'?'Maaloo button armaan gadii fayyadamuun lakkoofsa bilbilaa keessan qoodaa.':'Please share your own phone number using the button.'));return json({success:true})}
 const digits=v=>String(v||'').replace(/\D/g,'').replace(/^251/,'').replace(/^0/,'');const phone=digits(c.phone_number);if(phone.length<7){await telegramSend(env,chat,(language==='am'?'የስልክ ቁጥሩ ትክክል አይመስልም። እባክዎ ደግመው ይሞክሩ።':language==='om'?'Lakkoofsi bilbilaa sirrii hin fakkaatu. Maaloo irra deebi’aa yaalaa.':'That phone number does not look valid. Please try again.'));return json({success:true})}
 const docs=await firestoreListAll(env,token,'students');const matches=docs.map(studentFromDocument).filter(x=>String(x.status||'ACTIVE').toUpperCase()==='ACTIVE'&&digits(x.phone)===phone);
 if(matches.length===1){const st=matches[0],allLinks=await firestoreListAll(env,token,'telegramLinks');const already=allLinks.find(x=>String(parseFields(x.fields||{}).studentId)===String(st.studentId)&&x.name.split('/').pop()!==String(chat));if(already){await clear();await telegramSend(env,chat,(language==='am'?'ይህ የተማሪ መለያ ከሌላ ቴሌግራም መለያ ጋር ተገናኝቷል። እባክዎ የአካዳሚውን ሰራተኞች ያነጋግሩ።':language==='om'?'Herregni barataa kun Telegram biraa waliin walqabateera. Maaloo hojjettoota academy qunnamaa.':'This student record is already linked to another Telegram account. Please contact academy staff.'));return json({success:true})}const link=await firestoreGet(env,token,'telegramLinks/'+String(chat));if(link&&String(parseFields(link.fields||{}).studentId)!==String(st.studentId)){await clear();await telegramSend(env,chat,'This Telegram account is already linked to a different student record. Please contact academy staff.');return json({success:true})}if(!link)await firestoreCreate(env,token,'telegramLinks',String(chat),{studentId:String(st.studentId),linkedAt:new Date().toISOString(),telegramUsername:String(msg.from?.username||''),telegramUserId:String(msg.from?.id||''),linkMethod:'PHONE_CONTACT'});await clear();await telegramApi(env,'sendMessage',{chat_id:chat,text:'✅ Your account is linked. Welcome, '+String(st.name||'student')+'!',reply_markup:{remove_keyboard:true}});await menu();return json({success:true,linked:true})}
 if(matches.length>1){await clear();await telegramSend(env,chat,(language==='am'?'በዚህ ስልክ ቁጥር ብዙ የተማሪ መዝገቦች ተገኝተዋል። እባክዎ ለማስተካከል የአካዳሚውን ሰራተኞች ያነጋግሩ።':language==='om'?'Lakkoofsa bilbilaa kanaan galmeen barataa hedduun argame. Sirreessuuf hojjettoota academy qunnamaa.':'We found multiple student records with this phone number. Please contact academy staff to correct them.'));return json({success:true})}
 await save('NEW_REG_CONFIRM',{phone,telegramUsername:String(msg.from?.username||''),telegramUserId:String(msg.from?.id||'')});await telegramApi(env,'sendMessage',{chat_id:chat,text:(language==='am'?'ለዚህ ቁጥር ንቁ የተማሪ መዝገብ አልተገኘም። መመዝገብ ይፈልጋሉ?':language==='om'?'Lakkoofsa kanaaf galmeen barataa hojii irra jiru hin argamne. Galmaa’uu barbaadduu?':'No active student record was found for this number. Would you like to register?'),reply_markup:{remove_keyboard:true,inline_keyboard:[[{text:language==='am'?'📝 ተመዝገብ':language==='om'?'📝 Galmaa’i':'📝 Register',callback_data:'FLOW_REGISTER'}],[{text:language==='am'?'ይቅር':language==='om'?'Dhiisi':'Cancel',callback_data:'FLOW_CANCEL'}]]}});return json({success:true});
}
if(ss?.stage==='ACTIVATE_CONTACT'&&msg.contact){
 const contact=msg.contact;
 if(!contact.user_id||String(contact.user_id)!==String(msg.from?.id)){
  await telegramApi(env,'sendMessage',{chat_id:chat,text:(language==='am'?'እባክዎ የሌላ ሰውን ኮንታክት ሳይሆን የራስዎን የቴሌግራም ስልክ ቁጥር በቁልፉ ያጋሩ።':language==='om'?'Maaloo quunnamtii nama biraa osoo hin taane lakkoofsa Telegram keessan buttoniin qoodaa.':'Please use the button to share your own Telegram phone number, not another person’s contact.'),reply_markup:{keyboard:[[{text:language==='am'?'የተመዘገበውን ስልኬን አጋራ':language==='om'?'Lakkoofsa bilbilaa galmaa’e koo qoodaa':'Share my registered phone number',request_contact:true}]],resize_keyboard:true,one_time_keyboard:true}});
  return json({success:true});
 }
 const id=ss.data.studentId,sd=await firestoreGet(env,token,'students/'+id),student=sd?studentFromDocument(sd):null;
 const digits=v=>String(v||'').replace(/\D/g,'').replace(/^251/,'').replace(/^0/,'');
 if(!student||student.status!=='ACTIVE'||!student.phone||digits(contact.phone_number)!==digits(student.phone)){
  await telegramApi(env,'sendMessage',{chat_id:chat,text:(language==='am'?'ይህ ስልክ ቁጥር ከአካዳሚው መዝገብ ጋር አይዛመድም። መዝገቡን ለማስተካከል የአካዳሚውን ሰራተኞች ያነጋግሩ።':language==='om'?'Lakkoofsi bilbilaa kun galmee academy waliin hin walsimu. Galmee keessan sirreessuuf hojjettoota qunnamaa.':'This phone number does not match the number registered with the academy. Please contact academy staff to update your student record.'),reply_markup:{remove_keyboard:true}});
  await clear();return json({success:true});
 }
 if(await firestoreGet(env,token,'studentCredentials/'+id)){await clear();await telegramApi(env,'sendMessage',{chat_id:chat,text:(language==='am'?'ይህ መለያ ቀድሞውኑ የይለፍ ቃል አለው። ከ/ start የተማሪ መለያ መግቢያን ይምረጡ።':language==='om'?'Herregni kun duraan password qaba. /start irraa seensa ID barataa filadhaa.':'This account already has a password. Please choose Student ID login from /start.'),reply_markup:{remove_keyboard:true}});return json({success:true});}
 const otp=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0');
 const salt=base64url(crypto.getRandomValues(new Uint8Array(16)));
 const digest=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(env.STUDENT_AUTH_SECRET)+':'+salt+':'+otp))));
 const activation=await firestoreGet(env,token,'studentActivations/'+id),now=new Date().toISOString(),expiresAt=Date.now()+5*60*1000;
 const values={codeHash:digest,otpSalt:salt,expiresAt,used:false,attempts:0,createdAt:now,delivery:'TELEGRAM',chatId:String(chat),phoneVerified:true};
 let saved;
 if(activation){
  const u=new URL(base+'/studentActivations/'+encodeURIComponent(id));for(const f of Object.keys(values))u.searchParams.append('updateMask.fieldPaths',f);
  saved=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(values),currentDocument:{updateTime:activation.updateTime}})});
 }else{
  saved=await fetch(base+'/studentActivations?documentId='+encodeURIComponent(id),{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(values)})});
 }
 if(!saved.ok)throw new Error('Could not securely create student OTP');
 await save('ACTIVATE_CODE',{studentId:id});
 await telegramApi(env,'sendMessage',{chat_id:chat,text:'Your one-time password is: '+otp+'\n\nIt expires in 5 minutes and can be used once. Do not share it with anyone.',reply_markup:{remove_keyboard:true}});
 return json({success:true});
}
if(ss?.stage==='LOGIN_ID'){
 if(!/^\d{5}$/.test(text)){await telegramSend(env,chat,(language==='am'?'የተማሪ መለያ በትክክል 5 አሃዞች መሆን አለበት።':language==='om'?'ID barataa lakkoofsa 5 qofa qabaachuu qaba.':'Student ID must be exactly 5 digits.'));return json({success:true});}
 const sd=await firestoreGet(env,token,'students/'+text),cd=await firestoreGet(env,token,'studentCredentials/'+text);
 if(!sd||studentFromDocument(sd).status!=='ACTIVE'){await clear();await telegramSend(env,chat,(language==='am'?'የተማሪ መለያው አልተገኘም ወይም ንቁ አይደለም። የአካዳሚውን ሰራተኞች ያነጋግሩ።':language==='om'?'ID barataa hin argamne ykn hojii irra hin jiru. Hojjettoota academy qunnamaa.':'Student ID not found or account inactive. Please contact academy staff.'));return json({success:true});}
 if(!cd){
  const student=studentFromDocument(sd);
  if(!student.phone){await clear();await telegramSend(env,chat,(language==='am'?'በአካዳሚው መዝገብዎ ውስጥ የተመዘገበ ስልክ ቁጥር የለም። እባክዎ የአካዳሚውን ሰራተኞች ያነጋግሩ።':language==='om'?'Galmeen academy keessan lakkoofsa bilbilaa hin qabu. Hojjettoota academy qunnamaa.':'Your academy record has no registered phone number. Please contact academy staff to update it.'));return json({success:true});}
  await save('ACTIVATE_CONTACT',{studentId:text});
  await telegramApi(env,'sendMessage',{chat_id:chat,text:'Your account has no password yet. To verify your identity, share your own phone number using the button below. It must match the number registered with the academy.',reply_markup:{keyboard:[[{text:language==='am'?'የተመዘገበውን ስልኬን አጋራ':language==='om'?'Lakkoofsa bilbilaa galmaa’e koo qoodaa':'Share my registered phone number',request_contact:true}]],resize_keyboard:true,one_time_keyboard:true}});
  return json({success:true});
 }
 await save('LOGIN_PASSWORD',{studentId:text});await telegramSend(env,chat,(language==='am'?'አሁን የይለፍ ቃልዎን በተለየ መልዕክት ያስገቡ። ቦቱ ያንን መልዕክት ለመሰረዝ ይሞክራል።':language==='om'?'Amma password keessan ergaa addaatiin galchaa. Botichi ergaa sana haquuf ni yaala.':'Now enter your password in a separate message. The bot will try to delete that message.'));return json({success:true});
}
if(ss?.stage==='ACTIVATE_CODE'){
 try{await telegramApi(env,'deleteMessage',{chat_id:chat,message_id:msg.message_id})}catch{}
 const id=ss.data.studentId,ad=await firestoreGet(env,token,'studentActivations/'+id),av=ad?parseFields(ad.fields||{}):{},otp=text.trim();
 const digest=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(env.STUDENT_AUTH_SECRET)+':'+String(av.otpSalt||'')+':'+otp))));
 const attempts=Number(av.attempts||0),valid=/^\d{6}$/.test(otp)&&!!ad&&av.delivery==='TELEGRAM'&&String(av.chatId)===String(chat)&&av.phoneVerified===true&&av.used!==true&&attempts<5&&Number(av.expiresAt||0)>Date.now()&&constantTimeEqual(digest,String(av.codeHash||''));
 if(!valid){
  if(ad&&av.used!==true&&attempts<5){const next=attempts+1,fields={attempts:next};if(next>=5)fields.used=true;const u=new URL(base+'/studentActivations/'+encodeURIComponent(id));for(const f of Object.keys(fields))u.searchParams.append('updateMask.fieldPaths',f);await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(fields),currentDocument:{updateTime:ad.updateTime}})});}
  await telegramSend(env,chat,attempts>=4?'OTP is invalid, expired, or the attempt limit was reached. Send /start to request a new OTP.':'OTP is invalid or expired. Please try again. Attempts remaining: '+Math.max(0,4-attempts)+'.');
  if(attempts>=4)await clear();return json({success:true});
 }
 await save('ACTIVATE_PASSWORD',{studentId:id,activationUpdateTime:ad.updateTime});
 await telegramSend(env,chat,(language==='am'?'OTP ተረጋግጧል። አዲስ ከ5–8 ቁምፊዎች ያሉት የይለፍ ቃል ይፍጠሩ። የባንክ ይለፍ ቃልዎን አይጠቀሙ።':language==='om'?'OTP mirkanaa’eera. Password haaraa qubee 5–8 qabu uumaa. Password baankii keessanii hin fayyadaminaa.':'OTP verified. Create a new password of 5–8 characters. Do not use your banking password.'));
 return json({success:true});
}
if(ss?.stage==='ACTIVATE_PASSWORD'){try{await telegramApi(env,'deleteMessage',{chat_id:chat,message_id:msg.message_id})}catch{}if(text.length<5||text.length>8){await telegramSend(env,chat,'Password must be 5–8 characters. Please enter a new password.');return json({success:true})}const ph=await studentPasswordHash(text);await save('ACTIVATE_CONFIRM',{studentId:ss.data.studentId,activationUpdateTime:ss.data.activationUpdateTime,passwordHash:ph.hash,passwordSalt:ph.salt});await telegramSend(env,chat,(language==='am'?'ለማረጋገጥ ተመሳሳይ የይለፍ ቃል እንደገና ያስገቡ።':language==='om'?'Mirkaneessuuf password wal fakkaatu irra deebi’ii galchaa.':'Enter the same password again to confirm it.'));return json({success:true})}if(ss?.stage==='ACTIVATE_CONFIRM'){try{await telegramApi(env,'deleteMessage',{chat_id:chat,message_id:msg.message_id})}catch{}const d=ss.data||{},check=await studentPasswordHash(text,d.passwordSalt||'');if(!constantTimeEqual(check.hash,String(d.passwordHash||''))){await save('ACTIVATE_PASSWORD',{studentId:d.studentId,activationUpdateTime:d.activationUpdateTime});await telegramSend(env,chat,(language==='am'?'የይለፍ ቃሎቹ አልተዛመዱም። እባክዎ እንደገና ይፍጠሩ።':language==='om'?'Passwordwwan wal hin fakkaanne. Maaloo irra deebi’ii uumaa.':'Passwords did not match. Please create your password again.'));return json({success:true})}const id=d.studentId,ad=await firestoreGet(env,token,'studentActivations/'+id),sd=await firestoreGet(env,token,'students/'+id);if(!ad||!sd||ad.updateTime!==d.activationUpdateTime){await clear();await telegramSend(env,chat,'Your activation code has changed or expired. Ask academy staff for a new code and send /start.');return json({success:true})}const av=parseFields(ad.fields||{});if(av.used===true||Number(av.expiresAt||0)<=Date.now()||av.delivery!=='TELEGRAM'||String(av.chatId)!==String(chat)||av.phoneVerified!==true){await clear();await telegramSend(env,chat,(language==='am'?'OTP ጊዜው አልፏል ወይም ትክክለኛ አይደለም። አዲስ OTP ለመጠየቅ /start ይላኩ።':language==='om'?'OTP keessan yeroon isaa darbeera ykn sirrii miti. OTP haaraa gaafachuuf /start ergaa.':'Your OTP has expired or is no longer valid. Send /start to request a new OTP.'));return json({success:true})}const createdAt=new Date().toISOString(),writes=[{update:{name:firestoreDocumentName(env,'studentActivations/'+id),fields:firestoreFields({used:true,usedAt:createdAt,usedByTelegramChat:String(chat)})},updateMask:{fieldPaths:['used','usedAt','usedByTelegramChat']},currentDocument:{updateTime:ad.updateTime}},{update:{name:firestoreDocumentName(env,'studentCredentials/'+id),fields:firestoreFields({passwordHash:d.passwordHash,passwordSalt:d.passwordSalt,createdAt,createdVia:'TELEGRAM_ACTIVATION'})},currentDocument:{exists:false}}];const cr=await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({writes})});if(!cr.ok){await clear();await telegramSend(env,chat,'Could not finish activation. The code may have been used already. Please contact academy staff for a new code.');return json({success:true})}const student=studentFromDocument(sd);await firestoreCreate(env,token,'telegramLinks',String(chat),{studentId:id,linkedAt:createdAt,telegramUsername:msg.from?.username||''}).catch(async()=>{await fetch(base+'/telegramLinks/'+encodeURIComponent(String(chat)),{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields({studentId:id,linkedAt:createdAt,telegramUsername:msg.from?.username||''})})})});await clear();await telegramSend(env,chat,'Password created successfully. Welcome, '+student.name+'! Your student account is now activated.');await menu();return json({success:true})}if(ss?.stage==='LOGIN_PASSWORD'){try{await telegramApi(env,'deleteMessage',{chat_id:chat,message_id:msg.message_id})}catch{}const id=ss.data.studentId,cDoc=await firestoreGet(env,token,'studentCredentials/'+id),sDoc=await firestoreGet(env,token,'students/'+id);if(!cDoc||!sDoc){await clear();await telegramSend(env,chat,'Student ID or password incorrect. Send /start to retry.');return json({success:true})}const c=parseFields(cDoc.fields||{}),calc=await studentPasswordHash(text,c.passwordSalt),s=studentFromDocument(sDoc);if(!constantTimeEqual(calc.hash,c.passwordHash)||s.status!=='ACTIVE'){await clear();await telegramSend(env,chat,'Student ID or password incorrect, or account inactive.');return json({success:true})}await firestoreCreate(env,token,'telegramLinks',String(chat),{studentId:id,linkedAt:new Date().toISOString(),telegramUsername:msg.from?.username||''}).catch(async()=>{await fetch(base+'/telegramLinks/'+encodeURIComponent(String(chat)),{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields({studentId:id,linkedAt:new Date().toISOString()})})})});await clear();await telegramSend(env,chat,'Login successful. Welcome, '+s.name+'!');await menu();return json({success:true})}
if(ss?.stage==='REG_NAME'){if(text.length<2||text.length>100){await telegramSendPremium(env,{chat_id:chat,text:'Please enter your full name (2–100 characters).'});return json({success:true})}const d=ss.data||{};d.name=text;if(d.phone){if(d.phoneCollectedBeforeRegistration===undefined)d.phoneCollectedBeforeRegistration=true;await save('REG_DOB',d);const step=d.phoneCollectedBeforeRegistration?'2 OF 6':'3 OF 7';await telegramSendPremium(env,{chat_id:chat,text:language==='am'?'📅 ደረጃ '+step+' · የትውልድ ቀን\n\nYYYY-MM-DD (2012-08-25) ወይም DD/MM/YYYY (25/08/2012) ይጠቀሙ።\nይህን ጥያቄ መዝለል ይችላሉ።':language==='om'?'📅 TARKAAN '+step+' · GUYYAA DHALOOTAA\n\nYYYY-MM-DD (2012-08-25) ykn DD/MM/YYYY (25/08/2012) fayyadamaa.\nGaaffii kana darbuu dandeessu.':'📅 STEP '+step+' — DATE OF BIRTH\n\nUse YYYY-MM-DD (2012-08-25) or DD/MM/YYYY (25/08/2012).\nThis question is optional.',reply_markup:{inline_keyboard:[[ {text:language==='am'?'⏭ የትውልድ ቀን ዝለል':language==='om'?'⏭ Guyyaa dhalootaa darbi':'⏭ Skip date of birth',callback_data:'REG_SKIP_DOB'} ],[ {text:'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}})}else{await save('REG_PHONE',d);await telegramSendPremium(env,{chat_id:chat,text:'📱 STEP 2 OF 7 — PHONE NUMBER\n\nEnter a mobile number the academy can use to contact you.\nExample: +251 911 234 567',reply_markup:{force_reply:true,input_field_placeholder:'Phone number'}})}return json({success:true})}if(ss?.stage==='REG_PHONE'){const d=ss.data||{};const digits=text.replace(/\D/g,'');if(digits.length<9||digits.length>15){await telegramSendPremium(env,{chat_id:chat,text:'⚠️ Please enter a valid mobile number with 9–15 digits.\nExample: +251 911 234 567'});return json({success:true})}d.phoneCollectedBeforeRegistration=false;await save('REG_DOB',{...d,phone:text});await telegramSendPremium(env,{chat_id:chat,text:'📅 STEP 3 OF 7 — DATE OF BIRTH\n\nUse YYYY-MM-DD (2012-08-25) or DD/MM/YYYY (25/08/2012).\nThis question is optional.',reply_markup:{inline_keyboard:[[ {text:language==='am'?'⏭ የትውልድ ቀን ዝለል':language==='om'?'⏭ Guyyaa dhalootaa darbi':'⏭ Skip date of birth',callback_data:'REG_SKIP_DOB'} ],[ {text:'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}});return json({success:true})}if(ss?.stage==='REG_DOB'){const d=ss.data||{};let dateOfBirth='';if(text.trim().toUpperCase()!=='SKIP'){let m=text.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);if(!m){const dm=text.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);if(dm)m=[text,dm[3],dm[2],dm[1]]}if(m){const y=Number(m[1]),mo=Number(m[2]),day=Number(m[3]),dt=new Date(Date.UTC(y,mo-1,day)),now=new Date();if(y>=1900&&dt.getUTCFullYear()===y&&dt.getUTCMonth()===mo-1&&dt.getUTCDate()===day&&dt<=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate())))dateOfBirth=y+'-'+String(mo).padStart(2,'0')+'-'+String(day).padStart(2,'0')}}if(text.trim().toUpperCase()!=='SKIP'&&!dateOfBirth){await telegramSendPremium(env,{chat_id:chat,text:language==='am'?'⚠️ ያስገቡት ቀን ትክክል አይደለም።\n\nYYYY-MM-DD (2012-08-25) ወይም DD/MM/YYYY (25/08/2012) ይጠቀሙ።\nከታች ያለውን ቁልፍ በመጠቀም መዝለል ይችላሉ።':language==='om'?'⚠️ Guyyaan galchitan sirrii miti.\n\nYYYY-MM-DD (2012-08-25) ykn DD/MM/YYYY (25/08/2012) fayyadamaa.\nButton armaan gadii fayyadamuun darbuu dandeessu.':'⚠️ That date is not valid.\n\nPlease use YYYY-MM-DD (example: 2012-08-25) or DD/MM/YYYY (example: 25/08/2012).\nYou can skip this question using the button below.',reply_markup:{inline_keyboard:[[ {text:language==='am'?'⏭ የትውልድ ቀን ዝለል':language==='om'?'⏭ Guyyaa dhalootaa darbi':'⏭ Skip date of birth',callback_data:'REG_SKIP_DOB'} ],[ {text:'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}});return json({success:true})}await save('REG_GENDER',{...d,dateOfBirth});await telegramSendPremium(env,{chat_id:chat,text:language==='am'?'📋 ደረጃ '+(d.phoneCollectedBeforeRegistration?'3 ከ6':'4 ከ7')+' · ጾታዎን ይምረጡ':language==='om'?'📋 TARKAAN '+(d.phoneCollectedBeforeRegistration?'3/6':'4/7')+' · SAALA FILADHU':'📋 STEP '+(d.phoneCollectedBeforeRegistration?'3 OF 6':'4 OF 7')+' — SELECT YOUR GENDER',reply_markup:{inline_keyboard:[[ {text:language==='am'?'ወንድ':language==='om'?'Dhiira':'Male',callback_data:'REG_MALE'},{text:language==='am'?'ሴት':language==='om'?'Dubara':'Female',callback_data:'REG_FEMALE'} ],[ {text:language==='am'?'መግለጽ አልፈልግም':language==='om'?'Ibsa kennuu hin barbaadu':'Prefer not to say',callback_data:'REG_OTHER'} ]]}});return json({success:true})}if(ss?.stage==='REG_EMERGENCY'){const d=ss.data||{};if(text.trim().toUpperCase()!=='SKIP'&&(text.trim().length<2||text.trim().length>100)){await telegramSendPremium(env,{chat_id:chat,text:'Please enter a contact name (2–100 characters), or tap Skip.',reply_markup:{inline_keyboard:[[ {text:'⏭ Skip',callback_data:'REG_SKIP_EMERGENCY'} ],[ {text:'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}});return json({success:true})}d.emergencyContact=text.trim().toUpperCase()==='SKIP'?'':text.trim();await save('REG_EMERGENCY_PHONE',d);const step=d.phoneCollectedBeforeRegistration?'5 OF 6':'6 OF 7';const prompt=language==='am'?'📞 ደረጃ '+step+' · የአደጋ ጊዜ ስልክ\n\nየተጠሪውን ስልክ ቁጥር ያስገቡ።':language==='om'?'📞 TARKAAN '+step+' · LAKKOOFSA BILBILAA\n\nLakkoofsa nama qunnamtii galchi.':'📞 STEP '+step+' — EMERGENCY PHONE\n\nEnter the emergency contact person’s phone number.';await telegramSendPremium(env,{chat_id:chat,text:prompt,reply_markup:{inline_keyboard:[[ {text:language==='am'?'⏭ መዝለል':language==='om'?'⏭ Darbi':'⏭ Skip',callback_data:'REG_SKIP_EMERGENCY_PHONE'} ],[ {text:language==='am'?'✖ ሰርዝ':language==='om'?'✖ Dhiisi':'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}});return json({success:true})}if(ss?.stage==='REG_EMERGENCY_PHONE'){const d=ss.data||{};const digits=text.replace(/\D/g,'');if(text.trim().toUpperCase()!=='SKIP'&&(digits.length<7||digits.length>15)){await telegramSendPremium(env,{chat_id:chat,text:language==='am'?'⚠️ ትክክለኛ ስልክ ቁጥር (7–15 አሃዝ) ያስገቡ ወይም ዝለልን ይጫኑ።\nምሳሌ፦ +251 911 234 567':language==='om'?'⚠️ Lakkoofsa bilbilaa sirrii (lakkoofsa 7–15) galchaa ykn Darbi tuqaa.\nFakkeenya: +251 911 234 567':'⚠️ Please enter a valid phone number (7–15 digits), or tap Skip.\nExample: +251 911 234 567',reply_markup:{inline_keyboard:[[ {text:'⏭ Skip',callback_data:'REG_SKIP_EMERGENCY_PHONE'} ],[ {text:'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}});return json({success:true})}d.emergencyPhone=text.trim().toUpperCase()==='SKIP'?'':text.trim();await save('REG_NOTES',d);const step=d.phoneCollectedBeforeRegistration?'6 OF 6':'7 OF 7';const prompt=language==='am'?'📝 ደረጃ '+step+' · ተጨማሪ ማስታወሻ\n\nለአካዳሚው ማሳወቅ የሚፈልጉትን መረጃ ያስገቡ። ይህ አማራጭ ነው።':language==='om'?'📝 TARKAAN '+step+' · YAADANNO DABALATAA\n\nOdeeffannoo dabalataa galchi. Kun dirqama miti.':'📝 STEP '+step+' — ADDITIONAL NOTES\n\nAdd helpful information for the academy. Optional, maximum 500 characters.';await telegramSendPremium(env,{chat_id:chat,text:prompt,reply_markup:{inline_keyboard:[[ {text:language==='am'?'⏭ መዝለል':language==='om'?'⏭ Darbi':'⏭ Skip',callback_data:'REG_SKIP_NOTES'} ],[ {text:language==='am'?'✖ ሰርዝ':language==='om'?'✖ Dhiisi':'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}});return json({success:true})}if(ss?.stage==='REG_NOTES'){const d=ss.data||{};if(text.trim().toUpperCase()!=='SKIP'&&text.length>500){await telegramSendPremium(env,{chat_id:chat,text:'Your notes are too long. Please keep them under 500 characters, or tap Skip.',reply_markup:{inline_keyboard:[[ {text:'⏭ Skip',callback_data:'REG_SKIP_NOTES'} ],[ {text:'✖ Cancel registration',callback_data:'REG_CANCEL',style:'danger'} ]]}});return json({success:true})}d.notes=text.trim().toUpperCase()==='SKIP'?'':text.trim();await save('REG_REVIEW',d);const reviewText=buildRegistrationReview(d);await telegramSendPremium(env,{chat_id:chat,text:reviewText,reply_markup:{inline_keyboard:[[ {text:language==='am'?'✅ አረጋግጥ እና ላክ':language==='om'?'✅ Mirkaneessi':'✅ Confirm & Submit',callback_data:'REG_CONFIRM',style:'success'} ],[ {text:language==='am'?'✖ ሰርዝ':language==='om'?'✖ Dhiisi':'✖ Cancel',callback_data:'REG_CANCEL',style:'danger'} ]]}});return json({success:true})}if(ss?.stage==='REG_PASSWORD'){if(text.length<5||text.length>8){await telegramSend(env,chat,'Password must be 5–8 characters.');return json({success:true})}const student=validateStudentInput(ss.data||{}),cred=await studentPasswordHash(text),applicationId='telegram_'+String(update.update_id||crypto.randomUUID()),now=new Date().toISOString();const existingApplication=await firestoreGet(env,token,'studentApplications/'+applicationId);if(!existingApplication)await firestoreCreate(env,token,'studentApplications',applicationId,{...student,passwordHash:cred.hash,passwordSalt:cred.salt,status:'PENDING',submittedAt:now,createdAt:now,source:'TELEGRAM',telegramChatId:String(chat),telegramUpdateId:String(update.update_id||'')});await save('REG_RECEIPT',{applicationId});try{await telegramApi(env,'deleteMessage',{chat_id:chat,message_id:msg.message_id})}catch{}await telegramApi(env,'sendMessage',{chat_id:chat,text:'✅ APPLICATION SUBMITTED\n\nStatus: Pending admin approval\nYour Student ID will be assigned after approval.\n\nYou may upload payment evidence now or submit it later when instructed. A receipt is not confirmed until staff verify it.',reply_markup:{inline_keyboard:[[{text:'📎 Upload evidence now',callback_data:'REG_UPLOAD_RECEIPT'}],[{text:'Submit it later',callback_data:'REG_SKIP_RECEIPT'}]]}});return json({success:true})}if(ss?.stage==='REG_RECEIPT'&&(msg.photo||msg.document)){const doc=msg.document;if(doc&&doc.mime_type&&!['image/jpeg','image/png','image/webp','application/pdf'].includes(doc.mime_type)){await telegramSend(env,chat,'Upload JPG, PNG, WEBP, or PDF only.');return json({success:true})}const fileId=msg.photo?msg.photo[msg.photo.length-1].file_id:doc.file_id;try{const expectedType=doc?.mime_type||(msg.photo?'image/jpeg':'');const id=await telegramApplicationPayment(env,token,ss.data.applicationId,fileId,chat,expectedType);await telegramSend(env,chat,'Payment evidence received. Submission ID: '+id+'. Status: PENDING STAFF VERIFICATION. Uploading a receipt does not confirm payment.');await clear()}catch(e){await telegramSend(env,chat,e.message||'Could not submit payment evidence.')}return json({success:true})}if(msg.photo||msg.document){if(ss?.stage==='PAY_OWN_EVIDENCE'){const d=ss.data||{},mediaDoc=msg.document,mediaId=msg.photo?msg.photo[msg.photo.length-1]?.file_id:mediaDoc?.file_id,expectedType=mediaDoc?.mime_type||(msg.photo?'image/jpeg':'');if(!mediaId){await telegramSend(env,chat,'I could not read that attachment. Please send it again.');return json({success:true})}try{const stDoc=await firestoreGet(env,token,'students/'+String(d.studentId)),st=stDoc?studentFromDocument(stDoc):{};const submissionId=await telegramStudentPayment(env,token,String(d.studentId),mediaId,chat,expectedType,String(d.studentId),String(st.name||''),Number(d.billingYear),Number(d.billingMonth));await clear();await telegramSend(env,chat,'✅ RECEIPT RECEIVED\n\nYour payment proof has been submitted.\n⏳ Status: PENDING REVIEW\n\nWe’ll notify you after staff verification.')}catch(e){await telegramSend(env,chat,'Could not submit receipt: '+String(e.message||'Please try again.').slice(0,180))}return json({success:true})}if(ss?.stage==='PAY_OTHER_EVIDENCE'){const d=ss.data||{},mediaDoc=msg.document,mediaId=msg.photo?msg.photo[msg.photo.length-1]?.file_id:mediaDoc?.file_id,expectedType=mediaDoc?.mime_type||(msg.photo?'image/jpeg':'');if(!mediaId){await telegramSend(env,chat,'I could not read that attachment. Please send it again.');return json({success:true})}try{const submissionId=await telegramStudentPayment(env,token,String(d.targetStudentId),mediaId,chat,expectedType,String(d.payerStudentId),String(d.payerName||''),Number(d.billingYear),Number(d.billingMonth));await clear();await telegramSend(env,chat,'✅ RECEIPT RECEIVED\n\nPayment proof for Student ID '+String(d.targetStudentId)+' has been submitted.\n⏳ Status: PENDING REVIEW\n\nWe’ll notify you after staff verification.');}catch(e){await telegramSend(env,chat,'Could not submit receipt: '+String(e.message||'Please try again.').slice(0,180))}return json({success:true})}const linkedDoc=await firestoreGet(env,token,'telegramLinks/'+String(chat));const linked=linkedDoc?parseFields(linkedDoc.fields||{}):null;if(!linked?.studentId){await telegramSend(env,chat,'Please send /start and register or log in before uploading payment evidence.');return json({success:true})}const mediaDoc=msg.document,mediaId=msg.photo?msg.photo[msg.photo.length-1]?.file_id:mediaDoc?.file_id,expectedType=mediaDoc?.mime_type||(msg.photo?'image/jpeg':'');if(!mediaId){await telegramSend(env,chat,'I could not read that attachment. Please send it again as a photo or document.');return json({success:true})}try{const submissionId=await telegramStudentPayment(env,token,linked.studentId,mediaId,chat,expectedType);console.info('Telegram student payment evidence stored',{source:'TELEGRAM',status:'PENDING',contentType:expectedType||'detected',fileSize:mediaDoc?.file_size||null});await telegramSend(env,chat,'✅ Payment evidence received. Submission ID: '+submissionId+'\nStatus: PENDING STAFF VERIFICATION.\nYour payment is not confirmed until academy staff verify the receipt.');}catch(uploadError){console.error('Telegram student payment upload failed',{errorName:uploadError?.name||'Error',errorMessage:String(uploadError?.message||uploadError).slice(0,240)});await telegramSend(env,chat,'⚠️ I could not save this payment evidence: '+String(uploadError?.message||'temporary upload error').slice(0,180)+'. Please try again or contact academy staff.');}return json({success:true})}if(ss?.stage==='REG_RECEIPT'){await telegramSend(env,chat,'Your application is pending approval. Contact academy staff for payment instructions, then upload your bank slip or transfer screenshot.');return json({success:true})}const ld=await firestoreGet(env,token,'telegramLinks/'+String(chat));if(ld){await menu();return json({success:true})}if(text)await telegramSend(env,chat,'Send /start and choose login or registration.');return json({success:true})
}async function handleStudentProfileImage(request,env,method){
 const session=await verifyStudentToken(request,env);
 const token=await getGoogleAccessToken(env);
 const doc=await firestoreGet(env,token,'students/'+session.studentId);
 if(!doc)return json({success:false,error:'Student record not found'},404);
 const student=parseFields(doc.fields||{});
 if(method==='GET'){
  const key=String(student.profileImageKey||'');
  if(!key.startsWith('student-profile-images/'+session.studentId+'/'))return json({success:false,error:'No profile photo uploaded'},404);
  const object=await env.PAYMENT_EVIDENCE.get(key);
  if(!object)return json({success:false,error:'Profile photo not found'},404);
  const type=String(student.profileImageType||object.httpMetadata?.contentType||'image/jpeg');
  if(!['image/jpeg','image/png','image/webp'].includes(type))return json({success:false,error:'Invalid profile photo type'},415);
  return new Response(object.body,{headers:{'Content-Type':type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
 }
 if(String(student.status||'').toUpperCase()!=='ACTIVE')return json({success:false,error:'Student account is not active'},403);
 const form=await request.formData();
 const file=form.get('file');
 if(!file||typeof file.arrayBuffer!=='function')return json({success:false,error:'Choose a profile photo first'},400);
 if(file.size<1||file.size>5*1024*1024)return json({success:false,error:'Profile photo must be smaller than 5 MB'},400);
 const type=String(file.type||'').split(';')[0];
 if(!['image/jpeg','image/png','image/webp'].includes(type))return json({success:false,error:'Use a JPG, PNG, or WEBP image'},400);
 const key='student-profile-images/'+session.studentId+'/'+crypto.randomUUID();
 await env.PAYMENT_EVIDENCE.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:type}});
 const oldKey=String(student.profileImageKey||'');
 const updates={profileImageKey:key,profileImageType:type,profileImageUpdatedAt:new Date().toISOString()};
 const u=new URL(firestoreBase(env)+'/students/'+encodeURIComponent(session.studentId));
 Object.keys(updates).forEach(k=>u.searchParams.append('updateMask.fieldPaths',k));
 const response=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(updates)})});
 if(!response.ok){await env.PAYMENT_EVIDENCE.delete(key);throw new Error('Could not save your profile photo');}
 if(oldKey.startsWith('student-profile-images/'+session.studentId+'/'))await env.PAYMENT_EVIDENCE.delete(oldKey).catch(()=>{});
 return json({success:true,message:'Profile photo updated successfully'});
}

async function createPaymentSubmissionWithPeriodLock(env, accessToken, studentId, billingYear, billingMonth, submissionId, record) {
 const lockId=String(studentId)+'_'+String(billingYear)+'_'+String(billingMonth);
 const lockPath='paymentPeriodLocks/'+lockId;
 const lockDoc=await firestoreGet(env,accessToken,lockPath);
 const now=new Date().toISOString();
 const lockData={studentId:String(studentId),billingYear:Number(billingYear),billingMonth:Number(billingMonth),submissionId,status:'PENDING',updatedAt:now};
 const writes=[{update:{name:firestoreDocumentName(env,'paymentSubmissions/'+submissionId),fields:firestoreFields(record)},currentDocument:{exists:false}}];
 if(lockDoc){
  const existing=parseFields(lockDoc.fields||{});
  const state=String(existing.status||'').toUpperCase();
  if(state==='PENDING'||state==='VERIFIED')return {ok:false,state};
  if(state!=='REJECTED'&&state!=='VOIDED')return {ok:false,state:state||'LOCKED'};
  writes.push({update:{name:firestoreDocumentName(env,lockPath),fields:firestoreFields(lockData)},updateMask:{fieldPaths:Object.keys(lockData)},currentDocument:{updateTime:lockDoc.updateTime}});
 }else{
  writes.push({update:{name:firestoreDocumentName(env,lockPath),fields:firestoreFields(lockData)},currentDocument:{exists:false}});
 }
 const response=await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},body:JSON.stringify({writes})});
 if(response.status===409||response.status===412)return {ok:false,state:'CONFLICT'};
 if(!response.ok)throw new Error('Could not atomically save payment submission ('+response.status+'): '+(await response.text()).slice(0,250));
 return {ok:true};
}

async function handleStudentPaymentUpload(request, env) {
 const session=await verifyStudentToken(request,env),accessToken=await getGoogleAccessToken(env);let form;
 const requestType=String(request.headers.get('content-type')||'').toLowerCase();
 if(requestType.includes('application/json')){
  let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid payment evidence JSON'},400)}
  let encoded=String(body.fileBase64||body.evidenceBase64||body.receiptBase64||'').replace(/^data:[^,]*,/,'').replaceAll(' ','').replaceAll(String.fromCharCode(10),'').replaceAll(String.fromCharCode(13),'').replaceAll('-','+').replaceAll('_','/');
  if(!encoded||encoded.length>14*1024*1024)return json({success:false,error:'Attach a valid payment receipt smaller than 10 MB'},400);
  let binary;try{binary=atob(encoded)}catch{return json({success:false,error:'Payment receipt encoding is invalid'},400)}
  const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  const file={size:bytes.byteLength,type:String(body.mimeType||body.contentType||'application/octet-stream').split(';')[0],arrayBuffer:async()=>bytes.buffer};
  form={get:(name)=>name==='file'?file:(body[name]??null)};
 }else{try{form=await request.formData()}catch{return json({success:false,error:'Use multipart form data or application/json for payment evidence'},400)}}
 const targetStudentId=String(form.get('beneficiaryStudentId')||form.get('recipientStudentId')||form.get('studentId')||form.get('targetStudentId')||session.studentId).trim();
 if(!/^\d{5}$/.test(targetStudentId))return json({success:false,error:'Enter a valid five-digit student ID'},400);
 const studentDoc=await firestoreGet(env,accessToken,'students/'+targetStudentId);if(!studentDoc||String(parseFields(studentDoc.fields||{}).status||'').toUpperCase()!=='ACTIVE')return json({success:false,error:'The student you are paying for was not found or is not active'},404);
 const payerDoc=targetStudentId===session.studentId?studentDoc:await firestoreGet(env,accessToken,'students/'+session.studentId);if(!payerDoc)return json({success:false,error:'Payer student account could not be verified'},403);
 const student=parseFields(studentDoc.fields||{}),payer=parseFields(payerDoc.fields||{}),current=getEthiopianDate(),openPeriod=getFeePaymentPeriod(current),billingMonth=Number(form.get('ethiopianMonth')||openPeriod.month),billingYear=Number(form.get('ethiopianYear')||openPeriod.year);
 if(current.day<25&&current.day>5)return json({success:false,error:'Monthly fee payment is open only from Ethiopian day 25 through day 5.'},403);
 if(billingYear!==openPeriod.year||billingMonth!==openPeriod.month)return json({success:false,error:'Selected billing month is not currently open for payment.'},400);
 if(!Number.isInteger(billingMonth)||billingMonth<1||billingMonth>13||!Number.isInteger(billingYear)||billingYear<2010||billingYear>3000)return json({success:false,error:'Invalid Ethiopian billing month or year'},400);
 const feeStatus=await getStudentMonthlyFeeStatus(env,accessToken,targetStudentId,billingYear,billingMonth);if(feeStatus.state==='PAID'||feeStatus.state==='PENDING'){const duplicateReason=feeStatus.state==='PAID'?'Already paid for this billing period':'Payment already pending for this billing period';try{await firestoreCreate(env,accessToken,'paymentAudit',crypto.randomUUID(),{type:'DUPLICATE_PAYMENT_ATTEMPT',payerStudentId:session.studentId,payerName:String(payer.name||''),beneficiaryStudentId:targetStudentId,beneficiaryName:String(student.name||''),billingYear,billingMonth,billingPeriod:String(billingMonth)+'/'+String(billingYear),bankReference:String(form.get('bankReference')||form.get('referenceNumber')||'').trim(),reason:duplicateReason,createdAt:new Date().toISOString()});}catch(auditError){console.error('Duplicate payment audit write failed',auditError?.message||String(auditError));}return json({success:false,error:feeStatus.state==='PAID'?'This student has already paid the monthly fee for the selected month.':'A payment receipt for this student and month is already under review.'},409);}
 const file=form.get('file');if(!file||typeof file.arrayBuffer!=='function')return json({success:false,error:'Attach a payment receipt file using field name file'},400);if(file.size<1||file.size>10*1024*1024)return json({success:false,error:'File must be between 1 byte and 10 MB'},400);
 const contentType=file.type||'application/octet-stream';if(!['image/jpeg','image/png','image/webp','application/pdf'].includes(contentType))return json({success:false,error:'Only JPG, PNG, WEBP, or PDF files are accepted'},400);
 const amountText=String(form.get('amount')||form.get('amountETB')||'').trim(),amount=amountText?Number(amountText):null;if(amountText&&(!Number.isInteger(amount)||amount<1||amount>100000))return json({success:false,error:'Payment amount must be a whole number between 1 and 100000 ETB'},400);
 const bankReference=String(form.get('bankReference')||form.get('referenceNumber')||'').trim().slice(0,100),names=['Meskerem','Tikimt','Hidar','Tahsas','Tir','Yekatit','Megabit','Miazia','Ginbot','Sene','Hamle','Nehase','Pagume'],billingPeriod=String(form.get('billingPeriod')||(names[billingMonth-1]+' '+billingYear)).trim().slice(0,60),notes=String(form.get('notes')||'').trim().slice(0,500),key='payment-evidence/'+targetStudentId+'/'+crypto.randomUUID();
 await env.PAYMENT_EVIDENCE.put(key,await file.arrayBuffer(),{httpMetadata:{contentType}});const paymentId=crypto.randomUUID(),submittedAt=new Date().toISOString(),record={studentId:targetStudentId,studentName:String(student.name||''),payerStudentId:session.studentId,payerStudentName:String(payer.name||''),billingYear,billingMonth,billingPeriod,amount,currency:'ETB',bankReference,notes,storageKey:key,contentType,fileSize:file.size,source:'ANDROID_APP',status:'PENDING',submittedAt};
 try{const saved=await createPaymentSubmissionWithPeriodLock(env,accessToken,targetStudentId,billingYear,billingMonth,paymentId,record);if(!saved.ok){await env.PAYMENT_EVIDENCE.delete(key);const message=saved.state==='VERIFIED'?'This student has already paid the monthly fee for the selected month.':'A payment receipt for this student and month is already pending or being reviewed.';return json({success:false,error:message},409);}}catch(e){await env.PAYMENT_EVIDENCE.delete(key);throw e;}
 return json({success:true,message:'Payment evidence submitted for student '+targetStudentId+'. Staff verification is required.',submissionId:paymentId,status:'PENDING',payment:{...record,submissionId:paymentId}},201);
}

async function handleAdminPaymentSubmissions(env, auth) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can review payment evidence'},403);
  const documents = await firestoreListAll(env,auth.accessToken,'paymentSubmissions');
  const items = documents.map(d => {
    const x=parseFields(d.fields || {});
    const id=d.name.split('/').pop();
    return {id,submissionId:id,studentId:x.studentId || null,studentName:x.studentName || '',payerStudentId:x.payerStudentId || null,payerStudentName:x.payerStudentName || '',applicationId:x.applicationId || null,amount:x.amount ?? x.amountETB ?? null,amountETB:x.amountETB ?? x.amount ?? null,currency:x.currency || 'ETB',bankReference:x.bankReference || x.referenceNumber || '',ethiopianMonth:x.ethiopianMonth ?? x.billingMonth ?? null,ethiopianMonthName:x.ethiopianMonthName || '',ethiopianYear:x.ethiopianYear ?? x.billingYear ?? null,billingPeriod:x.billingPeriod || '',status:x.status,source:x.source,contentType:x.contentType,fileSize:x.fileSize,submittedAt:x.submittedAt,notes:x.notes || '',rejectionReason:x.reviewNote || x.rejectionReason || '',paymentMethod:x.paymentMethod || '',source:x.source || '',recordedAt:x.recordedAt || '',recordedBy:x.recordedBy || '',voidedAt:x.voidedAt || '',voidReason:x.voidReason || ''};
  });
  return json({success:true,count:items.length,submissions:items});
}


async function handleAdminFeeHistory(env,auth){
 if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can view fee history'},403);
 const docs=await firestoreListAll(env,auth.accessToken,'feeRateHistory');
 const history=docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).sort((a,b)=>String(b.changedAt||b.cancelledAt||'').localeCompare(String(a.changedAt||a.cancelledAt||'')));
 return json({success:true,history});
}


async function handleAdminManualPayment(request,env,auth){
 if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can record manual payments'},403);
 let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid payment record JSON'},400)}
 const studentId=String(body.studentId||'').trim();
 if(!/^\d{5}$/.test(studentId))return json({success:false,error:'Enter a valid five-digit student ID'},400);
 const studentDoc=await firestoreGet(env,auth.accessToken,'students/'+studentId);
 if(!studentDoc)return json({success:false,error:'Student not found'},404);
 const student=studentFromDocument(studentDoc);
 if(String(student.status||'ACTIVE').toUpperCase()!=='ACTIVE')return json({success:false,error:'Only active students can receive a monthly fee payment'},409);
 const billingYear=Number(body.billingYear),billingMonth=Number(body.billingMonth);
 if(!Number.isInteger(billingYear)||billingYear<2010||billingYear>3000||!Number.isInteger(billingMonth)||billingMonth<1||billingMonth>13)return json({success:false,error:'Choose a valid Ethiopian billing month and year'},400);
 const method=String(body.paymentMethod||'').trim().toUpperCase();
 if(!['CASH','BANK_TRANSFER','TELEBIRR','OTHER'].includes(method))return json({success:false,error:'Choose CASH, BANK_TRANSFER, TELEBIRR or OTHER'},400);
 const bankReference=String(body.bankReference||'').trim().slice(0,100),notes=String(body.notes||'').trim().slice(0,500),bankName=String(body.bankName||'').trim().slice(0,80);
 if((method==='BANK_TRANSFER'||method==='TELEBIRR')&&bankReference.length<3)return json({success:false,error:'Enter the bank or transaction reference for this payment method'},400);
 const settingsDoc=await firestoreGet(env,auth.accessToken,'feeSettings/current'),settings=settingsDoc?parseFields(settingsDoc.fields||{}):{};
 let expectedFee=Number(settings.currentMonthlyFeeETB??200);
 const history=await firestoreListAll(env,auth.accessToken,'feeRateHistory'),periodSerial=billingYear*13+billingMonth;
 const changes=history.map(d=>parseFields(d.fields||{})).filter(x=>Number.isInteger(Number(x.effectiveYear))&&Number.isInteger(Number(x.effectiveMonth))&&Number(x.effectiveMonth)>=1&&Number(x.effectiveMonth)<=13).sort((a,b)=>(Number(b.effectiveYear)*13+Number(b.effectiveMonth))-(Number(a.effectiveYear)*13+Number(a.effectiveMonth)));
 for(const change of changes){const effective=Number(change.effectiveYear)*13+Number(change.effectiveMonth);if(effective>periodSerial&&Number.isFinite(Number(change.previousMonthlyFeeETB)))expectedFee=Number(change.previousMonthlyFeeETB);}
 if(settings.pendingMonthlyFeeETB!=null&&Number.isInteger(Number(settings.pendingEffectiveYear))&&Number.isInteger(Number(settings.pendingEffectiveMonth))&&periodSerial>=Number(settings.pendingEffectiveYear)*13+Number(settings.pendingEffectiveMonth))expectedFee=Number(settings.pendingMonthlyFeeETB);
 const amountETB=Number(body.amountETB);
 if(!Number.isInteger(amountETB)||amountETB<1||amountETB>100000)return json({success:false,error:'Payment amount must be a whole number between 1 and 100000 ETB'},400);
 if(amountETB!==expectedFee)return json({success:false,error:'For this monthly fee period, the full fee is '+expectedFee+' ETB. Partial payments are not enabled yet.'},400);
 const lockPath='paymentPeriodLocks/'+studentId+'_'+billingYear+'_'+billingMonth,lockDoc=await firestoreGet(env,auth.accessToken,lockPath);
 if(lockDoc){const lock=parseFields(lockDoc.fields||{}),state=String(lock.status||'').toUpperCase();if(state==='PENDING')return json({success:false,error:'A payment receipt is already awaiting review. Review it before recording another payment.'},409);if(state==='VERIFIED')return json({success:false,error:'This student already has a verified payment for this month.'},409);if(!['REJECTED','VOIDED'].includes(state))return json({success:false,error:'A payment lock exists for this student and month. Contact support before continuing.'},409);}
 const now=new Date().toISOString(),paidAt=body.paymentDate&&Number.isFinite(Date.parse(body.paymentDate))?new Date(body.paymentDate).toISOString():now;
 if(body.paymentDate&&!Number.isFinite(Date.parse(body.paymentDate)))return json({success:false,error:'Enter a valid payment date'},400);
 const names=['Meskerem','Tikimt','Hidar','Tahsas','Tir','Yekatit','Megabit','Miazia','Ginbot','Sene','Hamle','Nehase','Pagume'],periodName=(names[billingMonth-1]||('Month '+billingMonth))+' '+billingYear,id=crypto.randomUUID();
 const record={studentId,studentName:String(student.name||''),payerStudentId:studentId,payerStudentName:String(student.name||''),billingYear,billingMonth,billingPeriod:periodName,amount:amountETB,amountETB,currency:'ETB',paymentMethod:method,bankName,bankReference,notes,source:'ADMIN_MANUAL',status:'VERIFIED',submittedAt:paidAt,recordedAt:now,recordedBy:auth.user.uid,recordedByEmail:auth.user.email,verifiedAt:now,reviewedAt:now,reviewedBy:auth.user.uid,reviewNote:'Manually recorded by administrator'};
 const lockData={studentId,billingYear,billingMonth,submissionId:id,status:'VERIFIED',updatedAt:now},auditId=crypto.randomUUID();
 const writes=[
  {update:{name:firestoreDocumentName(env,'paymentSubmissions/'+id),fields:firestoreFields(record)},currentDocument:{exists:false}},
  {update:{name:firestoreDocumentName(env,lockPath),fields:firestoreFields(lockData)},...(lockDoc?{updateMask:{fieldPaths:Object.keys(lockData)},currentDocument:{updateTime:lockDoc.updateTime}}:{currentDocument:{exists:false}})},
  {update:{name:firestoreDocumentName(env,'paymentAudit/'+auditId),fields:firestoreFields({type:'MANUAL_PAYMENT_RECORDED',submissionId:id,studentId,studentName:String(student.name||''),amountETB,currency:'ETB',paymentMethod:method,recordedAt:now,recordedBy:auth.user.uid,recordedByEmail:auth.user.email,reason:notes||'Manual payment recorded by administrator'})},currentDocument:{exists:false}}
 ];
 const saved=await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({writes})});
 if(saved.status===409||saved.status===412)return json({success:false,error:'Another payment was recorded for this student and month. Refresh the page.'},409);
 if(!saved.ok)throw new Error('Could not record payment: '+(await saved.text()).slice(0,300));
 const links=await firestoreListAll(env,auth.accessToken,'telegramLinks'),link=links.find(d=>String(parseFields(d.fields||{}).studentId||'')===studentId);
 if(link){const chatId=link.name.split('/').pop();try{await telegramSend(env,chatId,'✅ Your academy monthly fee for '+periodName+' has been recorded and verified by the academy. Amount: '+amountETB+' ETB.')}catch(e){console.error('Manual payment Telegram notification failed',String(e?.message||e).slice(0,140))}}
 return json({success:true,message:'Manual payment recorded and verified',submissionId:id,payment:{id,...record}},201);
}
async function handleAdminVoidPayment(request,env,auth,submissionId){
 if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can void a payment'},403);
 if(!/^[0-9a-f-]{36}$/i.test(submissionId))return json({success:false,error:'Invalid payment ID'},400);
 let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid JSON'},400)}
 const reason=String(body.reason||'').trim().slice(0,300);
 if(reason.length<5)return json({success:false,error:'Enter a reason of at least 5 characters'},400);
 const path='paymentSubmissions/'+submissionId,doc=await firestoreGet(env,auth.accessToken,path);
 if(!doc)return json({success:false,error:'Payment record not found'},404);
 const item=parseFields(doc.fields||{}),state=String(item.status||'').toUpperCase();
 if(state!=='VERIFIED')return json({success:false,error:'Only verified payments can be voided. Reject pending receipts instead.'},409);
 const now=new Date().toISOString(),updated={status:'VOIDED',voidedAt:now,voidedBy:auth.user.uid,voidedByEmail:auth.user.email,voidReason:reason};
 const writes=[{update:{name:firestoreDocumentName(env,path),fields:firestoreFields(updated)},updateMask:{fieldPaths:Object.keys(updated)},currentDocument:{updateTime:doc.updateTime}}];
 const studentId=String(item.studentId||''),year=Number(item.billingYear),month=Number(item.billingMonth);
 if(/^\d{5}$/.test(studentId)&&Number.isInteger(year)&&Number.isInteger(month)&&month>=1&&month<=13){
  const lockPath='paymentPeriodLocks/'+studentId+'_'+year+'_'+month,lockDoc=await firestoreGet(env,auth.accessToken,lockPath);
  if(lockDoc&&String(parseFields(lockDoc.fields||{}).submissionId||'')===submissionId){const lockUpdates={status:'VOIDED',updatedAt:now,voidedAt:now,voidReason:reason};writes.push({update:{name:firestoreDocumentName(env,lockPath),fields:firestoreFields(lockUpdates)},updateMask:{fieldPaths:Object.keys(lockUpdates)},currentDocument:{updateTime:lockDoc.updateTime}});}
 }
 const auditId=crypto.randomUUID();
 writes.push({update:{name:firestoreDocumentName(env,'paymentAudit/'+auditId),fields:firestoreFields({type:'PAYMENT_VOIDED',submissionId,studentId,studentName:String(item.studentName||''),amountETB:Number(item.amountETB??item.amount??0),currency:String(item.currency||'ETB'),voidedAt:now,voidedBy:auth.user.uid,voidedByEmail:auth.user.email,reason})},currentDocument:{exists:false}});
 const response=await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({writes})});
 if(response.status===409||response.status===412)return json({success:false,error:'This payment changed while you were reviewing it. Refresh the list and try again.'},409);
 if(!response.ok)throw new Error('Could not void payment: '+(await response.text()).slice(0,300));
 const links=await firestoreListAll(env,auth.accessToken,'telegramLinks'),link=links.find(d=>String(parseFields(d.fields||{}).studentId||'')===studentId);
 if(link){try{await telegramSend(env,link.name.split('/').pop(),'⚠️ Your academy payment for '+String(item.billingPeriod||'the selected month')+' was reversed by the academy. Please contact the office if you believe this is an error.')}catch(e){console.error('Payment reversal Telegram notification failed',String(e?.message||e).slice(0,140))}}
 return json({success:true,message:'Payment voided. The record and audit history were retained.',submissionId,status:'VOIDED',voidedAt:now,reason});
}

async function handleAdminPaymentEvidence(env, auth, submissionId) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can access payment evidence'},403);
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return json({success:false,error:'Invalid submission ID'},400);
  const doc = await firestoreGet(env,auth.accessToken,'paymentSubmissions/'+submissionId);
  if (!doc) return json({success:false,error:'Payment submission not found'},404);
  const item = parseFields(doc.fields || {});
  const key = String(item.storageKey || '');
  if (!key.startsWith('payment-evidence/')) return json({success:false,error:'Evidence storage reference is invalid'},404);
  const allowed = ['image/jpeg','image/png','image/webp','application/pdf'];
  const contentType = String(item.contentType || 'application/octet-stream').split(';')[0];
  if (!allowed.includes(contentType)) return json({success:false,error:'Unsupported evidence type'},415);
  const object = await env.PAYMENT_EVIDENCE.get(key);
  if (!object) return json({success:false,error:'Payment evidence file not found'},404);
  return new Response(object.body,{status:200,headers:{
    'Content-Type':contentType,
    'Content-Disposition':'attachment; filename="payment-evidence-'+submissionId+'"',
    'Cache-Control':'private, no-store, max-age=0',
    'X-Content-Type-Options':'nosniff'
  }});
}

async function decidePaymentSubmission(request, env, auth, submissionId) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can decide payment submissions'},403);
  let body; try { body=await request.json(); } catch { return json({success:false,error:'Invalid JSON'},400); }
  const decision=String(body.decision || body.action || '').toUpperCase();
  if (!['APPROVE','REJECT'].includes(decision)) return json({success:false,error:'decision must be APPROVE or REJECT'},400);
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return json({success:false,error:'Invalid payment submission ID'},400);
  const path='paymentSubmissions/'+submissionId;
  const doc=await firestoreGet(env,auth.accessToken,path);
  if (!doc) return json({success:false,error:'Submission not found'},404);
  const item=parseFields(doc.fields || {});
  if (item.status!=='PENDING') return json({success:false,error:'Submission has already been reviewed',status:item.status},409);
  const now=new Date().toISOString();
  const updates={status:decision==='APPROVE'?'VERIFIED':'REJECTED',reviewedAt:now,reviewedBy:auth.user.uid,reviewNote:String(body.note || body.reason || body.rejectionReason || '').slice(0,300)};
  const writes=[{update:{name:firestoreDocumentName(env,path),fields:firestoreFields(updates)},updateMask:{fieldPaths:Object.keys(updates)},currentDocument:{updateTime:doc.updateTime}}];
  const periodYear=Number(item.billingYear),periodMonth=Number(item.billingMonth),beneficiary=String(item.studentId||'');
  if(/^\d{5}$/.test(beneficiary)&&Number.isInteger(periodYear)&&Number.isInteger(periodMonth)&&periodMonth>=1&&periodMonth<=13){
    const lockPath='paymentPeriodLocks/'+beneficiary+'_'+periodYear+'_'+periodMonth;
    const lockDoc=await firestoreGet(env,auth.accessToken,lockPath);
    if(lockDoc){const lock=parseFields(lockDoc.fields||{});if(String(lock.submissionId||'')===submissionId){const lockUpdates={status:updates.status,updatedAt:now};writes.push({update:{name:firestoreDocumentName(env,lockPath),fields:firestoreFields(lockUpdates)},updateMask:{fieldPaths:Object.keys(lockUpdates)},currentDocument:{updateTime:lockDoc.updateTime}});}}
    else {const lockData={studentId:beneficiary,billingYear:periodYear,billingMonth:periodMonth,submissionId,status:updates.status,updatedAt:now};writes.push({update:{name:firestoreDocumentName(env,lockPath),fields:firestoreFields(lockData)},currentDocument:{exists:false}});}
  }
  const response=await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({writes})});
  if (!response.ok) {
    const errorText=await response.text();
    if (response.status===409 || response.status===412) return json({success:false,error:'This payment was updated by another administrator. Refresh the queue and try again.'},409);
    throw new Error('Firestore payment decision failed ('+response.status+'): '+errorText.slice(0,500));
  }
  const links=await firestoreListAll(env,auth.accessToken,'telegramLinks');const studentLink=links.find(x=>String(parseFields(x.fields||{}).studentId||'')===String(item.studentId||''));if(studentLink){ const chatId=studentLink.name.split('/').pop(); try{  const pref=await firestoreGet(env,auth.accessToken,'telegramPreferences/'+String(chatId));  const lang=String(parseFields(pref?.fields||{}).language||'en');  const approved=decision==='APPROVE';  const message=lang==='am'?(approved?'✅ የወርሃዊ ክፍያዎ ተረጋግጧል። ክፍያዎ በአካዳሚው ጸድቋል።':'❌ የክፍያ ደረሰኝዎ አልጸደቀም። እባክዎ የአካዳሚውን ቢሮ ያነጋግሩ ወይም የተስተካከለ ደረሰኝ ያስገቡ።'):lang==='om'?(approved?'✅ Kaffaltiin ji’aa keessan mirkanaa’eera. Kaffaltiin keessan academy’n raggaasifameera.':'❌ Ragaan kaffaltii keessan hin raggaasifamne. Maaloo waajjira academy qunnamaa ykn ragaa sirreeffame irra deebi’ii ergaa.'):(approved?'✅ Your academy fee payment has been APPROVED and verified.':'❌ Your academy fee payment was REJECTED. Please contact the academy office or submit a corrected receipt.');  await telegramSend(env,chatId,message); }catch(e){console.error('Payment notification failed',String(e?.message||e).slice(0,160))}}
  return json({success:true,message:decision==='APPROVE'?'Payment evidence marked verified':'Payment evidence rejected',submissionId,studentId:item.studentId || null,status:updates.status,reviewedAt:now,reviewedBy:auth.user.uid,reviewNote:updates.reviewNote});
}

// Login
async function handleLogin(request, env) {
  let body;

  try {
    body = await request.json();
  } catch {
    return json({
      success: false,
      error: "Invalid JSON request body"
    }, 400);
  }

  if (!body.email || !body.password) {
    return json({
      success: false,
      error: "Email and password required"
    }, 400);
  }

  const response = await fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" +
      encodeURIComponent(env.FIREBASE_WEB_API_KEY),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        email: body.email,
        password: body.password,
        returnSecureToken: true
      })
    }
  );

  const result = await response.json();

  if (!response.ok) {
    return json({
      success: false,
      error: "Login failed. Check credentials."
    }, 401);
  }

  return json({
    success: true,
    idToken: result.idToken,
    refreshToken: result.refreshToken,
    expiresIn: result.expiresIn,
    uid: result.localId,
    email: result.email
  });
}
// ETHIOPIAN CALENDAR SUPPORT
function getEthiopianDate() {
  const now = new Date();

  const formatter = new Intl.DateTimeFormat(
    "en-u-ca-ethiopic",
    {
      timeZone: "Africa/Addis_Ababa",
      year: "numeric",
      month: "numeric",
      day: "numeric"
    }
  );

  const parts = formatter.formatToParts(now);

  const values = {};

  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = part.value;
    }
  }

  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    calendar: "ETHIOPIAN",
    timeZone: "Africa/Addis_Ababa"
  };
}
function getFeePaymentPeriod(et=getEthiopianDate()) {
  if(et.day>=25)return et.month===13?{year:et.year+1,month:1}:{year:et.year,month:et.month+1};
  return {year:et.year,month:et.month};
}
async function getStudentMonthlyFeeStatus(env,token,studentId,requestedYear,requestedMonth,language='en') {
 const et=getEthiopianDate(),period=(requestedYear==null||requestedMonth==null)?getFeePaymentPeriod(et):{year:Number(requestedYear),month:Number(requestedMonth)},billingYear=Number(period.year),billingMonth=Number(period.month);
 if(!Number.isInteger(billingYear)||billingYear<2010||billingYear>3000||!Number.isInteger(billingMonth)||billingMonth<1||billingMonth>13)throw new Error('Invalid Ethiopian billing period');
 const sd=await firestoreGet(env,token,'feeSettings/current'),settings=sd?parseFields(sd.fields||{}):{},fee=Number(settings.currentMonthlyFeeETB??200),docs=await firestoreListAll(env,token,'paymentSubmissions');let paid=false,pending=false;
 for(const d of docs){const p=parseFields(d.fields||{});if(String(p.studentId)!==String(studentId)||Number(p.billingYear)!==billingYear||Number(p.billingMonth)!==billingMonth)continue;if(p.status==='VERIFIED')paid=true;if(p.status==='PENDING')pending=true;}
 const englishMonths=['Meskerem','Tikimt','Hidar','Tahsas','Tir','Yekatit','Megabit','Miazia','Ginbot','Sene','Hamle','Nehase','Pagume'];
 const localizedMonths={am:['መስከረም','ጥቅምት','ኅዳር','ታኅሣሥ','ጥር','የካቲት','መጋቢት','ሚያዝያ','ግንቦት','ሰኔ','ሐምሌ','ነሐሴ','ጳጉሜ'],om:['Fulbaana','Onkololeessa','Sadaasa','Muddee','Amajjii','Guraandhala','Bitootessa','Ebla','Caamsaa','Waxabajjii','Adooleessa','Hagayya','Pagume']};
 const messages={
 en:{title:'MONTHLY FEE',status:'Status',paid:'PAID',thanks:'Thank you for keeping your training up to date!',pending:'UNDER REVIEW',pendingBody:'We have received your payment details. The academy team will confirm them soon.',unpaid:'UNPAID',amount:'Amount due',schedule:'Pay between Ethiopian day 25 and day 5.'},
 am:{title:'ወርሃዊ ክፍያ',status:'ሁኔታ',paid:'ተከፍሏል',thanks:'ስልጠናዎን በወቅቱ ስለተከታተሉ እናመሰግናለን!',pending:'በግምገማ ላይ',pendingBody:'የክፍያ መረጃዎን ተቀብለናል። የአካዳሚው ቡድን በቅርቡ ያረጋግጣል።',unpaid:'አልተከፈለም',amount:'የሚከፈለው መጠን',schedule:'ከኢትዮጵያ ወሩ 25ኛ ቀን እስከ 5ኛ ቀን ይክፈሉ።'},
 om:{title:'KAFFALTII WAAJJII',status:'Haala',paid:'Kaffalameera',thanks:'Leenjii keessan yeroo isaa eeggatee hordofuu keessaniif galatoomaa!',pending:'Mirkaneessa irra jira',pendingBody:'Ragaan kaffaltii keessan nu qaqqabeera. Gareen academy yeroo dhihootti ni mirkaneessa.',unpaid:'Hin kaffalamne',amount:'Hanga kaffalamuu qabu',schedule:'Guyyaa Itoophiyaa 25 irraa hanga 5tti kaffalaa.'}
 };
 const lang=['en','am','om'].includes(String(language).toLowerCase())?String(language).toLowerCase():'en',t=messages[lang],month=(localizedMonths[lang]||englishMonths)[billingMonth-1]||'Current month',state=paid?'PAID':pending?'PENDING':'UNPAID';let message;
 if(paid)message='🥋 '+t.title+'\n📅 '+month+' '+billingYear+'\n🟢 '+t.status+': '+t.paid+'\n'+t.thanks;
 else if(pending)message='🥋 '+t.title+'\n📅 '+month+' '+billingYear+'\n🟠 '+t.status+': '+t.pending+'\n'+t.pendingBody;
 else message='🥋 '+t.title+'\n📅 '+month+' '+billingYear+'\n🔴 '+t.status+': '+t.unpaid+'\n💰 '+t.amount+': '+fee+' ETB\n🗓️ '+t.schedule;
 return {state,fee,message,year:billingYear,month:billingMonth};
}
async function firestoreListAll(env, token, collection) {
  const all=[];let pageToken='';
  for(let page=0;page<20;page++){const u=new URL(firestoreBase(env)+'/'+collection);u.searchParams.set('pageSize','1000');if(pageToken)u.searchParams.set('pageToken',pageToken);const r=await fetch(u,{headers:{Authorization:'Bearer '+token}});if(!r.ok)throw new Error('Could not list '+collection);const d=await r.json();all.push(...(d.documents||[]));pageToken=d.nextPageToken||'';if(!pageToken)break;}
  return all;
}
async function processFeeReminders(env) {
 const et=getEthiopianDate();if(et.day<25&&et.day>5)return {sent:0,reason:'outside_payment_window',day:et.day};
 const period=getFeePaymentPeriod(et),dateKey=String(et.year)+'-'+String(et.month).padStart(2,'0')+'-'+String(et.day).padStart(2,'0'),token=await getGoogleAccessToken(env),links=await firestoreListAll(env,token,'telegramLinks');let sent=0;
 for(const doc of links){const link=parseFields(doc.fields||{});if(!link.studentId)continue;const chat=doc.name.split('/').pop(),studentDoc=await firestoreGet(env,token,'students/'+link.studentId);if(!studentDoc)continue;const student=studentFromDocument(studentDoc);if(String(student.status).toUpperCase()!=='ACTIVE')continue;
 const fee=await getStudentMonthlyFeeStatus(env,token,link.studentId,period.year,period.month);if(fee.state!=='UNPAID')continue;
 const stateId=String(link.studentId)+'_'+period.year+'_'+period.month,old=await firestoreGet(env,token,'feeReminderState/'+stateId),state=old?parseFields(old.fields||{}):{};if(String(state.lastReminderDateKey||'')===dateKey)continue;
 const names=['Meskerem','Tikimt','Hidar','Tahsas','Tir','Yekatit','Megabit','Miazia','Ginbot','Sene','Hamle','Nehase','Pagume'],monthName=names[period.month-1]||('Month '+period.month);
 await telegramApi(env,'sendMessage',{chat_id:chat,text:'🥋 BIRUK TAEKWONDO ACADEMY\n\n💳 MONTHLY FEE REMINDER\nDear '+String(student.name||'Student')+', your monthly academy fee for '+monthName+' '+period.year+' is still unpaid.\n\nAmount due: '+String(fee.fee)+' ETB.\nPayment is open from Ethiopian day 25 through day 5. Please submit your receipt through the Student Portal. Payment is marked PAID only after staff verification.',reply_markup:{inline_keyboard:[[{text:'💳 View Fee Status & Payment',web_app:{url:'https://biruk-taekwondo-api.biruktesfa8181.workers.dev/portal'}}],[{text:'🔔 My Notifications',callback_data:'M_NOTICES'}]]}});
 const data={studentId:String(link.studentId),billingYear:period.year,billingMonth:period.month,lastReminderDay:et.day,lastReminderDateKey:dateKey,lastReminderAt:new Date().toISOString()};
 if(old){const u=new URL(firestoreBase(env)+'/feeReminderState/'+stateId);for(const k of Object.keys(data))u.searchParams.append('updateMask.fieldPaths',k);const rr=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(data)})});if(!rr.ok)throw new Error('Reminder state update failed');}else await firestoreCreate(env,token,'feeReminderState',stateId,data);sent++;
 }return {sent,year:period.year,month:period.month,ethiopianYear:et.year,ethiopianMonth:et.month,day:et.day};
}
function studentAgeFromDob(value) {
  const m = String(value || '').match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
  if (!m) return null;
  const today = new Date(new Date().toLocaleString('en-US',{timeZone:'Africa/Addis_Ababa'}));
  let age = today.getFullYear() - Number(m[1]);
  const birthdayPassed = (today.getMonth()+1 > Number(m[2])) || ((today.getMonth()+1 === Number(m[2])) && today.getDate() >= Number(m[3]));
  if (!birthdayPassed) age--;
  return age >= 0 && age <= 120 ? age : null;
}
function summarizeAcademyStudents(students) {
  const belts = ['WHITE','YELLOW','GREEN','BLUE','RED','BLACK'];
  const beltCounts = Object.fromEntries(belts.map(b => [b,0]));
  beltCounts.OTHER = 0;
  const genderCounts = {MALE:0,FEMALE:0,OTHER:0,UNSPECIFIED:0};
  const statusCounts = {ACTIVE:0,INACTIVE:0};
  for (const student of students) {
    const gender = normalizeGender(student.gender || student.sex);
    const genderKey = Object.prototype.hasOwnProperty.call(genderCounts,gender) ? gender : 'UNSPECIFIED';
    genderCounts[genderKey]++;
    const belt = String(student.currentBelt || 'WHITE').trim().toUpperCase();
    const beltKey = Object.prototype.hasOwnProperty.call(beltCounts,belt) ? belt : 'OTHER';
    beltCounts[beltKey]++;
    const status = String(student.status || 'ACTIVE').trim().toUpperCase();
    if (Object.prototype.hasOwnProperty.call(statusCounts,status)) statusCounts[status]++;
  }
  return {
    totalStudents: students.length,
    genderCounts,
    sexCounts: {...genderCounts},
    statusCounts,
    beltCounts
  };
}
async function getStudentBeltPromotionHistory(env,auth,studentId) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can view belt promotion history'},403);
  const studentDoc = await firestoreGet(env,auth.accessToken,'students/'+encodeURIComponent(studentId));
  if (!studentDoc) return json({success:false,error:'Student not found'},404);
  const docs = await firestoreListAll(env,auth.accessToken,'beltPromotions');
  const records = docs.map(doc => {const x=parseFields(doc.fields||{});return {...x,id:doc.name.split('/').pop()};})
    .filter(x=>String(x.studentId||'')===String(studentId))
    .sort((a,b)=>String(b.promotedAt||'').localeCompare(String(a.promotedAt||'')))
    .slice(0,100)
    .map(x=>({id:x.id,studentId:String(x.studentId||studentId),studentName:String(x.studentName||''),previousBelt:String(x.previousBelt||''),newBelt:String(x.newBelt||''),promotedAt:String(x.promotedAt||''),promotedBy:String(x.promotedBy||'')}));
  return json({success:true,studentId,records});
}
async function getAdminStudentStats(env, auth) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can view academy analytics'},403);
  const docs = await firestoreListAll(env,auth.accessToken,'students');
  const students = docs.map(studentFromDocument);
  return json({success:true,...summarizeAcademyStudents(students),generatedAt:new Date().toISOString()});
}
function validateNotificationTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) throw new Error('target must be an object');
  const type = String(target.type || 'ALL').toUpperCase();
  if (!['ALL','STUDENT','GROUP'].includes(type)) throw new Error('target.type must be ALL, STUDENT, or GROUP');
  const out = {type,status:'ACTIVE'};
  if (type === 'STUDENT') {
    out.studentId = String(target.studentId || '').trim();
    if (!/^\\d{5}$/.test(out.studentId)) throw new Error('A valid five-digit studentId is required for a personal notification');
  }
  if (type === 'GROUP') {
    if (target.gender) {
      out.gender = normalizeGender(target.gender);
      if (!['MALE','FEMALE','OTHER'].includes(out.gender)) throw new Error('gender must be MALE, FEMALE, or OTHER');
    }
    if (target.belt) {
      out.belt = String(target.belt).trim().toUpperCase();
      if (!['WHITE','YELLOW','GREEN','BLUE','RED','BLACK'].includes(out.belt)) throw new Error('Invalid belt filter');
    }
    if (target.minAge !== undefined && target.minAge !== null && target.minAge !== '') out.minAge = Number(target.minAge);
    if (target.maxAge !== undefined && target.maxAge !== null && target.maxAge !== '') out.maxAge = Number(target.maxAge);
    if (out.minAge !== undefined && (!Number.isInteger(out.minAge) || out.minAge < 3 || out.minAge > 100)) throw new Error('minAge must be between 3 and 100');
    if (out.maxAge !== undefined && (!Number.isInteger(out.maxAge) || out.maxAge < 3 || out.maxAge > 100)) throw new Error('maxAge must be between 3 and 100');
    if (out.minAge !== undefined && out.maxAge !== undefined && out.minAge > out.maxAge) throw new Error('minAge cannot exceed maxAge');
  }
  return out;
}
async function createNotificationJob(env, auth, target, message, source) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can send academy notifications'},403);
  const text = String(message || '').trim();
  if (text.length < 1 || text.length > 3500) return json({success:false,error:'Notification message must contain 1-3500 characters'},400);
  let normalized;
  try { normalized = validateNotificationTarget(target); } catch(e) { return json({success:false,error:e.message},400); }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await firestoreCreate(env,auth.accessToken,'notificationJobs',id,{message:text,targetJson:JSON.stringify(normalized),status:'PENDING',cursor:0,sentCount:0,failedCount:0,createdAt:now,createdBy:auth.user.uid,createdByEmail:auth.user.email || '',source:source || 'ADMIN_API'});
  return json({success:true,message:'Notification queued for Telegram delivery to matching linked students',jobId:id,status:'PENDING',target:normalized});
}
async function getNotificationRecipients(env, token, target) {
 const [linkDocs,studentDocs]=await Promise.all([firestoreListAll(env,token,'telegramLinks'),firestoreListAll(env,token,'students')]),chatByStudent=new Map();for(const d of linkDocs){const l=parseFields(d.fields||{}),id=String(l.studentId||'');if(id&&!chatByStudent.has(id))chatByStudent.set(id,d.name.split('/').pop());}
 const recipients=[];for(const d of studentDocs){const s=studentFromDocument(d),id=String(s.studentId||'');if(!id)continue;const status=String(s.status||'ACTIVE').trim().toUpperCase();if(target.status&&status!==target.status)continue;if(target.type==='STUDENT'&&id!==target.studentId)continue;if(target.gender&&normalizeGender(s.gender)!==target.gender)continue;if(target.belt&&String(s.currentBelt||'WHITE').trim().toUpperCase()!==target.belt)continue;if(target.minAge!==undefined||target.maxAge!==undefined){const age=studentAgeFromDob(s.dateOfBirth);if(age===null||(target.minAge!==undefined&&age<target.minAge)||(target.maxAge!==undefined&&age>target.maxAge))continue;}recipients.push({chatId:chatByStudent.get(id)||'',studentId:id,name:String(s.name||'')});}return recipients;
}

async function patchNotificationJob(env, token, id, doc, values) {
  const u = new URL(firestoreBase(env)+'/notificationJobs/'+encodeURIComponent(id));
  for (const k of Object.keys(values)) u.searchParams.append('updateMask.fieldPaths',k);
  u.searchParams.set('currentDocument.updateTime',doc.updateTime);
  const r = await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(values)})});
  if (!r.ok) throw new Error('Could not update notification job state');
}
async function processNotificationQueue(env) {
 const token=await getGoogleAccessToken(env),jobs=await firestoreListAll(env,token,'notificationJobs');for(const doc of jobs){const job=parseFields(doc.fields||{});if(!['PENDING','PROCESSING'].includes(String(job.status||''))||Number(job.lockUntil||0)>Date.now())continue;const id=doc.name.split('/').pop();let target;try{target=JSON.parse(job.targetJson||'{}')}catch{target={type:'ALL',status:'ACTIVE'}}try{await patchNotificationJob(env,token,id,doc,{status:'PROCESSING',lockUntil:Date.now()+4*60*1000})}catch{continue;}
 const recipients=await getNotificationRecipients(env,token,target),start=Math.max(0,Number(job.cursor||0)),batch=recipients.slice(start,start+35);let sent=Number(job.sentCount||0),failed=Number(job.failedCount||0),telegramSent=Number(job.telegramSentCount||0),telegramFailed=Number(job.telegramFailedCount||0);
 for(const r of batch){const nid=id+'_'+r.studentId;try{const existing=await firestoreGet(env,token,'studentNotifications/'+nid);if(!existing)await firestoreCreate(env,token,'studentNotifications',nid,{studentId:r.studentId,title:'Academy Update',message:String(job.message||''),kind:String(job.source||'ACADEMY'),createdAt:new Date().toISOString(),isRead:false,sourceJobId:id});sent++;}catch(e){failed++;console.error('In-app notification save failed',{jobId:id,studentId:r.studentId,error:String(e?.message||e).slice(0,160)});}if(r.chatId){try{await telegramSend(env,r.chatId,'🥋 Biruk Taekwondo Academy\n\n'+String(job.message||''));telegramSent++;}catch(e){telegramFailed++;console.error('Telegram notification delivery failed',{jobId:id,studentId:r.studentId,error:String(e?.message||e).slice(0,160)});}}}
 const next=start+batch.length,done=next>=recipients.length,latest=await firestoreGet(env,token,'notificationJobs/'+id);if(latest)await patchNotificationJob(env,token,id,latest,{cursor:next,sentCount:sent,failedCount:failed,telegramSentCount:telegramSent,telegramFailedCount:telegramFailed,totalTargets:recipients.length,status:done?'COMPLETED':'PROCESSING',lockUntil:0,updatedAt:new Date().toISOString(),...(done?{completedAt:new Date().toISOString()}: {})});if(!done)return {jobId:id,processed:batch.length,remaining:recipients.length-next};console.log('Academy notification job completed',{jobId:id,inAppSent:sent,inAppFailed:failed,telegramSent,telegramFailed,total:recipients.length});}return {processed:0};
}

async function handleAdminPaymentAccounts(request, env, auth) {
  if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can manage payment accounts'},403);
  if (request.method === 'GET') {
    const docs = await firestoreListAll(env,auth.accessToken,'paymentAccounts');
    const accounts = docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields || {})})).filter(a=>a.active===true);
    return json({success:true,accounts});
  }
  let body; try { body=await request.json(); } catch { return json({success:false,error:'Invalid JSON'},400); }
  if (!Array.isArray(body.accounts) || body.accounts.length > 10) return json({success:false,error:'accounts must be an array with no more than 10 entries'},400);
  const normalized=[];
  for (const a of body.accounts) {
    const bankName=String(a.bankName || '').trim().slice(0,80);
    const accountNumber=String(a.accountNumber || '').trim().replace(/\\s+/g,'');
    const accountName=String(a.accountName || '').trim().slice(0,120);
    if (bankName.length<2 || accountNumber.length<4 || accountNumber.length>40 || accountName.length<2) return json({success:false,error:'Each bank account requires bankName, accountNumber, and accountName'},400);
    normalized.push({id:String(a.id || crypto.randomUUID()),bankName,accountNumber,accountName,active:true});
  }
  const existing=await firestoreListAll(env,auth.accessToken,'paymentAccounts');
  const keep=new Set(normalized.map(a=>a.id));
  const now=new Date().toISOString();
  for (const d of existing) {
    const id=d.name.split('/').pop();
    if (!keep.has(id)) {
      const u=new URL(firestoreBase(env)+'/paymentAccounts/'+encodeURIComponent(id));
      for (const k of ['active','updatedAt','updatedBy']) u.searchParams.append('updateMask.fieldPaths',k);
      const rr=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields({active:false,updatedAt:now,updatedBy:auth.user.uid})})});
      if (!rr.ok) throw new Error('Could not deactivate old payment account');
    }
  }
  for (const a of normalized) {
    const old=existing.find(d=>d.name.endsWith('/'+a.id));
    const data={bankName:a.bankName,accountNumber:a.accountNumber,accountName:a.accountName,active:true,updatedAt:now,updatedBy:auth.user.uid};
    if (old) {
      const u=new URL(firestoreBase(env)+'/paymentAccounts/'+encodeURIComponent(a.id));
      for (const k of Object.keys(data)) u.searchParams.append('updateMask.fieldPaths',k);
      const rr=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(data)})});
      if (!rr.ok) throw new Error('Could not update payment account');
    } else await firestoreCreate(env,auth.accessToken,'paymentAccounts',a.id,data);
  }
  return json({success:true,message:'Payment accounts saved',accounts:normalized.map(({id,bankName,accountNumber,accountName})=>({id,bankName,accountNumber,accountName}))});
}
async function handleStudentStatsTelegram(env, token, chatId) {
  const docs = await firestoreListAll(env,token,'students');
  const stats = summarizeAcademyStudents(docs.map(studentFromDocument));
  const beltLines = Object.entries(stats.beltCounts).filter(([name,count]) => count > 0).map(([name,count]) => name + ': ' + count);
  const message = '📊 Academy Student Statistics\n' +
    'Total students: ' + stats.totalStudents + '\n' +
    'Active: ' + stats.statusCounts.ACTIVE + ' · Inactive: ' + stats.statusCounts.INACTIVE + '\n\n' +
    '👥 Sex\nMale: ' + stats.genderCounts.MALE + '\nFemale: ' + stats.genderCounts.FEMALE +
    '\nOther: ' + stats.genderCounts.OTHER + '\nUnspecified: ' + stats.genderCounts.UNSPECIFIED +
    '\n\n🥋 Belt rank\n' + (beltLines.join('\n') || 'No student records');
  await telegramSend(env,chatId,message);
}


// Import existing academy members with their current belt and status.
const VALID_BELTS = ["WHITE", "YELLOW", "GREEN", "BLUE", "RED", "BLACK"];
function validateImportedStudent(row) {
  const student = validateStudentInput(row);
  const currentBelt = String(row.currentBelt || "WHITE").trim().toUpperCase();
  const status = String(row.status || "ACTIVE").trim().toUpperCase();
  if (!VALID_BELTS.includes(currentBelt)) throw new Error("Belt must be WHITE, YELLOW, GREEN, BLUE, RED, or BLACK");
  if (!["ACTIVE", "INACTIVE"].includes(status)) throw new Error("Status must be ACTIVE or INACTIVE");
  return { student, currentBelt, status };
}
async function handleImportExistingStudent(request, env, auth) {
  if (auth.role !== "ADMIN") return json({success:false,error:"Only administrators can import existing students"},403);
  let body; try { body = await request.json(); } catch { return json({success:false,error:"Invalid JSON request body"},400); }
  try {
    const item = validateImportedStudent(body);
    const result = await registerStudent(env,auth.accessToken,auth.user,item.student,{currentBelt:item.currentBelt,status:item.status});
    return json({success:true,message:"Existing student imported",studentId:result.studentId,student:result.student},201);
  } catch (e) { return json({success:false,error:e.message || "Could not import student"},400); }
}
async function handleBulkImportExistingStudents(request, env, auth) {
  if (auth.role !== "ADMIN") return json({success:false,error:"Only administrators can bulk import students"},403);
  let body; try { body = await request.json(); } catch { return json({success:false,error:"Invalid JSON request body"},400); }
  if (!Array.isArray(body?.students) || body.students.length < 1 || body.students.length > 25) return json({success:false,error:"Upload 1 to 25 student records per batch"},400);
  const existingDocs = await firestoreListAll(env,auth.accessToken,"students");
  const known = new Set(existingDocs.map(d=>{const s=studentFromDocument(d);return String(s.name||"").trim().toLowerCase()+"|"+String(s.phone||"").replace(/\D/g,"")}));
  const seen = new Set(); const imported=[]; const rejected=[];
  for (let i=0;i<body.students.length;i++) {
    try {
      const item=validateImportedStudent(body.students[i]);
      const key=item.student.name.trim().toLowerCase()+"|"+item.student.phone.replace(/\D/g,"");
      if (known.has(key)||seen.has(key)) throw new Error("A student with the same name and phone already exists");
      seen.add(key);
      const result=await registerStudent(env,auth.accessToken,auth.user,item.student,{currentBelt:item.currentBelt,status:item.status});
      imported.push({row:i+1,studentId:result.studentId,name:item.student.name,currentBelt:item.currentBelt,status:item.status});
      known.add(key);
    } catch(e) { rejected.push({row:i+1,name:String(body.students[i]?.name||""),error:e.message||"Invalid student record"}); }
  }
  return json({success:rejected.length===0,message:imported.length+" students imported; "+rejected.length+" rows need correction",importedCount:imported.length,rejectedCount:rejected.length,imported,rejected},imported.length?200:400);
}

// Main API

async function applyAuthRateLimit(env, bindingName, key, limitMessage) {
 const limiter=env[bindingName];
 if(!limiter||typeof limiter.limit!=="function")return json({success:false,error:"Authentication protection is temporarily unavailable. Please try again shortly."},503);
 try {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(String(key)));
  const hashedKey=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  const result=await limiter.limit({key:hashedKey});
  if(!result.success)return json({success:false,error:limitMessage},429);
  return null;
 } catch(error) {
  console.error("Authentication rate-limit check failed",String(error?.message||error));
  return json({success:false,error:"Authentication protection is temporarily unavailable. Please try again shortly."},503);
 }
}
async function applyAuthIpLimit(env,request) {
 const ip=request.headers.get("CF-Connecting-IP")||"unknown";
 return await applyAuthRateLimit(env,"AUTH_IP_LIMITER","auth-ip:"+ip,"Too many authentication attempts from this network. Please wait one minute and try again.");
}

export default {
  async scheduled(controller, env, ctx) {
    if (controller.cron === '0 6 * * *') ctx.waitUntil(processFeeReminders(env).catch(e=>console.error('Fee reminder schedule failed',String(e?.message||e))));
    if (controller.cron === '* * * * *') ctx.waitUntil(processNotificationQueue(env).catch(e=>console.error('Notification queue failed',String(e?.message||e))));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // Browser preflight: allow PATCH as well as GET and POST.
    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    try {
      if (path === "/calendar/ethiopian" && method === "GET") {
  return json({
    success: true,
    ethiopianDate: getEthiopianDate()
  });
}
      if (path === "/" && method === "GET") {
        return json({
          success: true,
          service: "Biruk Taekwondo Academy API",
          version: VERSION,
          status: "running"
        });
      }

      if (path === "/health" && method === "GET") {
        return json({
          success: true,
          service: "Biruk Taekwondo Academy API",
          version: VERSION,
          firebaseConfigured: !!env.FIREBASE_PROJECT_ID,
          serviceAccountConfigured: !!env.FIREBASE_SERVICE_ACCOUNT_JSON,
          firebaseApiKeyConfigured: !!env.FIREBASE_WEB_API_KEY
        });
      }


      if ((path === '/student-applications' || path === '/student/applications') && method === 'POST') return await handleStudentApplication(request,env);
      if (path === '/student/auth/login' && method === 'POST') {
 let body={};try{body=await request.clone().json()}catch{}
 const ipLimited=await applyAuthIpLimit(env,request);if(ipLimited)return ipLimited;
 const limited=await applyAuthRateLimit(env,"STUDENT_AUTH_LIMITER","login:"+String(body.studentId||"unknown").trim(),"Too many login attempts for this student ID. Please wait one minute and try again.");
 if(limited)return limited;
 return await handleStudentLogin(request,env);
}
      if (path === '/student/profile' && method === 'PATCH') return await handleStudentSelfUpdate(request,env);
      if (path === '/student/settings/pin' && method === 'POST') return await handleStudentPinChange(request,env);
      if (path === '/student/auth/telegram' && method === 'POST') return await handleStudentTelegramLogin(request,env);
      if (path === '/student/auth/register' && method === 'POST') {
 let body={};try{body=await request.clone().json()}catch{}
 const ipLimited=await applyAuthIpLimit(env,request);if(ipLimited)return ipLimited;
 const limited=await applyAuthRateLimit(env,"STUDENT_AUTH_LIMITER","register:"+String(body.studentId||"unknown").trim(),"Too many PIN registration attempts. Please wait one minute and try again.");
 if(limited)return limited;
 return await handleStudentPinRegister(request,env);
}
      if (path === '/portal' && method === 'GET') return handleStudentPortal();
      if (path === '/student/auth/activate' && method === 'POST') {
 let body={};try{body=await request.clone().json()}catch{}
 const ipLimited=await applyAuthIpLimit(env,request);if(ipLimited)return ipLimited;
 const limited=await applyAuthRateLimit(env,"STUDENT_AUTH_LIMITER","activate:"+String(body.studentId||"unknown").trim(),"Too many activation attempts. Please wait one minute and try again.");
 if(limited)return limited;
 return await handleStudentActivate(request,env);
}
      const androidStudentExamStart=path.match(/^\/student\/exams\/([^/]+)\/start$/);if(androidStudentExamStart&&method==='POST')return await androidStudentExam(request,env,decodeURIComponent(androidStudentExamStart[1]),'','start');
      const androidStudentExamSave=path.match(/^\/student\/exams\/([^/]+)\/attempts\/([^/]+)\/answers$/);if(androidStudentExamSave&&method==='PUT')return await androidStudentExam(request,env,decodeURIComponent(androidStudentExamSave[1]),decodeURIComponent(androidStudentExamSave[2]),'save');
      const androidStudentExamSubmit=path.match(/^\/student\/exams\/([^/]+)\/attempts\/([^/]+)\/submit$/);if(androidStudentExamSubmit&&method==='POST')return await androidStudentExam(request,env,decodeURIComponent(androidStudentExamSubmit[1]),decodeURIComponent(androidStudentExamSubmit[2]),'submit');
      if(path==='/student/exams'&&method==='GET')return await getStudentAvailableExams(request,env);const studentExamParts=path.split('/').filter(Boolean);if(studentExamParts[0]==='student'&&studentExamParts[1]==='exams'&&studentExamParts.length===3&&method==='POST')return await submitStudentExam(request,env,decodeURIComponent(studentExamParts[2]));
      if (path === '/student/exam-results' && method === 'GET') { const session=await verifyStudentToken(request,env); return await getStudentExamResultsWithReleases(env,session); }

      // Authenticated student bank details (read-only).
      if (path === '/student/bank-settings' && method === 'GET') {
        const session = await verifyStudentToken(request,env);
        const token = await getGoogleAccessToken(env);
        const feeDoc = await firestoreGet(env,token,'feeSettings/current');
        const feeData = feeDoc ? parseFields(feeDoc.fields || {}) : {};
        const bankDocs = await firestoreListAll(env,token,'paymentAccounts');
        const accounts = bankDocs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields || {})})).filter(x=>x.active===true);
        const first = accounts[0] || {};
        const currentFee = Number(feeData.currentMonthlyFeeETB ?? feeData.currentMonthlyFee ?? feeData.currentFee ?? 200);
        return json({success:true,currentMonthlyFee:currentFee,currentFee,currency:String(feeData.currency || 'ETB'),bankName:String(first.bankName || ''),bankAccountNumber:String(first.accountNumber || first.bankAccountNumber || ''),bankAccountHolder:String(first.accountName || first.bankAccountHolder || ''),accounts});
      }
      // Secure, masked beneficiary lookup. Never return phone, email or private student fields.
      if ((path === '/student/payment-recipient' || path === '/student/beneficiary-lookup') && method === 'GET') {
        const session = await verifyStudentToken(request,env);
        const targetId = String(url.searchParams.get('studentId') || url.searchParams.get('id') || '').trim();
        if (!/^\d{5}$/.test(targetId)) return json({success:false,error:'Enter a valid five-digit student ID.'},400);
        const token = await getGoogleAccessToken(env);
        const doc = await firestoreGet(env,token,'students/'+targetId);
        if (!doc) return json({success:false,error:'No student found with ID '+targetId+'.'},404);
        const student = studentFromDocument(doc);
        const active = String(student.status || 'ACTIVE').toUpperCase() === 'ACTIVE';
        const et = getEthiopianDate();
        const month = Number(url.searchParams.get('ethiopianMonth') || et.month);
        const year = Number(url.searchParams.get('ethiopianYear') || et.year);
        if (!Number.isInteger(month) || month < 1 || month > 13 || !Number.isInteger(year) || year < 2010 || year > 3000) return json({success:false,error:'Invalid Ethiopian billing period.'},400);
        const fee = await getStudentMonthlyFeeStatus(env,token,targetId,year,month);
        const periodNames=['Meskerem','Tikimt','Hidar','Tahsas','Tir','Yekatit','Megabit','Miazia','Ginbot','Sene','Hamle','Nehase','Pagume'];
        const period=(periodNames[month-1] || 'Month')+' '+year+' E.C.';
        const billingStatus=fee.state === 'PAID' ? 'PAID' : fee.state === 'PENDING' ? 'PENDING' : 'UNPAID';
        const fullName=String(student.name || student.fullName || student.full_name || targetId);
        const belt=String(student.currentBelt || student.belt || 'WHITE');
        const reason=!active?'This student is inactive and cannot receive fee payments.':billingStatus==='PAID'?fullName+' has already PAID for '+period+'.':billingStatus==='PENDING'?fullName+' already has a PENDING payment receipt for '+period+'.':'';
        const recipient={studentId:targetId,fullName,belt,status:active?'active':'inactive',isActive:active,currentBillingPeriod:period,ethiopianMonth:month,ethiopianYear:year,monthlyFee:fee.fee,currency:'ETB',billingStatus,eligibleForPayment:active && billingStatus==='UNPAID',lockReason:reason};
        if (!active) return json({success:false,code:'INACTIVE_STUDENT',error:reason,recipient},422);
        return json({success:true,recipient,beneficiary:recipient});
      }

      if (path === '/student/me' && method === 'GET') return await handleStudentMe(request,env);
      if (path === '/student/notifications' && method === 'GET') return await handleStudentNotifications(request,env);

      if (path === '/student/notifications/read-all' && method === 'POST') {
        const session=await verifyStudentToken(request,env),token=await getGoogleAccessToken(env),docs=await firestoreListAll(env,token,'studentNotifications');let updated=0;
        for(const d of docs){const n=parseFields(d.fields||{});if(String(n.studentId||'')!==session.studentId||n.isRead===true)continue;const id=d.name.split('/').pop(),u=new URL(firestoreBase(env)+'/studentNotifications/'+encodeURIComponent(id));u.searchParams.append('updateMask.fieldPaths','isRead');u.searchParams.append('updateMask.fieldPaths','readAt');const rr=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields({isRead:true,readAt:new Date().toISOString()})})});if(!rr.ok)throw new Error('Could not update notification read status');updated++;}
        return json({success:true,updatedCount:updated});
      }
      const notificationReadMatch=path.match(/^\/student\/notifications\/([^/]+)\/read$/);
      if(notificationReadMatch&&method==='POST'){
        const session=await verifyStudentToken(request,env),token=await getGoogleAccessToken(env),id=decodeURIComponent(notificationReadMatch[1]),doc=await firestoreGet(env,token,'studentNotifications/'+id);
        if(!doc)return json({success:false,error:'Notification not found'},404);const n=parseFields(doc.fields||{});if(String(n.studentId||'')!==session.studentId)return json({success:false,error:'Notification not found'},404);
        const u=new URL(firestoreBase(env)+'/studentNotifications/'+encodeURIComponent(id));u.searchParams.append('updateMask.fieldPaths','isRead');u.searchParams.append('updateMask.fieldPaths','readAt');const rr=await fetch(u,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields({isRead:true,readAt:new Date().toISOString()})})});if(!rr.ok)throw new Error('Could not update notification read status');return json({success:true,message:'Notification marked as read'});
      }

      if(path==='/student/profile-image'&&(method==='GET'||method==='POST'))return await handleStudentProfileImage(request,env,method);
      if (path === '/student/payment-evidence' && method === 'POST') return await handleStudentPaymentUpload(request,env);
      if (path === '/telegram/diagnostics' && method === 'GET') {
        let diagnosticsAuth;
        try { diagnosticsAuth = await requireAuthorized(request,env); } catch (e) { return json({success:false,error:e.message || 'Unauthorized'},401); }
        if (diagnosticsAuth.role !== 'ADMIN') return json({success:false,error:'Only administrators can view Telegram diagnostics'},403);
        if (!env.TELEGRAM_BOT_TOKEN) return json({success:false,error:'Telegram is not configured'},503);
        const info = await telegramApi(env,'getWebhookInfo',{});
        let safeUrl = null;
        try { const u = new URL(info.url || ''); safeUrl = u.origin + u.pathname; } catch {}
        return json({success:true,webhook:{url:safeUrl,pendingUpdateCount:info.pending_update_count || 0,hasCustomCertificate:!!info.has_custom_certificate,lastErrorDate:info.last_error_date || null,lastErrorMessage:info.last_error_message || null,allowedUpdates:info.allowed_updates || []}});
      }


      if(path==='/telegram-admin/repair-webhook'&&method==='POST'){
 let auth;try{auth=await requireTelegramAdmin(request,env)}catch(e){return json({success:false,error:e.message||'Telegram administrator verification failed'},401)}
 if(auth.role!=='ADMIN')return json({success:false,error:'Only active administrators can reconnect the Telegram bot'},403);
 if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_WEBHOOK_SECRET)return json({success:false,error:'Telegram bot configuration is incomplete'},503);
 const webhookUrl=new URL('/telegram/webhook',request.url).toString();
 await telegramApi(env,'setWebhook',{url:webhookUrl,secret_token:env.TELEGRAM_WEBHOOK_SECRET,allowed_updates:['message','callback_query'],drop_pending_updates:false});
 const info=await telegramApi(env,'getWebhookInfo',{});
 let safeUrl=null;try{const u=new URL(info.url||'');safeUrl=u.origin+u.pathname}catch{}
 return json({success:true,message:'Telegram webhook reconnected successfully.',webhook:{url:safeUrl,pendingUpdateCount:info.pending_update_count||0,lastErrorDate:info.last_error_date||null,lastErrorMessage:info.last_error_message||null,allowedUpdates:info.allowed_updates||[]}});
}
if(path==='/telegram-admin/exams'&&method==='GET'){let auth;try{auth=await requireTelegramAdmin(request,env)}catch(e){return json({success:false,error:e.message},401)}return await listAcademyExams(env,auth)}if(path==='/telegram-admin/exams'&&method==='POST'){let auth;try{auth=await requireTelegramAdmin(request,env)}catch(e){return json({success:false,error:e.message},401)}return await createAcademyExam(request,env,auth)}const examAdminParts=path.split('/').filter(Boolean);if(examAdminParts[0]==='telegram-admin'&&examAdminParts[1]==='exams'&&examAdminParts.length===4&&examAdminParts[3]==='release'&&method==='POST'){let auth;try{auth=await requireTelegramAdmin(request,env)}catch(e){return json({success:false,error:e.message},401)}return await releaseAcademyExamResults(env,auth,decodeURIComponent(examAdminParts[2]))}
      if(path==='/admin-portal'&&method==='GET')return handleAdminPortal();
      if(path.startsWith('/telegram-admin/')){let auth;try{auth=await requireTelegramAdmin(request,env)}catch(e){return json({success:false,error:e.message||'Telegram administrator verification failed'},401)}if(path==='/telegram-admin/session'&&method==='GET')return json({success:true,admin:{email:auth.user.email,uid:auth.user.uid,role:auth.role}});if(path==='/telegram-admin/students'&&method==='GET'){const u=new URL(request.url);const forwarded=new Request(new URL('/students'+u.search,request.url),request);return await handleGetStudents(forwarded,env,auth);}const telegramStudentMatch=path.match(/^\/telegram-admin\/students\/([^/]+)$/);if(telegramStudentMatch&&method==='GET')return await handleGetStudent(env,auth,decodeURIComponent(telegramStudentMatch[1]));if(telegramStudentMatch&&method==='PATCH')return await handleUpdateStudent(request,env,auth,decodeURIComponent(telegramStudentMatch[1]));if(path==='/telegram-admin/fees/settings'&&method==='GET')return await handleGetFeeSettings(env,auth);if(path==='/telegram-admin/fees/settings'&&method==='PATCH')return await handleScheduleFeeChange(request,env,auth);if(path==='/telegram-admin/stats'&&method==='GET')return await getAdminStudentStats(env,auth);if(path==='/telegram-admin/applications'&&method==='GET')return await handleAdminApplications(env,auth);const parts=path.split('/').filter(Boolean);if(parts[1]==='applications'&&parts.length===4&&method==='POST'){const id=decodeURIComponent(parts[2]);if(parts[3]==='approve')return await approveStudentApplication(env,auth,id);if(parts[3]==='reject')return await rejectStudentApplication(request,env,auth,id)}if(path==='/telegram-admin/payments'&&method==='GET')return await handleAdminPaymentSubmissions(env,auth);if(parts[1]==='payments'&&parts.length===4&&parts[3]==='evidence'&&method==='GET')return await handleAdminPaymentEvidence(env,auth,decodeURIComponent(parts[2]));if(parts[1]==='payments'&&parts.length===4&&parts[3]==='decision'&&method==='POST')return await decidePaymentSubmission(request,env,auth,decodeURIComponent(parts[2]));if(path==='/telegram-admin/payment-accounts'&&(method==='GET'||method==='PUT'))return await handleAdminPaymentAccounts(request,env,auth);if(path==='/telegram-admin/notifications'&&method==='POST'){let body;try{body=await request.json()}catch{return json({success:false,error:'Invalid JSON'},400)}return await createNotificationJob(env,auth,body.target,body.message,'TELEGRAM_ADMIN_PORTAL')}return json({success:false,error:'Admin portal endpoint not found'},404)}
      // Native Android administrator exam management (Firebase-authenticated).
      if (path === '/admin/exams' && method === 'GET') {
        const auth = await requireAuthorized(request,env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can view exams'},403);
        return await listAcademyExams(env,auth);
      }
      if (path === '/admin/exams' && method === 'POST') {
        const auth=await requireAuthorized(request,env);if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can create exams'},403);let b;try{b=await request.json()}catch{return json({success:false,error:'Invalid JSON'},400)}const title=String(b.title||'').trim();if(title.length<3)return json({success:false,error:'Exam title must be at least 3 characters'},400);const opensAt=String(b.startAt||b.opensAt||''),closesAt=String(b.closeAt||b.closesAt||'');if(!Number.isFinite(Date.parse(opensAt))||!Number.isFinite(Date.parse(closesAt))||Date.parse(opensAt)>=Date.parse(closesAt))return json({success:false,error:'Set a valid opening time and later closing time'},400);const targetBelts=String(b.targetBelt||'').split(/[,;|]+/).map(x=>x.trim().toUpperCase()).filter(x=>x&&x!=='ALL'),id=androidExamCompatId(),data={title,description:String(b.instructions||b.description||''),category:String(b.category||'Examination'),targetType:targetBelts.length?'BELT_RANKS':'ALL',targetBeltRanksJson:JSON.stringify(targetBelts),eligibleGroups:String(b.eligibleGroups||'').trim().slice(0,500),eligibleStudentIds:String(b.eligibleStudentIds||'').trim().slice(0,3000),opensAt,closesAt,durationMinutes:Math.max(1,Math.min(600,Number(b.durationMinutes)||30)),totalPoints:Math.max(1,Number(b.totalMarks)||100),passingMarks:Math.max(0,Number(b.passingMarks)||60),totalQuestions:0,status:b.isPublished===false?'DRAFT':(Date.parse(opensAt)>Date.now()?'SCHEDULED':'OPEN'),isPublished:b.isPublished!==false,resultsReleased:false,createdAt:new Date().toISOString(),createdBy:auth.user.uid};await firestoreCreate(env,auth.accessToken,'exams',id,data);return json({success:true,id,examId:id,exam:{id,...data}});
      }
      const androidExamPathMatch=path.match(/^\/admin\/exams\/([^/]+)(?:\/(.*))?$/);
      if(androidExamPathMatch && !(androidExamPathMatch[2]==='release'||androidExamPathMatch[2]==='publish-results')){const auth=await requireAuthorized(request,env);return await androidExamAdmin(request,env,auth,path,method)}
      const androidPublishAllMatch=path.match(/^\/admin\/exams\/([^/]+)\/publish-results$/);if(androidPublishAllMatch&&method==='POST'){const auth=await requireAuthorized(request,env);if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can publish results'},403);const response=await releaseAcademyExamResults(env,auth,decodeURIComponent(androidPublishAllMatch[1]));const payload=await response.json();return json({...payload,publishedCount:payload.success?Number((await firestoreListAll(env,auth.accessToken,'examAttempts')).map(d=>parseFields(d.fields||{})).filter(x=>x.examId===decodeURIComponent(androidPublishAllMatch[1])).length):0},response.status)}
      const androidGradeMatch=path.match(/^\/admin\/exam-attempts\/([^/]+)\/grade-publish$/);
      if(androidGradeMatch&&method==='POST'){const auth=await requireAuthorized(request,env);return await androidGradeExamAttempt(request,env,auth,decodeURIComponent(androidGradeMatch[1]))}
      const androidExamReleaseMatch = path.match(/^\/admin\/exams\/([^/]+)\/release$/);
      if (androidExamReleaseMatch && method === 'POST') {
        const auth = await requireAuthorized(request,env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can release results'},403);
        return await releaseAcademyExamResults(env,auth,decodeURIComponent(androidExamReleaseMatch[1]));
      }

      const beltHistoryMatch = path.match(/^\/admin\/students\/([^/]+)\/belt-promotions$/);
      if (beltHistoryMatch && method === 'GET') {
        const auth = await requireAuthorized(request,env);
        return await getStudentBeltPromotionHistory(env,auth,decodeURIComponent(beltHistoryMatch[1]));
      }

      // Compatibility adapter for the Android app's single academy bank-settings screen.
      if (path === '/admin/bank-settings' && (method === 'GET' || method === 'PATCH')) {
        const auth = await requireAuthorized(request,env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can manage bank settings'},403);
        const docs = await firestoreListAll(env,auth.accessToken,'paymentAccounts');
        const accounts = docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields || {})})).filter(x=>x.active===true);
        if (method === 'GET') {
          const feeDoc = await firestoreGet(env,auth.accessToken,'feeSettings/current');
          const feeData = feeDoc ? parseFields(feeDoc.fields || {}) : {};
          const first = accounts[0] || {};
          const currentFee = Number(feeData.currentMonthlyFeeETB ?? feeData.currentMonthlyFee ?? feeData.currentFee ?? 200);
          return json({success:true,currentMonthlyFee:currentFee,currentFee,currency:String(feeData.currency || 'ETB'),bankName:String(first.bankName || ''),bankAccountNumber:String(first.accountNumber || ''),bankAccountHolder:String(first.accountName || ''),accounts});
        }
        let body; try { body=await request.json(); } catch { return json({success:false,error:'Invalid JSON'},400); }
        const bankName=String(body.bankName || '').trim(), accountNumber=String(body.bankAccountNumber || body.accountNumber || '').trim(), accountName=String(body.bankAccountHolder || body.accountName || '').trim();
        if (bankName.length<2 || accountNumber.length<4 || accountName.length<2) return json({success:false,error:'Bank name, account number and account holder are required.'},400);
        const next = accounts.map(x=>({id:x.id,bankName:String(x.bankName||''),accountNumber:String(x.accountNumber||''),accountName:String(x.accountName||'')}));
        if (next.length) next[0]={...next[0],bankName,accountNumber,accountName}; else next.push({bankName,accountNumber,accountName});
        const adapted = new Request(request.url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({accounts:next})});
        const saved = await handleAdminPaymentAccounts(adapted,env,auth);
        const payload = await saved.json();
        if (!saved.ok) return json(payload,saved.status);
        return json({success:true,message:payload.message || 'Bank settings saved',bankName,bankAccountNumber:accountNumber,bankAccountHolder:accountName,accounts:payload.accounts || []});
      }

      if (path === '/admin/student-stats' && method === 'GET') {
        const auth = await requireAuthorized(request,env);
        return await getAdminStudentStats(env,auth);
      }
      if (path === '/admin/payment-accounts' && (method === 'GET' || method === 'PUT')) {
        const auth = await requireAuthorized(request,env);
        return await handleAdminPaymentAccounts(request,env,auth);
      }
      if (path === '/admin/notifications' && method === 'POST') {
        const auth = await requireAuthorized(request,env);
        let body; try { body=await request.json(); } catch { return json({success:false,error:'Invalid JSON'},400); }
        return await createNotificationJob(env,auth,body.target,body.message,'ADMIN_API');
      }
      const notificationJobMatch = path.match(/^\/admin\/notifications\/([^/]+)$/);
      if (notificationJobMatch && method === 'GET') {
        const auth = await requireAuthorized(request,env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can view notification jobs'},403);
        const doc=await firestoreGet(env,auth.accessToken,'notificationJobs/'+decodeURIComponent(notificationJobMatch[1]));
        if (!doc) return json({success:false,error:'Notification job not found'},404);
        const job=parseFields(doc.fields||{});
        return json({success:true,jobId:notificationJobMatch[1],status:job.status,sentCount:job.sentCount||0,failedCount:job.failedCount||0,totalTargets:job.totalTargets||null,createdAt:job.createdAt,completedAt:job.completedAt||null});
      }

      if (path === '/admin/telegram/pair-code' && method === 'POST') {
        const auth = await requireAuthorized(request,env);
        return await createTelegramAdminPairCode(env,auth);
      }
      if (path === '/telegram/webhook' && method === 'POST') { const fallbackRequest=request.clone(); try { return await handleTelegramWebhook(request,env); } catch (error) { let diagnosticUpdate=null;try{diagnosticUpdate=await fallbackRequest.clone().json()}catch{}const diagnosticMessage=diagnosticUpdate?.message||diagnosticUpdate?.callback_query?.message;console.error('Telegram webhook processing failed', {message:String(error?.message||error),stack:String(error?.stack||'').slice(0,5000),updateId:diagnosticUpdate?.update_id||null,chatType:diagnosticMessage?.chat?.type||null,messageType:diagnosticUpdate?.message?.contact?'contact':diagnosticUpdate?.message?.photo?'photo':diagnosticUpdate?.message?.document?'document':diagnosticUpdate?.message?.text?'text':diagnosticUpdate?.callback_query?'callback':'other',command:String(diagnosticUpdate?.message?.text||diagnosticUpdate?.callback_query?.data||'').slice(0,100)}); const supplied=request.headers.get('X-Telegram-Bot-Api-Secret-Token')||''; if(env.TELEGRAM_WEBHOOK_SECRET&&constantTimeEqual(supplied,env.TELEGRAM_WEBHOOK_SECRET)){ try { const update=await fallbackRequest.json(); const msg=update.message||update.callback_query?.message; if(msg?.chat?.type==='private'){ await telegramSend(env,msg.chat.id,'⚠️ I could not finish that step because of a temporary server problem. Your information already saved has not been deleted. Please send /help; if you were submitting registration, contact academy staff before starting a second application.'); return json({success:true,received:true,handled:false}); } } catch(notifyError) { console.error('Telegram error notification failed', notifyError?.message || String(notifyError)); } } return json({success:false,error:'Temporary Telegram webhook processing failure'},500); } }
      if (path === '/telegram/setup' && method === 'GET') {
        const setupAuth = await requireAuthorized(request,env);
        if (setupAuth.role !== 'ADMIN') return json({success:false,error:'Only administrators can configure the Telegram webhook'},403);
        if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return json({success:false,error:'Telegram secrets are not configured'},503);
        const webhookUrl = new URL('/telegram/webhook', request.url).toString();
        const result = await telegramApi(env,'setWebhook',{url:webhookUrl,secret_token:env.TELEGRAM_WEBHOOK_SECRET,allowed_updates:['message','callback_query'],drop_pending_updates:false});
        return json({success:true,message:'Telegram webhook registered',webhookUrl,result});
      }
      const activationMatch = path.match(/^\/admin\/students\/([^/]+)\/activation-code$/);
      if (activationMatch && method === 'POST') {
        const auth = await requireAuthorized(request,env);
        return await createStudentActivationCode(env,auth,decodeURIComponent(activationMatch[1]));
      }
      if (path === '/admin/student-applications' && method === 'GET') {
        const auth = await requireAuthorized(request,env);
        return await handleAdminApplications(env,auth);
      }
      const approveMatch = path.match(/^\/admin\/student-applications\/([^/]+)\/approve$/);
      if (approveMatch && method === 'POST') {
        const auth = await requireAuthorized(request,env);
        return await approveStudentApplication(env,auth,decodeURIComponent(approveMatch[1]));
      }
      const rejectMatch = path.match(/^\/admin\/student-applications\/([^/]+)\/reject$/);
      if (rejectMatch && method === 'POST') {
        const auth = await requireAuthorized(request,env);
        return await rejectStudentApplication(request,env,auth,decodeURIComponent(rejectMatch[1]));
      }

      if(path==='/admin/payment-audit/duplicates'&&method==='GET'){
        const auth=await requireAuthorized(request,env);if(auth.role!=='ADMIN')return json({success:false,error:'Only administrators can view payment audit logs'},403);
        const docs=await firestoreListAll(env,auth.accessToken,'paymentAudit');const logs=docs.map(d=>({id:d.name.split('/').pop(),...parseFields(d.fields||{})})).filter(x=>x.type==='DUPLICATE_PAYMENT_ATTEMPT').sort((x,y)=>String(y.createdAt||'').localeCompare(String(x.createdAt||''))).slice(0,200).map(x=>({id:x.id,attemptedAt:x.createdAt||'',payerStudentId:x.payerStudentId||'',payerName:x.payerName||'',beneficiaryStudentId:x.beneficiaryStudentId||'',beneficiaryName:x.beneficiaryName||'',billingPeriodLabel:x.billingPeriod||((x.billingMonth&&x.billingYear)?String(x.billingMonth)+'/'+String(x.billingYear):''),bankReference:x.bankReference||'',reason:x.reason||'Duplicate monthly fee attempt blocked'}));return json({success:true,count:logs.length,logs});
      }

      if (path === '/admin/payment-submissions' && method === 'GET') {
        const auth = await requireAuthorized(request,env);
        return await handleAdminPaymentSubmissions(env,auth);
      }
      if (path === '/admin/fee-history' && method === 'GET') { const auth=await requireAuthorized(request,env); return await handleAdminFeeHistory(env,auth); }
      if (path === '/admin/payment-submissions/manual' && method === 'POST') { const auth=await requireAuthorized(request,env); return await handleAdminManualPayment(request,env,auth); }
      const paymentRouteParts=path.split('/').filter(Boolean);
      if (paymentRouteParts[0]==='admin' && paymentRouteParts[1]==='payment-submissions' && paymentRouteParts.length===4 && paymentRouteParts[3]==='void' && method==='POST') { const auth=await requireAuthorized(request,env); return await handleAdminVoidPayment(request,env,auth,decodeURIComponent(paymentRouteParts[2])); }
      const paymentEvidenceMatch = path.match(/^\/admin\/payment-submissions\/([^/]+)\/evidence$/);
      if (paymentEvidenceMatch && method === 'GET') {
        const auth = await requireAuthorized(request,env);
        return await handleAdminPaymentEvidence(env,auth,decodeURIComponent(paymentEvidenceMatch[1]));
      }
      const paymentDecisionMatch = path.match(/^\/admin\/payment-submissions\/([^/]+)\/decision$/);
      if (paymentDecisionMatch && method === 'POST') {
        const auth = await requireAuthorized(request,env);
        return await decidePaymentSubmission(request,env,auth,decodeURIComponent(paymentDecisionMatch[1]));
      }

      if (path === "/auth/login" && method === "POST") {
 let body={};try{body=await request.clone().json()}catch{}
 const ipLimited=await applyAuthIpLimit(env,request);if(ipLimited)return ipLimited;
 const limited=await applyAuthRateLimit(env,"ADMIN_LOGIN_LIMITER","admin:"+String(body.email||"unknown").trim().toLowerCase(),"Too many administrator login attempts. Please wait one minute and try again.");
 if(limited)return limited;
 return await handleLogin(request,env);
}

      if (path === "/admin/bootstrap") {
        return json({
          success: false,
          error: "Bootstrap endpoint disabled"
        }, 403);
      }

      if (path === "/setup") {
        return json({
          success: false,
          error: "Setup endpoint disabled"
        }, 404);
      }
// GET current academy fee settings
if (
  path === "/fees/settings" &&
  method === "GET"
) {
  const auth = await requireAuthorized(request, env);

  return await handleGetFeeSettings(env, auth);
}

// ADMIN schedules a new monthly fee
if (
  path === "/fees/settings" &&
  method === "PATCH"
) {
  const auth = await requireAuthorized(request, env);

  return await handleScheduleFeeChange(
    request,
    env,
    auth
  );
}
      // Admin-only belt promotions with Master Coach approval and immutable audit history.
      const beltPromotionMatch = path.match(/^\/admin\/student-belt-promotions\/([^/]+)$/);
      if (beltPromotionMatch && method === 'POST') {
        const auth = await requireAuthorized(request, env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can approve belt promotions'},403);
        const studentId = decodeURIComponent(beltPromotionMatch[1]);
        if (!/^\d{5}$/.test(studentId)) return json({success:false,error:'Student ID must contain exactly five digits'},400);
        let body;
        try { body = await request.json(); } catch { return json({success:false,error:'Invalid JSON request body'},400); }
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['expectedCurrentBelt','nextBelt','masterCoachApprovalConfirmed'].includes(k)) || !['expectedCurrentBelt','nextBelt','masterCoachApprovalConfirmed'].every(k => Object.prototype.hasOwnProperty.call(body,k))) return json({success:false,error:'Provide expectedCurrentBelt, nextBelt, and masterCoachApprovalConfirmed only'},400);
        if (body.masterCoachApprovalConfirmed !== true) return json({success:false,error:'Master Coach approval must be confirmed before promotion'},400);
        const beltOrder = ['WHITE','YELLOW','GREEN','BLUE','RED','BLACK'];
        const expectedCurrentBelt = String(body.expectedCurrentBelt || '').trim().toUpperCase();
        const nextBelt = String(body.nextBelt || '').trim().toUpperCase();
        const currentIndex = beltOrder.indexOf(expectedCurrentBelt);
        if (currentIndex < 0 || currentIndex >= beltOrder.length - 1 || beltOrder[currentIndex + 1] !== nextBelt) return json({success:false,error:'Only the next belt in the academy progression order may be awarded'},400);
        const studentDoc = await firestoreGet(env,auth.accessToken,'students/'+encodeURIComponent(studentId));
        if (!studentDoc) return json({success:false,error:'Student not found'},404);
        const student = studentFromDocument(studentDoc);
        const actualCurrentBelt = String(student.currentBelt || student.belt || 'WHITE').trim().toUpperCase();
        if (actualCurrentBelt !== expectedCurrentBelt) return json({success:false,error:'The student belt changed. Refresh the list before approving this promotion.'},409);
        if (String(student.status || 'ACTIVE').trim().toUpperCase() !== 'ACTIVE') return json({success:false,error:'Only active students can be promoted'},400);
        const promotedAt = new Date().toISOString();
        const update = {currentBelt:nextBelt,beltPromotionUpdatedAt:promotedAt,beltPromotionUpdatedBy:auth.user.uid};
        const auditId = crypto.randomUUID();
        const auditFields = {studentId,studentName:String(student.name || ''),previousBelt:expectedCurrentBelt,newBelt:nextBelt,promotedBy:auth.user.uid,promotedAt,masterCoachApprovalConfirmed:true};
        const commitBody = {writes:[
          {update:{name:'projects/'+env.FIREBASE_PROJECT_ID+'/databases/(default)/documents/students/'+studentId,fields:firestoreFields(update)},updateMask:{fieldPaths:Object.keys(update)},currentDocument:studentDoc.updateTime?{updateTime:studentDoc.updateTime}:{exists:true}},
          {update:{name:'projects/'+env.FIREBASE_PROJECT_ID+'/databases/(default)/documents/studentBeltPromotionAudit/'+auditId,fields:firestoreFields(auditFields)},currentDocument:{exists:false}}
        ]};
        const saved = await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify(commitBody)});
        if (saved.status === 409 || saved.status === 412) return json({success:false,error:'This student record changed while the promotion was being saved. Refresh and try again.'},409);
        if (!saved.ok) return json({success:false,error:'Could not atomically save belt promotion and audit history'},502);
        return json({success:true,message:'Belt promotion saved and audit history recorded.',studentId,studentName:String(student.name || ''),previousBelt:expectedCurrentBelt,newBelt:nextBelt,promotedAt});
      }
      if (path === '/admin/student-belt-promotion-audit' && method === 'GET') {
        const auth = await requireAuthorized(request, env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can view belt promotion history'},403);
        const docs = await firestoreListAll(env,auth.accessToken,'studentBeltPromotionAudit');
        const entries = docs.map(doc => ({id:doc.name.split('/').pop(),...parseFields(doc.fields || {})})).sort((a,b) => String(b.promotedAt || '').localeCompare(String(a.promotedAt || ''))).slice(0,200);
        return json({success:true,entries});
      }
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
        const auditId = crypto.randomUUID();
        const auditFields = {studentId,studentName:String(previous.name || ''),previousCoachUid:String(previous.coachUid || ''),previousCoachName:String(previous.coachName || ''),newCoachUid:next.coachUid,newCoachName:next.coachName,previousTrainingGroup:String(previous.trainingGroup || ''),newTrainingGroup:next.trainingGroup,changedBy:auth.user.uid,changedAt:next.assignmentUpdatedAt};
        const commitBody = {writes:[
          {update:{name:'projects/'+env.FIREBASE_PROJECT_ID+'/databases/(default)/documents/students/'+studentId,fields:firestoreFields(next)},updateMask:{fieldPaths:Object.keys(next)},currentDocument:studentDoc.updateTime?{updateTime:studentDoc.updateTime}:{exists:true}},
          {update:{name:'projects/'+env.FIREBASE_PROJECT_ID+'/databases/(default)/documents/studentAssignmentAudit/'+auditId,fields:firestoreFields(auditFields)},currentDocument:{exists:false}}
        ]};
        const saved = await fetch(firestoreBase(env)+':commit',{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify(commitBody)});
        if (saved.status === 409 || saved.status === 412) return json({success:false,error:'This student record changed while you were editing. Refresh and try again.'},409);
        if (!saved.ok) return json({success:false,error:'Could not atomically save student assignment and audit history'},502);
        return json({success:true,message:'Student assignment saved and audit recorded.',studentId,...next});
      }

      // Admin-only staff role directory and updates. Only existing role documents can be changed.
      if (path === '/admin/user-roles' && method === 'GET') {
        const auth = await requireAuthorized(request, env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can manage staff roles'},403);
        const docs = await firestoreListAll(env, auth.accessToken, 'userRoles');
        const users = docs.map(doc => { const uid = doc.name.split('/').pop(); const x = parseFields(doc.fields || {}); return {uid,email:String(x.email || ''),displayName:String(x.displayName || x.name || ''),role:String(x.role || ''),status:String(x.status || 'ACTIVE'),updatedAt:String(x.updatedAt || '')}; }).sort((a,b)=>a.email.localeCompare(b.email));
        return json({success:true,users,roles:ALLOWED_ROLES});
      }
      const roleMatch = path.match(/^\/admin\/user-roles\/([^/]+)$/);
      if (roleMatch && method === 'PUT') {
        const auth = await requireAuthorized(request, env);
        if (auth.role !== 'ADMIN') return json({success:false,error:'Only administrators can assign staff roles'},403);
        const uid = decodeURIComponent(roleMatch[1]);
        if (!uid || uid.length > 128 || uid === auth.user.uid) return json({success:false,error:'Invalid target account. You cannot change your own role here.'},400);
        let body; try { body = await request.json(); } catch { return json({success:false,error:'Invalid JSON request body'},400); }
        const role = String(body.role || '').toUpperCase();
        const status = String(body.status || '').toUpperCase();
        if (!ALLOWED_ROLES.includes(role) || !['ACTIVE','INACTIVE'].includes(status)) return json({success:false,error:'Choose a valid academy role and account status.'},400);
        const doc = await firestoreGet(env, auth.accessToken, 'userRoles/' + encodeURIComponent(uid));
        if (!doc) return json({success:false,error:'No existing staff role record was found for this Firebase account. Register and verify the account first.'},404);
        const previous = parseFields(doc.fields || {});
        if (previous.role === 'ADMIN' && role !== 'ADMIN') return json({success:false,error:'Super Admin role changes require the protected recovery process.'},403);
        const now = new Date().toISOString();
        const next = {role,status,updatedAt:now,updatedBy:auth.user.uid};
        const url = new URL(firestoreBase(env) + '/userRoles/' + encodeURIComponent(uid));
        for (const key of Object.keys(next)) url.searchParams.append('updateMask.fieldPaths',key);
        const saved = await fetch(url.toString(),{method:'PATCH',headers:{Authorization:'Bearer '+auth.accessToken,'Content-Type':'application/json'},body:JSON.stringify({fields:firestoreFields(next)})});
        if (!saved.ok) return json({success:false,error:'Could not update staff permissions.'},502);
        const auditId = crypto.randomUUID();
        try { await firestoreCreate(env,auth.accessToken,'staffRoleAudit',auditId,{targetUid:uid,targetEmail:String(previous.email || ''),previousRole:String(previous.role || ''),newRole:role,previousStatus:String(previous.status || ''),newStatus:status,changedBy:auth.user.uid,changedAt:now}); } catch (e) { console.error('Staff role audit write failed',e); return json({success:false,error:'Role update saved but audit confirmation failed. Contact support before making further changes.'},502); }
        return json({success:true,message:'Staff role updated and audit recorded.',uid,role,status,updatedAt:now});
      }

      // GET student directory
      if (path === '/admin/students/import' && method === 'POST') { const auth=await requireAuthorized(request,env); return await handleImportExistingStudent(request,env,auth); }
      if (path === '/admin/students/bulk' && method === 'POST') { const auth=await requireAuthorized(request,env); return await handleBulkImportExistingStudents(request,env,auth); }

      if (path === "/students" && method === "GET") {
        const auth = await requireAuthorized(request, env);

        return await handleGetStudents(
          request,
          env,
          auth
        );
      }

      // PATCH student
      if (
        path.startsWith("/students/") &&
        method === "PATCH"
      ) {
        const auth = await requireAuthorized(request, env);

        const studentId = decodeURIComponent(
          path.substring("/students/".length)
        );

        return await handleUpdateStudent(
          request,
          env,
          auth,
          studentId
        );
      }

      // GET one student
      if (
        path.startsWith("/students/") &&
        method === "GET"
      ) {
        const auth = await requireAuthorized(request, env);

        const studentId = decodeURIComponent(
          path.substring("/students/".length)
        );

        return await handleGetStudent(
          env,
          auth,
          studentId
        );
      }

      // POST student registration
      if (path === "/students" && method === "POST") {
        const auth = await requireAuthorized(request, env);

        if (!ALLOWED_ROLES.includes(auth.role)) {
          return json({
            success: false,
            error: "You are not allowed to register students"
          }, 403);
        }

        let body;

        try {
          body = await request.json();
        } catch {
          return json({
            success: false,
            error: "Invalid JSON request body"
          }, 400);
        }

        const student = validateStudentInput(body);

        const result = await registerStudent(
          env,
          auth.accessToken,
          auth.user,
          student
        );

        return json({
          success: true,
          message: "Student registered successfully",
          studentId: result.studentId,
          student: result.student
        }, 201);
      }

      return json({
        success: false,
        error: "Endpoint not found"
      }, 404);

    } catch (error) {
      const message =
        error?.message || "Unexpected server error";

      let status = 400;

      if (
        message.includes("token") ||
        message.includes("Authentication")
      ) {
        status = 401;
      } else if (
        message.includes("permission") ||
        message.includes("role") ||
        message.includes("active") ||
        message.includes("Account disabled")
      ) {
        status = 403;
      }

      return json({
        success: false,
        error: message
      }, status);
    }
  }
};
